// Creates Burse's own Diana accounts (deployer, agent, parent, child, school, university, attacker)
// in .env (git-ignored) if missing, and funds the deployer from Clainova's testnet sponsor.
// The sponsor mnemonic is read at run time from the Clainova folder and never written anywhere here.
//   node scripts/spikes/fund-deployer.mjs
import fs from "node:fs";
import { account, freshMnemonic, sendMsg, nativeTx, read, ensurePqKey } from "../../packages/chain/diana.mjs";

const ENV = ".env";
const ROLES = ["DEPLOYER", "AGENT", "PARENT", "CHILD", "SCHOOL", "UNIVERSITY", "ATTACKER"];
let env = fs.existsSync(ENV) ? fs.readFileSync(ENV, "utf8") : "";
for (const r of ROLES) {
  if (!new RegExp(`^${r}_MNEMONIC=`, "m").test(env)) env += `${r}_MNEMONIC="${freshMnemonic()}"\n`;
}
fs.writeFileSync(ENV, env);
const get = (name) => env.match(new RegExp(`^${name}="?([^"\n]+)"?`, "m"))[1];

const host = fs.readFileSync("../QoreChain  hackathon/.data/host.env", "utf8");
const sponsor = account(host.match(/^SPONSOR_MNEMONIC="?([^"\n]+)"?/m)[1].trim());
const deployer = account(get("DEPLOYER_MNEMONIC"));

const bal = async (a) => (await read("bank", a.qor)).balances;
console.log("sponsor", sponsor.qor, JSON.stringify(await bal(sponsor)));
const before = await read("account", deployer.qor);
if (before.missing || process.argv.includes("--again")) {
  // 120 QOR for gas across the whole build, 400 fUSD for the demo trusts.
  const r = await nativeTx(sponsor, [sendMsg(sponsor.qor, deployer.qor, { uqor: 120_000_000n, fusd: 400_000_000n })], { gas: 300000n });
  console.log("funded deployer", deployer.qor, deployer.evm, "tx", r.txhash);
}
console.log("deployer", deployer.qor, deployer.evm, JSON.stringify(await bal(deployer)));
const reg = await ensurePqKey(deployer);
if (reg) console.log("registered deployer ML-DSA-87 key, tx", reg.txhash);
