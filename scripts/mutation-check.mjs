// Mutation check: breaks one rule of the vault at a time, runs the vault's Foundry tests, and expects
// them to fail. It shows the tests would catch a real bug in each rule the v3 review and the QCAI audit touched.
//   node scripts/mutation-check.mjs            (needs forge; about a minute per broken version)
// Each contract file is edited in place for one run and always restored, then checked byte for byte.
// The builds go to a separate folder, so out/ and the committed ABIs are never touched.
// Adapted from the builder's Clainova repository (scripts/mutation-check.mjs), moved from Hardhat to Foundry.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { execSync } from "node:child_process";

const digest = (b) => createHash("sha256").update(b).digest("hex");
const V = "contracts/evm/BurseVault.sol", S = "contracts/evm/BurseStorage.sol", A = "contracts/evm/BurseAdmin.sol";
const mutants = [
  [V, "the implementation is not locked", "        factory = address(1);\n", ""],
  // Both guards at once: payInvoice's notQDay modifier and the backstop inside _checkInvoice (either alone is enough).
  [V, "an invoice pays in Q-Day mode", [
    ['require(mode & MODE_QDAY == 0, "Q-Day: new sigs not trusted");\n        require(!isPaused(), "Paused");', 'require(!isPaused(), "Paused");'],
    ["external notQDay\n        onlyAgent", "external\n        onlyAgent"],
  ]],
  [V, "an invoice over the cap pays without approval", "spentOf(inv.stage, inv.periodIndex) + inv.amount <= stages[inv.stage].capPerPeriod", "true"],
  [V, "the school's signature is not checked", "_pqSigned(inv.school, invoiceDigest(inv), schoolSig)", "true"],
  [V, "the agent's decision signature is not checked", "_pqSigned(agent, decisionDigest(key, journalRoot), agentSig)", "true"],
  [V, "an invoice pays twice", 'require(!isPaid(key), "Invoice already paid");', ""],
  [V, "the Playbook pays a removed payee", "r.payee == child || isActiveInstitution(r.payee)", "true"],
  [V, "the float is topped up twice in a term", "term == termIndex() && !floatDone(term)", "term == termIndex()"],
  [V, "a migration makes a waiting school active at once", "_list(inh.institutions[i], activeFrom);", "_list(inh.institutions[i], uint64(block.timestamp));"],
  [S, "Q-Day mode keeps schools still in their wait", "if (listings[a].activeFrom > block.timestamp) {", "if (false) {"],
  [V, "a year may run slower than real time", "c.secondsPerYear <= YEAR && ", ""],
  [S, "the institution list has no cap", 'require(institutionList.length < MAX_INSTITUTIONS, "Too many institutions");', ""],
  [S, "floatDone ignores the old vault", "return floatToppedUp[term] || (predecessor != address(0) && IPredecessor(predecessor).floatDone(term));", "return floatToppedUp[term];"],
  [S, "new signatures count in Q-Day mode (notQDay and its backstop removed)", [
    ['require(mode & MODE_QDAY == 0, "Q-Day: new sigs not trusted");\n        _;', "_;"],
    ['require(mode & MODE_QDAY == 0, "Q-Day: new sigs not trusted");\n        require(block.timestamp <= deadline', "require(block.timestamp <= deadline"],
  ]],
  [S, "a school is paid before its 7-day wait", "return l.listed && block.timestamp >= l.activeFrom;", "return l.listed;"],
  [A, "graduation before the handover", 'require(handedOver, "Only after the handover");', ""],
  [A, "any institution can graduate the child", 'require(registry.kindOf(att.university) == KIND_UNIVERSITY, "Not a university");', ""],
  [A, "the release pays the guardian", "_send(child, amount);", "_send(guardian, amount);"],
];

const forge = process.env.FORGE ?? path.join(os.homedir(), ".foundry", "bin", process.platform === "win32" ? "forge.exe" : "forge");
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "burse-mutants-"));
const env = { ...process.env, FOUNDRY_OUT: path.join(scratch, "out"), FOUNDRY_CACHE_PATH: path.join(scratch, "cache") };
// A killed run can't reach its finally block, so the originals are also kept on disk (git-ignored .data/)
// and put back first thing on the next run.
const BACKUP = ".data/mutation-backup";
if (fs.existsSync(BACKUP)) {
  for (const f of [V, S, A]) fs.copyFileSync(path.join(BACKUP, path.basename(f)), f);
  fs.rmSync(BACKUP, { recursive: true, force: true });
  console.log("restored the contracts from a killed earlier run");
}
const originals = new Map([V, S, A].map((f) => [f, fs.readFileSync(f)]));
fs.mkdirSync(BACKUP, { recursive: true });
for (const f of [V, S, A]) fs.copyFileSync(f, path.join(BACKUP, path.basename(f)));

function run() {
  try {
    const out = execSync(`"${forge}" test --match-contract BurseVaultTest --fail-fast`, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 256 * 1024 * 1024, env });
    return { failed: false, out };
  } catch (e) {
    return { failed: true, out: (e.stdout || "") + (e.stderr || "") };
  }
}

let caught = 0, total = 0;
try {
  // The unbroken suite must pass first, or a "caught" mutant proves nothing.
  const base = run();
  if (base.failed) throw Error("The unbroken suite fails:\n" + base.out.slice(-1500));
  console.log("baseline: the unbroken vault suite passes");
  for (const [file, name, rawFrom, rawTo] of mutants) {
    const source = originals.get(file).toString("utf8");
    const nl = source.includes("\r\n") ? "\r\n" : "\n"; // some files are CRLF
    // A mutant is one edit, or a list of [from, to] edits applied together.
    const edits = Array.isArray(rawFrom) ? rawFrom : [[rawFrom, rawTo]];
    let broken = source;
    for (const [f, t] of edits) {
      const from = f.replaceAll("\n", nl), to = t.replaceAll("\n", nl);
      if (!broken.includes(from)) throw Error("Mutation does not apply: " + name);
      broken = broken.replace(from, to);
    }
    fs.writeFileSync(file, broken);
    const r = run();
    fs.writeFileSync(file, originals.get(file));
    // A broken version that doesn't compile proves nothing either way.
    if (/Compiler run failed|Error \(\d+\)/.test(r.out)) throw Error("Mutant does not compile: " + name + "\n" + r.out.slice(-800));
    const failing = r.out.match(/\[FAIL[^\]]*\]\s*(\S+)/)?.[1] ?? "";
    total++;
    if (r.failed) caught++;
    console.log((r.failed ? "caught   " : "MISSED   ") + path.basename(file) + ": " + name + (failing ? `  (${failing})` : ""));
  }
} finally {
  for (const [f, b] of originals) fs.writeFileSync(f, b);
  for (const [f, b] of originals) if (digest(fs.readFileSync(f)) !== digest(b)) throw Error(f + " was not restored.");
  fs.rmSync(scratch, { recursive: true, force: true });
  fs.rmSync(BACKUP, { recursive: true, force: true });
}
console.log(`${caught} of ${total} broken versions caught. Contracts restored.`);
process.exitCode = caught === total ? 0 : 1;
