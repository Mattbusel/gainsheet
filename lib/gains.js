// Gains engine: pure functions, no network. Unit tested in test/gains.test.js.
//
// 1. normalizeTrades: Coingecko wallet trades -> plain legs.
// 2. toSwaps: legs of one Solana transaction are netted per token, so a routed swap
//    (USDC -> SOL -> BONK in one transaction) becomes "gave USDC, got BONK".
// 3. openingBalances: what the wallet held that no visible swap explains
//    (held before the history start, or sent in from elsewhere) = balance now - net swap flow.
// 4. runFifo: first in, first out lots per token. Every swap disposes of the token given up
//    and acquires the token received, both valued at the trade's USD value.
// 5. summarize: disposals inside the report period, converted to the user's currency with the
//    exchange rate of the day of each event (acquisition day for cost, disposal day for proceeds).

export const WSOL = "So11111111111111111111111111111111111111112";
export const DUST_USD = 0.005; // a net leftover worth under half a cent inside one transaction is rounding, not a trade
const REL = 1e-9;
const DAY = 86_400_000;

const num = (x) => {
  if (x === null || x === undefined || x === "") return null;
  const n = Number(x);
  return Number.isFinite(n) ? n : null;
};

/** Coingecko `/onchain/networks/solana/wallets/{address}/trades` items -> legs (deduplicated by trade id). */
export function normalizeTrades(items) {
  const seen = new Set();
  const out = [];
  for (const it of items) {
    if (!it || seen.has(it.id)) continue;
    seen.add(it.id);
    const a = it.attributes || {};
    const fromAmt = num(a.from_token_amount);
    const toAmt = num(a.to_token_amount);
    if (!a.from_token_address || !a.to_token_address || !(fromAmt > 0) || !(toAmt > 0)) continue;
    out.push({
      id: it.id,
      tx: a.tx_hash,
      ts: Date.parse(a.block_timestamp),
      block: num(a.block_number),
      fromMint: a.from_token_address,
      fromAmt,
      toMint: a.to_token_address,
      toAmt,
      usd: num(a.volume_in_usd),
      pFrom: num(a.price_from_in_usd),
      pTo: num(a.price_to_in_usd),
      dex: a.pool_dex || null,
    });
  }
  return out;
}

/** USD value of one leg: the trade's USD volume, else amount x unit price, else unknown. */
function legValue(l, side) {
  if (l.usd !== null && l.usd > 0) return l.usd;
  const p = side === "from" ? l.pFrom : l.pTo;
  const amt = side === "from" ? l.fromAmt : l.toAmt;
  return p !== null && p > 0 ? amt * p : null;
}

/** Group legs by transaction and net them per token. Returns swaps sorted by time. */
export function toSwaps(legs) {
  const byTx = new Map();
  for (const l of legs) {
    if (!byTx.has(l.tx)) byTx.set(l.tx, []);
    byTx.get(l.tx).push(l);
  }
  const swaps = [];
  for (const [tx, ls] of byTx) {
    const flows = new Map();
    const touch = (mint) => {
      if (!flows.has(mint)) flows.set(mint, { inAmt: 0, outAmt: 0, val: 0, valAmt: 0 });
      return flows.get(mint);
    };
    for (const l of ls) {
      const f = touch(l.fromMint);
      f.outAmt += l.fromAmt;
      const vf = legValue(l, "from");
      if (vf !== null) { f.val += vf; f.valAmt += l.fromAmt; }
      const t = touch(l.toMint);
      t.inAmt += l.toAmt;
      const vt = legValue(l, "to");
      if (vt !== null) { t.val += vt; t.valAmt += l.toAmt; }
    }
    const gave = [];
    const got = [];
    for (const [mint, f] of flows) {
      const net = f.inAmt - f.outAmt;
      const gross = f.inAmt + f.outAmt;
      if (Math.abs(net) <= gross * REL) continue;
      const unit = f.valAmt > 0 ? f.val / f.valAmt : null;
      const qty = Math.abs(net);
      if (unit !== null && qty * unit < DUST_USD) continue;
      const entry = { mint, qty, usd: unit === null ? null : qty * unit };
      (net < 0 ? gave : got).push(entry);
    }
    if (!gave.length && !got.length) continue;
    const ts = Math.min(...ls.map((l) => l.ts));
    const block = Math.min(...ls.map((l) => l.block ?? Infinity));
    swaps.push({ tx, ts, block: Number.isFinite(block) ? block : null, gave, got, legs: ls.length, dexes: [...new Set(ls.map((l) => l.dex).filter(Boolean))] });
  }
  swaps.sort((a, b) => a.ts - b.ts || (a.block ?? 0) - (b.block ?? 0) || (a.tx < b.tx ? -1 : a.tx > b.tx ? 1 : 0));
  return swaps;
}

/** Net quantity each token gained (+) or lost (-) through the swaps. */
export function netFlows(swaps) {
  const net = new Map();
  for (const s of swaps) {
    for (const g of s.gave) net.set(g.mint, (net.get(g.mint) || 0) - g.qty);
    for (const g of s.got) net.set(g.mint, (net.get(g.mint) || 0) + g.qty);
  }
  return net;
}

/**
 * Quantity per token held at the start of the history that no swap explains:
 * balance now minus the net quantity the swaps added. Never negative.
 * `current` is a Map mint -> quantity now (native SOL counted under WSOL).
 */
export function openingBalances(swaps, current) {
  const net = netFlows(swaps);
  const gross = new Map();
  for (const s of swaps) for (const g of [...s.gave, ...s.got]) gross.set(g.mint, (gross.get(g.mint) || 0) + g.qty);
  const opening = new Map();
  for (const mint of new Set([...net.keys(), ...current.keys()])) {
    const q = (current.get(mint) || 0) - (net.get(mint) || 0);
    if (q > 0 && q > (gross.get(mint) || 0) * 1e-7) opening.set(mint, q); // below that it is float noise from netting
  }
  return opening;
}

/**
 * First in, first out. `fx(ts)` converts USD to the report currency on the day of ts.
 * Lots: { qty, ts, costUsd, costFiat, src } where src is
 *   "swap"     bought in a swap Coingecko priced (cost known),
 *   "unpriced" bought in a swap with no USD price (cost unknown),
 *   "opening"  held before the history or sent in (cost unknown).
 * A disposal larger than every lot left gets a "none" part (no record of how it was acquired).
 */
export function runFifo(swaps, { opening = new Map(), fx = () => 1 } = {}) {
  const lots = new Map();
  const queue = (mint) => {
    if (!lots.has(mint)) lots.set(mint, []);
    return lots.get(mint);
  };
  for (const [mint, qty] of opening) if (qty > 0) queue(mint).push({ qty, ts: null, costUsd: null, costFiat: null, src: "opening" });

  const disposals = [];
  for (const s of swaps) {
    const rate = fx(s.ts);
    for (const g of s.gave) {
      const q = queue(g.mint);
      let need = g.qty;
      const parts = [];
      while (need > g.qty * REL) {
        const lot = q[0];
        if (!lot) {
          parts.push({ qty: need, ts: null, costUsd: null, costFiat: null, src: "none" });
          need = 0;
          break;
        }
        const take = Math.min(need, lot.qty);
        const share = take / lot.qty;
        const costUsd = lot.costUsd === null ? null : lot.costUsd * share;
        const costFiat = lot.costFiat === null ? null : lot.costFiat * share;
        parts.push({ qty: take, ts: lot.ts, costUsd, costFiat, src: lot.src });
        lot.qty -= take;
        if (costUsd !== null) lot.costUsd -= costUsd;
        if (costFiat !== null) lot.costFiat -= costFiat;
        need -= take;
        if (lot.qty <= take * REL) q.shift();
      }
      disposals.push({
        tx: s.tx,
        ts: s.ts,
        mint: g.mint,
        qty: g.qty,
        proceedsUsd: g.usd,
        proceedsFiat: g.usd === null ? null : g.usd * rate,
        got: s.got.map((x) => ({ mint: x.mint, qty: x.qty })),
        parts,
      });
    }
    for (const g of s.got) {
      queue(g.mint).push({
        qty: g.qty,
        ts: s.ts,
        costUsd: g.usd,
        costFiat: g.usd === null ? null : g.usd * rate,
        src: g.usd === null ? "unpriced" : "swap",
      });
    }
  }
  return { disposals, lots };
}

export const UNKNOWN_REASONS = {
  opening: "held before the history starts or sent in from another wallet or exchange",
  none: "no record of how the wallet got it",
  unpriced: "bought in a swap Coingecko could not price",
  noproceeds: "the sale itself could not be priced",
};

/**
 * One row per (disposal, lot) pair. Rows with a known cost and known proceeds count towards totals;
 * the rest are listed separately and left out of the totals.
 */
export function disposalRows(disposals) {
  const rows = [];
  for (const d of disposals) {
    for (const p of d.parts) {
      const frac = p.qty / d.qty;
      const proceedsUsd = d.proceedsUsd === null ? null : d.proceedsUsd * frac;
      const proceedsFiat = d.proceedsFiat === null ? null : d.proceedsFiat * frac;
      const known = proceedsUsd !== null && p.costUsd !== null;
      rows.push({
        tx: d.tx,
        ts: d.ts,
        mint: d.mint,
        qty: p.qty,
        acquiredTs: p.ts,
        proceedsUsd,
        proceedsFiat,
        costUsd: p.costUsd,
        costFiat: p.costFiat,
        gainUsd: known ? proceedsUsd - p.costUsd : null,
        gainFiat: known ? proceedsFiat - p.costFiat : null,
        heldDays: p.ts === null ? null : Math.floor((d.ts - p.ts) / DAY),
        known,
        reason: known ? null : d.proceedsUsd === null ? "noproceeds" : p.src,
        got: d.got,
      });
    }
  }
  return rows;
}

const r2 = (x) => (x === null || x === undefined ? null : Math.round(x * 100) / 100);

/** Totals for disposals with fromMs <= ts < toMs. `label(mint)` gives a display symbol. */
export function summarize(disposals, { fromMs, toMs, label = (m) => m } = {}) {
  const inPeriod = disposals.filter((d) => d.ts >= fromMs && d.ts < toMs);
  const rows = disposalRows(inPeriod);
  const known = rows.filter((r) => r.known);
  const unknown = rows.filter((r) => !r.known);
  const sum = (arr, k) => arr.reduce((a, r) => a + (r[k] ?? 0), 0);

  const byToken = new Map();
  for (const r of known) {
    const t = byToken.get(r.mint) || { mint: r.mint, symbol: label(r.mint), sells: new Set(), proceeds: 0, cost: 0, gain: 0 };
    t.sells.add(r.tx);
    t.proceeds += r.proceedsFiat;
    t.cost += r.costFiat;
    t.gain += r.gainFiat;
    byToken.set(r.mint, t);
  }
  const tokens = [...byToken.values()]
    .map((t) => ({ mint: t.mint, symbol: t.symbol, sells: t.sells.size, proceeds: r2(t.proceeds), cost: r2(t.cost), gain: r2(t.gain) }))
    .sort((a, b) => b.gain - a.gain);
  const winner = tokens.length && tokens[0].gain > 0 ? tokens[0] : null;
  const loserCand = tokens.length ? tokens[tokens.length - 1] : null;
  const loser = loserCand && loserCand.gain < 0 ? loserCand : null;

  const unknownBy = new Map();
  for (const r of unknown) {
    const k = r.mint;
    const t = unknownBy.get(k) || { mint: k, symbol: label(k), sells: new Set(), qty: 0, proceeds: 0, reasons: new Set() };
    t.sells.add(r.tx);
    t.qty += r.qty;
    t.proceeds += r.proceedsFiat ?? 0;
    t.reasons.add(r.reason);
    unknownBy.set(k, t);
  }

  const shortRows = known.filter((r) => r.heldDays !== null && r.heldDays <= 365);
  const longRows = known.filter((r) => r.heldDays !== null && r.heldDays > 365);
  const gains = known.filter((r) => r.gainFiat > 0);
  const losses = known.filter((r) => r.gainFiat < 0);

  return {
    sells: inPeriod.length,
    sells_fully_known: inPeriod.length - new Set(unknown.map((r) => r.tx + "|" + r.mint)).size,
    proceeds: r2(sum(known, "proceedsFiat")),
    cost: r2(sum(known, "costFiat")),
    net_gain: r2(sum(known, "gainFiat")),
    total_gains: r2(sum(gains, "gainFiat")),
    total_losses: r2(sum(losses, "gainFiat")),
    short_term_gain: r2(sum(shortRows, "gainFiat")),
    long_term_gain: r2(sum(longRows, "gainFiat")),
    winner,
    loser,
    tokens,
    unknown: {
      rows: unknown.length,
      sells: new Set(unknown.map((r) => r.tx + "|" + r.mint)).size,
      proceeds: r2(sum(unknown, "proceedsFiat")),
      tokens: [...unknownBy.values()]
        .map((t) => ({ mint: t.mint, symbol: t.symbol, sells: t.sells.size, qty: t.qty, proceeds: r2(t.proceeds), reasons: [...t.reasons] }))
        .sort((a, b) => b.proceeds - a.proceeds),
    },
    rows,
  };
}

/** Realised gain in USD per token over every disposal (the whole history), for the Coingecko cross-check. */
export function usdByToken(disposals) {
  const m = new Map();
  for (const r of disposalRows(disposals)) {
    const t = m.get(r.mint) || { known_gain_usd: 0, unknown_proceeds_usd: 0, sells: 0 };
    if (r.known) t.known_gain_usd += r.gainUsd;
    else t.unknown_proceeds_usd += r.proceedsUsd ?? 0;
    t.sells += 1;
    m.set(r.mint, t);
  }
  return m;
}

/** Daily exchange-rate lookup from [[ms, rate], ...] points; uses the latest point on or before the day. */
export function makeFx(points) {
  if (!points || !points.length) return () => 1;
  const byDay = new Map();
  for (const [ms, rate] of points) if (rate > 0) byDay.set(Math.floor(ms / DAY), rate);
  const days = [...byDay.keys()].sort((a, b) => a - b);
  return (ts) => {
    const d = Math.floor(ts / DAY);
    if (byDay.has(d)) return byDay.get(d);
    let lo = 0, hi = days.length - 1, best = days[0];
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (days[mid] <= d) { best = days[mid]; lo = mid + 1; } else hi = mid - 1;
    }
    return byDay.get(best);
  };
}

/** Ratio series: price of the same coin in `fiat` divided by its price in USD, matched by UTC day. */
export function ratioSeries(fiatPrices, usdPrices) {
  const usd = new Map(usdPrices.map(([ms, p]) => [Math.floor(ms / DAY), p]));
  const out = [];
  for (const [ms, p] of fiatPrices) {
    const u = usd.get(Math.floor(ms / DAY));
    if (u > 0 && p > 0) out.push([ms, p / u]);
  }
  return out;
}
