# Gainsheet

**What did your Solana wallet make this year?** Paste a wallet address (or connect your wallet) and Gainsheet tells you, in plain English and in your own currency: how many times you sold, your total gain or loss, your biggest winner and loser, and every sale matched to what you paid for it. You can download a spreadsheet for your accountant and a statement sealed with a post-quantum signature, which anyone can check for edits.

- Live app: **https://gainsheet.tensorust.com**
- Check a statement: https://gainsheet.tensorust.com/verify
- Built for Long Tail, the Coingecko API x Superteam Solana hackathon (Consumer Apps track). New project, started on 7 Dec 2026. It uses [qstate](https://github.com/Mattbusel/qstate), Tensorust's existing open-source signature library, as a dependency.

| Your result in plain English | Every sale, matched to what you paid |
|---|---|
| ![Summary](docs/screenshots/summary.png) | ![Sales table](docs/screenshots/sales.png) |
| **Sales with no known cost are kept out of the totals** | **Anyone can check the statement wasn't edited** |
| ![Unknown cost](docs/screenshots/unknown.png) | ![Verify page](docs/screenshots/verify.png) |

## Who it is for

Someone who bought and sold a few tokens on Solana this year and now has to tell their tax office (or just themselves) what they made. They don't know what "realised PnL" or "cost basis" mean. They paste their address, pick their currency, and read one sentence:

> So far in 2026 you sold or swapped tokens 34 times. Overall you made a gain of £99.07.

(The example wallet `FgA5…Km6o` in pounds, as shown on 7 Dec 2026. It is a public wallet found through Coingecko pool trades.)

The rest of the page explains that sentence: gains, losses, biggest winner and loser, the sales we could not price (and why), and the full list.

## Try it

1. Open https://gainsheet.tensorust.com.
2. Paste a Solana wallet address, click **Try an example wallet**, or click **Connect wallet** (Phantom, Solflare, Backpack or any Wallet Standard wallet).
3. Pick your currency (it is guessed from your browser) and the year: **2026 so far** or **2025**.
4. Click **Show my gains**. It takes a few seconds.
5. Download the spreadsheet (CSV) or the signed statement. Open `/verify` and drop the statement file in to check it.

## What you get

- **One sentence**: number of sales and the overall gain or loss in your currency.
- **Gains, losses and net** as separate numbers, plus how much came from tokens held more than a year.
- **Biggest winner and biggest loser** by token.
- **Sales we can't price**, listed separately and left out of the totals, with the reason in plain words (for example: the tokens arrived from an exchange, so we can't see what you paid).
- **Every sale**: date, what you sold, what you got, sold for, paid, gain or loss, days held, and a link to the Solana transaction.
- **Spreadsheet (CSV)** for an accountant: one row per sale and purchase lot, with dates acquired and sold.
- **Signed statement** (`.statement.json`) and a **check page** that verifies it in the browser.
- **Proof the wallet is yours** (optional): if you connect your wallet, you sign a short message (no transaction, no fee) and the proof goes inside the signed statement.
- **A cross-check** against Coingecko's own wallet PnL, token by token.

## How Coingecko API is used

Coingecko data drives every number. The key stays on the server (`COINGECKO_API_KEY` in Vercel); the browser only talks to `/api/report`.

| Endpoint | What Gainsheet does with it |
|---|---|
| `GET /onchain/networks/solana/wallets/{address}/trades` | Every swap the wallet made since 1 January of the previous year, fetched in 30-day windows (the endpoint's maximum) with cursor paging, 300 trades per page, 6 windows in parallel. Each trade gives the tokens and amounts on both sides and the USD value at the time: that is the sale price of what you gave and the cost of what you got. |
| `GET /coins/bitcoin/market_chart/range?vs_currency=usd` and `vs_currency=<your currency>` | Daily exchange rates for 24 currencies. The rate on a day is bitcoin's price in your currency divided by its price in USD that day. Costs use the rate on the day you bought, sale prices the rate on the day you sold. |
| `GET /onchain/wallets/{address}/pnl?networks=solana` | Token names and symbols, and Coingecko's own realised PnL per token, shown next to ours as a cross-check. |
| `GET /onchain/networks/solana/tokens/multi/{addresses}` | Names for any token the PnL list doesn't cover. |
| `GET /onchain/wallets/{address}/balances?networks=solana` | Fallback for the wallet's current balances when Solana RPC is rate-limited. |

A report for a typical wallet makes 25 to 30 calls. Finished 30-day windows and exchange rates are cached in the warm function, and GET reports are cached at Vercel's edge for 10 minutes. Coingecko is credited next to the results, under the table, on the check page, in the footer and inside the CSV and the statement ("Data provided by CoinGecko", linked to coingecko.com/en/api).

**Cross-check result.** On 40 real Solana wallets (7 Dec 2026), 531 of the 574 tokens where Gainsheet saw every purchase matched Coingecko's realised PnL to the cent. The rest differ for reasons the app explains: positions still open (Coingecko averages the cost, Gainsheet uses first in, first out), swaps Coingecko's PnL values differently, and one case where Coingecko's PnL endpoint was missing a buy that its trades endpoint returned.

## How Solana is used

- **Onchain data.** Every number comes from the wallet's swaps on Solana DEXes (Raydium, Orca, Meteora, Pump.fun and others, as indexed by Coingecko). Every row links to its Solana transaction on Solscan. Routed swaps (USDC to SOL to BONK in one transaction) are netted per transaction, so you see what you gave and what you got.
- **Solana RPC.** The server reads the wallet's balances now from Solana mainnet (`getBalance`, and `getTokenAccountsByOwner` for both the SPL Token and Token-2022 programs). Balance now minus what the swaps added gives what the wallet held before the history starts, so first-in-first-out matching sells those older tokens first, and their sales are honestly marked "cost unknown".
- **Wallet connection and signing.** "Connect wallet" uses the Wallet Standard (`standard:connect`, `solana:signMessage`), so Phantom, Solflare and Backpack work without extra libraries. To prove the wallet is yours you sign a plain-text message (no transaction, no fee). The server checks the Ed25519 signature against the wallet address before it puts the proof into the signed statement, and the check page verifies it again in the browser.

## Why the statement is signed with post-quantum signatures

Tax records are kept for years (six or more in many countries). A statement signed today has to stay unforgeable for that long, including after quantum computers can break the elliptic-curve signatures Solana wallets use.

Every statement is signed with [qstate](https://github.com/Mattbusel/qstate) (crates.io `qstate`), Tensorust's Rust library for hybrid post-quantum signatures, compiled to WebAssembly. The suite is ML-DSA-65 (NIST FIPS 204, lattice-based) plus SLH-DSA-SHA2-128s (NIST FIPS 205, hash-based): both signatures must verify, so a forger would have to break both. qstate's CI validates both halves against NIST ACVP test vectors and fuzzes its decoders; it offers 51 parameter suites (36 hybrid, 3 ML-DSA, 12 SLH-DSA). It has not been audited.

The check page does not trust the server: it re-implements the verification in the browser with [@noble/post-quantum](https://github.com/paulmillr/noble-post-quantum) (`web/pqverify.js`, about 40 lines) and fetches only the public key from `/api/key`.

Measured on this build (7 Dec 2026): public key 1,986 bytes, signature 11,167 bytes. Signing took 952 to 984 ms on Vercel (nine reports; every response reports it as `timing.sign_ms`) and 379 to 389 ms on a desktop PC. A whole report took 1.9 to 3.0 seconds end to end on Vercel (six timed requests). The in-browser check took 31 ms and 50 ms in headless Chromium on a GitHub Actions runner (two demo runs).

## How the numbers are worked out

- **Every swap is a sale.** Swapping token A for token B counts as selling A and buying B, both at the trade's USD value from Coingecko. This is how the US, UK, Canada, Australia and most other tax offices treat crypto-to-crypto swaps.
- **First in, first out (FIFO), per token.** Each sale uses up the oldest purchases first. A sale that spans several purchases becomes several rows in the spreadsheet, each with its own date acquired.
- **Your currency, on the day.** Costs are converted at the rate on the day you bought, sale prices at the rate on the day you sold.
- **Unknown cost stays out.** Tokens that never came through a swap we can see (held before the history starts, or sent in from an exchange or another wallet) have no known cost. Their sales are listed separately with what they sold for and left out of the totals instead of being treated as free.
- **Not included:** network fees, staking rewards, airdrops, NFTs, liquidity-pool deposits, and transfers between your own wallets. Trades Coingecko flags as anomalous are left out.
- **Not tax advice.** Some countries use other matching rules (the UK pools shares, Canada uses average cost). Check the numbers with your accountant.

The engine is pure functions in [`lib/gains.js`](lib/gains.js), unit tested in [`test/gains.test.js`](test/gains.test.js).

## Run it yourself

You need Node.js 22 and a Coingecko API key on the Analyst plan or above (the wallet endpoints are not on the free Demo plan).

```bash
git clone https://github.com/Mattbusel/gainsheet
cd gainsheet
npm install
cp .env.example .env        # then put your Coingecko key and a new seed in .env
npm test                    # 20 unit tests, no network needed
npm run dev                 # http://localhost:3000
```

Make a seed for `.env`: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.

Command line report:

```bash
npm run report -- FgA5FPEsZubcUJqqDadgH35xq7oc8grWeTTYaCqRKm6o --currency eur --year 2026 --out statement.json
```

Deploy to Vercel:

```bash
vercel link --yes --project gainsheet
vercel env add COINGECKO_API_KEY production
vercel env add GAINSHEET_QSTATE_SEED production
vercel deploy --prod
```

## API

| Request | Answer |
|---|---|
| `GET /api/report?wallet=<address>&currency=eur&year=2026` | `{ statement, timing, signature_bytes }`. `statement.payload` is the report JSON (a string); `statement.sig` the signature. Cached 10 minutes. |
| `POST /api/report` with `{ wallet, currency, year, proof: { message, signature } }` | The same, with the wallet-ownership proof inside the signed payload. |
| `GET /api/key` | The public key, suite and fingerprint. |
| `POST /api/verify` with a statement | Server-side check: `{ ml_dsa, slh_dsa, valid, key_matches, ownership }`. |

## Tests

- `npm test` runs 20 tests: FIFO matching, partly used lots, routed-swap netting, dust, unknown cost, starting balances, currency conversion by day, summary totals, statements signed by the WebAssembly build and verified by the independent pure-JS verifier, tamper detection, FIPS context separation, and wallet-ownership proofs.
- `.github/workflows/ci.yml` runs them on every push.
- `.github/workflows/demo.yml` drives the live site in Chromium with Playwright: pastes a wallet, reads the report, downloads the CSV and statement, checks the statement, checks an edited copy (rejected), and connects a Wallet Standard test wallet to sign an ownership proof. The screenshots above come from that run.

## Limits

- Solana only, swaps only, as indexed by Coingecko. History starts on 1 January of the year before the report year.
- Built for people's wallets: a wallet with more than 18,000 swaps in the window is refused as a likely trading bot.
- The starting-balance estimate for SOL also absorbs network fees and SOL sent in or out, since Coingecko's transfer endpoint does not cover native SOL yet.

## Files

```
api/report.js     builds and signs a report       lib/gains.js     FIFO engine (pure)
api/key.js        public key                       lib/report.js    Coingecko + Solana data collection
api/verify.js     server-side check                lib/cg.js        Coingecko client (key stays here)
public/           the app and the check page       lib/sol.js       Solana RPC, addresses, ownership proofs
web/verify.js     in-browser verifier (bundled)    lib/sign.js      qstate signing (WebAssembly)
scripts/          dev server, CLI, build           e2e/demo.mjs     Playwright walkthrough
```

## License

Apache-2.0. Made by [Tensorust](https://tensorust.com). Data provided by [CoinGecko](https://www.coingecko.com/en/api?utm_source=gainsheet&utm_medium=referral).
