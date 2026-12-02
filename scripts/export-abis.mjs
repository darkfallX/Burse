// Copies the contract ABIs from Foundry's out/ (git-ignored) into packages/burse/abi/ (committed),
// so the server, the agent and verify-life run from a fresh clone without Foundry.
// Run after every `forge build`:  node scripts/export-abis.mjs
import fs from "node:fs";
const names = ["BurseVault", "BurseAdmin", "BurseFactory", "BurseRegistry", "BaselineVault", "LastKeyVerifier"];
for (const n of names) {
  const file = fs.existsSync(`out/${n}.sol/${n}.json`) ? `out/${n}.sol/${n}.json` : `out/LastKey.sol/${n}.json`;
  const { abi } = JSON.parse(fs.readFileSync(file, "utf8"));
  fs.writeFileSync(`packages/burse/abi/${n}.json`, JSON.stringify(abi, null, 1) + "\n");
  console.log(n, abi.length, "entries");
}
