// Inspects the float after S5: bookshop balance, the rules as stored, and the over-cap tx's events.
import { Contract } from "ethers";
import * as d from "../../packages/chain/diana.mjs";
import * as B from "../../packages/burse/sdk.mjs";
const rpc = d.provider();
const fusd = new Contract(d.FUSD, B.ABI.erc20, rpc);
const f = d.account(process.env.FLOAT_MNEMONIC);
console.log("bookshop fUSD", String(await fusd.balanceOf("0x00000000000000000000000000000000b00c5e11")), "float fUSD", String(await fusd.balanceOf(f.evm)));
console.log("rules", JSON.stringify((await d.read("rules", f.qor)).rules));
for (const h of process.argv.slice(2)) {
  const { tx_response: r } = await d.read("receipt", h);
  console.log(h.slice(0, 10), "code", r.code, "gas", r.gas_used, "/", r.gas_wanted, "log", (r.raw_log || "").slice(0, 200));
  for (const e of r.events || []) if (/abstract|evm|ethereum|transfer/i.test(e.type)) console.log("  ", e.type, JSON.stringify(e.attributes.map((a) => [a.key, String(a.value).slice(0, 70)])).slice(0, 400));
}
rpc.destroy();
