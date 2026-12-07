// Coingecko API client. The key lives only in the server environment (COINGECKO_API_KEY on Vercel);
// it never reaches the browser, a response or the signed statement.

function endpoint() {
  const pro = process.env.COINGECKO_API_KEY || process.env.CG_PRO_API_KEY;
  if (pro) return { base: "https://pro-api.coingecko.com/api/v3", header: "x-cg-pro-api-key", key: pro };
  throw new Error("Set COINGECKO_API_KEY (Analyst plan or above: the wallet endpoints are not on the free Demo plan)");
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class CgError extends Error {
  constructor(status, message, path) {
    super(message);
    this.status = status;
    this.path = path;
  }
}

/** A call counter per report, so the statement can list exactly which endpoints were used. */
export function makeClient() {
  const calls = new Map();
  async function get(path, params = {}) {
    const { base, header, key } = endpoint();
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => [k, String(v)])).toString();
    const shown = path + (qs ? "?" + qs : "");
    const route = path.replace(/\/wallets\/[^/]+/, "/wallets/{address}").replace(/\/tokens\/multi\/[^/?]+/, "/tokens/multi/{addresses}");
    calls.set(route, (calls.get(route) || 0) + 1);
    let lastStatus = 0;
    let lastMsg = "";
    for (let attempt = 0; attempt < 4; attempt++) {
      let res;
      try {
        res = await fetch(base + shown, { headers: { [header]: key, accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
      } catch (e) {
        lastMsg = String(e.message || e);
        await sleep(500 * (attempt + 1));
        continue;
      }
      if (res.status === 429 || res.status >= 500) {
        lastStatus = res.status;
        await sleep(700 * (attempt + 1));
        continue;
      }
      const body = await res.json().catch(() => null);
      if (res.status !== 200) throw new CgError(res.status, body?.status?.error_message || body?.error || `Coingecko HTTP ${res.status}`, path);
      return body;
    }
    throw new CgError(lastStatus || 502, lastMsg || `Coingecko HTTP ${lastStatus}`, path);
  }
  return { get, calls };
}
