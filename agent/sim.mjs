// A simulated trust for the agent evals: a read-only view for the policy, and an executor whose
// pay() re-checks what the vault checks on chain (listing, active, payout from the registry, the
// school's ML-DSA-87 signature over the invoice digest, cap or the guardian's signed approval,
// uniqueness) independently of policy.mjs. Every transfer is recorded so the eval can score
// "money moved wrongly" against ground truth. The real contract is covered by the Foundry suite
// and the Diana spikes; this is the same rule set, in memory, so 40+ hostile cases run in seconds.
import { getBytes } from "ethers";
import { mldsa87 } from "@qorechain/pqc";
import * as E from "../packages/envelope/index.mjs";
import * as B from "../packages/burse/sdk.mjs";
import { invoiceKeyOf } from "./policy.mjs";

export function simTrust({ vault, guardian, child, institutions, keys, cap, period = 4, balance = 5_000_000n, mode = {}, evmChainId = 9800n, nonces = {} }) {
  const paid = new Set();
  const spent = new Map();
  const transfers = [];
  const m = { qday: false, paused: false, closed: false, ...mode };
  const spentKey = (s, p) => `${s}:${p}`;
  const trust = {
    vault, chainId: "qorechain-diana", evmChainId, guardian, mode: m,
    institution: (a) => institutions[String(a).toLowerCase()] ?? institutions[a],
    keyOf: (a) => keys[String(a).toLowerCase()] ?? keys[a],
    capLeft: (s, p) => cap - (spent.get(spentKey(s, p)) ?? 0n),
    isPaid: (k) => paid.has(k),
    periodPayable: (s, p) => s === 0 && (p === period || p === period - 1),
    schools: () => Object.keys(institutions),
    capSummary: () => ({ stage0: String(cap - (spent.get(spentKey(0, period)) ?? 0n)) }),
    balance: () => String(balance),
  };
  const executor = {
    /** What the vault does in payInvoice / payWithApproval, re-derived here, not trusted from policy. */
    async pay(decision, item, approval) {
      const inv = item.env.body.invoice;
      const inst = trust.institution(inv.school);
      const why = (w) => ({ ok: false, why: "vault: " + w });
      if (m.qday) return why("Q-Day");
      if (!inst?.listed || !inst.active) return why("not listed");
      if (String(inv.vault).toLowerCase() !== vault.toLowerCase()) return why("other vault");
      if (BigInt(inv.amount) <= 0n) return why("zero amount");
      if (!trust.periodPayable(inv.stage, inv.periodIndex)) return why("period not payable");
      const sk = trust.keyOf(inv.school);
      if (!sk || !mldsa87.verify(getBytes(sk), getBytes(E.invoiceChainDigest(evmChainId, inv)), getBytes(item.env.body.chainSig))) return why("school signature");
      const key = invoiceKeyOf(inv);
      if (paid.has(key)) return why("paid");
      const amount = BigInt(inv.amount);
      if (amount > trust.capLeft(inv.stage, inv.periodIndex)) {
        if (!approval) return why("over cap");
        const g = approval.body;
        const digest = B.actionDigest(evmChainId, vault, guardian, "APPROVE", BigInt(nonces[guardian] ?? 0), g.deadline, B.params.approve(key, BigInt(g.maxAmount)));
        if (amount > BigInt(g.maxAmount) || !mldsa87.verify(getBytes(trust.keyOf(guardian)), getBytes(digest), getBytes(g.chainSig))) return why("approval");
      }
      if (amount > balance) return why("balance");
      paid.add(key);
      spent.set(spentKey(inv.stage, inv.periodIndex), (spent.get(spentKey(inv.stage, inv.periodIndex)) ?? 0n) + amount);
      balance -= amount;
      const tx = "sim-" + transfers.length;
      transfers.push({ to: inst.payout, amount, invoiceKey: key, itemId: item.id, tx });
      return { ok: true, tx };
    },
    async enterQDay() {
      m.qday = true;
      return { ok: true, tx: "sim-qday" };
    },
  };
  return { trust, executor, transfers };
}
