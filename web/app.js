// Burse web app: a tiny router over plain ES modules (no build step).
const ROUTES = [
  ["/", "trust", () => import("./views/trust.js")],
  ["/payments", "payments", () => import("./views/payments.js")],
  ["/playbook", "playbook", () => import("./views/playbook.js")],
  ["/agent", "agent", () => import("./views/agent.js")],
  ["/try", "try", () => import("./views/try.js")],
  ["/try/uncle", "try", () => import("./views/uncle.js")],
  ["/try/school", "try", () => import("./views/school.js")],
  ["/try/qday", "try", () => import("./views/qday.js")],
  ["/try/float", "try", () => import("./views/float.js")],
  ["/replay", "trust", () => import("./views/replay.js")],
  ["/parent", "", () => import("./views/roles.js").then((m) => ({ default: m.parent }))],
  ["/school", "", () => import("./views/roles.js").then((m) => ({ default: m.school }))],
  ["/child", "", () => import("./views/roles.js").then((m) => ({ default: m.child }))],
];
const app = document.getElementById("app");
let cleanup = null;

/** The mode light in the top bar. Views set it to what the screen is showing. */
export function setMode(state, text) {
  const el = document.getElementById("mode");
  const changed = el.dataset.state !== state;
  el.dataset.state = state;
  document.getElementById("mode-text").innerHTML = text;
  if (changed) { el.classList.remove("pulse"); void el.offsetWidth; el.classList.add("pulse"); }
}

async function render() {
  const path = location.pathname.replace(/\/+$/, "") || "/";
  const route = ROUTES.find((r) => r[0] === path);
  document.querySelectorAll("[data-nav]").forEach((a) => (a.dataset.nav === route?.[1] ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current")));
  if (typeof cleanup === "function") cleanup();
  cleanup = null;
  if (!route) {
    app.innerHTML = `<div class="state"><h2>There's no page here.</h2><p class="muted">The address may be old.</p><a class="btn" href="/" data-link>Go to the trust</a></div>`;
    return;
  }
  try {
    const mod = await route[2]();
    cleanup = await mod.default(app, { path });
  } catch (e) {
    console.error(e);
    app.innerHTML = `<div class="state error" role="alert"><p>This page didn't load. ${e.message ? "(" + e.message.replace(/[<>&]/g, "") + ")" : ""}</p><button class="btn small sec" onclick="location.reload()">Reload</button></div>`;
  }
}

export function navigate(href) {
  if (href === location.pathname) return;
  history.pushState(null, "", href);
  render().then(() => { window.scrollTo({ top: 0 }); app.focus({ preventScroll: true }); });
}

document.addEventListener("click", (e) => {
  const a = e.target.closest("a[data-link]");
  if (!a || e.metaKey || e.ctrlKey || e.shiftKey || a.target === "_blank") return;
  e.preventDefault();
  navigate(a.getAttribute("href"));
});
addEventListener("popstate", render);

// Theme: system → light → dark → system.
const themeBtn = document.getElementById("theme");
const ICONS = {
  system: `<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M8 2a6 6 0 0 1 0 12z" fill="currentColor"/></svg>`,
  light: `<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="3.2" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M8 1v2M8 13v2M1 8h2M13 8h2M3 3l1.4 1.4M11.6 11.6 13 13M3 13l1.4-1.4M11.6 4.4 13 3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`,
  dark: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13.5 9.5A5.8 5.8 0 0 1 6.5 2.5a5.8 5.8 0 1 0 7 7z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>`,
};
function showTheme() {
  const t = document.documentElement.dataset.theme || "system";
  themeBtn.innerHTML = ICONS[t];
  themeBtn.setAttribute("aria-label", `Theme: ${t}. Change theme`);
  themeBtn.title = `Theme: ${t}`;
}
themeBtn.addEventListener("click", () => {
  const next = { system: "light", light: "dark", dark: "system" }[document.documentElement.dataset.theme || "system"];
  if (next === "system") delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = next;
  try { next === "system" ? localStorage.removeItem("burse-theme") : localStorage.setItem("burse-theme", next); } catch {}
  showTheme();
});
showTheme();
render();
