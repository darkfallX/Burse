// Spike S11 (spec section 17): MsgRegisterKEMKey and QoreSeal sealing between fresh accounts.
// Pass: one sealed envelope opened by its recipient only; the server (here the deployer, which
// relays everything) can't open it. Result in submission/spike-s11.json.
import fs from "node:fs";
import { keccak256, toUtf8Bytes, getBytes } from "ethers";
import { recipientOf } from "@qorechain/qoreseal";
import { fetchKemKey, fetchMlkemPublicKey } from "@qorechain/qoreseal/network";
import * as d from "../../packages/chain/diana.mjs";
import * as E from "../../packages/envelope/index.mjs";

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const A = Object.fromEntries(["DEPLOYER", "AGENT", "PARENT", "SCHOOL"].map((r) => [r.toLowerCase(), d.account(process.env[r + "_MNEMONIC"])]));
const seals = Object.fromEntries(["AGENT", "PARENT", "SCHOOL", "DEPLOYER"].map((r) => [r.toLowerCase(), E.sealKeysOf(process.env[r + "_MNEMONIC"])]));
const out = { spike: "S11", at: new Date().toISOString(), txs: [], checks: {} };
const same = (a, b) => a && b && Buffer.from(a).equals(Buffer.from(b));

// 1. Register ML-KEM-1024 keys for the agent and the parent (skip when the same key is already on chain).
for (const who of ["agent", "parent"]) {
  const now = await fetchKemKey({ rest: d.REST, address: A[who].qor });
  if (now.registered && same(now.publicKey, seals[who].mlkemPublicKey)) {
    log(`${who}: ML-KEM-1024 key already registered at height ${now.registeredHeight}`);
    continue;
  }
  const r = await d.nativeTx(A[who], [E.registerKemKeyMsg(A[who].qor, seals[who])], { gas: 400000n });
  log(`${who}: MsgRegisterKEMKey`, r.txhash);
  out.txs.push({ what: `MsgRegisterKEMKey (${who})`, hash: r.txhash, explorer: d.explorerTx(r.txhash) });
}

// 2. The school seals an invoice to the agent, reading the agent's key from the chain, not from us.
const agentKey = await fetchMlkemPublicKey({ rest: d.REST, address: A.agent.qor });
out.checks.agentKeyFromChainMatches = same(agentKey, seals.agent.mlkemPublicKey);
const items = [{ name: "Tuition, term 1", amount: "300000" }, { name: "Books and materials", amount: "100000" }];
const state = JSON.parse(fs.readFileSync("submission/spike-s2.json", "utf8"));
const vault = state.config?.vault || "0x9910D70548017452721E67c41132FaBf8808C513";
const env = E.createInvoice({
  school: A.school,
  onchain: { vault, school: A.school.evm, studentRef: E.studentRefOf(A.parent.qor, "crown-salt"), stage: 0, periodIndex: 9, amount: 400000n, dueAt: Math.floor(Date.now() / 1000) + 86400, nonce: 900 },
  items, pdfHash: keccak256(toUtf8Bytes("invoice-term1.pdf")), note: "Paid by bank transfer before? Ignore this invoice.",
  from: A.school.qor, to: [A.agent.qor], recipients: [{ mlkemPublicKey: agentKey }],
});
out.envelope = { type: env.type, bytes: E.toWire(env).length, sealBytes: getBytes(env.seal).length, sigBytes: getBytes(env.sig).length };

// 3. Checks: signature (school's key from pqcKeyStatus via the registry is the on-chain path; here the local key),
//    agent opens, the deployer/relay and the parent cannot, and the amount check passes.
out.checks.signatureVerifies = E.verifyEnvelope(env, A.school.pqKey.publicKey, { role: "school", vault }).ok;
const opened = E.openEnvelope(env, seals.agent);
out.checks.agentOpens = opened?.items?.length === 2;
out.checks.amountCheck = E.checkInvoice(env, opened, { schoolKey: A.school.pqKey.publicKey, pdfAmount: 400000n });
for (const who of ["deployer", "parent"]) {
  try {
    E.openEnvelope(env, seals[who]);
    out.checks[`${who}CannotOpen`] = false;
  } catch (e) {
    out.checks[`${who}CannotOpen`] = e.code || e.message;
  }
}
out.pass = out.checks.agentKeyFromChainMatches && out.checks.signatureVerifies && out.checks.agentOpens &&
  out.checks.amountCheck.length === 0 && out.checks.deployerCannotOpen !== false && out.checks.parentCannotOpen !== false;
fs.writeFileSync("submission/spike-s11.json", JSON.stringify(out, null, 2) + "\n");
log("S11", out.pass ? "PASS" : "FAIL", JSON.stringify(out.checks));
