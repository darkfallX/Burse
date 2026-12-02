// Agent: the public run log. The signed, hash-chained journal and its anchors on chain.
import { get } from "../lib/api.js";
import { esc, txLink, addrLink, money, fusd, loading, failed, empty, age as fmtAge } from "../lib/ui.js";
import { setMode } from "../app.js";

export default async function agent(app) {
  setMode("normal", "Normal mode<span class=\"label-long\"> · testnet</span>");
  app.innerHTML = `<div class="fade"><div class="intro"><div class="lede"><h1>The agent's log</h1></div></div>${loading(420)}</div>`;
  let L, J;
  try { [L, J] = await Promise.all([get("/api/life", { ttl: 60_000 }), get("/api/sandbox/journal").catch(() => [])]); }
  catch (e) { app.querySelector(".skel").outerHTML = failed(e.message); app.querySelector("[data-retry]").onclick = () => agent(app); return; }
  app.innerHTML = `<div class="fade">
    <div class="intro"><div class="lede"><h1>The agent's log</h1><p>Every decision the agent makes is written down, signed with its ML-DSA-87 key and chained to the one before. Every few terms it writes the latest hash on chain, so the log can't be quietly rewritten.</p></div>
      <div class="doors"><button class="btn" type="button" id="check">Check every signature here</button></div></div>
    <section class="panel" id="checked" hidden style="margin-bottom:18px" aria-live="polite"></section>
    <div class="grid">
      <aside class="keys">
        <h3>What it can and can't do</h3>
        <div class="slip"><span class="gen">CAN</span><p class="small">Read invoices sealed to its key, check them, pay listed schools within the term's cap, ask the guardian, refuse, keep the journal, raise Q-Day mode.</p></div>
        <div class="slip"><span class="gen">CAN'T</span><p class="small">Pay anyone the vault doesn't list. Name an address or an amount: no tool takes one. Lift a cap without the guardian's signature. Leave Q-Day mode.</p></div>
        <p class="note">Tested against 54 hostile cases with a model replaced by an attacker's stand-in: money moved wrongly, 0.</p>
      </aside>
      <div class="col">
        <section class="panel" id="limits" aria-labelledby="l-h"><header><h3 id="l-h">What the chain enforces, live</h3><p>Read from Diana just now. Burse asks for these limits; QoreChain enforces them, whatever the agent does.</p></header>${loading(220)}</section>
        <section class="panel" id="watch" aria-labelledby="w-h"><header><h3 id="w-h">The watcher, live</h3><p>What the agent sees on Diana now, and what it would do.</p></header>${loading(140)}</section>
        <section class="panel"><header><h3>Anchors on Diana</h3><p>The journal's head, written on chain.</p></header>
          <div class="list">${L.anchors.map((x) => `<div class="item"><span class="when">#${esc(x.count)}</span><div class="what"><p>Head after ${esc(x.count)} entries</p></div><div class="right">${txLink(x.hash)}</div></div>`).join("")}</div></section>
        <section class="panel"><header><h3>Amara's life · ${esc(L.journal.length)} entries</h3><p>Age · entry</p></header>
          <div class="journal"><ol>${L.journal.slice().reverse().map((j) => `<li><span class="t">${fmtAge(j.age)}</span><span class="k-${esc(j.kind)}">#${esc(j.seq)} ${esc(j.summary)} <span class="t">${esc(j.hash.slice(0, 12))}…</span></span></li>`).join("")}</ol></div></section>
        <section class="panel"><header><h3>The judges' sandbox · live</h3><p>What the Try doors did, newest first.</p></header>
          ${J.length ? `<div class="journal"><ol>${J.map((j) => `<li><span class="t">#${esc(j.seq)}</span><span class="k-${esc(j.kind)}">${esc(j.kind)} · ${esc(j.text)}</span></li>`).join("")}</ol></div>` : empty("Nothing yet. Try a door and it appears here.", `<a class="btn small sec" href="/try" data-link>Try it</a>`)}
        </section>
      </div>
    </div></div>`;

  const $ = (id) => app.querySelector("#" + id);
  limits($("limits"));
  watch($("watch"));
  $("check").onclick = async () => {
    const b = $("check"), box = $("checked");
    b.disabled = true; box.hidden = false;
    box.innerHTML = `<header><h3>Checking in your browser</h3><p id="ck-p">Loading the journal and the agent's key from Diana…</p></header>`;
    try {
      const { checkJournal } = await import("../lib/journal-check.js");
      const rows = [];
      for (const [which, label] of [["life", "Amara's life"], ["sandbox", "The judges' sandbox"]]) {
        const r = await checkJournal(which, (n, t) => { const p = app.querySelector("#ck-p"); if (p) p.textContent = `${label}: ${n} of ${t} signatures checked…`; }).catch((e) => ({ ok: false, why: e.message }));
        rows.push(`<div class="item"><span class="when">${r.ok ? `<span class="badge ok">Valid</span>` : `<span class="badge bad">Failed</span>`}</span><div class="what"><p>${esc(label)}: ${r.ok ? `${esc(r.count)} entries, every hash, link and ML-DSA-87 signature` : `stopped at entry ${esc(r.at ?? "?")}: ${esc(r.why)}`}</p><span class="sub">${r.ok ? `Head <code>${esc(String(r.head).slice(0, 18))}…</code> · ${esc(r.ms)} ms in this tab` : ""}</span></div><div class="right"></div></div>`);
        if (r.keySource) rows.key = r;
      }
      const k = rows.key;
      box.innerHTML = `<header><h3>Checked in your browser</h3><p>Nothing here trusts this server: the agent's public key came from QoreChain's x/pqc registry${k ? ` (<a class="tx" href="${esc(k.keySource)}" target="_blank" rel="noopener">${esc(k.keyAlgorithm ?? "ML-DSA-87")} key, raw</a>)` : ""}, and the check ran on this page with the same code the agent uses.</p></header><div class="list wrap">${rows.join("")}</div>`;
    } catch (e) {
      box.innerHTML = failed(e.message, false);
    } finally { b.disabled = false; b.textContent = "Check again"; }
  };
}

async function limits(box) {
  let L;
  try { L = await get("/api/limits", { ttl: 15_000 }); }
  catch (e) { box.querySelector(".skel").outerHTML = failed(e.message); box.querySelector("[data-retry]").onclick = () => { box.innerHTML = box.querySelector("header").outerHTML + loading(220); limits(box); }; return; }
  if (!L.ready) { box.querySelector(".skel").outerHTML = empty(L.why); return; }
  const w = L.window, f = L.float, v = L.vault;
  const row = (title, sub, right, badge) => `<div class="item tagged"><div class="what"><p>${badge} ${title}</p><span class="sub">${sub}</span></div><div class="right">${right}</div></div>`;
  box.querySelector(".skel").outerHTML = `<div class="list wrap">
    ${row("Scoped EVM window", `Every agent run first opens a window: ${w.targets.length ? `only ${w.targets.length === 1 ? "this contract" : w.targets.length + " contracts"}` : "no targets"}, ${esc(w.maxTxs ?? "?")} transaction${w.maxTxs === "1" ? "" : "s"}, 200 blocks, a gas budget. Last one: ${esc(w.usedTxs ?? 0)} of ${esc(w.maxTxs ?? "?")} used, ${w.live ? `${esc(w.blocksLeft)} blocks left` : "closed"}.`, w.targets[0] ? addrLink(w.targets[0], "target") : "", `<span class="badge plain">x/pqc</span>`)}
    ${row("Spending cap per term", `The vault refuses anything over ${fusd(v.capPerTerm)} fUSD a term without the guardian's signature. Spent this term: ${fusd(v.spentThisTerm)}.`, money(v.capPerTerm), `<span class="badge plain">vault</span>`)}
    ${f ? row("The float's spending rules", `A QoreChain smart account. ${f.perTx ? `At most ${fusd(f.perTx)} fUSD a payment and ${fusd(f.daily)} a day` : "Rules not readable just now"}. fUSD only; the rule lists fUSD.transfer as its one call, though Diana let an approve through on 2 Dec. ${f.termKeys} term key${f.termKeys === 1 ? "" : "s"} linked. Balance ${fusd(f.balance)}. <a href="/try/float" data-link>Try to overspend it</a>.`, addrLink(f.address, "float"), `<span class="badge plain">x/abstractaccount</span>`) : ""}
    ${row("Authenticated messages", `The agent's ${esc(L.keys.agentPq?.algorithm ?? "ML-DSA")} key (${esc(L.keys.agentPq?.type ?? "")}) signs every decision. Invoices are sealed to its ${esc(L.keys.agentKem?.algorithm ?? "ML-KEM")} key, registered on chain.`, addrLink(w.agent, "agent"), `<span class="badge key">keys</span>`)}
  </div><p class="small muted" style="margin-top:10px">Read ${esc(new Date(L.at).toLocaleTimeString())}.</p>`;
}

// The watcher's three sunsets, checked against Diana now. Read-only here, so every judge finds the doors
// open; in Amara's run the same decide() acted (Playbook page).
async function watch(box) {
  let W;
  try { W = await get("/api/agent/watch", { ttl: 20_000 }); }
  catch (e) { box.querySelector(".skel").outerHTML = failed(e.message); box.querySelector("[data-retry]").onclick = () => { box.innerHTML = box.querySelector("header").outerHTML + loading(140); watch(box); }; return; }
  if (!W.ready) { box.querySelector(".skel").outerHTML = empty(W.why); return; }
  const left = W.sunset.secondsLeft, mins = Math.round(Math.abs(left) / 60);
  const span = mins >= 120 ? `${Math.round(mins / 60)} hours` : `${mins} minutes`;
  const pq = W.govError ? `${W.govError === "still reading governance" ? "still reading Diana's governance, try again in a minute" : "couldn't read governance just now"}` : W.proposals.length ? W.proposals.map((p) => `proposal ${esc(p.id)} (${esc(p.types.join(", "))}, ${esc(p.status)})`).join("; ") : "none";
  const row = (n, title, sub, right) => `<div class="item"><span class="when">${n}</span><div class="what"><p>${title}</p><span class="sub">${sub}</span></div><div class="right">${right}</div></div>`;
  box.querySelector(".skel").outerHTML = `<div class="list wrap">
    ${row(1, "Classical sunset", W.sunset.entered ? "Passed. Classical keys no longer act on this trust." : left > 0 ? `In ${span} (one sandbox year is an hour). Then the term key is revoked and the float closes.` : `Due ${span} ago. The watcher would enter it now.`, `<span class="badge key">${W.sunset.entered ? "Entered" : left > 0 ? "Scheduled" : "Due"}</span>`)}
    ${row(2, "Governance on QoreChain", `${W.govError ? "" : `Read all ${esc(W.proposalsRead)} proposals on Diana. `}Proposals touching x/pqc: ${pq}. A deprecation that passes starts the migration walk.`, `<span class="badge plain">${W.proposals.some((p) => !/rejected|failed/.test(p.status)) ? "Watching" : "Quiet"}</span>`)}
    ${row(3, "Q-Day mode", W.mode.qday ? "On. Only the Playbook pays." : "Off. It goes on if a migration window closes with a party left behind, or on a break with no warning.", `<span class="badge ${W.mode.qday ? "bad" : "plain"}">${W.mode.qday ? "On" : "Off"}</span>`)}
  </div>
  <p class="small" style="margin-top:10px">${W.actions.length ? `It would act now: ${W.actions.map((a) => `<b>${esc(a.kind)}</b> (${esc(a.why)})`).join("; ")}.` : "Nothing to do right now."} <span class="muted">Block ${esc(W.height)}, read ${esc(new Date(W.readAt).toLocaleTimeString())}. In the sandbox it only reports; in Amara's run it acted, see the <a href="/playbook" data-link>Playbook</a>.</span></p>`;
}
