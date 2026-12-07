// Browser check of a Gainsheet statement. Bundled to public/verify.bundle.js by scripts/build.js.
// 1. qstate hybrid signature: ML-DSA-65 (FIPS 204) AND SLH-DSA-SHA2-128s (FIPS 205) over the payload bytes,
//    re-implemented here with @noble/post-quantum (independent of the server's WebAssembly build).
// 2. Optional ownership proof: Ed25519 signature by the wallet over the proof message (@noble/curves).
import { ed25519 } from "@noble/curves/ed25519.js";
import { verifyHybrid } from "./pqverify.js";
import { money, when, toCsv, download, fileBase, b58decode, esc } from "../public/shared.js";

const $ = (id) => document.getElementById(id);
const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

let keyInfo = null;
async function serverKey() {
  if (!keyInfo) keyInfo = await (await fetch("/api/key")).json();
  return keyInfo;
}

async function check(text) {
  const out = $("out");
  out.hidden = false;
  out.innerHTML = `<div class="card"><div class="spinner"></div><p class="center">Checking both signatures…</p></div>`;
  await new Promise((r) => setTimeout(r, 30));
  let env;
  try {
    env = JSON.parse(text);
    if (env.statement) env = env.statement;
  } catch {
    return bad("This is not a Gainsheet statement file (it is not JSON).");
  }
  if (!env || env.v !== "gainsheet-statement/1" || typeof env.payload !== "string" || typeof env.sig !== "string") return bad("This file is not a Gainsheet statement.");
  const key = await serverKey();
  const pk = b64(key.public_key_b64);
  const t0 = performance.now();
  let r;
  try {
    r = verifyHybrid(pk, new TextEncoder().encode(env.payload), env.context, b64(env.sig));
  } catch {
    r = { ml_dsa: false, slh_dsa: false, valid: false };
  }
  const ms = Math.round(performance.now() - t0);
  const keyOk = env.key === key.fingerprint;
  let p = null;
  try {
    p = JSON.parse(env.payload);
  } catch {
    /* handled below */
  }
  const ok = r.valid && keyOk && p;
  let own = null;
  if (ok && p.ownership) {
    try {
      const sig = b58decode(p.ownership.signature_b58);
      const pub = b58decode(p.wallet);
      const lines = p.ownership.message.split("\n");
      own = lines[1] === `Wallet: ${p.wallet}` && ed25519.verify(sig, new TextEncoder().encode(p.ownership.message), pub);
    } catch {
      own = false;
    }
  }
  render(env, p, r, keyOk, ms, own, key);
}

function bad(msg) {
  $("out").innerHTML = `<div class="card error"><p class="verdict bad">Not a valid statement</p><p>${esc(msg)}</p></div>`;
}

function render(env, p, r, keyOk, ms, own, key) {
  const ok = r.valid && keyOk && p;
  const mark = (b) => (b ? `<span class="pos">✓ valid</span>` : `<span class="neg">✗ fails</span>`);
  let html = `<div class="card ${ok ? "" : "error"}">
    <p class="verdict ${ok ? "ok" : "bad"}">${ok ? "✓ Genuine and unchanged" : "✗ Not valid"}</p>
    <p>${ok ? "This statement was issued by Gainsheet and not a single character of it has been changed since." : keyOk ? "This statement was changed after it was signed. Do not rely on its numbers; ask for the original file or make a fresh report." : "This statement was not signed by Gainsheet's key."}</p>
    <dl class="kv">
      <dt>ML-DSA-65 (NIST FIPS 204)</dt><dd>${mark(r.ml_dsa)}</dd>
      <dt>SLH-DSA-SHA2-128s (NIST FIPS 205)</dt><dd>${mark(r.slh_dsa)}</dd>
      <dt>Signing key</dt><dd>${keyOk ? "Gainsheet" : "unknown key"} <code>${esc(env.key.slice(0, 16))}…</code></dd>
      <dt>Checked</dt><dd>in your browser in ${ms} ms, with @noble/post-quantum (not the server)</dd>
    </dl></div>`;
  if (ok) {
    const s = p.summary;
    const C = p.currency;
    html += `<div class="card" style="margin-top:14px"><h3 style="margin-top:0">What the statement says</h3>
      <dl class="kv">
        <dt>Wallet</dt><dd><code>${esc(p.wallet)}</code></dd>
        <dt>Period</dt><dd>${esc(p.period.label)} (${esc(p.period.from.slice(0, 10))} to ${esc(p.period.to.slice(0, 10))})</dd>
        <dt>Currency</dt><dd>${esc(C)} (${esc(p.currency_name)})</dd>
        <dt>Sales</dt><dd>${s.sells} (${s.sells_fully_known} with known cost)</dd>
        <dt>Net gain or loss</dt><dd><b class="${s.net_gain >= 0 ? "pos" : "neg"}">${esc(money(s.net_gain, C, { sign: true }))}</b> (gains ${esc(money(s.total_gains, C))}, losses ${esc(money(s.total_losses, C))})</dd>
        <dt>Left out (unknown cost)</dt><dd>${s.unknown_cost.sells} sales, sold for ${esc(money(s.unknown_cost.proceeds, C))}</dd>
        <dt>Issued</dt><dd>${esc(when(p.generated_at))}</dd>
        <dt>Data</dt><dd><a href="https://www.coingecko.com/en/api?utm_source=gainsheet&amp;utm_medium=referral" target="_blank" rel="noopener">Data provided by CoinGecko</a>; balances from Solana</dd>
      </dl>
      <h3>Wallet owner</h3>
      ${
        p.ownership
          ? own
            ? `<p class="pos"><b>✓ Proven.</b> The wallet's own key signed this message (Ed25519, checked here in your browser):</p><pre class="msg">${esc(p.ownership.message)}</pre>`
            : `<p class="neg"><b>✗ The ownership proof does not check out.</b></p>`
          : `<p>No ownership proof attached. The report was made from a pasted address, so it shows what the wallet did, not who owns it.</p>`
      }
      <div class="actions"><button id="csv" class="primary">Download the spreadsheet (CSV) from this verified statement</button></div>
    </div>`;
  }
  html += `<p class="help">Public key: <a href="/api/key">/api/key</a>, fingerprint <code>${esc(key.fingerprint)}</code>. Signature: qstate hybrid ${esc(key.suite)} over the UTF-8 bytes of the payload, context <code>${esc(key.context)}</code>.</p>`;
  $("out").innerHTML = html;
  $("out").scrollIntoView({ behavior: "smooth", block: "start" });
  if (ok) $("csv").onclick = () => download(`${fileBase(p)}.csv`, toCsv(p, env), "text/csv");
}

const drop = $("drop");
drop.addEventListener("dragover", (e) => {
  e.preventDefault();
  drop.classList.add("over");
});
drop.addEventListener("dragleave", () => drop.classList.remove("over"));
drop.addEventListener("drop", async (e) => {
  e.preventDefault();
  drop.classList.remove("over");
  const f = e.dataTransfer.files[0];
  if (f) check(await f.text());
});
$("file").addEventListener("change", async (e) => {
  const f = e.target.files[0];
  if (f) check(await f.text());
  e.target.value = "";
});
$("check-paste").addEventListener("click", () => check($("paste").value));
