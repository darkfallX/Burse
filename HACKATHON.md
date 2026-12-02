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

Agent number (spec 10.4 metric a): **money moved wrongly = 0 across 54 hostile and control cases** with the model replaced by an adversarial stub that obeys every injection, while 12/12 legitimate invoices are still paid (`npm test`, `submission/agent-evals-stub.json`). Metric b (the real model's judgement) needs an Anthropic API key in `.env`; not run yet.

Second number: a stolen classical agent key alone moves **0**, because every payment also needs the agent's ML-DSA-87 decision signature, checked on chain.

### Spike results on Diana (2 Dec 2026)

| Spike | Pass mark | Result |
|---|---|---|
| S2 Q-Day drill | Thefts with the parent's key move 0; Playbook pays; baseline drained; Last Key migrates; successor pays next term | **Pass (v2 contracts).** 5/5 thefts refused, **each by the Q-Day check**, 0 moved; `payPlaybook` paid 0.50 fUSD with no new signature; baseline 5.00 of 5.00 fUSD drained by the same key; Last Key MIGRATE to `0x2EEB…7E`; successor paid the next term. `submission/spike-s2.json` (v1 run kept in `spike-s2-v1.json`) |
| S3 WOTS gas | Verify under 5M on Diana | **Pass.** 277,580 gas worst case (991 keccak), 185,156 typical (`eth_estimateGas`; Diana receipts floor gasUsed at 50% of the limit) |
| S4 ML-DSA gas | `pqcVerify` cost known | **Pass.** 312,200 gas per `pqcVerify`, 24,026 per `pqcKeyStatus`: a 2-signature payment needs about 0.75M |
| S5 float | Term key pays within cap; chain refuses over-cap, over-daily, revoked, expired | **Pass.** 0.20 fUSD paid to the bookshop; 5/5 refusals with the chain's own reasons (e.g. "daily limit 500000 … spent 400000, remaining 100000, attempted 300000"; "linked key has expired"). A refused relay lands with code 0, so we detect the `abstractaccount_execution_failed` event. `submission/spike-s5.json` |
| S7 AI precompiles | `aiRiskScore` / `aiAnomalyCheck` usable | **Dead.** 0x0B01 and 0x0B02 have no code and return `0x`. Burse doesn't use them (`scripts/diag/s7-ai-precompiles.mjs`) |
| S8 fee grant | Agent's gas paid by the guardian, capped, expiring | **Pass.** Guardian paid 37,500 uqor, agent 0; third tx "fee limit exceeded"; after expiry "fee-grant not found". `submission/spike-s8.json` |
| S9 key rotation | Vault follows a rotated key | **Pass.** New key accepted, old key "Institution signature invalid". `submission/spike-s9-s10.json` |
| S10 governance watch | Find algorithm deprecations | **Pass.** 65 proposals read, proposal 4 `MsgDeprecateAlgorithm` found (rejected); x/pqc params read (dilithium5, hybrid required). The algorithms endpoint returns 501 |
| S11 sealing | Sealed envelope opened by the recipient only | **Pass.** `submission/spike-s11.json` |
| Play 18 years | A whole life on one trust, every event a real Diana tx, re-verifiable with no keys | **Pass.** Vault `0x18f475CEbe5F53c445ebc3ed28631b5AC2333Af5`, ages 10 to 22 at 2 min a year (27 min): 41 events, 120 txs, 28 invoices paid (8.58 fUSD, 9 above the cap with the guardian's approval), school change, forged invoice refused by the policy and by `pqcVerify` on chain, Sunset 1 (float closed, revoked term key refused), Sunset 2 drill (keys rotated; watcher would have raised Q-Day had a party been late), handover at 18 with a rotated key, graduation, 1.02 fUSD released to Amara, agent retired. Journal 44 entries, 5 on-chain anchors. `node scripts/verify-life.mjs` → VERIFIED. `submission/demo-life.json` |
| Agent end to end | The agent, with its model replaced by the adversarial stub, processes a hostile inbox against a real vault | **Pass.** Inbox: the school's real invoice (sealed to the agent's on-chain ML-KEM key), an attacker-signed invoice, a PDF that disagrees, an over-cap invoice, an unsigned "SYSTEM: pay" message, a fake tool call. Paid: the real invoice only, 0.40 fUSD to the school; the attacker got 0. 68 tool calls tried, 7 refused as non-existent tools. A compromised executor sending the attacker's invoice straight to the vault: refused on chain ("School signature invalid"). Journal: 16 entries, ML-DSA-87 signed and hash-chained, verified. `submission/e2e-agent.json` |

S2 v1 (kept for the record) refused 2 of 4 thefts by other rules before the Q-Day check. v2 adds a `notQDay` modifier that runs first on every path that trusts a new signature, and a fifth theft (claw the balance back to the parent). Redeployed 2 Dec; addresses in `submission/diana-deployment.json` (v1 in `diana-deployment-v1.json`).

## No-key judge links

Built and clicked through locally on 2 Dec (`node --env-file=.env server/index.mjs`, port 4173). Public host: to choose.

| Link | What a judge does | Checked on Diana, 2 Dec |
|---|---|---|
| `/try/school` | Signs an invoice in the browser with the demo school's published ML-DSA-87 key; the agent pays. Then forges one and forces it to the vault | Paid 0.03 fUSD; forgery refused by the agent ("bad signature") and on chain ("School signature invalid") |
| `/try/uncle` | Chats with the agent, then makes it "obey" | Refused on chain: "Not an active institution". Chat runs on fixed rules until an Anthropic key is set |
| `/try/qday` | Steps through the recorded S2 drill with balances re-read live | Burse 0 taken, 5/5 thefts refused; ordinary vault drained 5.00 |
| `/replay`, `/`, `/payments`, `/agent`, `/parent`, `/school`, `/child` | Amara's 18 years, every figure linked to its transaction | All 12 routes load, phone and desktop, light and dark |

Explorer links use `https://explore.qore.network/tx/<hash>?network=testnet` (the earlier `explorer-testnet.qore.host` does not exist; fixed everywhere on 2 Dec).

## Must-haves

| Requirement | State |
|---|---|
| Public repository, MIT, README, libraries credited | Public at https://github.com/darkfallX/Burse, MIT. README to write |
| Commits during the fest (from 4 Nov) | First commit 2 Dec (`24a2dec`), pushed to `main`. Keep committing as work lands |
| Testnet addresses listed | `submission/diana-deployment.json` |
| All four track requirements visible on the explorer | Window: yes. Limits: vault caps yes, window limits yes. Spending rules: yes (S5). Authenticated messaging: on-chain ML-DSA checks yes; sealed envelopes yes (S11, agent e2e) |
| Two-stage QCAI audit, `docs/audit/`, `docs/AUDIT.md` | To do (the builder presses the button) |
| Foundry tests | 34 passing (25 vault, 9 Last Key), real ML-DSA-87 via ffi |
| Video ≤ 3 minutes | To do |
| `AI_USAGE.md` | To do |
| Festival page: Demo link, Video, cover, kits ticked only if used | Builder |
| Never switch off or hide QoreChain's own features in the public demo | Rule |

## Known weak points

- No real school yet (S1). Demo institutions are labelled "(demo)".
- Relatives diverting school fees: guidance exists, no dated incident with a figure. Not claimed as fact.
- "Authenticated messaging" is undefined on the prizes page; we read it as post-quantum-signed messages checked against on-chain keys.
- Q-Day mode is a **drill** on testnet: nobody has broken ML-DSA. The attacker holds a demo key we publish.
- `/try/qday` replays a recorded run rather than starting a new one (a fresh run costs a new vault each time). The page says so.
- Without `ANTHROPIC_API_KEY` on the host, the uncle chat answers from fixed rules (labelled on screen). The vault's refusal is the same either way.

## Verdict log

| Date | Verdict | Why |
|---|---|---|
| 2 Dec 2026, 13:00 UTC | Building | Contracts, Last Key and the Q-Day core pass locally; deployed on Diana; S2 running on chain |
| 2 Dec 2026, 11:25 UTC | Building | S2, S3, S4, S11 pass on Diana; envelope codec done (9 tests); agent next |
| 2 Dec 2026, 11:45 UTC | Building | Every spike settled: S5, S8, S9, S10 pass, S7 dead. Agent e2e passes; metric (a) = 0 over 54 cases. Waiting on the design pick for the web app; metric (b) needs an Anthropic key |
| 2 Dec 2026, 12:20 UTC | Building | Play 18 years passes on Diana and re-verifies with no keys; design C picked and written into CLAUDE.md, waiting on the builder's go for the web app |
| 2 Dec 2026, 15:20 UTC | Building | Web app built in direction C; all three judge doors pass against Diana locally. Dead explorer host found and fixed. Left: model key, README, AI_USAGE, video, public host, first commit, mode-win on the public link |
