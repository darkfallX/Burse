// Diagnoses a reverted vault call on Diana: gas used, digest agreement, revert reason, key status.
import { Contract } from "ethers";
import * as d from "../../packages/chain/diana.mjs";
import * as B from "../../packages/burse/sdk.mjs";

const rpc = d.provider();
const A = Object.fromEntries(["DEPLOYER", "PARENT", "SCHOOL"].map((r) => [r.toLowerCase(), d.account(process.env[r + "_MNEMONIC"])]));
const vaultAddr = process.argv[2] || "0x9910D70548017452721E67c41132FaBf8808C513";
const vault = new Contract(vaultAddr, B.ABI.vault, rpc);
const rc = await rpc.getTransactionReceipt("0x12aa481eca173a2780120c8bee154b354042e8debee7aeef5e15816db7839071");
console.log("gasUsed", String(rc?.gasUsed), "status", rc?.status);
const now = (await rpc.getBlock("latest")).timestamp;
const sign = async (s, action, ph) => {
  const dl = now + 3600;
  const n = await vault.nonces(s.evm);
  return { dl, n, sig: B.pqSignDigest(s, B.actionDigest(9800, vaultAddr, s.evm, action, n, dl, ph)) };
};
console.log("guardian", await vault.guardian(), "parent", A.parent.evm);
const acc = await sign(A.school, "ACCEPT", B.params.accept(A.parent.evm));
const add = await sign(A.parent, "ADD_INSTITUTION", B.params.addInstitution(A.school.evm));
const onchain = await vault.actionDigest(A.parent.evm, B.b32("ADD_INSTITUTION"), add.dl, B.params.addInstitution(A.school.evm));
console.log("digest match", onchain === B.actionDigest(9800, vaultAddr, A.parent.evm, "ADD_INSTITUTION", add.n, add.dl, B.params.addInstitution(A.school.evm)));
const ks = new Contract("0x0000000000000000000000000000000000000a02", ["function pqcKeyStatus(address) view returns (bool,uint8,bytes,bool)"], rpc);
for (const [n, a] of [["parent", A.parent], ["school", A.school]]) {
  const k = await ks.pqcKeyStatus(a.evm);
  console.log("keyStatus", n, k[0], k[1], k[2].length, k[3], "matches local", k[2] === "0x" + Buffer.from(a.pqKey.publicKey).toString("hex"));
}
const data = B.iface.vault.encodeFunctionData("proposeInstitution", [A.school.evm, add.dl, add.sig, acc.sig]);
for (const gas of [3_000_000n, 9_000_000n]) {
  try {
    await rpc.call({ from: A.deployer.evm, to: vaultAddr, data, gasLimit: gas });
    console.log(String(gas), "call OK");
  } catch (e) {
    let why = e.shortMessage;
    try { why = B.iface.vault.parseError(e.data)?.args?.[0] ?? why; } catch {}
    console.log(String(gas), "revert:", why, String(e.data || "").slice(0, 140));
  }
}
// Is the problem the delegatecall path? Ask the admin module's view of the registry and a plain vault view.
console.log("registry payoutOf school", await new Contract(await vault.registry(), B.ABI.registry, rpc).payoutOf(A.school.evm));
rpc.destroy();
