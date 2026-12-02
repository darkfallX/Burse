// Burse Last Key: a Winternitz one-time signature over keccak256 (WOTS+-style, after RFC 8391).
// The reference implementation. contracts/evm/LastKey.sol must agree with it byte for byte;
// tests/unit/lastkey.test.mjs and tests/foundry/LastKey.t.sol check that.
//
// Parameters: n = 32 bytes, w = 16, so 64 message digits + 3 checksum digits = 67 chains of 15 steps.
// Differences from RFC 8391, on purpose:
//   - keccak256 instead of SHA-256 or SHAKE (the EVM has keccak256 natively);
//   - the per-step tweak is keccak("BURSE-LK-C" | pkSeed | chain i | step j | value) instead of a
//     PRF-derived bitmask plus key; it serves the same purpose (no multi-target attacks across chains,
//     steps or keys, because pkSeed is unique per key);
//   - the public key is compressed into one commitment C = keccak("BURSE-LK-PK" | pkSeed | pk_0..pk_66)
//     instead of an L-tree. Only C and pkSeed are ever published before the key is used.
import { keccak256, concat, getBytes, toBeHex, zeroPadValue, hexlify, toUtf8Bytes } from "ethers";

export const W = 16;
export const LEN1 = 64; // message digits (256 bits / 4)
export const LEN2 = 3; // checksum digits: max checksum is 64 * 15 = 960 = 0x3C0, which fits in 3 nibbles
export const LEN = LEN1 + LEN2; // 67 chains
export const MAX_STEP = W - 1; // 15

const TAG_SK = toUtf8Bytes("BURSE-LK-SK");
const TAG_PKSEED = toUtf8Bytes("BURSE-LK-PKSEED");
const TAG_STEP = toUtf8Bytes("BURSE-LK-C");
const TAG_PK = toUtf8Bytes("BURSE-LK-PK");

const u8 = (n) => Uint8Array.of(n & 0xff);
const u32 = (n) => getBytes(zeroPadValue(toBeHex(n), 4));
const b32 = (h) => {
  const b = getBytes(h);
  if (b.length !== 32) throw new Error("expected 32 bytes");
  return b;
};

/** Public randomness for one key. Derived, so the paper sheet only needs the seed. */
export function pkSeedOf(seed, role, generation) {
  return keccak256(concat([TAG_PKSEED, b32(seed), u8(role), u32(generation)]));
}

/** The secret start of chain i. */
export function secretOf(seed, role, generation, i) {
  return keccak256(concat([TAG_SK, b32(seed), u8(role), u32(generation), u8(i)]));
}

/** One step along chain i, from position j to j + 1. */
export function step(pkSeed, i, j, value) {
  return keccak256(concat([TAG_STEP, b32(pkSeed), u8(i), u8(j), b32(value)]));
}

/** Walk chain i from position `from` up to position `to`. */
export function walk(pkSeed, i, value, from, to) {
  let v = value;
  for (let j = from; j < to; j++) v = step(pkSeed, i, j, v);
  return v;
}

/** The 67 base-16 digits of a 32-byte message hash: 64 nibbles big-endian, then the checksum. */
export function digits(msgHash) {
  const bytes = b32(msgHash);
  const d = [];
  for (const byte of bytes) d.push(byte >> 4, byte & 0x0f);
  let checksum = 0;
  for (const x of d) checksum += MAX_STEP - x;
  // checksum <= 960 = 0x3C0: three big-endian nibbles, zero-padded.
  d.push((checksum >> 8) & 0x0f, (checksum >> 4) & 0x0f, checksum & 0x0f);
  return d;
}

export function commitmentOf(pkSeed, publicKeys) {
  if (publicKeys.length !== LEN) throw new Error("expected 67 public values");
  return keccak256(concat([TAG_PK, b32(pkSeed), ...publicKeys.map(b32)]));
}

/** Everything about one key. Keep `seed` secret; publish only `commitment` and `pkSeed`. */
export function keygen(seed, role, generation) {
  const pkSeed = pkSeedOf(seed, role, generation);
  const publicKeys = [];
  for (let i = 0; i < LEN; i++) publicKeys.push(walk(pkSeed, i, secretOf(seed, role, generation, i), 0, MAX_STEP));
  return { pkSeed, commitment: commitmentOf(pkSeed, publicKeys), publicKeys };
}

/** Sign once. Signing two different messages with the same (seed, role, generation) leaks the key. */
export function sign(seed, role, generation, msgHash) {
  const pkSeed = pkSeedOf(seed, role, generation);
  return digits(msgHash).map((d, i) => walk(pkSeed, i, secretOf(seed, role, generation, i), 0, d));
}

/** Rebuild the commitment from a signature. Equal to the stored commitment iff the signature is valid. */
export function recover(pkSeed, msgHash, signature) {
  if (signature.length !== LEN) throw new Error("expected 67 signature values");
  const d = digits(msgHash);
  return commitmentOf(pkSeed, signature.map((s, i) => walk(pkSeed, i, s, d[i], MAX_STEP)));
}

export function verify(commitment, pkSeed, msgHash, signature) {
  try {
    return recover(pkSeed, msgHash, signature).toLowerCase() === hexlify(b32(commitment)).toLowerCase();
  } catch {
    return false;
  }
}

/** Number of keccak calls verification costs for this message (for gas estimates). */
export function verifyCost(msgHash) {
  return digits(msgHash).reduce((n, d) => n + (MAX_STEP - d), 0) + 1;
}

export const ROLE = { GUARDIAN: 0, CHILD: 1 };
