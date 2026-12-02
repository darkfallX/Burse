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
import { Contract, keccak256, toUtf8Bytes } from "ethers";
import * as d from "../packages/chain/diana.mjs";
import * as K from "../packages/chain/keys.mjs";
import * as B from "../packages/burse/sdk.mjs";

export const JUDGE_SCHOOL_PQ_SEED = keccak256(toUtf8Bytes("burse: the judges' demo school key, published on purpose (testnet only)"));
const OUT = "submission/judge-trust.json";
const SPY = 3600;
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const S = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, "utf8")) : { txs: [] };
const save = () => fs.writeFileSync(OUT, JSON.stringify(S, null, 2) + "\n");
const rec = (what, hash) => { S.txs.push({ what, hash }); save(); log("  ", what, hash); };

if (!process.env.JUDGE_SCHOOL_MNEMONIC) {
  const m = d.freshMnemonic();
  fs.appendFileSync(".env", `\nJUDGE_SCHOOL_MNEMONIC=${m}`);
  process.env.JUDGE_SCHOOL_MNEMONIC = m;
}
const A = {
  deployer: d.account(process.env.DEPLOYER_MNEMONIC), agent: d.account(process.env.AGENT_MNEMONIC), parent: d.account(process.env.PARENT_MNEMONIC),
  school: K.withPqKey(d.account(process.env.JUDGE_SCHOOL_MNEMONIC), K.pqKeyFromSeed(JUDGE_SCHOOL_PQ_SEED)),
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
  const name = "Sandbox School (judges' demo)";
  const deadline = (await now()) + 3600;
  const sig = B.pqSignDigest(A.school, B.registryDigest(9800, registry.target, A.school.evm, "REGISTER", await registry.nonces(A.school.evm), deadline, B.params.register(name, "GB", 0, A.school.evm)));
  await inWindow(A.deployer, [registry.target], "registry.register the sandbox school", registry.target, B.iface.registry.encodeFunctionData("register", [A.school.evm, name, "GB", 0, A.school.evm, deadline, sig]), 2_000_000n);
  S.school = { evm: A.school.evm, qor: A.school.qor, name, pqSeed: JUDGE_SCHOOL_PQ_SEED };
  save();
}
if (!S.vault) {
  const t = await now();
  const birth = t - 12 * SPY - 600;
  const child = "0x00000000000000000000000000000000000005a4"; // the sandbox child has no key: nothing in the sandbox needs one
  const g = B.lk.keygen(keccak256(toUtf8Bytes("burse-judge-lk|g")), 0, 1), c = B.lk.keygen(keccak256(toUtf8Bytes("burse-judge-lk|c")), 1, 1);
  const cfg = [d.FUSD, registry.target, A.parent.evm, child, A.agent.evm, birth, SPY, birth + 15 * SPY, 25, false, "0x0000000000000000000000000000000000000000", 0, 0,
    [[0, 10, 1000, 3, 2_000_000]], [g.commitment, g.pkSeed, 1], [c.commitment, c.pkSeed, 1]];
  const rc = await inWindow(A.deployer, [factory.target], "factory.create the judges' sandbox trust", factory.target, B.iface.factory.encodeFunctionData("create", [cfg]), 2_500_000n);
  S.vault = rc.logs.map((l) => { try { return B.iface.factory.parseLog(l); } catch { return null; } }).find((e) => e?.name === "BurseCreated").args.vault;
  S.fromBlock = rc.blockNumber;
  S.config = { secondsPerYear: SPY, birthTime: birth, child, capPerTerm: "2000000", stage: "school, ages 10 to 1000 (sandbox), 3 terms a year" };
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
S.ready = { balance: String(await fusd.balanceOf(S.vault)), activeFrom: String((await vault.listings(A.school.evm)).activeFrom) };
save();
log("ready", JSON.stringify(S.ready));
rpc.destroy();
