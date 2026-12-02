import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { keygen, sign, verify, digits, ROLE } from "../../packages/lastkey/index.mjs";

const vectors = JSON.parse(fs.readFileSync(new URL("../../packages/lastkey/vectors.json", import.meta.url)));

test("known-answer vectors reproduce and verify", () => {
  for (const v of vectors) {
    const k = keygen(v.seed, v.role, v.generation);
    assert.equal(k.commitment, v.commitment, v.name);
    assert.equal(k.pkSeed, v.pkSeed, v.name);
    assert.deepEqual(sign(v.seed, v.role, v.generation, v.msgHash), v.signature, v.name);
    assert.ok(verify(v.commitment, v.pkSeed, v.msgHash, v.signature), v.name);
  }
});

test("a changed message or a changed chain is refused", () => {
  const v = vectors[2];
  const other = "0x" + "11".repeat(32);
  assert.equal(verify(v.commitment, v.pkSeed, other, v.signature), false);
  const bad = [...v.signature];
  bad[66] = "0x" + "00".repeat(32);
  assert.equal(verify(v.commitment, v.pkSeed, v.msgHash, bad), false);
});

test("checksum digits are three zero-padded big-endian nibbles", () => {
  assert.deepEqual(digits("0x" + "00".repeat(32)).slice(64), [3, 12, 0]);
  assert.deepEqual(digits("0x" + "ff".repeat(32)).slice(64), [0, 0, 0]);
  assert.equal(digits("0x" + "ab".repeat(32)).length, 67);
});

test("roles are distinct keys", () => {
  const seed = vectors[0].seed;
  assert.notEqual(keygen(seed, ROLE.GUARDIAN, 1).commitment, keygen(seed, ROLE.CHILD, 1).commitment);
});
