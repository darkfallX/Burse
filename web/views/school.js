// Try · Be the school: sign an invoice in this browser with the demo school's published ML-DSA-87 key.
// The agent checks it and pays on Diana. Then forge one with a key of your own: refused twice,
// by the agent and by the vault's pqcVerify on chain.
import { get, post } from "../lib/api.js";
import { esc, money, txLink, addrLink, loading, failed, short, fusd } from "../lib/ui.js";
import { setMode } from "../app.js";

export default async function school(app) {
  setMode("normal", "Normal mode<span class=\"label-long\"> · sandbox</span>");
  app.innerHTML = `<div class="fade">
    <div class="intro"><div class="lede"><h1>Be the school</h1><p>You are the sandbox school's bursar. Your browser holds the school's post-quantum key: we published it on purpose, so you can sign as the school. Write an invoice, sign it, and watch the agent pay it on chain.</p></div></div>
    <div class="grid">
      <aside class="keys" id="side">${loading(300)}</aside>
      <div class="col">
        <section class="panel" aria-labelledby="w-h"><header><h3 id="w-h">The invoice</h3><p>Testnet fUSD, at demo scale.</p></header>
          <div class="stack">
            <div class="field"><span>Amount</span><div class="seg amounts" role="group" aria-label="Amount">${["0.01", "0.02", "0.03", "0.04", "0.05"].map((v, i) => `<button type="button" data-amt="${v}" aria-pressed="${i === 2}">${v}</button>`).join("")}</div></div>
            <label class="field"><span>What it's for</span><input id="note" maxlength="60" value="Science trip" autocomplete="off"></label>
            <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:4px">
              <button class="btn" type="button" id="go">Sign as the school</button>
              <button class="btn sec" type="button" id="forge">Forge it with my own key</button>
            </div>
          </div>
        </section>
        <section class="panel" aria-labelledby="p-h" id="progress" hidden><header><h3 id="p-h">What happens</h3><p id="p-sub"></p></header>
          <div class="steps" id="steps"></div>
          <div id="after" style="margin-top:14px"></div>
        </section>
      </div>
    </div></div>`;

  const $ = (id) => app.querySelector("#" + id);
  let amount = "0.03", busy = false;
  app.querySelectorAll("[data-amt]").forEach((b) => (b.onclick = () => { amount = b.dataset.amt; app.querySelectorAll("[data-amt]").forEach((x) => x.setAttribute("aria-pressed", String(x === b))); }));

  async function side() {
    try {
      const s = await get("/api/sandbox");
      if (!s.ready) { $("side").innerHTML = `<div class="state"><p>${esc(s.why)}</p></div>`; return s; }
      const left = BigInt(s.cap) - BigInt(s.spent);
      $("side").innerHTML = `<h3>The sandbox trust</h3>
        <p class="small muted">Live on Diana. One year here is one hour, so a term is 20 minutes.</p>
        <dl class="kv"><dt>Vault</dt><dd>${addrLink(s.vault)}</dd><dt>Balance</dt><dd>${money(s.balance)}</dd><dt>This term's cap</dt><dd>${money(s.cap)}</dd><dt>Left this term</dt><dd>${money(left)}</dd><dt>Pays</dt><dd>${esc(s.school.name)}</dd></dl>
        <div class="slip"><span class="gen">THE SCHOOL'S KEY · ML-DSA-87</span><b>Published on purpose</b><span class="badge key">${s.school.active ? "Listed · active" : "Listed · waiting"}</span><span class="gen" style="overflow-wrap:anywhere">seed ${esc(short(s.school.pqSeed, 10))}</span></div>
        ${s.recent.length ? `<div><p class="small muted" style="margin-bottom:6px">Recent payments</p>${s.recent.slice(0, 5).map((r) => `<div style="display:flex;justify-content:space-between;gap:8px;font-size:.85rem;padding:3px 0">${money(r.amount)}${txLink(r.tx)}</div>`).join("")}</div>` : ""}`;
      return s;
    } catch (e) {
      $("side").innerHTML = failed(e.message);
      $("side").querySelector("[data-retry]").onclick = side;
    }
  }
  await side();

  const STEPS = (forged) => [
    ["The server fills in this term and a fresh invoice number", ""],
    [forged ? "Your browser signs the on-chain fields with a key you just made up" : "Your browser signs the on-chain fields with the school's key", ""],
    ["Your browser seals the line items to the agent's ML-KEM-1024 key, read from Diana", ""],
    ["Your browser signs the sealed envelope", ""],
    ["The agent checks it, then pays through the vault", ""],
  ];
  function paint(list, states) {
    $("steps").innerHTML = list.map(([t, d], i) => `<div class="step ${states[i] ?? "wait"}"><div><p>${esc(t)}</p>${d ? `<p class="d">${d}</p>` : ""}</div></div>`).join("");
  }

  async function run(forged) {
    if (busy) return;
    busy = true;
    $("go").disabled = $("forge").disabled = true;
    $("progress").hidden = false;
    $("after").innerHTML = "";
    $("p-sub").textContent = forged ? "A forgery: right fields, wrong key." : "Five steps, usually under a minute. Steps 2 to 4 run in this browser.";
    const list = STEPS(forged), st = ["run"];
    const set = (i, state, detail) => { st[i] = state; if (detail !== undefined) list[i][1] = detail; if (state === "done" && i + 1 < list.length) st[i + 1] = "run"; paint(list, st); };
    paint(list, st);
    $("progress").scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "nearest" });
    try {
      const [S, E, { keccak256, toUtf8Bytes, getBytes }] = await Promise.all([import("../lib/sign.js"), import("/pkg/envelope.mjs"), import("ethers")]);
      // The line items never leave this browser in the clear: the server only gets their hash.
      const note = $("note").value.trim().slice(0, 60) || "School costs";
      const units = String(Math.round(Number(amount) * 1e6));
      const items = [{ name: note, amount: units }];
      const itemsHash = E.itemsHashOf(items);
      const prep = await post("/api/try/school/prepare", { amount, itemsHash });
      set(0, "done", `Term ${esc(prep.invoice.periodIndex)} · invoice ${esc(short(prep.invoice.nonce, 6))} · ${esc(fusd(prep.invoice.amount))} fUSD`);
      if (prep.invoice.itemsHash !== itemsHash || prep.invoice.amount !== units) throw new Error("The server changed the amount or the items. Nothing was signed.");
      const digest = S.invoiceDigest(prep.invoice, prep.chainId);
      if (digest !== prep.chainDigest) throw new Error("The server's digest doesn't match the fields. Nothing was signed.");
      const key = forged ? S.forgerKey() : S.schoolKey(prep.schoolKeySeed);
      const chainSig = S.sign(key.secretKey, digest);
      set(1, "done", `Digest <code>${esc(short(digest, 10))}</code> recomputed here, then signed: a ${esc((chainSig.length - 2) / 2)}-byte ML-DSA-87 signature.`);
      const sealed = E.createEnvelope({
        type: "INVOICE", vault: prep.envelope.vault, from: prep.envelope.from, to: prep.envelope.to, expiresAt: prep.envelope.expiresAt,
        body: { invoice: prep.invoice, chainSig }, secret: { items, pdfHash: keccak256(toUtf8Bytes(note)), note },
        recipients: [{ mlkemPublicKey: getBytes(prep.agentKem) }],
      });
      set(2, "done", `${esc((sealed.seal.length - 2) / 2)} bytes sealed here. Only the agent's ML-KEM-1024 key can open them; the server never saw "${esc(note)}".`);
      const env = E.signEnvelope(sealed, key.secretKey);
      set(3, "done", `Envelope <code>${esc(short(E.envelopeDigest(env), 10))}</code> signed with ML-DSA-87.`);
      const r = await post("/api/try/school/submit", { id: prep.id, env });
      if (r.paid) {
        set(4, "done", `Paid ${esc(fusd(r.amount))} fUSD to the school. The vault checked the school's and the agent's ML-DSA-87 signatures on chain first. ${r.txs.map((t) => txLink(t.hash, /Window/.test(t.what) ? "window" : "payment")).join(" ")}`);
        $("after").innerHTML = `<div class="state"><p><span class="badge ok">Paid on Diana</span> Now try the other button: the same kind of invoice, signed with a key that isn't the school's.</p></div>`;
        side();
      } else {
        st[4] = "no"; list[4][1] = `The agent refused: ${esc(r.reasons.join("; "))}.`; paint(list, st);
        $("after").innerHTML = `<div class="state"><p>The agent caught it. But what if the agent itself were compromised and sent this straight to the vault?</p><button class="btn" type="button" id="force">Send it to the vault anyway</button></div>`;
        $("force").onclick = () => force(prep.id);
      }
    } catch (e) {
      const i = st.findIndex((x) => x === "run");
      if (i >= 0) { st[i] = "no"; list[i][1] = esc(e.message); paint(list, st); }
      $("after").innerHTML = failed(e.message, false);
    } finally {
      busy = false;
      $("go").disabled = $("forge").disabled = false;
    }
  }

  async function force(id) {
    const b = $("force");
    b.disabled = true; b.innerHTML = `<span class="spin"></span>Sending to the vault…`;
    try {
      const r = await post("/api/try/school/force", { id });
      $("after").innerHTML = `<div class="msg chain" style="border-radius:18px"><p><span class="badge bad">Refused on chain</span> The vault's pqcVerify said: <b>${esc(r.reason)}</b>. The transaction landed and reverted, and nothing moved.</p><p style="margin-top:8px">${r.txs.map((t) => txLink(t.hash, /Window/.test(t.what) ? "window" : "the refused payment")).join(" ")}</p></div>`;
    } catch (e) {
      $("after").innerHTML = failed(e.message, false);
    }
  }
  $("go").onclick = () => run(false);
  $("forge").onclick = () => run(true);
}
