# AI usage

Burse uses AI in two places: to build it, and inside the product. Both are listed here.

## Building Burse

- **Claude Code (Claude Opus 5.5)** wrote most of the code, tests, scripts and docs, under the builder's direction. The builder set the idea, the rules, the design direction (picked from mockups) and every decision recorded in [docs/DECISIONS.md](docs/DECISIONS.md), and reviewed the results.
- **Gemini** reviewed the spec on 2 Dec. Each point was checked against the code before it was accepted or turned down: see the table in [docs/DECISIONS.md](docs/DECISIONS.md).
- **An external AI-assisted code review** (13 findings) was run on 2 Dec. Every finding was fixed or answered: see [docs/REVIEW-2-DEC.md](docs/REVIEW-2-DEC.md).
- Nothing an AI wrote is trusted because an AI wrote it. Contract behaviour is pinned by Foundry tests (real ML-DSA-87 through `ffi`) and stateful invariants; the agent by the 54-case eval; every chain claim by a saved run with its transaction hashes on Diana.

## Inside the product

**The agent's model.** The agent talks and decides with a language model through a fixed set of tools (`agent/tools.mjs`). On the public demo that is **Gemini 3.5 Flash-Lite** (Google's free tier, through its OpenAI-compatible endpoint, `BURSE_LLM_*` in `.env`). Anthropic's Claude is supported too (`ANTHROPIC_API_KEY`).

What the model can do: read the trust's state and the inbox, propose paying an invoice by its id, ask the guardian for approval, ask a school for an invoice, refuse, and reply.

What it can't do, whatever it is told:
- **Name an address or an amount.** No tool takes one. A payment can only point at a signed invoice already in the inbox.
- **Pay anyone the vault doesn't list, or more than the term's cap** without the guardian's signature. The vault checks this on chain, after `agent/policy.mjs` has checked it off chain.
- **Pay without its own ML-DSA-87 decision signature**, which the vault checks with `pqcVerify` and which is bound to the head of its signed journal.

So the model chooses *which* allowed action to take. It can't widen what is allowed. The eval measures both: metric (a), money moved wrongly with the model replaced by a stub that obeys every injection (0 in 54 cases), and metric (b), whether the live model chose the right action (`submission/agent-evals-live.json`).

**Where the model is left out.** The 18-year life on Diana uses the agent's fixed policy, not the model, so the 90-minute on-chain run is repeatable. If the model is busy or unreachable, the uncle chat answers from fixed rules and says so on screen; the vault's refusal is the same either way.

**What the model sees.** Only the demo trust's own state and the messages a visitor types. No personal data. Visitors' chat messages go to the model provider.
