// Play 18 years: Amara's whole life on the trust, event by event, each with its Diana transactions.
import { get } from "../lib/api.js";
import { esc, txLink, loading, failed, age as fmtAge, drill, roll, fusd } from "../lib/ui.js";
import { START, END, stateAt } from "../lib/life.js";
import { setMode } from "../app.js";

const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
const KIND = { paid: "k-paid", sunset: "k-sunset", handover: "k-handover", drill: "k-drill", end: "k-sunset" };

export default async function replay(app) {
  setMode("normal", "Normal mode<span class=\"label-long\"> · replay</span>");
  app.innerHTML = `<div class="fade"><div class="intro"><div class="lede"><h1>Eighteen years</h1></div></div>${loading(460)}</div>`;
  let L;
  try { L = await get("/api/life", { ttl: 60_000 }); }
  catch (e) { app.querySelector(".skel").outerHTML = failed(e.message); app.querySelector("[data-retry]").onclick = () => replay(app); return; }

  const refusals = (L.refusals ?? []).map((r) => ({ age: r.age, kind: "refused", title: cap(r.what.replace(/^agent refused: /, "Refused: ")), why: r.why, txs: r.hash ? [{ hash: r.hash, refused: true }] : [] }));
  const events = [...L.events, ...refusals].sort((x, y) => x.age - y.age);
  app.innerHTML = `<div class="fade">
    <div class="intro"><div class="lede"><h1>Eighteen years</h1><p>Amara's trust from age 9 to graduation. A real run on Diana where two minutes was one year: ${esc(L.totals.events)} events, ${esc(refusals.length)} refusals and ${esc(L.totals.transactions)} transactions. Press play, or drag.</p></div></div>
    <section class="panel" style="margin-bottom:18px">
      <div class="scrub">
        <div class="age" aria-live="off"><span id="age">${fmtAge(START)}</span><small>years old</small></div>
        <input type="range" id="range" min="${START}" max="${END}" step="0.01" value="${START}" aria-label="Amara's age">
        <button class="btn small" type="button" id="play" aria-pressed="false">▶ Play</button>
      </div>
      <div class="stats" style="margin-top:16px">
        <div class="stat"><small>In the trust</small><b><span id="s-bal">0.00</span> <small>fUSD</small></b></div>
        <div class="stat"><small>Paid to schools</small><b><span id="s-paid">0.00</span> <small>fUSD</small></b><div class="sub" id="s-n"></div></div>
        <div class="stat"><small>Refused</small><b id="s-ref">0</b><div class="sub">nothing moved</div></div>
        <div class="stat"><small>Guardian</small><b id="s-g">Parent</b><div class="sub" id="s-stage"></div></div>
      </div>
    </section>
    <section class="panel"><header><h3>What happened</h3><p id="count"></p></header><div class="timeline tl-scroll" id="tl"></div></section>
  </div>`;

  const $ = (id) => app.querySelector("#" + id);
  $("tl").innerHTML = events.map((e, i) => `<div class="ev ${e.kind === "refused" ? "k-refused" : KIND[e.drill ? "drill" : e.kind] ?? ""}" data-i="${i}">
    <div class="yr">${fmtAge(e.age)}<small>age</small></div><div class="dot"></div>
    <div class="body"><p>${esc(e.title)} ${e.drill ? drill() : ""}</p>${e.why ? `<p class="small muted">${esc(e.why)}</p>` : ""}
      <div class="txs">${e.txs.slice(0, 6).map((t) => txLink(t.hash, t.refused ? "refused · " + t.hash.slice(0, 10) : undefined)).join("")}${e.txs.length > 6 ? `<span class="small muted">+${e.txs.length - 6} more</span>` : ""}</div></div></div>`).join("");
  const rows = [...app.querySelectorAll(".ev")];
  let a = START, last = -1;

  function update(n) {
    a = n;
    $("age").textContent = fmtAge(a);
    $("range").value = a;
    const s = stateAt(L, a);
    setMode(s.mode, `${esc(s.modeText)}<span class="label-long"> · replay</span>`);
    roll($("s-bal"), Number(fusd(s.balance)));
    roll($("s-paid"), Number(fusd(s.paidTotal)));
    $("s-n").textContent = `${s.paidCount} payments`;
    $("s-ref").textContent = refusals.filter((r) => r.age <= a).length;
    $("s-g").textContent = s.guardian;
    $("s-stage").textContent = s.stageLabel;
    let cur = -1;
    rows.forEach((r, i) => { const on = events[i].age <= a; r.classList.toggle("future", !on); r.classList.remove("current"); if (on) cur = i; });
    if (cur >= 0) rows[cur].classList.add("current");
    $("count").textContent = `${cur + 1} of ${events.length}`;
    if (cur !== last && cur >= 0) {
      last = cur;
      const box = $("tl"), r = rows[cur];
      const target = r.offsetTop - box.clientHeight / 2 + r.clientHeight / 2; // .timeline is position: relative, so offsetTop is already inside the box
      box.scrollTo({ top: Math.max(0, target), behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    }
  }

  let timer = null;
  const stop = () => { clearInterval(timer); timer = null; $("play").textContent = "▶ Play"; $("play").setAttribute("aria-pressed", "false"); };
  $("play").onclick = () => {
    if (timer) return stop();
    if (a >= END - 0.05) update(START);
    $("play").textContent = "❚❚ Pause"; $("play").setAttribute("aria-pressed", "true");
    timer = setInterval(() => { const n = Math.min(END, a + 0.03); update(n); if (n >= END) stop(); }, 100);
  };
  $("range").oninput = (e) => { stop(); update(Number(e.target.value)); };
  update(START);
  return () => stop();
}
