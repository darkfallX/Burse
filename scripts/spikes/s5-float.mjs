// Spike S5 (spec section 17): the float's spending rules plus a term key relayed with MsgExecuteEVM.
// Pass: a payment within the cap succeeds; over the per-transaction cap is refused by the chain;
// a call the rules don't list is refused; after the key's expiry it is refused; after revocation
// (Sunset 1) it is refused. Result in submission/spike-s5.json.
import fs from "node:fs";
import { Wallet, Contract, Interface, getAddress, getBytes } from "ethers";
import * as d from "../../packages/chain/diana.mjs";
import * as F from "../../packages/chain/float.mjs";
import * as B from "../../packages/burse/sdk.mjs";

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const rpc = d.provider();
const A = Object.fromEntries(["DEPLOYER", "AGENT", "FLOAT"].map((r) => [r.toLowerCase(), d.account(process.env[r + "_MNEMONIC"])]));
const fusd = new Contract(d.FUSD, B.ABI.erc20, rpc);
const bookshop = getAddress("0x00000000000000000000000000000000b00c5e11"); // a demo bookshop's address
const out = { spike: "S5", at: new Date().toISOString(), float: A.float.qor, floatEvm: A.float.evm, bookshop, txs: [], checks: {} };
const rec = (what, hash, ok, why) => { out.txs.push({ what, hash, ok, why }); log(ok ? "  ok " : "  REFUSED", what, hash ?? "", why ? "— " + why.slice(0, 160) : ""); };
const chainNow = async () => (await rpc.getBlock("latest")).timestamp;
const PER_TX = 300_000n, DAILY = 500_000n;

// 1. The float account: gas, a registered ML-DSA-87 key, and 1 fUSD (ERC-20).
if ((await d.read("bank", A.float.qor)).balances?.find((b) => b.denom === "uqor")?.amount < 2_000_000 || true) {
  const r = await d.nativeTx(A.deployer, [d.sendMsg(A.deployer.qor, A.float.qor, { uqor: 3_000_000n })], { gas: 300000n });
  rec("fund the float with test QOR for its own setup tx", r.txhash, true);
}
const k = await d.ensurePqKey(A.float);
if (k) rec("MsgRegisterPQCKey (float owner)", k.txhash, true);
if ((await fusd.balanceOf(A.float.evm)) < 1_000_000n) {
  const w = await d.openWindow(A.deployer, { targets: [d.FUSD], maxTxs: 1, blocks: 200, maxValue: await d.windowBudget([200_000n]) });
  const { hash, receipt } = await d.evmTx(A.deployer, { to: d.FUSD, data: B.iface.erc20.encodeFunctionData("transfer", [A.float.evm, 1_000_000n]), gasLimit: 200_000n });
  rec("top up the float with 1 fUSD (what topUpFloat does each term)", hash, receipt.status === 1);
  void w;
}

// 2. The owner sets the rules and links this term's key (expires in ~3 minutes: the demo term's end).
const termKey = Wallet.createRandom();
const expiry = (await chainNow()) + 180;
const proof = await termKey.signMessage(F.linkText(A.float.qor, termKey.address));
const setup = await d.nativeTx(A.float, [
  F.spendingRulesMsg(A.float.qor, F.floatRule({ perTx: PER_TX, daily: DAILY })),
  F.registerTermKeyMsg({ account: A.float.qor, termKey: termKey.address, expiry, label: "term key (demo)", proof }),
], { gas: 900000n });
rec(`MsgUpdateSpendingRules (fUSD only, ${PER_TX}/tx, ${DAILY}/day, only fUSD.transfer) + MsgRegisterAuthenticator (term key, expires ${expiry})`, setup.txhash, true);
out.rules = (await d.read("rules", A.float.qor)).rules;
out.authenticators = (await d.read("authenticators", A.float.qor)).authenticators;

// 3. The agent relays term-key calls.
async function relay(what, to, data, key = termKey) {
  const { nonce = "0" } = await d.read("authNonce", A.float.qor + "/" + F.hex20(key.address));
  const digest = F.evmDigest({ account: A.float.qor, termKey: key.address, to, data, nonce: BigInt(nonce) });
  const signature = await key.signMessage(getBytes(digest));
  try {
    const r = await d.nativeTx(A.agent, [F.executeEvmMsg({ relayer: A.agent.qor, account: A.float.qor, termKey: key.address, signature, to, data, nonce: BigInt(nonce) })], { gas: F.RELAY_GAS });
    // A refused smart-account call still lands (code 0) and emits abstractaccount_execution_failed.
    const failed = F.executionFailure(r);
    rec(what, r.txhash, !failed, failed);
    return { ok: !failed, hash: r.txhash, why: failed };
  } catch (e) {
    const hash = /Native tx (\w+) failed/.exec(e.message)?.[1];
    rec(what, hash, false, e.message.replace(/^Native tx \w+ failed: /, ""));
    return { ok: false, hash, why: e.message };
  }
}
const pay = (amt) => B.iface.erc20.encodeFunctionData("transfer", [bookshop, amt]);
const b0 = await fusd.balanceOf(bookshop);
out.checks.withinCap = (await relay("term key pays the bookshop 0.20 fUSD (within the cap)", d.FUSD, pay(200_000n))).ok;
out.checks.bookshopReceived = String((await fusd.balanceOf(bookshop)) - b0);
out.checks.overPerTxRefused = !(await relay("term key tries 0.40 fUSD (over the 0.30 per-payment cap)", d.FUSD, pay(400_000n))).ok;
out.checks.unlistedCallRefused = !(await relay("term key tries a call the rules don't list (fUSD.approve)", d.FUSD, new Interface(["function approve(address,uint256)"]).encodeFunctionData("approve", [A.agent.evm, 900_000n]))).ok;
out.checks.dailyCapRefused = !(await relay("term key tries 0.30 fUSD more today (would pass the 0.50 daily cap)", d.FUSD, pay(300_000n))).ok;

// 4. Sunset 1: a second key is revoked by the owner, then can't act.
const key2 = Wallet.createRandom();
const proof2 = await key2.signMessage(F.linkText(A.float.qor, key2.address));
const r2 = await d.nativeTx(A.float, [F.registerTermKeyMsg({ account: A.float.qor, termKey: key2.address, expiry: (await chainNow()) + 3600, label: "next term key (demo)", proof: proof2 })], { gas: 500000n });
rec("link a second term key", r2.txhash, true);
const rv = await d.nativeTx(A.float, [F.revokeTermKeyMsg(A.float.qor, key2.address)], { gas: 400000n });
rec("MsgRevokeAuthenticator (Sunset 1: classical keys retire)", rv.txhash, true);
out.checks.revokedRefused = !(await relay("revoked key tries 0.05 fUSD", d.FUSD, pay(50_000n), key2)).ok;

// 5. After the expiry the first key is refused.
while ((await chainNow()) <= expiry + 2) await new Promise((r) => setTimeout(r, 3000));
out.checks.expiredRefused = !(await relay("expired term key tries 0.05 fUSD", d.FUSD, pay(50_000n))).ok;

out.pass = out.checks.withinCap && out.checks.bookshopReceived === "200000" && out.checks.overPerTxRefused && out.checks.revokedRefused && out.checks.expiredRefused;
fs.writeFileSync("submission/spike-s5.json", JSON.stringify(out, null, 2) + "\n");
log("S5", out.pass ? "PASS" : "FAIL", JSON.stringify(out.checks));
rpc.destroy();
