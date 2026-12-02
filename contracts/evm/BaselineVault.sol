// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {PqAuth} from "./PqAuth.sol";

interface IERC20b {
    function transfer(address to, uint256 amount) external returns (bool);
}

/// @title BaselineVault: the comparison, NOT part of Burse.
/// @notice A vault guarded by pqcVerify alone, the way most post-quantum entries guard money: the
///         guardian's ML-DSA-87 signature can send funds anywhere. It is deployed next to a Burse in
///         the Q-Day drill to show the difference. If ML-DSA (or this one key) is broken, it is drained.
contract BaselineVault is PqAuth {
    IERC20b public immutable token;
    address public immutable guardian;
    uint256 public nonce;

    event Sent(address indexed to, uint256 amount);

    constructor(IERC20b token_, address guardian_) {
        (token, guardian) = (token_, guardian_);
    }

    function digest(address to, uint256 amount, uint64 deadline) public view returns (bytes32) {
        return keccak256(abi.encode("BASELINE-V1", block.chainid, address(this), to, amount, nonce, deadline));
    }

    function send(address to, uint256 amount, uint64 deadline, bytes calldata guardianSig) external {
        require(block.timestamp <= deadline, "Signature expired");
        require(_pqSigned(guardian, digest(to, amount, deadline), guardianSig), "Guardian signature invalid");
        nonce++;
        require(token.transfer(to, amount), "Token transfer failed");
        emit Sent(to, amount);
    }
}
