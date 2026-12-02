// The judges' sandbox trust: a live vault on Diana the three "Try" doors act on, apart from
// Amara's saved life. One year is one hour (secondsPerYear = 3600), so a new school's 7-day wait is
// about a minute and a term is 20 minutes; the school stage runs for about 40 days of real time.
//
// The sandbox school's ML-DSA-87 key comes from a seed we PUBLISH on purpose (JUDGE_SCHOOL_PQ_SEED
// below, also in the web app), so a judge's browser can sign as the school. Its classical key (the
// one that pays its gas) stays private in .env. The vault pays it at its own address. Testnet only.
//   node --env-file=.env scripts/setup-judge-trust.mjs
// Output: submission/judge-trust.json
import fs from "node:fs";
import { Contract, ZeroAddress, keccak256, toUtf8Bytes } from "ethers";
import * as d from "../packages/chain/diana.mjs";
import * as K from "../packages/chain/keys.mjs";
import * as B from "../packages/burse/sdk.mjs";
import * as F from "../packages/chain/float.mjs";

export const JUDGE_SCHOOL_PQ_SEED = keccak256(toUtf8Bytes("burse: the judges' demo school key, published on purpose (testnet only)"));
const OUT = "submission/judge-trust.json";
const SPY = 3600;
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const S = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, "utf8")) : { txs: [] };
const save = () => fs.writeFileSync(OUT, JSON.stringify(S, null, 2) + "\n");
const rec = (what, hash) => { S.txs.push({ what, hash }); save(); log("  ", what, hash); };
// --replace "<why>": keep the school and the float, retire the current vault (it stays on chain, listed
// under "superseded"), and create a new one.
const ri = process.argv.indexOf("--replace");
if (ri > 0 && S.vault) {
  const why = process.argv[ri + 1];
  if (!why) throw Error('--replace needs a reason: --replace "why"');
  S.superseded = [...[S.superseded ?? []].flat(), { vault: S.vault, why, fromBlock: S.fromBlock }];
  for (const k of ["vault", "fromBlock", "config", "ready"]) delete S[k];
  S.txs.push({ what: "--- new sandbox vault ---" });
  save();
}

for (const name of ["JUDGE_SCHOOL_MNEMONIC", "JUDGE_FLOAT_MNEMONIC"]) {
  if (process.env[name]) continue;
  const m = d.freshMnemonic();
  fs.appendFileSync(".env", `\n${name}=${m}`);
  process.env[name] = m;
}
// The float's spending rules, enforced by QoreChain's x/abstractaccount (not by Burse):
// The per-payment limit is what the door shows. The term's money and the daily limit leave room for several
// judges in one term or one day, so "within the rules" never fails for lack of money or of today's allowance.
export const FLOAT_PER_TERM = 500_000n, FLOAT_PER_TX = 100_000n, FLOAT_DAILY = 1_000_000n;
const A = {
  deployer: d.account(process.env.DEPLOYER_MNEMONIC), agent: d.account(process.env.AGENT_MNEMONIC), parent: d.account(process.env.PARENT_MNEMONIC),
  school: K.withPqKey(d.account(process.env.JUDGE_SCHOOL_MNEMONIC), K.pqKeyFromSeed(JUDGE_SCHOOL_PQ_SEED)),
  float: d.account(process.env.JUDGE_FLOAT_MNEMONIC),
};
const rpc = d.provider();
const dep = B.loadDeployment();
const registry = new Contract(dep.contracts.BurseRegistry.address, B.ABI.registry, rpc);
const factory = new Contract(dep.contracts.BurseFactory.address, B.ABI.factory, rpc);
const fusd = new Contract(d.FUSD, B.ABI.erc20, rpc);
const now = async () => (await rpc.getBlock("latest")).timestamp;
async function inWindow(who, targets, what, to, data, gasLimit) {
  const w = await d.openWindow(who, { targets, maxTxs: 1, blocks: 200, maxValue: await d.windowBudget([gasLimit]) });
  rec("MsgOpenEVMWindow", w.txhash);
  const { hash, receipt } = await d.evmTx(who, { to, data, gasLimit });
  if (receipt.status !== 1) throw Error(what + " reverted");
  rec(what, hash);
  return receipt;
}

if (!S.school) {
  rec("fund the sandbox school with test QOR", (await d.nativeTx(A.deployer, [d.sendMsg(A.deployer.qor, A.school.qor, { uqor: 3_000_000n })], { gas: 300000n })).txhash);
  const k = await d.ensurePqKey(A.school);
  if (k) rec("MsgRegisterPQCKey (the published sandbox key)", k.txhash);
  S.school = { evm: A.school.evm, qor: A.school.qor, name: "Sandbox School (judges' demo)", pqSeed: JUDGE_SCHOOL_PQ_SEED };
  save();
}
// Registered in this deployment's registry (a new deployment has a new registry).
if ((await registry.payoutOf(A.school.evm)) === ZeroAddress) {
  const name = S.school.name;
  const deadline = (await now()) + 3600;
  const sig = B.pqSignDigest(A.school, B.registryDigest(9800, registry.target, A.school.evm, "REGISTER", await registry.nonces(A.school.evm), deadline, B.params.register(name, "GB", 0, A.school.evm)));
  await inWindow(A.deployer, [registry.target], "registry.register the sandbox school", registry.target, B.iface.registry.encodeFunctionData("register", [A.school.evm, name, "GB", 0, A.school.evm, deadline, sig]), 2_000_000n);
}
if (!S.vault) {
  const t = await now();
  const birth = t - 12 * SPY - 600;
  const child = "0x00000000000000000000000000000000000005a4"; // the sandbox child has no key: nothing in the sandbox needs one
  const g = B.lk.keygen(keccak256(toUtf8Bytes("burse-judge-lk|g")), 0, 1), c = B.lk.keygen(keccak256(toUtf8Bytes("burse-judge-lk|c")), 1, 1);
  // The classical sunset is at age 1000 (about 41 days of real time), after judging: the float closes
  // for good at the sunset, so an early one would shut the float door. (A first v3 sandbox had it at 15.)
  const cfg = [d.FUSD, registry.target, A.parent.evm, child, A.agent.evm, birth, SPY, birth + 1000 * SPY, 25, false, A.float.evm, FLOAT_PER_TERM, 0,
    [[0, 10, 1000, 3, 2_000_000]], [g.commitment, g.pkSeed, 1], [c.commitment, c.pkSeed, 1]];
  const rc = await inWindow(A.deployer, [factory.target], "factory.create the judges' sandbox trust", factory.target, B.iface.factory.encodeFunctionData("create", [cfg]), 2_500_000n);
  S.vault = rc.logs.map((l) => { try { return B.iface.factory.parseLog(l); } catch { return null; } }).find((e) => e?.name === "BurseCreated").args.vault;
  S.fromBlock = rc.blockNumber;
  S.config = { secondsPerYear: SPY, birthTime: birth, child, capPerTerm: "2000000", stage: "school, ages 10 to 1000 (sandbox), 3 terms a year", float: A.float.evm, floatPerTerm: String(FLOAT_PER_TERM), classicalSunset: birth + 1000 * SPY };
  save();
}
log("vault", S.vault);
const vault = new Contract(S.vault, B.ABI.vault, rpc);
if (!(await vault.listings(A.school.evm)).listed) {
  const dl = (await now()) + 3600;
  const add = B.pqSignDigest(A.parent, B.actionDigest(9800, S.vault, A.parent.evm, "ADD_INSTITUTION", await vault.nonces(A.parent.evm), dl, B.params.addInstitution(A.school.evm)));
  const acc = B.pqSignDigest(A.school, B.actionDigest(9800, S.vault, A.school.evm, "ACCEPT", await vault.nonces(A.school.evm), dl, B.params.accept(A.parent.evm)));
  await inWindow(A.deployer, [S.vault], "proposeInstitution: the sandbox school (parent's and school's ML-DSA-87 signatures)", S.vault, B.iface.vault.encodeFunctionData("proposeInstitution", [A.school.evm, dl, add, acc]), 3_000_000n);
}
if ((await fusd.balanceOf(S.vault)) < 5_000_000n) {
  if ((await fusd.balanceOf(A.deployer.evm)) < 15_000_000n) rec("MsgConvertCoin 20 fUSD", (await d.nativeTx(A.deployer, [d.convertMsg(A.deployer.qor, A.deployer.evm, 20_000_000n)], { gas: 800000n })).txhash);
  await inWindow(A.deployer, [d.FUSD], "fund the sandbox trust with 15 fUSD", d.FUSD, B.iface.erc20.encodeFunctionData("transfer", [S.vault, 15_000_000n]), 200_000n);
}
// The float: its own smart account with a registered ML-DSA-87 key and QoreChain spending rules.
if (!S.float) {
  rec("fund the sandbox float with test QOR", (await d.nativeTx(A.deployer, [d.sendMsg(A.deployer.qor, A.float.qor, { uqor: 3_000_000n })], { gas: 300000n })).txhash);
  const k = await d.ensurePqKey(A.float);
  if (k) rec("MsgRegisterPQCKey (sandbox float owner)", k.txhash);
  rec(`MsgUpdateSpendingRules (fUSD.transfer only, ${FLOAT_PER_TX}/payment, ${FLOAT_DAILY}/day)`,
    (await d.nativeTx(A.float, [F.spendingRulesMsg(A.float.qor, F.floatRule({ perTx: FLOAT_PER_TX, daily: FLOAT_DAILY, id: "burse-sandbox-float" }))], { gas: 600000n })).txhash);
  S.float = { evm: A.float.evm, qor: A.float.qor, perTx: String(FLOAT_PER_TX), daily: String(FLOAT_DAILY), perTerm: String(FLOAT_PER_TERM) };
  save();
} else if (S.float.perTx !== String(FLOAT_PER_TX) || S.float.daily !== String(FLOAT_DAILY) || S.float.perTerm !== String(FLOAT_PER_TERM)) {
  rec(`MsgUpdateSpendingRules (fUSD.transfer only, ${FLOAT_PER_TX}/payment, ${FLOAT_DAILY}/day)`,
    (await d.nativeTx(A.float, [F.spendingRulesMsg(A.float.qor, F.floatRule({ perTx: FLOAT_PER_TX, daily: FLOAT_DAILY, id: "burse-sandbox-float" }))], { gas: 600000n })).txhash);
  Object.assign(S.float, { perTx: String(FLOAT_PER_TX), daily: String(FLOAT_DAILY), perTerm: String(FLOAT_PER_TERM) });
  save();
}
S.ready = { balance: String(await fusd.balanceOf(S.vault)), activeFrom: String((await vault.listings(A.school.evm)).activeFrom) };
save();
log("ready", JSON.stringify(S.ready));
rpc.destroy();
