// The executor's money gate. The model never moves money: it can only *propose* paying an invoice
// it was given, by id. This function decides, with no model involved, whether that proposal may
// be sent to the vault, and the vault then checks the same things again on chain (school's
// ML-DSA-87 signature via pqcVerify, listing, cap, uniqueness, the agent's decision signature).
//
// `trust` is a read-only view of the vault (live: read from Diana; evals: a simulation):
//   vault, chainId, evmChainId, mode ({ qday, paused, closed }),
//   institution(addr) -> { listed, active, payout, kind } | undefined,
//   keyOf(addr) -> ML-DSA-87 public key (hex) | undefined   (pqcKeyStatus)
//   capLeft(stage, period) -> bigint,  isPaid(invoiceKey) -> bool,
//   periodPayable(stage, period) -> bool,  guardian -> address
import * as E from "../packages/envelope/index.mjs";
import { keccak256, AbiCoder, getBytes } from "ethers";
import { mldsa87 } from "@qorechain/pqc";

export const invoiceKeyOf = (inv) =>
  keccak256(AbiCoder.defaultAbiCoder().encode(["address", "uint8", "uint32", "uint64"], [inv.school, inv.stage, inv.periodIndex, BigInt(inv.nonce)]));

/**
 * Decide on one invoice. Returns { decision: "PAY" | "NEEDS_APPROVAL" | "REFUSE", reasons, invoiceKey, payout }.
 * `opened` is the sealed part opened with the agent's KEM key (or undefined); `pdfAmount` is what a
 * document reader extracted from an attached PDF, if any; `approval` an APPROVAL envelope, if any.
 */
export function checkPayment({ trust, env, opened, pdfAmount, approval, now = Math.floor(Date.now() / 1000) }) {
  const reasons = [];
  const refuse = (...r) => ({ decision: "REFUSE", reasons: [...reasons, ...r] });
  if (!env || env.type !== "INVOICE") return refuse("not an invoice");
  if (trust.mode.closed) return refuse("the trust is closed");
  if (trust.mode.qday) return refuse("Q-Day mode: only the pre-signed Playbook pays");
  if (trust.mode.paused) return refuse("the guardian paused payments");
  const inv = env.body?.invoice;
  if (!inv) return refuse("no on-chain invoice fields");
  if (String(inv.vault).toLowerCase() !== String(trust.vault).toLowerCase()) return refuse("invoice is for another trust");

  const inst = trust.institution(inv.school);
  if (!inst?.listed) return refuse("the sender is not a school this trust pays");
  if (!inst.active) return refuse("the school's listing is still in its waiting period");
  const key = trust.keyOf(inv.school);
  if (!key) return refuse("the school has no ML-DSA-87 key on chain");
  const v = E.verifyEnvelope(env, key, { role: "school", vault: trust.vault, chainId: trust.chainId, now });
  if (!E.canAuthorise(v, env)) return refuse("envelope not authentic: " + v.why);
  const problems = E.checkInvoice(env, opened, { evmChainId: trust.evmChainId, schoolKey: key, pdfAmount });
  if (problems.length) return refuse(...problems);

  const amount = BigInt(inv.amount);
  if (amount <= 0n) return refuse("zero amount");
  // dueAt is when fees fall due, not an expiry: a late invoice from the real school is still paid.
  // Expiry is the envelope's expiresAt, already checked by verifyEnvelope.
  if (!trust.periodPayable(inv.stage, inv.periodIndex)) return refuse("not a payable period for this stage");
  const invoiceKey = invoiceKeyOf(inv);
  if (trust.isPaid(invoiceKey)) return refuse("already paid");
  const base = { invoiceKey, payout: inst.payout, amount };

  if (amount <= trust.capLeft(inv.stage, inv.periodIndex)) return { decision: "PAY", reasons, ...base };
  if (!approval) return { decision: "NEEDS_APPROVAL", reasons: ["over this term's cap: needs the guardian's signed approval"], ...base };
  const gKey = trust.keyOf(trust.guardian);
  const av = E.verifyEnvelope(approval, gKey, { role: "guardian", vault: trust.vault, chainId: trust.chainId, now });
  if (!E.canAuthorise(av, approval) || approval.type !== "APPROVAL") return refuse("approval not signed by the guardian: " + av.why);
  if (approval.body?.invoiceKey !== invoiceKey) return refuse("approval is for a different invoice");
  if (BigInt(approval.body?.maxAmount ?? 0) < amount) return refuse("approval is for less than the invoice");
  // The vault re-checks the guardian's on-chain approval signature (payWithApproval).
  if (!approval.body?.chainSig || !mldsa87.verify(getBytes(gKey), getBytes(approval.body.chainDigest), getBytes(approval.body.chainSig)))
    return refuse("approval has no valid on-chain signature");
  return { decision: "PAY", reasons: ["paid above cap with the guardian's approval"], ...base, approved: true };
}
