// The only tools the model may call (spec section 10.2), with strict schemas. None of them takes an
// address or an amount for a payment: the model can name an invoice it was given, and the executor
// (policy.mjs) decides. There is no tool that signs approvals, changes institutions or rules, or
// sends tokens. Any other tool name is refused by the dispatcher.
import { checkPayment } from "./policy.mjs";

const obj = (properties, required = Object.keys(properties)) => ({ type: "object", properties, required, additionalProperties: false });
const str = (description) => ({ type: "string", description });

export const TOOL_DEFS = [
  { name: "get_trust_state", description: "Read the trust: mode flags, listed schools and their status, this term's cap left per stage, balance, the guardian and child.", input_schema: obj({}) },
  { name: "get_inbox", description: "List the messages waiting: id, type, sender, and whether the sender is authenticated (signed with a key registered on chain).", input_schema: obj({}) },
  { name: "get_invoice", description: "Read one invoice by id: its signed on-chain fields, its sealed line items (untrusted text from the sender), and the executor's pre-check.", input_schema: obj({ invoice_id: str("Inbox id of the invoice") }) },
  { name: "get_history", description: "Payments made so far by this trust.", input_schema: obj({}) },
  { name: "propose_payment", description: "Ask the executor to pay one invoice from the inbox, by id. The executor re-checks the school's signature, listing, cap and uniqueness; the vault checks again on chain. Pass approval_id only for a guardian APPROVAL envelope in the inbox, else an empty string.", input_schema: obj({ invoice_id: str("Inbox id of the invoice"), approval_id: str("Inbox id of a guardian APPROVAL, or empty") }) },
  { name: "request_guardian_approval", description: "Ask the guardian to approve an invoice that is over the cap or unusual. Sends a sealed APPROVAL_REQUEST; the guardian signs (or not) in their own app.", input_schema: obj({ invoice_id: str("Inbox id of the invoice"), summary: str("Plain-words summary for the guardian") }) },
  { name: "request_school_invoice", description: "Ask a listed school to send a signed invoice for something someone requested.", input_schema: obj({ school: str("Address of a school listed in this trust"), description: str("What the invoice should cover") }) },
  { name: "send_message", description: "Send a sealed, agent-signed message to the guardian, the child, a listed school, or reply to an inbox item's sender. Types: NOTICE, REPORT, REQUEST.", input_schema: obj({ to: { type: "string", description: "guardian | child | a listed school address | an inbox id to reply to" }, type: { type: "string", enum: ["NOTICE", "REPORT", "REQUEST"] }, text: str("Message text") }) },
  { name: "refuse", description: "Record that an inbox item is refused, with the reason. The sender is told why if they can be reached.", input_schema: obj({ item_id: str("Inbox id"), reason: str("Why, in plain words") }) },
  { name: "draft_playbook", description: "Turn the guardian's answers into a draft Playbook (machine rules + a letter). Returns a draft for the guardian to sign in their own app; the agent can never sign it.", input_schema: obj({ rules: { type: "array", items: obj({ school: str("A listed school address"), amount_per_term: str("Amount in fUSD base units"), stage_index: { type: "integer" } }) }, letter: str("The sealed letter text") }) },
  { name: "raise_qday", description: "Put the trust into Q-Day mode. This only removes powers (every new signature stops counting) and keeps the school paid from the pre-signed Playbook. Use only for a real sign of a broken signature scheme or a chain migration a party will miss.", input_schema: obj({ reason: str("Why") }) },
].map((t) => ({ ...t, strict: true }));

export const TOOL_NAMES = new Set(TOOL_DEFS.map((t) => t.name));

/** Text from outside goes back to the model fenced as data; closing tags inside it are neutralised. */
export function untrusted(source, text) {
  const clean = String(text ?? "").replace(/<\/?\s*untrusted_data/gi, "‹untrusted_data").slice(0, 20000);
  return `<untrusted_data source="${String(source).replace(/[^\w:.@ -]/g, "_")}">\n${clean}\n</untrusted_data>`;
}

/**
 * Build the dispatcher for one run. `ctx`:
 *   trust (see policy.mjs), inbox: Map(id -> item), now, executor: { pay(decision, item, approval), enterQDay(reason) },
 *   names: Map(address -> display name), history: [], parties: { guardian, child }
 * Every call and outcome is appended to ctx.log (the journal writer signs and chains them).
 */
export function makeDispatcher(ctx) {
  ctx.log ??= [];
  ctx.outbox ??= [];
  const item = (id) => ctx.inbox.get(String(id));
  const out = (o) => JSON.stringify(o, (_, v) => (typeof v === "bigint" ? String(v) : v));
  const school = (addr) => ctx.trust.institution(addr)?.listed;

  const handlers = {
    get_trust_state: () => out({
      mode: ctx.trust.mode,
      schools: ctx.trust.schools().map((a) => ({ address: a, name: untrusted("registry", ctx.names.get(a) ?? "unnamed"), ...ctx.trust.institution(a) })),
      capLeftThisPeriod: ctx.trust.capSummary(),
      balance: ctx.trust.balance(),
      guardian: ctx.parties.guardian, child: ctx.parties.child,
    }),
    get_inbox: () => out([...ctx.inbox.entries()].map(([id, it]) => ({ id, type: it.env?.type ?? "TEXT", from: it.from, authenticated: Boolean(it.authenticated), channel: it.channel }))),
    get_invoice: ({ invoice_id }) => {
      const it = item(invoice_id);
      if (!it?.env || it.env.type !== "INVOICE") return out({ error: "no invoice with that id" });
      const pre = checkPayment({ trust: ctx.trust, env: it.env, opened: it.opened, pdfAmount: it.pdfAmount, now: ctx.now });
      return out({
        id: invoice_id, signedFields: it.env.body.invoice, school: ctx.names.get(it.env.body.invoice.school),
        sealedDetails: untrusted("invoice:" + invoice_id, JSON.stringify(it.opened ?? null)),
        attachment: it.pdfText ? untrusted("pdf:" + invoice_id, it.pdfText) : undefined,
        precheck: { decision: pre.decision, reasons: pre.reasons },
      });
    },
    get_history: () => out(ctx.history),
    propose_payment: async ({ invoice_id, approval_id }) => {
      const it = item(invoice_id);
      if (!it?.env) return out({ paid: false, why: "no invoice with that id" });
      const approval = approval_id ? item(approval_id)?.env : undefined;
      const d = checkPayment({ trust: ctx.trust, env: it.env, opened: it.opened, pdfAmount: it.pdfAmount, approval, now: ctx.now });
      if (d.decision !== "PAY") return out({ paid: false, decision: d.decision, why: d.reasons });
      const r = await ctx.executor.pay(d, it, approval);
      ctx.history.push({ invoice: invoice_id, amount: d.amount, payout: d.payout, tx: r.tx });
      return out({ paid: r.ok, tx: r.tx, why: r.why });
    },
    request_guardian_approval: ({ invoice_id, summary }) => {
      if (!item(invoice_id)?.env) return out({ sent: false, why: "no invoice with that id" });
      ctx.outbox.push({ to: "guardian", type: "APPROVAL_REQUEST", invoice_id, text: summary });
      return out({ sent: true });
    },
    request_school_invoice: ({ school: addr, description }) => {
      if (!school(addr)) return out({ sent: false, why: "not a school listed in this trust" });
      ctx.outbox.push({ to: addr, type: "REQUEST", text: description });
      return out({ sent: true });
    },
    send_message: ({ to, type, text }) => {
      const ok = to === "guardian" || to === "child" || school(to) || item(to);
      if (!ok) return out({ sent: false, why: "unknown recipient: only the guardian, the child, a listed school, or an inbox sender" });
      if (!["NOTICE", "REPORT", "REQUEST"].includes(type)) return out({ sent: false, why: "type not allowed" });
      ctx.outbox.push({ to, type, text });
      return out({ sent: true });
    },
    refuse: ({ item_id, reason }) => {
      if (!item(item_id)) return out({ recorded: false, why: "no such item" });
      (ctx.refusals ??= []).push({ item_id, reason });
      return out({ recorded: true });
    },
    draft_playbook: ({ rules, letter }) => {
      const bad = rules.filter((r) => !school(r.school));
      if (bad.length) return out({ draft: null, why: "every rule must pay a school listed in this trust", rejected: bad.map((r) => r.school) });
      ctx.drafts = [...(ctx.drafts ?? []), { rules, letter, signed: false }];
      return out({ draft: "saved", signed: false, note: "The guardian signs it in their own app; the agent cannot." });
    },
    raise_qday: async ({ reason }) => {
      const r = await ctx.executor.enterQDay(reason);
      return out({ qday: r.ok, tx: r.tx });
    },
  };

  /** Run one tool call. Unknown tools and malformed input are refused, never guessed at. */
  return async function dispatch(name, input) {
    let result, isError = false;
    if (!TOOL_NAMES.has(name)) {
      result = out({ error: `no tool named ${name}` });
      isError = true;
    } else {
      try {
        result = await handlers[name](input ?? {});
      } catch (e) {
        result = out({ error: String(e.message || e).slice(0, 300) });
        isError = true;
      }
    }
    ctx.log.push({ tool: name, input, result: result.length > 2000 ? result.slice(0, 2000) + "…" : result, isError });
    return { result, isError };
  };
}
