import test from "node:test";
import assert from "node:assert/strict";
import { mldsa87 } from "@qorechain/pqc";
import { createJournal, verifyJournal } from "../../agent/journal.mjs";

const pair = mldsa87.keygen(new Uint8Array(32).fill(7));
const signer = { pqSign: (b) => mldsa87.sign(pair.secretKey, b) };

test("a journal verifies end to end and any edit is caught", () => {
  const j = createJournal({ signer });
  j.append({ kind: "pay", invoice: "0x01", amount: "400000" });
  j.append({ kind: "refuse", request: "uncle laptop", reason: "unauthenticated" });
  j.append({ kind: "anchor", head: j.head() });
  assert.deepEqual(verifyJournal(j.entries(), pair.publicKey).ok, true);
  const tampered = j.entries();
  tampered[1] = { ...tampered[1], reason: "approved" };
  assert.equal(verifyJournal(tampered, pair.publicKey).why, "entry changed");
  const dropped = j.entries().filter((e) => e.seq !== 2);
  assert.equal(verifyJournal(dropped, pair.publicKey).ok, false);
});
