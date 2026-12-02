// Burse SDK: ABIs, digests and signatures, shared by scripts, the agent and tests.
// Every digest here must match the contracts exactly (contracts/evm/BurseStorage.sol, BurseVault.sol,
// BurseRegistry.sol); the Diana spikes prove they do, because the chain refuses anything else.
import fs from "node:fs";
import { AbiCoder, Interface, Contract, keccak256, encodeBytes32String, getBytes, hexlify } from "ethers";
import * as lk from "../lastkey/index.mjs";

// ABIs are committed in ./abi (exported from Foundry's out/ by scripts/export-abis.mjs), so no build step is needed.
const here = new URL("../../", import.meta.url);
const art = (name) => JSON.parse(fs.readFileSync(new URL(`./abi/${name}.json`, import.meta.url), "utf8"));
export const ABI = {
  vault: [...art("BurseVault"), ...art("BurseAdmin").filter((f) => f.type === "function" && !art("BurseVault").some((g) => g.name === f.name))],
  factory: art("BurseFactory"),
  registry: art("BurseRegistry"),
  baseline: art("BaselineVault"),
  erc20: [
    "function transfer(address,uint256) returns (bool)",
    "function balanceOf(address) view returns (uint256)",
    "function decimals() view returns (uint8)",
  ],
};
export const iface = Object.fromEntries(Object.entries(ABI).map(([k, v]) => [k, new Interface(v)]));
export function loadDeployment() {
  return JSON.parse(fs.readFileSync(new URL("submission/diana-deployment.json", here), "utf8"));
}

const abi = AbiCoder.defaultAbiCoder();
export const b32 = (s) => encodeBytes32String(s);

export const KIND = { SCHOOL: 0, EXAMS: 1, UNIVERSITY: 2 };
export const ROLE = { GUARDIAN: 0, CHILD: 1 };
export const MODE = { CLASSICAL_SUNSET: 1, QDAY: 2, RELEASED: 4, RETIRED: 8, MIGRATED: 16 };
export const LK = { ENTER_QDAY: 1, REMOVE_INSTITUTION: 2, MIGRATE: 3, CHILD_COME_OF_AGE_QDAY: 4 };

export const INVOICE_T =
  "tuple(address vault,address school,bytes32 studentRef,uint8 stage,uint32 periodIndex,uint128 amount,uint64 dueAt,bytes32 itemsHash,uint64 nonce)";
export const ATTEST_T = "tuple(address vault,address university,bytes32 studentRef,uint64 graduatedAt,uint64 nonce)";
export const RULE_T = "tuple(address payee,address payout,uint128 amountPerPeriod,uint8 stageIndex,uint32 firstPeriod,uint32 lastPeriod)[]";
export const LKSTATE_T = "tuple(bytes32 commitment,bytes32 pkSeed,uint32 generation)";
export const MIGRATE_T = `tuple(address newGuardian,address newAgent,address newFloat,${LKSTATE_T} guardianKey,${LKSTATE_T} childKey)`;

export const invoiceTuple = (i) => [i.vault, i.school, i.studentRef, i.stage, i.periodIndex, i.amount, i.dueAt, i.itemsHash, i.nonce];

export function invoiceDigest(chainId, inv) {
  return keccak256(abi.encode(["string", "uint256", INVOICE_T], ["BURSE-INVOICE-V1", chainId, invoiceTuple(inv)]));
}
export function invoiceKey(inv) {
  return keccak256(abi.encode(["address", "uint8", "uint32", "uint64"], [inv.school, inv.stage, inv.periodIndex, inv.nonce]));
}
export function decisionDigest(chainId, vault, key, journalRoot) {
  return keccak256(abi.encode(["string", "uint256", "address", "bytes32", "bytes32"], ["BURSE-DECISION-V1", chainId, vault, key, journalRoot]));
}
export function attestationDigest(chainId, att) {
  return keccak256(
    abi.encode(["string", "uint256", ATTEST_T], ["BURSE-GRADUATION-V1", chainId, [att.vault, att.university, att.studentRef, att.graduatedAt, att.nonce]]),
  );
}
export function actionDigest(chainId, vault, signer, action, nonce, deadline, paramsHash) {
  return keccak256(
    abi.encode(
      ["string", "uint256", "address", "bytes32", "address", "uint256", "uint64", "bytes32"],
      ["BURSE-V1", chainId, vault, b32(action), signer, nonce, deadline, paramsHash],
    ),
  );
}
export function registryDigest(chainId, registry, institution, action, nonce, deadline, paramsHash) {
  return keccak256(
    abi.encode(
      ["string", "uint256", "address", "bytes32", "address", "uint256", "uint64", "bytes32"],
      ["BURSE-REGISTRY-V1", chainId, registry, b32(action), institution, nonce, deadline, paramsHash],
    ),
  );
}
export const params = {
  accept: (guardian) => keccak256(abi.encode(["address"], [guardian])),
  addInstitution: (inst) => keccak256(abi.encode(["address"], [inst])),
  remove: (inst) => keccak256(abi.encode(["address"], [inst])),
  approve: (key, maxAmount) => keccak256(abi.encode(["bytes32", "uint128"], [key, maxAmount])),
  playbook: (rules, textHash) => keccak256(abi.encode([RULE_T, "bytes32"], [rules.map(ruleTuple), textHash])),
  comeOfAge: (newFloat, c, s) => keccak256(abi.encode(["address", "bytes32", "bytes32"], [newFloat, c, s])),
  enterQDay: (reason) => keccak256(abi.encode(["uint8"], [reason])),
  register: (name, country, kind, payout) => keccak256(abi.encode(["string", "string", "uint8", "address"], [name, country, kind, payout])),
  payoutChange: (p) => keccak256(abi.encode(["address"], [p])),
  none: "0x" + "00".repeat(32),
};
export const ruleTuple = (r) => [r.payee, r.payout, r.amountPerPeriod, r.stageIndex, r.firstPeriod, r.lastPeriod];

export function lastKeyMessage(chainId, vault, role, generation, action, paramsBytes, nextCommitment, nextPkSeed) {
  return keccak256(
    abi.encode(
      ["string", "uint256", "address", "uint8", "uint32", "uint8", "bytes32", "bytes32", "bytes32"],
      ["BURSE-LK-MSG-v1", chainId, vault, role, generation, action, keccak256(paramsBytes), nextCommitment, nextPkSeed],
    ),
  );
}

/** Sign a Last Key action. Returns everything lastKeyAction() takes. */
export function lastKeySign({ chainId, vault, seed, role, generation, action, paramsBytes, nextSeed }) {
  const next = lk.keygen(nextSeed, role, 1);
  const m = lastKeyMessage(chainId, vault, role, generation, action, paramsBytes, next.commitment, next.pkSeed);
  return { m, sig: lk.sign(seed, role, generation, m), nextCommitment: next.commitment, nextPkSeed: next.pkSeed };
}
export const encodeMigrate = (p) =>
  abi.encode(
    [MIGRATE_T],
    [[p.newGuardian, p.newAgent, p.newFloat, [p.guardianKey.commitment, p.guardianKey.pkSeed, p.guardianKey.generation], [p.childKey.commitment, p.childKey.pkSeed, p.childKey.generation]]],
  );
export const encodeUint8 = (n) => abi.encode(["uint8"], [n]);

/** ML-DSA-87 over the 32 bytes of a digest, as pqcVerify checks it. */
export const pqSignDigest = (acct, digest) => hexlify(acct.pqSign(getBytes(digest)));

export { lk, abi as coder };
