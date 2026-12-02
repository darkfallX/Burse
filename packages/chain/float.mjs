// The float: a small QoreChain smart account (x/abstractaccount) for everyday school costs.
// Its spending rules cap every payment (fUSD only, per-transaction and daily limits, only the
// calls listed), and one classical "term key" is linked per term with an expiry at the term's
// end; the agent relays the term key's calls with MsgExecuteEVM and pays the gas.
// Encoders adapted from the builder's own Clainova repository (web/assistant.js), field for field
// as @qorechain/sdk encodes them, as the rules require us to say.
import { BinaryWriter } from "cosmjs-types/binary.js";
import { getAddress, getBytes, sha256, Interface } from "ethers";
import { CHAIN_ID, FUSD } from "./diana.mjs";

export const TERM_KEY_GAS = 400000n;
export const RELAY_GAS = 900000n;
export const TRANSFER = new Interface(["function transfer(address,uint256)"]).getFunction("transfer").selector;

const utf8 = (s) => new TextEncoder().encode(s);
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
export const hex20 = (address) => getAddress(address).slice(2).toLowerCase();
const be64 = (n) => {
  const out = new Uint8Array(8);
  let v = BigInt(n);
  for (let i = 7; i >= 0; i--) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
};
const concat = (parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};
const lp = (b) => concat([be64(b.length), b]);

/** The float's rule: fUSD only, at most `perTx` a payment and `daily` a day, only fUSD.transfer. */
export function floatRule({ perTx, daily, token = FUSD, id = "burse-float" }) {
  const fusd = "erc20/" + getAddress(token);
  return {
    id, enabled: true, allowedDenoms: [fusd],
    denomLimits: [{ denom: fusd, perTxLimit: String(perTx), dailyLimit: String(daily) }],
    allowedEvmCalls: [getAddress(token) + "/" + TRANSFER],
  };
}

function encodeRule(w, rule) {
  const r = BinaryWriter.create();
  if (rule.id) r.uint32(10).string(rule.id);
  if (rule.dailyLimit && BigInt(rule.dailyLimit) !== 0n) r.uint32(16).int64(BigInt(rule.dailyLimit));
  if (rule.perTxLimit && BigInt(rule.perTxLimit) !== 0n) r.uint32(24).int64(BigInt(rule.perTxLimit));
  for (const d of rule.allowedDenoms || []) r.uint32(34).string(d);
  if (rule.enabled) r.uint32(40).bool(true);
  for (const c of rule.allowedEvmCalls || []) r.uint32(50).string(c);
  for (const d of rule.denomLimits || []) {
    const x = BinaryWriter.create();
    if (d.denom) x.uint32(10).string(d.denom);
    if (d.perTxLimit) x.uint32(18).string(d.perTxLimit);
    if (d.dailyLimit) x.uint32(26).string(d.dailyLimit);
    r.uint32(58).bytes(x.finish());
  }
  w.uint32(26).bytes(r.finish());
}

/** MsgUpdateSpendingRules replaces the account's rules wholesale. */
export function spendingRulesMsg(account, rule) {
  const w = BinaryWriter.create().uint32(10).string(account).uint32(18).string(account);
  encodeRule(w, rule);
  return { typeUrl: "/qorechain.abstractaccount.v1.MsgUpdateSpendingRules", value: w.finish() };
}

/** The text a term key signs (EIP-191) to prove it holds the key. */
export function linkText(account, termKey) {
  return ["QoreChain authenticator link v1", "chain: " + CHAIN_ID, "account: " + account, "scheme: secp256k1", "key: " + hex(getBytes(getAddress(termKey)))].join("\n");
}

export function registerTermKeyMsg({ account, termKey, expiry, label, proof }) {
  const w = BinaryWriter.create().uint32(10).string(account).uint32(18).string(account).uint32(26).string("secp256k1")
    .uint32(34).bytes(getBytes(getAddress(termKey))).uint32(42).string("evm").uint32(48).int64(BigInt(expiry));
  if (label) w.uint32(58).string(label);
  w.uint32(66).bytes(getBytes(proof));
  return { typeUrl: "/qorechain.abstractaccount.v1.MsgRegisterAuthenticator", value: w.finish() };
}

export function revokeTermKeyMsg(account, termKey) {
  const value = BinaryWriter.create().uint32(10).string(account).uint32(18).string(account).uint32(26).string("secp256k1")
    .uint32(34).bytes(getBytes(getAddress(termKey))).finish();
  return { typeUrl: "/qorechain.abstractaccount.v1.MsgRevokeAuthenticator", value };
}

/** The 32 bytes a term key signs for one EVM call (QoreChain's v2 digest). */
export function evmDigest({ account, termKey, to, data, nonce, gasLimit = TERM_KEY_GAS }) {
  return sha256(concat([utf8("qorechain-evm-auth-v2"), lp(utf8(CHAIN_ID)), lp(utf8(account)), lp(getBytes(getAddress(termKey))), lp(utf8(to)), lp(utf8("0")), lp(getBytes(data)), be64(nonce), be64(gasLimit)]));
}

/** MsgExecuteEVM: the relayer (the agent) broadcasts and pays gas; the call runs as the float. */
export function executeEvmMsg({ relayer, account, termKey, signature, to, data, nonce, gasLimit = TERM_KEY_GAS }) {
  const w = BinaryWriter.create().uint32(10).string(relayer).uint32(18).string(account).uint32(26).string("secp256k1")
    .uint32(34).bytes(getBytes(getAddress(termKey))).uint32(42).bytes(getBytes(signature)).uint32(50).string(to).uint32(58).string("0");
  const body = getBytes(data);
  if (body.length) w.uint32(66).bytes(body);
  w.uint32(72).uint64(BigInt(gasLimit)).uint32(80).uint64(BigInt(nonce));
  return { typeUrl: "/qorechain.abstractaccount.v1.MsgExecuteEVM", value: w.finish() };
}

/** The chain's refusal of a relayed call, or undefined if it ran. A refused call still lands with
 *  code 0 and emits `abstractaccount_execution_failed` with the reason (e.g. "per-tx limit … exceeded"). */
export function executionFailure(txResponse) {
  const e = (txResponse.events || []).find((x) => x.type === "abstractaccount_execution_failed");
  return e ? e.attributes.find((a) => a.key === "reason")?.value ?? "refused" : undefined;
}
