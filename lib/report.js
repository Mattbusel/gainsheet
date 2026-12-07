// Builds one gains report: Coingecko trades + PnL + exchange rates, Solana balances, then the FIFO engine.
import { makeClient, CgError } from "./cg.js";
import { normalizeTrades, toSwaps, openingBalances, runFifo, summarize, usdByToken, makeFx, ratioSeries, UNKNOWN_REASONS, WSOL } from "./gains.js";
import { currentBalances } from "./sol.js";

export const CURRENCIES = {
  usd: "US dollar", eur: "Euro", gbp: "British pound", cad: "Canadian dollar", aud: "Australian dollar", nzd: "New Zealand dollar",
  chf: "Swiss franc", jpy: "Japanese yen", sgd: "Singapore dollar", hkd: "Hong Kong dollar", inr: "Indian rupee", brl: "Brazilian real",
  mxn: "Mexican peso", zar: "South African rand", ngn: "Nigerian naira", php: "Philippine peso", myr: "Malaysian ringgit", krw: "South Korean won",
  sek: "Swedish krona", nok: "Norwegian krone", dkk: "Danish krone", pln: "Polish zloty", try: "Turkish lira", aed: "UAE dirham",
};
export const YEARS = [2026, 2025];
export const MAX_PAGES = 60; // 60 pages x 300 trades = 18,000 swaps
const WINDOW_MS = 30 * 86_400_000;
const NATIVE_SOL = "11111111111111111111111111111111";
const KNOWN = { [WSOL]: { symbol: "SOL", name: "Solana" }, EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: { symbol: "USDC", name: "USD Coin" }, Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: { symbol: "USDT", name: "Tether USD" } };

export class UserError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const minuteIso = (ms) => new Date(ms).toISOString().slice(0, 16);
const short = (a) => a.slice(0, 4) + "…" + a.slice(-4);

// Finished 30-day windows never change: keep them for a few hours in the warm function instance.
const windowCache = new Map();
const CACHE_MS = 6 * 3600_000;
function cacheGet(k) {
  const e = windowCache.get(k);
  if (e && Date.now() - e.at < CACHE_MS) return e.items;
  windowCache.delete(k);
  return null;
}
function cachePut(k, items) {
  if (windowCache.size > 400) windowCache.delete(windowCache.keys().next().value);
  windowCache.set(k, { at: Date.now(), items });
}

async function pool(tasks, n) {
  const out = new Array(tasks.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(n, tasks.length) }, async () => {
    while (i < tasks.length) {
      const k = i++;
      out[k] = await tasks[k]();
    }
  });
  await Promise.all(workers);
  return out;
}

export async function fetchTrades(cg, wallet, fromMs, toMs) {
  const windows = [];
  for (let t = fromMs; t < toMs; t += WINDOW_MS) windows.push([t, Math.min(t + WINDOW_MS, toMs)]);
  const budget = { pages: 0 };
  const lists = await pool(
    windows.map(([a, b]) => async () => {
      const from = minuteIso(a);
      const to = minuteIso(b);
      const key = `${wallet}|${from}|${to}`;
      const done = b < Date.now() - 2 * 3600_000;
      const hit = done ? cacheGet(key) : null;
      if (hit) return hit;
      const items = [];
      let cursor;
      do {
        if (++budget.pages > MAX_PAGES) throw new UserError(422, "too_many_trades", `This wallet made more than ${(MAX_PAGES * 300).toLocaleString("en-US")} swaps since ${new Date(fromMs).toISOString().slice(0, 10)}. That looks like a trading bot; Gainsheet is built for people's wallets.`);
        const j = await cg.get(`/onchain/networks/solana/wallets/${wallet}/trades`, { from, to, per_page: 300, cursor });
        items.push(...(j.data || []));
        cursor = j.meta?.next_cursor || null;
      } while (cursor);
      if (done) cachePut(key, items);
      return items;
    }),
    6,
  );
  return { items: lists.flat(), windows: windows.length, pages: budget.pages };
}

async function fetchPnl(cg, wallet) {
  const stats = [];
  let totals = null;
  for (let page = 1; page <= 5; page++) {
    const j = await cg.get(`/onchain/wallets/${wallet}/pnl`, { networks: "solana", per_page: 300, page });
    const a = j?.data?.attributes;
    if (!a) break;
    if (!totals) totals = { realized_usd: Number(a.total_realized_pnl_usd), unrealized_usd: a.total_unrealized_pnl_usd === null ? null : Number(a.total_unrealized_pnl_usd), tokens: a.total_tokens };
    stats.push(...(a.token_stats || []));
    if ((a.token_stats || []).length < 300) break;
  }
  return { totals, stats };
}

const fxCache = new Map();
async function fetchFx(cg, currency, fromMs, toMs) {
  if (currency === "usd") return { points: null, note: "Report in US dollars: Coingecko trade values are used as they are." };
  const key = `${currency}|${Math.floor(toMs / 3600_000)}|${fromMs}`;
  if (fxCache.has(key)) return fxCache.get(key);
  const range = { from: Math.floor(fromMs / 1000) - 2 * 86400, to: Math.floor(toMs / 1000), interval: "daily" };
  const [usd, fiat] = await Promise.all([
    cg.get("/coins/bitcoin/market_chart/range", { vs_currency: "usd", ...range }),
    cg.get("/coins/bitcoin/market_chart/range", { vs_currency: currency, ...range }),
  ]);
  const points = ratioSeries(fiat.prices || [], usd.prices || []);
  if (points.length < 2) throw new UserError(502, "no_fx", `Coingecko returned no ${currency.toUpperCase()} exchange rates for this period.`);
  const out = { points, note: `USD values converted to ${currency.toUpperCase()} with Coingecko's daily rate: bitcoin's ${currency.toUpperCase()} price divided by its USD price on the same day.` };
  fxCache.set(key, out);
  return out;
}

async function fetchBalances(cg, wallet) {
  try {
    const r = await currentBalances(wallet);
    return { balances: r.balances, source: "solana_rpc", slot: r.slot };
  } catch (e) {
    try {
      const j = await cg.get(`/onchain/wallets/${wallet}/balances`, { networks: "solana", per_page: 100 });
      const m = new Map();
      for (const b of j?.data?.attributes?.balances || []) {
        const mint = b.address === NATIVE_SOL ? WSOL : b.address;
        m.set(mint, (m.get(mint) || 0) + Number(b.balance || 0));
      }
      return { balances: m, source: "coingecko_balances", rpc_error: String(e.message || e) };
    } catch (e2) {
      return { balances: null, source: "none", rpc_error: String(e.message || e) };
    }
  }
}

async function fetchLabels(cg, mints, pnlStats) {
  const labels = new Map(Object.entries(KNOWN));
  for (const s of pnlStats) if (s.address && !labels.has(s.address)) labels.set(s.address, { symbol: s.symbol || null, name: s.name || null });
  const missing = mints.filter((m) => !labels.has(m));
  for (let i = 0; i < missing.length && i < 120; i += 30) {
    try {
      const j = await cg.get(`/onchain/networks/solana/tokens/multi/${missing.slice(i, i + 30).join(",")}`);
      for (const t of j.data || []) labels.set(t.attributes.address, { symbol: t.attributes.symbol, name: t.attributes.name });
    } catch {
      /* labels are cosmetic; the address is shown instead */
    }
  }
  return (m) => {
    const l = labels.get(m);
    return { symbol: l?.symbol || short(m), name: l?.name || null };
  };
}

/** Everything the statement contains. `nowMs` is injectable for tests. */
export async function buildReport({ wallet, currency = "usd", year = 2026, ownership = null, nowMs = Date.now() }) {
  currency = String(currency).toLowerCase();
  if (!CURRENCIES[currency]) throw new UserError(400, "bad_currency", `Unsupported currency. Use one of: ${Object.keys(CURRENCIES).join(", ")}`);
  year = Number(year);
  if (!YEARS.includes(year)) throw new UserError(400, "bad_year", `Pick a year: ${YEARS.join(" or ")}`);

  const t0 = Date.now();
  const cg = makeClient();
  const periodFrom = Date.UTC(year, 0, 1);
  const periodTo = Math.min(Date.UTC(year + 1, 0, 1), nowMs);
  if (periodTo <= periodFrom) throw new UserError(400, "bad_year", "That year has not started yet.");
  const historyFrom = Date.UTC(year - 1, 0, 1);
  const historyTo = Math.floor((nowMs - 60_000) / 60_000) * 60_000;

  let trades, pnl, fx, bal;
  try {
    [trades, pnl, fx, bal] = await Promise.all([
      fetchTrades(cg, wallet, historyFrom, historyTo),
      fetchPnl(cg, wallet).catch((e) => ({ totals: null, stats: [], error: String(e.message || e) })),
      fetchFx(cg, currency, historyFrom, nowMs),
      fetchBalances(cg, wallet),
    ]);
  } catch (e) {
    if (e instanceof UserError) throw e;
    if (e instanceof CgError) throw new UserError(e.status === 400 ? 400 : 502, "coingecko", `Coingecko: ${e.message}`);
    throw e;
  }
  const tFetch = Date.now();

  const legs = normalizeTrades(trades.items);
  const swaps = toSwaps(legs);
  const opening = bal.balances ? openingBalances(swaps, bal.balances) : new Map();
  const fxFn = fx.points ? makeFx(fx.points) : () => 1;
  const { disposals } = runFifo(swaps, { opening, fx: fxFn });
  const mints = [...new Set(swaps.flatMap((s) => [...s.gave, ...s.got].map((g) => g.mint)))];
  const label = await fetchLabels(cg, mints, pnl.stats);
  const sym = (m) => label(m).symbol;
  const s = summarize(disposals, { fromMs: periodFrom, toMs: periodTo, label: sym });

  // Cross-check against Coingecko's own wallet PnL (all-time, USD, Coingecko's method).
  const ours = usdByToken(disposals);
  const r2 = (x) => (x === null || x === undefined || !Number.isFinite(x) ? null : Math.round(x * 100) / 100);
  const allCross = pnl.stats
    .filter((t) => Number(t.total_sell_count) > 0)
    .map((t) => ({
      mint: t.address,
      symbol: t.symbol || short(t.address),
      coingecko_realized_usd: r2(Number(t.realized_pnl_usd)),
      coingecko_sells: Number(t.total_sell_count),
      ours_known_usd: r2(ours.get(t.address)?.known_gain_usd ?? 0),
      ours_unknown_proceeds_usd: r2(ours.get(t.address)?.unknown_proceeds_usd ?? 0),
    }))
    .sort((a, b) => Math.abs(b.coingecko_realized_usd) - Math.abs(a.coingecko_realized_usd));
  // Tokens where we saw every purchase: FIFO and Coingecko should agree once a position is closed.
  const comparable = allCross.filter((t) => ours.has(t.mint) && t.ours_unknown_proceeds_usd === 0);
  const agree = comparable.filter((t) => Math.abs(t.coingecko_realized_usd - t.ours_known_usd) <= 0.011);
  const cross = allCross.slice(0, 12);
  let oursAllKnown = 0, oursAllUnknown = 0;
  for (const v of ours.values()) { oursAllKnown += v.known_gain_usd; oursAllUnknown += v.unknown_proceeds_usd; }

  const iso = (ms) => (ms === null ? null : new Date(ms).toISOString());
  const q9 = (x) => Number(x.toFixed(9)); // Solana tokens have at most 9 decimals; drop float noise
  const rows = s.rows.map((r) => ({
    sold_at: iso(r.ts),
    token: sym(r.mint),
    mint: r.mint,
    amount: q9(r.qty),
    acquired_at: iso(r.acquiredTs),
    proceeds: r2(r.proceedsFiat),
    cost: r2(r.costFiat),
    gain: r2(r.gainFiat),
    held_days: r.heldDays,
    basis: r.known ? "known" : r.reason,
    received: r.got.map((g) => ({ token: sym(g.mint), amount: q9(g.qty) })),
    tx: r.tx,
  }));

  const openingList = [...opening.entries()].map(([m, q]) => ({ token: sym(m), mint: m, amount: q9(q) })).sort((a, b) => b.amount - a.amount).slice(0, 50);

  const payload = {
    type: "gainsheet.report/1",
    app: "Gainsheet",
    wallet,
    chain: "solana",
    currency: currency.toUpperCase(),
    currency_name: CURRENCIES[currency],
    period: { year, from: iso(periodFrom), to: iso(periodTo), label: periodTo < Date.UTC(year + 1, 0, 1) ? `${year} so far` : `${year}`, partial: periodTo < Date.UTC(year + 1, 0, 1) },
    generated_at: iso(nowMs),
    summary: {
      sells: s.sells,
      sells_fully_known: s.sells_fully_known,
      proceeds: s.proceeds,
      cost: s.cost,
      net_gain: s.net_gain,
      total_gains: s.total_gains,
      total_losses: s.total_losses,
      short_term_gain: s.short_term_gain,
      long_term_gain: s.long_term_gain,
      winner: s.winner,
      loser: s.loser,
      unknown_cost: { sells: s.unknown.sells, proceeds: s.unknown.proceeds, tokens: s.unknown.tokens.slice(0, 40) },
    },
    tokens: s.tokens,
    rows,
    history: {
      from: iso(historyFrom),
      to: iso(historyTo),
      trades: legs.length,
      swaps: swaps.length,
      windows: trades.windows,
      pages: trades.pages,
      balances_source: bal.source,
      opening_unknown_cost: openingList,
    },
    method: {
      matching: "FIFO (first in, first out), per token",
      every_swap_is_a_sale: "Swapping token A for token B counts as selling A and buying B, both at the trade's USD value from Coingecko.",
      routed_swaps: "Several pool hops inside one Solana transaction are netted per token, so only what you gave and what you got count.",
      fx: fx.note,
      unknown_cost: "Tokens with no swap in the history (held before " + iso(historyFrom).slice(0, 10) + ", or sent in from an exchange or another wallet) have no known cost. Their sales are listed separately and left out of the totals. Starting amounts = balance now (read from Solana) minus what swaps added since then.",
      reasons: UNKNOWN_REASONS,
      not_included: "Network fees, staking rewards, airdrops, NFTs, liquidity-pool deposits and transfers between your own wallets are not in this report. Trades Coingecko flags as anomalous are excluded.",
      dust: "Net leftovers under half a US cent inside one transaction are treated as rounding.",
    },
    crosscheck: {
      note: "Coingecko's own wallet PnL is all-time and in USD and treats tokens it never saw bought as costing nothing. Ours covers swaps since " + iso(historyFrom).slice(0, 10) + " and keeps unknown-cost sales out of the gain.",
      coingecko_realized_usd: pnl.totals ? r2(pnl.totals.realized_usd) : null,
      coingecko_unrealized_usd: pnl.totals ? r2(pnl.totals.unrealized_usd) : null,
      ours_known_usd: r2(oursAllKnown),
      ours_unknown_proceeds_usd: r2(oursAllUnknown),
      tokens_fully_seen: comparable.length,
      tokens_agree_to_the_cent: agree.length,
      tokens: cross,
    },
    ownership,
    sources: {
      coingecko: Object.fromEntries(cg.calls),
      solana: bal.source === "solana_rpc" ? { methods: ["getBalance", "getTokenAccountsByOwner"], slot: bal.slot } : { error: bal.rpc_error || null, fallback: bal.source },
    },
    attribution: "Data provided by CoinGecko (https://www.coingecko.com/en/api)",
    disclaimer: "Not tax advice. Gainsheet shows what public onchain data says; check it with your accountant or tax office, whose rules may differ (for example the UK pools shares and Canada uses average cost).",
  };
  return { payload, timing: { fetch_ms: tFetch - t0, total_ms: Date.now() - t0 } };
}
