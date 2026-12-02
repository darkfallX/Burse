// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @title PqAuth: post-quantum signature checks against QoreChain's own key registry.
/// @notice Contracts store accounts, never keys. The signer's current ML-DSA-87 public key is read
///         from pqcKeyStatus (0x0a02) at verification time, so when the chain rotates or migrates a
///         key (MsgRotatePQCKey, MsgMigratePQCKey) every Burse follows automatically.
///         The check is pqcVerify (0x0a01). Both fail closed: no key, an empty answer or a revert
///         means "not signed".
abstract contract PqAuth {
    address internal constant PQC_VERIFY = address(0x0a01);
    address internal constant PQC_KEY_STATUS = address(0x0a02);
    uint256 internal constant MLDSA87_SIG_BYTES = 4627;

    /// @notice The ML-DSA-87 key the chain holds for `account`, or empty if none is active.
    function _pqKey(address account) internal view returns (bytes memory key) {
        (bool ok, bytes memory ret) =
            PQC_KEY_STATUS.staticcall(abi.encodeWithSignature("pqcKeyStatus(address)", account));
        if (!ok || ret.length < 128) return "";
        (bool active,, bytes memory k,) = abi.decode(ret, (bool, uint8, bytes, bool));
        return active ? k : bytes("");
    }

    /// @notice True only if `sig` is `account`'s current ML-DSA-87 signature over the 32 bytes of `digest`.
    function _pqSigned(address account, bytes32 digest, bytes calldata sig) internal view returns (bool) {
        if (account == address(0) || sig.length != MLDSA87_SIG_BYTES) return false;
        bytes memory key = _pqKey(account);
        if (key.length == 0) return false;
        (bool ok, bytes memory ret) = PQC_VERIFY.staticcall(
            abi.encodeWithSignature("pqcVerify(bytes,bytes,bytes)", key, sig, abi.encodePacked(digest))
        );
        return ok && ret.length >= 32 && abi.decode(ret, (bool));
    }
}
