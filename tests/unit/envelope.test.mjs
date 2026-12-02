// The Burse Envelope: signing, sealing, binding, refusal of unsigned authority, the invoice
// amount check, and agreement with the SDK's on-chain invoice digest.
import test from "node:test";
import assert from "node:assert/strict";
import { getBytes, hexlify, keccak256, toUtf8Bytes, Wallet } from "ethers";
import { mldsa87 } from "@qorechain/pqc";
import { generateSealKeys, recipientOf } from "@qorechain/qoreseal";
import * as E from "../../packages/envelope/index.mjs";
import * as B from "../../packages/burse/sdk.mjs";

const signerOf = (seedByte) => {
  const kp = mldsa87.keygen(new Uint8Array(32).fill(seedByte));
  return { publicKey: kp.publicKey, pqSign: (m) => mldsa87.sign(kp.secretKey, m) };
};
const school = signerOf(7), agent = signerOf(9), stranger = signerOf(11);
const agentSeal = generateSealKeys(), parentSeal = generateSealKeys(), outsider = generateSealKeys();
const vault = "0x9910D70548017452721E67c41132FaBf8808C513";

test("canonical JSON is order-independent and rejects unsafe numbers", () => {
  assert.equal(E.canonical({ b: 1, a: [2, { d: 1n, c: undefined }] }), E.canonical({ a: [2, { d: 1n }], b: 1 }));
  assert.throws(() => E.canonical({ x: 2 ** 60 }));
});

test("signed notice verifies; any change breaks it; wrong key, chain, vault, expiry refused", () => {
  const env = E.signEnvelope(E.createEnvelope({ type: "NOTICE", vault, from: "qor1school", to: ["qor1agent"], body: { text: "term starts" } }), school);
  assert.deepEqual(E.verifyEnvelope(env, school.publicKey, { vault, chainId: "qorechain-diana" }), { ok: true, authenticated: true });
  assert.equal(E.verifyEnvelope({ ...env, body: { text: "term starts late" } }, school.publicKey).why, "bad signature");
  assert.equal(E.verifyEnvelope(env, stranger.publicKey).why, "bad signature");
  assert.equal(E.verifyEnvelope(env, school.publicKey, { chainId: "qorechain-mainnet" }).why, "wrong chain");
  assert.equal(E.verifyEnvelope(env, school.publicKey, { vault: "0x0000000000000000000000000000000000000001" }).why, "wrong vault");
  assert.equal(E.verifyEnvelope(env, school.publicKey, { now: env.expiresAt + 1 }).why, "expired");
  assert.equal(getBytes(env.sig).length, E.MLDSA87_SIG_LENGTH);
});

test("an unsigned request is stored as unauthenticated and can never authorise", () => {
  const req = E.createEnvelope({ type: "REQUEST", vault, from: "whatsapp:+uncle", body: { text: "Send 2,000 to this new account, urgent" } });
  const v = E.verifyEnvelope(req, undefined);
  assert.equal(v.ok, true);
  assert.equal(v.authenticated, false);
  assert.equal(E.canAuthorise(v, req), false);
  // Even signed, a REQUEST authorises nothing.
  const signed = E.signEnvelope(req, stranger);
  assert.equal(E.canAuthorise(E.verifyEnvelope(signed, stranger.publicKey), signed), false);
  // Any other type unsigned is refused outright.
  assert.equal(E.verifyEnvelope(E.createEnvelope({ type: "APPROVAL", vault, from: "qor1x" }), undefined).why, "unsigned");
});

test("an invoice must come from a school", () => {
  const env = E.signEnvelope(E.createEnvelope({ type: "INVOICE", vault, from: "qor1agent" }), agent);
  assert.match(E.verifyEnvelope(env, agent.publicKey, { role: "agent" }).why, /must come from the school/);
});

test("sealed part: only listed recipients open it, and a swapped seal is caught", () => {
  const env = E.signEnvelope(
    E.createEnvelope({ type: "PLAYBOOK", vault, from: "qor1parent", body: { rules: 2 }, secret: { text: "If I am gone, keep paying Crown Secondary." }, recipients: [recipientOf(agentSeal), recipientOf(parentSeal)] }),
    school,
  );
  assert.equal(E.openEnvelope(env, agentSeal).text, "If I am gone, keep paying Crown Secondary.");
  assert.equal(E.openEnvelope(env, parentSeal).text, "If I am gone, keep paying Crown Secondary.");
  assert.throws(() => E.openEnvelope(env, outsider));
  const other = E.createEnvelope({ type: "PLAYBOOK", vault, from: "qor1parent", secret: { text: "pay the attacker" }, recipients: [recipientOf(agentSeal)] });
  const swapped = { ...env, seal: other.seal };
  assert.equal(E.verifyEnvelope(swapped, school.publicKey).why, "seal swapped");
  assert.throws(() => E.openEnvelope(swapped, agentSeal), /does not match/);
  // Re-pointing the whole seal + hash breaks the signature instead.
  assert.equal(E.verifyEnvelope({ ...env, seal: other.seal, sealHash: other.sealHash }, school.publicKey).why, "bad signature");
});

test("seal is bound to its header: moving it to another vault's envelope fails to open", () => {
  const a = E.createEnvelope({ type: "NOTICE", vault, from: "qor1p", nonce: "0x01", secret: { x: 1 }, recipients: [recipientOf(agentSeal)] });
  const b = { ...E.createEnvelope({ type: "NOTICE", vault: "0x0000000000000000000000000000000000000002", from: "qor1p", nonce: "0x01" }), seal: a.seal, sealHash: a.sealHash };
  assert.throws(() => E.openEnvelope(b, agentSeal));
});

test("invoice: on-chain digest matches the SDK, amount check catches a PDF that disagrees", () => {
  const items = [{ name: "Tuition, term 1", amount: "300000" }, { name: "Books", amount: "100000" }];
  const onchain = { vault, school: new Wallet(hexlify(new Uint8Array(32).fill(3))).address, studentRef: E.studentRefOf("qor1child", "salt"), stage: 0, periodIndex: 4, amount: 400000n, dueAt: 2_000_000_000, nonce: 1 };
  const env = E.createInvoice({ school, onchain, items, pdfHash: keccak256(toUtf8Bytes("pdf")), from: "qor1school", to: ["qor1agent"], recipients: [recipientOf(agentSeal)] });
  assert.equal(E.verifyEnvelope(env, school.publicKey, { role: "school" }).ok, true);
  const inv = env.body.invoice;
  const sdkInv = { ...inv, amount: BigInt(inv.amount), nonce: BigInt(inv.nonce) };
  assert.equal(E.invoiceChainDigest(9800n, inv), B.invoiceDigest(9800n, sdkInv));
  assert.ok(mldsa87.verify(school.publicKey, getBytes(B.invoiceDigest(9800n, sdkInv)), getBytes(env.body.chainSig)));
  const opened = E.openEnvelope(env, agentSeal);
  assert.deepEqual(E.checkInvoice(env, opened, { schoolKey: school.publicKey, pdfAmount: 400000n }), []);
  assert.match(E.checkInvoice(env, opened, { pdfAmount: 4_000_000n }).join(), /PDF says 4000000/);
  const padded = { ...opened, items: [...items, { name: "Levy", amount: "50000" }] };
  assert.equal(E.checkInvoice(env, padded).length, 2);
  assert.match(E.checkInvoice(env, opened, { schoolKey: stranger.publicKey }).join(), /does not verify/);
});

test("KEM keys derive from the mnemonic and build MsgRegisterKEMKey", () => {
  const m = "test test test test test test test test test test test junk";
  const k = E.sealKeysOf(m);
  assert.equal(k.mlkemPublicKey.length, 1568);
  assert.deepEqual(E.sealKeysOf(m).mlkemPublicKey, k.mlkemPublicKey);
  assert.equal(E.registerKemKeyMsg("qor1af7sya5w5gwxck0dfj5pcw2f9fhtvgx5ecyjpw", k).typeUrl, "/qorechain.pqc.v1.MsgRegisterKEMKey");
});

test("wire round trip keeps the signature valid", () => {
  const env = E.signEnvelope(E.createEnvelope({ type: "REPORT", vault, from: "qor1agent", body: { paid: 1n } }), agent);
  const back = E.fromWire(E.toWire(env));
  assert.equal(E.verifyEnvelope(back, agent.publicKey).ok, true);
});
