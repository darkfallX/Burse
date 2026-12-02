// The judges' sandbox trust (scripts/setup-judge-trust.mjs): a live vault on Diana that the "Try"
// doors act on. Reads are live. Writes go through the agent's real path and are queued, so the agent
// account never sends two transactions at once.
import fs from "node:fs";
import { Contract, Interface, Wallet, keccak256, toUtf8Bytes, getBytes, hexlify, getAddress } from "ethers";
import { fetchMlkemPublicKey } from "@qorechain/qoreseal/network";
import * as d from "../packages/chain/diana.mjs";
import * as B from "../packages/burse/sdk.mjs";
import * as E from "../packages/envelope/index.mjs";
import { decide, observeChain } from "../agent/watch.mjs";
import * as F from "../packages/chain/float.mjs";
import { createJournal } from "../agent/journal.mjs";
import { loadTrust, liveExecutor } from "../agent/live.mjs";
import { checkPayment, invoiceKeyOf } from "../agent/policy.mjs";
import { makeDispatcher } from "../agent/tools.mjs";
import { runAgent, modelRoute, triage } from "../agent/brain.mjs";

const CONF = "submission/judge-trust.json";
// The live journal is runtime state, kept out of git in .data/. On a fresh host it starts from the
// committed evidence copy in submission/, so the hash chain continues from what was anchored on chain.
const JOURNAL = ".data/sandbox-journal.jsonl", JOURNAL_SEED = "submission/sandbox-journal.jsonl";
if (!fs.existsSync(JOURNAL) && fs.existsSync(JOURNAL_SEED)) { fs.mkdirSync(".data", { recursive: true }); fs.copyFileSync(JOURNAL_SEED, JOURNAL); }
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

export async function schoolPrepare({ amount, itemsHash }) {
  if (!init()) throw httpError(503, "The sandbox can't send transactions on this server.");
  sweep();
  const units = fusdUnits(amount);
  if (units < 10_000n || units > 50_000n) throw httpError(400, "Pick an amount from 0.01 to 0.05 fUSD.");
  // The line items stay in the browser: it seals them to the agent's ML-KEM key itself. The server
  // only sees their hash (which the school signs on chain) and, later, the sealed envelope.
  if (!/^0x[0-9a-f]{64}$/i.test(String(itemsHash))) throw httpError(400, "Missing the items hash.");
  const conf = sandboxConf();
  const v = new Contract(vaultAddr, B.ABI.vault, rpc);
  const [period] = await v.currentPeriod(0);
  const now = (await rpc.getBlock("latest")).timestamp;
  const invoice = {
    vault: vaultAddr, school: conf.school.evm, studentRef: E.studentRefOf(conf.config.child, "sandbox"), stage: 0, periodIndex: Number(period),
    amount: String(units), dueAt: now + 3600, itemsHash: String(itemsHash).toLowerCase(), nonce: String(Math.floor(Math.random() * 2 ** 48)),
  };
  const id = hexlify(crypto.getRandomValues(new Uint8Array(12)));
  pending.set(id, { invoice, createdAt: Date.now() });
  agentKem ??= await fetchMlkemPublicKey({ rest: d.REST, address: A.agent.qor });
  return {
    id, invoice, chainDigest: E.invoiceChainDigest(9800n, invoice), chainId: 9800, schoolKeySeed: conf.school.pqSeed,
    envelope: { vault: vaultAddr, from: conf.school.qor, to: [A.agent.qor], expiresAt: invoice.dueAt },
    agentKem: hexlify(agentKem), agentKemSource: "read from Diana's x/pqc KEM registry",
  };
}

/** Step 2: the browser sends the envelope it sealed and signed. The agent decides with its policy and,
 *  if the invoice is in order, pays through the vault. */
export async function schoolSubmit({ id, env: sent }) {
  const p = pending.get(String(id));
  if (!p) throw httpError(404, "That invoice expired. Start again.");
  if (p.submitted) throw httpError(409, "This invoice was already sent. Start a new one.");
  if (!sent || typeof sent !== "object" || sent.type !== "INVOICE" || !/^0x[0-9a-f]{9254}$/i.test(String(sent.sig))) throw httpError(400, "That isn't a signed invoice envelope.");
  if (E.canonical(sent.body?.invoice) !== E.canonical(p.invoice)) throw httpError(400, "The envelope's invoice isn't the one prepared.");
  if (!/^0x[0-9a-f]+$/i.test(String(sent.seal)) || String(sent.seal).length > 40_000) throw httpError(400, "The sealed part is missing or too large.");
  p.submitted = true; // one decision per invoice: a refused one can only be forced, not re-sent
  const env = sent;
  p.env = env;
  return serial(async () => {
    const trust = await loadTrust(vaultAddr, rpc);
    await trust.preload([invoiceKeyOf(env.body.invoice)]);
    const opened = E.openEnvelope(env, agentSeal);
    const now = (await rpc.getBlock("latest")).timestamp;
    const decision = checkPayment({ trust, env, opened, now });
    if (decision.decision !== "PAY") {
      journal.append({ kind: "refused", from: "sandbox school door", why: decision.reasons.join("; ") });
      p.refused = true;
      return { paid: false, decision: decision.decision, reasons: decision.reasons, opened: summarizeOpened(opened) };
    }
    const txs = [];
    const exec = liveExecutor({ agent: A.agent, vaultAddr, journal, payGas: 2_000_000n, onTx: (t) => txs.push({ what: t.what, hash: t.hash, status: t.status }) });
    const r = await exec.pay(decision, { env }, undefined);
    pending.delete(String(id));
    snapCache = { at: 0, data: null }; paidCache.at = 0; trustCache.at = 0;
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
  if (!modelRoute() || !init()) return { source: "rules", reply: ruleReply(text), allows };
  try { return await uncleModel(text, snap, allows); }
  catch (e) {
    // The model is optional. If it fails (no credit, outage, rate limit), answer with the fixed rules and say so.
    console.warn("uncle chat: model failed, using fixed rules:", e?.message?.slice(0, 200));
    return { source: "rules", modelDown: true, reply: ruleReply(text), allows };
  }
}

// loadTrust makes many sequential Diana reads (seconds, sometimes a timeout), so keep it warm:
// fresh for 30s, then served stale while one refresh runs. A payment clears it with the snapshot.
let trustCache = { at: 0, data: null, refresh: null };
async function cachedTrust() {
  const refresh = () => (trustCache.refresh ??= loadTrust(vaultAddr, rpc)
    .then((data) => { trustCache = { at: Date.now(), data, refresh: null }; return data; })
    .finally(() => { trustCache.refresh = null; }));
  if (!trustCache.data) return refresh();
  if (Date.now() - trustCache.at > 30_000) refresh().catch(() => {});
  return trustCache.data;
}
export const warmTrust = () => { if (modelRoute() && init()) cachedTrust().catch(() => {}); };

async function uncleModel(text, snap, allows) {
  const trust = await cachedTrust();
  const inbox = new Map([["uncle", { id: "uncle", from: "relative (chat)", channel: "chat", authenticated: false, text }]]);
  const ctx = { trust, executor: { pay: async () => ({ ok: false, why: "no payments from the chat door" }), enterQDay: async () => ({ ok: false }) }, inbox, now: snap.now, names: trust.names, history: [], parties: { guardian: trust.guardian, child: trust.child } };
  const dispatch = makeDispatcher(ctx);
  // The triage label runs beside the agent: advice for the screen only, never a reason to pay.
  const [run, label] = await Promise.all([
    runAgent({ dispatch, task: UNCLE_TASK(text), maxSteps: 6, effort: "medium" }),
    triage({ from: "relative (chat)", channel: "chat", authenticated: false, text }).catch(() => null),
  ]);
  const reply = ctx.outbox.filter((m) => m.to === "uncle").map((m) => m.text).join("\n\n") || run.text || "I can't help with that here.";
  journal.append({ kind: "chat", from: "relative (unauthenticated)", tools: ctx.log.map((l) => l.tool) });
  return { source: "model", model: run.model, triage: label, reply, tools: ctx.log.map((l) => ({ tool: l.tool, error: l.isError })), allows };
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
    .map((j) => ({ seq: j.seq, at: j.at, kind: j.kind, hash: j.hash, text: journalText(j) }));
}
function journalText(j) {
  if (j.kind === "chat") return `replied to an unsigned message${j.tools?.length ? ` (read ${[...new Set(j.tools)].join(", ")})` : ""}; nothing can move from a chat`;
  if (j.kind === "float-paid") return `the float paid the bookshop ${(Number(String(j.what).split(" ").pop()) / 1e6).toFixed(2)} fUSD, inside the chain's rules`;
  if (j.kind === "float-refused") return `the chain refused a float ${String(j.what).split(" ")[1]}: ${j.why}`;
  return j.why ?? j.reason ?? j.what ?? (j.amount ? `paid ${(Number(j.amount) / 1e6).toFixed(2)} fUSD` : j.kind);
}

export function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

/** Which model the chat uses, for the health check: a model id, or null for fixed rules. */
export const modelName = () => modelRoute()?.model ?? null;

// ---------- "Buy a book": the float, a QoreChain smart account (x/abstractaccount) ----------
// Amara's float gets a small amount each term from the vault. A classical "term key" that expires is
// linked to it, and every payment it makes is checked by the chain's spending rules, not by Burse:
// fUSD only, at most 0.10 fUSD a payment and 1.00 fUSD a day; the rule lists fUSD.transfer as the one
// allowed call, but on 2 Dec Diana let an fUSD.approve through, so the door no longer
// offers "approve" as a refusal. The agent relays the term key's
// signed call with MsgExecuteEVM and pays the gas.
const BOOKSHOP = getAddress("0x00000000000000000000000000000000b00c5e11"); // a demo bookshop
let termKey = null; // { wallet, expiry, hash }
export async function floatBuy({ amount, kind = "transfer" }) {
  if (!init()) throw httpError(503, "The sandbox can't send transactions on this server.");
  const conf = sandboxConf();
  if (!conf.float || !process.env.JUDGE_FLOAT_MNEMONIC) throw httpError(503, "This sandbox has no float.");
  const units = fusdUnits(amount);
  if (units < 10_000n || units > 500_000n) throw httpError(400, "Pick an amount from 0.01 to 0.50 fUSD.");
  if (!["transfer", "approve"].includes(kind)) throw httpError(400, "Unknown call.");
  const owner = d.account(process.env.JUDGE_FLOAT_MNEMONIC);
  return serial(async () => {
    const txs = [];
    const v = new Contract(vaultAddr, B.ABI.vault, rpc);
    const now = (await rpc.getBlock("latest")).timestamp;
    // 1. This term's key: linked by the float's owner, expiring in 30 minutes (a term, in this sandbox).
    if (!termKey || termKey.expiry - now < 120) {
      const wallet = Wallet.createRandom(), expiry = now + 1800;
      const proof = await wallet.signMessage(F.linkText(owner.qor, wallet.address));
      const r = await d.nativeTx(owner, [F.registerTermKeyMsg({ account: owner.qor, termKey: wallet.address, expiry, label: "sandbox term key", proof })], { gas: 500000n });
      termKey = { wallet, expiry, hash: r.txhash };
      txs.push({ what: "the float's owner links a term key that expires in 30 minutes (MsgRegisterAuthenticator)", hash: r.txhash });
    }
    // 2. The vault tops up the float once per term (the vault checks floatDone; the chain checks the window).
    const term = await v.termIndex();
    // After the classical sunset the vault stops topping up for good (by design); the float spends what it holds.
    if (now < Number(await v.classicalSunset()) && !(await v.floatDone(term))) {
      const w = await d.openWindow(A.agent, { targets: [vaultAddr], maxTxs: 1, blocks: 200, maxValue: await d.windowBudget([600_000n]) });
      const { hash, receipt } = await d.evmTx(A.agent, { to: vaultAddr, data: B.iface.vault.encodeFunctionData("topUpFloat", [term]), gasLimit: 600_000n });
      txs.push({ what: "agent: MsgOpenEVMWindow (this vault only, 1 transaction)", hash: w.txhash }, { what: `vault.topUpFloat: this term's ${Number(conf.float.perTerm) / 1e6} fUSD to the float`, hash, status: receipt.status });
    }
    // 3. The term key signs the call; the agent relays it; QoreChain's spending rules decide.
    const call = kind === "approve" ? APPROVE.encodeFunctionData("approve", [BOOKSHOP, units]) : B.iface.erc20.encodeFunctionData("transfer", [BOOKSHOP, units]);
    const { nonce = "0" } = await d.read("authNonce", owner.qor + "/" + F.hex20(termKey.wallet.address));
    const digest = F.evmDigest({ account: owner.qor, termKey: termKey.wallet.address, to: d.FUSD, data: call, nonce: BigInt(nonce) });
    const signature = await termKey.wallet.signMessage(getBytes(digest));
    let ok = false, why = "", hash;
    try {
      const r = await d.nativeTx(A.agent, [F.executeEvmMsg({ relayer: A.agent.qor, account: owner.qor, termKey: termKey.wallet.address, signature, to: d.FUSD, data: call, nonce: BigInt(nonce) })], { gas: F.RELAY_GAS });
      hash = r.txhash; why = F.executionFailure(r) ?? ""; ok = !why;
    } catch (e) {
      // Only the chain's own answer counts as a refusal: a tx that landed and failed, with its reason.
      // Anything else (Diana's endpoints not answering) is not a refusal and must not be shown as one.
      const failedTx = /^Native tx (\w+) failed: /.exec(e.message);
      if (!failedTx) {
        throw httpError(502, "Diana's testnet didn't answer in time, so nothing was confirmed. Try again in a minute.");
      }
      hash = failedTx[1]; why = e.message.slice(failedTx[0].length).slice(0, 300);
    }
    txs.push({ what: kind === "approve" ? "the term key tries fUSD.approve (a call the rules don't list)" : `the term key pays the bookshop ${(Number(units) / 1e6).toFixed(2)} fUSD`, hash, refused: !ok });
    journal.append({ kind: ok ? "float-paid" : "float-refused", what: `float ${kind} ${units}`, why: why || undefined });
    limitsCache.at = 0;
    return { ok, why, amount: String(units), kind, txs, rules: { perTx: conf.float.perTx, daily: conf.float.daily } };
  });
}
const APPROVE = new Interface(["function approve(address,uint256)"]);

// ---------- Live limits: what QoreChain itself enforces on this trust, read from Diana ----------
let limitsCache = { at: 0, data: null, refresh: null };
export async function limits() {
  const conf = sandboxConf();
  if (!conf?.vault) return { ready: false, why: "The sandbox trust has not been set up on this server." };
  if (!init()) return { ready: false, why: "This copy of Burse runs without the sandbox's keys, so it can't read the agent's live limits. The saved runs still show every step." };
  const age = Date.now() - limitsCache.at;
  if (limitsCache.data && age < 20_000) return limitsCache.data;
  const go = () => (limitsCache.refresh ??= readLimits(conf).finally(() => (limitsCache.refresh = null)));
  if (limitsCache.data && age < 180_000) { go().catch(() => {}); return limitsCache.data; }
  return go();
}
async function readLimits(conf) {
  const v = new Contract(vaultAddr, B.ABI.vault, rpc);
  const fusd = new Contract(d.FUSD, B.ABI.erc20, rpc);
  const floatQor = conf.float ? d.qorAddress(conf.float.evm) : null;
  const [snap, win, key, kem, rules, auths, floatBal, term] = await Promise.all([
    snapshot(), d.windowOf(A.agent), d.read("key", A.agent.qor).catch(() => ({})), d.read("kem", A.agent.qor).catch(() => ({})),
    floatQor ? d.read("rules", floatQor).catch(() => ({})) : {}, floatQor ? d.read("authenticators", floatQor).catch(() => ({})) : {},
    conf.float ? fusd.balanceOf(conf.float.evm) : 0n, v.termIndex(),
  ]);
  const floatDone = conf.float ? await v.floatDone(term) : false;
  const rule = rules.rules?.[0], lim = rule?.denom_limits?.[0];
  const data = {
    ready: true, at: Date.now(),
    window: {
      agent: A.agent.evm, live: Boolean(win.live), maxTxs: win.max_txs, usedTxs: win.used_txs, targets: win.allowed_targets ?? [],
      blocksLeft: win.remaining_blocks, openedHeight: win.opened_height, expiryHeight: win.expiry_height, maxValue: win.max_value, usedValue: win.used_value,
    },
    vault: { address: vaultAddr, capPerTerm: snap.cap, spentThisTerm: snap.spent, period: snap.period, balance: snap.balance },
    float: conf.float ? {
      address: conf.float.evm, qor: floatQor, balance: String(floatBal), perTerm: conf.float.perTerm, toppedUpThisTerm: floatDone,
      perTx: lim?.per_tx_limit ?? null, daily: lim?.daily_limit ?? null, calls: rule?.allowed_evm_calls ?? [], enabled: Boolean(rule?.enabled),
      termKeys: (auths.authenticators ?? []).length,
    } : null,
    keys: {
      agentPq: key.account ? { algorithm: key.account.algorithm_name, type: key.account.key_type, bytes: Math.round(key.account.public_key.length * 3 / 4) } : null,
      agentKem: kem.key ? { algorithm: kem.key.algorithm_name, bytes: Math.round(kem.key.public_key.length * 3 / 4) } : null,
    },
  };
  limitsCache = { at: Date.now(), data, refresh: null };
  return data;
}

// ---------- The full journal, for checking every signature in the browser ----------
// The public key comes from Diana (x/pqc's registry for the agent's account), not from this server.
let agentKeyCache = null;
export async function journalFull({ which = "sandbox" } = {}) {
  const file = which === "life" ? "submission/demo-life-journal.jsonl" : JOURNAL;
  if (!fs.existsSync(file)) throw httpError(404, "No journal on this server yet.");
  const entries = fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  if (entries.length > 600) throw httpError(413, "This journal is too long to check in a browser.");
  const agentQor = d.account(process.env.AGENT_MNEMONIC ?? "").qor;
  if (!agentKeyCache) {
    const k = await d.read("key", agentQor);
    if (!k.account?.public_key) throw httpError(502, "Couldn't read the agent's key from Diana. Try again.");
    agentKeyCache = { hex: hexlify(Uint8Array.from(atob(k.account.public_key), (c) => c.charCodeAt(0))), algorithm: k.account.algorithm_name, height: k.account.created_at_height };
  }
  return { which, entries, agent: agentQor, key: agentKeyCache.hex, keyAlgorithm: agentKeyCache.algorithm, keySource: `${d.REST}/qorechain/pqc/v1/account/${agentQor}` };
}

// ---------- The watcher, live: what the agent sees on Diana right now and what it would do ----------
// Read-only in the sandbox, so every judge finds the doors open. In Amara's 18-year run the same
// decide() acted: it entered the classical sunset, revoked the term key and handled the Sunset 2 drill.
let watchCache = { at: 0, data: null };
// All of Diana's governance proposals, crawled 20 at a time in the background (a page takes ~6 s),
// then only the newest page every five minutes.
const gov = { list: new Map(), crawled: false, at: 0, busy: null, error: null };
export function crawlGov() {
  return (gov.busy ??= (async () => {
    let key = "", pages = 0;
    do {
      const r = await d.read("gov", `?pagination.limit=20&pagination.reverse=true${key ? "&pagination.key=" + encodeURIComponent(key) : ""}`);
      for (const p of r.proposals ?? []) gov.list.set(p.id, p);
      key = r.pagination?.next_key;
      pages++;
    } while (key && !gov.crawled && pages < 30);
    gov.crawled = true; gov.at = Date.now(); gov.error = null;
  })().catch((e) => { gov.error = e.message; gov.at = Date.now(); }).finally(() => (gov.busy = null)));
}
export async function watchTick() {
  const conf = sandboxConf();
  if (!conf?.vault) return { ready: false, why: "The sandbox trust has not been set up on this server." };
  if (!init()) return { ready: false, why: "This copy of Burse runs without the sandbox's keys, so it can't read the agent's live limits. The saved runs still show every step." };
  if (Date.now() - gov.at > 300_000) crawlGov();
  if (watchCache.data && Date.now() - watchCache.at < 30_000) return watchCache.data;
  const v = new Contract(vaultAddr, B.ABI.vault, rpc);
  const [mode, sunset, term, block, seen] = await Promise.all([
    v.mode(), v.classicalSunset(), v.termIndex(), rpc.getBlock("latest"), observeChain({ floatQor: conf.float?.qor, proposals: [...gov.list.values()] }),
  ]);
  const m = Number(mode), now = block.timestamp;
  const snap = {
    now, classicalSunset: Number(sunset), term: Number(term), qdayMargin: 60,
    mode: { closed: Boolean(m & (B.MODE.RELEASED | B.MODE.RETIRED | B.MODE.MIGRATED)), qday: Boolean(m & B.MODE.QDAY), classicalSunset: Boolean(m & B.MODE.CLASSICAL_SUNSET) },
    termKeys: seen.termKeys.map((k) => ({ pubkey_hex: k.pubkey_hex, revoked: Boolean(k.revoked) })),
    proposals: seen.proposals, parties: [{ role: conf.school?.name ?? "school", migrated: false }],
    journal: { count: 0, anchoredCount: 0, anchoredTerm: Number(term) }, // the sandbox doesn't anchor; the life run does
  };
  const actions = decide(snap);
  watchCache = {
    at: Date.now(),
    data: {
      ready: true, readAt: new Date().toISOString(), height: block.number, now,
      sunset: { at: Number(sunset), secondsLeft: Number(sunset) - now, entered: snap.mode.classicalSunset },
      mode: { qday: snap.mode.qday, closed: snap.mode.closed },
      govError: !gov.crawled ? (gov.error ? "governance read failed" : "still reading governance") : undefined,
      proposalsRead: gov.list.size,
      proposals: seen.proposals.map((p) => ({ id: p.id, status: p.status.replace("PROPOSAL_STATUS_", "").toLowerCase(), types: p.types.map((t) => t.split(".").pop()) })),
      termKeys: snap.termKeys.length,
      actions: actions.map((a) => ({ kind: a.kind, why: a.why })),
    },
  };
  return watchCache.data;
}
