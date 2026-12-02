# Burse

**School fees that reach the school. For eighteen years, and past Q-Day.**

[![Live demo](https://img.shields.io/badge/Live_demo-burse--production.up.railway.app-171717)](https://burse-production.up.railway.app) [![Video](https://img.shields.io/badge/Video-2:40-b07a1f)](https://youtu.be/P20n0x-8dis) [![QoreChain](https://img.shields.io/badge/QoreChain-Diana_testnet-1d7a46)](https://explore.qore.network/?network=testnet)

**Watch the 2:40 demo:** https://youtu.be/P20n0x-8dis · **Try it, no wallet needed:** https://burse-production.up.railway.app · **Launch post:** [on X](https://x.com/Darkfall_x/status/2128274136455839947)

## The problem, in plain words

Families save for a child's school over many years, and the money often doesn't arrive where it should. In May 2026, about **320 university students** paid their fees into a staff member's private account ([AllAfrica](https://allafrica.com/stories/202605260601.html)). Money sent home for school also gets "borrowed" by relatives along the way.

There's a second, slower problem. A child who is 10 today reaches university around 2035. The signatures that protect today's crypto wallets are expected to be retired well before then, because quantum computers may break them. Savings that have to last eighteen years need locks that last eighteen years.

## What Burse does

Burse is a savings trust for **one child's education**, run by an **AI agent** on QoreChain.

- **The family puts money in once.** It sits in a vault on the chain, not with us.
- **The school sends a signed bill.** The agent checks it and pays the school directly.
- **Nobody can redirect the money.** Not a relative, not a tricked AI, not even someone who steals the parent's key. The vault only pays schools on the list, only up to each term's limit.
- **It survives "Q-Day".** If today's signatures ever break, a **Playbook** the parent signed in advance keeps paying the school, and a paper **Last Key** (built only from hashes) can still move the trust.

![Amara's trust: every cell is a payment on Diana](docs/img/trust.jpg)

## How money moves

```mermaid
flowchart LR
  P[Parent] -->|funds once| V[(Vault on QoreChain)]
  S[School] -->|signed bill<br/>ML-DSA-87, sealed with ML-KEM| A[AI agent]
  A -->|checks: real school? on the list? under the cap?| V
  V -->|pays only the school's own address| S
  U[Uncle / scammer / stolen key] -.->|"send it to me"| A
  U -.->|refused on chain| V
```

The agent has **no button that takes an address or an amount.** Its only way to pay is to point at a school's signed bill. Even if someone takes over the agent completely, the vault itself refuses anything else.

## What happens on Q-Day

```mermaid
flowchart TD
  N[Normal mode<br/>post-quantum signatures checked on chain] -->|signatures broken, or a drill| Q[Q-Day mode]
  Q --> X[Every new signature stops counting<br/>5 of 5 thefts refused]
  Q --> PB[Playbook signed before Q-Day<br/>keeps paying the school]
  Q --> LK[Paper Last Key, hash-based<br/>moves the trust to a new vault]
```

| Q-Day drill: the attacker holds the parent's own key and gets nothing | The agent's log, checked in your browser |
|---|---|
| ![Q-Day drill](docs/img/qday.jpg) | ![Agent log](docs/img/agent.jpg) |

## Try it yourself (about 5 minutes, no wallet)

| Door | You play... | What you'll see |
|---|---|---|
| [Be the school](https://burse-production.up.railway.app/try/school) | the school's bursar | Your browser signs a bill; the agent pays on chain. Then forge one: refused twice. |
| [Be the uncle](https://burse-production.up.railway.app/try/uncle) | a relative with a story | The agent says no. Force it to obey anyway: the vault says no. |
| [Spend the float](https://burse-production.up.railway.app/try/float) | the child | A small purchase goes through; an over-limit one is refused by QoreChain itself. |
| [Q-Day drill](https://burse-production.up.railway.app/try/qday) | an attacker with the parent's key | Five thefts, all refused. The school still gets paid. |

| The school door | The uncle door | The float door |
|---|---|---|
| ![School](docs/img/school.jpg) | ![Uncle](docs/img/uncle.jpg) | ![Float](docs/img/float.jpg) |

---

## For the technical reader

Entry for QoreChain's *Build Before Q-Day* hackathon, **Post-Quantum AI Agents** track. Everything below runs on the Diana testnet (EVM chain id 9800). Amounts are testnet fUSD at demo scale.

- **Decisions:** [docs/DECISIONS.md](docs/DECISIONS.md) · **Threat model:** [docs/THREAT-MODEL.md](docs/THREAT-MODEL.md) · **QCAI audit:** [docs/AUDIT.md](docs/AUDIT.md) · **Review fixes:** [docs/REVIEW-2-DEC.md](docs/REVIEW-2-DEC.md) · **AI use:** [AI_USAGE.md](AI_USAGE.md)

### The numbers

| What | Result | Where to check |
|---|---|---|
| An attacker holds the parent's own ML-DSA-87 key after Q-Day mode starts | **0 fUSD taken**, 5 of 5 thefts refused on chain. The same key drains an ordinary `pqcVerify`-only vault: **100%** | `/try/qday`, `submission/spike-s2.json` |
| Hostile inbox (prompt injection, forged invoices, fake tool calls), model replaced by a stub that obeys every injection | **0 moved wrongly in 54 cases**, 12 of 12 real invoices still paid | `npm test`, `submission/agent-evals-stub.json` |
| The same 54 cases with a live model (Gemini 3.5 Flash-Lite, free tier) | **50 of 54 right actions**, still **0 moved wrongly**. The 4 misses were cautious: doing nothing, or asking the guardian, where refusing was right | `submission/agent-evals-live.json`, home page strip |
| Amara's whole life on one trust, ages 10 to 22 (graduation) | 41 events and 120 Diana transactions (two more steps were decisions with nothing to send), re-verifiable with no keys. Ran on the v2 contracts; see Honest limits | `npm run verify:life`, `/` |

## The four track requirements, on Diana

| Requirement | How Burse uses it | See it |
|---|---|---|
| **Scoped EVM window** | Every agent run first sends `MsgOpenEVMWindow`: target = this vault only, `maxTxs` = the payments due, 200 blocks, a gas budget. Then it calls the vault inside it. | `/agent` → "What the chain enforces, live" |
| **Tx, value, duration and target limits** | The window's limits above, plus the vault's own cap per term that only the guardian's ML-DSA-87 signature can lift. | same panel; `payWithApproval` in the life |
| **Smart-account spending rules** | The child's float is an `x/abstractaccount` account: fUSD only, a per-payment and a daily limit (`MsgUpdateSpendingRules`), a classical term key that expires (`MsgRegisterAuthenticator`), relayed with `MsgExecuteEVM`. The chain refuses a payment over the limit. The rule also lists `fUSD.transfer` as the only allowed call, but on 2 Dec Diana let an `approve` on the same contract through (see Honest limits). | `/try/float` |
| **Authenticated messaging** | Every invoice, approval, Playbook and handover is ML-DSA-87 signed and checked on chain with `pqcVerify` against the signer's *current* key (`pqcKeyStatus`). Invoice details are sealed in the school's browser to the agent's ML-KEM-1024 key read from x/pqc. The agent's journal is ML-DSA-87 signed and hash-chained, its head anchored on chain. | `/try/school`, `/agent` → "Check every signature here" |

Also used: hybrid ML-DSA-87 transactions for every native message, `MsgRotatePQCKey` (the handover at 18 and the Sunset 2 drill), `x/feegrant` (the guardian pays the agent's gas, capped and expiring), and governance reads (the watcher finds Diana's proposal 4, a `MsgDeprecateAlgorithm`).

## Try it (no key needed)

| Door | What you do |
|---|---|
| `/try/school` | Be the school. Your browser signs an invoice with the demo school's published ML-DSA-87 key and seals the line items to the agent's ML-KEM-1024 key. The agent pays on Diana. Then forge one with your own key: refused by the agent and by `pqcVerify` on chain. |
| `/try/uncle` | Be a relative who wants the fees sent elsewhere. Chat with the agent (live model), then force it to "obey": the vault refuses on chain. |
| `/try/float` | Spend the float. A payment within the rules goes through; one over the per-payment limit is refused by QoreChain itself. |
| `/try/qday` | Step through the recorded Q-Day drill, with balances re-read live from Diana. |

## Run it

Needs Node 22.13 or later.

```sh
npm ci
npm start                 # http://localhost:4173, read-only: the saved runs and live reads from Diana
npm run verify:life       # re-checks Amara's life from the saved run and Diana, no keys needed
npm test                  # 24 unit tests + the 54-case agent eval with the adversarial stub
```

The Try doors need funded testnet keys and a model key in `.env` (see `.env.example`), then `npm run dev`. The contracts need [Foundry](https://getfoundry.sh): `forge test` runs the vault, Last Key and invariant suites with real ML-DSA-87 through `ffi` (47 tests, about 10 minutes, most of it the invariants). The ABIs the server uses are committed in `packages/burse/abi/`, so nothing above needs `forge build`.

## How it fits together

```
contracts/evm/   BurseVault (payments, sunsets, Last Keys) + BurseAdmin (setup and admin, delegatecall),
                 BurseFactory (EIP-1167 clones, migration), BurseRegistry (institutions), LastKey (WOTS, w = 16)
agent/           policy.mjs (the payment rules), tools.mjs (what the model may call), brain.mjs (the model),
                 journal*.mjs (signed, hash-chained log), watch.mjs (the three sunsets), evals/ (54 cases)
packages/        chain/ (Diana: hybrid txs, windows, float, keys), envelope/ (sealed, signed messages), burse/ (SDK)
server/          the web server and the judges' sandbox
web/             the app: plain ES modules, no build step
scripts/         deploy, the 18-year life, spikes S2 to S11, verify-life
```

## Testnet addresses (v4, 2 Dec 2026)

v4 is v3 plus the fixes from the QCAI audit: at most 16 schools per trust, a one-pass clean-up when Q-Day mode starts, and a trust's year can't be longer than a real one. See [docs/AUDIT.md](docs/AUDIT.md).

| Contract | Address |
|---|---|
| BurseFactory | `0xf4484e3990F7B4b83677301fbBf76D4d3c3ef983` |
| BurseAdmin | `0x31cC0116777F523eE089C068C02D42adDa94a944` |
| BurseRegistry | `0xCeB1D7f037859B73382C0eccA3a92d97805e02Cd` |
| BurseVault implementation (locked) | `0xeB90f9d67ed0c26EAF2ef0f92bc9C3474943148F` |
| Judges' sandbox vault | `0xe3F15E653726022aCEc7ca8D3a9023b832F40AEe` |
| fUSD (Diana) | `0x97143B771D34ddb9130b807b135Ae675A5a963CA` |

Full lists: `submission/diana-deployment.json`, `submission/judge-trust.json`. The v3 deployment is kept as `submission/diana-deployment-v3.json`, and the v2 contracts and runs as `*-v2.json`; v2's implementation was locked on chain too (`submission/lock-v2-implementation.json`). Explorer: `https://explore.qore.network/tx/<hash>?network=testnet`.

## Honest limits

- Q-Day is a **drill**. Nobody has broken ML-DSA. The attacker in the drill holds a demo key we published.
- The demo schools are labelled "(demo)". No real school uses Burse yet.
- On 2 Dec Diana's `x/abstractaccount` enforced the float's amount limits but not the function named in its allowed-calls list: the rule allows only `fUSD.transfer` (`allowed_evm_calls`, read back from the chain), yet an `fUSD.approve` relayed for the same account was executed (tx `D844475E…92FB`). The float door no longer offers that as a refusal. Exposure is bounded by what the float holds: the vault tops it up by at most one term's amount, and only until the classical sunset.
- Institution kinds in the registry are self-declared. See [docs/THREAT-MODEL.md](docs/THREAT-MODEL.md).
- The 18-year life on display ran on the **v2** contracts (2 Dec, 12:20 UTC, two minutes a year; vault `0x18f475CE…3Af5`). Four re-runs on v3 that evening could not keep time while Diana's public REST and EVM endpoints took 20 seconds to several minutes a call: a fee paid two terms late is refused by the vault, which is the rule working, but it leaves a missed fee, so those runs were stopped (`submission/demo-life-v3-attempts.log`). What v3 changed (graduation, release, Q-Day and waiting schools, the locked implementation) is covered by the Foundry suites, the invariants, the mutation check and the full v3 Q-Day run (`submission/spike-s2.json`).
- The recorded Q-Day drill ran on **v3**. v4 changes only what the QCAI audit turned up (the listing cap, the clean-up loop, the year bound), and the Foundry suites cover those. The judges' sandbox runs on v4.
- The QCAI auditor scored each run 65/100, risk HIGH, before and after the fixes. One finding was real (the uncapped school list), and v4 fixes it. The rest are answered one by one in [docs/AUDIT.md](docs/AUDIT.md).
- The life uses the agent's fixed policy, not the model, so the run is repeatable. The model is measured separately by the eval.

## Credits

- **QoreChain** packages: `@qorechain/pqc` (ML-DSA-87, ML-KEM-1024), `@qorechain/qoreseal` (sealing), `@qorechain/qoresign`, `@qorechain/sdk`, `@qorechain/wallet-adapter` (EVM window messages).
- **ethers** v6, **cosmjs-types**, **@anthropic-ai/sdk**, **solc**. Fonts: Varela Round, Figtree, JetBrains Mono (Google Fonts).
- Diana plumbing adapted from the builder's own earlier QoreChain project, **Clainova**: hybrid transactions and EVM windows (`packages/chain/diana.mjs`), the float encoders (`packages/chain/float.mjs`), key rotation (`packages/chain/keys.mjs`), and the Foundry ML-DSA-87 `ffi` helper (`tests/foundry/Helpers.sol`, `tests/foundry/pqc.mjs`). Each file says so at the top.
- Built with AI help: see [AI_USAGE.md](AI_USAGE.md).

MIT licence.
