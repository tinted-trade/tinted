# $TINTED launch day

Everything is built and has passed simulation on mainnet. On the day, fund one wallet and run one command.
Every command below is a dry run unless it says `--send`. Only the owner runs `--send`.

## Terms

Fixed, and checked against the chain before the token is created:

- Name Tinted, ticker TINTED, supply 1,000,000,000, 6 decimals. Nobody can mint more or change the metadata.
- Meteora Dynamic Bonding Curve, quote SOL, pump style curve: 79.3% of the supply is sold on the curve.
- Trading fee 3% in SOL, on the curve and in the Meteora pool it graduates to.
  Meteora keeps 0.6% of volume. The treasury claims the other 2.4%: 0.5% of volume buys back and burns $TINTED,
  0.5% goes to the week's top traders on the Tinted leaderboard, in SOL to their Tinted wallets, and 1.4% is the team's.
- The graduated pool's liquidity is locked for good. Its fees go to the treasury too.
- 100% of product revenue (the Phoenix Flight builder fee and the 1% prediction fee) buys back and burns $TINTED.

## Decisions for the owner

Each is a flag on `launch.mjs`. Pass the same flags to the dry run and to `--send`.

| Decision | Flag | Default | Earlier launches |
|---|---|---|---|
| Opening fee against snipers | `--open-fee <percent> --decay <seconds>` | 40% at the first block, falling to 3% over 60 s | 40% falling to 3% over 60 s |
| Dev buy | `--buy <SOL>` | none | none, or 1 SOL bought and burned in the launch transaction |
| Graduation | `--graduate <SOL>` | 85 SOL | 85 SOL, pump style curve, locked liquidity |

A dev buy pays the 3% fee, not the opening fee, and everything it buys is burned in the same transaction.
1 SOL buys about 33.58 million TINTED (3.36% of the supply). `--open-fee 3` launches with a flat 3%.

## Before the day

1. Deploy the site so `https://tinted.trade/token/tinted.json` and `https://tinted.trade/token/tinted.png` answer.
   The launch stops if they do not. Both files must stay at those addresses for good.
2. Have a folder with the Meteora SDKs installed, and point the scripts at it:
   `export TINTED_TOKEN_MODULES=<folder>` (it needs `@meteora-ag/dynamic-bonding-curve-sdk`, `@meteora-ag/cp-amm-sdk`,
   `@solana/web3.js`, `@solana/spl-token` and `bn.js` in its `node_modules`). `--modules <folder>` works too.
3. Use a paid RPC on the day: `export SOLANA_RPC_URL=<Helius mainnet URL>`. The public endpoint rate limits.

## Launch day

All commands run from the project folder.

1. Create the launch wallet and add it to `~/.config/solana/tinted-wallets.env`:
   ```
   solana-keygen new --no-bip39-passphrase -o launch.json
   ```
   Add `TINTED_LAUNCH_ADDRESS=<its address>` and `TINTED_LAUNCH_SECRET=<the contents of launch.json>`, then keep launch.json somewhere safe or delete it.
   The treasury (`TINTED_TREASURY_ADDRESS`, `TINTED_TREASURY_SECRET`) is already in that file.
2. Optional, a mint address that ends in "tint":
   ```
   solana-keygen grind --ends-with tint:1
   ```
   Add `TINTED_MINT_ADDRESS` and `TINTED_MINT_SECRET` the same way. Without them the launch makes a fresh mint.
3. Fund the launch wallet: 0.1 SOL, plus the dev buy if there is one. The launch itself costs about 0.03 SOL.
   Send the treasury 0.02 SOL for the network fees of later claims.
4. Dry run, with the flags you decided on:
   ```
   node scripts/token/launch.mjs
   ```
   No line should start with `FAIL`. Before the day the metadata image line fails until the site is deployed.
5. **Owner only.** The launch, the same flags plus `--send`:
   ```
   node scripts/token/launch.mjs --send
   ```
   It creates the config, reads its terms back from the chain and stops unless they match, then sends the mint,
   the pool, the dev buy and its burn as one transaction. It prints the contract address and writes it to
   `src/data/token.json`. If it stops after the config, run the same command again: it picks the config up.

## Right after

1. Deploy the site. `/token` then shows the contract address with a copy button, the buyback wallet, and links to
   DexScreener and Jupiter. No other change is needed: the page reads `src/data/token.json`.
2. Put the contract address in `content/launch-film/TWEETS.md` and `content/graphics/TWEETS.md`.
3. Render the graphics with the address: `node content/launch-kit/render.mjs --ca <mint>`.
4. Set `NEXT_PUBLIC_TINTED_FEE_WALLET` and `NEXT_PUBLIC_TINTED_FLIGHT_BUILDER` to the treasury address where the site
   is built, if they are not set yet, so product fees reach the treasury.

## After launch

One command collects all revenue and pays it out. Run it whenever you like, for example once a week:
```
node scripts/token/keeper.mjs                 dry run: the plan, every step simulated
node scripts/token/keeper.mjs --send          owner only
```
In order, it:

1. claims the token's trading fees to the treasury (from the curve, and after graduation from the locked pool)
2. withdraws the Phoenix Flight builder fees from the treasury's Phoenix account to its USDC account
3. buys back and burns $TINTED with 5/24 of the claimed fees (0.5% of volume), in SOL
4. buys back and burns $TINTED with all USDC in the treasury: the 1% prediction fee and the builder fees
5. pays the team 14/24 of the claimed fees (1.4% of volume), in SOL, to the wallet in `TINTED_TEAM_ADDRESS`
   (`--team <address>` pays another wallet)
6. keeps 5/24 of the claimed fees (0.5% of volume) in the treasury as the top traders' reserve

`scripts/token/leaderboard.mjs` pays that reserve out each week, in SOL, to the week's top traders. It is a dry run
unless the owner adds `--send`:
```
node scripts/token/leaderboard.mjs            dry run: who gets what
node scripts/token/leaderboard.mjs --send     owner only
```

Every run claims everything there is and pays out everything owed, however small (`--min-usd` holds back amounts under
a figure). Keep about 0.02 SOL of its own in the treasury for network fees; the keeper always leaves 0.01 SOL there.

It never pays twice. `scripts/token/payouts.json` records every buyback and team payment, and the keeper only pays
what the claims owe beyond that. With `--send` it goes step by step and stops at the first failure. Run the same
command again to carry on: done steps are not repeated, and a payment that was on its way when it stopped is
checked on the chain first. If it ever asks for `--clear-pending`, follow what it prints.

Each buyback is added to `src/data/token-buybacks.json`. Deploy afterwards and it shows in the log on `/token`.

The steps also run on their own, with the same dry run and `--send`:
```
node scripts/token/claim-fees.mjs                 trading fees to the treasury
node scripts/token/flight-fees.mjs                Flight builder fees to the treasury's USDC
node scripts/token/buy-and-burn.mjs --sol 1       a buyback; --usdc 100 spends USDC
```
A buyback made this way is not in `payouts.json`, so the keeper would spend that share again. After launch, use the
keeper.

## Files

| Path | |
|---|---|
| `scripts/token/launch.mjs` | config, mint, pool, dev buy and burn |
| `scripts/token/claim-fees.mjs` | trading fees to the treasury |
| `scripts/token/buy-and-burn.mjs` | buybacks |
| `scripts/token/flight-fees.mjs` | Flight builder fees to the treasury's USDC |
| `scripts/token/keeper.mjs` | all of the above after launch, in one run |
| `scripts/token/lib.mjs` | shared: wallets file, RPC, sending, logs |
| `src/data/token.json` | the launch record the site reads |
| `src/data/token-buybacks.json` | the buyback log the site reads |
| `scripts/token/claims.json` | every claim sent |
| `scripts/token/flight-claims.json` | every Flight fee withdrawal sent |
| `scripts/token/payouts.json` | every buyback and team payment the keeper made |
| `scripts/token/log/` | every run, dry runs included (not committed) |
| `public/token/tinted.json`, `tinted.png` | token metadata and image |

Dry runs can be simulated as any wallet that holds SOL, before the launch wallet is funded: `--simulate-as <address>`.
`launch.mjs --stand-in-config <address>` also simulates the pool step against a config already on the chain.
