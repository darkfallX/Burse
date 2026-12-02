// Last Key signatures for the Foundry suite, from the TypeScript reference (packages/lastkey), via vm.ffi.
//   sign <seed> <role> <generation> <msgHash>   abi.encode(bytes32 commitment, bytes32 pkSeed, bytes32[67] sig)
//   key  <seed> <role> <generation>             abi.encode(bytes32 commitment, bytes32 pkSeed)
import { AbiCoder } from "ethers";
import { keygen, sign } from "../../packages/lastkey/index.mjs";

const [command, seed, role, generation, msgHash] = process.argv.slice(2);
const abi = AbiCoder.defaultAbiCoder();
const { commitment, pkSeed } = keygen(seed, Number(role), Number(generation));
if (command === "key") {
  process.stdout.write(abi.encode(["bytes32", "bytes32"], [commitment, pkSeed]));
} else if (command === "sign") {
  const sig = sign(seed, Number(role), Number(generation), msgHash);
  process.stdout.write(abi.encode(["bytes32", "bytes32", "bytes32[67]"], [commitment, pkSeed, sig]));
} else {
  throw Error("Use key or sign.");
}
