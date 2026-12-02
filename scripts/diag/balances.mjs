import * as d from "../../packages/chain/diana.mjs";
import { Contract } from "ethers";
const rpc = d.provider();
const t = new Contract(d.FUSD, ["function balanceOf(address) view returns (uint256)"], rpc);
for (const r of ["DEPLOYER","PARENT","AGENT"]) { const a = d.account(process.env[r+"_MNEMONIC"]);
  const bank = await (await fetch(`${d.REST}/cosmos/bank/v1beta1/balances/${a.qor}`)).json();
  console.log(r, a.evm, "erc20", String(await t.balanceOf(a.evm)), JSON.stringify(bank.balances)); }
rpc.destroy();
