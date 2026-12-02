// Checks the agent's journal in this browser: every entry's hash, every link to the entry before,
// and every ML-DSA-87 signature, against the agent's public key as Diana's x/pqc registry holds it.
// It loads the very file the agent itself uses (agent/journal-core.mjs), served at /pkg/journal-core.mjs.
import { get } from "./api.js";

export async function checkJournal(which, onProgress = () => {}) {
  const [{ verifyJournal, entryHash }, { mldsa87 }, { getBytes }, J] = await Promise.all([
    import("/pkg/journal-core.mjs"), import("@qorechain/pqc"), import("ethers"), get(`/api/journal?which=${which}`),
  ]);
  const key = getBytes(J.key);
  const t0 = performance.now();
  // Entry by entry, so the page can show progress; then the shared verifier over the whole chain.
  let prev = "0x" + "00".repeat(32);
  for (const [i, e] of J.entries.entries()) {
    const { hash, sig, ...body } = e;
    const why = body.seq !== i + 1 ? "sequence gap" : body.prev !== prev ? "broken link" : entryHash(body) !== hash ? "entry changed" : !mldsa87.verify(key, getBytes(hash), getBytes(sig)) ? "bad signature" : null;
    if (why) return { ok: false, at: i + 1, why, count: J.entries.length, keySource: J.keySource };
    prev = hash;
    if (i % 4 === 3) { onProgress(i + 1, J.entries.length); await new Promise((r) => setTimeout(r)); }
  }
  const whole = verifyJournal(J.entries, key);
  return { ...whole, ms: Math.round(performance.now() - t0), count: J.entries.length, keySource: J.keySource, keyAlgorithm: J.keyAlgorithm, agent: J.agent };
}
