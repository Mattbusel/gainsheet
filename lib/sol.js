// Solana: address checks, current balances from mainnet RPC, and wallet-ownership proofs (Ed25519 signMessage).
import { createPublicKey, verify as edVerify } from "node:crypto";
import { WSOL } from "./gains.js";

const RPC = () => process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com";
export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const B58_MAP = new Map([...B58].map((c, i) => [c, BigInt(i)]));

export function b58decode(s) {
  if (typeof s !== "string" || !s.length) return null;
  let n = 0n;
  for (const c of s) {
    const v = B58_MAP.get(c);
    if (v === undefined) return null;
    n = n * 58n + v;
  }
  const bytes = [];
  while (n > 0n) {
    bytes.push(Number(n & 255n));
    n >>= 8n;
  }
  for (const c of s) {
    if (c !== "1") break;
    bytes.push(0);
  }
  return Uint8Array.from(bytes.reverse());
}

export function b58encode(bytes) {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) + BigInt(b);
  let s = "";
  while (n > 0n) {
    s = B58[Number(n % 58n)] + s;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    s = "1" + s;
  }
  return s;
}

export function isAddress(s) {
  if (typeof s !== "string" || s.length < 32 || s.length > 44) return false;
  const b = b58decode(s);
  return !!b && b.length === 32;
}

export async function rpc(method, params) {
  let last;
  // Two quick tries; the report falls back to Coingecko's balance endpoint if Solana RPC is rate-limited.
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(RPC(), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        signal: AbortSignal.timeout(8_000),
      });
      if (res.status === 429 || res.status >= 500) {
        last = new Error(`Solana RPC ${res.status} on ${method}`);
        await new Promise((r) => setTimeout(r, 400));
        continue;
      }
      const j = await res.json();
      if (j.error) throw new Error(`Solana RPC ${method}: ${j.error.message}`);
      return j.result;
    } catch (e) {
      last = e;
    }
  }
  throw last;
}

/** Balances now, read from Solana mainnet: Map mint -> quantity. Native SOL and wrapped SOL are both counted under WSOL. */
export async function currentBalances(owner) {
  const [lamports, spl, t22] = await Promise.all([
    rpc("getBalance", [owner, { commitment: "confirmed" }]),
    rpc("getTokenAccountsByOwner", [owner, { programId: TOKEN_PROGRAM }, { encoding: "jsonParsed", commitment: "confirmed" }]),
    rpc("getTokenAccountsByOwner", [owner, { programId: TOKEN_2022_PROGRAM }, { encoding: "jsonParsed", commitment: "confirmed" }]),
  ]);
  const m = new Map();
  m.set(WSOL, Number(lamports.value) / 1e9);
  let accounts = 0;
  for (const acc of [...spl.value, ...t22.value]) {
    const info = acc.account?.data?.parsed?.info;
    if (!info) continue;
    accounts += 1;
    const q = Number(info.tokenAmount?.uiAmountString ?? 0);
    if (q > 0) m.set(info.mint, (m.get(info.mint) || 0) + q);
  }
  return { balances: m, slot: lamports.context?.slot ?? null, token_accounts: accounts };
}

// ---------- wallet ownership proof (Sign In With Solana-style plain message, no transaction)

export const PROOF_MAX_AGE_MS = 15 * 60 * 1000;
const SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

export function proofMessage(wallet, issuedIso, nonce) {
  return [
    "Gainsheet ownership proof",
    `Wallet: ${wallet}`,
    "I control this wallet and want it named as mine on my gains report.",
    "Signing this message costs nothing and does not send a transaction.",
    `Issued: ${issuedIso}`,
    `Nonce: ${nonce}`,
  ].join("\n");
}

/** Check an Ed25519 signature by `wallet` over `message`. Returns { ok, reason }. */
export function checkOwnership(wallet, message, signatureB58, nowMs = Date.now(), { checkAge = true } = {}) {
  if (typeof message !== "string" || message.length > 1000) return { ok: false, reason: "message missing or too long" };
  const lines = message.split("\n");
  if (lines[0] !== "Gainsheet ownership proof" || lines[1] !== `Wallet: ${wallet}`) return { ok: false, reason: "message is not a Gainsheet proof for this wallet" };
  const issued = Date.parse((lines.find((l) => l.startsWith("Issued: ")) || "").slice(8));
  if (checkAge && (!Number.isFinite(issued) || Math.abs(nowMs - issued) > PROOF_MAX_AGE_MS)) return { ok: false, reason: "proof is older than 15 minutes; sign again" };
  const pk = b58decode(wallet);
  const sig = b58decode(signatureB58 || "");
  if (!pk || pk.length !== 32 || !sig || sig.length !== 64) return { ok: false, reason: "bad key or signature encoding" };
  const key = createPublicKey({ key: Buffer.concat([SPKI_PREFIX, Buffer.from(pk)]), format: "der", type: "spki" });
  const ok = edVerify(null, Buffer.from(message, "utf8"), key, Buffer.from(sig));
  return ok ? { ok: true, reason: null } : { ok: false, reason: "signature does not match the wallet" };
}
