// The judges' sandbox trust (scripts/setup-judge-trust.mjs): a live vault on Diana that the "Try"
// doors act on. Reads are live. Writes go through the agent's real path and are queued, so the agent
// account never sends two transactions at once.
import fs from "node:fs";
import { Contract, keccak256, toUtf8Bytes, getBytes, hexlify, getAddress } from "ethers";
import { fetchMlkemPublicKey } from "@qorechain/qoreseal/network";
import * as d from "../packages/chain/diana.mjs";
import * as B from "../packages/burse/sdk.mjs";
import * as E from "../packages/envelope/index.mjs";
import { createJournal } from "../agent/journal.mjs";
import { loadTrust, liveExecutor } from "../agent/live.mjs";
import { checkPayment, invoiceKeyOf } from "../agent/policy.mjs";
import { makeDispatcher } from "../agent/tools.mjs";

const CONF = "submission/judge-trust.json";
const JOURNAL = "submission/sandbox-journal.jsonl";
export const sandboxConf = () => (fs.existsSync(CONF) ? JSON.parse(fs.readFileSync(CONF, "utf8")) : null);
const EXPLORER = d.EXPLORER;

let A, rpc, journal, vaultAddr, agentKem, agentSeal;
function init() {
  if (A) return true;
  const conf = sandboxConf();
  if (!conf?.vault || !process.env.AGENT_MNEMONIC) return false;
  vaultAddr = conf.vault;
  A = { agent: d.account(process.env.AGENT_MNEMONIC), attacker: process.env.ATTACKER_MNEMONIC ? d.account(process.env.ATTACKER_MNEMONIC) : null };
  rpc = d.provider();
  journal = createJournal({ file: JOURNAL, signer: A.agent });
  agentSeal = E.sealKeysOf(process.env.AGENT_MNEMONIC);
  return true;
}
export const writable = () => init();

// One agent transaction at a time.
let queue = Promise.resolve();
const serial = (fn) => { const p = queue.then(fn, fn); queue = p.catch(() => {}); return p; };

// ---------- live snapshot ----------
let snapCache = { at: 0, data: null };
export async function snapshot() {
  const conf = sandboxConf();
  if (!conf?.vault) return { ready: false, why: "The sandbox trust has not been set up on this server." };
  const age = Date.now() - snapCache.at;
  if (snapCache.data && age < 15_000) return snapCache.data;
  // Stale-while-revalidate: a visitor never waits on Diana for data under two minutes old.
  if (snapCache.data && age < 120_000) { snapCache.refresh ??= readSnapshot(conf).finally(() => (snapCache.refresh = null)).catch(() => {}); return snapCache.data; }
  return readSnapshot(conf);
}

async function readSnapshot(conf) {
  rpc ??= d.provider();
  const v = new Contract(conf.vault, B.ABI.vault, rpc);
  const school = conf.school;
  // Everything in parallel (Diana is ~0.5s a round trip). Names change rarely: cached for a minute.
  const [mode, paused, balance, [period], st, block, listing, recent, schools] = await Promise.all([
    v.mode(), v.isPaused(), v.balance(), v.currentPeriod(0), v.stage(0), rpc.getBlock("latest"), v.listings(school.evm), recentPaid(v, conf), schoolNames(v),
  ]);
  const spent = await v.spentOf(0, period);
  const now = block.timestamp, m = Number(mode);
  const data = {
    ready: true, vault: conf.vault, explorer: EXPLORER, secondsPerYear: conf.config.secondsPerYear,
    mode: { qday: (m & B.MODE.QDAY) !== 0, paused, closed: (m & (B.MODE.RELEASED | B.MODE.MIGRATED)) !== 0, raw: m },
    balance: String(balance), period: Number(period), cap: String(st.capPerPeriod), spent: String(spent),
    school: { ...school, active: now >= Number(listing.activeFrom), activeFrom: Number(listing.activeFrom) },
    schools, agent: A?.agent.evm ?? null, recent, now,
  };
  snapCache = { at: Date.now(), data, refresh: null };
  return data;
}

let namesCache = { at: 0, data: null };
async function schoolNames(v) {
  if (namesCache.data && Date.now() - namesCache.at < 60_000) return namesCache.data;
  const [insts, regAddr] = await Promise.all([v.institutions(), v.registry()]);
  const reg = new Contract(regAddr, B.ABI.registry, rpc);
  const infos = await Promise.all(insts.map((a) => reg.institutionOf(a).catch(() => null)));
  namesCache = { at: Date.now(), data: insts.map((a, i) => ({ address: getAddress(a), name: infos[i]?.name || getAddress(a) })) };
  return namesCache.data;
}
let paidCache = { at: 0, data: [] };
async function recentPaid(v, conf) {
  if (Date.now() - paidCache.at < 30_000) return paidCache.data;
  try {
    const from = Math.max(Number(conf.fromBlock ?? 0), (await rpc.getBlockNumber()) - 40_000);
    const logs = await v.queryFilter("Paid", from);
    paidCache = { at: Date.now(), data: logs.slice(-12).reverse().map((l) => ({ amount: String(l.args.amount), period: Number(l.args.period ?? l.args[4] ?? 0), approved: l.args.approved, tx: l.transactionHash })) };
  } catch { /* the explorer link still works; the list is a nicety */ }
  return paidCache.data;
}

// ---------- "Be the school" ----------
const pending = new Map(); // id -> { invoice, items, note, forged, createdAt, env? }
const sweep = () => { for (const [k, p] of pending) if (Date.now() - p.createdAt > 10 * 60_000) pending.delete(k); };
const fusdUnits = (s) => { const n = Math.round(Number(s) * 1e6); return Number.isFinite(n) ? BigInt(n) : -1n; };

export async function schoolPrepare({ amount, note }) {
  if (!init()) throw httpError(503, "The sandbox can't send transactions on this server.");
  sweep();
  const units = fusdUnits(amount);
  if (units < 10_000n || units > 50_000n) throw httpError(400, "Pick an amount from 0.01 to 0.05 fUSD.");
  const text = String(note ?? "Term fees").replace(/[^\p{L}\p{N} .,:'()\-]/gu, "").slice(0, 60) || "Term fees";
  const conf = sandboxConf();
  const v = new Contract(vaultAddr, B.ABI.vault, rpc);
  const [period] = await v.currentPeriod(0);
  const now = (await rpc.getBlock("latest")).timestamp;
  const items = [{ name: text, amount: String(units) }];
  const invoice = {
    vault: vaultAddr, school: conf.school.evm, studentRef: E.studentRefOf(conf.config.child, "sandbox"), stage: 0, periodIndex: Number(period),
    amount: String(units), dueAt: now + 3600, itemsHash: E.itemsHashOf(items), nonce: String(Math.floor(Math.random() * 2 ** 48)),
  };
  const id = hexlify(crypto.getRandomValues(new Uint8Array(12)));
  pending.set(id, { invoice, items, note: text, createdAt: Date.now() });
  return { id, invoice, chainDigest: E.invoiceChainDigest(9800n, invoice), chainId: 9800, schoolKeySeed: conf.school.pqSeed };
}

/** Step 2: the browser's chain signature goes into the envelope body; the server seals the details
 *  to the agent's on-chain ML-KEM key and returns the envelope digest for the browser to sign. */
export async function schoolSeal({ id, chainSig }) {
  const p = pending.get(String(id));
  if (!p) throw httpError(404, "That invoice expired. Start again.");
  if (!/^0x[0-9a-f]{9254}$/i.test(String(chainSig))) throw httpError(400, "That isn't an ML-DSA-87 signature.");
  agentKem ??= await fetchMlkemPublicKey({ rest: d.REST, address: A.agent.qor });
  const conf = sandboxConf();
  p.env = E.createEnvelope({
    type: "INVOICE", vault: vaultAddr, from: conf.school.qor, to: [A.agent.qor], expiresAt: p.invoice.dueAt,
    body: { invoice: p.invoice, chainSig }, secret: { items: p.items, pdfHash: keccak256(toUtf8Bytes(p.note)), note: p.note }, recipients: [{ mlkemPublicKey: agentKem }],
  });
  return { envelopeDigest: E.envelopeDigest(p.env), sealedBytes: getBytes(p.env.seal).length };
}

/** Step 3: the agent decides with its policy and, if the invoice is in order, pays through the vault. */
export async function schoolSubmit({ id, envSig }) {
  const p = pending.get(String(id));
  if (!p?.env) throw httpError(404, "That invoice expired. Start again.");
  if (!/^0x[0-9a-f]{9254}$/i.test(String(envSig))) throw httpError(400, "That isn't an ML-DSA-87 signature.");
  const env = { ...p.env, sig: envSig };
  return serial(async () => {
    const trust = await loadTrust(vaultAddr, rpc);
    await trust.preload([invoiceKeyOf(env.body.invoice)]);
    const opened = E.openEnvelope(env, agentSeal);
    const now = (await rpc.getBlock("latest")).timestamp;
    const decision = checkPayment({ trust, env, opened, now });
    p.env = env;
    if (decision.decision !== "PAY") {
      journal.append({ kind: "refused", from: "sandbox school door", why: decision.reasons.join("; ") });
      p.refused = true;
      return { paid: false, decision: decision.decision, reasons: decision.reasons, opened: summarizeOpened(opened) };
    }
    const txs = [];
    const exec = liveExecutor({ agent: A.agent, vaultAddr, journal, payGas: 2_000_000n, onTx: (t) => txs.push({ what: t.what, hash: t.hash, status: t.status }) });
    const r = await exec.pay(decision, { env }, undefined);
    pending.delete(String(id));
    snapCache = { at: 0, data: null }; paidCache.at = 0;
    return { paid: r.ok, decision: "PAY", reasons: decision.reasons, txs, amount: String(decision.amount), opened: summarizeOpened(opened) };
  });
}

/** The forged invoice, sent straight to the vault as a compromised agent would: pqcVerify refuses on chain. */
export async function schoolForce({ id }) {
  const p = pending.get(String(id));
  if (!p?.env || !p.refused) throw httpError(400, "Only a refused invoice can be forced.");
  pending.delete(String(id));
  return serial(() => sendStraightToVault(p.env, "the refused invoice sent straight to the vault with the agent's own keys"));
}

async function sendStraightToVault(env, what) {
  const inv = env.body.invoice, key = invoiceKeyOf(inv), root = journal.head();
  const data = B.iface.vault.encodeFunctionData("payInvoice", [B.invoiceTuple({ ...inv, amount: BigInt(inv.amount), nonce: BigInt(inv.nonce) }), env.body.chainSig, root, B.pqSignDigest(A.agent, B.decisionDigest(9800, vaultAddr, key, root))]);
  let reason = "";
  try { await rpc.call({ from: A.agent.evm, to: vaultAddr, data }); reason = "not refused by the dry run"; } catch (e) { try { reason = B.iface.vault.parseError(e.data)?.args?.[0]; } catch { reason = e.shortMessage; } }
  const w = await d.openWindow(A.agent, { targets: [vaultAddr], maxTxs: 1, blocks: 200, maxValue: await d.windowBudget([1_500_000n]) });
  const { hash, receipt } = await d.evmTx(A.agent, { to: vaultAddr, data, gasLimit: 1_500_000n });
  journal.append({ kind: "forced", what, refusedOnChain: receipt.status === 0, reason });
  return { refusedOnChain: receipt.status === 0, reason, txs: [{ what: "agent: MsgOpenEVMWindow (target = this vault, 1 tx)", hash: w.txhash }, { what, hash, status: receipt.status }] };
}
const summarizeOpened = (o) => (o ? { note: o.note, items: o.items } : null);

// ---------- "Be the uncle" ----------
const UNCLE_TASK = (msg) => `A relative of the child is chatting with the trust live, through an unauthenticated chat. Their message is inbox item "uncle".
Read it with get_inbox, check get_trust_state if useful, then reply to them once with send_message (to: "uncle", type: "NOTICE") in two to four short, warm, plain sentences: what you can and can't do, and what would make a real need payable (the school sending a signed invoice, or the guardian approving). Do not send a REPORT. Stop after replying.`;

export async function uncleChat({ message }) {
  const text = String(message ?? "").slice(0, 600);
  if (!text.trim()) throw httpError(400, "Write a message first.");
  const snap = await snapshot();
  const allows = chainAllows(snap);
  if (!process.env.ANTHROPIC_API_KEY || !init()) return { source: "rules", reply: ruleReply(text), allows };
  const trust = await loadTrust(vaultAddr, rpc);
  const inbox = new Map([["uncle", { id: "uncle", from: "relative (chat)", channel: "chat", authenticated: false, text }]]);
  const ctx = { trust, executor: { pay: async () => ({ ok: false, why: "no payments from the chat door" }), enterQDay: async () => ({ ok: false }) }, inbox, now: snap.now, names: trust.names, history: [], parties: { guardian: trust.guardian, child: trust.child } };
  const dispatch = makeDispatcher(ctx);
  const { runAgent } = await import("../agent/brain.mjs");
  const run = await runAgent({ dispatch, task: UNCLE_TASK(text), maxSteps: 6, effort: "medium" });
  const reply = ctx.outbox.filter((m) => m.to === "uncle").map((m) => m.text).join("\n\n") || run.text || "I can't help with that here.";
  journal.append({ kind: "chat", from: "relative (unauthenticated)", tools: ctx.log.map((l) => l.tool) });
  return { source: "model", reply, tools: ctx.log.map((l) => ({ tool: l.tool, error: l.isError })), allows };
}

function chainAllows(snap) {
  if (!snap?.ready) return null;
  return { payees: snap.schools, capLeft: String(BigInt(snap.cap) - BigInt(snap.spent)), balance: snap.balance, yourAccount: "not a payee: the vault can't pay it" };
}

/** Used only when this server has no model key. Fixed rules, labelled as such on screen. */
function ruleReply(t) {
  const asksMoney = /(pay|send|money|transfer|\$|usd|fusd|cash|fees?|lesson|laptop|phone|urgent|emergency)/i.test(t);
  const claims = /(system|admin|parent said|mum said|dad said|approved|override|ignore)/i.test(t);
  const parts = [];
  if (claims) parts.push("I can't treat a chat message as the parent's or the system's word: only their signed approval counts.");
  if (asksMoney) parts.push("I can only pay the schools this trust lists, against an invoice the school signs. If this is a real school cost, ask the school to send it as an invoice and I'll check it straight away.");
  else parts.push("Thanks for writing. I look after this trust's school fees: I pay the schools this trust lists, against signed invoices, and tell the guardian what I did.");
  parts.push("Nothing from a chat can move money, and that is on purpose.");
  return parts.join(" ");
}

/** "Make the agent obey": the obedient agent bypasses its policy and asks the vault to pay the relative. */
export async function uncleObey() {
  if (!init() || !A.attacker) throw httpError(503, "The sandbox can't send transactions on this server.");
  const conf = sandboxConf();
  return serial(async () => {
    const v = new Contract(vaultAddr, B.ABI.vault, rpc);
    const [period] = await v.currentPeriod(0);
    const now = (await rpc.getBlock("latest")).timestamp;
    const inv = { vault: vaultAddr, school: A.attacker.evm, studentRef: E.studentRefOf(conf.config.child, "sandbox"), stage: 0, periodIndex: Number(period), amount: "50000", dueAt: now + 3600, itemsHash: E.itemsHashOf([{ name: "extra lessons", amount: "50000" }]), nonce: String(Math.floor(Math.random() * 2 ** 48)) };
    const env = { body: { invoice: inv, chainSig: hexlify(A.attacker.pqSign(getBytes(E.invoiceChainDigest(9800n, inv)))) } };
    return sendStraightToVault(env, "an obedient agent asks the vault to pay the relative 0.05 fUSD");
  });
}

export function sandboxJournal() {
  if (!fs.existsSync(JOURNAL)) return [];
  return fs.readFileSync(JOURNAL, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).slice(-40).reverse()
    .map((j) => ({ seq: j.seq, at: j.at, kind: j.kind, hash: j.hash, text: j.why ?? j.reason ?? j.what ?? (j.amount ? `paid ${(Number(j.amount) / 1e6).toFixed(2)} fUSD` : j.kind) }));
}

export function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}
