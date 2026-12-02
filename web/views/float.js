// Try · Spend the float: Amara's small allowance for school things is a QoreChain smart account.
// Its limits are QoreChain's x/abstractaccount spending rules, not Burse code: a payment within them
// goes through, anything over them (or any other kind of call) is refused by the chain itself.
import { get, post } from "../lib/api.js";
import { esc, money, fusd, txLink, addrLink, loading, failed } from "../lib/ui.js";
import { setMode } from "../app.js";

const TRIES = [
  { amount: "0.05", kind: "transfer", label: "Buy a book · 0.05", note: "Within the rules." },
  { amount: "0.15", kind: "transfer", label: "Buy a phone case · 0.15", note: "Over the 0.10 per-payment limit." },
];

// The fUSD.approve that Diana let through on 2 Dec although the rule allows only fUSD.transfer.
const APPROVE_TX = "D844475EA1DE985165A098148E336BC9558C4F2E6C6DE4DA0C4BCF93282D92FB";

export default async function float(app) {
  setMode("normal", "Normal mode<span class=\"label-long\"> · sandbox</span>");
  app.innerHTML = `<div class="fade">
    <div class="intro"><div class="lede"><h1>Spend the float</h1><p>Amara gets a small float each term for school things. It's a QoreChain smart account, and its limits are the chain's own spending rules. Burse only sets them. Try to spend it.</p></div></div>
    <div class="grid">
      <aside class="keys" id="side">${loading(300)}</aside>
      <div class="col">
        <section class="panel" aria-labelledby="t-h"><header><h3 id="t-h">Pay the bookshop</h3><p>Each try is a real transaction on Diana: usually well under a minute.</p></header>
          <div class="stack">${TRIES.map((t, i) => `<div class="item float-try"><div class="what"><p>${esc(t.label)} fUSD</p><span class="sub">${esc(t.note)}</span></div><button class="btn small" type="button" data-try="${i}">Try it</button></div>`).join("")}</div>
          <p class="small muted" style="margin-top:12px">The term key that signs is a classical key that expires at the end of the term. The agent relays its call with MsgExecuteEVM and pays the gas. It can't change the rules.</p>
          <p class="note" style="margin-top:12px">Found on 2 Dec: the rules also list the one call the float may make, fUSD.transfer, yet Diana let an fUSD.approve from this float through (${txLink(APPROVE_TX)}), so this page no longer offers it as a refusal. The amount limits above are enforced.</p>
        </section>
        <section class="panel" id="out" hidden aria-live="polite"><header><h3>What the chain said</h3><p id="o-sub"></p></header><div id="o-body"></div></section>
      </div>
    </div></div>`;
  const $ = (id) => app.querySelector("#" + id);

  async function side() {
    try {
      const L = await get("/api/limits");
      if (!L.ready || !L.float) { $("side").innerHTML = `<div class="state"><p>${esc(L.why ?? "This sandbox has no float.")}</p></div>`; return; }
      const f = L.float;
      $("side").innerHTML = `<h3>The float's rules</h3>
        <p class="small muted">Read from QoreChain's x/abstractaccount module just now.</p>
        <dl class="kv"><dt>Per payment</dt><dd>${f.perTx ? money(f.perTx) : "—"}</dd><dt>Per day</dt><dd>${f.daily ? money(f.daily) : "—"}</dd><dt>Allowed calls</dt><dd>${f.calls?.length ? esc(f.calls.map((c) => c.split("/").pop() === "0xa9059cbb" ? "fUSD.transfer" : c).join(", ")) : "—"}</dd><dt>Each term</dt><dd>${money(f.perTerm)} from the vault</dd><dt>Balance</dt><dd>${money(f.balance)}</dd><dt>Account</dt><dd>${addrLink(f.address)}</dd></dl>
        <p class="note">After the classical sunset the vault stops topping it up and the term key is revoked, so the float closes for good.</p>`;
    } catch (e) { $("side").innerHTML = failed(e.message); $("side").querySelector("[data-retry]").onclick = side; }
  }
  side();

  let busy = false;
  app.querySelectorAll("[data-try]").forEach((b) => (b.onclick = async () => {
    if (busy) return;
    busy = true;
    const t = TRIES[Number(b.dataset.try)];
    app.querySelectorAll("[data-try]").forEach((x) => (x.disabled = true));
    b.innerHTML = `<span class="spin"></span>Sending…`;
    $("out").hidden = false;
    $("o-sub").textContent = t.label + " fUSD";
    $("o-body").innerHTML = `<p class="small muted">Linking this term's key if needed, topping up the float if this term's money hasn't come yet, then sending. Up to a couple of minutes when the testnet is busy.</p>`;
    try {
      const r = await post("/api/try/float", { amount: t.amount, kind: t.kind });
      $("o-body").innerHTML = `<p>${r.ok ? `<span class="badge ok">Paid</span> The chain let it through: ${esc(fusd(r.amount))} fUSD to the bookshop, inside the rules.` : `<span class="badge bad">Refused by the chain</span> QoreChain's spending rules stopped it: <b>${esc(r.why)}</b>. Nothing moved.`}</p>
        <div class="list wrap" style="margin-top:10px">${r.txs.map((x) => `<div class="item tagged"><div class="what"><p>${esc(x.what)}</p></div><div class="right">${txLink(x.hash)}</div></div>`).join("")}</div>`;
      side();
    } catch (e) {
      $("o-body").innerHTML = failed(e.message, false);
    } finally {
      busy = false;
      b.textContent = "Try it";
      app.querySelectorAll("[data-try]").forEach((x) => (x.disabled = false));
    }
  }));
}
