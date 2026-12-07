// Helpers shared by the report page and the verify page (formatting, CSV, base58).

export const CURRENCIES = [
  ["usd", "US dollar"], ["eur", "Euro"], ["gbp", "British pound"], ["cad", "Canadian dollar"], ["aud", "Australian dollar"],
  ["nzd", "New Zealand dollar"], ["chf", "Swiss franc"], ["jpy", "Japanese yen"], ["sgd", "Singapore dollar"], ["hkd", "Hong Kong dollar"],
  ["inr", "Indian rupee"], ["brl", "Brazilian real"], ["mxn", "Mexican peso"], ["zar", "South African rand"], ["ngn", "Nigerian naira"],
  ["php", "Philippine peso"], ["myr", "Malaysian ringgit"], ["krw", "South Korean won"], ["sek", "Swedish krona"], ["nok", "Norwegian krone"],
  ["dkk", "Danish krone"], ["pln", "Polish zloty"], ["try", "Turkish lira"], ["aed", "UAE dirham"],
];

const EURO = ["AT", "BE", "HR", "CY", "EE", "FI", "FR", "DE", "GR", "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PT", "SK", "SI", "ES"];
const REGION = { GB: "gbp", CA: "cad", AU: "aud", NZ: "nzd", CH: "chf", JP: "jpy", SG: "sgd", HK: "hkd", IN: "inr", BR: "brl", MX: "mxn", ZA: "zar", NG: "ngn", PH: "php", MY: "myr", KR: "krw", SE: "sek", NO: "nok", DK: "dkk", PL: "pln", TR: "try", AE: "aed" };

/** Best guess at the visitor's currency from the browser language (en-GB -> gbp). */
export function guessCurrency(langs) {
  for (const l of langs || []) {
    const region = (l.split("-")[1] || "").toUpperCase();
    if (EURO.includes(region)) return "eur";
    if (REGION[region]) return REGION[region];
  }
  return "usd";
}

export function money(x, cur, opts = {}) {
  if (x === null || x === undefined) return "—";
  const f = new Intl.NumberFormat(undefined, { style: "currency", currency: cur.toUpperCase(), signDisplay: opts.sign ? "exceptZero" : "auto" });
  return f.format(x);
}

export function qty(x) {
  if (x === null || x === undefined) return "—";
  const a = Math.abs(x);
  const digits = a >= 1000 ? 0 : a >= 1 ? 2 : a >= 0.01 ? 4 : 8;
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: digits }).format(x);
}

export function day(iso) {
  return iso ? iso.slice(0, 10) : "—";
}

export function when(iso) {
  if (!iso) return "—";
  return new Date(iso).toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }) + " UTC";
}

export const short = (a) => (a && a.length > 12 ? `${a.slice(0, 4)}…${a.slice(-4)}` : a);

export const BASIS_TEXT = {
  known: "Known",
  opening: "Unknown: held before the history starts, or sent in from another wallet or exchange",
  none: "Unknown: no record of how the wallet got it",
  unpriced: "Unknown: bought in a swap Coingecko could not price",
  noproceeds: "Unknown: the sale could not be priced",
};

const cell = (v) => {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const plain = (x) => (x === null || x === undefined ? "" : String(x));

/** CSV for an accountant: one row per sale and purchase lot, oldest first, then notes. */
export function toCsv(p, env) {
  const C = p.currency;
  const head = ["Date sold (UTC)", "Date acquired (UTC)", "Token", "Token address", "Amount sold", "Received in the swap", `Proceeds (${C})`, `Cost basis (${C})`, `Gain or loss (${C})`, "Days held", "Cost basis", "Solana transaction"];
  const rows = [...p.rows].sort((a, b) => (a.sold_at < b.sold_at ? -1 : a.sold_at > b.sold_at ? 1 : 0));
  const lines = [head.map(cell).join(",")];
  for (const r of rows) {
    lines.push(
      [
        r.sold_at.replace("T", " ").slice(0, 19),
        r.acquired_at ? r.acquired_at.replace("T", " ").slice(0, 19) : "",
        r.token,
        r.mint,
        plain(r.amount),
        r.received.map((g) => `${g.amount} ${g.token}`).join(" + "),
        plain(r.proceeds),
        plain(r.cost),
        plain(r.gain),
        plain(r.held_days),
        BASIS_TEXT[r.basis] || r.basis,
        r.tx,
      ].map(cell).join(","),
    );
  }
  const s = p.summary;
  const notes = [
    "",
    ["Gainsheet report"],
    ["Wallet", p.wallet],
    ["Period", `${p.period.label} (${p.period.from.slice(0, 10)} to ${p.period.to.slice(0, 10)})`],
    ["Currency", `${C} (${p.currency_name})`],
    ["Sales in period", s.sells],
    [`Net gain or loss on sales with known cost (${C})`, s.net_gain],
    [`Proceeds of sales with unknown cost, left out of the total (${C})`, s.unknown_cost.proceeds],
    ["Matching", p.method.matching],
    ["Exchange rates", p.method.fx],
    ["Unknown cost", p.method.unknown_cost],
    ["Not included", p.method.not_included],
    ["Generated", p.generated_at],
    ["Signed statement", env ? `${env.v}, ${env.suite}, key ${env.key}` : ""],
    ["Source", p.attribution],
    ["Disclaimer", p.disclaimer],
  ];
  for (const n of notes) lines.push(Array.isArray(n) ? n.map(cell).join(",") : n);
  return lines.join("\r\n") + "\r\n";
}

export function download(name, text, type) {
  const blob = new Blob([text], { type });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 1000);
}

export const fileBase = (p) => `gainsheet-${p.wallet.slice(0, 6)}-${p.period.year}-${p.currency}`;

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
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
export function b58decode(s) {
  let n = 0n;
  for (const c of s) {
    const v = B58.indexOf(c);
    if (v < 0) return null;
    n = n * 58n + BigInt(v);
  }
  const out = [];
  while (n > 0n) {
    out.push(Number(n & 255n));
    n >>= 8n;
  }
  for (const c of s) {
    if (c !== "1") break;
    out.push(0);
  }
  return Uint8Array.from(out.reverse());
}
export const isAddress = (s) => typeof s === "string" && s.length >= 32 && s.length <= 44 && b58decode(s)?.length === 32;

export function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}
