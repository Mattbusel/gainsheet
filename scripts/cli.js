#!/usr/bin/env node
// Command line report: node --env-file=.env scripts/cli.js <wallet> [--currency eur] [--year 2026] [--out statement.json]
import { writeFileSync } from "node:fs";
import { buildReport } from "../lib/report.js";
import { envelope, verifyEnvelope } from "../lib/sign.js";
import { isAddress } from "../lib/sol.js";

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
const wallet = args.find((a) => !a.startsWith("--") && isAddress(a));
if (!wallet) {
  console.error("usage: node --env-file=.env scripts/cli.js <solana wallet> [--currency eur] [--year 2026] [--out statement.json]");
  process.exit(2);
}
const { payload, timing } = await buildReport({ wallet, currency: opt("currency", "usd"), year: opt("year", "2026") });
const { env, sign_ms, sig_bytes } = envelope(payload);
const check = verifyEnvelope(env);
const s = payload.summary;
const money = (x) => (x === null ? "n/a" : `${x.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${payload.currency}`);
console.log(`${payload.wallet}  ${payload.period.label}  (${payload.history.trades} trades, ${payload.history.swaps} swaps since ${payload.history.from.slice(0, 10)})`);
console.log(`sells: ${s.sells} (${s.sells_fully_known} with known cost)   net gain: ${money(s.net_gain)}   gains ${money(s.total_gains)} / losses ${money(s.total_losses)}`);
if (s.winner) console.log(`biggest winner: ${s.winner.symbol} ${money(s.winner.gain)} over ${s.winner.sells} sells`);
if (s.loser) console.log(`biggest loser:  ${s.loser.symbol} ${money(s.loser.gain)} over ${s.loser.sells} sells`);
console.log(`unknown cost: ${s.unknown_cost.sells} sells worth ${money(s.unknown_cost.proceeds)} left out`);
console.log(`coingecko realized (all-time USD): ${payload.crosscheck.coingecko_realized_usd}   ours (known, USD, since ${payload.history.from.slice(0, 10)}): ${payload.crosscheck.ours_known_usd}`);
console.log(`calls: ${JSON.stringify(payload.sources.coingecko)}  balances: ${payload.history.balances_source}`);
console.log(`timing: ${JSON.stringify(timing)}  sign: ${sign_ms} ms, signature ${sig_bytes} bytes, verify: ${JSON.stringify(check)}`);
const out = opt("out", null);
if (out) {
  writeFileSync(out, JSON.stringify(env));
  console.log(`statement written to ${out}`);
}
