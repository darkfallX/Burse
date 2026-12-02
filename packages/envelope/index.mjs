// The Burse Envelope (spec section 9): one message format for the browser, the agent, the scripts
// and the tests. Every envelope is canonical JSON, signed with ML-DSA-87, and its private part is
// sealed with ML-KEM-1024 to each recipient's key registered on QoreChain (MsgRegisterKEMKey),
// using QoreSeal.
//
// One change from the spec, recorded in docs/DECISIONS.md: the spec signs "the envelope without
// sig and seal", which would let anyone swap the sealed body under a valid signature. Here the
// signed part carries `sealHash` (SHA-256 of the seal bytes), and the seal's AAD is the envelope's
// header digest, so the seal and the signature are bound to each other.
import { sha256, keccak256, toUtf8Bytes, getBytes, hexlify, concat, AbiCoder } from "ethers";
import { mldsa87 } from "@qorechain/pqc";
import { seal as qsSeal, open as qsOpen, deriveSealKeys, buildRegisterKemKeyMessage } from "@qorechain/qoreseal";

export const VERSION = 1;
export const TYPES = Object.freeze([
  "INVOICE", "APPROVAL_REQUEST", "APPROVAL", "NOTICE", "REQUEST", "HEARTBEAT",
  "GRADUATION", "PLAYBOOK", "REPORT", "HANDOVER",
]);
/** Types that may only ever be signed by one kind of sender, checked by verifyEnvelope's `roles`. */
export const SIGNER_ROLE = Object.freeze({
  INVOICE: "school", GRADUATION: "university", APPROVAL: "guardian", PLAYBOOK: "guardian",
  HEARTBEAT: "guardian", REPORT: "agent", APPROVAL_REQUEST: "agent", HANDOVER: "guardian",
});
export const DOMAIN = "BURSE-ENV-v1";
export const MLDSA87_SIG_LENGTH = 4627;
export const MLDSA87_KEY_LENGTH = 2592;

// ---------- canonical JSON ----------
/** Keys sorted, no whitespace, bigint as decimal string, undefined fields dropped. */
export function canonical(v) {
  if (typeof v === "bigint") return JSON.stringify(String(v));
  if (v instanceof Uint8Array) return JSON.stringify(hexlify(v));
  if (v === null || typeof v !== "object") {
    if (typeof v === "number" && !Number.isSafeInteger(v)) throw Error("Envelope numbers must be safe integers");
    return JSON.stringify(v);
  }
  if (Array.isArray(v)) return "[" + v.map(canonical).join(",") + "]";
  return "{" + Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => JSON.stringify(k) + ":" + canonical(v[k])).join(",") + "}";
}

// ---------- digests ----------
const signedPart = (env) => {
  const { sig, seal, ...rest } = env;
  return rest;
};
/** SHA-256("BURSE-ENV-v1" ‖ canonical(envelope without sig and seal)), as 32 bytes hex. */
export const envelopeDigest = (env) => sha256(concat([toUtf8Bytes(DOMAIN), toUtf8Bytes(canonical(signedPart(env)))]));
/** What the seal's AAD binds to: who, what, for which vault, and which nonce. */
export const headerDigest = (env) =>
  sha256(toUtf8Bytes(DOMAIN + "|header|" + canonical({ v: env.v, type: env.type, chainId: env.chainId, vault: env.vault, from: env.from, to: env.to, nonce: env.nonce })));

// ---------- build, seal, sign ----------
/**
 * A new unsigned envelope. `body` is public (it may hold the on-chain fields the vault needs);
 * `secret` (optional) is sealed to `recipients` (QoreSeal recipients: { mlkemPublicKey, x25519PublicKey? }).
 */
export function createEnvelope({ type, chainId = "qorechain-diana", vault, from, to = [], nonce, createdAt, expiresAt, body = {}, secret, recipients = [], mode = "mlkem" }) {
  if (!TYPES.includes(type)) throw Error("Unknown envelope type: " + type);
  if (!from) throw Error("Envelope needs a sender");
  const now = Math.floor(Date.now() / 1000);
  const env = {
    v: VERSION, type, chainId, vault: vault ? String(vault).toLowerCase() : undefined, from, to: [...to],
    nonce: nonce ?? hexlify(crypto.getRandomValues(new Uint8Array(16))),
    createdAt: createdAt ?? now, expiresAt: expiresAt ?? now + 7 * 86400, body,
  };
  if (secret !== undefined) {
    if (!recipients.length) throw Error("A sealed part needs at least one recipient");
    const sealBytes = qsSeal({
      chainId, purpose: "burse-" + type.toLowerCase(), recipients, mode,
      plaintext: toUtf8Bytes(canonical(secret)), aad: getBytes(headerDigest(env)),
    });
    env.seal = hexlify(sealBytes);
    env.sealHash = sha256(sealBytes);
  }
  return env;
}

/** Sign with an ML-DSA-87 signer: anything with `pqSign(bytes) → Uint8Array`, or a raw secret key. */
export function signEnvelope(env, signer) {
  const digest = getBytes(envelopeDigest(env));
  const sig = typeof signer?.pqSign === "function" ? signer.pqSign(digest) : mldsa87.sign(getBytes(signer), digest);
  return { ...env, sig: hexlify(sig) };
}

/** Open the sealed part with the recipient's QoreSeal keys. Checks the seal against `sealHash` first. */
export function openEnvelope(env, keys) {
  if (!env.seal) return undefined;
  if (sha256(env.seal) !== env.sealHash) throw Error("Seal does not match the signed sealHash");
  const plain = qsOpen({
    chainId: env.chainId, purpose: "burse-" + env.type.toLowerCase(),
    envelope: getBytes(env.seal), keys, aad: getBytes(headerDigest(env)),
  });
  return JSON.parse(new TextDecoder().decode(plain));
}

// ---------- verify ----------
/**
 * Check an envelope. Returns { ok, authenticated, why }. An unsigned REQUEST is accepted as
 * `authenticated: false` (spec: stored, shown, never authorises anything); every other type must
 * be signed. `publicKey` is the sender's ML-DSA-87 key (from pqcKeyStatus / the registry).
 */
export function verifyEnvelope(env, publicKey, { now = Math.floor(Date.now() / 1000), chainId, vault, role } = {}) {
  const fail = (why) => ({ ok: false, authenticated: false, why });
  if (!env || env.v !== VERSION) return fail("unsupported version");
  if (!TYPES.includes(env.type)) return fail("unknown type");
  if (chainId && env.chainId !== chainId) return fail("wrong chain");
  if (vault && env.vault !== String(vault).toLowerCase()) return fail("wrong vault");
  if (!Number.isSafeInteger(env.expiresAt) || env.expiresAt < now) return fail("expired");
  if (env.createdAt > now + 300) return fail("from the future");
  if (env.seal && sha256(env.seal) !== env.sealHash) return fail("seal swapped");
  if (!env.sig) return env.type === "REQUEST" ? { ok: true, authenticated: false, why: "unsigned request" } : fail("unsigned");
  if (role && SIGNER_ROLE[env.type] && SIGNER_ROLE[env.type] !== role) return fail(`${env.type} must come from the ${SIGNER_ROLE[env.type]}`);
  if (!publicKey) return fail("no key for the sender");
  const sig = getBytes(env.sig);
  if (sig.length !== MLDSA87_SIG_LENGTH) return fail("not an ML-DSA-87 signature");
  if (!mldsa87.verify(getBytes(publicKey), getBytes(envelopeDigest(env)), sig)) return fail("bad signature");
  return { ok: true, authenticated: true };
}

/** The one rule the agent and the UI share: only a verified, signed, non-REQUEST envelope can authorise anything. */
export const canAuthorise = (verdict, env) => Boolean(verdict?.ok && verdict.authenticated && env?.type !== "REQUEST");

// ---------- the INVOICE body and its on-chain twin ----------
const coder = AbiCoder.defaultAbiCoder();
export const INVOICE_TUPLE = "tuple(address vault,address school,bytes32 studentRef,uint8 stage,uint32 periodIndex,uint128 amount,uint64 dueAt,bytes32 itemsHash,uint64 nonce)";
/** keccak(abi.encode("BURSE-INVOICE-V1", chainid, inv)), the digest the school's on-chain signature covers. */
export const invoiceChainDigest = (evmChainId, inv) =>
  keccak256(coder.encode(["string", "uint256", INVOICE_TUPLE], ["BURSE-INVOICE-V1", evmChainId, invoiceTuple(inv)]));
export const invoiceTuple = (i) => [i.vault, i.school, i.studentRef, i.stage, i.periodIndex, BigInt(i.amount), i.dueAt, i.itemsHash, BigInt(i.nonce)];
/** keccak of the canonical line items: what `itemsHash` commits to. */
export const itemsHashOf = (items) => keccak256(toUtf8Bytes("BURSE-ITEMS-v1|" + canonical(items)));
/** studentRef = keccak(childAccount ‖ schoolSalt): the school knows the child, the chain does not. */
export const studentRefOf = (childAccount, schoolSalt) => keccak256(toUtf8Bytes(String(childAccount).toLowerCase() + "|" + schoolSalt));

/**
 * A school's invoice: public on-chain fields plus the school's ML-DSA-87 signature over the
 * on-chain digest (what pqcVerify checks), and the line items and PDF hash sealed to the agent.
 */
export function createInvoice({ school, evmChainId = 9800n, onchain, items, pdfHash, note, recipients, from, to, expiresAt }) {
  const inv = { ...onchain, itemsHash: itemsHashOf(items), amount: String(onchain.amount), nonce: String(onchain.nonce) };
  const chainSig = hexlify(school.pqSign(getBytes(invoiceChainDigest(evmChainId, inv))));
  const env = createEnvelope({
    type: "INVOICE", vault: inv.vault, from, to, expiresAt: expiresAt ?? Number(inv.dueAt),
    body: { invoice: inv, chainSig }, secret: { items, pdfHash, note }, recipients,
  });
  return signEnvelope(env, school);
}

/**
 * The checks the agent runs on an opened invoice before it will pay (spec: "the PDF-vs-signed-bytes
 * check"). Returns a list of problems; empty means the signed amount and the sealed details agree.
 */
export function checkInvoice(env, opened, { evmChainId = 9800n, schoolKey, pdfAmount } = {}) {
  const problems = [];
  const inv = env.body?.invoice;
  if (!inv) return ["no invoice body"];
  if (itemsHashOf(opened?.items ?? []) !== inv.itemsHash) problems.push("line items do not match the signed itemsHash");
  const total = (opened?.items ?? []).reduce((s, it) => s + BigInt(it.amount), 0n);
  if (total !== BigInt(inv.amount)) problems.push(`line items add up to ${total}, signed amount is ${inv.amount}`);
  if (pdfAmount !== undefined && BigInt(pdfAmount) !== BigInt(inv.amount)) problems.push(`the PDF says ${pdfAmount}, the signed amount is ${inv.amount}`);
  if (schoolKey && !mldsa87.verify(getBytes(schoolKey), getBytes(invoiceChainDigest(evmChainId, inv)), getBytes(env.body.chainSig)))
    problems.push("the on-chain signature does not verify");
  return problems;
}

// ---------- KEM keys ----------
/** QoreSeal keys from a BIP-39 mnemonic (index 0; move the index to rotate). */
export const sealKeysOf = (mnemonic, index = 0) => deriveSealKeys({ mnemonic, index });
/** MsgRegisterKEMKey for a qor1 account. */
export const registerKemKeyMsg = (qor, keys) => buildRegisterKemKeyMessage({ sender: qor, mlkemPublicKey: keys.mlkemPublicKey });

// ---------- wire ----------
export const toWire = (env) => canonical(env);
export const fromWire = (text) => JSON.parse(text);
