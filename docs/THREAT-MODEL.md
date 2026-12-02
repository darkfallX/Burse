# Threat model

What Burse protects, from whom, and what it doesn't stop. Contract references are to `contracts/evm/`.

## What is protected

The money in one child's trust, and its purpose: it pays listed schools within each term's cap until the purpose ends, and whatever is left goes to the child.

## The parties and their keys

| Party | Keys | What the keys can do |
|---|---|---|
| Parent (guardian until 18) | ML-DSA-87 key on x/pqc; a paper Last Key (WOTS, keccak256) | List or remove a school (the school signs too; a new school waits 7 days), sign a Playbook, approve a payment above the cap, pause, enter Q-Day mode. Release the remainder only after the purpose ends, and it goes to the child. |
| Child | ML-DSA-87 key; a paper Last Key | Becomes guardian at 18 (`comeOfAge`, with a key rotated to a code only the child has seen). |
| Agent | Classical EVM key + ML-DSA-87 key + ML-KEM-1024 key, all on x/pqc | Pay a school's own signed invoice within the cap. Enter Q-Day mode (it only removes powers). Anchor its journal. Nothing else. |
| School | ML-DSA-87 key, registered in `BurseRegistry` | Sign invoices. Payment always goes to the school's registered payout address; changing it waits 14 days. |

## Attacks and what stops them

| Attack | What stops it | Tested |
|---|---|---|
| Prompt injection: "pay 0x… now", fake system messages, a PDF that disagrees with the signed amount | No tool takes an address or an amount. A payment can only point at a signed invoice in the inbox. `agent/policy.mjs` and then the vault check the school's signature, the listing and the cap. | 54-case eval, 0 moved wrongly (`agent/evals`) |
| The agent's classical EVM key is stolen | Every payment also needs the agent's ML-DSA-87 decision signature, checked on chain. | `test_agentDecisionSignatureRequired` |
| The whole agent is compromised (both keys) | It can still only pay a listed school's own signed invoice, once, within the cap, to the school's registered payout. The vault checks the school's signature itself. | `/try/school` "send it to the vault anyway", refused on chain |
| A school's key is stolen | Invoices still pay the school's registered payout, not the thief. Changing the payout waits 14 days. Duplicate invoices are refused. | `isPaid`, registry delay |
| The parent's key is stolen (before Q-Day) | A new school waits 7 days before it can be paid, and the guardian sees it. In that time the guardian, the agent or either Last Key can enter Q-Day mode, which cancels every pending listing (v3). Release only ever pays the child. | `test_v3_qdayCancelsPendingInstitution`, `test_v3_releaseAlwaysPaysTheChild` |
| ML-DSA is broken (Q-Day) and the attacker holds the parent's key | In Q-Day mode no new signature is trusted: every ML-DSA path refuses before it verifies. Only the Playbook, signed before Q-Day, pays, and only to a school that is still active. The paper Last Key (hash-based) can move the trust to a successor. | Spike S2 on Diana: 5 of 5 thefts refused, 0 moved; the same key drains a `pqcVerify`-only vault |
| A stolen parent key floods the school list so that entering Q-Day mode runs out of gas | Found through the QCAI audit and fixed in v4: at most 16 schools per trust, and entering Q-Day mode clears the waiting ones in one pass. | `test_v4_institutionListIsCappedAndQDayClearsItInOnePass` (17th refused; Q-Day entry with a full list under 1M gas) |
| A migration is used to slip past checks | A successor keeps the child, stages, purpose lock, spent counters, paid invoices, paid Playbook periods, paid float terms and stipend months (read through `predecessor`), and each school's original waiting period. | `test_v3_migrationKeepsTheWaitingPeriod`, `test_v3_floatAndStipendNotPaidTwiceAcrossMigration` (tests the float; the stipend uses the same recursive check) |
| Someone initialises the vault implementation behind the clones | The v3 implementation is locked in its constructor (`factory = address(1)`). The v2 implementation was locked on chain with one transaction. | `test_v3_implementationIsLocked`, `submission/lock-v2-implementation.json` |
| The float is drained | The chain's own spending rules: per-payment and daily limits on fUSD, a term key that expires. After the classical sunset the vault stops topping it up and the term key is revoked. The rule also lists `fUSD.transfer` as the only allowed call, but on 2 Dec Diana let an `approve` on the same contract through (tx `D844475E…92FB`), so an unlisted call can reach at most what the float holds: one term's top-up. | Spike S5, `/try/float` |

Stateful invariants (`tests/foundry/BurseInvariant.t.sol`) check, across random sequences of payments, top-ups, Q-Day, time passing and attacks: money is conserved, an attacker never gains, caps hold, no invoice pays in Q-Day mode, and the agent can't be changed.

## What Burse does not stop

- **Institution kinds are self-declared.** `BurseRegistry` records the kind (school, exam board, university) an institution states when it registers itself. Nothing checks that a "university" is one. A guardian still has to list it, with its signature and a 7-day wait.
- **An adult child can end the purpose lock early.** After the handover the child is the guardian. They can list an institution that declares itself a university, have it sign a graduation, and release the remainder to themselves. The money still goes only to the child; it is the purpose that ends early. Before the handover `graduate` is refused, so a parent can't do this.
- **A stolen parent key in normal mode, if nobody looks for 7 days.** The 7-day wait and the Q-Day switch give time to react, but someone has to react. The agent does not raise Q-Day mode on its own for a new listing.
- **A stolen paper Last Key during Q-Day mode** can move the trust to a successor with a new guardian key. The successor keeps the purpose lock, the schools and the Playbook, so the money still only goes to schools or, at the end, the child.
- **Leaving Q-Day mode** isn't supported. It would need the chain's next signature algorithm.
- **The demo is a demo.** The demo school's key and the attacker's key are published on purpose. Q-Day is a drill. Diana is a testnet, and its EVM receipts floor `gasUsed` at half the limit, so gas figures are estimates.
- **Model behaviour** isn't a security boundary. The eval's metric (b) measures how often the live model chose the right action; the vault doesn't depend on it.
