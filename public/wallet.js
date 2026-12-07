// Wallet Standard discovery (the protocol behind @wallet-standard/app), no dependencies.
// Works with Phantom, Solflare, Backpack and any wallet that registers itself on the page.

const found = [];
const listeners = new Set();
const api = Object.freeze({
  register(...wallets) {
    for (const w of wallets) if (!found.includes(w)) found.push(w);
    for (const fn of listeners) fn();
    return () => {};
  },
});

window.addEventListener("wallet-standard:register-wallet", (e) => {
  try {
    e.detail(api);
  } catch {
    /* a broken wallet extension must not break the page */
  }
});
try {
  window.dispatchEvent(new CustomEvent("wallet-standard:app-ready", { detail: api }));
} catch {
  /* ignore */
}

const isSolanaWallet = (w) =>
  (w.chains || []).some((c) => String(c).startsWith("solana:")) && w.features && w.features["standard:connect"] && w.features["solana:signMessage"];

export function solanaWallets() {
  return found.filter(isSolanaWallet);
}

export function onWalletsChanged(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Connect and return { wallet, account, address }. */
export async function connect(wallet) {
  const { accounts } = await wallet.features["standard:connect"].connect();
  const account = (accounts || wallet.accounts || []).find((a) => (a.chains || []).some((c) => String(c).startsWith("solana:"))) || (accounts || [])[0];
  if (!account) throw new Error("The wallet did not share an account.");
  return { wallet, account, address: account.address };
}

/** Ask the wallet to sign a plain-text message. Returns the 64-byte Ed25519 signature. */
export async function signMessage(conn, text) {
  const message = new TextEncoder().encode(text);
  const out = await conn.wallet.features["solana:signMessage"].signMessage({ account: conn.account, message });
  const first = Array.isArray(out) ? out[0] : out;
  const sig = first.signature;
  if (!sig || sig.length !== 64) throw new Error("The wallet returned no signature.");
  return sig;
}
