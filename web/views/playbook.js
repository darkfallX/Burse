// Playbook: what happens if signatures break. The pre-signed rules, Q-Day mode, the Last Keys.
import { get } from "../lib/api.js";
import { esc, money, txLink, addrLink, loading, failed, drill, fusd } from "../lib/ui.js";
import { setMode } from "../app.js";

export default async function playbook(app) {
  setMode("normal", "Normal mode<span class=\"label-long\"> · replay</span>");
  app.innerHTML = `<div class="fade"><div class="intro"><div class="lede"><h1>If something goes badly wrong</h1></div></div>${loading(380)}</div>`;
  let L, Q;
  try { [L, Q] = await Promise.all([get("/api/life", { ttl: 60_000 }), get("/api/qday", { ttl: 20_000 })]); }
  catch (e) { app.querySelector(".skel").outerHTML = failed(e.message); app.querySelector("[data-retry]").onclick = () => playbook(app); return; }
  const setup = L.events.find((e) => e.key === "setup");
  const pbTx = setup?.txs.find((t) => /setPlaybook/.test(t.what));
  app.innerHTML = `<div class="fade">
    <div class="intro"><div class="lede"><h1>If something goes badly wrong</h1><p>A trust that lasts eighteen years will outlive today's signatures. Burse plans for three sunsets. The worst is a sudden break: then no new signature counts, and the money still reaches the school.</p></div>
      <div class="doors"><a class="btn" href="/try/qday" data-link>Run the Q-Day drill</a></div></div>
    <div class="row2">
      <section class="panel"><header><h3>The Playbook</h3><span class="badge ok">Pays in Q-Day mode</span></header>
        <div class="chip stack">
          <p style="font-family:var(--font-head);font-size:1.15rem">“Pay Amara's school fees before anything else. Tell my sister first.”</p>
          <dl class="kv"><dt>Rule</dt><dd>Crown Secondary School, ${money(200_000)} a term, Year 7 to Year 12</dd><dt>Signed</dt><dd>by the parent, ML-DSA-87, at Amara's age ${esc(setup?.age.toFixed(1))}</dd><dt>Counts after</dt><dd>30 days (scaled), so a forger can't plant a fresh one</dd><dt>Transaction</dt><dd>${txLink(pbTx?.hash)}</dd></dl>
        </div>
        <p class="note" style="margin-top:14px">In Q-Day mode the vault trusts only what was signed before it began. The Playbook is the parent's last word, written while signatures still meant something.</p>
      </section>
      <section class="panel"><header><h3>The drill, on Diana</h3>${drill()}</header>
        <div class="vs">
          <div class="chip"><small class="muted">Attacker with the parent's own key, against Burse</small><div class="counter ok">${fusd(Q.attackerMoved ?? 0)}</div><p class="small muted">fUSD moved · ${esc(Q.theftsRefused)} thefts refused</p></div>
          <div class="chip"><small class="muted">The same key, against a pqcVerify-only vault</small><div class="counter bad">100%</div><p class="small muted">${fusd(Q.baselineDrained?.drained ?? 0)} of ${fusd(Q.baselineDrained?.drained ?? 0)} fUSD drained</p></div>
        </div>
        <p class="note" style="margin-top:14px">Drill: nobody has broken ML-DSA. The "attacker" holds this demo trust's parent key, which we published on purpose. The real trigger would be a broken signature scheme, or a chain migration a party misses.</p>
      </section>
    </div>
    <section class="panel" style="margin-top:18px"><header><h3>Three sunsets</h3><p>Each one is written into the vault, not into a promise.</p></header>
      <div class="list">
        <div class="item"><span class="when">1</span><div class="what"><p>Classical keys retire on NIST's calendar</p><span class="sub">At the date the float's classical term key stops working and the float closes for good. In Amara's life: age 15.</span></div><div class="right"><span class="badge key">Scheduled</span>${txLink(L.events.find((e) => e.key === "sunset-1")?.txs[1]?.hash)}</div></div>
        <div class="item"><span class="when">2</span><div class="what"><p>QoreChain deprecates a signature algorithm</p><span class="sub">The agent watches governance, tells every party, and walks them to a new key before the window closes. If someone will miss it, it raises Q-Day mode.</span></div><div class="right">${drill()}${txLink(L.events.find((e) => e.key === "sunset-2")?.txs[0]?.hash)}</div></div>
        <div class="item"><span class="when">3</span><div class="what"><p>A sudden break, with no warning</p><span class="sub">Q-Day mode: new signatures stop counting, the Playbook keeps paying, and a paper Last Key moves the trust to a fresh vault.</span></div><div class="right"><a class="btn small sec" href="/try/qday" data-link>See it</a></div></div>
      </div>
    </section></div>`;
}
