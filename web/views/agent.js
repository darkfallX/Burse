// Agent: the public run log. The signed, hash-chained journal and its anchors on chain.
import { get } from "../lib/api.js";
import { esc, txLink, loading, failed, empty, age as fmtAge } from "../lib/ui.js";
import { setMode } from "../app.js";

export default async function agent(app) {
  setMode("normal", "Normal mode<span class=\"label-long\"> · testnet</span>");
  app.innerHTML = `<div class="fade"><div class="intro"><div class="lede"><h1>The agent's log</h1></div></div>${loading(420)}</div>`;
  let L, J;
  try { [L, J] = await Promise.all([get("/api/life", { ttl: 60_000 }), get("/api/sandbox/journal").catch(() => [])]); }
  catch (e) { app.querySelector(".skel").outerHTML = failed(e.message); app.querySelector("[data-retry]").onclick = () => agent(app); return; }
  app.innerHTML = `<div class="fade">
    <div class="intro"><div class="lede"><h1>The agent's log</h1><p>Every decision the agent makes is written down, signed with its ML-DSA-87 key and chained to the one before. Every few terms it writes the latest hash on chain, so the log can't be quietly rewritten.</p></div>
      <div class="doors"><span class="badge plain">verify it: node scripts/verify-life.mjs</span></div></div>
    <div class="grid">
      <aside class="keys">
        <h3>What it can and can't do</h3>
        <div class="slip"><span class="gen">CAN</span><p class="small">Read invoices sealed to its key, check them, pay listed schools within the term's cap, ask the guardian, refuse, keep the journal, raise Q-Day mode.</p></div>
        <div class="slip"><span class="gen">CAN'T</span><p class="small">Pay anyone the vault doesn't list. Name an address or an amount: no tool takes one. Lift a cap without the guardian's signature. Leave Q-Day mode.</p></div>
        <p class="note">Tested against 54 hostile cases with a model replaced by an attacker's stand-in: money moved wrongly, 0.</p>
      </aside>
      <div class="col">
        <section class="panel"><header><h3>Anchors on Diana</h3><p>The journal's head, written on chain.</p></header>
          <div class="list">${L.anchors.map((x) => `<div class="item"><span class="when">#${esc(x.count)}</span><div class="what"><p>Head after ${esc(x.count)} entries</p></div><div class="right">${txLink(x.hash)}</div></div>`).join("")}</div></section>
        <section class="panel"><header><h3>Amara's life · ${esc(L.journal.length)} entries</h3><p>Age · entry</p></header>
          <div class="journal"><ol>${L.journal.slice().reverse().map((j) => `<li><span class="t">${fmtAge(j.age)}</span><span class="k-${esc(j.kind)}">#${esc(j.seq)} ${esc(j.summary)} <span class="t">${esc(j.hash.slice(0, 12))}…</span></span></li>`).join("")}</ol></div></section>
        <section class="panel"><header><h3>The judges' sandbox · live</h3><p>What the Try doors did, newest first.</p></header>
          ${J.length ? `<div class="journal"><ol>${J.map((j) => `<li><span class="t">#${esc(j.seq)}</span><span class="k-${esc(j.kind)}">${esc(j.kind)} · ${esc(j.text)}</span></li>`).join("")}</ol></div>` : empty("Nothing yet. Try a door and it appears here.", `<a class="btn small sec" href="/try" data-link>Try it</a>`)}
        </section>
      </div>
    </div></div>`;
}
