# Decisions log

## 2 Dec 2026: the Gemini review of BURSE-SPEC.md

Each point was checked against the spec and the sibling Clainova code before deciding.

| Point | Verdict | What changed |
|---|---|---|
| 1. Gallery grew from 277 to 346; Bedrock and Cutaway (dApp track) now have hash-based fallbacks | **Accepted as a wording fix** (count not re-verified by us). | Never claim "0 entries in the gallery" for hash-based keys. Say "none in Post-Quantum AI Agents that we found", and name Bedrock and Cutaway as dApp-track work if asked. |
| 2. `MIGRATE` in Q-Day mode deadlocks with invariant 5 | **Accepted. Real bug.** A NORMAL successor would trust broken signatures again; a fresh Q-Day successor would have a Playbook "younger" than Q-Day and never pay. | `BurseFactory.migrate()` builds the successor from the old vault's own state in the same transaction. A Q-Day vault's successor stays in Q-Day mode, keeps `qdayAt` and the Playbook with its **original** `setAt`. Spent counters, paid invoices and paid Playbook periods are read through `predecessor`, so nothing is paid twice. Tested: `test_qdayMigrationKeepsPlaybookPayingInSuccessor`. Outside Q-Day mode a migration waits 7 days and the guardian can cancel it. Leaving Q-Day mode is not supported (would need the chain's new algorithm); documented. |
| 2b. WOTS checksum padding | **Already right; now tested.** | Three big-endian nibbles, max 0x3C0; `test_checksumDigits`, `test_forwardWalkFails`, known-answer vectors. |
| 3. `MsgOpenEVMWindow` vs `MsgCrossVMCall` | **Accepted.** Clainova's own notes confirm cross-VM calls ran with no window. | The agent sends `payInvoice` over the EVM lane inside its own window (targets = the vault). Cross-VM is not used for agent payments. |
| 3b. Require an agent ML-DSA-87 decision signature in `payInvoice` | **Accepted.** EVM-lane transactions are signed classically; this makes a stolen secp256k1 agent key worth nothing and binds every payment to the agent's journal head. Cost: one extra `pqcVerify`. | `payInvoice` and `payWithApproval` check `decisionDigest(invoiceKey, journalRoot)` against the agent's registered key. Tested: `test_agentDecisionSignatureRequired`. |
| 4. Float handover needs the parent's signature | **Accepted. Real bug.** | `comeOfAge(newFloat, …)` takes a float account the child already owns. No parent step. The parent's Last Key also stops working at the handover. |
| 5. Drop CosmWasm; registry in Solidity | **Accepted.** | `BurseRegistry.sol`: ML-DSA-87-signed registration, 14-day payout-change delay, receipt counter written only by factory-made vaults. |
| 5b. PDF-vs-signed-amount check in `/try/school` | **Accepted** (it was already eval case 10.4.5 in the spec). | The agent reads the attachment as untrusted data; a mismatch routes to `request_guardian_approval`. To build in the agent. |
| Halmos, mobbin, "hackathon-craft" | Not adopted now. Foundry fuzz, invariants and mutation testing first. | — |

## Other decisions made while building

- **The vault is split in two** (BurseVault + BurseAdmin, shared storage, delegatecall) to fit EIP-170's 24 KB limit. Payments, sunsets and Last Keys stay in the vault itself; setup and admin actions run in the shared admin module. Same rules, same storage.
- **The Last Key verifier is one shared contract** (`LastKeyVerifier`), deployed once by the factory.
- **Every ML-DSA path refuses in Q-Day mode before it verifies** (invariant 4), so a forged signature is not even looked at.
- **The guardian's Last Key changes owner at the handover:** the child installs a fresh commitment as the guardian key; the child role key is cleared.

## Envelope: the signature covers the seal (change from spec §9)
The spec signs "the envelope without sig and seal". That leaves the sealed body unsigned: anyone relaying an
envelope could swap in a different seal for the same recipient and the signature would still verify. The
codec (`packages/envelope`) instead puts `sealHash = SHA-256(seal)` inside the signed part, and seals with
the envelope's header digest as AES-GCM AAD (type, chain, vault, sender, recipients, nonce). A swapped seal
fails `verifyEnvelope` ("seal swapped"); a seal moved to another envelope fails to open. Tested in
`tests/unit/envelope.test.mjs`.

## Envelope: ML-KEM-1024-only sealing by default
QoreSeal's default hybrid mode (ML-KEM-1024 + X25519) needs each recipient's signed recipient card for the
X25519 half. Burse seals with `mode: "mlkem"`, so the only key a sender needs is the one registered on chain
with `MsgRegisterKEMKey` and read back with `fetchMlkemPublicKey`. That is fully post-quantum and needs no
side channel. Hybrid stays available through the `mode` argument.

## fUSD lives in the bank until converted
A bank transfer of fUSD arrives as denom `erc20:0x9714…`, which an EVM contract can't spend. Scripts convert with
`MsgConvertCoin` (`diana.convertMsg`, about 600k gas) before any ERC-20 `transfer` into a vault.

## "Play 18 years" runs at five minutes a year, not one
The spec set `secondsPerYear = 60`. On Diana one agent payment (a scoped window, then the vault call) takes
about 12 seconds, and an invoice is payable only in its own period or the next. At 60, a term lasts 20
seconds, so one slow block makes a payment miss its window. At 120 a term lasts 40 seconds and a payment has
80 seconds to land. The whole life takes about 27 minutes (`scripts/demo-life.mjs`).

On 2 Dec, re-running the life on the v3 contracts, Diana was slow (blocks and REST calls several times
slower, and the public RPC answered "too many concurrent requests"). The run fell behind its own clock:
the first term started at age 10.31 instead of 10.04, and the float's term key, set to expire at the end
of that term, was refused by the chain because the term had already ended. The life now runs at
**three minutes a year** (`secondsPerYear = 180`): a term lasts 60 seconds and the whole life about 55
minutes. The v2 run at two minutes a year is kept in `submission/demo-life-v2.json`.

That alone was not enough: the second try's setup took 0.7 of a year, so the first term again began near
its end (age 10.29) and the term key expired before its transaction landed. Two more changes: Amara turns
10 about 3.5 minutes after the trust opens (setup takes 2 to 3 on a slow day), and a term key expires at
the term's end or 2 minutes from now, whichever is later.

The third try started on time (age 10.06) but Diana took 20 to 47 seconds a transaction that evening,
so the first term's steps ran two minutes and Year 7 term 1 was paid at age 10.73, two terms late. The
agent refused it ("not a payable period"), which is the rule working, but it left a missed school fee.
That run was stopped. The life now runs at **five minutes a year** (`secondsPerYear = 300`): a term lasts
100 seconds and the whole life about 90 minutes.

## The life graduates; the Q-Day drill runs on a twin trust
Q-Day mode is one-way by design: only the pre-signed Playbook pays, and leaving it costs a Last Key migration
to a successor that stays in Q-Day mode. So a trust that enters Q-Day mode can't graduate or release, and the
spec's event list (Q-Day at 20, graduation at 22) can't both happen on one vault. The life ends with
graduation, release and the agent retiring. The Sunset 3 drill runs on a twin trust built from the same
contracts (`submission/spike-s2.json`), and the replay shows both, labelled.

## The life's payments use the agent's policy, not the model
In the life every invoice is sealed to the agent's on-chain ML-KEM key, checked by `agent/policy.mjs`,
journaled and ML-DSA-87 signed, and re-checked by the vault. The model is left out so that a 27-minute
on-chain run is repeatable. The model's behaviour is measured separately (`agent/evals`, `scripts/e2e-agent.mjs`).

## Sunset 2 uses key rotation
`MsgMigratePQCKey` needs a governance-started algorithm migration, which a normal account can't start on
Diana. The drill uses the same watcher (`agent/watch.mjs`) with a labelled drill proposal shaped like
Diana's proposal 4. The parties then move with `MsgRotatePQCKey`, which the vault follows without any change
(spike S9).

## Transactions go through Diana's CometBFT RPC, not REST (2 Dec)
On the evening of 2 Dec Diana kept making blocks every 1.5 seconds, but its public REST endpoint took 20
to 30 seconds a call and often timed out, so one native transaction (read the account, broadcast, poll
for the receipt, all over REST) took about 50 seconds, and the fourth life run died on a REST timeout.
`packages/chain/diana.mjs` now broadcasts with `broadcast_tx_sync` and confirms with `/tx` on the CometBFT
RPC (`DIANA_RPC`, default `https://rpc-testnet.qore.host`), reads an account's number once and takes its
sequence from the EVM nonce (cosmos/evm keeps the two equal; checked: 253 and 253). REST stays the
fallback for each step and for module reads, with a 30-second timeout. One transaction now takes about
9 seconds. The judges' doors use the same path. EVM reads now wait at most 45 seconds (ethers' default is 5 minutes) and retry a busy or reset endpoint up
to three times; sends are never retried. When Diana still doesn't answer, the server says the testnet is slow
(a 503 with that sentence) rather than "something went wrong on our side".

## The judges' sandbox trust was replaced so its float outlives judging (2 Dec, 19:16 UTC)
The v3 sandbox trust had its classical sunset at age 15. With one hour a year that was 19:45 UTC on 2 Dec,
and after the sunset the vault stops topping up the float for good (that is the product's rule). The float
door would have run dry within a few judge visits. A deposit into the float would have contradicted the
rule, so the trust was replaced instead (`scripts/setup-judge-trust.mjs --replace`): sunset at age 1000
(about 12 Jan 2027), the same school and float. The float also gets 0.50 a term and 1.00 a day, so a
payment within the rules can't fail for lack of money when several judges try in one term; the 0.10
per-payment limit the door demonstrates is unchanged. The old vault is listed under `superseded`.

## The life on display stays the v2 run (2 Dec, 19:15 UTC)
Four v3 runs of the life were tried between 18:27 and 19:14 UTC. Diana kept making blocks, but its REST
and EVM endpoints took 20 seconds to several minutes a call, so the runs fell behind the trust's clock.
A fee paid two terms late is refused by the vault ("not a payable period"): the rule working, but it
leaves Amara with a missed fee, which is the opposite of what the life is there to show. So the record
stays the complete v2 run, labelled as v2 everywhere it's described, and the v3 logs are kept in
`submission/demo-life-v3-attempts.log`. v3's changes are covered by Foundry, the invariants, the mutation
check and the full v3 Q-Day run. The fixes the attempts produced stay: the RPC path above, a 45-second
cap on EVM requests (ethers waits five minutes by default), a later birth and a safe term-key expiry.

## The float door no longer offers "a call the rules don't list" (2 Dec)
The float's rule lists one allowed call, `fUSD.transfer` (`allowed_evm_calls`, read back from Diana).
On 2 Dec an `fUSD.approve` relayed for the float with `MsgExecuteEVM` was executed anyway (tx
`D844475EA1DE985165A098148E336BC9558C4F2E6C6DE4DA0C4BCF93282D92FB`; the allowance it set reads 0.05).
The amount limits were enforced (0.15 against a 0.10 limit was refused). Offering the approve as "refused
by the chain" would have been false, so the door shows two tries and states the finding with the link.
Exposure in Burse is what the float holds: at most one term's top-up, and none after the sunset.

## v4: a cap on schools after the QCAI audit, and the sandbox moved (2 Dec, 21:38 UTC)
QCAI flagged the loop in `_remove` as a low-severity gas cost. Looked at closely, it was worse. The
school list had no cap, and since v3, entering Q-Day mode walks it and removes every school still in its
wait, each removal itself a loop. Someone holding the parent's ML-DSA-87 key (the attacker Burse exists
for) could self-register enough fake schools and list them (the clean-up grew with the square of the list) that the Last Key's "enter Q-Day mode"
ran out of gas. v4 caps a trust at 16 schools, checked where every listing is made, and clears the waiting
schools in one pass. A test fills the list, sees the 17th refused, and enters Q-Day mode in under 1M gas.
The `_days` cast was not a real risk, but a one-line bound (a year can't be longer than a real year)
turns the argument into a check.
A contract change means a redeploy, so v4 is a full new deployment (factory, admin, registry), and the
judges' sandbox moved to it with `setup-judge-trust.mjs --replace`. The script now registers the sandbox
school in whichever registry the deployment has. The Q-Day drill stays the v3 run and the life the v2
run: v4 touches only the cap, the loop and the bound, which the Foundry suites cover.
The other findings in both stages were false positives or by design, each answered in `docs/AUDIT.md`.

## Rate limits are per door (2 Dec)
Rerunning the doors on v4 hit the server's own limit: six writes per visitor per ten minutes, shared by
every door. One judge's full tour is exactly six (sign, forge, force, obey, two float tries), so any retry
ran the float door out. Each door now has its own bucket of six; the global 120 an hour still caps spend.

## `forge test` runs the invariants at 16 × 20 (2 Dec)
`foundry.toml` asked for 256 runs × 50 calls. Each call signs real ML-DSA-87 through `ffi` (about 1.5 s),
so a plain `forge test` would take hours. It now matches the 16 × 20 that `submission/invariants.log`
records; the whole suite takes about ten minutes.
