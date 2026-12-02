// Try · Q-Day drill: the recorded run of spike S2, stepped through, with balances re-read live from Diana.
import { get } from "../lib/api.js";
import { esc, money, txLink, addrLink, loading, failed, drill, roll, chainCells, lightChains, fusd } from "../lib/ui.js";
import { setMode } from "../app.js";

const PLAIN = {
  normal: "The school sends a signed invoice. The agent checks it and the vault pays. Every signature is ML-DSA-87.",
  playbook: "Years earlier, the parent signed one rule: if Q-Day mode ever starts, keep paying this school, this much, each term.",
  qday: "Someone announces a working attack on the signatures. Any signature made from now on could be forged, so the vault stops trusting new ones. This mode can't be switched off.",
  thefts: "The attacker has the parent's own post-quantum key. Every power that needs a new signature is now closed.",
  "playbook-pays": "No new signature needed: the rule the parent signed before Q-Day pays the school.",
  baseline: "For comparison, an ordinary vault that only checks pqcVerify. The same stolen key takes everything in one transaction.",
  migrate: "The parent takes the printed Last Key out of the drawer. It uses hashes only, no lattice and no curve, and moves the trust to a new vault.",
  successor: "The new vault keeps paying the school the next term.",
};

export default async function qday(app) {
  setMode("normal", "Normal mode<span class=\"label-long\"> · drill</span>");
  app.innerHTML = `<div class="fade"><div class="intro"><div class="lede"><h1>Q-Day drill</h1></div></div>${loading(460)}</div>`;
  let Q;
  try { Q = await get("/api/qday", { ttl: 20_000 }); }
  catch (e) { app.querySelector(".skel").outerHTML = failed(e.message); app.querySelector("[data-retry]").onclick = () => qday(app); return; }

  const live = Q.live ?? {};
  const drained = Q.baselineDrained?.drained ?? "0";
  app.innerHTML = `<div class="fade">
    <div class="intro"><div class="lede"><h1>Q-Day drill ${drill()}</h1><p>A recorded run on Diana, stepped through. On mainnet the trigger would be QoreChain governance declaring the signature scheme broken, or the agent seeing it. Here the agent raised it on purpose.</p></div>
      <div class="doors"><button class="btn" type="button" id="next">Start the drill</button><button class="btn sec" type="button" id="all">Show every step</button></div></div>
    <div class="vs" style="margin-bottom:18px">
      <section class="panel"><header><h3>Burse vault</h3><p>${addrLink(Q.vault)}</p></header><p class="small muted">Taken by the attacker</p><div class="counter ok" id="c-burse" data-v="0">0.00</div><p class="small muted" style="margin-top:8px">Thefts refused: <b id="c-refused">0</b> of 5</p><p class="small muted">Holds now: ${live.vault != null ? money(live.vault) : "—"}${Q.successor ? " (moved to a new vault)" : ""}</p></section>
      <section class="panel"><header><h3>Ordinary vault</h3><p>${addrLink(Q.baseline)}</p></header><p class="small muted">Taken by the attacker</p><div class="counter bad" id="c-base" data-v="0">0.00</div><p class="small muted" style="margin-top:8px">pqcVerify only, same stolen key</p><p class="small muted">Holds now: ${live.baseline != null ? money(live.baseline) : "—"}</p></section>
    </div>
    <div class="grid">
      <aside class="keys">
        <h3>The parent's Last Key</h3>
        <div class="slip" id="lk"><span class="gen">LAST KEY · GENERATION 1 · 67 HASH CHAINS</span><b>Printed on paper, in a drawer</b><span class="badge key" id="lk-badge">Unused</span>${chainCells(0)}</div>
        <p class="note">A Winternitz one-time key (w = 16, 67 hash chains) over keccak256. A quantum computer that breaks lattices doesn't break it.</p>
        ${live.error ? `<p class="note">${esc(live.error)}</p>` : live.readAt ? `<p class="note">Balances read from Diana at ${esc(new Date(live.readAt).toLocaleTimeString())}.</p>` : ""}
        ${Q.successor ? `<dl class="kv"><dt>New vault</dt><dd>${addrLink(Q.successor)}</dd><dt>Its balance</dt><dd>${live.successor != null ? money(live.successor) : "—"}</dd></dl>` : ""}
      </aside>
      <div class="col"><section class="panel"><header><h3>Eight steps</h3><p id="where">Press Start.</p></header><div class="timeline" id="tl"></div></section></div>
    </div></div>`;

  const $ = (id) => app.querySelector("#" + id);
  let shown = 0;
  const refusedN = (n) => Q.steps.slice(0, n).flatMap((s) => (s.key === "thefts" ? s.txs : [])).filter((t) => t.refused).length;

  function paint() {
    $("tl").innerHTML = Q.steps.map((s, i) => {
      const cls = i >= shown ? "future" : s.key === "thefts" || s.key === "baseline" ? "k-refused" : s.key === "qday" ? "k-drill" : s.key === "migrate" ? "k-sunset" : "k-paid";
      return `<div class="ev ${cls} ${i === shown - 1 ? "current" : ""}"><div class="yr">${i + 1}</div><div class="dot"></div><div class="body">
        <p>${esc(s.title)}</p>
        ${i < shown ? `<p class="small muted">${esc(PLAIN[s.key] ?? "")}</p>
          ${s.key === "thefts" ? `<div class="stack" style="gap:4px">${s.txs.map((t) => `<div class="theft"><span class="badge bad">Refused</span><div><p>${esc(t.what.replace(/^THEFT \d: /, "").replace(/^./, (c) => c.toUpperCase()))}</p><p class="d">${esc(t.why ?? "")} ${txLink(t.hash)}</p></div></div>`).join("")}</div>`
          : `<div class="txs">${s.txs.map((t) => txLink(t.hash, t.refused ? "refused" : undefined)).join("")}</div>`}` : ""}
      </div></div>`;
    }).join("");
    $("where").textContent = shown ? `Step ${shown} of ${Q.steps.length}` : "Press Start.";
    const reached = (k) => Q.steps.findIndex((s) => s.key === k) < shown;
    if (reached("qday")) setMode("qday", "Q-Day mode<span class=\"label-long\"> · drill</span>"); else setMode("normal", "Normal mode<span class=\"label-long\"> · drill</span>");
    $("c-refused").textContent = refusedN(shown);
    roll($("c-burse"), Number(fusd(Q.attackerMoved ?? 0)));
    roll($("c-base"), reached("baseline") ? Number(fusd(drained)) : 0);
    const lkOn = reached("migrate");
    if (lkOn && !$("lk").dataset.lit) { $("lk").dataset.lit = "1"; lightChains($("lk").querySelector(".chains")); $("lk-badge").textContent = "Used once · trust moved"; }
    const nb = $("next");
    nb.textContent = shown === 0 ? "Start the drill" : shown >= Q.steps.length ? "Start again" : "Next step";
  }
  $("next").onclick = () => {
    if (shown >= Q.steps.length) { shown = 0; delete $("lk").dataset.lit; lightChains($("lk").querySelector(".chains"), false); $("lk-badge").textContent = "Unused"; }
    else shown++;
    paint();
    app.querySelectorAll(".ev")[Math.max(0, shown - 1)]?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "nearest" });
  };
  $("all").onclick = () => { shown = Q.steps.length; paint(); };
  paint();
  return () => setMode("normal", "Normal mode<span class=\"label-long\"> · testnet</span>");
}
