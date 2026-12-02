// Closes the 2 Dec audit's finding 5 on the live v2 contracts: the shared BurseVault implementation
// behind every v2 clone was deployed uninitialized (factory == 0), so anyone could initialize it and
// aim its delegatecall fallback. We initialize it ourselves with an inert config (no funds, no roles
// that matter). After this, factory() is the deployer's address, and initialize() reverts for everyone.
// v3 locks the implementation in its constructor instead.
//   node --env-file=.env scripts/lock-v2-implementation.mjs
import fs from "node:fs";
import { Contract } from "ethers";
import * as d from "../packages/chain/diana.mjs";
import * as B from "../packages/burse/sdk.mjs";

const V2 = JSON.parse(fs.readFileSync("submission/diana-deployment-v2.json", "utf8")).contracts;
const IMPL = V2.BurseVaultImplementation.address;
const rpc = d.provider();
const impl = new Contract(IMPL, B.ABI.vault, rpc);
const before = await impl.factory();
console.log("v2 implementation", IMPL, "factory() before:", before);
if (before !== "0x0000000000000000000000000000000000000000") { console.log("already locked"); process.exit(0); }

const deployer = d.account(process.env.DEPLOYER_MNEMONIC);
const DEAD = "0x000000000000000000000000000000000000dEaD", Z = "0x" + "00".repeat(32);
const cfg = [d.FUSD, V2.BurseRegistry.address, DEAD, DEAD, "0x0000000000000000000000000000000000000000", 0, 1, 0, 18, false,
  "0x0000000000000000000000000000000000000000", 0, 0, [[0, 0, 1, 1, 0]], [Z, Z, 0], [Z, Z, 0]];
const inh = ["0x0000000000000000000000000000000000000000", "0x0000000000000000000000000000000000000000", false, false, 0, 0, 0, Z, [], []];
const data = B.iface.vault.encodeFunctionData("initialize", [cfg, inh]);
const w = await d.openWindow(deployer, { targets: [IMPL], maxTxs: 1, blocks: 200, maxValue: await d.windowBudget([800_000n]) });
const { hash, receipt } = await d.evmTx(deployer, { to: IMPL, data, gasLimit: 800_000n });
const after = await impl.factory();
const out = { what: "lock the v2 BurseVault implementation (audit finding 5)", implementation: IMPL, factoryBefore: before, factoryAfter: after, status: receipt.status,
  window: { hash: w.txhash, explorer: d.explorerTx(w.txhash) }, tx: { hash, explorer: d.explorerTx(hash) } };
fs.writeFileSync("submission/lock-v2-implementation.json", JSON.stringify(out, null, 2) + "\n");
console.log(JSON.stringify(out, null, 2));
rpc.destroy();
