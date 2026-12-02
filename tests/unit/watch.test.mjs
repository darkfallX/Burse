import test from "node:test";
import assert from "node:assert/strict";
import { decide, drillProposal } from "../../agent/watch.mjs";

const base = (over = {}) => ({
  now: 1_000, classicalSunset: 2_000, term: 3, qdayMargin: 100,
  mode: { closed: false, qday: false, classicalSunset: false },
  termKeys: [{ pubkey_hex: "ab", revoked: false }],
  proposals: [], parties: [{ role: "guardian", migrated: true }, { role: "school", migrated: false }],
  journal: { count: 5, anchoredCount: 5, anchoredTerm: 3 },
  ...over,
});
const kinds = (s) => decide(s).map((a) => a.kind);

test("quiet trust: nothing to do", () => assert.deepEqual(kinds(base()), []));
test("Sunset 1: on the date, enter the sunset and revoke every term key", () => {
  assert.deepEqual(kinds(base({ now: 2_000, termKeys: [{ pubkey_hex: "ab", revoked: false }, { pubkey_hex: "cd", revoked: true }] })), ["enterClassicalSunset", "revokeTermKey"]);
});
test("Sunset 1 already entered: still revokes a stray term key", () => {
  assert.deepEqual(kinds(base({ mode: { closed: false, qday: false, classicalSunset: true } })), ["revokeTermKey"]);
});
test("Sunset 2: a passed deprecation notifies everyone; near the window end with a late party, raise Q-Day", () => {
  const p = drillProposal({ now: 1_000, windowSeconds: 600 });
  assert.deepEqual(kinds(base({ proposals: [p] })), ["notifyMigration"]);
  assert.deepEqual(kinds(base({ proposals: [p], now: 1_550 })), ["notifyMigration", "raiseQDay"]);
  assert.deepEqual(kinds(base({ proposals: [p], now: 1_550, parties: [{ role: "school", migrated: true }] })), ["notifyMigration"]);
});
test("Sunset 2: a rejected proposal (like Diana's proposal 4) is ignored", () => {
  assert.deepEqual(kinds(base({ proposals: [{ id: "4", status: "PROPOSAL_STATUS_REJECTED", types: ["/qorechain.pqc.v1.MsgDeprecateAlgorithm"] }] })), []);
});
test("journal anchors once a term", () => {
  assert.deepEqual(kinds(base({ term: 4, journal: { count: 9, anchoredCount: 5, anchoredTerm: 3 } })), ["anchorJournal"]);
  assert.deepEqual(kinds(base({ term: 3, journal: { count: 9, anchoredCount: 5, anchoredTerm: 3 } })), []);
});
test("a closed trust does nothing", () => assert.deepEqual(kinds(base({ now: 5_000, mode: { closed: true } })), []));
