// The school's side of "Be the school", in the browser: recompute the invoice's on-chain digest
// from its fields (so the server can't slip a different one in) and sign with ML-DSA-87.
// Same libraries as the server and the agent: @qorechain/pqc and ethers, served unbundled.
import { mldsa87 } from "@qorechain/pqc";
import { AbiCoder, keccak256, getBytes, hexlify } from "ethers";

const T = "tuple(address vault,address school,bytes32 studentRef,uint8 stage,uint32 periodIndex,uint128 amount,uint64 dueAt,bytes32 itemsHash,uint64 nonce)";
export function invoiceDigest(inv, chainId = 9800) {
  const tuple = [inv.vault, inv.school, inv.studentRef, inv.stage, inv.periodIndex, BigInt(inv.amount), inv.dueAt, inv.itemsHash, BigInt(inv.nonce)];
  return keccak256(AbiCoder.defaultAbiCoder().encode(["string", "uint256", T], ["BURSE-INVOICE-V1", chainId, tuple]));
}
/** The demo school's key from its published seed, or a stranger's key from fresh randomness. */
export const schoolKey = (seedHex) => mldsa87.keygen(getBytes(seedHex));
export const forgerKey = () => mldsa87.keygen(crypto.getRandomValues(new Uint8Array(32)));
export const sign = (secretKey, digestHex) => hexlify(mldsa87.sign(secretKey, getBytes(digestHex)));
