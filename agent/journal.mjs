// The agent's journal: every decision is one JSON line, signed with the agent's ML-DSA-87 key and
// hash-chained to the line before it. The head is anchored on chain (payInvoice carries it, and
// anchorJournal() emits it), so "the agent can't rewrite its own history".
import fs from "node:fs";
import { keccak256, toUtf8Bytes, hexlify, getBytes } from "ethers";
import { mldsa87 } from "@qorechain/pqc";

export const GENESIS = "0x" + "00".repeat(32);

/** Canonical JSON: keys sorted, no whitespace, so the same entry always hashes the same. */
export function canonical(v) {
  if (v === null || typeof v !== "object") return JSON.stringify(typeof v === "bigint" ? String(v) : v);
  if (Array.isArray(v)) return "[" + v.map(canonical).join(",") + "]";
  return "{" + Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => JSON.stringify(k) + ":" + canonical(v[k])).join(",") + "}";
}

export const entryHash = (body) => keccak256(toUtf8Bytes("BURSE-JOURNAL-v1|" + canonical(body)));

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

/** Check a whole journal: every hash, every link, every ML-DSA-87 signature. */
export function verifyJournal(entries, agentPublicKey) {
  let prev = GENESIS;
  for (const [i, e] of entries.entries()) {
    const { hash, sig, ...body } = e;
    if (body.seq !== i + 1) return { ok: false, at: i + 1, why: "sequence gap" };
    if (body.prev !== prev) return { ok: false, at: i + 1, why: "broken link" };
    if (entryHash(body) !== hash) return { ok: false, at: i + 1, why: "entry changed" };
    if (!mldsa87.verify(getBytes(agentPublicKey), getBytes(hash), getBytes(sig))) return { ok: false, at: i + 1, why: "bad signature" };
    prev = hash;
  }
  return { ok: true, head: prev, count: entries.length };
}
