// Spikes S9 and S10.
// S9: does on-chain verification follow a key after MsgRotatePQCKey? A fresh institution registers
//     with key 1, rotates to key 2, then a registry action signed with key 2 is accepted and the same
//     action signed with key 1 is refused (eth_call; nothing changes on chain). This is why Burse
//     stores accounts, never keys: Sunset 2 migrations are picked up without touching the vault.
//     MsgMigratePQCKey (algorithm migration) needs a governance-started migration; on Diana we test
//     rotation and say so.
// S10: the agent's governance watch: x/pqc params and gov proposals by REST, with any proposal
//     carrying MsgDeprecateAlgorithm / MsgDisableAlgorithm flagged.
// Result in submission/spike-s9-s10.json.
import fs from "node:fs";
import { Contract, Interface, Wallet } from "ethers";
import { BinaryWriter } from "cosmjs-types/binary.js";
import { mldsa87 } from "@qorechain/pqc";
import * as d from "../../packages/chain/diana.mjs";
import * as B from "../../packages/burse/sdk.mjs";

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const rpc = d.provider();
const out = { spike: "S9+S10", at: new Date().toISOString(), s9: { txs: [] }, s10: {} };
const deployer = d.account(process.env.DEPLOYER_MNEMONIC);
const dep = B.loadDeployment();
const registry = new Contract(dep.contracts.BurseRegistry.address, B.ABI.registry, rpc);
const KS = new Interface(["function pqcKeyStatus(address) view returns (bool active, uint8 alg, bytes key, bool proven)"]);
const keyOnChain = async (a) => KS.decodeFunctionResult("pqcKeyStatus", await rpc.call({ to: "0x0000000000000000000000000000000000000a02", data: KS.encodeFunctionData("pqcKeyStatus", [a]) })).key;
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const now = async () => (await rpc.getBlock("latest")).timestamp;

// MsgRotatePQCKey: both keys sign the same sentence (adapted from the builder's Clainova repo, web/native.js).
function rotationMsg(account, oldPq, newPq) {
  const bytes = new TextEncoder().encode(["qorechain-pqc-rotate-v1", d.CHAIN_ID, 1, account, hex(oldPq.publicKey), hex(newPq.publicKey)].join("|"));
  const value = BinaryWriter.create().uint32(10).string(account).uint32(18).bytes(oldPq.publicKey).uint32(26).bytes(newPq.publicKey)
    .uint32(34).bytes(mldsa87.sign(oldPq.secretKey, bytes)).uint32(42).bytes(mldsa87.sign(newPq.secretKey, bytes)).finish();
  return { typeUrl: "/qorechain.pqc.v1.MsgRotatePQCKey", value };
}

// ---------- S9 ----------
const inst = d.account(Wallet.createRandom().mnemonic.phrase); // throwaway institution, never reused
out.s9.institution = inst.evm;
let r = await d.nativeTx(deployer, [d.sendMsg(deployer.qor, inst.qor, { uqor: 3_000_000n })], { gas: 300000n });
out.s9.txs.push({ what: "fund throwaway institution", hash: r.txhash });
r = await d.ensurePqKey(inst);
out.s9.txs.push({ what: "MsgRegisterPQCKey (key 1)", hash: r.txhash });
const key1 = inst.pqKey;
const deadline = (await now()) + 3600;
const name = "Rotation Test School (demo)";
const sig = B.pqSignDigest(inst, B.registryDigest(9800, registry.target, inst.evm, "REGISTER", 0n, deadline, B.params.register(name, "GB", 0, inst.evm)));
await d.openWindow(deployer, { targets: [registry.target], maxTxs: 1, blocks: 200, maxValue: await d.windowBudget([2_000_000n]) });
const reg = await d.evmTx(deployer, { to: registry.target, data: B.iface.registry.encodeFunctionData("register", [inst.evm, name, "GB", 0, inst.evm, deadline, sig]), gasLimit: 2_000_000n });
out.s9.txs.push({ what: "registry.register signed with key 1", hash: reg.hash, status: reg.receipt.status });
out.s9.keyBefore = (await keyOnChain(inst.evm)) === "0x" + hex(key1.publicKey);

const seed2 = crypto.getRandomValues(new Uint8Array(32));
const kp2 = mldsa87.keygen(seed2);
const key2 = { algorithmId: 1, publicKey: kp2.publicKey, secretKey: kp2.secretKey };
r = await d.nativeTx(inst, [rotationMsg(inst.qor, key1, key2)], { gas: 600000n });
out.s9.txs.push({ what: "MsgRotatePQCKey (key 1 → key 2, both sign)", hash: r.txhash });
log("rotated", r.txhash);
out.s9.keyAfterIsKey2 = (await keyOnChain(inst.evm)) === "0x" + hex(key2.publicKey);

const nonce = await registry.nonces(inst.evm);
const dl = (await now()) + 3600;
const digest = B.registryDigest(9800, registry.target, inst.evm, "PAYOUT_CHANGE", nonce, dl, B.params.payoutChange(deployer.evm));
const tryWith = async (secretKey) => {
  const s = "0x" + hex(mldsa87.sign(secretKey, Buffer.from(digest.slice(2), "hex")));
  try {
    await rpc.call({ from: deployer.evm, to: registry.target, data: B.iface.registry.encodeFunctionData("proposePayoutChange", [inst.evm, deployer.evm, dl, s]) });
    return "accepted";
  } catch (e) {
    try { return "refused: " + B.iface.registry.parseError(e.data)?.args?.[0]; } catch { return "refused: " + e.shortMessage; }
  }
};
out.s9.signedWithKey2 = await tryWith(key2.secretKey);
out.s9.signedWithKey1 = await tryWith(key1.secretKey);
out.s9.pass = out.s9.keyBefore && out.s9.keyAfterIsKey2 && out.s9.signedWithKey2 === "accepted" && out.s9.signedWithKey1.startsWith("refused");
out.s9.note = "Rotation tested. MsgMigratePQCKey needs a governance-started algorithm migration, which a normal account can't start on Diana; the vault reads keys through pqcKeyStatus at verification time either way.";
log("S9", JSON.stringify({ key2: out.s9.signedWithKey2, key1: out.s9.signedWithKey1 }));

// ---------- S10 ----------
const params = await d.read("params");
out.s10.pqcParams = params.params ?? params;
const props = await d.read("gov", "?pagination.limit=200&pagination.reverse=true").catch((e) => ({ error: e.message }));
const list = props.proposals ?? [];
out.s10.proposalsRead = list.length;
out.s10.pqcProposals = list
  .filter((p) => JSON.stringify(p.messages ?? []).match(/MsgDeprecateAlgorithm|MsgDisableAlgorithm|qorechain\.pqc/))
  .map((p) => ({ id: p.id, status: p.status, types: (p.messages ?? []).map((m) => m["@type"]) }));
out.s10.algorithmsEndpoint = await fetch(d.REST + "/qorechain/pqc/v1/algorithms").then((x) => x.status + " " + x.statusText).catch((e) => e.message);
out.s10.pass = Boolean(out.s10.pqcParams) && !props.error;
log("S10", JSON.stringify({ params: Object.keys(out.s10.pqcParams ?? {}).slice(0, 8), proposals: out.s10.proposalsRead, pqc: out.s10.pqcProposals.length, algorithms: out.s10.algorithmsEndpoint }));

fs.writeFileSync("submission/spike-s9-s10.json", JSON.stringify(out, null, 2) + "\n");
log("S9", out.s9.pass ? "PASS" : "FAIL", "S10", out.s10.pass ? "PASS" : "FAIL");
rpc.destroy();
