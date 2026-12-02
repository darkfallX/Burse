// Spike S8 (spec section 17): the guardian pays the agent's gas through x/feegrant, with a spend
// limit and an expiry, so the agent's own account never needs a balance top-up.
// Pass: an agent tx naming the guardian as fee granter is paid by the grant (the guardian's balance
// drops by the fee, the agent's doesn't); a tx over the limit is refused; after the expiry refused.
// Result in submission/spike-s8.json.
import fs from "node:fs";
import { MsgGrantAllowance, MsgRevokeAllowance } from "cosmjs-types/cosmos/feegrant/v1beta1/tx.js";
import { BasicAllowance } from "cosmjs-types/cosmos/feegrant/v1beta1/feegrant.js";
import * as d from "../../packages/chain/diana.mjs";

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const A = Object.fromEntries(["PARENT", "AGENT", "DEPLOYER"].map((r) => [r.toLowerCase(), d.account(process.env[r + "_MNEMONIC"])]));
const out = { spike: "S8", at: new Date().toISOString(), granter: A.parent.qor, grantee: A.agent.qor, txs: [], checks: {} };
const uqor = async (a) => BigInt((await d.read("bank", a.qor)).balances?.find((b) => b.denom === "uqor")?.amount ?? 0);
const rec = (what, hash, ok, why) => { out.txs.push({ what, hash, ok, why }); log(ok ? "  ok " : "  REFUSED", what, hash ?? "", why ? "— " + String(why).slice(0, 160) : ""); };
const blockTime = async () => Math.floor(new Date((await (await fetch(d.REST + "/cosmos/base/tendermint/v1beta1/blocks/latest")).json()).block.header.time).getTime() / 1000);

function grantMsg(granter, grantee, limitUqor, expirationUnix) {
  const allowance = BasicAllowance.fromPartial({ spendLimit: [{ denom: "uqor", amount: String(limitUqor) }], expiration: { seconds: BigInt(expirationUnix), nanos: 0 } });
  return {
    typeUrl: "/cosmos.feegrant.v1beta1.MsgGrantAllowance",
    value: MsgGrantAllowance.encode(MsgGrantAllowance.fromPartial({ granter, grantee, allowance: { typeUrl: "/cosmos.feegrant.v1beta1.BasicAllowance", value: BasicAllowance.encode(allowance).finish() } })).finish(),
  };
}
const revokeMsg = (granter, grantee) => ({ typeUrl: "/cosmos.feegrant.v1beta1.MsgRevokeAllowance", value: MsgRevokeAllowance.encode({ granter, grantee }).finish() });
// The agent's own cheapest useful tx: a memo-only self-send of 1 uqor, its fee paid by the grant.
const agentTx = (what, gas = 300000n) =>
  d.nativeTx(A.agent, [d.sendMsg(A.agent.qor, A.agent.qor, { uqor: 1n })], { gas, granter: A.parent.qor, memo: "burse agent heartbeat (fee grant)" })
    .then((r) => { rec(what, r.txhash, true); return { ok: true, r }; })
    .catch((e) => { rec(what, /Native tx (\w+)/.exec(e.message)?.[1], false, e.message); return { ok: false, why: e.message }; });

if ((await uqor(A.parent)) < 3_000_000n) rec("top up the guardian", (await d.nativeTx(A.deployer, [d.sendMsg(A.deployer.qor, A.parent.qor, { uqor: 4_000_000n })], { gas: 300000n })).txhash, true);
// Replace any earlier grant, then grant 0.08 QOR (enough for two 300k-gas txs at 0.0375 each) for 2 minutes.
// (A hybrid-signed tx needs ~205k gas, so 200k runs out; the fee is still taken from the grant.)
await d.nativeTx(A.parent, [revokeMsg(A.parent.qor, A.agent.qor)], { gas: 200000n }).catch(() => {});
const expiry = (await blockTime()) + 120;
const g = await d.nativeTx(A.parent, [grantMsg(A.parent.qor, A.agent.qor, 80_000n, expiry)], { gas: 300000n });
rec(`MsgGrantAllowance: guardian pays up to 0.08 QOR of the agent's fees until ${expiry}`, g.txhash, true);
out.allowance = await d.read("feegrant", `${A.parent.qor}/${A.agent.qor}`).catch((e) => ({ error: e.message }));

const p0 = await uqor(A.parent), a0 = await uqor(A.agent);
const t1 = await agentTx("agent tx #1 with fee granter = guardian (fee 0.0375 QOR)");
const p1 = await uqor(A.parent), a1 = await uqor(A.agent);
out.checks.paidByGrant = t1.ok && p0 - p1 === 37_500n && a0 - a1 === 0n;
out.checks.balances = { guardianPaid: String(p0 - p1), agentPaid: String(a0 - a1) };
await agentTx("agent tx #2 (fee 0.0375 QOR, total 0.075 of 0.08)");
out.checks.overLimitRefused = !(await agentTx("agent tx #3 with a 0.05 QOR fee (would pass the 0.08 limit)", 400000n)).ok;

// A second grant that expires, then a tx after it.
const exp2 = (await blockTime()) + 20;
await d.nativeTx(A.parent, [revokeMsg(A.parent.qor, A.agent.qor)], { gas: 200000n }).catch(() => {});
rec("MsgGrantAllowance (expires in 20 s)", (await d.nativeTx(A.parent, [grantMsg(A.parent.qor, A.agent.qor, 1_000_000n, exp2)], { gas: 300000n })).txhash, true);
while ((await blockTime()) <= exp2 + 2) await new Promise((r) => setTimeout(r, 3000));
out.checks.expiredRefused = !(await agentTx("agent tx after the grant expired")).ok;

out.pass = out.checks.paidByGrant && out.checks.overLimitRefused && out.checks.expiredRefused;
fs.writeFileSync("submission/spike-s8.json", JSON.stringify(out, null, 2) + "\n");
log("S8", out.pass ? "PASS" : "FAIL", JSON.stringify(out.checks));
