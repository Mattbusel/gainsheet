// Every report is a signed statement. The payload is a JSON string; the signature is a qstate hybrid
// post-quantum signature (ML-DSA-65, FIPS 204 + SLH-DSA-SHA2-128s, FIPS 205) over its exact UTF-8 bytes.
// Both halves must verify. Tax records are kept for years, so the seal has to outlast a quantum computer:
// SLH-DSA rests only on hash functions, ML-DSA on lattices, and a forger would have to break both.
import { readFileSync } from "node:fs";
import * as q from "./qstate/qstate_notary_wasm.js";

export const SUITE = "mldsa65+slh-sha2-128s";
export const CONTEXT = "gainsheet.report.v1";
export const ENVELOPE_VERSION = "gainsheet-statement/1";
export const LIBRARY = "qstate 0.1.0 (crates.io/crates/qstate), WebAssembly build from github.com/Mattbusel/qstate-notary";

let state = null;
function keys() {
  if (state) return state;
  q.initSync({ module: readFileSync(new URL("./qstate/qstate_notary_wasm_bg.wasm", import.meta.url)) });
  const hex = process.env.GAINSHEET_QSTATE_SEED;
  if (!hex || !/^[0-9a-fA-F]{64}$/.test(hex)) throw new Error("GAINSHEET_QSTATE_SEED (64 hex chars) is not set");
  const seed = Buffer.from(hex, "hex");
  const pk = Buffer.from(q.public_key(seed, SUITE));
  state = { seed, pk, fingerprint: Buffer.from(q.fingerprint(pk)).toString("hex") };
  return state;
}

export function publicKey() {
  const k = keys();
  return { suite: SUITE, suite_name: q.suite_name(SUITE), context: CONTEXT, public_key_b64: k.pk.toString("base64"), fingerprint: k.fingerprint, library: LIBRARY };
}

export function envelope(payload) {
  const k = keys();
  const text = JSON.stringify(payload);
  const t0 = performance.now();
  const sig = Buffer.from(q.sign(k.seed, SUITE, Buffer.from(text, "utf8"), Buffer.from(CONTEXT)));
  const signMs = Math.round(performance.now() - t0);
  return { env: { v: ENVELOPE_VERSION, suite: SUITE, context: CONTEXT, key: k.fingerprint, payload: text, sig: sig.toString("base64") }, sign_ms: signMs, sig_bytes: sig.length };
}

/** Server-side check with the same WASM build. Returns { ml_dsa, slh_dsa, valid, key_matches }. */
export function verifyEnvelope(env) {
  const k = keys();
  if (!env || typeof env.payload !== "string" || typeof env.sig !== "string") return { ml_dsa: false, slh_dsa: false, valid: false, key_matches: false };
  let mask = 0;
  try {
    mask = q.verify(k.pk, Buffer.from(env.payload, "utf8"), Buffer.from(env.context || CONTEXT), Buffer.from(env.sig, "base64"));
  } catch {
    mask = 0;
  }
  return { ml_dsa: (mask & 1) === 1, slh_dsa: (mask & 2) === 2, valid: mask === 3, key_matches: env.key === k.fingerprint };
}
