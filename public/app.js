import { CURRENCIES, guessCurrency, money, qty, day, when, short, toCsv, download, fileBase, b58encode, isAddress, esc, BASIS_TEXT } from "/shared.js";
import { solanaWallets, onWalletsChanged, connect, signMessage } from "/wallet.js";

const $ = (id) => document.getElementById(id);
const EXAMPLE = "FgA5FPEsZubcUJqqDadgH35xq7oc8grWeTTYaCqRKm6o";
const PAGE = 25;

const state = { conn: null, payload: null, env: null, meta: null, filter: "all", showAll: false };

// ---------- form setup
const sel = $("currency");
for (const [code, name] of CURRENCIES) sel.add(new Option(`${code.toUpperCase()} · ${name}`, code));
sel.value = guessCurrency(navigator.languages || [navigator.language]);

const params = new URLSearchParams(location.search);
if (params.get("currency") && CURRENCIES.some(([c]) => c === params.get("currency"))) sel.value = params.get("currency");
if (["2025", "2026"].includes(params.get("year"))) $("year").value = params.get("year");
if (params.get("wallet")) $("wallet").value = params.get("wallet");

$("example").addEventListener("click", (e) => {
  e.preventDefault();
  $("wallet").value = EXAMPLE;
  forgetConnection();
  $("form").requestSubmit();
});

$("wallet").addEventListener("input", () => {
  if (state.conn && $("wallet").value.trim() !== state.conn.address) forgetConnection();
});

function forgetConnection() {
  state.conn = null;
  $("connected").hidden = true;
}

// ---------- wallet connect (Wallet Standard)
async function useWallet(w) {
  $("wallet-pick").hidden = true;
  try {
    const conn = await connect(w);
    state.conn = conn;
    $("wallet").value = conn.address;
    $("connected-text").innerHTML = `Connected with <b>${esc(w.name)}</b>: <code>${esc(short(conn.address))}</code>`;
    $("connected").hidden = false;
  } catch (e) {
    showError(`The wallet did not connect: ${e.message || e}`);
  }
}

$("connect").addEventListener("click", () => {
  hide("error");
  const ws = solanaWallets();
  if (!ws.length) {
    showError("No Solana wallet was found in this browser. Install a wallet app such as Phantom, Solflare or Backpack, or simply paste your wallet address above.");
    return;
  }
  if (ws.length === 1) return useWallet(ws[0]);
  const pick = $("wallet-pick");
  pick.innerHTML = "";
  for (const w of ws) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "secondary small";
    b.innerHTML = `${w.icon ? `<img src="${esc(w.icon)}" alt="">` : ""}${esc(w.name)}`;
    b.onclick = () => useWallet(w);
    pick.appendChild(b);
  }
  pick.hidden = false;
});
onWalletsChanged(() => {});

// ---------- run a report
const STEPS = [
  "Reading every swap from Coingecko's Solana data…",
  "Reading the wallet's balances from Solana…",
  "Pricing each swap in your currency on the day it happened…",
  "Matching each sale to what you paid (first in, first out)…",
  "Sealing the statement with a post-quantum signature…",
];

$("form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const wallet = $("wallet").value.trim();
  const currency = sel.value;
  const year = $("year").value;
  hide("error");
  if (!isAddress(wallet)) {
    showError("That doesn't look like a Solana wallet address. It is 32 to 44 letters and numbers, like 7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU.");
    return;
  }
  let proof = null;
  if (state.conn && state.conn.address === wallet && $("prove").checked) {
    const nonce = [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, "0")).join("");
    const message = [
      "Gainsheet ownership proof",
      `Wallet: ${wallet}`,
      "I control this wallet and want it named as mine on my gains report.",
      "Signing this message costs nothing and does not send a transaction.",
      `Issued: ${new Date().toISOString()}`,
      `Nonce: ${nonce}`,
    ].join("\n");
    try {
      const sig = await signMessage(state.conn, message);
      proof = { message, signature: b58encode(sig), wallet_app: state.conn.wallet.name };
    } catch (err) {
      showError(`Signing was cancelled, so the report will not include an ownership proof. (${err.message || err})`);
      return;
    }
  }

  history.replaceState(null, "", `/?wallet=${wallet}&currency=${currency}&year=${year}`);
  show("progress");
  hide("start");
  hide("result");
  let i = 0;
  $("progress-text").textContent = STEPS[0];
  const timer = setInterval(() => {
    i = Math.min(i + 1, STEPS.length - 1);
    $("progress-text").textContent = STEPS[i];
  }, 1400);
  try {
    const res = proof
      ? await fetch("/api/report", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ wallet, currency, year, proof }) })
      : await fetch(`/api/report?wallet=${encodeURIComponent(wallet)}&currency=${currency}&year=${year}`);
    const j = await res.json().catch(() => ({ error: `The server answered ${res.status}.` }));
    if (!res.ok) throw new Error(j.error || `The server answered ${res.status}.`);
    state.env = j.statement;
    state.payload = JSON.parse(j.statement.payload);
    state.meta = { timing: j.timing, signature_bytes: j.signature_bytes };
    state.filter = "all";
    state.showAll = false;
    render();
  } catch (err) {
    show("start");
    showError(err.message || String(err));
  } finally {
    clearInterval(timer);
    hide("progress");
  }
});

$("again").addEventListener("click", () => {
  hide("result");
  show("start");
  history.replaceState(null, "", "/");
  window.scrollTo({ top: 0, behavior: "smooth" });
});

// ---------- render
function render() {
  const p = state.payload;
  const s = p.summary;
  const C = p.currency;
  const m = (x, sign) => money(x, C, { sign });
  const upTo = new Date(p.period.to).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  const periodText = p.period.partial ? `so far in ${p.period.year}` : `in ${p.period.year}`;
  $("r-meta").textContent = `Wallet ${short(p.wallet)} · ${p.period.partial ? `${p.period.year} up to ${upTo}` : p.period.year} · ${C}${p.ownership?.verified ? " · ownership proven" : ""}`;

  if (s.sells === 0) {
    $("r-headline").textContent = `No sales or swaps from this wallet ${periodText}.`;
    $("r-sub").textContent = p.history.swaps
      ? `We found ${p.history.swaps} swaps since ${day(p.history.from)}, but none in this period. Try the other year.`
      : `Coingecko has no swaps for this wallet since ${day(p.history.from)}. If you only hold tokens and never sold or swapped, there is nothing to report.`;
  } else {
    const known = s.sells_fully_known;
    const verb = s.net_gain >= 0 ? "a gain" : "a loss";
    const lead = periodText.charAt(0).toUpperCase() + periodText.slice(1);
    $("r-headline").innerHTML = `${esc(lead)} you sold or swapped tokens <b>${s.sells.toLocaleString()}</b> ${s.sells === 1 ? "time" : "times"}. Overall you made ${verb} of <span class="${s.net_gain >= 0 ? "pos" : "neg"}">${esc(m(Math.abs(s.net_gain)))}</span>.`;
    $("r-sub").textContent =
      known === s.sells
        ? `We know what you paid for every token you sold, so this covers all ${s.sells} sales.`
        : `That total covers the sales where we can see what you paid. ${s.sells - known} ${s.sells - known === 1 ? "sale is" : "sales are"} listed separately below.`;
  }
  $("r-gains").textContent = m(s.total_gains, true);
  $("r-losses").textContent = m(s.total_losses, true);
  const net = $("r-net");
  net.textContent = m(s.net_gain, true);
  net.className = s.net_gain >= 0 ? "pos" : "neg";
  $("r-sells").textContent = s.sells.toLocaleString();

  const hl = [];
  if (s.winner) hl.push(`<div><span>Biggest winner</span><b>${esc(s.winner.symbol)}</b> <b class="pos">${esc(m(s.winner.gain, true))}</b> <span>over ${s.winner.sells} ${s.winner.sells === 1 ? "sale" : "sales"}: sold for ${esc(m(s.winner.proceeds))}, paid ${esc(m(s.winner.cost))}</span></div>`);
  if (s.loser) hl.push(`<div><span>Biggest loser</span><b>${esc(s.loser.symbol)}</b> <b class="neg">${esc(m(s.loser.gain, true))}</b> <span>over ${s.loser.sells} ${s.loser.sells === 1 ? "sale" : "sales"}: sold for ${esc(m(s.loser.proceeds))}, paid ${esc(m(s.loser.cost))}</span></div>`);
  if (s.sells && s.long_term_gain) hl.push(`<div><span>From tokens held one year or less</span><b>${esc(m(s.short_term_gain, true))}</b></div><div><span>From tokens held more than a year</span><b>${esc(m(s.long_term_gain, true))}</b></div>`);
  $("r-highlights").innerHTML = hl.join("");

  const u = s.unknown_cost;
  const ub = $("r-unknown");
  if (u.sells > 0) {
    const list = u.tokens.slice(0, 6).map((t) => `<li><b>${esc(t.symbol)}</b>: ${t.sells} ${t.sells === 1 ? "sale" : "sales"}, sold for ${esc(m(t.proceeds))}</li>`).join("");
    ub.innerHTML = `<h3>${u.sells} ${u.sells === 1 ? "sale is" : "sales are"} not in these totals (sold for ${esc(m(u.proceeds))} in all)</h3>
      <p>We can't see what you paid for these tokens: they were in the wallet before ${esc(day(p.history.from))}, or arrived from an exchange or another wallet rather than through a swap. Rather than guess, we leave them out.</p>
      <p>If you know what you paid, give this list to your accountant. It is also in the spreadsheet, marked "Unknown".</p><ul>${list}</ul>`;
    ub.hidden = false;
  } else ub.hidden = true;

  const fp = state.env.key;
  $("r-seal").innerHTML = `<div class="icon"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#5b3df5" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg></div>
    <div><h3>Sealed with a post-quantum signature</h3>
    <p>This statement is signed with two independent signature schemes at once, ML-DSA-65 and SLH-DSA (NIST FIPS 204 and FIPS 205), using the qstate library. Anyone, like your accountant, can <a href="/verify">check the downloaded statement</a> and see that not a single number was changed.</p>
    <p>Why post-quantum? Tax records are kept for years. This seal is designed to stay unforgeable even after quantum computers can break today's signatures.</p>
    <p>Signing key fingerprint <code>${esc(fp.slice(0, 16))}…</code> · signature ${state.meta.signature_bytes.toLocaleString()} bytes · signed in ${state.meta.timing.sign_ms} ms</p>
    ${p.ownership?.verified ? `<p><b>Ownership proof attached:</b> the wallet's own key signed a message naming this wallet (via ${esc(p.ownership.wallet_app || "a Solana wallet")}). The check page verifies it too.</p>` : ""}</div>`;

  renderTable();
  renderCross();
  renderMethod();
  $("r-disclaimer").textContent = p.disclaimer;
  show("result");
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function filteredRows() {
  const rows = [...state.payload.rows].sort((a, b) => (a.sold_at < b.sold_at ? 1 : a.sold_at > b.sold_at ? -1 : 0));
  if (state.filter === "known") return rows.filter((r) => r.basis === "known");
  if (state.filter === "unknown") return rows.filter((r) => r.basis !== "known");
  return rows;
}

function renderTable() {
  const p = state.payload;
  const C = p.currency;
  const rows = filteredRows();
  const shown = state.showAll ? rows : rows.slice(0, PAGE);
  $("r-count").textContent = `(${p.summary.sells} sales, ${p.rows.length} rows when a sale used tokens from several purchases)`;
  $("r-table").querySelector("tbody").innerHTML =
    shown
      .map((r) => {
        const got = r.received.map((g) => `${qty(g.amount)} ${esc(g.token)}`).join(" + ") || "—";
        const gain = r.gain === null ? `<span class="tag" title="${esc(BASIS_TEXT[r.basis] || "")}">unknown cost</span>` : `<span class="${r.gain >= 0 ? "pos" : "neg"}">${esc(money(r.gain, C, { sign: true }))}</span>`;
        const held = r.held_days === null ? "—" : r.held_days === 0 ? "same day" : `${r.held_days} d`;
        return `<tr><td><a href="https://solscan.io/tx/${esc(r.tx)}" target="_blank" rel="noopener" title="Open on Solscan">${esc(day(r.sold_at))}</a></td><td>${qty(r.amount)} <b>${esc(r.token)}</b></td><td>${got}</td><td class="num">${esc(money(r.proceeds, C))}</td><td class="num">${r.cost === null ? "—" : esc(money(r.cost, C))}</td><td class="num">${gain}</td><td class="num">${held}</td></tr>`;
      })
      .join("") || `<tr><td colspan="7" class="muted">Nothing to show.</td></tr>`;
  const more = $("more");
  more.hidden = rows.length <= PAGE || state.showAll;
  more.textContent = `Show all ${rows.length} rows`;
}

for (const chip of document.querySelectorAll(".chip")) {
  chip.addEventListener("click", () => {
    document.querySelectorAll(".chip").forEach((c) => c.classList.toggle("on", c === chip));
    state.filter = chip.dataset.f;
    state.showAll = false;
    renderTable();
  });
}
$("more").addEventListener("click", () => {
  state.showAll = true;
  renderTable();
});

function renderCross() {
  const p = state.payload;
  const x = p.crosscheck;
  const usd = (v) => money(v, "usd", { sign: true });
  const rows = x.tokens
    .map((t) => `<tr><td>${esc(t.symbol)}</td><td class="num">${esc(usd(t.coingecko_realized_usd))}</td><td class="num">${esc(usd(t.ours_known_usd))}</td><td class="num">${t.ours_unknown_proceeds_usd ? esc(money(t.ours_unknown_proceeds_usd, "usd")) : "—"}</td></tr>`)
    .join("");
  $("r-cross").innerHTML = `<summary>Check our numbers against Coingecko's own wallet PnL</summary>
    <p class="help">${esc(x.note)}</p>
    ${x.tokens_fully_seen ? `<p><b>${x.tokens_agree_to_the_cent} of ${x.tokens_fully_seen}</b> tokens where we saw every purchase match Coingecko's realised PnL to the cent. Differences elsewhere come from tokens that arrived without a swap (Coingecko counts them as free) or from positions still open (Coingecko averages the cost, we use first in, first out).</p>` : ""}
    <div class="kv"><dt>Coingecko realised PnL (all-time, USD)</dt><dd>${esc(usd(x.coingecko_realized_usd))}</dd>
    <dt>Gainsheet, sales with known cost (since ${esc(day(p.history.from))}, USD)</dt><dd>${esc(usd(x.ours_known_usd))}</dd>
    <dt>Gainsheet, proceeds of sales with unknown cost (USD)</dt><dd>${esc(money(x.ours_unknown_proceeds_usd, "usd"))}</dd></div>
    ${rows ? `<div class="table-wrap"><table><thead><tr><th>Token</th><th class="num">Coingecko realised</th><th class="num">Gainsheet (known cost)</th><th class="num">Unknown-cost sales</th></tr></thead><tbody>${rows}</tbody></table></div>` : ""}
    <p class="attribution small">Data provided by <a href="https://www.coingecko.com/en/api?utm_source=gainsheet&amp;utm_medium=referral" target="_blank" rel="noopener">CoinGecko</a>.</p>`;
}

function renderMethod() {
  const p = state.payload;
  const h = p.history;
  const calls = Object.entries(p.sources.coingecko).map(([k, v]) => `<li><code>${esc(k)}</code> × ${v}</li>`).join("");
  const sol = p.sources.solana.methods ? `Solana mainnet RPC (${p.sources.solana.methods.join(", ")}) at slot ${p.sources.solana.slot}` : `Solana RPC was unavailable (${esc(p.sources.solana.error || "")}); balances came from ${esc(p.sources.solana.fallback)}`;
  const opening = h.opening_unknown_cost.slice(0, 8).map((o) => `${qty(o.amount)} ${esc(o.token)}`).join(", ");
  $("r-method").innerHTML = `<summary>How we worked this out</summary>
    <ul>
      <li>${esc(p.method.every_swap_is_a_sale)}</li>
      <li>${esc(p.method.matching)}. ${esc(p.method.routed_swaps)}</li>
      <li>${esc(p.method.fx)}</li>
      <li>${esc(p.method.unknown_cost)}${opening ? ` For this wallet: ${opening}.` : ""}</li>
      <li>${esc(p.method.not_included)}</li>
      <li>History read: ${h.trades.toLocaleString()} trades in ${h.swaps.toLocaleString()} transactions, ${esc(day(h.from))} to ${esc(day(h.to))}. Balances: ${sol}.</li>
      <li>Coingecko endpoints used for this report:<ul>${calls}</ul></li>
    </ul>`;
}

// ---------- downloads
$("dl-csv").addEventListener("click", () => download(`${fileBase(state.payload)}.csv`, toCsv(state.payload, state.env), "text/csv"));
$("dl-json").addEventListener("click", () => download(`${fileBase(state.payload)}.statement.json`, JSON.stringify(state.env, null, 1), "application/json"));
$("print").addEventListener("click", () => {
  state.showAll = true;
  renderTable();
  window.print();
});

// ---------- helpers
function show(id) {
  $(id).hidden = false;
}
function hide(id) {
  $(id).hidden = true;
}
function showError(msg) {
  const el = $("error");
  el.textContent = msg;
  el.hidden = false;
}

if (params.get("wallet") && isAddress(params.get("wallet"))) $("form").requestSubmit();
