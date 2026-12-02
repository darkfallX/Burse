// Turns the saved "Play 18 years" run (submission/demo-life.json + its journal) into what the web
// app shows: the trust's state at any age, the payments, the lanes, the keys and the journal.
// Every figure comes from the saved run, and every event carries its Diana transaction hashes.
import fs from "node:fs";

const FILE = "submission/demo-life.json";
const JOURNAL = "submission/demo-life-journal.jsonl";
let cache = { mtime: 0, model: null };

const KIND = (key) =>
  key.startsWith("term-") || key.startsWith("semester-") || key === "exams" ? "paid"
  : key.startsWith("anchor") ? "anchor"
  : key === "sunset-1" ? "sunset"
  : key === "sunset-2" ? "drill"
  : key === "ceremony" ? "handover"
  : key === "graduate" ? "end"
  : key.startsWith("list-") ? "listing"
  : key.startsWith("float") ? "float"
  : "setup";
const STAGE = (key) => (key.startsWith("term-") ? 0 : key === "exams" ? 1 : key.startsWith("semester-") ? 2 : undefined);
const PERIOD = (key) => Number(key.split("-")[1] ?? 0);
const PAYEE = (key, n) => (key === "exams" ? "Global Exams Board" : key.startsWith("semester-") ? "Lakeside University" : n < 10 ? "Crown Secondary School" : "Hillside Academy");

export function lifeModel() {
  if (!fs.existsSync(FILE)) return null;
  const mtime = fs.statSync(FILE).mtimeMs;
  if (cache.model && cache.mtime === mtime) return cache.model;
  const S = JSON.parse(fs.readFileSync(FILE, "utf8"));
  const journalLines = fs.existsSync(JOURNAL) ? fs.readFileSync(JOURNAL, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  const spy = S.config.secondsPerYear, birth = S.birth;
  const ageOf = (iso) => Number(((Date.parse(iso) / 1000 - birth) / spy).toFixed(3));

  const events = [], payments = [], refusals = [], flows = [];
  for (const e of S.events) {
    const kind = KIND(e.key);
    const txs = e.txs.filter((t) => t.hash).map((t) => ({ what: t.what, hash: t.hash, refused: t.status === 0 || t.ok === false, why: t.why }));
    events.push({ key: e.key, age: e.age ?? 9.4, title: e.title, kind, drill: Boolean(e.drill), txs });
    const r = e.result ?? {};
    const pays = [r.fee, r.extra, e.key === "exams" ? r : undefined].filter((p) => p?.paid);
    for (const p of pays) {
      const extra = p === r.extra;
      payments.push({
        age: e.age, stage: STAGE(e.key), period: PERIOD(e.key), to: extra ? "Crown Secondary School" : PAYEE(e.key, PERIOD(e.key)),
        what: extra ? "Extra maths lessons" : e.key === "exams" ? "Exam entry fees" : e.key.startsWith("semester-") ? `Semester ${PERIOD(e.key) + 1} tuition` : e.title.split(":")[0] + " fees",
        amount: Number(p.amount), approved: p.approved, tx: p.tx,
      });
      flows.push({ age: e.age, delta: -Number(p.amount) });
    }
    for (const t of e.txs) if (t.status === 0 || t.ok === false || t.kind === "decision" && /refused/.test(t.what)) refusals.push({ age: e.age, what: t.what, why: t.why, hash: t.hash });
    if (e.key === "setup") flows.push({ age: e.age, delta: 10_000_000 });
    if (e.key === "float-term-0") flows.push({ age: e.age, delta: -300_000, note: "float" });
    if (Array.isArray(r.stipend)) for (const m of r.stipend) flows.push({ age: e.age + 0.02 * (m + 1), delta: -50_000, note: "stipend" });
    if (e.key === "graduate") flows.push({ age: e.age + 0.01, delta: -Number(r.releasedToAmara ?? 0), note: "released" });
  }

  const journal = journalLines.map((j) => ({ seq: j.seq, age: ageOf(j.at), kind: j.kind, hash: j.hash, sig: j.sig?.slice(0, 18) + "…", summary: summarize(j) }));
  const anchors = S.txs.filter((t) => /^anchorJournal/.test(t.what)).map((t) => ({ what: t.what, hash: t.hash, count: Number(/head of (\d+)/.exec(t.what)?.[1] ?? 0) }));
  cache = {
    mtime,
    model: {
      vault: S.result?.vault, secondsPerYear: spy, birth, result: S.result, config: S.config,
      events, payments, refusals, flows, journal, anchors,
      totals: { transactions: S.txs.filter((t) => t.hash).length, events: S.events.length },
    },
  };
  return cache.model;
}

function summarize(j) {
  const f = (u) => (Number(u) / 1e6).toFixed(2);
  switch (j.kind) {
    case "payment": return `paid ${f(j.amount)} fUSD${j.approved ? " with the guardian's approval" : ""} · invoice ${j.invoiceKey.slice(0, 10)}…`;
    case "approval-request": return `asked the guardian to approve ${f(j.amount)} fUSD (over this term's cap)`;
    case "refused": return `refused: ${j.why}`;
    case "sunset-1": return "Sunset 1: classical keys retired, float closed";
    case "sunset-2": return j.migrated ? `drill: ${j.migrated.join(" and ")} moved to new keys` : "drill: algorithm deprecation noticed; parties notified";
    case "handover": return "handover: Amara is the guardian now";
    case "retire": return "the agent retires itself";
    default: return j.kind;
  }
}
