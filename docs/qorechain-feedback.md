# Feedback for QoreChain, from building Burse on Diana

Everything here was measured on Diana (`qorechain-diana`, EVM 9800) on 2 December 2026. The scripts and their saved output are listed with each point, so each one can be re-run.

## What worked well

- **`pqcVerify` (0x0a01) and `pqcKeyStatus` (0x0a02)** are the core of Burse. Every invoice, approval, Playbook, registry change and handover is checked on chain against the signer's *current* registered key.
  - One `pqcVerify` costs 312,200 gas (`scripts/spikes/s3-s4-gas.mjs`).
  - One `pqcKeyStatus` read costs 24,026 gas.
- **The checks follow a rotated key.** After `MsgRotatePQCKey`, a registry action signed with the new key is accepted and the old key is refused. We changed nothing in the contract (`scripts/spikes/s9-s10-keys-governance.mjs`). That is why Burse stores accounts, never keys.
- **Scoped EVM windows** give the agent a natural least-privilege lane: one target (the vault), one transaction, and a fee-only value.
- **Smart-account spending rules** (`scripts/spikes/s5-float.mjs`):
  - The per-transaction cap, the daily cap, revocation and expiry are all enforced by the chain.
  - Each refusal reason is precise, for example `daily limit 500000 … exceeded: spent 400000, remaining 100000, attempted 300000`.
- **The KEM key registry and QoreSeal** let a school seal an invoice to the agent's key read from chain. Only the agent can open it (`scripts/spikes/s11-seal.mjs`).

## Friction we hit, with a suggestion each

1. **`gasUsed` in EVM receipts is never below 50% of the gas limit.** For example, `payPlaybook` reports 300,000 with a 600,000 limit. The real cost is only visible through `eth_estimateGas`.
   - *Suggestion:* document this, or report the real `gasUsed` and the charged amount separately.
2. **`eth_estimateGas` refuses anything above 5M**, so heavy calls need a manual gas limit. *Suggestion:* document the cap.
3. **A refused smart-account call still lands with code 0.** The refusal appears only as an `abstractaccount_execution_failed` event. Our first relay counted a refused over-cap payment as a success, and only the bookshop's unchanged balance gave it away.
   - *Suggestion:* return a non-zero code, or make the SDK's relay helper raise on that event.
4. **An `approve` counts as outflow against the spending cap**, and was refused for the amount, not for being an unlisted call. This is reasonable, but surprising next to `allowed_evm_calls`.
   - *Suggestion:* say in the docs which check runs first.
5. **fUSD sent through the bank arrives as denom `erc20:0x9714…`, and a contract can't spend it** until `MsgConvertCoin` (about 600k gas).
   - *Suggestion:* mention this next to the faucet, or offer an "into my EVM balance" option there.
6. **`/qorechain/pqc/v1/algorithms` returns `501 Not Implemented`.** We read the `x/pqc` params and scan governance proposals by message type instead. Proposal 4 (`MsgDeprecateAlgorithm`, rejected) shows that watch works.
7. **The AI precompiles `aiRiskScore` (0x0B01) and `aiAnomalyCheck` (0x0B02) return `0x` and have no code** (`scripts/diag/s7-ai-precompiles.mjs`). Burse doesn't depend on them.
8. **Smart-account authenticators are classical only** (`secp256k1`, `ed25519`). Burse therefore treats the float's term key as a classical-era convenience, capped at one term's float, and retires it on a fixed date (Sunset 1).
   - *Suggestion:* an ML-DSA authenticator scheme would remove this limit.
9. **A fee-grant refusal prints raw address bytes.** The error reads "… does not allow to pay fees for �8…" instead of the bech32 addresses (`scripts/spikes/s8-feegrant.mjs`). The refusal itself is correct: "fee limit exceeded" and "fee-grant not found" after expiry.
   - *Suggestion:* format the granter and grantee as `qor1…` in the error.
10. **A hybrid-signed bank send needs about 205k gas**, so a 200k limit runs out. The fee is still charged, here to the fee granter.
    - *Suggestion:* publish a gas table for hybrid transactions next to the fee docs.
