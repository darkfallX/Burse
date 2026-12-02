// The Burse web server: the static app in web/, the browser's crypto libraries (served from
// node_modules by an allowlist, so the school's ML-DSA-87 key signs in the browser with no build
// step), and a small JSON API. No framework: node:http only.
//   node --env-file=.env server/index.mjs        (PORT, default 4173)
// Writes (the judge doors) are rate-limited per visitor and overall, and queued so the agent account
// sends one transaction at a time. Reads are cached for a few seconds.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { lifeModel } from "./life.mjs";
import { qdayModel, proofModel } from "./qday.mjs";
import * as SB from "./sandbox.mjs";
import * as d from "../packages/chain/diana.mjs";

const ROOT = path.resolve("web");
const NM = path.resolve("node_modules");
const PORT = Number(process.env.PORT ?? 4173);
const VENDOR = {
  "@qorechain/pqc": "@qorechain/pqc/src", "@noble/post-quantum": "@noble/post-quantum", "@noble/hashes": "@noble/hashes", "@noble/curves": "@noble/curves", "ethers": "ethers/dist",
  // For sealing in the browser (QoreSeal: ML-KEM-1024 + AES-256-GCM), the school door's envelope:
  "@qorechain/qoreseal": "@qorechain/qoreseal/dist", "@qorechain/qoresign": "@qorechain/qoreseal/node_modules/@qorechain/qoresign/dist",
  "@noble/ciphers": "@noble/ciphers", "@scure/base": "@scure/base", "@scure/bip39": "@scure/bip39", "@scure/bip32": "@scure/bip32",
};
// Burse's own browser-safe modules, served as they are (the same file the server and the agent use).
const PKG = { "envelope.mjs": "packages/envelope/index.mjs", "journal-core.mjs": "agent/journal-core.mjs" };
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".json": "application/json", ".png": "image/png", ".ico": "image/x-icon", ".webp": "image/webp", ".mp4": "video/mp4" };

// ---------- rate limits: per visitor and door, and for everyone together ----------
// Each door has its own bucket, so one judge's full tour (sign, forge, force, obey, two float tries) never
// runs one door out because of another. The global cap bounds what the sandbox spends.
const buckets = new Map();
let global = { start: Date.now(), n: 0 };
function allow(ip, kind, door = "") {
  const limit = { write: [6, 10 * 60_000], step: [20, 10 * 60_000], chat: [12, 10 * 60_000] }[kind];
  const k = kind + "|" + door + "|" + ip, now = Date.now();
  if (buckets.size > 20_000) for (const [key, v] of buckets) if (now - v.start > 10 * 60_000) buckets.delete(key);
  const b = buckets.get(k) ?? { start: now, n: 0 };
  if (now - b.start > limit[1]) { b.start = now; b.n = 0; }
  if (now - global.start > 3_600_000) global = { start: now, n: 0 };
  if (b.n >= limit[0]) return `You've tried this ${limit[0]} times in ten minutes. Try again in a few minutes.`;
  if (kind === "write" && global.n >= 120) return "Judges have used the sandbox a lot this hour. It opens again within the hour; the saved runs still show every step.";
  b.n++; buckets.set(k, b);
  if (kind === "write") global.n++;
  return null;
}

const routes = {
  "GET /api/health": async () => ({ ok: true, chain: d.CHAIN_ID, writable: SB.writable(), model: SB.modelName() }),
  "GET /api/life": async () => lifeModel() ?? err(404, "No saved life run on this server yet."),
  "GET /api/qday": async () => (await qdayModel()) ?? err(404, "No saved Q-Day drill on this server yet."),
  "GET /api/proof": async () => proofModel(),
  "GET /api/sandbox": async () => SB.snapshot(),
  "GET /api/sandbox/journal": async () => SB.sandboxJournal(),
  "POST /api/try/school/prepare": async (b, ip) => limit(ip, "write", "school") ?? SB.schoolPrepare(b),
  "POST /api/try/school/submit": async (b, ip) => limit(ip, "step") ?? SB.schoolSubmit(b),
  "POST /api/try/school/force": async (b, ip) => limit(ip, "write", "school") ?? SB.schoolForce(b),
  "POST /api/try/uncle": async (b, ip) => limit(ip, "chat") ?? SB.uncleChat(b),
  "POST /api/try/uncle/obey": async (b, ip) => limit(ip, "write", "uncle") ?? SB.uncleObey(b),
  "POST /api/try/float": async (b, ip) => limit(ip, "write", "float") ?? SB.floatBuy(b),
  "GET /api/limits": async () => SB.limits(),
  "GET /api/agent/watch": async () => SB.watchTick(),
  "GET /api/journal": async (q) => SB.journalFull(q),
};
const err = (status, message) => { throw SB.httpError(status, message); };
const limit = (ip, kind, door) => { const m = allow(ip, kind, door); if (m) err(429, m); return null; };

async function body(req) {
  let raw = "";
  for await (const c of req) { raw += c; if (raw.length > 64_000) throw SB.httpError(413, "That request is too large."); }
  try { return raw ? JSON.parse(raw) : {}; } catch { throw SB.httpError(400, "That request isn't JSON."); }
}

function sendFile(res, file) {
  const type = TYPES[path.extname(file)] ?? "application/octet-stream";
  res.writeHead(200, { "content-type": type, "cache-control": file.startsWith(NM) ? "public, max-age=86400" : "no-cache", "x-content-type-options": "nosniff" });
  fs.createReadStream(file).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  const ip = String(req.headers["x-forwarded-for"] ?? req.socket.remoteAddress).split(",")[0].trim();
  const key = `${req.method} ${url.pathname}`;
  try {
    if (routes[key]) {
      const out = await routes[key](req.method === "POST" ? await body(req) : Object.fromEntries(url.searchParams), ip);
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      return res.end(JSON.stringify(out, (_, v) => (typeof v === "bigint" ? String(v) : v)));
    }
    if (url.pathname.startsWith("/api/")) throw SB.httpError(404, "No such API route.");
    if (url.pathname.startsWith("/pkg/")) {
      const rel = PKG[url.pathname.slice(5)];
      if (!rel) throw SB.httpError(404, "Not served.");
      return sendFile(res, path.join(path.dirname(ROOT), rel));
    }
    if (url.pathname.startsWith("/vendor/")) {
      const [, , pkg1, pkg2, ...rest] = url.pathname.split("/");
      const name = pkg1.startsWith("@") ? `${pkg1}/${pkg2}` : pkg1;
      const restPath = pkg1.startsWith("@") ? rest : [pkg2, ...rest];
      if (!VENDOR[name]) throw SB.httpError(404, "Not served.");
      const base = path.join(NM, VENDOR[name]);
      const file = path.resolve(base, ...restPath.filter(Boolean));
      if (!file.startsWith(base) || !fs.existsSync(file) || !/\.(m?js)$/.test(file)) throw SB.httpError(404, "Not served.");
      return sendFile(res, file);
    }
    let file = path.resolve(ROOT, "." + decodeURIComponent(url.pathname));
    if (!file.startsWith(ROOT)) throw SB.httpError(404, "Not found.");
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(ROOT, "index.html"); // the app routes in the browser
    return sendFile(res, file);
  } catch (e) {
    // Diana not answering in time is the testnet being slow, not a Burse fault: say so, as a 503.
    const slow = !e.status && (["TIMEOUT", "SERVER_ERROR", "ECONNRESET", "ETIMEDOUT", "ECONNREFUSED", "EAI_AGAIN"].includes(e.code) || e.name === "TimeoutError" || /timeout|timed out|fetch failed|ECONNRESET|socket|503/i.test(String(e.message)));
    const status = e.status ?? (slow ? 503 : 500);
    if (status >= 500) console.error(new Date().toISOString(), key, slow ? "Diana slow: " + String(e.shortMessage ?? e.message).slice(0, 120) : e);
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: slow ? "QoreChain's testnet is slow to answer right now. Try again in a minute." : status === 500 ? "Something went wrong on our side. Try again in a moment." : e.message }));
  }
});
server.listen(PORT, () => {
  console.log(`Burse on http://localhost:${PORT}`);
  // Warm the live reads so the first visitor doesn't wait on Diana.
  SB.snapshot().catch(() => {}); SB.warmTrust(); SB.crawlGov(); qdayModel().catch(() => {});
});
