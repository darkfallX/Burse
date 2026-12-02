// Spike S7: do the AI precompiles answer on Diana? aiRiskScore (0x0B01), aiAnomalyCheck (0x0B02).
import { Interface, ZeroAddress } from "ethers";
import * as d from "../../packages/chain/diana.mjs";
const rpc = d.provider();
const sigs = ["function aiRiskScore(address,address,uint256,bytes) view returns (uint8,uint256)", "function aiAnomalyCheck(address,uint256) view returns (bool,uint8)"];
const I = new Interface(sigs);
for (const [name, to, args] of [["aiRiskScore", "0x0000000000000000000000000000000000000B01", [ZeroAddress, ZeroAddress, 1n, "0x"]], ["aiAnomalyCheck", "0x0000000000000000000000000000000000000B02", [ZeroAddress, 1n]]]) {
  let res;
  try { res = await rpc.call({ to, data: I.encodeFunctionData(name, args) }); } catch (e) { res = "error: " + e.shortMessage; }
  const code = await rpc.getCode(to);
  console.log(name, to, "returns", JSON.stringify(res).slice(0, 80), "code", code.slice(0, 20));
}
rpc.destroy();
