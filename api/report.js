// GET  /api/report?wallet=...&currency=eur&year=2026          -> signed statement (cached at the edge for 10 minutes)
// POST /api/report {wallet, currency, year, proof:{message, signature}} -> same, with a wallet-ownership proof inside
import { buildReport, UserError } from "../lib/report.js";
import { envelope } from "../lib/sign.js";
import { isAddress, checkOwnership } from "../lib/sol.js";

function input(req) {
  if (req.method === "POST") {
    if (typeof req.body === "string") {
      try {
        return JSON.parse(req.body);
      } catch {
        return {};
      }
    }
    return req.body || {};
  }
  return req.query || {};
}

export default async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "POST") return res.status(405).json({ error: "Use GET or POST", code: "method" });
  const src = input(req);
  const wallet = String(src.wallet ?? "").trim();
  if (!isAddress(wallet)) return res.status(400).json({ error: "That doesn't look like a Solana wallet address. It should be 32 to 44 letters and numbers.", code: "bad_wallet" });

  let ownership = null;
  if (src.proof) {
    const c = checkOwnership(wallet, src.proof.message, src.proof.signature);
    if (!c.ok) return res.status(400).json({ error: `Ownership proof rejected: ${c.reason}.`, code: "bad_proof" });
    ownership = {
      verified: true,
      method: "Ed25519 signature by the wallet's own key over the message below (Solana Wallet Standard signMessage). No transaction was sent.",
      message: src.proof.message,
      signature_b58: src.proof.signature,
      wallet_app: typeof src.proof.wallet_app === "string" ? src.proof.wallet_app.slice(0, 60) : null,
    };
  }

  try {
    const { payload, timing } = await buildReport({ wallet, currency: src.currency || "usd", year: src.year || 2026, ownership });
    const { env, sign_ms, sig_bytes } = envelope(payload);
    res.setHeader("Cache-Control", req.method === "GET" ? "public, s-maxage=600, stale-while-revalidate=1800" : "no-store");
    return res.status(200).json({ statement: env, timing: { ...timing, sign_ms }, signature_bytes: sig_bytes });
  } catch (e) {
    if (e instanceof UserError) return res.status(e.status).json({ error: e.message, code: e.code });
    console.error(e);
    return res.status(502).json({ error: "Something went wrong while building the report. Please try again in a minute.", code: "internal" });
  }
}
