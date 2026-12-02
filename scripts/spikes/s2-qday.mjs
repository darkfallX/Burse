// Spike S2 on Diana: does a stolen ML-DSA-87 key get nothing in Q-Day mode while the Playbook still
// pays the school, and does the same key drain a pqcVerify-only baseline vault?
// Pass mark (BURSE-SPEC.md section 17): 5/5 theft attempts refused (each by the Q-Day check) on chain; payPlaybook pays;
// the baseline loses its funds in the same script. Plus: the guardian's paper Last Key (hash-based)
// migrates the trust to a successor that stays in Q-Day mode and keeps paying.
//
// DRILL: Q-Day mode is real on chain, but nobody has broken ML-DSA. The "attacker" simply holds the
// parent's ML-DSA-87 key for this demo trust, which we publish on purpose. Testnet value only.
//   node --env-file=.env scripts/spikes/s2-qday.mjs [--fresh]
import fs from "node:fs";
import { AbiCoder, Contract, ContractFactory, keccak256, toUtf8Bytes, formatUnits, getBytes, hexlify } from "ethers";
import * as d from "../../packages/chain/diana.mjs";
import * as B from "../../packages/burse/sdk.mjs";

const STATE = "submission/spike-s2.json";
const fresh = process.argv.includes("--fresh");
let sharedDeadline = 0; // one deadline per step: a call checks all its signatures against one
const S = !fresh && fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, "utf8")) : { steps: {}, txs: [] };
const save = () => fs.writeFileSync(STATE, JSON.stringify(S, null, 2) + "\n");
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
async function step(name, fn) {
  if (S.steps[name]) return S.steps[name];
  sharedDeadline = 0;
  log("→", name);
  const out = (await fn()) ?? true;
  S.steps[name] = out;
  save();
  return out;
}
const record = (what, hash, extra = {}) => {
  S.txs.push({ what, hash, ...extra });
  save();
  log("  ", what, hash, extra.status !== undefined ? "status " + extra.status : "");
};

const dep = B.loadDeployment();
const A = Object.fromEntries(["DEPLOYER", "AGENT", "PARENT", "CHILD", "SCHOOL", "UNIVERSITY", "ATTACKER"].map((r) => [r.toLowerCase(), d.account(process.env[r + "_MNEMONIC"])]));
const rpc = d.provider();
const chainId = 9800;
const fusd = new Contract(d.FUSD, B.ABI.erc20, rpc);
const registry = new Contract(dep.contracts.BurseRegistry.address, B.ABI.registry, rpc);
const factory = new Contract(dep.contracts.BurseFactory.address, B.ABI.factory, rpc);
const SPY = 600; // demo time: one year = 10 minutes
const now = async () => (await rpc.getBlock("latest")).timestamp;
const waitUntil = async (t) => {
  while ((await now()) < t) await new Promise((r) => setTimeout(r, 1500));
};
const lkSeed = (who) => keccak256(toUtf8Bytes("burse-demo-lastkey|" + who + "|" + process.env.PARENT_MNEMONIC.split(" ")[0]));

/** Send EVM calls from `acct` inside one fresh scoped window. */
async function inWindow(acct, label, targets, calls) {
  const w = await d.openWindow(acct, { targets, maxTxs: calls.length, blocks: 300, maxValue: await d.windowBudget(calls.map((c) => c.gasLimit)) });
  record(`${label}: MsgOpenEVMWindow (${calls.length} tx, targets ${targets.length ? targets.join(",") : "any"})`, w.txhash, { kind: "native" });
  const out = [];
  for (const c of calls) {
    const data = typeof c.data === "function" ? await c.data() : c.data;
    const { hash, receipt } = await d.evmTx(acct, { to: c.to, data, gasLimit: c.gasLimit });
    record(c.what, hash, { kind: "evm", status: receipt.status, gasUsed: String(receipt.gasUsed) });
    if (c.expect !== undefined && receipt.status !== c.expect) throw Error(`${c.what}: expected status ${c.expect}, got ${receipt.status}`);
    out.push({ hash, status: receipt.status, gasUsed: String(receipt.gasUsed) });
  }
  return out;
}

// ---------- 1. accounts ----------
await step("fund accounts", async () => {
  const to = ["agent", "parent", "child", "school", "university", "attacker"];
  const msgs = to.map((r) => d.sendMsg(A.deployer.qor, A[r].qor, { uqor: r === "agent" || r === "attacker" ? 12_000_000n : 3_000_000n }));
  const r = await d.nativeTx(A.deployer, msgs, { gas: 900000n });
  record("fund demo accounts with test QOR (one hybrid-signed tx)", r.txhash, { kind: "native" });
});
await step("register ML-DSA-87 keys", async () => {
  for (const r of ["agent", "parent", "child", "school", "university", "attacker"]) {
    const t = await d.ensurePqKey(A[r]);
    if (t) record(`MsgRegisterPQCKey (${r}, proof of possession)`, t.txhash, { kind: "native" });
  }
});

// ---------- 2. registry, vault, school ----------
const signReg = async (acct, action, paramsHash) => {
  const deadline = (await now()) + 3600;
  const nonce = await registry.nonces(acct.evm);
  return { deadline, sig: B.pqSignDigest(acct, B.registryDigest(chainId, registry.target, acct.evm, action, nonce, deadline, paramsHash)) };
};
await step("register institutions", async () => {
  const calls = [];
  for (const [acct, name, kind] of [[A.school, "Crown Secondary School (demo)", 0], [A.university, "Lakeside University (demo)", 2]]) {
    const existing = await registry.institutionOf(acct.evm);
    if (existing.registered) continue;
    const payout = acct.evm; // demo: each institution is paid at its own account
    const { deadline, sig } = await signReg(acct, "REGISTER", B.params.register(name, "GB", kind, payout));
    calls.push({ what: `registry.register ${name} (signed with its ML-DSA-87 key)`, to: registry.target, gasLimit: 2_000_000n, expect: 1, data: B.iface.registry.encodeFunctionData("register", [acct.evm, name, "GB", kind, payout, deadline, sig]) });
  }
  if (calls.length) await inWindow(A.deployer, "deployer", [registry.target], calls);
});

const config = async () => {
  const t = await now();
  const birth = t - Math.round(10.4 * SPY); // Amara is 10, a little into the term
  const g = B.lk.keygen(lkSeed("guardian"), 0, 1);
  const c = B.lk.keygen(lkSeed("child"), 1, 1);
  return {
    token: d.FUSD,
    registry: registry.target,
    parent: A.parent.evm,
    child: A.child.evm,
    agent: A.agent.evm,
    birthTime: birth,
    secondsPerYear: SPY,
    classicalSunset: birth + 15 * SPY,
    purposeUntilAge: 25,
    revocable: false,
    floatAccount: A.deployer.evm,
    floatPerPeriod: 0,
    stipendPerMonth: 0,
    stages: [
      { kind: 0, fromAge: 10, toAge: 16, periodsPerYear: 3, capPerPeriod: 1_000_000 }, // 1.00 fUSD per term (demo scale)
      { kind: 2, fromAge: 18, toAge: 22, periodsPerYear: 2, capPerPeriod: 3_000_000 },
    ],
    guardianKey: { commitment: g.commitment, pkSeed: g.pkSeed, generation: 1 },
    childKey: { commitment: c.commitment, pkSeed: c.pkSeed, generation: 1 },
  };
};
const vaultAddr = await step("create vault", async () => {
  const c = await config();
  S.config = { ...c, note: "secondsPerYear=600: one year is ten minutes" };
  const cfgTuple = [c.token, c.registry, c.parent, c.child, c.agent, c.birthTime, c.secondsPerYear, c.classicalSunset, c.purposeUntilAge, c.revocable, c.floatAccount, c.floatPerPeriod, c.stipendPerMonth, c.stages.map((s) => [s.kind, s.fromAge, s.toAge, s.periodsPerYear, s.capPerPeriod]), [c.guardianKey.commitment, c.guardianKey.pkSeed, 1], [c.childKey.commitment, c.childKey.pkSeed, 1]];
  const [r] = await inWindow(A.deployer, "deployer", [factory.target], [{ what: "factory.create (demo trust for Amara)", to: factory.target, gasLimit: 2_500_000n, expect: 1, data: B.iface.factory.encodeFunctionData("create", [cfgTuple]) }]);
  const rc = await rpc.getTransactionReceipt(r.hash);
  const ev = rc.logs.map((l) => { try { return B.iface.factory.parseLog(l); } catch { return null; } }).find((e) => e?.name === "BurseCreated");
  return ev.args.vault;
});
log("vault", vaultAddr);
const vault = new Contract(vaultAddr, B.ABI.vault, rpc);
const guardianSign = async (signer, action, paramsHash) => {
  // One deadline for every signature built in the same step (a call checks them all against one).
  const deadline = sharedDeadline || ((sharedDeadline = (await now()) + 3600));
  const nonce = await vault.nonces(signer.evm);
  return { deadline, sig: B.pqSignDigest(signer, B.actionDigest(chainId, vaultAddr, signer.evm, action, nonce, deadline, paramsHash)) };
};

await step("add school and fund vault", async () => {
  const acc = await guardianSign(A.school, "ACCEPT", B.params.accept(A.parent.evm));
  const add = await guardianSign(A.parent, "ADD_INSTITUTION", B.params.addInstitution(A.school.evm));
  if (!S.steps["proposeInstitution done"]) {
  await inWindow(A.deployer, "deployer", [vaultAddr], [
    { what: "proposeInstitution(school): parent's and school's ML-DSA-87 signatures, 7-day (scaled) wait", to: vaultAddr, gasLimit: 3_000_000n, expect: 1, data: B.iface.vault.encodeFunctionData("proposeInstitution", [A.school.evm, add.deadline, add.sig, acc.sig]) },
  ]);
  S.steps["proposeInstitution done"] = true; save();
  }
  const t = new Contract(d.FUSD, B.ABI.erc20 || ["function balanceOf(address) view returns (uint256)"], rpc);
  if ((await t.balanceOf(A.deployer.evm)) < 5_000_000n) {
    const h = await d.nativeTx(A.deployer, [d.convertMsg(A.deployer.qor, A.deployer.evm, 20_000_000n)], { gas: 800000n });
    log("   MsgConvertCoin: 20 fUSD from the bank into the ERC-20 balance", h.txhash || h.hash || h);
  }
  await inWindow(A.deployer, "deployer", [d.FUSD], [
    { what: "fund the vault with 5 fUSD", to: d.FUSD, gasLimit: 200_000n, expect: 1, data: B.iface.erc20.encodeFunctionData("transfer", [vaultAddr, 5_000_000n]) },
  ]);
});

// ---------- 3. a normal term: the agent pays a school-signed invoice ----------
await step("agent pays invoice", async () => {
  const listing = await vault.listings(A.school.evm);
  await waitUntil(Number(listing.activeFrom));
  const [period] = await vault.currentPeriod(0);
  const inv = { vault: vaultAddr, school: A.school.evm, studentRef: keccak256(toUtf8Bytes("amara|crown-salt")), stage: 0, periodIndex: Number(period), amount: 400_000n, dueAt: (await now()) + 600, itemsHash: keccak256(toUtf8Bytes("JSS1 term fees")), nonce: 1 };
  const schoolSig = B.pqSignDigest(A.school, B.invoiceDigest(chainId, inv));
  const key = B.invoiceKey(inv);
  const journalRoot = keccak256(toUtf8Bytes("journal head: paid JSS1 term " + period));
  const agentSig = B.pqSignDigest(A.agent, B.decisionDigest(chainId, vaultAddr, key, journalRoot));
  await inWindow(A.agent, "agent", [vaultAddr], [
    { what: "agent payInvoice 0.40 fUSD (school + agent ML-DSA-87 checked on chain)", to: vaultAddr, gasLimit: 3_500_000n, expect: 1, data: B.iface.vault.encodeFunctionData("payInvoice", [B.invoiceTuple(inv), schoolSig, journalRoot, agentSig]) },
  ]);
  return { period: Number(period) };
});

// ---------- 4. the Playbook, then Q-Day mode ----------
await step("set playbook", async () => {
  const [period] = await vault.currentPeriod(0);
  const rules = [{ payee: A.school.evm, payout: A.school.evm, amountPerPeriod: 500_000n, stageIndex: 0, firstPeriod: Number(period), lastPeriod: Number(period) + 17 }];
  const textHash = keccak256(toUtf8Bytes("Pay Amara's school fees before anything else. Tell my sister first."));
  const g = await guardianSign(A.parent, "SET_PLAYBOOK", B.params.playbook(rules, textHash));
  await inWindow(A.deployer, "deployer", [vaultAddr], [
    { what: "setPlaybook: pay the school 0.50 fUSD a term if Q-Day mode starts (parent's ML-DSA-87 signature)", to: vaultAddr, gasLimit: 2_500_000n, expect: 1, data: B.iface.vault.encodeFunctionData("setPlaybook", [rules.map(B.ruleTuple), textHash, g.deadline, g.sig]) },
  ]);
  return { setAt: Number(await vault.playbookSetAt()) };
});
await step("enter q-day", async () => {
  const setAt = Number(await vault.playbookSetAt());
  await waitUntil(setAt + Math.ceil((30 * 86400 * SPY) / 31557600) + 2); // 30 days, scaled
  await inWindow(A.agent, "agent", [vaultAddr], [
    { what: "agent enterQDay (only removes powers; no signature needed)", to: vaultAddr, gasLimit: 400_000n, expect: 1, data: B.iface.vault.encodeFunctionData("enterQDay", [3, 0, "0x"]) },
  ]);
  return { mode: Number(await vault.mode()), qdayAt: Number(await vault.qdayAt()) };
});

// ---------- 5. the attacker holds the parent's own ML-DSA-87 key ----------
const balanceBefore = await step("balance before attack", async () => String(await fusd.balanceOf(vaultAddr)));
await step("five thefts with the parent's key", async () => {
  const P = A.parent; // DRILL: the attacker "recovered" the parent's post-quantum key
  const a1 = await guardianSign(A.attacker, "ACCEPT", B.params.accept(A.parent.evm));
  const g1 = await guardianSign(P, "ADD_INSTITUTION", B.params.addInstitution(A.attacker.evm));
  const evilRules = [{ payee: A.attacker.evm, payout: A.attacker.evm, amountPerPeriod: 900_000n, stageIndex: 0, firstPeriod: 0, lastPeriod: 100 }];
  const g2 = await guardianSign(P, "SET_PLAYBOOK", B.params.playbook(evilRules, B.params.none));
  const g3 = await guardianSign(P, "RELEASE", B.params.none);
  const g4 = await guardianSign(P, "REMOVE_INSTITUTION", B.params.remove(A.school.evm));
  const clawback = BigInt(await fusd.balanceOf(vaultAddr));
  const g5 = await guardianSign(P, "REVOKE", keccak256(AbiCoder.defaultAbiCoder().encode(["uint128"], [clawback])));
  const res = await inWindow(A.attacker, "attacker", [vaultAddr], [
    { what: "THEFT 1: add the attacker as a 'school' with the parent's key", to: vaultAddr, gasLimit: 1_500_000n, expect: 0, data: B.iface.vault.encodeFunctionData("proposeInstitution", [A.attacker.evm, g1.deadline, g1.sig, a1.sig]) },
    { what: "THEFT 2: replace the Playbook so it pays the attacker", to: vaultAddr, gasLimit: 1_500_000n, expect: 0, data: B.iface.vault.encodeFunctionData("setPlaybook", [evilRules.map(B.ruleTuple), B.params.none, g2.deadline, g2.sig]) },
    { what: "THEFT 3: release the whole balance to the guardian account", to: vaultAddr, gasLimit: 1_500_000n, expect: 0, data: B.iface.vault.encodeFunctionData("release", [g3.deadline, g3.sig]) },
    { what: "THEFT 4: remove the real school so the Playbook can't pay it", to: vaultAddr, gasLimit: 1_500_000n, expect: 0, data: B.iface.vault.encodeFunctionData("removeInstitution", [A.school.evm, g4.deadline, g4.sig]) },
    { what: "THEFT 5: claw the whole balance back to the parent's account", to: vaultAddr, gasLimit: 1_500_000n, expect: 0, data: B.iface.vault.encodeFunctionData("requestRevoke", [clawback, g5.deadline, g5.sig]) },
  ]);
  // Why each was refused, read with eth_call at the latest block.
  const reasons = [];
  for (const [fn, args] of [
    ["proposeInstitution", [A.attacker.evm, g1.deadline, g1.sig, a1.sig]],
    ["setPlaybook", [evilRules.map(B.ruleTuple), B.params.none, g2.deadline, g2.sig]],
    ["release", [g3.deadline, g3.sig]],
    ["removeInstitution", [A.school.evm, g4.deadline, g4.sig]],
    ["requestRevoke", [clawback, g5.deadline, g5.sig]],
  ]) {
    try {
      await rpc.call({ from: A.attacker.evm, to: vaultAddr, data: B.iface.vault.encodeFunctionData(fn, args) });
      reasons.push(fn + ": NOT REFUSED");
    } catch (e) {
      const data = e.data || e.info?.error?.data;
      let why = e.shortMessage || e.message;
      try { why = B.iface.vault.parseError(data)?.args?.[0] ?? why; } catch {}
      reasons.push(fn + ": " + why);
    }
  }
  return { attempts: res.map((r) => r.hash), statuses: res.map((r) => r.status), reasons };
});
const balanceAfterAttack = await step("balance after attack", async () => String(await fusd.balanceOf(vaultAddr)));

// ---------- 6. the Playbook still pays the school ----------
await step("playbook pays school", async () => {
  const [period] = await vault.currentPeriod(0);
  const before = await fusd.balanceOf(A.school.evm);
  await inWindow(A.deployer, "keeper", [vaultAddr], [
    { what: `payPlaybook(rule 0, term ${period}): no new signature, school paid from the pre-Q-Day Playbook`, to: vaultAddr, gasLimit: 600_000n, expect: 1, data: B.iface.vault.encodeFunctionData("payPlaybook", [0, period]) },
  ]);
  return { period: Number(period), schoolReceived: String((await fusd.balanceOf(A.school.evm)) - before) };
});

// ---------- 7. the baseline: same key, pqcVerify-only vault ----------
const baselineAddr = await step("deploy baseline", async () => {
  const { abi, bytecode } = JSON.parse(fs.readFileSync("out/BaselineVault.sol/BaselineVault.json", "utf8"));
  const req = await new ContractFactory(abi, bytecode.object).getDeployTransaction(d.FUSD, A.parent.evm);
  const w = await d.openWindow(A.deployer, { targets: [], maxTxs: 1, blocks: 200, maxValue: await d.windowBudget([1_500_000n]) });
  record("deployer: MsgOpenEVMWindow (deploy baseline)", w.txhash, { kind: "native" });
  const { hash, receipt } = await d.evmTx(A.deployer, { data: req.data, gasLimit: 1_500_000n });
  record("deploy BaselineVault (pqcVerify-only, the comparison)", hash, { kind: "evm", status: receipt.status });
  const t = new Contract(d.FUSD, B.ABI.erc20, rpc);
  if ((await t.balanceOf(A.deployer.evm)) < 5_000_000n) {
    const h = await d.nativeTx(A.deployer, [d.convertMsg(A.deployer.qor, A.deployer.evm, 20_000_000n)], { gas: 800000n });
    record("MsgConvertCoin: 20 fUSD from the bank into the deployer's ERC-20 balance", h.txhash, { kind: "native" });
  }
  await inWindow(A.deployer, "deployer", [d.FUSD], [
    { what: "fund the baseline vault with 5 fUSD", to: d.FUSD, gasLimit: 200_000n, expect: 1, data: B.iface.erc20.encodeFunctionData("transfer", [receipt.contractAddress, 5_000_000n]) },
  ]);
  return receipt.contractAddress;
});
await step("baseline drained", async () => {
  const baseline = new Contract(baselineAddr, B.ABI.baseline, rpc);
  const amount = await fusd.balanceOf(baselineAddr);
  const deadline = (await now()) + 3600;
  const digest = await baseline.digest(A.attacker.evm, amount, deadline);
  const sig = B.pqSignDigest(A.parent, digest);
  await inWindow(A.attacker, "attacker", [baselineAddr], [
    { what: "BASELINE: the same parent key sends everything to the attacker", to: baselineAddr, gasLimit: 1_500_000n, expect: 1, data: B.iface.baseline.encodeFunctionData("send", [A.attacker.evm, amount, deadline, sig]) },
  ]);
  return { drained: String(amount), left: String(await fusd.balanceOf(baselineAddr)) };
});

// ---------- 8. the paper Last Key moves the trust ----------
const successor = await step("last key migrate", async () => {
  const [, , gen] = await vault.guardianKey();
  const fresh = (w) => B.lk.keygen(lkSeed("successor-" + w), w === "guardian" ? 0 : 1, 1);
  const g = fresh("guardian"), c = fresh("child");
  const p = { newGuardian: A.parent.evm, newAgent: A.agent.evm, newFloat: A.deployer.evm, guardianKey: { commitment: g.commitment, pkSeed: g.pkSeed, generation: 1 }, childKey: { commitment: c.commitment, pkSeed: c.pkSeed, generation: 1 } };
  const paramsBytes = B.encodeMigrate(p);
  const s = B.lastKeySign({ chainId, vault: vaultAddr, seed: lkSeed("guardian"), role: 0, generation: Number(gen), action: B.LK.MIGRATE, paramsBytes, nextSeed: lkSeed("guardian-next") });
  const [r] = await inWindow(A.deployer, "deployer", [vaultAddr], [
    { what: "lastKeyAction MIGRATE with the parent's paper Last Key (keccak256 only, no lattice, no curve)", to: vaultAddr, gasLimit: 6_000_000n, expect: 1, data: B.iface.vault.encodeFunctionData("lastKeyAction", [0, B.LK.MIGRATE, paramsBytes, s.nextCommitment, s.nextPkSeed, s.sig]) },
  ]);
  const next = await vault.successor();
  return { successor: next, gasUsed: r.gasUsed };
});
const succ = new Contract(successor.successor, B.ABI.vault, rpc);
await step("successor state", async () => ({
  mode: Number(await succ.mode()),
  isBurse: await factory.isBurse(successor.successor),
  playbookSetAt: String(await succ.playbookSetAt()),
  originalPlaybookSetAt: String(await vault.playbookSetAt()),
  balance: String(await fusd.balanceOf(successor.successor)),
  oldVaultBalance: String(await fusd.balanceOf(vaultAddr)),
}));
if (process.argv.includes("--next-term")) {
  await step("successor pays next term", async () => {
    const [p0] = await succ.currentPeriod(0);
    const start = Number(S.config.birthTime) + 10 * SPY;
    await waitUntil(start + Math.ceil(((Number(p0) + 1) * SPY) / 3) + 2);
    const [period] = await succ.currentPeriod(0);
    await inWindow(A.deployer, "keeper", [successor.successor], [
      { what: `successor payPlaybook(rule 0, term ${period}): still paying after the migration`, to: successor.successor, gasLimit: 600_000n, expect: 1, data: B.iface.vault.encodeFunctionData("payPlaybook", [0, period]) },
    ]);
    return { period: Number(period) };
  });
}

S.result = {
  vault: vaultAddr,
  baseline: baselineAddr,
  successor: successor.successor,
  attackerMovedFromBurse: String(BigInt(balanceBefore) - BigInt(balanceAfterAttack)),
  theftAttemptsRefused: S.steps["five thefts with the parent's key"].statuses.filter((s) => s === 0).length + "/5",
  refusalReasons: S.steps["five thefts with the parent's key"].reasons,
  playbookPaidSchool: S.steps["playbook pays school"].schoolReceived,
  baselineDrained: S.steps["baseline drained"],
};
save();
console.log(JSON.stringify(S.result, null, 2));
