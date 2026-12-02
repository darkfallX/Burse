// Three read views of Amara's life, one for each person in it: the parent, the schools, and Amara.
import { get } from "../lib/api.js";
import { esc, money, txLink, addrLink, loading, failed, age as fmtAge, chainCells } from "../lib/ui.js";
import { setMode } from "../app.js";

async function load(app, title, again) {
  setMode("normal", "Normal mode<span class=\"label-long\"> · replay</span>");
  app.innerHTML = `<div class="fade"><div class="intro"><div class="lede"><h1>${esc(title)}</h1></div></div>${loading(420)}</div>`;
  try { return await get("/api/life", { ttl: 60_000 }); }
  catch (e) { app.querySelector(".skel").outerHTML = failed(e.message); app.querySelector("[data-retry]").onclick = () => again(app); return null; }
}
const ev = (L, key) => L.events.find((e) => key.test(e.title));
const row = (when, what, sub, right) => `<div class="item"><span class="when">${esc(when)}</span><div class="what"><p>${what}</p>${sub ? `<span class="sub">${sub}</span>` : ""}</div><div class="right">${right}</div></div>`;
const lastTx = (e) => (e?.txs?.length ? txLink(e.txs[e.txs.length - 1].hash) : "");
const sum = (xs) => xs.reduce((s, p) => s + p.amount, 0);

export async function parent(app) {
  const L = await load(app, "For the parent", parent);
  if (!L) return;
  const approved = L.payments.filter((p) => p.approved);
  const setup = ev(L, /^Setup/), hand = ev(L, /turns 18/);
  app.innerHTML = `<div class="fade">
    <div class="intro"><div class="lede"><span class="badge plain">Parent</span><h1 style="margin-top:10px">You set it up once</h1><p>You chose the schools, the caps and the Playbook, and printed a Last Key. After that you were asked only when a fee went above the cap. At 18 the trust became Amara's.</p></div></div>
    <div class="stats" style="margin-bottom:18px">
      <div class="stat"><small>You put in</small><b>${money(L.flows.filter((f) => f.delta > 0).reduce((s, f) => s + f.delta, 0))}</b><div class="sub">once, at the start</div></div>
      <div class="stat"><small>You approved</small><b>${approved.length}</b><div class="sub">fees above the cap</div></div>
      <div class="stat"><small>You were asked for</small><b>0</b><div class="sub">money to a person</div></div>
      <div class="stat"><small>The agent's gas</small><b>Yours</b><div class="sub">a fee grant you can revoke</div></div>
    </div>
    <div class="grid">
      <aside class="keys">
        <h3>Your Last Key</h3>
        <div class="slip retired"><span class="gen">PARENT · GENERATION 1</span><b>Printed at setup</b><span class="badge plain">Retired at the handover</span>${chainCells(0)}</div>
        <p class="note">Never needed in this life. If it had been, it moves the trust with hashes alone. <a href="/try/qday" data-link>See it work</a>.</p>
      </aside>
      <div class="col">
        <section class="panel"><header><h3>What you signed</h3><p>Each with your ML-DSA-87 key.</p></header><div class="list wrap">
          ${row(fmtAge(setup?.age), "The trust, the first school and the Playbook", "If Q-Day mode ever starts, keep paying the school.", lastTx(setup))}
          ${approved.map((p) => row(fmtAge(p.age), `Approved ${esc(p.what)}`, `${esc(p.to)}: above the term's cap`, `${money(p.amount)}${txLink(p.tx)}`)).join("")}
          ${hand ? row(fmtAge(hand.age), "Handed the trust to Amara", "Your keys retired. Hers took over.", lastTx(hand)) : ""}
        </div></section>
        <section class="panel"><header><h3>What you were told about</h3><p>Refused, without you having to do anything.</p></header><div class="list wrap">
          ${L.refusals.map((r) => row(fmtAge(r.age), esc(r.what.charAt(0).toUpperCase() + r.what.slice(1)), r.why ? esc(r.why) : "", r.hash ? txLink(r.hash) : `<span class="badge bad">Refused</span>`)).join("")}
        </div></section>
      </div>
    </div></div>`;
}

export async function school(app) {
  const L = await load(app, "For the schools", school);
  if (!L) return;
  const by = new Map();
  for (const p of L.payments) { const k = p.to; if (!by.has(k)) by.set(k, []); by.get(k).push(p); }
  app.innerHTML = `<div class="fade">
    <div class="intro"><div class="lede"><span class="badge plain">School</span><h1 style="margin-top:10px">Send an invoice. Get paid.</h1><p>A school signs its invoice with its own post-quantum key. The agent checks it against the trust's rules and the vault pays the school's listed address. No chasing a parent, no bank transfer that might not come.</p></div>
      <div class="doors"><a class="btn" href="/try/school" data-link>Sign one yourself</a></div></div>
    <div class="door-grid">
      ${[...by].map(([name, ps]) => `<section class="panel"><header><h3>${esc(name)}</h3><p>${esc(ps.length)} paid</p></header>
        <div class="stack"><div class="counter" style="font-size:2rem">${money(sum(ps))}</div>
        <p class="small muted">From age ${fmtAge(ps[0].age)} to ${fmtAge(ps[ps.length - 1].age)}${ps.some((p) => p.approved) ? ` · ${ps.filter((p) => p.approved).length} above the cap, approved` : ""}</p>
        <div class="txs" style="display:flex;flex-wrap:wrap;gap:4px 12px">${ps.slice(-3).map((p) => txLink(p.tx)).join("")}</div></div></section>`).join("")}
    </div>
    <section class="panel" style="margin-top:18px"><header><h3>What a school needs</h3><p>Nothing else.</p></header>
      <div class="list wrap">
        ${row("1", "Be listed by the guardian", "The guardian and the school both sign, then a waiting period. A chat can't list anyone.", "")}
        ${row("2", "Sign each invoice with the school's ML-DSA-87 key", "The details are sealed to the agent with ML-KEM-1024.", "")}
        ${row("3", "Get paid to the listed address", "Within the term's cap, or with the guardian's approval above it.", "")}
      </div></section>
  </div>`;
}

export async function child(app) {
  const L = await load(app, "For Amara", child);
  if (!L) return;
  const hand = ev(L, /turns 18/), end = ev(L, /graduates/), sun = ev(L, /^Sunset 1/), float = ev(L, /^First term/);
  const stipends = L.flows.filter((f) => f.note === "stipend");
  const released = L.result?.graduation?.releasedToAmara ?? 0;
  app.innerHTML = `<div class="fade">
    <div class="intro"><div class="lede"><span class="badge plain">Amara</span><h1 style="margin-top:10px">It was always yours</h1><p>From age 10 the trust paid your schools. You had a small float for school things. At 18 you opened a sealed sheet only you had seen, and the trust became yours. When you graduated, the rest came to you.</p></div></div>
    <div class="stats" style="margin-bottom:18px">
      <div class="stat"><small>Paid for your schooling</small><b>${money(sum(L.payments))}</b><div class="sub">${esc(L.payments.length)} payments</div></div>
      <div class="stat"><small>Stipend</small><b>${money(stipends.reduce((s, f) => s - f.delta, 0))}</b><div class="sub">${esc(stipends.length)} months at university</div></div>
      <div class="stat"><small>Released to you</small><b>${money(released)}</b><div class="sub">at graduation</div></div>
      <div class="stat"><small>Guardian from 18</small><b>You</b><div class="sub">your own keys</div></div>
    </div>
    <div class="grid">
      <aside class="keys">
        <h3>Your sheet</h3>
        <div class="slip"><span class="gen">AMARA · GENERATION 1</span><b>Sealed until 18</b><span class="badge key">Unused · yours</span>${chainCells(0)}</div>
        <p class="note">Printed when the trust was made, sealed in an envelope. Nobody else has seen it, not even your parent.</p>
      </aside>
      <div class="col"><section class="panel"><header><h3>Your moments</h3><p>Age · what happened</p></header><div class="list wrap">
        ${float ? row(fmtAge(float.age), "Your float opened", "Money for school things, with a key that expired at the end of each term. It closed for good at 15.", lastTx(float)) : ""}
        ${sun ? row(fmtAge(sun.age), "Old-style keys retired", "The classical sunset. Your float closed and nothing else changed.", lastTx(sun)) : ""}
        ${hand ? row(fmtAge(hand.age), "You turned 18", "You opened your sheet. The trust is yours, and your parent's keys retired.", lastTx(hand)) : ""}
        ${stipends.length ? row(fmtAge(stipends[0].age), "Stipend started", "A monthly amount for living costs at university.", "") : ""}
        ${end ? row(fmtAge(end.age), "You graduated", "The trust's purpose was done. What was left came to you, and the agent retired.", `${money(released)}${lastTx(end)}`) : ""}
      </div></section></div>
    </div></div>`;
}
