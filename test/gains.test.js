import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeTrades, toSwaps, openingBalances, runFifo, summarize, disposalRows, makeFx, ratioSeries, WSOL } from "../lib/gains.js";

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const WIF = "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm";
const D = (s) => Date.parse(s);
let n = 0;
// one Coingecko trade item: give `fa` of `fm`, get `ta` of `tm`, worth `usd`
const T = (when, fm, fa, tm, ta, usd, tx) => ({
  id: `t${++n}`,
  type: "trade",
  attributes: {
    tx_hash: tx || `tx${n}`,
    block_timestamp: when,
    block_number: n,
    from_token_address: fm,
    from_token_amount: String(fa),
    to_token_address: tm,
    to_token_amount: String(ta),
    volume_in_usd: usd === null ? null : String(usd),
    price_from_in_usd: usd === null ? null : String(usd / fa),
    price_to_in_usd: usd === null ? null : String(usd / ta),
    pool_dex: "test",
  },
});
const build = (items, opts = {}) => {
  const swaps = toSwaps(normalizeTrades(items));
  const opening = opts.current ? openingBalances(swaps, opts.current) : new Map();
  return { swaps, opening, ...runFifo(swaps, { opening, fx: opts.fx }) };
};
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);

test("buy then sell: gain is proceeds minus what the tokens cost", () => {
  const { disposals } = build([
    T("2026-02-01T10:00:00Z", USDC, 100, BONK, 1_000_000, 100),
    T("2026-03-01T10:00:00Z", BONK, 1_000_000, USDC, 150, 150),
  ]);
  const bonk = disposals.filter((d) => d.mint === BONK);
  assert.equal(bonk.length, 1);
  const [row] = disposalRows(bonk);
  assert.equal(row.known, true);
  near(row.proceedsUsd, 150);
  near(row.costUsd, 100);
  near(row.gainUsd, 50);
  assert.equal(row.heldDays, 28);
});

test("FIFO: the oldest lot is sold first", () => {
  const { disposals } = build([
    T("2026-01-05T00:00:00Z", USDC, 10, WIF, 10, 10),
    T("2026-01-06T00:00:00Z", USDC, 20, WIF, 10, 20),
    T("2026-01-07T00:00:00Z", WIF, 15, USDC, 45, 45),
  ]);
  const rows = disposalRows(disposals.filter((d) => d.mint === WIF));
  assert.equal(rows.length, 2);
  near(rows[0].qty, 10);
  near(rows[0].costUsd, 10);
  near(rows[0].proceedsUsd, 30);
  near(rows[1].qty, 5);
  near(rows[1].costUsd, 10); // half of the $20 lot
  near(rows[1].proceedsUsd, 15);
  near(rows[0].gainUsd + rows[1].gainUsd, 25);
  // the 5 WIF left keep the rest of the second lot's cost
});

test("a routed swap in one transaction is netted: USDC -> SOL -> BONK is one disposal of USDC", () => {
  const { swaps, disposals } = build([
    T("2026-04-01T00:00:00Z", USDC, 50, WSOL, 0.4, 50, "hop"),
    T("2026-04-01T00:00:00Z", WSOL, 0.4, BONK, 2_000_000, 50.02, "hop"),
  ]);
  assert.equal(swaps.length, 1);
  assert.deepEqual(swaps[0].gave.map((g) => g.mint), [USDC]);
  assert.deepEqual(swaps[0].got.map((g) => g.mint), [BONK]);
  assert.equal(disposals.length, 1);
  assert.equal(disposals[0].mint, USDC);
});

test("dust left over inside a routed swap is not a trade", () => {
  const { swaps } = build([
    T("2026-04-02T00:00:00Z", USDC, 50, WSOL, 0.40000001, 50, "dust"),
    T("2026-04-02T00:00:00Z", WSOL, 0.4, BONK, 2_000_000, 50, "dust"),
  ]);
  assert.equal(swaps[0].got.length, 1); // 0.00000001 SOL (~$0.000001) dropped
  assert.equal(swaps[0].got[0].mint, BONK);
});

test("selling more than any recorded purchase: the excess has unknown cost and stays out of totals", () => {
  const { disposals } = build([
    T("2026-05-01T00:00:00Z", USDC, 10, BONK, 100, 10),
    T("2026-05-02T00:00:00Z", BONK, 300, USDC, 60, 60),
  ]);
  const s = summarize(disposals.filter((d) => d.mint === BONK), { fromMs: D("2026-01-01T00:00:00Z"), toMs: D("2027-01-01T00:00:00Z") });
  near(s.net_gain, 10); // 100 BONK: proceeds 20, cost 10
  assert.equal(s.unknown.rows, 1);
  near(s.unknown.proceeds, 40); // the other 200 BONK
  assert.deepEqual(s.unknown.tokens[0].reasons, ["none"]);
  assert.equal(s.sells, 1);
  assert.equal(s.sells_fully_known, 0);
});

test("tokens held before the history are sold first (FIFO) and have unknown cost", () => {
  // Wallet holds 300 BONK now. Swaps added +100 and removed 300 -> net -200, so it started with 500.
  const items = [
    T("2026-05-01T00:00:00Z", USDC, 10, BONK, 100, 10),
    T("2026-05-02T00:00:00Z", BONK, 300, USDC, 60, 60),
  ];
  const { opening, disposals } = build(items, { current: new Map([[BONK, 300]]) });
  near(opening.get(BONK), 500);
  const rows = disposalRows(disposals.filter((d) => d.mint === BONK));
  assert.equal(rows.length, 1); // all 300 come from the 500 held before
  assert.equal(rows[0].known, false);
  assert.equal(rows[0].reason, "opening");
});

test("opening balance is never negative (tokens sent away)", () => {
  const items = [T("2026-05-01T00:00:00Z", USDC, 10, BONK, 100, 10)];
  const swaps = toSwaps(normalizeTrades(items));
  const opening = openingBalances(swaps, new Map([[BONK, 0]]));
  assert.equal(opening.has(BONK), false);
});

test("currency: cost uses the rate on the day bought, proceeds the rate on the day sold", () => {
  const fx = makeFx([
    [D("2026-01-10T00:00:00Z"), 0.9],
    [D("2026-06-10T00:00:00Z"), 0.8],
  ]);
  const { disposals } = build(
    [T("2026-01-10T12:00:00Z", USDC, 100, WIF, 50, 100), T("2026-06-10T12:00:00Z", WIF, 50, USDC, 200, 200)],
    { fx },
  );
  const [row] = disposalRows(disposals.filter((d) => d.mint === WIF));
  near(row.costFiat, 90);
  near(row.proceedsFiat, 160);
  near(row.gainFiat, 70);
  near(row.gainUsd, 100);
});

test("exchange rate falls back to the latest earlier day", () => {
  const fx = makeFx([
    [D("2026-01-01T00:00:00Z"), 0.5],
    [D("2026-01-03T00:00:00Z"), 0.7],
  ]);
  assert.equal(fx(D("2026-01-02T15:00:00Z")), 0.5);
  assert.equal(fx(D("2026-01-03T23:59:00Z")), 0.7);
  assert.equal(fx(D("2026-02-01T00:00:00Z")), 0.7);
  assert.equal(fx(D("2025-12-01T00:00:00Z")), 0.5);
});

test("ratio series divides by the USD price of the same day", () => {
  const r = ratioSeries([[D("2026-01-01T00:00:00Z"), 90_000]], [[D("2026-01-01T00:00:00Z"), 100_000]]);
  near(r[0][1], 0.9);
});

test("a swap with no USD price: bought tokens have unknown cost", () => {
  const { disposals } = build([
    T("2026-07-01T00:00:00Z", USDC, 10, BONK, 100, null),
    T("2026-07-02T00:00:00Z", BONK, 100, USDC, 12, 12),
  ]);
  const [row] = disposalRows(disposals.filter((d) => d.mint === BONK));
  assert.equal(row.known, false);
  assert.equal(row.reason, "unpriced");
});

test("summary: period filter, winner, loser, gains and losses, short and long term", () => {
  const items = [
    T("2024-12-01T00:00:00Z", USDC, 100, WIF, 100, 100), // held > 1 year
    T("2026-01-02T00:00:00Z", USDC, 100, BONK, 1000, 100),
    T("2025-06-01T00:00:00Z", WIF, 10, USDC, 50, 50), // outside 2026
    T("2026-02-01T00:00:00Z", WIF, 90, USDC, 450, 450),
    T("2026-03-01T00:00:00Z", BONK, 1000, USDC, 40, 40),
  ];
  const { disposals } = build(items);
  const s = summarize(disposals.filter((d) => d.mint !== USDC), {
    fromMs: D("2026-01-01T00:00:00Z"),
    toMs: D("2027-01-01T00:00:00Z"),
    label: (m) => (m === WIF ? "WIF" : m === BONK ? "BONK" : "?"),
  });
  assert.equal(s.sells, 2);
  near(s.net_gain, 360 - 60); // WIF: 450 - 90 ; BONK: 40 - 100
  near(s.total_gains, 360);
  near(s.total_losses, -60);
  near(s.long_term_gain, 360);
  near(s.short_term_gain, -60);
  assert.equal(s.winner.symbol, "WIF");
  assert.equal(s.loser.symbol, "BONK");
  assert.equal(s.tokens.length, 2);
});

test("duplicate trades from overlapping windows count once", () => {
  const a = T("2026-08-01T00:00:00Z", USDC, 10, BONK, 100, 10);
  const legs = normalizeTrades([a, a]);
  assert.equal(legs.length, 1);
});

test("cost of a partly sold lot carries over to the next sale", () => {
  const { disposals } = build([
    T("2026-01-01T00:00:00Z", USDC, 30, BONK, 300, 30),
    T("2026-01-02T00:00:00Z", BONK, 100, USDC, 20, 20),
    T("2026-01-03T00:00:00Z", BONK, 200, USDC, 10, 10),
  ]);
  const rows = disposalRows(disposals.filter((d) => d.mint === BONK));
  near(rows[0].costUsd, 10);
  near(rows[1].costUsd, 20);
  near(rows[0].gainUsd + rows[1].gainUsd, 0);
});
