![Tinted](content/screens/landing-v2-1440-hero.png)

# Tinted

Privacy. Perps. Predictions.

Your main wallet is public, and so is everything it trades. Tinted gives you a second wallet for
trading Phoenix perps and Jupiter prediction markets, and funds it through the Privacy Cash pool, so
there is no on-chain transfer from one to the other.

A Solana Perps and Prediction Markets Hackathon entry, December 2026. The write-up for judges is in
[SUBMISSION.md](SUBMISSION.md).

Site: [tinted.trade](https://tinted.trade) · X: [@tintedtrade](https://x.com/tintedtrade) · Video: [tinted.trade/tinted-demo.mp4](https://tinted.trade/tinted-demo.mp4)

## The terminal

![Perps on Phoenix](content/screens/terminal-perps-1512.png)

Phoenix perps with a live chart, order book and trades; market and limit orders on isolated margin,
take-profit and stop-loss. `/trade/predictions` lists every active Jupiter event with Yes and No.

![Portfolio](content/screens/portfolio-overview-1512.png)

`/trade/portfolio` shows one total across the Tinted wallet, Phoenix and prediction positions, with
close, TP/SL, sell and claim in place.

## The money path

```
main wallet ──deposit──▶ Privacy Cash pool ──relayer + ZK proof──▶ Tinted wallet ──▶ Phoenix / Jupiter
main wallet ◀──relayer + ZK proof── Privacy Cash pool ◀──deposit── Tinted wallet ◀── cash out
```

- The main wallet signs a message once to create the Tinted wallet, and one deposit to add funds.
- The rest runs by itself: payout from the pool, Phoenix account, margin deposit.
- Cash out needs no signature from the main wallet.
- The Tinted wallet's key is made in your browser and stored there encrypted. No server holds it.

## Run it

Node 24.

```bash
npm install          # also copies the Privacy Cash proving circuit into public/privacy-cash
npm run dev          # http://localhost:3330
npm run typecheck
npm run build && npm start
```

Pages: `/` (landing), `/trade` (perps), `/trade/predictions`, `/trade/portfolio`, `/token` (where fees go).

Without any keys it runs against the public Solana RPC and Jupiter's keyless limit, which is slow.
For real use, copy `.env.example` to `.env.local` and fill in the variables below.

Mainnet checks that sign and send nothing:

```bash
npm run simulate                                         # Phoenix: activation, order with TP/SL
node --experimental-strip-types scripts/predictions-simulate.ts --usd 5
npm run privacy-cash-check                               # Privacy Cash terms, proofs, simulated deposits
node --experimental-strip-types scripts/rings-anon-check.ts --scan 300
```

Fee setup, for the operator only. Both simulate unless given `--send`, and read the treasury wallet
from `~/.config/solana/tinted-wallets.env` (or `--env <file>`):

```bash
node --experimental-strip-types scripts/flight-register.ts   # register the Phoenix Flight builder
node --experimental-strip-types scripts/treasury-setup.ts    # create the fee wallet's USDC account
```

On localhost, `?devwallet=key` adds a stand-in wallet that never signs a transaction, for clicking
through the flow without an extension. It does not exist in a production build.

## Configuration

| Variable | Side | Use |
|---|---|---|
| `SOLANA_RPC_URL` | server | RPC behind `/api/rpc`; a Helius endpoint is recommended |
| `JUPITER_API_KEY` | server | Jupiter Prediction Market API, added by the relay |
| `HELIUS_API_KEY` | server | Only for the Privacy Rings backend (indexer and prover) |
| `NEXT_PUBLIC_TINTED_PRIVACY` | client | `rings` switches to the Privacy Rings backend; Privacy Cash otherwise |
| `TINTED_SPONSOR_KEY` | server | Rings only: a wallet that pays a withdrawal's network fee. A secret key: keep it out of git |
| `TINTED_LOOKUP_TABLE` | server | Rings only: an address lookup table |
| `NEXT_PUBLIC_TINTED_FLIGHT_BUILDER` | client | Phoenix Flight builder authority (the treasury) for the perps fee. Unset: no perps fee |
| `NEXT_PUBLIC_TINTED_FEE_WALLET` | client | Wallet that receives the 1% prediction fee. Unset: no prediction fee |

Keys stay on the server: `src/server/guard.ts` strips them from every error and response.

Host the server outside the US, South Korea and Australia: Jupiter refuses prediction orders from
those regions, and the orders are built server-side.

## Where things are

The code calls the Tinted wallet the "desk" and the user's own wallet "main".

| Path | |
|---|---|
| `src/app` | pages; `src/app/api` holds the server relays (RPC, Jupiter, Phoenix candles and markets, privacy) |
| `src/lib/perps` | Phoenix client, streams, order instructions |
| `src/lib/predictions`, `src/server/predictions` | Jupiter client, relay and search index |
| `src/lib/privacy/cash` | Privacy Cash backend (default) |
| `src/lib/privacy/engine.ts`, `rings.ts` | Privacy Rings backend (optional) |
| `src/lib/privacy/vault.ts`, `session.ts` | the Tinted wallet's encrypted key |
| `src/lib/funds.ts` | add funds and cash out as resumable jobs |
| `src/components/portfolio` | portfolio |
| `src/components/landing`, `src/components/token` | the landing page and `/token` |
| `src/lib/fees.ts`, `src/lib/token.ts` | Tinted's fees and the $TINTED fee split |
| `src/styles/tokens.css` | colours, type and motion |
| `src/brand.ts` | name, copy and partner list in one place |
| `docs/privacy-rings.md` | why Privacy Rings does not unlink the two wallets on mainnet today |

## What Tinted does not promise

- **Amounts and timing can still link the wallets.** A deposit of 500 and a payout of 497.87 a few
  minutes later pair up easily. Use round amounts, wait, and let others use the pool in between.
- **The pool is only as private as it is busy.** Fewer deposits mean fewer people to hide among.
- **The relayer sees which notes a client spends**, because it serves the Merkle proofs.
- **Trades are public.** Tinted hides who owns the Tinted wallet, not what it does.
- **Not tested with real money yet.** Orders, deposits and payouts are built and simulated on mainnet;
  the first end-to-end run with real funds is still to come.
- **Your browser holds the key.** Clearing site data without a backup loses the Tinted wallet. Make
  the encrypted backup in Settings.
- Privacy Cash can screen depositing wallets and change its fees. Phoenix and Jupiter can change
  their markets and rules. Not financial advice.

Not affiliated with Solana, Phoenix, Jupiter, Privacy Cash or Helius.

MIT licensed. See [LICENSE](LICENSE).
