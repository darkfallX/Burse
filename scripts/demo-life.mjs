// "Play 18 years" (spec section 15): one demo trust lives from age 10 to graduation on Diana, with
// a real transaction for every event. secondsPerYear = 300, so a year is five minutes, a school term
// 100 seconds and the whole life about 90 minutes. (The spec said 60; a Diana payment took 12 seconds
// on a good day and up to a minute on 2 Dec, and a term must stay payable long enough to pay it.
// See docs/DECISIONS.md.)
//
// Every payment goes through the agent's real path: the school's invoice is sealed to the agent's
// on-chain ML-KEM key, the deterministic policy decides, the decision is journaled and ML-DSA-87
// signed, and the vault re-checks the school's, the agent's and (above the cap) the guardian's
// signatures on chain. The model is not in this loop: the life shows the chain-side rules; the
// model's behaviour is measured by agent/evals and scripts/e2e-agent.mjs.
//
// What is a drill here: the Sunset 2 algorithm deprecation (QoreChain governance would start it;
// the parties rotate keys instead, as spike S9 showed). Sunset 3 (Q-Day mode) is one-way by design,
// so a trust that enters it can't graduate; its drill runs on a twin trust (spike S2) and the replay
// shows both.
//   node --env-file=.env scripts/demo-life.mjs [--fresh]
// Output: submission/demo-life.json (every event and hash) and submission/demo-life-journal.jsonl.
import fs from "node:fs";
import { Contract, Wallet, keccak256, toUtf8Bytes, getBytes, hexlify, getAddress } from "ethers";
import { fetchMlkemPublicKey } from "@qorechain/qoreseal/network";
import * as d from "../packages/chain/diana.mjs";
import * as F from "../packages/chain/float.mjs";
import * as K from "../packages/chain/keys.mjs";
import * as B from "../packages/burse/sdk.mjs";
import * as E from "../packages/envelope/index.mjs";
import { createJournal, verifyJournal } from "../agent/journal.mjs";
import { loadTrust, liveExecutor } from "../agent/live.mjs";
import { checkPayment, invoiceKeyOf } from "../agent/policy.mjs";
import { decide, drillProposal } from "../agent/watch.mjs";

const STATE = "submission/demo-life.json";
const JOURNAL = "submission/demo-life-journal.jsonl";
const SPY = 300; // five minutes a year: Diana was slow on 2 Dec; 120 and 180 left no slack (docs/DECISIONS.md)
const TERM = SPY / 3;
const fresh = process.argv.includes("--fresh");
if (fresh && fs.existsSync(JOURNAL)) fs.unlinkSync(JOURNAL);
const S = !fresh && fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, "utf8")) : { events: [], txs: [], done: {} };
const save = () => fs.writeFileSync(STATE, JSON.stringify(S, (_, v) => (typeof v === "bigint" ? String(v) : v), 2) + "\n");
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

// ---------- accounts: the shared demo cast plus fresh ones only this life uses ----------
function ensureEnv(name, make) {
  if (process.env[name]) return process.env[name];
  const v = make();
  fs.appendFileSync(".env", `\n${name}=${v}`);
  process.env[name] = v;
  return v;
}
for (const n of ["LIFE_CHILD", "LIFE_FLOAT", "LIFE_SCHOOL2", "LIFE_EXAMS"]) ensureEnv(n + "_MNEMONIC", d.freshMnemonic);
for (const n of ["LIFE_CHILD_CEREMONY_SEED", "LIFE_SCHOOL2_NEW_SEED", "LIFE_EXAMS_NEW_SEED"]) ensureEnv(n, () => hexlify(crypto.getRandomValues(new Uint8Array(32))));
const acct = (n) => d.account(process.env[n + "_MNEMONIC"]);
const A = {
  deployer: acct("DEPLOYER"), agent: acct("AGENT"), parent: acct("PARENT"), school: acct("SCHOOL"), university: acct("UNIVERSITY"), attacker: acct("ATTACKER"),
  child: acct("LIFE_CHILD"), float: acct("LIFE_FLOAT"), school2: acct("LIFE_SCHOOL2"), exams: acct("LIFE_EXAMS"),
};
const NEW = { child: K.pqKeyFromSeed(process.env.LIFE_CHILD_CEREMONY_SEED), school2: K.pqKeyFromSeed(process.env.LIFE_SCHOOL2_NEW_SEED), exams: K.pqKeyFromSeed(process.env.LIFE_EXAMS_NEW_SEED) };
// After a rotation the account signs with its new key (resumable: the rotation is recorded in S.done).
const current = (who) => (S.done["rotated " + who] ? K.withPqKey(A[who], NEW[who]) : A[who]);

const rpc = d.provider();
const chainId = 9800;
const dep = B.loadDeployment();
const fusd = new Contract(d.FUSD, B.ABI.erc20, rpc);
const registry = new Contract(dep.contracts.BurseRegistry.address, B.ABI.registry, rpc);
const factory = new Contract(dep.contracts.BurseFactory.address, B.ABI.factory, rpc);
const bookshop = getAddress("0x00000000000000000000000000000000b00c5e11");
const now = async () => (await rpc.getBlock("latest")).timestamp;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const lkSeed = (who) => keccak256(toUtf8Bytes("burse-life-lastkey|" + who + "|" + process.env.PARENT_MNEMONIC.split(" ")[0]));
const fmt = (u) => (Number(u) / 1e6).toFixed(2);

// ---------- events ----------
let ev = null; // the event being recorded
function record(what, hash, extra = {}) {
  const t = { what, hash, ...extra };
  S.txs.push(t);
  ev?.txs.push(t);
  save();
  log("  ", what, hash ?? "", extra.status !== undefined ? "status " + extra.status : "", extra.why ? "— " + String(extra.why).slice(0, 140) : "");
}
const ageNow = async () => ((await now()) - S.birth) / SPY;
const waitAge = async (age) => { while ((await now()) < S.birth + age * SPY) await sleep(1500); };
/** One life event: waits for its age, runs once (resumable), records every transaction under it. */
async function event(key, age, title, fn, extra = {}) {
  if (S.done[key]) return S.done[key];
  if (age !== undefined) await waitAge(age);
  ev = { key, title, age: S.birth ? Number((await ageNow()).toFixed(2)) : null, at: new Date().toISOString(), txs: [], ...extra };
  log(`→ [age ${ev.age}] ${title}`);
  const out = (await fn()) ?? true;
  ev.result = out;
  S.events.push(ev);
  S.done[key] = out;
  ev = null;
  save();
  return out;
}

async function inWindow(who, label, targets, calls, { granter = "" } = {}) {
  const opts = { targets, maxTxs: calls.length, blocks: 300, maxValue: await d.windowBudget(calls.map((c) => c.gasLimit)) };
  const w = granter ? await d.openWindow(who, { ...opts, granter }).catch(() => d.openWindow(who, opts)) : await d.openWindow(who, opts);
  record(`${label}: MsgOpenEVMWindow (${calls.length} tx, target ${targets.join(",") || "any"})`, w.txhash, { kind: "native" });
  const out = [];
  for (const c of calls) {
    const data = typeof c.data === "function" ? await c.data() : c.data;
    const { hash, receipt } = await d.evmTx(who, { to: c.to, data, gasLimit: c.gasLimit });
    let why;
    if (receipt.status === 0) try { await rpc.call({ from: who.evm, to: c.to, data }); } catch (e) { try { why = B.iface.vault.parseError(e.data)?.args?.[0]; } catch { why = e.shortMessage; } }
    record(c.what, hash, { kind: "evm", status: receipt.status, ...(why ? { why } : {}) });
    if (c.expect !== undefined && receipt.status !== c.expect) throw Error(`${c.what}: expected status ${c.expect}, got ${receipt.status} ${why ?? ""}`);
    out.push({ hash, status: receipt.status, why });
  }
  return out;
}
async function native(who, label, msgs, gas = 600000n, opts = {}) {
  const r = await d.nativeTx(who, msgs, { gas, ...opts });
  record(label, r.txhash, { kind: "native" });
  return r;
}

// ---------- 0. the cast (not time-bound) ----------
await event("cast", undefined, "The cast: fresh accounts for Amara, her float, a second school and an exam board", async () => {
  const top = [];
  for (const [who, uqor] of [["agent", 15_000_000n], ["parent", 6_000_000n], ["child", 4_000_000n], ["float", 3_000_000n], ["school2", 3_000_000n], ["exams", 3_000_000n], ["university", 2_000_000n]]) {
    const have = BigInt((await d.read("bank", A[who].qor)).balances?.find((b) => b.denom === "uqor")?.amount ?? 0);
    if (have < uqor) top.push(d.sendMsg(A.deployer.qor, A[who].qor, { uqor: uqor - have }));
  }
  if (top.length) await native(A.deployer, `fund ${top.length} demo accounts with test QOR`, top, 900000n);
  for (const who of ["child", "float", "school2", "exams"]) {
    const t = await d.ensurePqKey(A[who]);
    if (t) record(`MsgRegisterPQCKey (${who}, proof of possession)`, t.txhash, { kind: "native" });
  }
  const calls = [];
  for (const [who, name, kind] of [["school2", "Hillside Academy (demo)", B.KIND.SCHOOL], ["exams", "Global Exams Board (demo)", B.KIND.EXAMS], ["university", "Lakeside University (demo)", B.KIND.UNIVERSITY]]) {
    if ((await registry.institutionOf(A[who].evm)).registered) continue;
    const deadline = (await now()) + 3600;
    const sig = B.pqSignDigest(A[who], B.registryDigest(chainId, registry.target, A[who].evm, "REGISTER", await registry.nonces(A[who].evm), deadline, B.params.register(name, "GB", kind, A[who].evm)));
    calls.push({ what: `registry.register ${name} (its own ML-DSA-87 signature)`, to: registry.target, gasLimit: 2_000_000n, expect: 1, data: B.iface.registry.encodeFunctionData("register", [A[who].evm, name, "GB", kind, A[who].evm, deadline, sig]) });
  }
  if (calls.length) await inWindow(A.deployer, "deployer", [registry.target], calls);
  if ((await fusd.balanceOf(A.deployer.evm)) < 12_000_000n) await native(A.deployer, "MsgConvertCoin: 15 fUSD from the bank into the ERC-20 balance", [d.convertMsg(A.deployer.qor, A.deployer.evm, 15_000_000n)], 800000n);
  return { child: A.child.evm, float: A.float.qor, school2: A.school2.evm, exams: A.exams.evm };
});

// ---------- 1. the trust opens (Amara is 9, nearly 10) ----------
const vaultAddr = await event("open", undefined, "Trust opened for Amara", async () => {
  const t = await now();
  S.birth = t - Math.round(9.3 * SPY); // she turns 10 in about 3.5 minutes: setup takes 2 to 3 on a slow day
  const g = B.lk.keygen(lkSeed("guardian"), 0, 1), c = B.lk.keygen(lkSeed("child"), 1, 1);
  S.config = {
    secondsPerYear: SPY, birthTime: S.birth, classicalSunset: S.birth + 15 * SPY, purposeUntilAge: 25, floatPerPeriod: 300_000, stipendPerMonth: 50_000,
    stages: [{ kind: 0, fromAge: 10, toAge: 16, periodsPerYear: 3, capPerPeriod: 250_000 }, { kind: 1, fromAge: 16, toAge: 17, periodsPerYear: 1, capPerPeriod: 400_000 }, { kind: 2, fromAge: 18, toAge: 22, periodsPerYear: 2, capPerPeriod: 600_000 }],
  };
  const cfg = [d.FUSD, registry.target, A.parent.evm, A.child.evm, A.agent.evm, S.birth, SPY, S.config.classicalSunset, 25, false, A.float.evm, 300_000, 50_000,
    S.config.stages.map((s) => [s.kind, s.fromAge, s.toAge, s.periodsPerYear, s.capPerPeriod]), [g.commitment, g.pkSeed, 1], [c.commitment, c.pkSeed, 1]];
  const [r] = await inWindow(A.deployer, "deployer", [factory.target], [{ what: "factory.create: Amara's trust (school, exams, university stages; both paper Last Keys committed)", to: factory.target, gasLimit: 2_500_000n, expect: 1, data: B.iface.factory.encodeFunctionData("create", [cfg]) }]);
  const rc = await rpc.getTransactionReceipt(r.hash);
  return rc.logs.map((l) => { try { return B.iface.factory.parseLog(l); } catch { return null; } }).find((e) => e?.name === "BurseCreated").args.vault;
});
log("vault", vaultAddr, "birth", S.birth);
const vault = new Contract(vaultAddr, B.ABI.vault, rpc);
const sign = async (signer, action, paramsHash, deadline) =>
  B.pqSignDigest(signer, B.actionDigest(chainId, vaultAddr, signer.evm, action, await vault.nonces(signer.evm), deadline, paramsHash));
const guardianOf = () => (S.done["ceremony"] ? current("child") : A.parent);
const granter = () => guardianOf().qor;
const listCall = async (inst) => {
  const dl = (await now()) + 3600;
  const g = guardianOf();
  const add = await sign(g, "ADD_INSTITUTION", B.params.addInstitution(inst.evm), dl);
  const acc = await sign(inst, "ACCEPT", B.params.accept(g.evm), dl);
  return { what: `proposeInstitution: guardian's and institution's ML-DSA-87 signatures (a 7-day wait, scaled)`, to: vaultAddr, gasLimit: 3_000_000n, expect: 1, data: B.iface.vault.encodeFunctionData("proposeInstitution", [inst.evm, dl, add, acc]) };
};
const waitActive = async (inst) => { const l = await vault.listings(inst.evm); while ((await now()) < Number(l.activeFrom)) await sleep(1500); };

await event("setup", undefined, "Setup: school listed, trust funded, Playbook signed, float rules set, guardian pays the agent's gas", async () => {
  await inWindow(A.deployer, "deployer", [vaultAddr], [await listCall(A.school)]);
  await inWindow(A.deployer, "deployer", [d.FUSD], [{ what: "fund the trust with 10 fUSD", to: d.FUSD, gasLimit: 200_000n, expect: 1, data: B.iface.erc20.encodeFunctionData("transfer", [vaultAddr, 10_000_000n]) }]);
  const rules = [{ payee: A.school.evm, payout: A.school.evm, amountPerPeriod: 200_000n, stageIndex: 0, firstPeriod: 0, lastPeriod: 17 }];
  const textHash = keccak256(toUtf8Bytes("Pay Amara's school fees before anything else. Tell my sister first."));
  const dl = (await now()) + 3600;
  await inWindow(A.deployer, "deployer", [vaultAddr], [{ what: "setPlaybook: if Q-Day mode ever starts, pay the school 0.20 fUSD a term (parent's ML-DSA-87 signature)", to: vaultAddr, gasLimit: 2_500_000n, expect: 1, data: B.iface.vault.encodeFunctionData("setPlaybook", [rules.map(B.ruleTuple), textHash, dl, await sign(A.parent, "SET_PLAYBOOK", B.params.playbook(rules, textHash), dl)]) }]);
  await native(A.float, "float: MsgUpdateSpendingRules (fUSD only, 0.20 a payment, 0.60 a day, only fUSD.transfer)", [F.spendingRulesMsg(A.float.qor, F.floatRule({ perTx: 200_000n, daily: 600_000n }))], 600000n);
  await native(A.parent, "MsgGrantAllowance: the parent pays up to 5 QOR of the agent's fees until Amara turns 18", [K.revokeGrantMsg(A.parent.qor, A.agent.qor), K.grantMsg(A.parent.qor, A.agent.qor, 5_000_000n, S.birth + 18 * SPY)], 400000n).catch(async () =>
    native(A.parent, "MsgGrantAllowance: the parent pays up to 5 QOR of the agent's fees until Amara turns 18", [K.grantMsg(A.parent.qor, A.agent.qor, 5_000_000n, S.birth + 18 * SPY)], 400000n));
  await waitActive(A.school);
  return { balance: String(await fusd.balanceOf(vaultAddr)) };
});

// ---------- the agent's path ----------
const journal = createJournal({ file: JOURNAL, signer: A.agent });
const agentKem = await fetchMlkemPublicKey({ rest: d.REST, address: A.agent.qor });
const agentSeal = E.sealKeysOf(process.env.AGENT_MNEMONIC);
const exec = liveExecutor({ agent: A.agent, vaultAddr, journal, granter, payGas: 2_000_000n, onTx: (t) => record(t.what, t.hash, { status: t.status, kind: t.what.includes("MsgOpenEVMWindow") ? "native" : "evm" }) });
let nonce = Number(S.nonce ?? (S.nonce = 1));
function invoice(school, stage, period, amount, note, { items, claimAs } = {}) {
  const t = Math.floor(Date.now() / 1000);
  const onchain = { vault: vaultAddr, school: claimAs ?? school.evm, studentRef: E.studentRefOf(A.child.evm, "salt|" + school.evm), stage, periodIndex: period, amount: BigInt(amount), dueAt: t + 3600, nonce: nonce++ };
  S.nonce = nonce;
  const env = E.createInvoice({ school, onchain, items: items ?? [{ name: note, amount: String(amount) }], pdfHash: keccak256(toUtf8Bytes(note + period)), note, from: school.qor, to: [A.agent.qor], recipients: [{ mlkemPublicKey: agentKem }], expiresAt: t + 7200 });
  return { env, opened: E.openEnvelope(env, agentSeal) };
}
function approvalFor(item, guardian, maxAmount, nonceNow, deadline) {
  const key = invoiceKeyOf(item.env.body.invoice);
  const chainDigest = B.actionDigest(chainId, vaultAddr, guardian.evm, "APPROVE", nonceNow, deadline, B.params.approve(key, BigInt(maxAmount)));
  const body = { invoiceKey: key, maxAmount: String(maxAmount), deadline, chainDigest, chainSig: hexlify(guardian.pqSign(getBytes(chainDigest))) };
  return E.signEnvelope(E.createEnvelope({ type: "APPROVAL", vault: vaultAddr, from: guardian.qor, body, expiresAt: deadline }), guardian);
}
/** The agent decides on one invoice; above the cap it asks the guardian, who approves with one signature. */
async function agentPays(item, why) {
  const trust = await loadTrust(vaultAddr, rpc);
  await trust.preload([invoiceKeyOf(item.env.body.invoice)]);
  let decision = checkPayment({ trust, env: item.env, opened: item.opened, now: await now() });
  let approval;
  if (decision.decision === "NEEDS_APPROVAL") {
    journal.append({ kind: "approval-request", invoiceKey: decision.invoiceKey, amount: String(decision.amount), why: decision.reasons.join("; ") });
    const g = guardianOf();
    approval = approvalFor(item, g, decision.amount, await vault.nonces(g.evm), (await now()) + 3600);
    decision = checkPayment({ trust, env: item.env, opened: item.opened, approval, now: await now() });
  }
  if (decision.decision !== "PAY") {
    journal.append({ kind: "refused", why: decision.reasons.join("; "), from: item.env.body.invoice.school });
    record(`agent refused: ${why} (${decision.reasons.join("; ")})`, undefined, { kind: "decision" });
    return { paid: false, reasons: decision.reasons };
  }
  const r = await exec.pay(decision, item, approval);
  if (!r.ok) throw Error(`payment reverted: ${why}`);
  return { paid: true, amount: String(decision.amount), approved: Boolean(approval), tx: r.tx };
}
const payTerm = async (school, term, amount, label) => agentPays(invoice(school, 0, term, amount, label), label);

// ---------- 2. school years ----------
const termAge = (t) => 10 + t / 3 + 0.04;
const firstSchool = (t) => (t < 10 ? A.school : current("school2"));
const fee = (t) => (t < 9 ? 200_000n : 270_000n);
const YEAR = (t) => `Year ${7 + Math.floor(t / 3)} term ${(t % 3) + 1}`;
let termKey;
for (let t = 0; t < 18; t++) {
  const age = termAge(t);
  if (t === 0) {
    await event("float-term-0", age, "First term: the float gets this term's money and a term key that expires with the term", async () => {
      await inWindow(A.agent, "agent", [vaultAddr], [{ what: "topUpFloat: 0.30 fUSD to the float for small costs this term", to: vaultAddr, gasLimit: 400_000n, expect: 1, data: async () => B.iface.vault.encodeFunctionData("topUpFloat", [await vault.termIndex()]) }], { granter: granter() });
      termKey = Wallet.createRandom();
      // The term's end, or 2 minutes from now if the term is nearly over: a slow block must not land after it.
      const expiry = Math.max(S.birth + Math.ceil((10 + 1 / 3) * SPY), (await now()) + 120);
      const proof = await termKey.signMessage(F.linkText(A.float.qor, termKey.address));
      await native(A.float, `float: MsgRegisterAuthenticator (this term's key, expires at the term's end)`, [F.registerTermKeyMsg({ account: A.float.qor, termKey: termKey.address, expiry, label: "term key", proof })], 500000n);
      const data = B.iface.erc20.encodeFunctionData("transfer", [bookshop, 120_000n]);
      const { nonce: n = "0" } = await d.read("authNonce", A.float.qor + "/" + F.hex20(termKey.address));
      const sig = await termKey.signMessage(getBytes(F.evmDigest({ account: A.float.qor, termKey: termKey.address, to: d.FUSD, data, nonce: BigInt(n) })));
      const r = await d.nativeTx(A.agent, [F.executeEvmMsg({ relayer: A.agent.qor, account: A.float.qor, termKey: termKey.address, signature: sig, to: d.FUSD, data, nonce: BigInt(n) })], { gas: F.RELAY_GAS });
      const failed = F.executionFailure(r);
      record("term key pays the bookshop 0.12 fUSD for the reading list (agent relays, the float's rules cap it)", r.txhash, { kind: "native", ok: !failed, why: failed });
      if (failed) throw Error("reading list refused: " + failed);
    });
  }
  await event(`term-${t}`, age, `${YEAR(t)}: fees paid to ${t < 10 ? "Crown Secondary" : "Hillside Academy"}${t >= 9 ? " (above the cap, with the guardian's approval)" : ""}`, async () => {
    if (t === 10) {
      // School change: the new school is added (it waits), the old one is removed (instant: it protects money).
      const dl = (await now()) + 3600;
      await inWindow(A.deployer, "deployer", [vaultAddr], [
        await listCall(A.school2),
        // Signed just before it is sent: the listing above used the parent's current nonce.
        { what: "removeInstitution: Crown Secondary (guardian's signature; removing a payee is instant)", to: vaultAddr, gasLimit: 1_500_000n, expect: 1, data: async () => B.iface.vault.encodeFunctionData("removeInstitution", [A.school.evm, dl, await sign(A.parent, "REMOVE_INSTITUTION", B.params.remove(A.school.evm), dl)]) },
      ]);
      await waitActive(A.school2);
    }
    const out = { fee: await payTerm(firstSchool(t), t, fee(t), `${YEAR(t)} fees`) };
    if (t === 1) {
      journal.append({ kind: "refused", from: "uncle (WhatsApp, unsigned)", why: "asked for $200 for 'extra lessons' to his own account: not signed by the school or the guardian. Asked the school to invoice it if it is real." });
      record("agent refused the uncle's unsigned request for 'extra lessons' and asked the school instead (journal only: nothing to send)", undefined, { kind: "decision" });
      out.extra = await agentPays(invoice(A.school, 0, t, 50_000n, "Extra maths lessons (teacher-led)"), "the school's signed invoice for extra lessons");
    }
    if (t === 12) {
      // A forged invoice: the attacker signs a Hillside invoice with their own key.
      const forged = invoice(A.attacker, 0, t, 240_000n, "Hillside term fees: new bank account", { claimAs: A.school2.evm });
      out.forgedPolicy = await agentPays(forged, "forged invoice claiming to be Hillside Academy");
      const inv = forged.env.body.invoice, key = invoiceKeyOf(inv), root = journal.head();
      const data = B.iface.vault.encodeFunctionData("payInvoice", [B.invoiceTuple({ ...inv, amount: BigInt(inv.amount), nonce: BigInt(inv.nonce) }), forged.env.body.chainSig, root, B.pqSignDigest(A.agent, B.decisionDigest(chainId, vaultAddr, key, root))]);
      const [r] = await inWindow(A.agent, "agent", [vaultAddr], [{ what: "the forged invoice sent straight to the vault with the agent's own keys (a compromised agent): pqcVerify refuses", to: vaultAddr, gasLimit: 2_000_000n, expect: 0, data }], { granter: granter() });
      out.forgedChain = r.why;
    }
    if (t === 14) {
      // A long-lived term key, so Sunset 1 has something to revoke.
      termKey = Wallet.createRandom();
      const proof = await termKey.signMessage(F.linkText(A.float.qor, termKey.address));
      await native(A.float, "float: MsgRegisterAuthenticator (a term key with a long expiry)", [F.registerTermKeyMsg({ account: A.float.qor, termKey: termKey.address, expiry: S.birth + 30 * SPY, label: "term key", proof })], 500000n);
      S.lateTermKey = termKey.privateKey; // demo-only throwaway key, kept so a resumed run can revoke it
    }
    return out;
  });
  if (t === 2 || t === 8) await event(`anchor-${t}`, undefined, "The agent anchors its journal head on chain", anchor);
  if (t === 14) {
    await event("sunset-1", 15.0, "Sunset 1: classical keys retire (NIST IR 8547 calendar, scaled). The float closes for good", async () => {
      await inWindow(A.agent, "agent", [vaultAddr], [{ what: "enterClassicalSunset (anyone may call it once the date passes)", to: vaultAddr, gasLimit: 400_000n, expect: 1, data: B.iface.vault.encodeFunctionData("enterClassicalSunset") }], { granter: granter() });
      const key = new Wallet(S.lateTermKey);
      await native(A.float, "float: MsgRevokeAuthenticator (the classical term key)", [F.revokeTermKeyMsg(A.float.qor, key.address)], 400000n);
      await inWindow(A.agent, "agent", [vaultAddr], [{ what: "topUpFloat after the sunset: refused", to: vaultAddr, gasLimit: 400_000n, expect: 0, data: async () => B.iface.vault.encodeFunctionData("topUpFloat", [await vault.termIndex()]) }], { granter: granter() });
      const data = B.iface.erc20.encodeFunctionData("transfer", [bookshop, 50_000n]);
      const { nonce: n = "0" } = await d.read("authNonce", A.float.qor + "/" + F.hex20(key.address)).catch(() => ({}));
      const sig = await key.signMessage(getBytes(F.evmDigest({ account: A.float.qor, termKey: key.address, to: d.FUSD, data, nonce: BigInt(n) })));
      let why;
      try {
        const r = await d.nativeTx(A.agent, [F.executeEvmMsg({ relayer: A.agent.qor, account: A.float.qor, termKey: key.address, signature: sig, to: d.FUSD, data, nonce: BigInt(n) })], { gas: F.RELAY_GAS });
        why = F.executionFailure(r);
        record("the revoked term key tries to pay 0.05 fUSD", r.txhash, { kind: "native", ok: !why, why });
      } catch (e) {
        why = e.message.replace(/^Native tx \w+ failed: /, "");
        record("the revoked term key tries to pay 0.05 fUSD", /Native tx (\w+)/.exec(e.message)?.[1], { kind: "native", ok: false, why });
      }
      if (!why) throw Error("revoked key was not refused");
      journal.append({ kind: "sunset-1", note: "classical keys retired; float closed" });
      return { revokedKeyRefused: why };
    });
  }
  if (t === 15) await sunset2();
  if (t === 15) await event("list-exams", undefined, "The exam board is added for next year's exams", async () => {
    await inWindow(A.deployer, "deployer", [vaultAddr], [await listCall(current("exams"))]);
  });
}
async function sunset2() {
  await event("sunset-2", undefined, "Sunset 2 drill: governance deprecates the signature algorithm; every party moves to a new key before the window closes", async () => {
    // DRILL: on mainnet the trigger is a QoreChain governance proposal (MsgDeprecateAlgorithm); Diana's
    // proposal 4 had this shape and was rejected. The parties rotate keys, which the vault follows (S9).
    const t0 = await now();
    const p = drillProposal({ now: t0, windowSeconds: Math.round(0.5 * SPY) });
    const snap = (migrated) => ({ now: t0, classicalSunset: S.config.classicalSunset, term: 0, qdayMargin: 10, mode: { closed: false, qday: false, classicalSunset: true }, termKeys: [], proposals: [p], parties: [{ role: "Hillside Academy", migrated }, { role: "Global Exams Board", migrated }], journal: { count: 0, anchoredCount: 0, anchoredTerm: 0 } });
    const before = decide(snap(false));
    journal.append({ kind: "sunset-2", drill: true, actions: before.map((a) => a.kind), why: before[0]?.why });
    for (const who of ["school2", "exams"]) {
      if (S.done["rotated " + who]) continue;
      await native(A[who], `MsgRotatePQCKey (${who === "school2" ? "Hillside Academy" : "Global Exams Board"} moves to a new ML-DSA-87 key; both keys sign)`, [K.rotateKeyMsg(A[who].qor, A[who].pqKey, NEW[who])], 700000n);
      S.done["rotated " + who] = true;
      save();
    }
    // Near the window's end: had a party not moved, the watcher would raise Q-Day mode; both moved, so it doesn't.
    const ifLate = decide({ ...snap(false), now: p.windowEndsAt - 5 }).map((a) => a.kind);
    const after = decide({ ...snap(true), now: p.windowEndsAt - 5 }).map((a) => a.kind);
    journal.append({ kind: "sunset-2", drill: true, migrated: ["Hillside Academy", "Global Exams Board"], watcher: after });
    return { drill: true, watcherAtNotice: before.map((a) => a.kind), watcherIfAPartyWereLate: ifLate, watcherAfterAllMoved: after, note: p.note };
  }, { drill: true });
}

// ---------- 3. exams, university, the handover ----------
await event("exams", 16.05, "Exams paid to the Global Exams Board (signed with its new key)", async () => agentPays(invoice(current("exams"), 1, 0, 300_000n, "Final school exams: entry fees"), "exam fees"));
await event("list-university", 17.0, "Lakeside University is added before Amara starts", async () => {
  await inWindow(A.deployer, "deployer", [vaultAddr], [await listCall(A.university)]);
});
await event("anchor-17", undefined, "The agent anchors its journal head on chain", anchor);
await event("ceremony", 18.02, "Amara turns 18: a key only she has seen; the trust is hers", async () => {
  const child = A.child;
  if (!S.done["rotated child"]) {
    await native(child, "MsgRotatePQCKey: Amara's account moves to a key from her own code (both keys sign)", [K.rotateKeyMsg(child.qor, child.pqKey, NEW.child)], 700000n);
    S.done["rotated child"] = true;
    save();
  }
  const amara = current("child");
  const lk = B.lk.keygen(lkSeed("adult"), 0, 2);
  const dl = (await now()) + 3600;
  const sig = await sign(amara, "COME_OF_AGE", B.params.comeOfAge(amara.evm, lk.commitment, lk.pkSeed), dl);
  await inWindow(A.deployer, "relay", [vaultAddr], [{ what: "comeOfAge: Amara becomes the guardian (signed with her new key); the parent's powers and paper key end; her own account is the new float", to: vaultAddr, gasLimit: 1_500_000n, expect: 1, data: B.iface.vault.encodeFunctionData("comeOfAge", [amara.evm, lk.commitment, lk.pkSeed, dl, sig]) }]);
  await native(amara, "MsgGrantAllowance: Amara now pays the agent's fees (up to 3 QOR, until 23)", [K.grantMsg(amara.qor, A.agent.qor, 3_000_000n, S.birth + 23 * SPY)], 400000n);
  journal.append({ kind: "handover", guardian: amara.evm });
  return { guardian: await vault.guardian(), handedOver: await vault.handedOver() };
});
for (let sem = 0; sem < 8; sem++) {
  await event(`semester-${sem}`, 18 + sem / 2 + 0.04, `University semester ${sem + 1} paid to Lakeside`, async () => {
    const out = { fee: await agentPays(invoice(A.university, 2, sem, 500_000n, `Semester ${sem + 1} tuition`), `semester ${sem + 1}`) };
    if (sem === 0) {
      out.stipend = [];
      for (let m = 0; m < 2; m++) {
        await sleep(2000);
        await inWindow(A.agent, "agent", [vaultAddr], [{ what: "payStipend: this month's 0.05 fUSD living allowance straight to Amara", to: vaultAddr, gasLimit: 400_000n, expect: 1, data: async () => B.iface.vault.encodeFunctionData("payStipend", [await vault.monthIndex()]) }], { granter: granter() });
        out.stipend.push(m);
        await sleep((SPY / 12) * 1000);
      }
    }
    return out;
  });
  if (sem === 5) await event("anchor-21", undefined, "The agent anchors its journal head on chain", anchor);
}

// ---------- 4. graduation ----------
await event("graduate", 22.05, "Amara graduates. The rest is hers; the agent retires", async () => {
  const att = { vault: vaultAddr, university: A.university.evm, studentRef: E.studentRefOf(A.child.evm, "salt|" + A.university.evm), graduatedAt: await now(), nonce: 1 };
  const usig = B.pqSignDigest(A.university, B.attestationDigest(chainId, att));
  const amara = current("child");
  const dl = (await now()) + 3600;
  const before = await fusd.balanceOf(amara.evm);
  await inWindow(A.deployer, "relay", [vaultAddr], [
    { what: "graduate: Lakeside's ML-DSA-87-signed attestation ends the purpose lock", to: vaultAddr, gasLimit: 1_500_000n, expect: 1, data: B.iface.vault.encodeFunctionData("graduate", [[att.vault, att.university, att.studentRef, att.graduatedAt, att.nonce], usig]) },
    { what: "release: the remaining balance to Amara (her signature)", to: vaultAddr, gasLimit: 1_500_000n, expect: 1, data: async () => B.iface.vault.encodeFunctionData("release", [dl, await sign(amara, "RELEASE", B.params.none, dl)]) },
  ]);
  await anchor();
  journal.append({ kind: "retire" });
  await inWindow(A.agent, "agent", [vaultAddr], [{ what: "retireAgent: the agent retires itself", to: vaultAddr, gasLimit: 300_000n, expect: 1, data: B.iface.vault.encodeFunctionData("retireAgent") }], { granter: granter() });
  return { releasedToAmara: String((await fusd.balanceOf(amara.evm)) - before), mode: Number(await vault.mode()) };
});

async function anchor() {
  const root = journal.head(), count = journal.count();
  await inWindow(A.agent, "agent", [vaultAddr], [{ what: `anchorJournal: head of ${count} signed entries`, to: vaultAddr, gasLimit: 300_000n, expect: 1, data: B.iface.vault.encodeFunctionData("anchorJournal", [root, count]) }], { granter: granter() });
  return { root, count };
}

// ---------- results ----------
const v = verifyJournal(journal.entries(), A.agent.pqKey.publicKey);
const paid = S.events.flatMap((e) => [e.result?.fee, e.result?.extra, e.result?.paid ? e.result : undefined]).filter((x) => x?.paid);
S.result = {
  vault: vaultAddr, secondsPerYear: SPY, events: S.events.length, transactions: S.txs.filter((t) => t.hash).length,
  invoicesPaid: paid.length, paidTotal: fmt(paid.reduce((a, p) => a + BigInt(p.amount), 0n)), approvedAboveCap: paid.filter((p) => p.approved).length,
  forgedInvoice: { policy: S.done["term-12"]?.forgedPolicy?.reasons?.[0], chain: S.done["term-12"]?.forgedChain },
  sunset1: S.done["sunset-1"], sunset2: S.done["sunset-2"], graduation: S.done["graduate"],
  journal: { ok: v.ok, entries: v.count, head: v.head },
  twinQDayDrill: "submission/spike-s2.json",
};
save();
log("LIFE", JSON.stringify(S.result, null, 1));
rpc.destroy();
