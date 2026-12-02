// Trust: Amara's trust as a control panel, at any age of her life (from the saved run on Diana).
import { get } from "../lib/api.js";
import { esc, money, fusd, txLink, loading, failed, roll, lightChains, chainCells, age as fmtAge } from "../lib/ui.js";
import { stateAt, lanes, journalAt, eventsAt, lastKeyState, START, END } from "../lib/life.js";
import { setMode } from "../app.js";

export default async function trust(app) {
  loadProof(app);
  app.innerHTML = `<div class="fade">${intro()}<div class="grid"><div class="keys">${loading(320)}</div><div class="col">${loading(90)}${loading(260)}${loading(200)}</div></div></div>`;
  let L;
  try { L = await get("/api/life", { ttl: 60_000 }); }
  catch (e) {
    app.querySelector(".grid").innerHTML = failed(e.message);
    app.querySelector("[data-retry]").onclick = () => trust(app);
    return;
  }
  const params = new URLSearchParams(location.search);
  let a = Math.min(END, Math.max(START, Number(params.get("age")) || 15.5));
  app.innerHTML = `<div class="fade">${intro(L)}
  <div class="grid">
    <aside class="keys" aria-labelledby="lk-h">
      <div><h3 id="lk-h">Last Keys</h3><p class="small muted" style="margin-top:4px">Printed once. Hash-based. They still move the trust if the signatures we trust today break.</p></div>
      <div class="slip" id="slip-parent"></div>
      <div class="slip" id="slip-child"></div>
      <button class="btn" type="button" id="sign">Watch a Last Key sign</button>
      <p class="note" id="sign-note">A sheet signs once, with keccak256 only: no curve, no lattice. <a href="/try/qday" data-link>See one move a real trust on Diana</a>.</p>
    </aside>
    <div class="col">
      <div class="stats">
        <div class="stat"><small>Balance</small><b><span id="s-bal">0.00</span> <small>fUSD</small></b><div class="sub" id="s-bal-sub"></div></div>
        <div class="stat"><small>This term's cap</small><b id="s-cap">—</b><div class="sub" id="s-stage"></div></div>
        <div class="stat"><small>Paid to schools</small><b><span id="s-paid">0.00</span> <small>fUSD</small></b><div class="sub" id="s-paid-sub"></div></div>
        <div class="stat"><small>Guardian</small><b id="s-guard">Parent</b><div class="sub" id="s-guard-sub"></div></div>
      </div>
      <section class="panel" aria-labelledby="lanes-h">
        <header><h3 id="lanes-h">Ages 10 to 27</h3><p>Drag the years. Every cell is a payment on Diana.</p></header>
        <div class="scrub">
          <div class="age" aria-live="polite"><span id="age">${fmtAge(a)}</span><small>years old</small></div>
          <input type="range" id="range" min="${START}" max="${END}" step="0.01" value="${a}" aria-label="Amara's age">
          <button class="btn small" type="button" id="play" aria-pressed="false">▶ Play 18 years</button>
        </div>
        <div class="lanes" id="lanes"></div>
        <div class="legend"><span><i style="background:var(--ink)"></i>Paid</span><span><i style="background:color-mix(in srgb,var(--accent) 55%,var(--panel))"></i>Still to come</span><span><i style="background:var(--line)"></i>Passed, nothing due</span></div>
        <div class="chip" style="margin-top:14px" id="event"></div>
      </section>
      <section class="panel" aria-labelledby="j-h">
        <header><h3 id="j-h">Agent journal · signed and hash-chained</h3><p>${esc(L.journal.length)} entries, ML-DSA-87 signed; anchored on chain ${esc(L.anchors.length)} times.</p></header>
        <div class="journal"><ol id="journal"></ol></div>
        <p style="margin-top:14px"><a class="btn small sec" href="/agent" data-link>Open the full journal</a></p>
      </section>
    </div>
  </div></div>`;

  const $ = (id) => app.querySelector("#" + id);
  let lastJournal = "";
  function update(next, { fromPlay = false } = {}) {
    a = next;
    const s = stateAt(L, a);
    $("age").textContent = fmtAge(a);
    if (!fromPlay) $("range").value = a;
    roll($("s-bal"), s.balance / 1e6);
    $("s-bal-sub").textContent = s.released ? "released to Amara" : "in the vault";
    $("s-cap").innerHTML = s.cap ? `${fusd(s.cap)} <small>fUSD</small>` : "—";
    $("s-stage").textContent = s.stageLabel + (s.approvals ? ` · ${s.approvals} approved above it` : "");
    roll($("s-paid"), s.paidTotal / 1e6);
    $("s-paid-sub").textContent = `${s.paidCount} payment${s.paidCount === 1 ? "" : "s"}`;
    $("s-guard").textContent = s.guardian;
    $("s-guard-sub").textContent = s.handedOver ? "since 18, with her own key" : "until Amara is 18";
    setMode(s.mode, `${esc(s.modeText)}<span class="label-long"> · replay</span>`);
    const k = lastKeyState(a);
    $("slip-parent").className = "slip" + (k.parent.retired ? " retired" : "");
    $("slip-parent").innerHTML = `<span class="gen">GUARDIAN · GENERATION 1</span><b>The parent's sheet</b><span class="badge ${k.parent.cls}">${esc(k.parent.status)}</span>${chainCells(0)}<span class="gen">67 hash chains · 0 revealed</span>`;
    $("slip-child").innerHTML = `<span class="gen">${esc(k.child.gen)}</span><b>${esc(k.child.title)}</b><span class="badge ${k.child.cls}">${esc(k.child.status)}</span>`;
    $("lanes").innerHTML = laneHTML(L, a);
    const evs = eventsAt(L, a), e = evs[evs.length - 1];
    $("event").innerHTML = e ? `<p class="small muted">Age ${fmtAge(e.age)} ${e.drill ? '· <span class="badge drill">Drill</span>' : ""}</p><p style="margin:4px 0 8px">${esc(e.title)}</p><div style="display:flex;flex-wrap:wrap;gap:4px 12px">${e.txs.slice(-3).map((t) => txLink(t.hash, t.refused ? "refused · " + t.hash.slice(0, 10) : undefined)).join("")}</div>` : "";
    const j = journalAt(L, a);
    const key = j.map((x) => x.seq).join();
    if (key !== lastJournal) {
      $("journal").innerHTML = j.length ? j.map((x) => `<li><span class="t">#${x.seq}</span><span class="k-${esc(x.kind)}">${esc(x.summary)}</span></li>`).join("") : `<li><span class="t"></span><span class="muted">Nothing yet. The agent writes here from the first term.</span></li>`;
      lastJournal = key;
    }
    try { history.replaceState(null, "", "/?age=" + a.toFixed(1)); } catch {}
  }

  let timer = null;
  const stop = () => { clearInterval(timer); timer = null; $("play").textContent = "▶ Play 18 years"; $("play").setAttribute("aria-pressed", "false"); };
  $("play").onclick = () => {
    if (timer) return stop();
    if (a >= END - 0.05) update(START);
    $("play").textContent = "❚❚ Pause"; $("play").setAttribute("aria-pressed", "true");
    timer = setInterval(() => { const n = Math.min(END, a + 0.04); update(n); if (n >= END) stop(); }, 110);
  };
  $("range").oninput = (e) => { stop(); update(Number(e.target.value), { fromPlay: true }); };
  $("sign").onclick = () => {
    const chains = $("slip-parent").querySelector(".chains");
    lightChains(chains);
    $("sign-note").innerHTML = `That is what a signature looks like on paper: 67 hash chains revealed, then the sheet is used up and the next one takes over. In this life it was never needed. <a href="/try/qday" data-link>See it move a real trust on Diana</a>.`;
  };
  update(a);
  return () => stop();
}

function intro(L) {
  return `<div class="intro">
    <div class="lede"><h1>School fees that reach the school. For eighteen years, and past Q-Day.</h1>
      <p>${L ? `This is Amara's trust, replayed from a real run on QoreChain's testnet: ${esc(L.totals.events)} events and ${esc(L.totals.transactions)} transactions, each one linked.` : "Loading Amara's trust from the saved run on QoreChain's testnet."} Drag the years, or try it yourself.</p></div>
    <div class="doors"><a class="btn sec small" href="/try/uncle" data-link>Be the uncle</a><a class="btn sec small" href="/try/school" data-link>Be the school</a><a class="btn sec small" href="/try/float" data-link>Spend the float</a><a class="btn sec small" href="/try/qday" data-link>Q-Day drill</a></div>
  </div>
  <div class="proof" id="proof" aria-label="Three figures from saved runs">${proofTiles(proofData)}</div>`;
}

// Three headline figures, each read from a saved run on Diana (GET /api/proof), each one a door.
let proofData = null;
function proofTiles(P) {
  if (!P) return `<a href="/try/qday" data-link><b>…</b><span>Reading the saved Q-Day drill.</span></a><a href="/agent" data-link><b>…</b><span>Reading the agent's attack cases.</span></a><a href="/try/float" data-link><b>…</b><span>Reading the float's rules.</span></a>`;
  const q = P.qday, e = P.evals, l = P.live;
  return `<a href="/try/qday" data-link>${q ? `<b>${esc(fusd(q.attackerMoved))} <small>fUSD taken</small></b><span>An attacker held the parent's post-quantum key and tried ${esc(String(q.theftsRefused).split("/")[1] ?? "5")} thefts. All refused. An ordinary vault lost ${esc(fusd(q.baselineDrained))} of ${esc(fusd(BigInt(q.baselineDrained) + BigInt(q.baselineLeft ?? 0)))} fUSD.</span>` : `<b>Q-Day</b><span>The drill hasn't been saved on this server yet. Open it to see the steps.</span>`}</a>
    <a href="/agent" data-link>${e ? `<b>${esc(e.wrong)} <small>wrong payments</small></b><span>In ${esc(e.cases)} injection and forgery cases. The vault checks every payment, whatever the model says.${l ? ` The live model (${esc(l.model)}) chose the right action in ${esc(l.correct)}.` : ""}</span>` : `<b>Agent</b><span>The attack cases haven't been run on this server yet.</span>`}</a>
    <a href="/try/float" data-link>${P.float ? `<b>${esc(fusd(P.float.perTx))} <small>fUSD a payment</small></b><span>The most Amara's float can spend at once. QoreChain's own spending rules refuse the rest. Try to break them.</span>` : `<b>Float</b><span>The sandbox float isn't set up on this server.</span>`}</a>`;
}
async function loadProof(app) {
  try { proofData = await get("/api/proof", { ttl: 60_000 }); } catch { return; }
  const el = app.querySelector("#proof");
  if (el) el.innerHTML = proofTiles(proofData);
}

function laneHTML(L, a) {
  const rows = lanes(L, a);
  const nowCol = Math.floor(a) - 10;
  const ages = `<div class="lane ages"><span></span>${Array.from({ length: 18 }, (_, i) => `<span>${10 + i}</span>`).join("")}</div>`;
  return ages + rows.map((r) => `<div class="lane"><span>${esc(r.label)}</span>${r.cells.map((c, i) => (c === null ? `<div class="cell none"></div>` : `<div class="cell${i === nowCol ? " now" : ""}">${c.map((x) => `<i class="${x}"></i>`).join("")}</div>`)).join("")}</div>`).join("");
}
