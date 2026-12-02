// Deploys Burse on Diana: BurseAdmin, BurseFactory (which makes the vault implementation and the
// LastKeyVerifier), BurseRegistry. Every EVM transaction is sent inside a scoped EVM window opened
// by a hybrid-signed (ML-DSA-87) native transaction. Idempotent: reuses submission/diana-deployment.json.
//   node --env-file=.env scripts/deploy.mjs
import fs from "node:fs";
import { ContractFactory, Contract, keccak256 } from "ethers";
import { account, openWindow, evmTx, provider, ensurePqKey, explorerTx, windowBudget } from "../packages/chain/diana.mjs";

const OUT = "submission/diana-deployment.json";
const art = (name) => JSON.parse(fs.readFileSync(`out/${name}.sol/${name}.json`, "utf8"));
const saved = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, "utf8")) : { chain: "qorechain-diana", evmChainId: 9800, contracts: {}, txs: [] };
const save = () => fs.writeFileSync(OUT, JSON.stringify(saved, null, 2) + "\n");
const deployer = account(process.env.DEPLOYER_MNEMONIC);
await ensurePqKey(deployer);
saved.deployer = deployer.evm;

const plan = [
  ["BurseAdmin", [], 6_000_000n],
  ["BurseFactory", () => [saved.contracts.BurseAdmin.address], 12_000_000n],
  ["BurseRegistry", () => [saved.contracts.BurseFactory.address], 3_000_000n],
];
const todo = plan.filter(([n]) => !saved.contracts[n]);
if (todo.length) {
  const w = await openWindow(deployer, { targets: [], maxTxs: todo.length, blocks: 200, maxValue: await windowBudget(todo.map((t) => t[2])) });
  console.log("EVM window opened", w.txhash, "maxTxs", todo.length);
  saved.txs.push({ what: `MsgOpenEVMWindow for ${todo.length} deployments`, hash: w.txhash, kind: "native" });
  save();
}
for (const [name, args, gasLimit] of todo) {
  const { abi, bytecode } = art(name);
  const ctorArgs = typeof args === "function" ? args() : args;
  const req = await new ContractFactory(abi, bytecode.object).getDeployTransaction(...ctorArgs);
  const { hash, receipt } = await evmTx(deployer, { data: req.data, gasLimit });
  if (receipt.status !== 1) throw Error(name + " deployment failed " + hash);
  const code = await provider().getCode(receipt.contractAddress);
  saved.contracts[name] = { address: receipt.contractAddress, tx: hash, gasUsed: String(receipt.gasUsed), runtimeHash: keccak256(code), args: ctorArgs };
  saved.txs.push({ what: `deploy ${name}`, hash, kind: "evm", gasUsed: String(receipt.gasUsed) });
  save();
  console.log(name, receipt.contractAddress, "gas", String(receipt.gasUsed), explorerTx(hash));
}
const f = new Contract(saved.contracts.BurseFactory.address, art("BurseFactory").abi, provider());
saved.contracts.BurseVaultImplementation = { address: await f.implementation() };
saved.contracts.LastKeyVerifier = { address: await f.lastKeyVerifier() };
save();
console.log(JSON.stringify(saved.contracts, null, 2));
