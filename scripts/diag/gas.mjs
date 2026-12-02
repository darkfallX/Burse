// Prints gasUsed for the named S2 transactions (spikes S3 and S4). Diana reports at least 50% of the limit.
import * as d from "../../packages/chain/diana.mjs";
const rpc = d.provider();
const txs = {
  "payInvoice (2× pqcVerify)": "0x24cd85c43d976ee9fa4ef9b4b1bea4e09999f93a39dd7a70012156dbce99114f",
  "proposeInstitution (2× pqcVerify)": "0x1da9e73bddbbade083da57f023ee5821610b21d7ee5b9a7f5e7a6154c8224295",
  "lastKeyAction MIGRATE (WOTS + new vault)": "0xb67c518725a971fdf41c295fbe91331ff2e12eca58b7b588d226c0237c61e2be",
  "payPlaybook": "0x989bbb45fb71a01bf8e255c40a4e62e1f85219ebfa1018e2c7f94865e60914e2",
};
const out = {};
for (const [k, h] of Object.entries(txs)) {
  const [r, t] = await Promise.all([rpc.getTransactionReceipt(h), rpc.getTransaction(h)]);
  out[k] = { gasUsed: String(r.gasUsed), gasLimit: String(t.gasLimit), status: r.status };
  console.log(k.padEnd(42), "used", String(r.gasUsed).padStart(9), "limit", String(t.gasLimit).padStart(9));
}
const est = await rpc.estimateGas({ from: "0x0000000000000000000000000000000000000001", to: "0x2D8Aaf8D29a9fFb111C3Bf89a296035f66D3ffA2", data: "0x" }).catch(() => null);
rpc.destroy();
