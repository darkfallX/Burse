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

## "Play 18 years" runs at two minutes a year, not one
The spec set `secondsPerYear = 60`. On Diana one agent payment (a scoped window, then the vault call) takes
about 12 seconds, and an invoice is payable only in its own period or the next. At 60, a term lasts 20
seconds, so one slow block makes a payment miss its window. At 120 a term lasts 40 seconds and a payment has
80 seconds to land. The whole life takes about 27 minutes (`scripts/demo-life.mjs`).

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
