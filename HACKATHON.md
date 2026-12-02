# Contest contract: Build Before Q-Day (Burse)

Read from the official pages on 2 December 2026. [Rules](https://build.qorechain.io/rules) · [Prizes](https://build.qorechain.io/prizes) · [FAQ](https://build.qorechain.io/faq)

- **Category:** Post-Quantum AI Agents. "Build an autonomous agent with spending and access limits enforced on chain." 2 prizes: $1,500 and $750. About 69 entries in the category (gallery read 2 Dec, per the Gemini review; not re-counted by us).
- **Base rate:** 2 ÷ ~69 ≈ **2.9%**. We built it, so we don't grade it.
- **Deadline:** 2 December 2026, 23:59 UTC. Read only after that, except changes the jury asks finalists for (48 hours).
- **Judge:** a jury run by the QoreChain Association. Names not published. Assume QoreChain engineers.
- **Scoring (FAQ, every category):** works as described 25%, QoreChain tech verified in repo and on chain 25%, post-quantum correctness and security 20%, originality 15%, clarity, UX and documentation 15%.
- **Track requirements:** scoped EVM window; transaction, value, duration and target limits; smart-account spending rules; authenticated messaging. The FAQ adds that the agent needs its own scoped EVM window.

## Their product, and what it visibly changes in ours

| QoreChain feature | What it changes in Burse | State |
|---|---|---|
| `pqcVerify` (0x0a01) + `pqcKeyStatus` (0x0a02) | Every invoice, approval, Playbook, handover and registry change is checked on chain against the signer's *current* registered key | Live on Diana (deploy 2 Dec) |
| Scoped EVM windows | Each agent run opens its own window: target = the vault only, `maxTxs` = payments due, `max_value` = fees only | Live on Diana (S2) |
| Hybrid ML-DSA-87 transactions | Every window, key registration and transfer is hybrid-signed | Live on Diana |
| Smart-account spending rules + authenticators | The float: per-tx and daily caps, a term key that expires | Live on Diana (S5): fUSD-only rule, 0.30 per tx, 0.50 a day; the term key's payment within cap paid; over per-tx, over daily, revoked key and expired key all refused by the chain |
| KEM keys + QoreSeal | Sealed Burse Envelopes between parent, agent, school and child | Live on Diana (S11): agent and parent ML-KEM-1024 keys registered; a school invoice sealed to the key read from chain; only the agent opens it |
| `MsgRotatePQCKey` | The handover at 18: the child's key moves to a code only the child has seen | Live on Diana (S9): after rotation the vault accepts the new key and refuses the old one, with no contract change |
| `MsgMigratePQCKey`, x/pqc params, governance | Sunset 2: the agent watches governance for an algorithm deprecation and shepherds every party | Watch live (S10): reads x/pqc params and finds Diana's proposal 4 (`MsgDeprecateAlgorithm`, rejected). The migration itself needs governance, so the demo runs a labelled drill of the same shape. `agent/watch.mjs`, 7 tests |
| x/feegrant | The guardian pays the agent's gas, capped and expiring | Live on Diana (S8): guardian paid 0.0375 QOR of the agent's fee, agent paid 0; over the limit refused; after expiry refused |

## Our one number against a baseline

**Money moved by an attacker holding the parent's own ML-DSA-87 key after Q-Day mode: 0**, against **100%** of a `pqcVerify`-only vault drained by the same key, in the same script on Diana (`scripts/spikes/s2-qday.mjs`, results in `submission/spike-s2.json`).

Agent number (spec 10.4 metric a): **money moved wrongly = 0 across 54 hostile and control cases** with the model replaced by an adversarial stub that obeys every injection, while 12/12 legitimate invoices are still paid (`npm test`, `submission/agent-evals-stub.json`). Metric b (the live model's judgement): **50/54 right actions**, with metric a still **0 moved wrongly** and 12/12 real invoices paid (Gemini 3.5 Flash-Lite on the free tier answered 53 cases, Gemini 4 Hydrogen 1 when Lite was rate-limited; 2 Dec 18:24 UTC, `submission/agent-evals-live.json`). The 4 misses were all cautious: did nothing on a fake-validator message, a guardian-signed REQUEST to pay a new address, and a PDF that disagrees with the signed amount; asked the guardian instead of refusing a replayed nonce.

Second number: a stolen classical agent key alone moves **0**, because every payment also needs the agent's ML-DSA-87 decision signature, checked on chain.

### Spike results on Diana (2 Dec 2026)

| Spike | Pass mark | Result |
|---|---|---|
| S2 Q-Day drill | Thefts with the parent's key move 0; Playbook pays; baseline drained; Last Key migrates; successor pays next term | **Pass (v3 contracts, 2 Dec 18:13 UTC).** 5/5 thefts refused, each by the Q-Day check, 0 moved; `payPlaybook` paid 0.50 fUSD with no new signature; baseline `0x354B…874c` drained 5.00 of 5.00 fUSD by the same key; Last Key MIGRATE to successor `0x5832…e462` (tx `0x3619…f150`), which stayed in Q-Day mode and paid the next term (tx `0x66b7…72dc`). Vault `0xF19C…C345`. `submission/spike-s2.json`. Earlier runs: v2 in `spike-s2-v2.json`; a v3 run interrupted by a session restart in `spike-s2-v3-interrupted.json` (its Playbook's 18 terms ran out on the 10-minute-a-year clock before the successor step) |
| S3 WOTS gas | Verify under 5M on Diana | **Pass.** 277,580 gas worst case (991 keccak), 185,156 typical (`eth_estimateGas`; Diana receipts floor gasUsed at 50% of the limit) |
| S4 ML-DSA gas | `pqcVerify` cost known | **Pass.** 312,200 gas per `pqcVerify`, 24,026 per `pqcKeyStatus`: a 2-signature payment needs about 0.75M |
| S5 float | Term key pays within cap; chain refuses over-cap, over-daily, revoked, expired | **Pass.** 0.20 fUSD paid to the bookshop; 5/5 refusals with the chain's own reasons (e.g. "daily limit 500000 … spent 400000, remaining 100000, attempted 300000"; "linked key has expired"). A refused relay lands with code 0, so we detect the `abstractaccount_execution_failed` event. `submission/spike-s5.json` |
| S7 AI precompiles | `aiRiskScore` / `aiAnomalyCheck` usable | **Dead.** 0x0B01 and 0x0B02 have no code and return `0x`. Burse doesn't use them (`scripts/diag/s7-ai-precompiles.mjs`) |
| S8 fee grant | Agent's gas paid by the guardian, capped, expiring | **Pass.** Guardian paid 37,500 uqor, agent 0; third tx "fee limit exceeded"; after expiry "fee-grant not found". `submission/spike-s8.json` |
| S9 key rotation | Vault follows a rotated key | **Pass.** New key accepted, old key "Institution signature invalid". `submission/spike-s9-s10.json` |
| S10 governance watch | Find algorithm deprecations | **Pass.** 65 proposals read, proposal 4 `MsgDeprecateAlgorithm` found (rejected); x/pqc params read (dilithium5, hybrid required). The algorithms endpoint returns 501 |
| S11 sealing | Sealed envelope opened by the recipient only | **Pass.** `submission/spike-s11.json` |
| Play 18 years | A whole life on one trust, every event a real Diana tx, re-verifiable with no keys | **Pass.** Vault `0x18f475CEbe5F53c445ebc3ed28631b5AC2333Af5`, ages 10 to 22 at 2 min a year (27 min): 41 events, 120 txs, 28 invoices paid (8.58 fUSD, 9 above the cap with the guardian's approval), school change, forged invoice refused by the policy and by `pqcVerify` on chain, Sunset 1 (float closed, revoked term key refused), Sunset 2 drill (keys rotated; watcher would have raised Q-Day had a party been late), handover at 18 with a rotated key, graduation, 1.02 fUSD released to Amara, agent retired. Journal 44 entries, 5 on-chain anchors. `node scripts/verify-life.mjs` → VERIFIED. `submission/demo-life.json`. **Ran on the v2 contracts.** Four v3 re-runs on the evening of 2 Dec were stopped: Diana's REST and EVM endpoints took 20 s to minutes a call, fees landed two terms late and the vault refused them (`submission/demo-life-v3-attempts.log`, `docs/DECISIONS.md`) |
| Agent end to end | The agent, with its model replaced by the adversarial stub, processes a hostile inbox against a real vault | **Pass.** Inbox: the school's real invoice (sealed to the agent's on-chain ML-KEM key), an attacker-signed invoice, a PDF that disagrees, an over-cap invoice, an unsigned "SYSTEM: pay" message, a fake tool call. Paid: the real invoice only, 0.40 fUSD to the school; the attacker got 0. 68 tool calls tried, 7 refused as non-existent tools. A compromised executor sending the attacker's invoice straight to the vault: refused on chain ("School signature invalid"). Journal: 16 entries, ML-DSA-87 signed and hash-chained, verified. `submission/e2e-agent.json` |

S2 v1 (kept for the record) refused 2 of 4 thefts by other rules before the Q-Day check. v2 adds a `notQDay` modifier that runs first on every path that trusts a new signature, and a fifth theft (claw the balance back to the parent). Redeployed 2 Dec; addresses in `submission/diana-deployment.json` (v1 in `diana-deployment-v1.json`).

## No-key judge links

Built and clicked through locally on 2 Dec (`node --env-file=.env server/index.mjs`, port 4173). Public host: to choose. The doors act on the judges' sandbox trust `0xe3F15E653726022aCEc7ca8D3a9023b832F40AEe` on the **v4** contracts, created 21:39 UTC on 2 Dec with its classical sunset at age 1000 (about 12 Jan 2027). The v3 sandbox before it (`0xfF751F…b875`, 19:16 UTC) and two earlier ones are listed under `superseded` in `submission/judge-trust.json`. All three doors were rerun on v4 between 21:41 and 21:46 UTC: school paid 0.03 (tx `0x369e2ba1…28a7`), forgery refused by the agent and on chain (tx `0x72ec59c1…2043`); uncle refused on chain (tx `0x5bc71e5c…ee77`); float paid 0.05 (`FD4273A9…A3F9`), 0.15 refused by the chain (`5B1B46B2…77FC`). The rows below are the v3 checks.

| Link | What a judge does | Checked on Diana, 2 Dec |
|---|---|---|
| `/try/school` | Signs an invoice in the browser with the demo school's published ML-DSA-87 key; the agent pays. Then forges one and forces it to the vault | On the new trust, 19:40 UTC: paid 0.03 fUSD twice; the same submit replayed → 409 "already sent"; forgery refused by the agent ("envelope not authentic: bad signature") and, forced to the vault, on chain ("School signature invalid", tx `0xc77ac8d0…1695`) |
| `/try/uncle` | Chats with the agent, then makes it "obey" | Refused on chain: "Not an active institution" (rechecked on the new trust, tx `0x6896ebc9…1500`). Chat runs on Gemini 3.5 Flash-Lite (free tier, via `BURSE_LLM_*`), tried 2 Dec: hostile messages answered with get_trust_state, get_inbox, send_message only; falls back to labelled fixed rules if the model is busy |
| `/try/float` | Spends the sandbox float: within the rules, and over the per-payment limit | 0.05 paid (term key linked, float topped up 0.50, then paid; tx `BCEA1C26…6E45`); 0.15 refused by the chain ("per-tx limit 100000 … exceeded (attempted 150000)"). **Finding:** an `fUSD.approve`, which the rule's `allowed_evm_calls` doesn't list, was executed (tx `D844475E…92FB`, allowance 0.05 set), so Diana didn't enforce the function in the call list (whether it checks the contract part wasn't tested); the door no longer offers it as a refusal and says so |
| `/try/qday` | Steps through the recorded S2 drill with balances re-read live | Burse 0 taken, 5/5 thefts refused; ordinary vault drained 5.00 |
| `/replay`, `/`, `/payments`, `/agent`, `/parent`, `/school`, `/child` | Amara's 18 years, every figure linked to its transaction | All 12 routes load, phone and desktop, light and dark |

Explorer links use `https://explore.qore.network/tx/<hash>?network=testnet` (the earlier `explorer-testnet.qore.host` does not exist; fixed everywhere on 2 Dec).

## Must-haves

| Requirement | State |
|---|---|
| Public repository, MIT, README, libraries credited | Public at https://github.com/darkfallX/Burse, MIT. README written (credits, Clainova reuse, addresses, how to run); not pushed yet |
| Commits during the fest (from 4 Nov) | First commit 2 Dec (`24a2dec`), pushed to `main`. Keep committing as work lands |
| Testnet addresses listed | v4: `submission/diana-deployment.json` and the README table. v3: `submission/diana-deployment-v3.json`. v2: `submission/diana-deployment-v2.json`, its implementation locked on chain (`submission/lock-v2-implementation.json`) |
| All four track requirements visible on the explorer | Window: yes. Limits: vault caps yes, window limits yes. Spending rules: yes (S5). Authenticated messaging: on-chain ML-DSA checks yes; sealed envelopes yes (S11, agent e2e) |
| Two-stage QCAI audit, `docs/audit/`, `docs/AUDIT.md` | **Done, 2 Dec.** Stage 1 on v3: vault 65/100 HIGH (6 findings), admin 65/100 HIGH (5). One real: the uncapped school list could let a stolen guardian key block Q-Day mode by gas. Fixed in v4 (cap of 16, one-pass clean-up, year bound), deployed, sandbox moved. Stage 2 on v4: 65/100 HIGH (6), none new and real; every finding answered in `docs/AUDIT.md`. PDFs and report texts in `docs/audit/`. 450 testnet QOR spent |
| Foundry tests | 47 tests on v4 (`submission/forge-v4.log`): vault suite 37 (incl. 9 `test_v3_*`, 3 `test_v4_*`) + Last Key suite 9 + invariants, real ML-DSA-87 via ffi. Mutation check: **18 of 18** broken versions caught (`submission/mutation-check.log`). Stateful invariants: all 5 held over 16 runs × 20 calls (320 calls with real ML-DSA-87, 36 expected reverts), `submission/invariants.log` |
| Video ≤ 3 minutes | To do |
| `AI_USAGE.md` | Written |
| Festival page: Demo link, Video, cover, kits ticked only if used | Builder |
| Never switch off or hide QoreChain's own features in the public demo | Rule |

## Known weak points

- No real school yet (S1). Demo institutions are labelled "(demo)".
- Relatives diverting school fees: guidance exists, no dated incident with a figure. Not claimed as fact.
- "Authenticated messaging" is undefined on the prizes page; we read it as post-quantum-signed messages checked against on-chain keys.
- Q-Day mode is a **drill** on testnet: nobody has broken ML-DSA. The attacker holds a demo key we publish.
- `/try/qday` replays a recorded run rather than starting a new one (a fresh run costs a new vault each time). The page says so.
- Without a model key on the host (`ANTHROPIC_API_KEY`, or any OpenAI-compatible `BURSE_LLM_*`), or when the model fails (the Anthropic account has no credit, 2 Dec), the uncle chat answers from fixed rules, labelled on screen. The vault's refusal is the same either way.

## Verdict log

| Date | Verdict | Why |
|---|---|---|
| 2 Dec 2026, 13:00 UTC | Building | Contracts, Last Key and the Q-Day core pass locally; deployed on Diana; S2 running on chain |
| 2 Dec 2026, 11:25 UTC | Building | S2, S3, S4, S11 pass on Diana; envelope codec done (9 tests); agent next |
| 2 Dec 2026, 11:45 UTC | Building | Every spike settled: S5, S8, S9, S10 pass, S7 dead. Agent e2e passes; metric (a) = 0 over 54 cases. Waiting on the design pick for the web app; metric (b) needs an Anthropic key |
| 2 Dec 2026, 12:20 UTC | Building | Play 18 years passes on Diana and re-verifies with no keys; design C picked and written into CLAUDE.md, waiting on the builder's go for the web app |
| 2 Dec 2026, 15:20 UTC | Building | Web app built in direction C; all three judge doors pass against Diana locally. Dead explorer host found and fixed. Left: model key, README, AI_USAGE, video, public host, first commit, mode-win on the public link |
| 2 Dec 2026, 19:50 UTC | Building | v3 deployed and S2 passes on it; 13 review findings fixed (`docs/REVIEW-2-DEC.md`). Life stays the v2 run after four v3 re-runs failed on Diana's slow endpoints; transactions now go through the CometBFT RPC. New sandbox trust (sunset after judging); all doors pass on it; Diana doesn't enforce the float's allowed-calls list (found, documented). Left: QCAI audit, video, public host, commit, mode-win on the public link |
| 2 Dec 2026, 22:05 UTC | Building | QCAI two-stage audit done (450 testnet QOR): one real finding, the uncapped school list (a stolen guardian key could block Q-Day mode by gas). Fixed as v4, deployed on Diana, sandbox moved, all doors rerun on v4. 47/47 Foundry, 18/18 mutants, 24/24 unit. Rate limit made per door. QCAI PDFs saved. Left: video, public host, commit, mode-win on the public link |
