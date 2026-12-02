// The agent against Diana: a snapshot of the vault for the policy (read fresh before every run;
// the chain stays the truth), and an executor that pays inside the agent's own scoped EVM window
// (target = this vault only, one transaction, value = fees only), with the agent's ML-DSA-87
// decision signature over (invoice key, journal head), so every payment anchors the journal.
import { Contract, Interface, getAddress } from "ethers";
import * as d from "../packages/chain/diana.mjs";
import * as B from "../packages/burse/sdk.mjs";

const KS = new Interface(["function pqcKeyStatus(address) view returns (bool active, uint8 alg, bytes key, bool proven)"]);
const PQC_KEY_STATUS = "0x0000000000000000000000000000000000000a02";

async function pqKey(rpc, account) {
  const r = KS.decodeFunctionResult("pqcKeyStatus", await rpc.call({ to: PQC_KEY_STATUS, data: KS.encodeFunctionData("pqcKeyStatus", [account]) }));
  return r.active ? r.key : undefined;
}

/** Read everything the policy needs, once. Returns the same shape as agent/sim.mjs's trust. */
export async function loadTrust(vaultAddr, rpc = d.provider()) {
  const v = new Contract(vaultAddr, B.ABI.vault, rpc);
  const registry = new Contract(await v.registry(), B.ABI.registry, rpc);
  const [mode, paused, guardian, child, insts, bal, stageCount] = await Promise.all([v.mode(), v.isPaused(), v.guardian(), v.child(), v.institutions(), v.balance(), v.stageCount()]);
  const institutions = {}, keys = {}, names = new Map();
  for (const a of insts) {
    const [l, active, payout, info] = await Promise.all([v.listings(a), v.isActiveInstitution(a), registry.payoutOf(a), registry.institutionOf(a).catch(() => null)]);
    institutions[a.toLowerCase()] = { listed: l.listed, active, payout, kind: Number(info?.kind ?? 0) };
    keys[a.toLowerCase()] = await pqKey(rpc, a);
    if (info?.name) names.set(getAddress(a), info.name);
  }
  keys[guardian.toLowerCase()] = await pqKey(rpc, guardian);
  const periods = [], caps = [], spent = new Map(), paidCache = new Map();
  for (let s = 0; s < Number(stageCount); s++) {
    const [p, started] = await v.currentPeriod(s);
    const st = await v.stage(s);
    periods.push({ p: Number(p), started });
    caps.push(BigInt(st.capPerPeriod));
    for (const q of [Number(p), Number(p) - 1]) if (q >= 0) spent.set(`${s}:${q}`, BigInt(await v.spentOf(s, q)));
  }
  const m = Number(mode);
  return {
    vault: getAddress(vaultAddr), chainId: d.CHAIN_ID, evmChainId: d.EVM_CHAIN_ID, guardian,
    mode: { qday: (m & B.MODE.QDAY) !== 0, paused, closed: (m & (B.MODE.RELEASED | B.MODE.MIGRATED)) !== 0, raw: m },
    institution: (a) => institutions[String(a).toLowerCase()],
    keyOf: (a) => keys[String(a).toLowerCase()],
    capLeft: (s, p) => (caps[s] ?? 0n) - (spent.get(`${s}:${p}`) ?? 0n),
    isPaid: (k) => paidCache.get(k) ?? false,
    periodPayable: (s, p) => Boolean(periods[s]?.started) && (p === periods[s].p || p + 1 === periods[s].p),
    schools: () => insts.map((a) => getAddress(a)),
    capSummary: () => Object.fromEntries(caps.map((c, s) => [`stage${s}`, String(c - (spent.get(`${s}:${periods[s].p}`) ?? 0n))])),
    balance: () => String(bal),
    names, child,
    /** Pre-load isPaid for the invoices in an inbox (the policy's check is synchronous). */
    async preload(keysToCheck) {
      for (const k of keysToCheck) paidCache.set(k, await v.isPaid(k));
    },
  };
}

/** Executor: pays through the vault inside a scoped window, journaling first. */
export function liveExecutor({ agent, vaultAddr, journal, onTx = () => {}, granter = () => "", payGas = 3_500_000n }) {
  const send = async (what, data, gasLimit) => {
    const opts = { targets: [vaultAddr], maxTxs: 1, blocks: 200, maxValue: await d.windowBudget([gasLimit]) };
    // The guardian's fee grant pays the window's fee when there is one; if it is spent or expired, the agent pays.
    const g = granter();
    const w = g ? await d.openWindow(agent, { ...opts, granter: g }).catch(() => d.openWindow(agent, opts)) : await d.openWindow(agent, opts);
    onTx({ what: "agent: MsgOpenEVMWindow (target = this vault, 1 tx)", hash: w.txhash });
    const { hash, receipt } = await d.evmTx(agent, { to: vaultAddr, data, gasLimit });
    onTx({ what, hash, status: receipt.status });
    return { ok: receipt.status === 1, tx: hash, why: receipt.status === 1 ? undefined : "reverted on chain" };
  };
  return {
    async pay(decision, item, approval) {
      const inv = item.env.body.invoice;
      const tuple = { ...inv, amount: BigInt(inv.amount), nonce: BigInt(inv.nonce) };
      const entry = journal.append({ kind: "payment", invoiceKey: decision.invoiceKey, school: inv.school, amount: String(inv.amount), approved: Boolean(approval), envelope: item.env.sig?.slice(0, 18) });
      const root = entry.hash;
      const agentSig = B.pqSignDigest(agent, B.decisionDigest(d.EVM_CHAIN_ID, vaultAddr, decision.invoiceKey, root));
      const data = approval
        ? B.iface.vault.encodeFunctionData("payWithApproval", [B.invoiceTuple(tuple), item.env.body.chainSig, BigInt(approval.body.maxAmount), approval.body.deadline, approval.body.chainSig, root, agentSig])
        : B.iface.vault.encodeFunctionData("payInvoice", [B.invoiceTuple(tuple), item.env.body.chainSig, root, agentSig]);
      return send(`${approval ? "payWithApproval" : "payInvoice"} ${inv.amount} to ${inv.school} (school${approval ? ", guardian" : ""} + agent ML-DSA-87 checked on chain)`, data, payGas);
    },
    async enterQDay(reason) {
      journal.append({ kind: "qday", reason });
      return send("enterQDay (agent: only removes powers)", B.iface.vault.encodeFunctionData("enterQDay", [1, 0, "0x"]), 600_000n);
    },
  };
}
