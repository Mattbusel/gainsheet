// End-to-end run of the live app in a real browser (Playwright, Chromium), recorded on video.
// Runs in GitHub Actions (.github/workflows/demo.yml). Writes e2e/out/{shots/*.png, video/*.webm, marks.json, *.json, *.csv}.
//   BASE_URL=https://gainsheet.tensorust.com WALLET=<address> node e2e/demo.mjs
import { chromium } from "playwright";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";

const BASE = process.env.BASE_URL || "https://gainsheet.tensorust.com";
const WALLET = process.env.WALLET || "FgA5FPEsZubcUJqqDadgH35xq7oc8grWeTTYaCqRKm6o";
const OUT = new URL("./out/", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
for (const d of ["shots", "video", "files"]) mkdirSync(OUT + d, { recursive: true });

const marks = {};
const log = [];
let t0 = 0;
const mark = (name) => {
  marks[name] = (Date.now() - t0) / 1000;
  console.log(`${marks[name].toFixed(1)}s ${name}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A visible cursor and a highlight style, for the recording only.
const CURSOR = `
  window.addEventListener('DOMContentLoaded', () => {
    const c = document.createElement('div');
    c.id = '__cursor';
    c.style.cssText = 'position:fixed;z-index:99999;left:0;top:0;width:22px;height:22px;pointer-events:none;transform:translate(-3px,-2px);transition:transform .05s';
    c.innerHTML = '<svg width="22" height="22" viewBox="0 0 24 24"><path d="M3 2l7 19 2.5-7.5L20 11z" fill="#111" stroke="#fff" stroke-width="1.5"/></svg>';
    document.body.appendChild(c);
    document.addEventListener('mousemove', (e) => { c.style.left = e.clientX + 'px'; c.style.top = e.clientY + 'px'; }, true);
    const s = document.createElement('style');
    s.textContent = '.__hl{outline:4px solid #f5b400 !important; outline-offset:4px; border-radius:12px; transition:outline .2s}';
    document.head.appendChild(s);
  });`;

async function moveTo(page, locator, click = true) {
  await locator.scrollIntoViewIfNeeded();
  const b = await locator.boundingBox();
  if (!b) throw new Error("element not visible");
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 20 });
  await sleep(250);
  if (click) await locator.click();
}
async function hl(page, selector, on = true) {
  await page.evaluate(([s, o]) => document.querySelector(s)?.classList.toggle("__hl", o), [selector, on]);
}
async function scrollToEl(page, selector, block = "start") {
  await page.evaluate(([s, b]) => document.querySelector(s)?.scrollIntoView({ behavior: "smooth", block: b }), [selector, block]);
  await sleep(1200);
}

const browser = await chromium.launch();

// ---------- Part 1: paste a wallet, read the report, download, verify, tamper
{
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, locale: "en-GB", recordVideo: { dir: OUT + "video", size: { width: 1280, height: 720 } }, acceptDownloads: true });
  await ctx.addInitScript(CURSOR);
  const page = await ctx.newPage();
  page.on("console", (m) => log.push(`[console] ${m.type()} ${m.text()}`));
  page.on("pageerror", (e) => log.push(`[pageerror] ${e.message}`));
  t0 = Date.now();
  await page.goto(BASE + "/", { waitUntil: "networkidle" });
  await page.mouse.move(640, 600);
  mark("home");
  await page.screenshot({ path: OUT + "shots/01-home.png" });
  await sleep(2500);

  const input = page.locator("#wallet");
  await moveTo(page, input);
  mark("typing");
  await input.pressSequentially(WALLET, { delay: 35 });
  await sleep(600);
  await moveTo(page, page.locator("#currency"), false);
  await hl(page, "#currency");
  mark("currency");
  await sleep(1800);
  await hl(page, "#currency", false);
  await page.selectOption("#currency", "gbp");
  await moveTo(page, page.locator("#year"), false);
  await sleep(900);
  await page.screenshot({ path: OUT + "shots/02-form.png" });
  await moveTo(page, page.locator("#go"));
  mark("submitted");
  await page.waitForSelector("#progress:not([hidden])", { timeout: 10_000 }).catch(() => {});
  await sleep(500);
  await page.screenshot({ path: OUT + "shots/03-progress.png" });
  await page.waitForSelector("#result:not([hidden])", { timeout: 90_000 });
  mark("result");
  marks.result_text = await page.locator("#result .result-head").innerText();
  await page.mouse.move(900, 650, { steps: 10 });
  await sleep(1200);
  await page.screenshot({ path: OUT + "shots/04-summary.png" });
  await sleep(3500);
  await hl(page, ".highlights");
  mark("highlights");
  await sleep(3500);
  await hl(page, ".highlights", false);

  await scrollToEl(page, "#r-unknown", "center");
  await hl(page, "#r-unknown");
  mark("unknown");
  await page.screenshot({ path: OUT + "shots/05-unknown.png" });
  await sleep(5000);
  await hl(page, "#r-unknown", false);

  await scrollToEl(page, "#r-seal", "center");
  await hl(page, "#r-seal");
  mark("seal");
  await page.screenshot({ path: OUT + "shots/06-seal.png" });
  await sleep(5000);
  await hl(page, "#r-seal", false);

  await scrollToEl(page, "#r-table", "start");
  mark("table");
  await page.screenshot({ path: OUT + "shots/07-sales.png" });
  await sleep(3000);
  await moveTo(page, page.locator(".chip[data-f=unknown]"));
  await sleep(2500);
  await moveTo(page, page.locator(".chip[data-f=known]"));
  await sleep(2000);
  await moveTo(page, page.locator(".chip[data-f=all]"));
  await sleep(1000);

  await scrollToEl(page, "#r-cross", "start");
  await moveTo(page, page.locator("#r-cross summary"));
  mark("crosscheck");
  await sleep(800);
  await page.screenshot({ path: OUT + "shots/08-crosscheck.png" });
  await sleep(4500);
  await moveTo(page, page.locator("#r-method summary"));
  await sleep(600);
  await scrollToEl(page, "#r-method", "start");
  mark("method");
  await page.screenshot({ path: OUT + "shots/09-method.png" });
  await sleep(4000);

  await scrollToEl(page, ".actions", "center");
  mark("downloads");
  let dl = page.waitForEvent("download");
  await moveTo(page, page.locator("#dl-csv"));
  const csv = await dl;
  await csv.saveAs(OUT + "files/report.csv");
  await sleep(1200);
  dl = page.waitForEvent("download");
  await moveTo(page, page.locator("#dl-json"));
  const st = await dl;
  const statementPath = OUT + "files/statement.json";
  await st.saveAs(statementPath);
  await sleep(1500);

  // verify page: genuine, then a copy with one number changed
  await moveTo(page, page.locator("header nav a[href='/verify']"));
  await page.waitForLoadState("networkidle");
  mark("verify");
  await sleep(1800);
  await page.locator("#file").setInputFiles(statementPath);
  await page.waitForSelector(".verdict", { timeout: 30_000 });
  mark("verified");
  marks.verify_text = await page.locator("#out").innerText();
  await page.mouse.move(640, 300, { steps: 10 });
  await sleep(500);
  await page.screenshot({ path: OUT + "shots/10-verify.png" });
  await sleep(5000);
  await scrollToEl(page, "#out .card:nth-of-type(2)", "start");
  await page.screenshot({ path: OUT + "shots/11-verify-details.png" });
  await sleep(3500);

  const env = JSON.parse(readFileSync(statementPath, "utf8"));
  const p = JSON.parse(env.payload);
  const before = p.summary.net_gain;
  p.summary.net_gain = Math.round((before - 100) * 100) / 100; // someone "improves" the result by 100
  const forged = { ...env, payload: JSON.stringify(p) };
  const forgedPath = OUT + "files/statement-edited.json";
  writeFileSync(forgedPath, JSON.stringify(forged, null, 1));
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "smooth" }));
  await sleep(1000);
  mark("tamper");
  await page.locator("#file").setInputFiles(forgedPath);
  await page.waitForSelector(".verdict.bad", { timeout: 30_000 });
  mark("tampered");
  await page.mouse.move(640, 320, { steps: 10 });
  await page.screenshot({ path: OUT + "shots/12-tampered.png" });
  await sleep(5000);
  mark("end1");
  const v = page.video();
  await ctx.close();
  marks.video1 = await v.path();
  marks.forged_net_gain = { before, after: p.summary.net_gain };
}

// ---------- Part 2: connect a wallet (Wallet Standard) and sign the ownership proof
// The test wallet below is a real Wallet Standard wallet with a fresh Ed25519 key made in this run
// (Phantom cannot run headless in CI). It has no trading history, so the report is empty; the point is the proof.
const TEST_WALLET = `
(() => {
  const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  const b58 = (u8) => { let n = 0n; for (const b of u8) n = (n << 8n) + BigInt(b); let s = ''; while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; } for (const b of u8) { if (b !== 0) break; s = '1' + s; } return s; };
  if (!window.crypto || !crypto.subtle) return; // only secure pages (not about:blank)
  const ready = (async () => {
    const kp = await crypto.subtle.generateKey({ name: 'Ed25519' }, false, ['sign', 'verify']);
    const pub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
    const account = { address: b58(pub), publicKey: pub, chains: ['solana:mainnet'], features: ['solana:signMessage'] };
    return { kp, account };
  })();
  const icon = 'data:image/svg+xml;base64,' + btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="6" fill="#0b7"/></svg>');
  let accounts = [];
  const wallet = {
    version: '1.0.0', name: 'Test Wallet (CI key)', icon, chains: ['solana:mainnet'],
    get accounts() { return accounts; },
    features: {
      'standard:connect': { version: '1.0.0', connect: async () => { const { account } = await ready; accounts = [account]; return { accounts }; } },
      'standard:events': { version: '1.0.0', on: () => () => {} },
      'solana:signMessage': { version: '1.0.0', signMessage: async ({ message }) => { const { kp } = await ready; const sig = new Uint8Array(await crypto.subtle.sign({ name: 'Ed25519' }, kp.privateKey, message)); return [{ signedMessage: message, signature: sig }]; } },
    },
  };
  const register = (api) => api.register(wallet);
  window.addEventListener('wallet-standard:app-ready', (e) => register(e.detail));
  window.dispatchEvent(new CustomEvent('wallet-standard:register-wallet', { detail: register }));
})();`;
{
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, locale: "en-US", recordVideo: { dir: OUT + "video", size: { width: 1280, height: 720 } }, acceptDownloads: true });
  await ctx.addInitScript(CURSOR);
  await ctx.addInitScript(TEST_WALLET);
  const page = await ctx.newPage();
  page.on("console", (m) => log.push(`[console2] ${m.type()} ${m.text()}`));
  page.on("pageerror", (e) => log.push(`[pageerror2] ${e.message}`));
  const t1 = Date.now();
  const m2 = (n) => (marks["w_" + n] = (Date.now() - t1) / 1000);
  await page.goto(BASE + "/", { waitUntil: "networkidle" });
  await page.mouse.move(640, 600);
  await sleep(1500);
  await moveTo(page, page.locator("#connect"));
  m2("connect");
  await page.waitForSelector("#connected:not([hidden])", { timeout: 15_000 });
  await sleep(1500);
  await page.screenshot({ path: OUT + "shots/13-connected.png" });
  await moveTo(page, page.locator("#go"));
  m2("submitted");
  await page.waitForSelector("#result:not([hidden])", { timeout: 90_000 });
  m2("result");
  await sleep(1500);
  await page.screenshot({ path: OUT + "shots/14-owner-report.png" });
  await scrollToEl(page, "#r-seal", "center");
  await hl(page, "#r-seal");
  await sleep(2500);
  await page.screenshot({ path: OUT + "shots/15-owner-seal.png" });
  await hl(page, "#r-seal", false);
  const dl = page.waitForEvent("download");
  await moveTo(page, page.locator("#dl-json"));
  const st = await dl;
  const ownedPath = OUT + "files/statement-owner.json";
  await st.saveAs(ownedPath);
  await moveTo(page, page.locator("header nav a[href='/verify']"));
  await page.waitForLoadState("networkidle");
  await page.locator("#file").setInputFiles(ownedPath);
  await page.waitForSelector(".verdict", { timeout: 30_000 });
  await scrollToEl(page, "#out .card:nth-of-type(2)", "start");
  m2("verified");
  await sleep(1500);
  await page.screenshot({ path: OUT + "shots/16-owner-verified.png" });
  await sleep(2500);
  const v = page.video();
  await ctx.close();
  marks.video2 = await v.path();
  const own = JSON.parse(JSON.parse(readFileSync(ownedPath, "utf8")).payload).ownership;
  marks.ownership_verified = own?.verified === true;
}

await browser.close();
writeFileSync(OUT + "marks.json", JSON.stringify(marks, null, 1));
writeFileSync(OUT + "browser-log.txt", log.join("\n"));
console.log(JSON.stringify(marks, null, 1));
const errs = log.filter((l) => l.includes("pageerror"));
if (errs.length) {
  console.error(errs.join("\n"));
  process.exit(1);
}
