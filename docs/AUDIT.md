# QCAI audit of the Burse contracts

The contest asks for a two-stage QoreChain AI audit. Both stages used the official auditor at `dashboard.qorechain.io/audit`, with the chain set to "Ethereum (EVM/Solidity)" and 150 testnet QOR per run. Only the CosmWasm setting produces a quantum readiness rating, so an EVM report shows "Not scored". The post-quantum checks are listed at the end.

Each source was flattened with `forge flatten` (the contract plus everything it imports) and pasted whole. The exact text audited is kept in [`audit/source/`](audit/source/), so anyone can hash it again.

| Stage | Date | Source | Score | Report |
|---|---|---|---|---|
| 1 | 2 Dec 2026 | v3 `BurseVault` source (with `BurseStorage`, `BurseTypes`, `LastKey`); v3's implementation is `0xF197594f5c9F449B0DC12C12ac763e3e1627D686` | 65/100, risk HIGH, 6 findings | [PDF](audit/qcai-vault-stage-1-2026-12-02.pdf) · [text](audit/qcai-vault-stage-1.txt) |
| 1 | 2 Dec 2026 | v3 `BurseAdmin` source (the shared admin module); v3's is at `0xc46bcF4e4737cE32B18BCB8B94BE85C68343d664` | 65/100, risk HIGH, 5 findings | [PDF](audit/qcai-admin-stage-1-2026-12-02.pdf) · [text](audit/qcai-admin-stage-1.txt) |
| 2 | 2 Dec 2026 | v4 `BurseVault` source, after the fixes below; deployed, implementation `0xeB90f9d67ed0c26EAF2ef0f92bc9C3474943148F` (on-chain code equals this build) | 65/100, risk HIGH, 6 findings (none new and real, see below) | [PDF](audit/qcai-vault-stage-2-2026-12-02.pdf) · [text](audit/qcai-vault-stage-2.txt) |

Source SHA-256 (LF line endings):
- Stage 1 vault: `e7688ea38d69a63bc3c4c72fb58047a98fe56d53b89af86829d6b9215bcbed67` ([source](audit/source/stage-1/BurseVault.flat.sol))
- Stage 1 admin: `3a47fda57a1384fe92b1c45ab51ccaf410bca4d554e150535f081a7915336898` ([source](audit/source/stage-1/BurseAdmin.flat.sol))
- Stage 2 vault: `48492b152f537f11f3464a7015c93bcbfed6064a0a513da74627bf8ee3762aa2` ([source](audit/source/stage-2/BurseVault.flat.sol))

The auditor's line numbers point into the flattened file, not into `contracts/evm/`.

## Stage 1: the vault

| Finding (auditor's severity) | Analysis | Change | Evidence |
|---|---|---|---|
| Missing access control on `initialize` (HIGH) | Not reproducible. A vault is an EIP-1167 clone, and `BurseFactory` clones and initializes it in the same transaction, so there is no moment when anyone else can call `initialize` first. `initialize` refuses once `factory` is set ("Already initialized"), and the implementation behind the clones is locked by its constructor (`factory = address(1)`). The v2 implementation was locked on chain too. | v4 adds a test that a live clone can't be initialized again, by a stranger or by the factory. | `test_v3_implementationIsLocked`, `test_v4_aCloneCannotBeInitializedAgain`; `submission/lock-v2-implementation.json` |
| Integer overflow in `_days` (HIGH) | No overflow is possible: Solidity 0.8 checks the multiplication and reverts. The only real risk was the `uint64` cast, which needed a `secondsPerYear` above about 2 × 10^20, chosen by the trust's own creator. | Hardened anyway: v4 refuses a trust whose year is longer than a real year (`secondsPerYear <= YEAR`), so `_days(n)` is at most n days. | `test_v4_aYearCannotBeLongerThanReal`; the mutation check removes the bound and expects that test to fail |
| Unchecked return of `token.transfer` (MEDIUM) | False positive. `_send` is `require(token.transfer(to, amount), "Token transfer failed")`. | None. | Source, `BurseStorage._send` |
| Front-running in migration (MEDIUM) | Not reproducible. A migration is scheduled by the guardian's Last Key, a one-time hash-based signature over the exact parameters (new guardian, agent, float and both next Last Keys). Anyone may call `executeMigration` after the 7-day wait, on purpose (it still works if the guardian has lost their keys), but it can only carry out those signed parameters. A copied `lastKeyAction` transaction does the same thing as the original. The guardian's ML-DSA-87 signature can cancel within the 7 days, and entering Q-Day mode cancels it too. | None. | `test_migrationOutsideQDayWaitsAndGuardianCanCancel`, `test_childLastKeyCannotMigrate`, `test_v3_migrationKeepsTheWaitingPeriod` |
| Unbounded loop in `_remove` (LOW) | **Real, and worse than the report says.** `institutionList` had no cap, and since v3 entering Q-Day mode walks the list and removes every school still in its 7-day wait, calling `_remove` (itself a loop) for each one. Someone holding the parent's ML-DSA-87 key, the exact attacker Burse is built for, could list enough fake schools (each self-registered in the registry; the clean-up cost grew with the square of the list) that entering Q-Day mode ran out of gas. This was not measured on v3; the cap removes the question. That would block the Last Key's main action. | v4: at most 16 institutions per trust (`MAX_INSTITUTIONS`, checked in the one place a listing is made, `_list`, used by `proposeInstitution` and by a migration), and the Q-Day clean-up removes in place in a single pass. | `test_v4_institutionListIsCappedAndQDayClearsItInOnePass`: a 17th school is refused, and entering Q-Day mode with 14 waiting schools clears them all in under 1,000,000 gas. The mutants that remove the cap or skip the clean-up are caught |
| ERC20 interface compliance (INFO) | Not applicable. The vault holds a token; it is not a token, so it doesn't implement ERC-20. | None. | |

## Stage 1: the admin module

`BurseAdmin` runs by `delegatecall` from each vault, on the vault's storage. It shares `BurseStorage` with the vault, so two findings repeat.

| Finding (auditor's severity) | Analysis | Change | Evidence |
|---|---|---|---|
| Missing access control on `comeOfAge` (HIGH) | False positive. The handover is authorized by the child's own ML-DSA-87 signature over the new float and the new Last Key, checked with `pqcVerify` against the child's current key on chain, not by `msg.sender`. That is deliberate: anyone may relay it and pay the gas. It also needs age 18 and no earlier handover. | None. | `test_comeOfAgeNeedsTheChildsCurrentKey`, `test_comeOfAgeNotBefore18`, `test_comeOfAgeEndsParentPowersWithoutParent` |
| Integer overflow in `_days` (HIGH) | Same as the vault finding. | Same: `secondsPerYear <= YEAR`. | `test_v4_aYearCannotBeLongerThanReal` |
| Front-running in `proposeInstitution` (MEDIUM) | Not reproducible. A listing needs the guardian's and the school's ML-DSA-87 signatures, each with a nonce and a deadline, so it can't be replayed or changed, and the order of two listings changes nothing. | None. | Source; the invariant suite's attacker calls |
| Unbounded loop in `_remove` (MEDIUM) | Same as the vault finding. | Same: the cap of 16. | `test_v4_institutionListIsCappedAndQDayClearsItInOnePass` |
| ERC20 interface (LOW) | Not applicable, as above. | None. | |

## Stage 2: the vault after the fixes

Stage 2 re-audited the vault only (three audits were budgeted). `BurseAdmin`'s only v4 change is one line: `proposeInstitution` now calls `_list`, which lives in `BurseStorage` and so is in the stage 2 source. The score didn't move (65, HIGH). The auditor gives a different list on each run. Its loop finding now recommends "limit the number of institutions", which is what v4 does. Every finding was checked against the code, and none is a new real issue.

| Finding (auditor's severity) | Analysis | Change | Evidence |
|---|---|---|---|
| `executeMigration` callable by anyone; `retireAgent` doesn't check for an already retired agent (HIGH) | By design, as in stage 1: anyone may trigger a migration that the guardian's Last Key has already signed and that has waited 7 days. The caller chooses nothing. `retireAgent` requires `msg.sender == agent && agent != address(0)`, and retiring sets `agent` to zero, so a retired agent can't call it again. | None. | `test_migrationOutsideQDayWaitsAndGuardianCanCancel`; invariant "agent fixed" |
| Overflow in the period calculation (MEDIUM) | Not reproducible. `initialize` checks `toAge > fromAge` for every stage, and the product is computed in `uint256` from small integers, as the report itself notes. In `_periodPayable`, `p < total` is checked before `p + 1`, and 0.8 arithmetic reverts on overflow. | None. | Source, `BurseStorage._periodPayable` |
| Unchecked `token.transfer` (MEDIUM) | False positive, as in stage 1: `require(token.transfer(...))`. | None. | Source, `BurseStorage._send` |
| Race condition in `executeMigration` (HIGH) | Not reproducible. It reverts before the delay ("No migration ready"). It clears `pendingMigration` and `migrationAt` before any external call, so a second call reverts. After it runs, the vault is marked migrated, and the `live` modifier closes every entry point. The only external calls are to the factory and to fUSD. | None. | `test_migrationOutsideQDayWaitsAndGuardianCanCancel`, `test_qdayMigrationKeepsPlaybookPayingInSuccessor` |
| Unbounded loop in `_enterQDay` (MEDIUM) | Fixed in v4, as the report recommends: the list is capped at 16 (`MAX_INSTITUTIONS`), and the clean-up is one pass. | Done in v4. | `test_v4_institutionListIsCappedAndQDayClearsItInOnePass` |
| ERC20 interface (LOW) | Not applicable: the vault holds fUSD and isn't a token. | None. | |

**Checks run on v4 (2 Dec 2026):** `forge test`: 47 of 47 pass, including the 5 invariants over 16 runs × 20 calls with real ML-DSA-87 ([`submission/forge-v4.log`](../submission/forge-v4.log)). Mutation check: 18 of 18 broken versions caught, including the three new ones (no cap, no Q-Day clean-up, no year bound) ([`submission/mutation-check.log`](../submission/mutation-check.log)). `npm test`: 24 of 24, and the 54-case eval still moves 0 wrongly.

## Where v4 lives

v4 was deployed on Diana on 2 Dec 2026 at 21:38 UTC ([`submission/diana-deployment.json`](../submission/diana-deployment.json), log [`submission/deploy-v4.log`](../submission/deploy-v4.log)). The v3 record is kept in `submission/diana-deployment-v3.json`.

| Contract | Address |
|---|---|
| BurseFactory | `0xf4484e3990F7B4b83677301fbBf76D4d3c3ef983` |
| BurseAdmin | `0x31cC0116777F523eE089C068C02D42adDa94a944` |
| BurseRegistry | `0xCeB1D7f037859B73382C0eccA3a92d97805e02Cd` |
| BurseVault implementation (locked: `factory()` reads `0x…0001`) | `0xeB90f9d67ed0c26EAF2ef0f92bc9C3474943148F` |
| Judges' sandbox vault | `0xe3F15E653726022aCEc7ca8D3a9023b832F40AEe` |

The runtime code of `BurseAdmin` and of the vault implementation on Diana is byte for byte the local build of the stage 2 source. (The registry differs only by its immutable factory address.) The three Try doors were run against the v4 sandbox the same evening:
- The school was paid (tx `0x369e2ba1…28a7`). A forged invoice was refused by the agent, and, forced to the vault, by `pqcVerify` on chain ("School signature invalid", tx `0x72ec59c1…2043`).
- The uncle's forced payment was refused on chain ("Not an active institution", tx `0x5bc71e5c…ee77`).
- The float paid 0.05 (tx `FD4273A9…A3F9`), and 0.15 was refused by `x/abstractaccount` ("per-tx limit … exceeded", tx `5B1B46B2…77FC`).

What v4 doesn't change: the 18-year life on display ran on v2, and the recorded Q-Day drill (`/try/qday`, `submission/spike-s2.json`) ran on v3. v4 changes only the listing cap, the Q-Day clean-up loop and the year bound, and the Foundry suites cover those.

## Where post-quantum checks happen

| Check | Where | What it protects |
|---|---|---|
| `pqcVerify` (0x0a01), ML-DSA-87, against the signer's current key from `pqcKeyStatus` (0x0a02) | Every invoice (the school's signature and the agent's decision signature), every guardian action, the school's acceptance, the Playbook, the handover, graduation | A stolen classical key alone moves nothing: each payment needs post-quantum signatures checked on chain. |
| Last Key (Winternitz one-time signature, w = 16, 67 hash chains, keccak256 only) | `lastKeyAction`: enter Q-Day mode, remove a school, migrate, the child's handover in Q-Day mode | If ML-DSA itself is broken, a paper key that uses only hashing can still move the trust. Each use commits to the next key. |
| Q-Day mode | `notQDay` on every path that trusts a new signature; the Playbook pays only what was signed at least 30 days before | After Q-Day, a forged ML-DSA signature can't pay anyone or change anything. The school is still paid by the Playbook. |
| Scoped EVM window, hybrid-signed | Every agent run (`MsgOpenEVMWindow`, target = this vault, `maxTxs` = payments due) | A leaked classical agent key can't call the vault outside a window the agent opened with its ML-DSA-87 key. |

The Foundry suites run real ML-DSA-87 through `ffi` (`tests/foundry/pqc.mjs`), so every signature in the tests is a real one.
