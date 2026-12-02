// The agent's watcher (spec section 11): notices each sunset and turns it into actions.
// The checks are pure functions of a snapshot, so they are unit-tested; `observe` reads the
// snapshot from Diana.
//   Sunset 1: block time passed classicalSunset -> enterClassicalSunset(), revoke the term key.
//   Sunset 2: a governance proposal carries MsgDeprecateAlgorithm / MsgDisableAlgorithm for the
//             algorithm our parties use -> a sealed notice to every party with a migration flow;
//             before the window closes, if a party hasn't moved, raise Q-Day mode.
//   Sunset 3: a break with no warning -> raise_qday (only removes powers; the Playbook pays).
// Plus: anchor the journal head once a term.
import * as d from "../packages/chain/diana.mjs";

export const ALGO_ML_DSA_87 = 1; // x/pqc default_signature_algo on Diana ("dilithium5")

/** Decide what to do now. Returns a list of { kind, why, ... } actions; empty means nothing. */
export function decide(s) {
  const actions = [];
  if (s.mode.closed) return actions;
  // Sunset 1
  if (!s.mode.classicalSunset && s.now >= s.classicalSunset) {
    actions.push({ kind: "enterClassicalSunset", why: `classical keys retire on ${new Date(s.classicalSunset * 1000).toISOString().slice(0, 10)} (NIST IR 8547 calendar)` });
  }
  if ((s.mode.classicalSunset || s.now >= s.classicalSunset) && s.termKeys.some((k) => !k.revoked)) {
    for (const k of s.termKeys.filter((k) => !k.revoked)) actions.push({ kind: "revokeTermKey", key: k.pubkey_hex, why: "Sunset 1: no classical key may act after the date" });
  }
  // Sunset 2
  for (const p of s.proposals) {
    const deprecates = p.types.some((t) => /MsgDeprecateAlgorithm|MsgDisableAlgorithm/.test(t));
    if (!deprecates || p.status === "PROPOSAL_STATUS_REJECTED" || p.status === "PROPOSAL_STATUS_FAILED") continue;
    if (p.algorithm !== undefined && p.algorithm !== ALGO_ML_DSA_87) continue;
    const late = s.parties.filter((x) => x.algorithm === p.algorithm || x.algorithm === undefined ? !x.migrated : false);
    actions.push({ kind: "notifyMigration", proposal: p.id, drill: Boolean(p.drill), to: s.parties.map((x) => x.role), why: `governance proposal ${p.id} ${p.status === "PROPOSAL_STATUS_PASSED" ? "passed" : "is open"}: ${p.types.join(", ")}` });
    if (p.windowEndsAt && s.now >= p.windowEndsAt - s.qdayMargin && late.length && !s.mode.qday)
      actions.push({ kind: "raiseQDay", why: `migration window closes soon and ${late.map((x) => x.role).join(", ")} have not migrated; Q-Day mode keeps the school paid from the Playbook` });
  }
  // Journal anchor, once a term
  if (s.journal.count > s.journal.anchoredCount && s.term > s.journal.anchoredTerm) actions.push({ kind: "anchorJournal", why: `term ${s.term}: anchor ${s.journal.count} entries` });
  return actions;
}

/** A recorded MsgDeprecateAlgorithm shape (Diana proposal 4 was one; it was rejected). Labelled as a drill. */
export function drillProposal({ now, windowSeconds = 600 }) {
  return { id: "drill-1", drill: true, status: "PROPOSAL_STATUS_PASSED", types: ["/qorechain.pqc.v1.MsgDeprecateAlgorithm"], algorithm: ALGO_ML_DSA_87, windowEndsAt: now + windowSeconds, note: "Drill: on mainnet this comes from QoreChain governance." };
}

/** Read the live part of the snapshot from Diana. */
export async function observeChain({ floatQor, proposals: known }) {
  // Diana's REST is slow for long proposal lists; a caller that keeps its own crawl passes `proposals`.
  const props = known ? { proposals: known } : await d.read("gov", "?pagination.limit=20&pagination.reverse=true").catch((e) => ({ proposals: [], error: e.message }));
  const proposals = (props.proposals ?? []).map((p) => ({ id: p.id, status: p.status, types: (p.messages ?? []).map((m) => m["@type"]) }))
    .filter((p) => p.types.some((t) => t.includes("qorechain.pqc")));
  const auth = floatQor ? await d.read("authenticators", floatQor).catch(() => ({ authenticators: [] })) : { authenticators: [] };
  const params = await d.read("params").catch(() => ({}));
  return { govError: props.error, proposals, termKeys: (auth.authenticators ?? []).filter((a) => a.scheme === "secp256k1"), pqcParams: params.params ?? params };
}
