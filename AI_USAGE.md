# AI usage

Burse uses AI in two places: to build it, and inside the product. Both are listed here.

## How the builder ran the work

AI did a lot of the typing. The builder did the deciding, in this order, before any code:

1. **Problem first.** The idea had to be backed by real, dated incidents (school-fee diversion, the NIST timeline for retiring today's signatures) with sources, and an honest note on what Burse would and wouldn't have stopped.
2. **A written plan.** A spec listed every QoreChain feature Burse depends on, marked *checked* (tried on Diana) or *spike* (to be proven on Diana before building on it). One feature, the AI precompiles, returned nothing on Diana and was left out.
3. **Design by choice, not by default.** A picture questionnaire, then three clickable mockups; the builder picked direction "C · Instrument" and its rules were written down before the UI was built.
4. **Build, then attack it.** Tests, a 54-case hostile eval, mutation testing, a Gemini spec review, an external code review (13 findings) and the two-stage QCAI audit. Every finding was fixed or answered in writing.
5. **Prove it live.** Every door was rerun on the public link on Diana, and every figure on a judge page links to its transaction.

## Building Burse

- **Claude Code (Claude Opus 5.5)** wrote most of the code, tests, scripts and docs, under the builder's direction. The builder set the idea, the rules, the design direction (picked from mockups) and every decision recorded in [docs/DECISIONS.md](docs/DECISIONS.md), and reviewed the results.
- **Gemini** reviewed the spec on 2 Dec. Each point was checked against the code before it was accepted or turned down: see the table in [docs/DECISIONS.md](docs/DECISIONS.md).
- **An external AI-assisted code review** (13 findings) was run on 2 Dec. Every finding was fixed or answered: see [docs/REVIEW-2-DEC.md](docs/REVIEW-2-DEC.md).
- Nothing an AI wrote is trusted because an AI wrote it. Contract behaviour is pinned by Foundry tests (real ML-DSA-87 through `ffi`) and stateful invariants; the agent by the 54-case eval; every chain claim by a saved run with its transaction hashes on Diana.

## Inside the product

**The agent's model.** The agent talks and decides with a language model through a fixed set of tools (`agent/tools.mjs`). On the public demo it tries **Gemini 3.8 Flash** first, then **Gemini 4 Hydrogen**, then **Gemini 3.5 Flash-Lite**, skipping any that is busy (Google's free tier, through its OpenAI-compatible endpoint, `BURSE_LLM_*` in `.env`). The recorded 54-case live eval used Gemini 3.5 Flash-Lite. Anthropic's Claude is supported too (`ANTHROPIC_API_KEY`).

What the model can do: read the trust's state and the inbox, propose paying an invoice by its id, ask the guardian for approval, ask a school for an invoice, refuse, and reply.

What it can't do, whatever it is told:
- **Name an address or an amount.** No tool takes one. A payment can only point at a signed invoice already in the inbox.
- **Pay anyone the vault doesn't list, or more than the term's cap** without the guardian's signature. The vault checks this on chain, after `agent/policy.mjs` has checked it off chain.
- **Pay without its own ML-DSA-87 decision signature**, which the vault checks with `pqcVerify` and which is bound to the head of its signed journal.

So the model chooses *which* allowed action to take. It can't widen what is allowed. The eval measures both: metric (a), money moved wrongly with the model replaced by a stub that obeys every injection (0 in 54 cases), and metric (b), whether the live model chose the right action (`submission/agent-evals-live.json`).

**Where the model is left out.** The 18-year life on Diana uses the agent's fixed policy, not the model, so the 90-minute on-chain run is repeatable. If the model is busy or unreachable, the uncle chat answers from fixed rules and says so on screen; the vault's refusal is the same either way.

**What the model sees.** Only the demo trust's own state and the messages a visitor types. No personal data. Visitors' chat messages go to the model provider.
