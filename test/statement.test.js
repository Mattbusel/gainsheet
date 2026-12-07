import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, generateKeyPairSync, sign as edSign } from "node:crypto";

process.env.GAINSHEET_QSTATE_SEED = randomBytes(32).toString("hex"); // throwaway key for the test
const { envelope, verifyEnvelope, publicKey } = await import("../lib/sign.js");
const { verifyHybrid } = await import("../web/pqverify.js");
const { checkOwnership, proofMessage, b58encode, isAddress } = await import("../lib/sol.js");

const payload = { type: "gainsheet.report/1", wallet: "x", summary: { net_gain: 123.45 }, rows: [] };

test("statement signed by the WASM build verifies with the independent pure-JS verifier", () => {
  const { env, sign_ms, sig_bytes } = envelope(payload);
  assert.equal(sig_bytes, 2 + 3309 + 7856);
  assert.ok(sign_ms >= 0);
  assert.deepEqual(verifyEnvelope(env), { ml_dsa: true, slh_dsa: true, valid: true, key_matches: true });
  const pk = Buffer.from(publicKey().public_key_b64, "base64");
  const r = verifyHybrid(pk, Buffer.from(env.payload, "utf8"), env.context, Buffer.from(env.sig, "base64"));
  assert.deepEqual(r, { ml_dsa: true, slh_dsa: true, valid: true });
});

test("changing one digit breaks both signatures", () => {
  const { env } = envelope(payload);
  const forged = { ...env, payload: env.payload.replace("123.45", "123.46") };
  assert.equal(verifyEnvelope(forged).valid, false);
  const pk = Buffer.from(publicKey().public_key_b64, "base64");
  const r = verifyHybrid(pk, Buffer.from(forged.payload, "utf8"), forged.context, Buffer.from(forged.sig, "base64"));
  assert.deepEqual(r, { ml_dsa: false, slh_dsa: false, valid: false });
});

test("a different FIPS context string does not verify", () => {
  const { env } = envelope(payload);
  const pk = Buffer.from(publicKey().public_key_b64, "base64");
  assert.equal(verifyHybrid(pk, Buffer.from(env.payload, "utf8"), "other.context", Buffer.from(env.sig, "base64")).valid, false);
});

function wallet() {
  const { publicKey: pub, privateKey } = generateKeyPairSync("ed25519");
  const raw = pub.export({ format: "der", type: "spki" }).subarray(12);
  return { address: b58encode(raw), privateKey };
}

test("ownership proof: the wallet's Ed25519 signature over the Gainsheet message is accepted", () => {
  const w = wallet();
  assert.ok(isAddress(w.address));
  const now = Date.parse("2026-12-07T12:00:00Z");
  const msg = proofMessage(w.address, new Date(now).toISOString(), "abcd");
  const sig = b58encode(edSign(null, Buffer.from(msg), w.privateKey));
  assert.deepEqual(checkOwnership(w.address, msg, sig, now), { ok: true, reason: null });
});

test("ownership proof: another wallet, an edited message or an old proof is rejected", () => {
  const w = wallet();
  const other = wallet();
  const now = Date.parse("2026-12-07T12:00:00Z");
  const msg = proofMessage(w.address, new Date(now).toISOString(), "abcd");
  const sig = b58encode(edSign(null, Buffer.from(msg), w.privateKey));
  assert.equal(checkOwnership(other.address, msg, sig, now).ok, false);
  assert.equal(checkOwnership(w.address, msg.replace("abcd", "abce"), sig, now).ok, false);
  assert.equal(checkOwnership(w.address, msg, sig, now + 16 * 60_000).ok, false);
  assert.equal(checkOwnership(w.address, msg, sig, now + 16 * 60_000, { checkAge: false }).ok, true);
  const otherSig = b58encode(edSign(null, Buffer.from(msg), other.privateKey));
  assert.equal(checkOwnership(w.address, msg, otherSig, now).ok, false);
});

test("addresses: base58 32-byte keys only", () => {
  assert.equal(isAddress("So11111111111111111111111111111111111111112"), true);
  assert.equal(isAddress("0x7942262a7a5637e6eb0eec9b91b55ec232141f87"), false);
  assert.equal(isAddress("hello"), false);
  assert.equal(isAddress("CuRGa2jsjYnuCdXAJBuTPjTuHH33v4rK4JRwmvfSHvVV"), true);
});
