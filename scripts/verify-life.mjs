// Re-verify "Play 18 years" from Diana alone (spec section 15). Anyone can run it; no keys needed.
//   node scripts/verify-life.mjs [submission/demo-life.json]
// Checks, for every recorded transaction: it exists on Diana and ended as recorded (EVM status, or
// native code 0). Then the effects: the journal verifies end to end against the agent's on-chain
// ML-DSA-87 key, and every journal anchor on chain equals the journal's head at that count; the
// trust ended handed over, graduated, released and with its agent retired; the forged invoice and
// the post-sunset float calls were refused.
import fs from "node:fs";
import { Contract, Interface, getBytes } from "ethers";
import * as d from "../packages/chain/diana.mjs";
import * as B from "../packages/burse/sdk.mjs";
import { verifyJournal } from "../agent/journal.mjs";

const file = process.argv[2] ?? "submission/demo-life.json";
const S = JSON.parse(fs.readFileSync(file, "utf8"));
const journal = fs.readFileSync(file.replace(/\.json$/, "-journal.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const rpc = d.provider();
const fails = [];
const check = (ok, what) => { console.log(ok ? "  ok  " : "  FAIL", what); if (!ok) fails.push(what); };

console.log(`Vault ${S.result?.vault ?? S.done.open} · ${S.events.length} events · ${S.txs.filter((t) => t.hash).length} transactions`);
let evm = 0, nat = 0;

const failsAtStart = fails.length;
for (const t of S.txs.filter((x) => x.hash)) {
  if (t.hash.startsWith("0x")) {
    const r = await rpc.getTransactionReceipt(t.hash);
    const ok = r && (t.status === undefined || r.status === t.status);
    if (!ok) check(false, `${t.what} ${t.hash}: status ${r?.status} (recorded ${t.status})`);
    evm++;
  } else {
    const r = await d.receipt(t.hash).then((tx_response) => ({ tx_response: tx_response ?? undefined, error: tx_response ? undefined : "not found" }), (e) => ({ error: e.message }));
    const code = r.tx_response?.code;
    // A refusal recorded as such must have been refused: a non-zero code, or a landed smart-account
    // call that emitted abstractaccount_execution_failed. Everything else must have succeeded.
    const aaFailed = (r.tx_response?.events ?? []).some((e) => e.type === "abstractaccount_execution_failed");
    const ok = t.ok === false ? code === undefined ? false : code !== 0 || aaFailed : code === 0 && !aaFailed;
    if (!ok) check(false, `${t.what} ${t.hash}: code ${code ?? r.error}${t.ok === false ? " (recorded as refused)" : ""}`);
    nat++;
  }
}
check(fails.length === failsAtStart, `${evm} EVM and ${nat} native transactions found on Diana, each ending as recorded (refusals included)`);

// The journal and its on-chain anchors.
const AGENT_KEY = new Interface(["function pqcKeyStatus(address) view returns (bool active, uint8 alg, bytes key, bool proven)"]);
const vault = new Contract(S.result?.vault ?? S.done.open, B.ABI.vault, rpc);
const anchors = [];
for (const t of S.txs.filter((x) => x.hash?.startsWith("0x") && x.what.startsWith("anchorJournal"))) {
  const r = await rpc.getTransactionReceipt(t.hash);
  for (const l of r.logs) { try { const e = B.iface.vault.parseLog(l); if (e?.name === "JournalAnchored") anchors.push({ root: e.args.root, count: Number(e.args.count), from: r.from }); } catch {} }
}
const from = anchors[0]?.from; // the agent: only it may anchor
const keyRes = from ? AGENT_KEY.decodeFunctionResult("pqcKeyStatus", await rpc.call({ to: "0x0000000000000000000000000000000000000a02", data: AGENT_KEY.encodeFunctionData("pqcKeyStatus", [from]) })) : null;
const v = keyRes ? verifyJournal(journal, getBytes(keyRes.key)) : { ok: false, why: "no anchor found" };
check(v.ok, `journal: ${journal.length} entries, every hash, link and ML-DSA-87 signature verifies against the agent's key on chain${v.ok ? "" : " — " + (v.why ?? "")}`);
for (const a of anchors) check(journal[a.count - 1]?.hash === a.root, `anchor at ${a.count} entries equals the journal head then (${a.root.slice(0, 12)}…)`);

// End state.
const mode = Number(await vault.mode());
check((mode & B.MODE.RELEASED) !== 0, "trust released after graduation");
check((mode & B.MODE.RETIRED) !== 0, "agent retired itself");
check((mode & B.MODE.CLASSICAL_SUNSET) !== 0, "Sunset 1 recorded on chain");
check((mode & B.MODE.QDAY) === 0, "never entered Q-Day mode (its drill runs on the twin trust in submission/spike-s2.json)");
check(await vault.handedOver(), `handed over: guardian is now ${await vault.guardian()}`);
check(String(await vault.balance()) === "0", "nothing left in the trust");
const refused = S.txs.filter((t) => t.status === 0 || t.ok === false);
check(refused.some((t) => /forged invoice/.test(t.what) && /School signature invalid/.test(t.why ?? "")), "the forged invoice was refused on chain by pqcVerify");
check(refused.some((t) => /topUpFloat after the sunset/.test(t.what)), "the float could not be topped up after Sunset 1");
check(refused.some((t) => /revoked term key/.test(t.what)), "the revoked term key could not pay");

console.log(fails.length ? `\nFAILED: ${fails.length} check(s)` : "\nVERIFIED: every event re-read from Diana");
rpc.destroy();
process.exit(fails.length ? 1 : 0);
