// Amara's trust at any age, worked out from the saved life run (/api/life). Pure functions.
export const START = 9.4, END = 22.3;
const STAGES = [
  { label: "School", from: 10, to: 16, per: 3, cap: 250_000, stage: 0 },
  { label: "Exams", from: 16, to: 17, per: 1, cap: 400_000, stage: 1 },
  { label: "University", from: 18, to: 22, per: 2, cap: 600_000, stage: 2 },
];

export function stateAt(L, a) {
  const balance = L.flows.filter((f) => f.age <= a).reduce((s, f) => s + f.delta, 0);
  const paid = L.payments.filter((p) => p.age <= a);
  const st = STAGES.find((s) => a >= s.from && a < s.to);
  const sunset = a >= 15;
  const handedOver = a >= 18.03;
  const released = a >= 22.05;
  return {
    age: a, balance, paidCount: paid.length, paidTotal: paid.reduce((s, p) => s + p.amount, 0),
    cap: st?.cap ?? null, stageLabel: st?.label ?? (a < 10 ? "Before school" : a < 18 ? "Gap year" : "After university"),
    mode: released ? "closed" : sunset ? "sunset" : "normal",
    modeText: released ? "Released · purpose done" : sunset ? "Classical sunset" : "Normal mode",
    handedOver, released, guardian: handedOver ? "Amara" : "Parent",
    approvals: paid.filter((p) => p.approved).length,
  };
}

/** Lanes, one column per year of age 10 to 27; each cell holds its periods. */
export function lanes(L, a) {
  const paidSet = new Set(L.payments.map((p) => `${p.stage}:${p.period}`));
  const rows = STAGES.map((s) => ({
    label: s.label,
    cells: Array.from({ length: 18 }, (_, i) => {
      const year = 10 + i;
      if (year < s.from || year >= s.to) return null;
      return Array.from({ length: s.per }, (_, k) => {
        const period = (year - s.from) * s.per + k;
        const due = s.from + period / s.per;
        const paid = paidSet.has(`${s.stage}:${period}`) && L.payments.find((p) => p.stage === s.stage && p.period === period).age <= a;
        return paid ? "p" : due < a ? "x" : "u";
      });
    }),
  }));
  const stipend = L.flows.filter((f) => f.note === "stipend");
  rows.push({ label: "Stipend", cells: Array.from({ length: 18 }, (_, i) => (10 + i === 18 ? stipend.map((f) => (f.age <= a ? "p" : "u")) : null)) });
  const float = L.flows.filter((f) => f.note === "float");
  rows.push({ label: "Float", cells: Array.from({ length: 18 }, (_, i) => (10 + i >= 10 && 10 + i < 15 ? (10 + i === 10 ? float.map((f) => (f.age <= a ? "p" : "u")) : ["x"]) : null)) });
  return rows;
}

export const journalAt = (L, a, n = 8) => L.journal.filter((j) => j.age <= a).slice(-n).reverse();
export const eventsAt = (L, a) => L.events.filter((e) => e.age <= a);
export const lastKeyState = (a) => ({
  parent: a >= 18.03 ? { status: "Retired at the handover", cls: "plain", retired: true } : { status: "Unused · in a drawer", cls: "key" },
  child: a >= 18.03 ? { title: "Amara's sheet", gen: "GUARDIAN · GENERATION 2", status: "Unused · hers now", cls: "key" } : { title: "Amara's sheet", gen: "CHILD · GENERATION 1", status: "Sealed until 18", cls: "key" },
});
