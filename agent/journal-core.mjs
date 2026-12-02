// The journal's rules, shared by the agent (Node) and the web app (browser): the canonical form, the
// entry hash and the verifier. No file access here, so the browser can load this exact file and check
// every signature itself.
import { keccak256, toUtf8Bytes, getBytes } from "ethers";
import { mldsa87 } from "@qorechain/pqc";

export const GENESIS = "0x" + "00".repeat(32);

/** Canonical JSON: keys sorted, no whitespace, so the same entry always hashes the same. */
export function canonical(v) {
  if (v === null || typeof v !== "object") return JSON.stringify(typeof v === "bigint" ? String(v) : v);
  if (Array.isArray(v)) return "[" + v.map(canonical).join(",") + "]";
  return "{" + Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => JSON.stringify(k) + ":" + canonical(v[k])).join(",") + "}";
}

export const entryHash = (body) => keccak256(toUtf8Bytes("BURSE-JOURNAL-v1|" + canonical(body)));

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
