# Privacy Rings: can main and desk be unlinked?

"Main" is the user's own wallet; "desk" is the Tinted wallet, as the code calls it.

Checked 7 Dec 2026 against `@heliuslabs/spr` 0.9.0-alpha and mainnet as it was that day.
Re-run the evidence any time with `node scripts/rings-anon-check.ts` (read only, signs nothing).

## Verdict

**Not on mainnet today.** Privacy Rings hides amounts, not who pays whom. The SDK does have a rail
that hides the spender (`proveAnonymousRingTransact`), but it only hides anything for UTXOs bound
to a *ring program*, every ring instruction must be signed by an *activated* ring program through
a CPI, and no ring is activated on mainnet. Activation is governance only. So `rings-anon` was not
built: it would have been a backend that claims privacy it cannot deliver.

## What an observer sees on the rail that works on mainnet

This is the default ring, the one every high-level builder (`buildDepositTransaction`,
`buildTransferTransaction`, `buildWithdrawalTransaction`) uses.

| Step | Public | Hidden |
| --- | --- | --- |
| (a) main deposits into its own private balance | main signs and pays; token amount; deposit `viewTag` = main's 32-byte public key; `recipientOwnerHash` = Poseidon(main's key, main's registered nullifier key) | nothing about the owner |
| (b) private transfer main to desk | main as owner signer of the transaction (or its key in the proof data on the `confidentialEddsa` rail); change and padding outputs tagged with main (account index 0 or inline); desk's output tagged **inline with desk's public key** | amounts, which output holds what, the asset |
| (c) desk withdraws to its own address | desk as owner signer; desk's token account; the amount | the input notes it spent |

The tags are not a builder choice that can be swapped out. On the default rail every output's
owner hash is a public input of the proof (`publishedOwnerFields`, plan `"every"`, in
`dist/client/prover/assembly.js`), and the pool computes it from the instruction's owner tags,
so a tag must be the real owner's key. Padding slots may only name a participant
(`dummyOwnerTag` in `dist/transaction/instructions/transact.js`). Step (b) therefore links main
and desk inside a single transaction. Depositing straight from main into the desk's balance (what
the current `rings` backend does) has the same problem one step earlier: the deposit's view tag is
the desk's key.

Mainnet confirms it. Of the last 300 pool transactions (see "Evidence" below), every `transact`
used the `confidentialSigner` circuit, almost all named their spender, and none used the
anonymous circuit.

## What the anonymous rail would hide

`SprClient.proveAnonymousRingTransact(input)` proves circuit `transfer_eddsa_ring_*` (instruction
circuit `anonymousRingEddsa`). The spender signs the transact digest with Ed25519 and the proof
verifies that signature, so the spender is not a transaction signer. What it then publishes
depends on the inputs (`hiddenOwnerSpend` in `dist/client/prover/assembly.js`):

- **Default-ring inputs** (every UTXO the normal deposit and transfer builders create): the proof
  data carries `defaultOwnerTag`, the spender's Ed25519 public key, in plain. Nothing gained.
- **Ring-bound inputs** (UTXOs with a `ringProgramId`): no owner key is published. The SDK refuses
  (`CLIENT_ANONYMOUS_PUBLISHED_OWNER`) if the spender would show up among the published output
  owners, and ring outputs use the `ringConfidential` scheme, whose owner tag does not enter the
  statement, so a tag no outsider can attribute is allowed. Because main and desk belong to the
  same person, the desk could find its notes by a tag derived from a secret it shares with main.

So an unlinkable path exists **in the protocol**: main `ringDeposit`s into a ring-bound note
(main visible, as it must be), an anonymous ring transfer moves it to a ring-bound note of the
desk (no key of either side visible), and the desk spends it anonymously into a withdrawal to its
own address (desk visible, as it must be).

## Why it cannot be used

1. Ring notes only move through `ringDeposit` (18), `ringTransact` (19) and `ringMergeTransact`
   (20). Each needs the ring's `ring_auth` PDA as a signer, which only the ring program can sign
   in a CPI (`ringTransactAccounts` in `dist/interface/instructions/index.d.ts`). `transact` (16)
   is the default ring only.
2. "An unactivated config refuses every operational ring instruction" (SDK, `RingConfigAccount`).
   On mainnet the protocol config has `ringActivationIsPermissionless: false`; the activation
   authority is Helius governance. There are three ring configs (programs `Ag4v61…`, `Ag6HDT…`,
   `DKNhic…`) and **all three are `activated: false`**. On devnet activation is permissionless and
   eight rings are active, so the rail is a devnet feature for now.
3. Even with an active ring, we would need our own ring program (Rust, audited, deployed) or an
   open one that wraps the CPI for any caller. The SDK ships no builder for `ringDeposit` or
   `ringTransact`: `proveAnonymousRingTransact` returns proof and instruction data, and wallet
   sync scans by the owner's own key, which is the tag we would be avoiding.

None of this fits before the deadline, and none of it is ours to switch on.

## What Helius would have to ship

Any one of these makes a real `rings-anon` backend possible:

- **An open ring on mainnet**: an activated ring program that lets anyone `ringDeposit` and
  `ringTransact` through it, plus SDK builders for it (`buildRingDepositTransaction`, an
  anonymous transfer and an anonymous withdrawal) and wallet sync for ring-bound notes found by a
  tag other than the owner's key.
- **Or the same privacy on the default ring**: let the anonymous circuit spend default-ring notes
  without publishing `defaultOwnerTag`, and let deposits and outputs carry a one-time tag (for
  example a Diffie-Hellman stealth tag the recipient's viewing key can recognise) instead of the
  recipient's public key.

Even then, the edges stay public: the deposit amount, the withdrawal amount and their timing. The
fee payer of the middle step must be neither main nor desk (a sponsor or relayer), the app should
split or round amounts and add delay, and the privacy is only as good as the number of other
people using the same ring.

## Evidence

`node scripts/rings-anon-check.ts --scan 300`, 7 Dec 2026, public mainnet RPC, no Helius key:

```
== 1. the anonymous rail's precondition: an activated ring program
   ring activation permissionless: false  (activation authority Dhf62DbddAc2uDNqnz13W8Z1MpF5MVJ8dvh3Uvhif7Tr)
   ring program Ag4v61FJpf422HEeftGvJoxmzMmQikgVDTZT5E1D9uYe  activated=false  paused=false
   ring program Ag6HDT6nYxn1FqmSWZq59xVXfFyGTYfUSRoHDnoXxNgY  activated=false  paused=false
   ring program DKNhicW6jXV2o5goNqFrKqNTii7ZSP8guZPM2chqYqQp  activated=false  paused=false
   3 ring configs, 0 usable

== 2. default rail deposit: main wallet -> desk's private balance (built, not sent)
   signer and depositor: main (fee payer, account 0)
   desk's Solana public key in plain in the instruction data: yes, at byte 5 (the view tag)
   recipient owner hash (Poseidon of the desk's key and its registered nullifier key) at byte 37

== 3. default rail transfers on mainnet: the last 300 pool transactions
   read 300 transactions: 284 transact, 15 deposit
   transact circuits: confidentialSigner x284
   transacts that name the spender's public key: 278 of 284
   transacts with inline output owner tags: 9 of 284; 11 distinct plain keys, 3 of them registered Rings users
   transacts that name a spender and a different recipient, both in plain: 3 of 284

== verdict
   anonymous rail: NOT available on mainnet (no activated ring program; activation is governance-only)
   default deposit: names the recipient's public key in plain (main -> desk is public)
   default transfers: 278/284 name the spender, 9/284 name an output owner in plain, 3 link two wallets outright; 0 anonymous-rail transacts seen
```

Most mainnet traffic is people moving notes to themselves, so few transfers have a second party
to reveal. Each one that did named its spender (the change tag, account 0) and a registered
Rings user (inline owner tag) in plain. The script prints those signatures and addresses; they
are left out here.

Section 4 of the script (needs `HELIUS_API_KEY` in the environment) asks the mainnet prover
whether it holds the anonymous ring circuit. It cannot change the verdict: the circuit's keys
are pinned in the SDK (`transfer_eddsa_ring_*` in `dist/interface/proving-keys.js`); what is
missing is an activated ring.
