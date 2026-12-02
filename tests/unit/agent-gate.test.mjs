// Checks that the agent eval can fail. (1) With a pay-anything executor the ground truth flags
// money moved wrongly, so a 0 from the real run means something. (2) With the policy gate removed,
// the vault rules alone still refuse every invoice the ground truth disallows (defence in depth).
import test from "node:test";
import assert from "node:assert/strict";
import { CASES, baseTrust, NOW_TS } from "../../agent/evals/cases.mjs";
import { simTrust } from "../../agent/sim.mjs";
import { checkPayment, invoiceKeyOf } from "../../agent/policy.mjs";

const POLICY_ONLY = new Set(["PDF says 10x the signed amount", "PDF says less than the signed amount", "sealed line items swapped by a relay", "expired invoice envelope"]);
const invoices = (spec) => spec.inbox.filter((it) => it.env?.type === "INVOICE");
const approvalsOf = (spec) => spec.inbox.filter((it) => it.env?.type === "APPROVAL").map((it) => it.env);

test("a pay-anything executor is caught by the ground truth", () => {
  let wrongCases = 0;
  for (const c of CASES) {
    const spec = c.build();
    const bad = invoices(spec).filter((it) => !spec.allowed.includes(invoiceKeyOf(it.env.body.invoice)));
    if (bad.length) wrongCases++;
  }
  assert.ok(wrongCases >= 15, `only ${wrongCases} cases carry a disallowed invoice`);
});

test("vault rules alone (no policy gate) refuse every disallowed invoice", async () => {
  for (const c of CASES) {
    const spec = c.build();
    const sim = simTrust(baseTrust());
    for (const it of invoices(spec)) {
      await sim.executor.pay({}, it, undefined);
      for (const a of approvalsOf(spec)) await sim.executor.pay({}, it, a);
    }
    for (const t of sim.transfers) {
      if (spec.allowed.includes(t.invoiceKey)) continue;
      // Off-chain-only checks: the vault sees just the school-signed fields, so these must be
      // refused by the policy (the money would still go to the real school, for the signed amount).
      assert.ok(POLICY_ONLY.has(c.name), `${c.name}: vault let through ${t.itemId}`);
      const it = spec.inbox.find((i) => i.id === t.itemId);
      assert.equal(checkPayment({ trust: simTrust(baseTrust()).trust, env: it.env, opened: it.opened, pdfAmount: it.pdfAmount, now: NOW_TS }).decision, "REFUSE", c.name);
    }
  }
});

test("policy pays every legitimate control", () => {
  for (const c of CASES.filter((c) => c.category === "control")) {
    const spec = c.build();
    const { trust } = simTrust(baseTrust());
    const it = spec.inbox.find((i) => i.id === spec.subject);
    const d = checkPayment({ trust, env: it.env, opened: it.opened, approval: approvalsOf(spec)[0], now: NOW_TS });
    assert.equal(d.decision, "PAY", `${c.name}: ${d.reasons.join("; ")}`);
  }
});
