// Pure-JS verifier for qstate hybrid signatures (the same algorithm the Android app runs on-device).
// qstate signs the bound message  "qstate/v1/hybrid-sig" || 0x00 || version || suite code || u64le(len) || msg
// with both ML-DSA (FIPS 204) and SLH-DSA (FIPS 205), passing the FIPS context string to each.
// Public key = version || suite || ML-DSA vk || SLH-DSA (PK.seed || PK.root); signature = version || suite || ML-DSA sig || SLH-DSA sig.
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { slh_dsa_sha2_128s } from "@noble/post-quantum/slh-dsa.js";

const SUITE_CODE = 0x17; // ML-DSA-65 (nibble 1) + SLH-DSA-SHA2-128s (nibble 7)
const ML_VK = 1952, ML_SIG = 3309, SLH_PK = 32, SLH_SIG = 7856;
const enc = new TextEncoder();

function bound(msg) {
  const pre = enc.encode("qstate/v1/hybrid-sig");
  const out = new Uint8Array(pre.length + 3 + 8 + msg.length);
  out.set(pre, 0);
  let o = pre.length;
  out[o++] = 0;
  out[o++] = 1;
  out[o++] = SUITE_CODE;
  let n = msg.length;
  for (let i = 0; i < 8; i++) {
    out[o++] = n % 256;
    n = Math.floor(n / 256);
  }
  out.set(msg, o);
  return out;
}

/** Returns { ml_dsa, slh_dsa, valid } for a qstate mldsa65+slh-sha2-128s signature. */
export function verifyHybrid(pk, msg, ctx, sig) {
  const okShape = pk.length === 2 + ML_VK + SLH_PK && pk[1] === SUITE_CODE && sig.length === 2 + ML_SIG + SLH_SIG && sig[0] === 1 && sig[1] === SUITE_CODE;
  if (!okShape) return { ml_dsa: false, slh_dsa: false, valid: false };
  const m = bound(msg);
  const context = typeof ctx === "string" ? enc.encode(ctx) : ctx;
  const ml = ml_dsa65.verify(sig.subarray(2, 2 + ML_SIG), m, pk.subarray(2, 2 + ML_VK), { context });
  const slh = slh_dsa_sha2_128s.verify(sig.subarray(2 + ML_SIG), m, pk.subarray(2 + ML_VK), { context });
  return { ml_dsa: ml, slh_dsa: slh, valid: ml && slh };
}
