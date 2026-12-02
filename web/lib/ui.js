// Small view helpers. Every value from the server or the chain goes through esc() before it joins HTML.
export const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
// QoreChain's explorer opens mainnet unless told otherwise: ?network=testnet selects Diana.
export const EXPLORER = "https://explore.qore.network";
const NET = "?network=testnet";

/** fUSD base units (6 decimals) → "0.20". */
export const fusd = (units, dp = 2) => (Number(units) / 1e6).toFixed(dp);
export const money = (units, dp = 2) => `<span class="amount">${fusd(units, dp)}<small>fUSD</small></span>`;
export const short = (h, n = 6) => (h ? `${String(h).slice(0, n + 2)}…${String(h).slice(-4)}` : "");
const ARROW = `<svg viewBox="0 0 10 10" aria-hidden="true"><path d="M3 1h6v6M9 1 1 9" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>`;
export const txLink = (hash, label) =>
  hash ? `<a class="tx" href="${EXPLORER}/tx/${esc(hash)}${NET}" target="_blank" rel="noopener" title="Open on the Diana explorer">${esc(label ?? short(hash))}${ARROW}</a>` : "";
export const addrLink = (a, label) => (a ? `<a class="tx" href="${EXPLORER}/address/${esc(a)}${NET}" target="_blank" rel="noopener">${esc(label ?? short(a))}${ARROW}</a>` : "");
export const age = (a) => (a == null ? "" : Number(a).toFixed(1));

/** The three states every screen has: loading, empty, error. Each with one plain sentence and one action. */
export const loading = (h = 220) => `<div class="skel" style="height:${h}px" aria-label="Loading"></div>`;
export const empty = (text, action = "") => `<div class="state"><p>${esc(text)}</p>${action}</div>`;
export const failed = (text, retry = true) =>
  `<div class="state error" role="alert"><p>${esc(text)}</p>${retry ? `<button class="btn small sec" type="button" data-retry>Try again</button>` : ""}</div>`;

export const drill = (text = "Drill") => `<span class="badge drill" title="Simulated: the real trigger is described next to it">${esc(text)}</span>`;

/** A number that rolls to its new value (respects reduced motion). */
export function roll(el, to, fmt = (x) => x.toFixed(2)) {
  if (!el) return;
  const from = Number(el.dataset.v ?? to);
  el.dataset.v = to;
  if (matchMedia("(prefers-reduced-motion: reduce)").matches || from === to) { el.textContent = fmt(to); return; }
  const t0 = performance.now(), dur = 600;
  const tick = (t) => {
    const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3);
    el.textContent = fmt(from + (to - from) * e);
    if (k < 1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

/** Light the 67 chains of a Last Key one after another (about 28ms each). */
export function lightChains(container, on = true) {
  const cells = [...container.querySelectorAll("i")];
  cells.forEach((c) => c.classList.remove("lit"));
  if (!on) return;
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  cells.forEach((c, i) => (reduce ? c.classList.add("lit") : setTimeout(() => c.classList.add("lit"), i * 28)));
}
export const chainCells = (lit = 0) => `<div class="chains" aria-hidden="true">${Array.from({ length: 67 }, (_, i) => `<i class="${i < lit ? "lit" : ""}"></i>`).join("")}</div>`;
