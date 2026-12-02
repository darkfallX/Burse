// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {LastKey} from "../../contracts/evm/LastKey.sol";
import {VM, Lk} from "./Helpers.sol";

/// Exposes the library so tests can pass calldata arrays.
contract LastKeyHarness {
    function verify(bytes32 c, bytes32 s, bytes32 m, bytes32[67] calldata sig) external pure returns (bool) {
        return LastKey.verify(c, s, m, sig);
    }

    function recover(bytes32 s, bytes32 m, bytes32[67] calldata sig) external pure returns (bytes32) {
        return LastKey.recover(s, m, sig);
    }

    function digits(bytes32 m) external pure returns (uint8[67] memory) {
        return LastKey.digits(m);
    }
}

contract LastKeyTest {
    LastKeyHarness h = new LastKeyHarness();
    bytes32 constant SEED = keccak256("burse test seed");

    function test_validSignatureVerifies() public view {
        bytes32 m = keccak256("ENTER_QDAY");
        (bytes32 c, bytes32 s, bytes32[67] memory sig) = Lk.sign(SEED, 0, 1, m);
        require(h.verify(c, s, m, sig), "valid signature refused");
    }

    function test_wrongMessageFails() public view {
        bytes32 m = keccak256("MIGRATE");
        (bytes32 c, bytes32 s, bytes32[67] memory sig) = Lk.sign(SEED, 0, 1, m);
        require(!h.verify(c, s, keccak256("MIGRATE somewhere else"), sig), "wrong message accepted");
    }

    function test_everyTamperedChainFails() public view {
        bytes32 m = keccak256("REMOVE_INSTITUTION");
        (bytes32 c, bytes32 s, bytes32[67] memory sig) = Lk.sign(SEED, 0, 2, m);
        for (uint256 i; i < 67; ++i) {
            bytes32 keep = sig[i];
            sig[i] = keep ^ bytes32(uint256(1));
            require(!h.verify(c, s, m, sig), "tampered chain accepted");
            sig[i] = keep;
        }
        require(h.verify(c, s, m, sig), "restored signature refused");
    }

    function test_otherGenerationOrRoleFails() public view {
        bytes32 m = keccak256("ENTER_QDAY");
        (, , bytes32[67] memory sig) = Lk.sign(SEED, 0, 1, m);
        (bytes32 c2, bytes32 s2) = Lk.key(SEED, 0, 2);
        (bytes32 c3, bytes32 s3) = Lk.key(SEED, 1, 1);
        require(!h.verify(c2, s2, m, sig), "other generation accepted");
        require(!h.verify(c3, s3, m, sig), "other role accepted");
    }

    function test_zeroCommitmentNeverVerifies() public view {
        bytes32 m = keccak256("x");
        (, bytes32 s, bytes32[67] memory sig) = Lk.sign(SEED, 0, 1, m);
        require(!h.verify(bytes32(0), s, m, sig), "zero commitment accepted");
    }

    /// Walking a signature forward (raising message digits) must break the checksum.
    function test_forwardWalkFails() public view {
        bytes32 m = bytes32(uint256(0x11) << 248); // first nibble 1, second 1, rest 0
        (bytes32 c, bytes32 s, bytes32[67] memory sig) = Lk.sign(SEED, 0, 3, m);
        // Forge: advance chain 0 by one step so it signs digit 2 instead of 1.
        bytes32 v = sig[0];
        bytes32 tag = "BURSE-LK-C";
        bytes32 next;
        assembly {
            let p := mload(0x40)
            mstore(p, tag)
            mstore(add(p, 10), s)
            mstore8(add(p, 42), 0)
            mstore8(add(p, 43), 1)
            mstore(add(p, 44), v)
            next := keccak256(p, 76)
        }
        sig[0] = next;
        bytes32 forged = bytes32(uint256(0x21) << 248);
        require(!h.verify(c, s, forged, sig), "forward walk accepted");
    }

    function test_checksumDigits() public view {
        uint8[67] memory d = h.digits(bytes32(0)); // all digits 0, checksum 960 = 0x3C0
        require(d[64] == 3 && d[65] == 0xC && d[66] == 0, "checksum of zero message");
        d = h.digits(bytes32(type(uint256).max)); // all digits 15, checksum 0
        require(d[64] == 0 && d[65] == 0 && d[66] == 0, "checksum of max message");
    }

    /// forge-config: default.fuzz.runs = 48
    function testFuzz_randomMessages(bytes32 m, uint32 generation) public view {
        (bytes32 c, bytes32 s, bytes32[67] memory sig) = Lk.sign(SEED, 1, generation, m);
        require(h.verify(c, s, m, sig), "fuzz valid refused");
        require(!h.verify(c, s, m ^ bytes32(uint256(1)), sig), "fuzz neighbour accepted");
    }

    /// Worst case for gas: the all-zero digest needs every chain walked 15 steps.
    function test_gasWorstCase() public view {
        bytes32 m = bytes32(0);
        (bytes32 c, bytes32 s, bytes32[67] memory sig) = Lk.sign(SEED, 0, 9, m);
        uint256 g = gasleft();
        bool ok = h.verify(c, s, m, sig);
        uint256 used = g - gasleft();
        require(ok, "worst case refused");
        require(used < 1_500_000, "S3 pass mark: under 1.5M gas");
    }
}
