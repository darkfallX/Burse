// Diana (QoreChain testnet) access for scripts and the agent: hybrid-signed native transactions
// (secp256k1 + ML-DSA-87), scoped EVM windows, and EVM transactions sent inside them.
// Patterns adapted from the builder's own Clainova repository (web/native.js, server/native.mjs,
// .data/diana-deployer/run-v5.mjs), as the rules require us to say.
import { HDNodeWallet, Wallet, JsonRpcProvider, FetchRequest, encodeBase64, sha256, getBytes, getAddress, keccak256 } from "ethers";
import {
  addressFromBytes,
  parseAddress,
  buildRegisterPqKeyMessage,
  classicalKeyFromPrivate,
  deriveCanonicalPqKey,
  signHybrid,
} from "@qorechain/qoresign";
import { TxBody, AuthInfo } from "cosmjs-types/cosmos/tx/v1beta1/tx.js";
import { PubKey } from "cosmjs-types/cosmos/crypto/secp256k1/keys.js";
import { MsgSend } from "cosmjs-types/cosmos/bank/v1beta1/tx.js";
import { Coin } from "cosmjs-types/cosmos/base/v1beta1/coin.js";
import { BinaryWriter } from "cosmjs-types/binary.js";
import { mldsa87 } from "@qorechain/pqc";
import { openEvmWindowMsg, closeEvmWindowMsg } from "@qorechain/wallet-adapter";

export const CHAIN_ID = "qorechain-diana";
export const EVM_CHAIN_ID = 9800n;
export const REST = process.env.DIANA_REST || "https://api-testnet.qore.host";
export const EVM_RPC = process.env.DIANA_EVM_RPC || "https://evm-testnet.qore.host";
// CometBFT RPC: transactions are broadcast and confirmed here. On 2 Dec Diana's REST took 20 to 30 seconds
// a call while this answered in 2 to 9, and blocks kept coming every 1.5 seconds.
export const RPC = process.env.DIANA_RPC || "https://rpc-testnet.qore.host";
export const FUSD = "0x97143B771D34ddb9130b807b135Ae675A5a963CA";
// QoreChain's explorer serves mainnet by default; ?network=testnet selects Diana (qorechain-diana).
export const EXPLORER = "https://explore.qore.network";
export const NET = "?network=testnet";

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
export const qorAddress = (evm) => addressFromBytes(getBytes(evm)).bech32;
export const evmAddress = (qor) => getAddress(parseAddress(qor).hex);

// Reads retry a busy or slow endpoint (timeouts, 503 "too many concurrent requests"), up to three tries.
// Sends are never retried here, so nothing is broadcast twice.
class PatientProvider extends JsonRpcProvider {
  async send(method, params) {
    for (let attempt = 1; ; attempt++) {
      try {
        return await super.send(method, params);
      } catch (e) {
        const busy = ["TIMEOUT", "SERVER_ERROR", "ECONNRESET", "ETIMEDOUT", "ECONNREFUSED", "EAI_AGAIN", "EPIPE"].includes(e?.code) ||
          /timeout|503|429|concurrent|ECONNRESET|socket|fetch failed/i.test(String(e?.message));
        if (!busy || attempt >= 3 || method === "eth_sendRawTransaction") throw e;
        await pause(1500 * attempt);
      }
    }
  }
}

let rpc;
export function provider() {
  if (!rpc) {
    // ethers waits 5 minutes for an answer by default; on a slow evening that froze a run for 11 minutes.
    // 45 seconds, then a clear error the caller can retry or show.
    const req = new FetchRequest(EVM_RPC);
    req.timeout = 45_000;
    rpc = new PatientProvider(req, Number(EVM_CHAIN_ID), { staticNetwork: true, cacheTimeout: -1 });
    rpc.pollingInterval = 1200;
  }
  return rpc;
}

/** A Diana account from a BIP-39 mnemonic: classical key, canonical ML-DSA-87 key, both addresses. */
export function account(mnemonic) {
  const wallet = HDNodeWallet.fromPhrase(mnemonic);
  const qor = qorAddress(wallet.address);
  const classicalKey = classicalKeyFromPrivate(getBytes(wallet.privateKey), "eth_secp256k1");
  const pqKey = deriveCanonicalPqKey({ address: qor, mnemonic });
  return {
    wallet,
    evm: wallet.address,
    qor,
    classicalKey,
    pqKey,
    /** ML-DSA-87 signature over raw bytes (what pqcVerify checks on chain). */
    pqSign: (bytes) => mldsa87.sign(pqKey.secretKey, getBytes(bytes)),
  };
}

export function freshMnemonic() {
  return Wallet.createRandom().mnemonic.phrase;
}

// ---------- REST ----------

const PATHS = {
  receipt: "/cosmos/tx/v1beta1/txs/",
  account: "/cosmos/auth/v1beta1/account_info/",
  key: "/qorechain/pqc/v1/account/",
  window: "/qorechain/pqc/v1/evm_window/",
  kem: "/qorechain/pqc/v1/kem/",
  bank: "/cosmos/bank/v1beta1/balances/",
  params: "/qorechain/pqc/v1/params",
  // Smart-account (x/abstractaccount) reads: keys linked to an account, the rules that bound
  // them, and "<qor1 account>/<key hex>" -> the nonce the key's next call must carry.
  authenticators: "/qorechain/abstractaccount/v1/accounts/",
  rules: "/qorechain/abstractaccount/v1/accounts/",
  authNonce: "/qorechain/abstractaccount/v1/auth_nonce/",
  feegrant: "/cosmos/feegrant/v1beta1/allowance/",
  gov: "/cosmos/gov/v1/proposals",
};
const SUFFIX = { authenticators: "/authenticators", rules: "/spending_rules" };

export async function read(action, value = "") {
  const path = PATHS[action];
  if (!path) throw Error("Unknown read " + action);
  for (let left = 2; ; left--) {
    try {
      const res = await fetch(REST + path + value + (SUFFIX[action] ?? ""), { signal: AbortSignal.timeout(30000) });
      if (res.status === 404 && action === "receipt") return { pending: true };
      if (res.status === 404 && (action === "account" || action === "key")) return { found: false, missing: true };
      if (res.ok) return res.json();
      if (res.status < 500 || !left) throw Error(`Diana ${action} ${res.status}: ${(await res.text()).slice(0, 300)}`);
    } catch (e) {
      if (!left) throw e;
    }
    await pause(800);
  }
}

async function cometCall(method, params, timeout = 20000) {
  const res = await fetch(RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(timeout),
  });
  return res.json();
}

async function broadcast(raw) {
  let j;
  try { j = await cometCall("broadcast_tx_sync", { tx: raw }); } catch { j = null; } // unreachable: REST below
  if (j?.result) {
    if (![0, 19].includes(Number(j.result.code))) throw Error("Diana refused the transaction: " + String(j.result.log).slice(0, 500));
    return j.result.hash;
  }
  if (j?.error && !/timed out|timeout/i.test(JSON.stringify(j.error))) throw Error("Diana refused the transaction: " + JSON.stringify(j.error).slice(0, 500));
  return broadcastRest(raw);
}

async function broadcastRest(raw) {
  const res = await fetch(REST + "/cosmos/tx/v1beta1/txs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ tx_bytes: raw, mode: "BROADCAST_MODE_SYNC" }),
    signal: AbortSignal.timeout(20000),
  });
  const body = await res.json();
  const r = body.tx_response;
  if (!r || ![0, 19].includes(Number(r.code))) throw Error("Diana refused the transaction: " + (r?.raw_log || JSON.stringify(body)).slice(0, 500));
  return r.txhash;
}

/** The tx's result from the CometBFT RPC, in the REST shape callers read (txhash, code, raw_log, events). */
async function cometReceipt(hash) {
  const res = await fetch(RPC + "/tx?hash=0x" + hash, { signal: AbortSignal.timeout(15000) });
  const j = await res.json();
  if (j.error) { if (/not found/i.test(String(j.error.data))) return null; throw Error(String(j.error.data ?? j.error.message)); }
  const t = j.result.tx_result;
  return { txhash: j.result.hash, height: j.result.height, code: t.code, raw_log: t.log, events: t.events, gas_used: t.gas_used };
}

/**
 * A landed native tx in the REST shape (txhash, code, raw_log, events), or null if Diana doesn't have it
 * (yet). Asks the CometBFT RPC, then REST; throws only when neither answers.
 */
export async function receipt(hash) {
  hash = hash.replace(/^0x/i, "").toUpperCase();
  let last;
  for (let attempt = 0; attempt < 2; attempt++) {
    try { return await cometReceipt(hash); } catch (e) { last = e; }
    try { return (await read("receipt", hash)).tx_response ?? null; } catch (e) { last = e; }
  }
  throw last;
}

export async function waitNative(hash, seconds = 150) {
  const until = Date.now() + seconds * 1000;
  for (let i = 0; Date.now() < until; i++) {
    let r = null;
    try { r = await receipt(hash); } catch { r = null; }
    if (r) {
      if (Number(r.code) !== 0) throw Error(`Native tx ${hash} failed: ${r.raw_log}`);
      return r;
    }
    await pause(1500);
  }
  throw Error("Native tx still pending: " + hash);
}

// An account number never changes, so it is read once. The sequence is the account's EVM nonce
// (cosmos/evm keeps them the same), read from the EVM RPC, which stayed fast while REST was slow.
const accountNumbers = new Map();
export async function accountInfo(acct) {
  if (!accountNumbers.has(acct.qor)) {
    const r = await read("account", acct.qor);
    if (r.missing) throw Error(`Account ${acct.qor} does not exist yet: fund it with test QOR first.`);
    accountNumbers.set(acct.qor, r.info.account_number);
    return r.info;
  }
  try {
    return { account_number: accountNumbers.get(acct.qor), sequence: String(await provider().getTransactionCount(acct.evm, "latest")) };
  } catch {
    return (await read("account", acct.qor)).info;
  }
}

/**
 * Sign and broadcast a native transaction. mode "hybrid" (secp256k1 + ML-DSA-87, what Diana requires
 * for everything except the first key registration) or "classicalOnly".
 */
export async function nativeTx(acct, messages, { gas = 400000n, mode = "hybrid", memo = "", granter = "" } = {}) {
  const info = await accountInfo(acct);
  const bodyBytes = TxBody.encode(TxBody.fromPartial({ messages, memo })).finish();
  const authInfoBytes = AuthInfo.encode(
    AuthInfo.fromPartial({
      signerInfos: [
        {
          publicKey: {
            typeUrl: "/cosmos.evm.crypto.v1.ethsecp256k1.PubKey",
            value: PubKey.encode({ key: acct.classicalKey.publicKey }).finish(),
          },
          sequence: BigInt(info.sequence),
          modeInfo: { single: { mode: 1 } },
        },
      ],
      // Diana's minimum gas price is 0.1 uqor; an eighth of the limit leaves headroom.
      fee: { amount: [{ denom: "uqor", amount: String(gas / 8n) }], gasLimit: gas, granter },
    }),
  ).finish();
  const tx = signHybrid({
    chainId: CHAIN_ID,
    accountNumber: BigInt(info.account_number),
    bodyBytes,
    authInfoBytes,
    classicalKey: acct.classicalKey,
    pqKey: acct.pqKey,
    mode,
    signBytesVersion: "v2",
  });
  const raw = encodeBase64(tx.txBytes);
  const expected = sha256(tx.txBytes).slice(2).toUpperCase();
  const hash = await broadcast(raw);
  if (hash.toUpperCase() !== expected) throw Error("Unexpected tx hash");
  return waitNative(hash);
}

/** Register the account's ML-DSA-87 key with proof of possession (once per account). */
export async function ensurePqKey(acct) {
  const key = await read("key", acct.qor);
  if (key.found) {
    if (key.account?.public_key !== encodeBase64(acct.pqKey.publicKey)) throw Error("Registered key differs from this mnemonic");
    return null;
  }
  const msg = buildRegisterPqKeyMessage({
    chainId: CHAIN_ID,
    account: acct.qor,
    pqKey: acct.pqKey,
    classicalPublicKey: acct.classicalKey.publicKey,
  });
  return nativeTx(acct, [msg], { mode: "classicalOnly" });
}

/** MsgConvertCoin: move bank-held fUSD (denom "erc20:<token>") into the ERC-20 contract balance of `toEvm`. */
export function convertMsg(fromQor, toEvm, amount, token = FUSD) {
  const coin = Coin.encode({ denom: "erc20:" + token, amount: String(amount) }).finish();
  const value = BinaryWriter.create().uint32(10).bytes(coin).uint32(18).string(toEvm).uint32(26).string(fromQor).finish();
  return { typeUrl: "/cosmos.evm.erc20.v1.MsgConvertCoin", value };
}
export function sendMsg(fromQor, toQor, { uqor = 0n, fusd = 0n }) {
  const amount = [];
  if (fusd) amount.push({ denom: "erc20:" + FUSD, amount: String(fusd) });
  if (uqor) amount.push({ denom: "uqor", amount: String(uqor) });
  return {
    typeUrl: "/cosmos.bank.v1beta1.MsgSend",
    value: MsgSend.encode(MsgSend.fromPartial({ fromAddress: fromQor, toAddress: toQor, amount })).finish(),
  };
}

/**
 * Open a scoped EVM window: this account may send at most `maxTxs` EVM transactions, only to
 * `targets` (empty = any, needed for contract creation), worth at most `maxValue` uqor, for `blocks`.
 */
export async function openWindow(acct, { targets = [], maxTxs = 1, blocks = 300, maxValue = "0", granter = "" }) {
  const msg = openEvmWindowMsg({ sender: acct.qor, blocks, maxTxs, maxValue: String(maxValue), allowedTargets: targets });
  // `granter`: an x/feegrant allowance pays this tx's fee (the guardian pays the agent's gas).
  return nativeTx(acct, [msg], { gas: 400000n, granter });
}

export async function closeWindow(acct) {
  return nativeTx(acct, [closeEvmWindowMsg({ sender: acct.qor })], { gas: 300000n });
}

export async function windowOf(acct) {
  return read("window", acct.qor).catch((e) => ({ error: String(e.message) }));
}

/**
 * Send one EVM transaction from inside an open window. The EVM nonce is the account's native sequence.
 * Diana's RPC refuses estimates above 5M gas, so callers pass gasLimit for heavy calls.
 */
export async function evmTx(acct, { to, data = "0x", value = 0n, gasLimit }) {
  const p = provider();
  const info = await accountInfo(acct);
  const { gasPrice } = await p.getFeeData();
  const tx = { to, data, value, chainId: Number(EVM_CHAIN_ID), nonce: Number(info.sequence), type: 0, gasPrice };
  tx.gasLimit = gasLimit ?? ((await p.estimateGas({ from: acct.evm, to, data, value })) * 13n) / 10n;
  const raw = await acct.wallet.signTransaction(tx);
  const hash = keccak256(raw);
  await p.send("eth_sendRawTransaction", [raw]);
  const receipt = await p.waitForTransaction(hash, 1, 120000);
  return { hash, receipt, gasLimit: tx.gasLimit };
}

/** A read-only eth_call, with the revert reason decoded when there is one. */
export async function evmCall(from, to, data) {
  return provider().call({ from, to, data });
}

export const explorerTx = (hash) => `${EXPLORER}/tx/${hash}${NET}`;
export const explorerAddress = (a) => `${EXPLORER}/address/${a}${NET}`;

/** A window's max_value bounds transferred value PLUS the maximum fee, in uqor (1 QOR = 1e6 uqor = 1e18 wei). */
export async function windowBudget(gasLimits, valueWei = 0n) {
  const { gasPrice } = await provider().getFeeData();
  const wei = gasLimits.reduce((a, g) => a + BigInt(g), 0n) * gasPrice + valueWei;
  return String(((wei + 999_999_999_999n) / 1_000_000_000_000n) * 11n / 10n + 1n);
}
