// Native messages Burse sends besides windows and transfers: fee grants (the guardian pays the
// agent's gas) and ML-DSA-87 key rotation (the handover at 18; the Sunset 2 drill).
import { BinaryWriter } from "cosmjs-types/binary.js";
import { MsgGrantAllowance, MsgRevokeAllowance } from "cosmjs-types/cosmos/feegrant/v1beta1/tx.js";
import { BasicAllowance } from "cosmjs-types/cosmos/feegrant/v1beta1/feegrant.js";
import { mldsa87 } from "@qorechain/pqc";
import { getBytes } from "ethers";
import { CHAIN_ID } from "./diana.mjs";

const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

/** x/feegrant: `granter` pays up to `limitUqor` of `grantee`'s fees until `expirationUnix`. */
export function grantMsg(granter, grantee, limitUqor, expirationUnix) {
  const allowance = BasicAllowance.fromPartial({ spendLimit: [{ denom: "uqor", amount: String(limitUqor) }], expiration: { seconds: BigInt(expirationUnix), nanos: 0 } });
  return {
    typeUrl: "/cosmos.feegrant.v1beta1.MsgGrantAllowance",
    value: MsgGrantAllowance.encode(MsgGrantAllowance.fromPartial({ granter, grantee, allowance: { typeUrl: "/cosmos.feegrant.v1beta1.BasicAllowance", value: BasicAllowance.encode(allowance).finish() } })).finish(),
  };
}
export const revokeGrantMsg = (granter, grantee) => ({ typeUrl: "/cosmos.feegrant.v1beta1.MsgRevokeAllowance", value: MsgRevokeAllowance.encode({ granter, grantee }).finish() });

/** An ML-DSA-87 key pair from a 32-byte seed (hex), in the shape diana.mjs accounts use. */
export function pqKeyFromSeed(seedHex) {
  const kp = mldsa87.keygen(getBytes(seedHex));
  return { algorithmId: 1, publicKey: kp.publicKey, secretKey: kp.secretKey };
}

/** MsgRotatePQCKey: the old and the new key both sign the same sentence.
 *  Adapted from the builder's Clainova repository (web/native.js). */
export function rotateKeyMsg(account, oldKey, newKey) {
  const bytes = new TextEncoder().encode(["qorechain-pqc-rotate-v1", CHAIN_ID, 1, account, hex(oldKey.publicKey), hex(newKey.publicKey)].join("|"));
  const value = BinaryWriter.create().uint32(10).string(account).uint32(18).bytes(oldKey.publicKey).uint32(26).bytes(newKey.publicKey)
    .uint32(34).bytes(mldsa87.sign(oldKey.secretKey, bytes)).uint32(42).bytes(mldsa87.sign(newKey.secretKey, bytes)).finish();
  return { typeUrl: "/qorechain.pqc.v1.MsgRotatePQCKey", value };
}

/** The same account object, now signing with `key` (after a rotation). */
export const withPqKey = (acct, key) => ({ ...acct, pqKey: key, pqSign: (b) => mldsa87.sign(key.secretKey, getBytes(b)) });
