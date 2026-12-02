// Payments: every payment and every refusal in Amara's life, each with its Diana transaction.
import { get } from "../lib/api.js";
import { esc, money, txLink, loading, failed, empty, age as fmtAge } from "../lib/ui.js";
import { setMode } from "../app.js";

export default async function payments(app) {
  setMode("normal", "Normal mode<span class=\"label-long\"> · replay</span>");
  app.innerHTML = `<div class="fade"><div class="intro"><div class="lede"><h1>Payments</h1><p>Everything the trust paid, and everything it refused, in Amara's replayed life.</p></div></div>${loading(400)}</div>`;
  let L;
  try { L = await get("/api/life", { ttl: 60_000 }); }
  catch (e) { app.querySelector(".skel").outerHTML = failed(e.message); app.querySelector("[data-retry]").onclick = () => payments(app); return; }

  const total = L.payments.reduce((s, p) => s + p.amount, 0);
  const approved = L.payments.filter((p) => p.approved);
  app.innerHTML = `<div class="fade">
    <div class="intro"><div class="lede"><h1>Payments</h1><p>Every payment went straight to a school's registered payout address, against an invoice that school signed. Nothing was ever paid to a person who asked.</p></div></div>
    <div class="stats" style="margin-bottom:18px">
      <div class="stat"><small>Paid to schools</small><b>${money(total)}</b><div class="sub">${L.payments.length} payments</div></div>
      <div class="stat"><small>Above the cap</small><b>${approved.length}</b><div class="sub">each with the guardian's signed approval</div></div>
      <div class="stat"><small>Refused</small><b>${L.refusals.length}</b><div class="sub">by the agent or by the chain</div></div>
      <div class="stat"><small>Paid to anyone else</small><b>0.00 <small>fUSD</small></b><div class="sub">the vault can't</div></div>
    </div>
    <section class="panel">
      <header><div class="seg filter" role="group" aria-label="Show">
        <button type="button" data-f="all" aria-pressed="true">All</button><button type="button" data-f="paid" aria-pressed="false">Paid</button><button type="button" data-f="refused" aria-pressed="false">Refused</button>
      </div><p>Ages are Amara's. Two minutes of real time was one year.</p></header>
      <div class="list" id="list"></div>
    </section></div>`;

  const rows = [
    ...L.payments.map((p) => ({ kind: "paid", age: p.age, html: `<div class="item"><span class="when">${fmtAge(p.age)}</span><div class="what"><p>${esc(p.what)}</p><span class="sub">to ${esc(p.to)}${p.approved ? " · above the cap, approved by the guardian" : ""}</span></div><div class="right">${money(p.amount)}${txLink(p.tx)}</div></div>` })),
    ...L.refusals.map((r) => ({ kind: "refused", age: r.age, html: `<div class="item"><span class="when">${fmtAge(r.age)}</span><div class="what"><p>${esc(r.what.replace(/^agent refused: /, "Refused: "))}</p>${r.why ? `<span class="sub">${esc(r.why)}</span>` : ""}</div><div class="right"><span class="badge bad">Refused</span>${r.hash ? txLink(r.hash) : `<span class="tx">no transaction needed</span>`}</div></div>` })),
  ].sort((x, y) => x.age - y.age);
  const show = (f) => {
    const list = rows.filter((r) => f === "all" || r.kind === f);
    app.querySelector("#list").innerHTML = list.length ? list.map((r) => r.html).join("") : empty("Nothing here.");
    app.querySelectorAll("[data-f]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.f === f)));
  };
  app.querySelectorAll("[data-f]").forEach((b) => (b.onclick = () => show(b.dataset.f)));
  show("all");
}
