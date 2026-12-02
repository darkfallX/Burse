// Writes packages/lastkey/vectors.json: known-answer vectors for the Last Key scheme.
// Regenerating must give the same file; tests/unit/lastkey.test.mjs checks it.
import fs from "node:fs";
import { keccak256, toUtf8Bytes } from "ethers";
import { keygen, sign, verifyCost } from "../packages/lastkey/index.mjs";

const cases = [
  { name: "all-zero digest (worst case)", seed: keccak256(toUtf8Bytes("vector-1")), role: 0, generation: 1, msgHash: "0x" + "00".repeat(32) },
  { name: "all-ones digest (best case)", seed: keccak256(toUtf8Bytes("vector-2")), role: 1, generation: 1, msgHash: "0x" + "ff".repeat(32) },
  { name: "ENTER_QDAY", seed: keccak256(toUtf8Bytes("vector-3")), role: 0, generation: 7, msgHash: keccak256(toUtf8Bytes("ENTER_QDAY")) },
];
const out = cases.map((c) => {
  const { commitment, pkSeed } = keygen(c.seed, c.role, c.generation);
  return { ...c, pkSeed, commitment, keccakCalls: verifyCost(c.msgHash), signature: sign(c.seed, c.role, c.generation, c.msgHash) };
});
fs.writeFileSync(new URL("../packages/lastkey/vectors.json", import.meta.url), JSON.stringify(out, null, 2) + "\n");
console.log(out.map((v) => `${v.name}: ${v.commitment} (${v.keccakCalls} keccak calls)`).join("\n"));
