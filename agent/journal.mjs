// The agent's journal: every decision is one JSON line, signed with the agent's ML-DSA-87 key and
// hash-chained to the line before it. The head is anchored on chain (payInvoice carries it, and
// anchorJournal() emits it), so "the agent can't rewrite its own history".
import fs from "node:fs";
import { hexlify, getBytes } from "ethers";
import { GENESIS, entryHash } from "./journal-core.mjs";
export { GENESIS, canonical, entryHash, verifyJournal } from "./journal-core.mjs";

export function createJournal({ file, signer }) {
  const lines = file && fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  const head = () => (lines.length ? lines[lines.length - 1].hash : GENESIS);
  return {
    head,
    count: () => lines.length,
    entries: () => lines.slice(),
    /** Append one decision. Returns the entry with its hash and signature. */
    append(record) {
      const body = { seq: lines.length + 1, prev: head(), at: new Date().toISOString(), ...record };
      const hash = entryHash(body);
      const sig = hexlify(signer.pqSign(getBytes(hash)));
      const entry = { ...body, hash, sig };
      lines.push(entry);
      if (file) fs.appendFileSync(file, JSON.stringify(entry) + "\n");
      return entry;
    },
  };
}

