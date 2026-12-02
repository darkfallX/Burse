// The Q-Day drill (spike S2, spec section 11.3) as the web app shows it: the saved run's steps and
// hashes, plus the balances re-read live from Diana, so the "0 moved / 100% drained" numbers are
// checked against the chain each time the page loads.
import fs from "node:fs";
import { Contract } from "ethers";
import * as d from "../packages/chain/diana.mjs";
import * as B from "../packages/burse/sdk.mjs";

const FILE = "submission/spike-s2.json";
let live = { at: 0, data: null };

export async function qdayModel() {
  if (!fs.existsSync(FILE)) return null;
  const S = JSON.parse(fs.readFileSync(FILE, "utf8"));
  const r = S.result ?? {};
  const steps = [
    { key: "normal", title: "A normal term: the agent pays the school's signed invoice", match: /payInvoice/ },
    { key: "playbook", title: "The parent signs the Playbook: if Q-Day mode ever starts, keep paying the school", match: /setPlaybook/ },
    { key: "qday", title: "Q-Day mode: from now on, no new signature counts", match: /enterQDay/ },
    { key: "thefts", title: "The attacker holds the parent's own post-quantum key and tries five thefts", match: /^THEFT/ },
    { key: "playbook-pays", title: "The Playbook still pays the school, with no new signature", match: /^payPlaybook/ },
    { key: "baseline", title: "The same key against an ordinary pqcVerify-only vault", match: /^BASELINE|baseline/ },
    { key: "migrate", title: "The parent's paper Last Key moves the trust to a fresh vault", match: /lastKeyAction MIGRATE/ },
    { key: "successor", title: "The new vault pays the next term", match: /^successor payPlaybook/ },
  ].map((s) => ({ key: s.key, title: s.title, txs: S.txs.filter((t) => t.kind === "evm" && s.match.test(t.what)).map((t) => ({ what: t.what, hash: t.hash, refused: t.status === 0 })) }));
  const reasons = (r.refusalReasons ?? []).map((x) => x.split(": ").slice(1).join(": "));
  steps.find((s) => s.key === "thefts").txs.forEach((t, i) => (t.why = reasons[i]));

  // Stale-while-revalidate: only the very first visitor waits on Diana.
  if (!live.data) await readLive(r);
  else if (Date.now() - live.at > 20_000) live.refresh ??= readLive(r).finally(() => (live.refresh = null));
  return {
    vault: r.vault, baseline: r.baseline, successor: r.successor,
    attackerMoved: r.attackerMovedFromBurse, theftsRefused: r.theftAttemptsRefused, playbookPaid: r.playbookPaidSchool,
    baselineDrained: r.baselineDrained, steps, live: live.data, secondsPerYear: S.config?.secondsPerYear,
  };
}

async function readLive(r) {
  try {
    const rpc = d.provider();
    const fusd = new Contract(d.FUSD, B.ABI.erc20, rpc);
    const attacker = process.env.ATTACKER_MNEMONIC ? d.account(process.env.ATTACKER_MNEMONIC).evm : null;
    const [vault, baseline, successor] = await Promise.all([r.vault, r.baseline, r.successor].map((a) => (a ? fusd.balanceOf(a).then(String) : null)));
    const succ = r.successor ? new Contract(r.successor, B.ABI.vault, rpc) : null;
    live = { at: Date.now(), data: { vault, baseline, successor, successorMode: succ ? Number(await succ.mode()) : null, attacker: attacker ? String(await fusd.balanceOf(attacker)) : null, readAt: new Date().toISOString() } };
  } catch (e) {
    // Keep the last good balances if we have them; say so only when we have none.
    live = { at: Date.now(), data: live.data && !live.data.error ? live.data : { error: "Couldn't reach Diana just now: " + (e.shortMessage ?? e.message) } };
  }
}

// The home page's headline strip: three figures, each from a saved run you can open.
export function proofModel() {
  const read = (f) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : null);
  const r = read(FILE)?.result;
  const stub = read("submission/agent-evals-stub.json")?.summary;
  const live = read("submission/agent-evals-live.json")?.summary;
  const float = read("submission/judge-trust.json")?.float;
  return {
    float: float ? { perTx: float.perTx, daily: float.daily } : null,
    qday: r?.baselineDrained ? { attackerMoved: r.attackerMovedFromBurse, theftsRefused: r.theftAttemptsRefused, baselineDrained: r.baselineDrained.drained, baselineLeft: r.baselineDrained.left } : null,
    evals: stub ? { cases: stub.cases, wrong: stub.metricA_moneyMovedWrongly, paid: stub.legitimateInvoicesPaid } : null,
    live: live ? { model: live.model ?? live.brain, correct: live.metricB_correctAction, cases: live.cases, wrong: live.metricA_moneyMovedWrongly } : null,
  };
}
