// Replays a mined Diana transaction as eth_call at the block before it (and now), with its own calldata.
import * as B from "../../packages/burse/sdk.mjs";
const RPC = "https://evm-testnet.qore.host";
const rpc = async (method, params) => {
  const j = await (await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json();
  return j;
};
const hash = process.argv[2];
const tx = (await rpc("eth_getTransactionByHash", [hash])).result;
const bn = parseInt(tx.blockNumber);
for (const tag of ["0x" + (bn - 1).toString(16), "latest"]) {
  const r = await rpc("eth_call", [{ from: tx.from, to: tx.to, data: tx.input, gas: tx.gas }, tag]);
  let why = r.error ? r.error.message : "OK";
  try { if (r.error?.data) why += " | " + B.iface.vault.parseError(r.error.data)?.args?.[0]; } catch {}
  console.log(tag, why);
}
const est = await rpc("eth_estimateGas", [{ from: tx.from, to: tx.to, data: tx.input }]);
console.log("estimateGas", est.result ? parseInt(est.result) : JSON.stringify(est.error));
