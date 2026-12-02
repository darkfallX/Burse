// Spikes S3 and S4: real gas on Diana, measured with eth_estimateGas because Diana's receipts
// report max(actual, 50% of the limit).
//   S3: LastKeyVerifier.verify on the worst-case and a typical message (the WOTS cost alone).
//   S4: one pqcVerify (0x0a01) call with an ML-DSA-87 signature, and pqcKeyStatus (0x0a02).
// Result in submission/spike-s3-s4.json.
import fs from "node:fs";
import { Interface, keccak256, toUtf8Bytes, hexlify, getBytes, ZeroHash } from "ethers";
import * as d from "../../packages/chain/diana.mjs";
import * as LK from "../../packages/lastkey/index.mjs";

const rpc = d.provider();
const dep = JSON.parse(fs.readFileSync("submission/diana-deployment.json", "utf8"));
const lkv = dep.contracts?.LastKeyVerifier ?? dep.LastKeyVerifier;
const verifier = lkv?.address ?? lkv ?? "0x2D8Aaf8D29a9fFb111C3Bf89a296035f66D3ffA2";
const from = d.account(process.env.DEPLOYER_MNEMONIC).evm;
const out = { spike: "S3+S4", at: new Date().toISOString(), verifier, s3: {}, s4: {} };

const vIface = new Interface(["function verify(bytes32 commitment, bytes32 pkSeed, bytes32 msgHash, bytes32[67] sig) pure returns (bool)"]);
const seed = keccak256(toUtf8Bytes("s3-demo-seed"));
const key = LK.keygen(seed, LK.ROLE.GUARDIAN, 0);
for (const [name, msg] of [["worst case (all-zero digits)", ZeroHash], ["typical message", keccak256(toUtf8Bytes("MIGRATE to a fresh vault"))]]) {
  const sig = LK.sign(seed, LK.ROLE.GUARDIAN, 0, msg).map((x) => hexlify(x));
  const data = vIface.encodeFunctionData("verify", [key.commitment, key.pkSeed, msg, sig]);
  const ok = vIface.decodeFunctionResult("verify", await rpc.call({ from, to: verifier, data }))[0];
  const gas = await rpc.estimateGas({ from, to: verifier, data });
  out.s3[name] = { verifies: ok, gas: String(gas), keccakCalls: LK.verifyCost(msg) };
  console.log("S3", name.padEnd(30), "verifies", ok, "gas", String(gas), "keccak", LK.verifyCost(msg));
}

const acct = d.account(process.env.PARENT_MNEMONIC);
const digest = keccak256(toUtf8Bytes("S4 sample digest"));
const sig = acct.pqSign(getBytes(digest));
const pIface = new Interface(["function pqcVerify(bytes key, bytes sig, bytes message) view returns (bool)", "function pqcKeyStatus(address) view returns (bool,uint8,bytes,bool)"]);
const vdata = pIface.encodeFunctionData("pqcVerify", [acct.pqKey.publicKey, sig, digest]);
const vres = pIface.decodeFunctionResult("pqcVerify", await rpc.call({ from, to: "0x0000000000000000000000000000000000000a01", data: vdata }))[0];
const vgas = await rpc.estimateGas({ from, to: "0x0000000000000000000000000000000000000a01", data: vdata });
const kdata = pIface.encodeFunctionData("pqcKeyStatus", [acct.evm]);
const kgas = await rpc.estimateGas({ from, to: "0x0000000000000000000000000000000000000a02", data: kdata });
out.s4 = { pqcVerify: { verifies: vres, gas: String(vgas), calldataBytes: getBytes(vdata).length }, pqcKeyStatus: { gas: String(kgas) } };
console.log("S4 pqcVerify verifies", vres, "gas", String(vgas), "| pqcKeyStatus gas", String(kgas));
out.pass = Object.values(out.s3).every((x) => x.verifies && BigInt(x.gas) < 5_000_000n) && vres;
fs.writeFileSync("submission/spike-s3-s4.json", JSON.stringify(out, null, 2) + "\n");
console.log(out.pass ? "PASS" : "FAIL");
rpc.destroy();
