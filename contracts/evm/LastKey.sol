// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @title LastKey: a hash-based one-time signature (Winternitz, w = 16) over keccak256.
/// @notice This is what still works if lattice signatures (ML-DSA) are ever broken: its security
///         rests only on keccak256 preimage resistance (about 128 bits against Grover).
///         No precompiles, no elliptic curves, no lattices.
/// @dev Must match packages/lastkey/index.mjs byte for byte. Scheme, per chain i in 0..66:
///        step(i, j, v)  = keccak256("BURSE-LK-C" | pkSeed | uint8 i | uint8 j | v)
///        pk_i           = 15 steps from the secret start of chain i
///        commitment     = keccak256("BURSE-LK-PK" | pkSeed | pk_0 | ... | pk_66)
///      Digits: the 64 nibbles of the message hash (big-endian), then the checksum
///      sum(15 - d_i) <= 960 = 0x3C0 as three big-endian nibbles. Raising any message digit
///      lowers the checksum, so a signature for one message can't be walked forward into another.
///      Each signature verifies against a commitment once: the caller (BurseVault) replaces the
///      commitment in the same call.
library LastKey {
    uint256 internal constant LEN = 67;
    uint256 internal constant MAX_STEP = 15;
    bytes32 private constant TAG_STEP = "BURSE-LK-C"; // 10 bytes, left-aligned
    bytes11 private constant TAG_PK = "BURSE-LK-PK";

    /// @notice The 67 base-16 digits signed for `msgHash`.
    function digits(bytes32 msgHash) internal pure returns (uint8[LEN] memory d) {
        uint256 checksum;
        for (uint256 i; i < 32; ++i) {
            uint8 b = uint8(msgHash[i]);
            d[2 * i] = b >> 4;
            d[2 * i + 1] = b & 0x0f;
            checksum += (MAX_STEP - (b >> 4)) + (MAX_STEP - (b & 0x0f));
        }
        d[64] = uint8((checksum >> 8) & 0x0f);
        d[65] = uint8((checksum >> 4) & 0x0f);
        d[66] = uint8(checksum & 0x0f);
    }

    /// @notice Rebuild the commitment a signature implies. It equals the stored commitment
    ///         if and only if the signature is valid for `msgHash`.
    function recover(bytes32 pkSeed, bytes32 msgHash, bytes32[LEN] calldata sig) internal pure returns (bytes32) {
        uint8[LEN] memory d = digits(msgHash);
        bytes32[LEN] memory pk;
        for (uint256 i; i < LEN; ++i) {
            bytes32 v = sig[i];
            for (uint256 j = d[i]; j < MAX_STEP; ++j) {
                // keccak256(TAG_STEP[0:10] | pkSeed | uint8 i | uint8 j | v), 76 bytes, in scratch
                // memory past the free pointer (not kept, so the pointer isn't moved).
                assembly ("memory-safe") {
                    let p := mload(0x40)
                    mstore(p, TAG_STEP)
                    mstore(add(p, 10), pkSeed)
                    mstore8(add(p, 42), i)
                    mstore8(add(p, 43), j)
                    mstore(add(p, 44), v)
                    v := keccak256(p, 76)
                }
            }
            pk[i] = v;
        }
        return keccak256(abi.encodePacked(TAG_PK, pkSeed, pk));
    }

    function verify(bytes32 commitment, bytes32 pkSeed, bytes32 msgHash, bytes32[LEN] calldata sig)
        internal
        pure
        returns (bool)
    {
        return commitment != bytes32(0) && recover(pkSeed, msgHash, sig) == commitment;
    }
}

/// @title LastKeyVerifier: the Last Key check as one shared contract, deployed once by the factory
///        and called by every vault (keeps each vault small, and the code is audited once).
contract LastKeyVerifier {
    function verify(bytes32 commitment, bytes32 pkSeed, bytes32 msgHash, bytes32[67] calldata sig) external pure returns (bool) {
        return LastKey.verify(commitment, pkSeed, msgHash, sig);
    }
}
