# Tinted

A Solana Perps and Prediction Markets Hackathon entry, December 2026.

> Trade Phoenix perps and Jupiter prediction markets from a second wallet that is funded through a
> zero-knowledge pool, so no on-chain transfer ties it to the wallet you are known by.

## Why we built it

On Solana your trades are public and they carry your wallet's name. If that wallet is known (it holds
a .sol name, it is the wallet you post on X, it paid a team or it received a salary), anyone can see
your perp size, your leverage, where you get liquidated and which way you bet on the next Fed
meeting. They can copy you, trade against your stop or just watch.

The usual fix is a fresh wallet. It does not work: the first USDC transfer from your main wallet into
it links the two for good, and every explorer shows the link.

Tinted moves the money through Privacy Cash instead. Your main wallet deposits into a shared pool;
the pool pays out to your Tinted wallet through a relayer, with a zero-knowledge proof. On chain, the
payout names no depositor.

## Using it

Four buttons, and two signatures from the main wallet to get going (a later session asks for one more signature to unlock):

1. **Connect wallet.** Phantom, Solflare or Backpack.
2. **Get started.** The main wallet signs one message. That signature encrypts a new Tinted wallet
   made in the browser. Nothing is sent on chain.
3. **Add funds.** One approval deposits USDC, plus a little SOL for network fees, into the Privacy
   Cash pool. Everything after that runs by itself: the relayer pays both out to the Tinted wallet,
   the Tinted wallet opens its Phoenix account and moves the USDC in as margin. The steps are saved,
   so a closed tab continues where it stopped, and each step checks the chain before it acts.
4. **Trade.** Perps: chart, order book, trades, market and limit orders, isolated margin, leverage,
   take-profit and stop-loss. Predictions: every active Jupiter event, searchable, Yes or No.
   Portfolio: total value, open positions with close, TP/SL, sell and claim, closed trades with P&L.

**Cash out** is one click. It runs Phoenix to the Tinted wallet, the Tinted wallet into the pool,
and the pool to the main wallet. The main wallet never signs.

Settings: an optional one-hour wait before money moves out of the pool, and a switch to trade from
the main wallet directly when privacy is not needed.

## What an observer sees

| | Public on chain | Not public |
|---|---|---|
| Add funds | Your main wallet deposited this amount into the pool | Where it went |
| Pool to Tinted wallet | The Tinted wallet received this amount from the pool, paid by the relayer | Which deposit it came from |
| Trading | Every Phoenix and Jupiter trade of the Tinted wallet | That it belongs to your main wallet |
| Cash out | Your main wallet received this amount from the pool | Which Tinted wallet sent it |

What still links them, and what we tell users in the app: amounts and timing. 500 USDC in at 14:02
and 497.87 out at 14:05 is easy to pair. Round amounts, other people's deposits in between and time
help. The Privacy Cash relayer serves the Merkle proofs a client asks for, so it can see which notes
one client spends. Sending USDC straight from the main wallet to the Tinted wallet links them
forever, and the app never does it.

## How it is built

Next.js 16 and React 19. Almost everything runs in the browser; the server only relays APIs that
need a key.

**Phoenix perps** (`src/lib/perps`). The Phoenix TypeScript SDK `@ellipsis-labs/rise` 0.13
(`createPhoenixClient` on `https://perp-api.phoenix.trade`) provides market data, WebSocket streams
for prices, candles, book and trades, and the instructions:

- `api.orders().placeIsolatedMarketOrder`, `placeIsolatedLimitOrder` and
  `placeIsolatedLimitOrderWithConditionals` (each market gets its own isolated subaccount at the
  chosen leverage, so one bad trade cannot drain the account)
- take-profit and stop-loss as Phoenix trigger orders, cancels, deposits and withdrawals of USDC, and
  trader account activation on first use

Every order is simulated before the user is asked to place it.

**Jupiter prediction markets** (`src/lib/predictions`, `src/server/predictions`). The browser calls
`/api/predictions/...`, a relay to `https://api.jup.ag/prediction/v1` that adds `JUPITER_API_KEY` and
passes on only an allow-list of documented endpoints:

- read: `GET /events`, `/events/search`, `/events/{id}/markets`, `/orderbook/{market}`,
  `/positions`, `/history`, `/trades`
- trade: `POST /orders` returns a transaction Jupiter has already co-signed; the Tinted wallet adds
  its signature and `POST /execute` lands it; `DELETE /positions/{pubkey}` closes;
  `POST /positions/{pubkey}/claim` claims winnings

The server also keeps its own search index of every active event, because Jupiter's search returned
events without markets.

**Privacy Cash** (`src/lib/privacy/cash`). The official SDK `privacycash` 1.3.3, program
`9fhQBbumKEFuXtMBDw8AaQyAjCorLGJQiS3skWZdQyQD`, relayer `api3.privacycash.org`:

- one shielded pool per token, a Poseidon Merkle tree of note commitments; notes are stored on chain
  encrypted with AES-GCM under the owner's key
- every move is one Groth16 proof (circuit `transaction2`), generated in the browser
- deposits (`depositSPL`, `deposit`) are signed and paid by the main wallet
- withdrawals (`withdrawSPL`, `withdraw`) are signed and paid by the relayer; the proof pins
  recipient, amount and fee
- the Tinted wallet signs Privacy Cash's fixed sign-in text with its own key, so it owns its private
  balance, and the same key opens that balance on privacycash.org
- the relayer's live terms (fee, minimum, pool size, deposit limits) are read once a minute and shown
  before every confirm

**The Tinted wallet** (`src/lib/privacy/vault.ts`, `session.ts`). A 32-byte ed25519 seed made in the
browser, encrypted with AES-256-GCM in localStorage. The encryption key comes from the main wallet's
signature over a fixed Tinted message (HKDF-SHA256), or from a passphrase (PBKDF2-SHA256, 600,000
rounds). While unlocked, the seed is re-encrypted under a non-extractable key in IndexedDB for the
tab's session. It can be backed up encrypted or exported to Phantom.

**RPC** (`src/app/api/rpc`). A JSON-RPC proxy with a method allow-list, so the browser never sees the
RPC key. `SOLANA_RPC_URL` points it at a Helius endpoint; the public mainnet endpoint is the fallback.

**Privacy Rings, tried and set aside.** We first built the same flow on Helius Privacy Rings
(`@heliuslabs/spr`) and then checked on mainnet whether it unlinks the two wallets. It does not
today: deposits carry the recipient's public key in plain, and the anonymous rail needs a ring
program that is not activated on mainnet. The evidence and a script that re-checks it are in
`docs/privacy-rings.md` and `scripts/rings-anon-check.ts`. The Rings backend stays in the code behind
`NEXT_PUBLIC_TINTED_PRIVACY=rings`; Privacy Cash is the default.

## Built during the hackathon

Everything. The first commit was made on 2026-12-07 at 10:01 CET; there was no earlier code base. Part of the Privacy Rings backend reuses wallet and Rings helper code the author
had written before. In order:

- 10:01 to 10:22: Next.js scaffold, privacy and predictions module contracts, the trading terminal on
  live Phoenix markets, the Rings backend, the name Tinted
- 10:30 to 10:45: own prediction search index, partner logos, the Privacy Cash backend, the Rings
  linkability finding and its mainnet check script
- 10:56 to 11:15: terminal redesign with the account band and automatic funding, brand and landing
  page, market strip and Cmd+K palettes
- 11:25 to 11:53: icons for all 115 Phoenix markets, the one-button money flow with resumable jobs
  and one-click cash out, the portfolio, and the phone layout
- 11:53 to 12:16: phone layout for the terminal, number formatting, unlock message in Tinted's own
  words, final screenshots
- 12:17 to 12:48: the Film T mark and wordmark, coin logos and a market switcher on the landing, the
  header and market tape
- 12:47 to 12:52: fees (a Phoenix Flight builder fee on perps, 1% on predictions) and the scripts
  that register the builder and set up the fee wallet
- 12:58 to 13:10: charts that draw on the first frame (a server seed, a shared candle cache and a
  browser copy), markets through a shared server cache, deployment in Frankfurt
- 13:04: the $TINTED page with the fee flow
- 13:32 to 14:08: X link, launch graphics, the live price backdrop behind the hero
- 14:24 to 15:28: share images, favicon, manifest, robots and sitemap, the demo video

The public repository is a clean copy with fresh history, so the times above come from the working
repository. Work continues until the deadline on 2026-12-08.

## State at submission

| | |
|---|---|
| Phoenix prices, candles, book, trades, funding | Live, streamed |
| Jupiter events, markets, order books | Live |
| Phoenix orders, TP/SL, deposits, withdrawals | Built and simulated on mainnet (`npm run simulate`), sent when the user signs. Not yet run with real money |
| Jupiter prediction buys, sells, claims | Built and simulated on mainnet (`scripts/predictions-simulate.ts`). Not yet run with real money |
| Privacy Cash deposits | Real proofs built and simulated on mainnet (`npm run privacy-cash-check`). Not yet sent with real money |
| Privacy Cash withdrawals through the relayer | Quotes read live; the SDK path was run with an empty private balance and stops before the relayer as it should. Not yet run with real money |
| Full flow with real funds | The owner's real-money test is still to do |

**Fees.** Tinted's own fees are 0.05% on perps, charged as a Phoenix Flight builder fee on routed
orders (`src/lib/perps/flight.ts`), and 1% on predictions, sent as a separate USDC transfer after a
fill (`src/lib/predictions/tinted-fee.ts`). Both show in the order ticket before the user confirms.
They switch on once the builder account is registered on mainnet and its address is set
(`NEXT_PUBLIC_TINTED_FLIGHT_BUILDER`, `NEXT_PUBLIC_TINTED_FEE_WALLET`); until then the code charges
nothing. Every product fee goes to buying back and burning $TINTED, the planned token, whose own 3%
trading fee splits 0.5% buyback, 0.5% to the week's top traders, 0.6% Meteora and 1.4% team. The
model is on `/token`. The token is not launched and the buyback keeper is not built yet.

Users also pay Privacy Cash's withdrawal fee (0.35% + 0.376 USDC at the time of writing, minimum
withdrawal 2 USDC), Phoenix's trading fees and Solana network fees. Jupiter's smallest prediction
order is $5. Jupiter refuses prediction orders from some regions, so the server that builds them runs
in Frankfurt.

## Partners

- **Solana**: everything settles here.
- **Phoenix**: perps, through `@ellipsis-labs/rise` and Phoenix's API and streams.
- **Jupiter**: the Prediction Market API.
- **Privacy Cash**: the zero-knowledge pool that separates the two wallets.
- **Helius**: RPC, and the Privacy Rings research.
- **Meteora**: where $TINTED is planned to launch.

## Team

Built solo. X: [@tintedtrade](https://x.com/tintedtrade)

## Links

- Site: [tinted.trade](https://tinted.trade)
- Repository: [github.com/tinted-trade/tinted](https://github.com/tinted-trade/tinted)
- Video: [tinted.trade/tinted-demo.mp4](https://tinted.trade/tinted-demo.mp4)
- X: [@tintedtrade](https://x.com/tintedtrade)
