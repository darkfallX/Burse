// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {PqAuth} from "./PqAuth.sol";

interface IBurseFactoryView {
    function isBurse(address vault) external view returns (bool);
}

/// @title BurseRegistry: one public list of schools and universities, shared by every Burse.
/// @notice Holds each institution's payout address. A payout change waits 14 days, during which
///         every vault and parent can see it coming, and the institution can cancel it. This is the
///         Achievers University pattern (fees diverted to a staff member's account) made slow and loud.
///         Every change is signed with the institution's ML-DSA-87 key and checked on chain.
///         Vaults record each payment here, so a school builds a public on-time history.
contract BurseRegistry is PqAuth {
    uint64 public constant PAYOUT_DELAY = 14 days;

    struct Institution {
        string name;
        string country;
        uint8 kind; // 0 school, 1 exam body, 2 university
        address payout;
        address pendingPayout;
        uint64 pendingFrom;
        uint64 receipts;
        uint128 received;
        bool suspended;
        bool registered;
    }

    IBurseFactoryView public immutable factory;
    mapping(address => Institution) internal institutions;
    mapping(address => uint256) public nonces;

    event Registered(address indexed institution, string name, uint8 kind, address payout);
    event PayoutChangeProposed(address indexed institution, address newPayout, uint64 effectiveAt);
    event PayoutChangeCancelled(address indexed institution);
    event Receipt(address indexed institution, address indexed vault, uint256 amount, uint64 receipts);
    event Suspended(address indexed institution, bool suspended);

    constructor(IBurseFactoryView factory_) {
        factory = factory_;
    }

    function digest(address institution, bytes32 action, uint64 deadline, bytes32 params) public view returns (bytes32) {
        return keccak256(
            abi.encode("BURSE-REGISTRY-V1", block.chainid, address(this), action, institution, nonces[institution], deadline, params)
        );
    }

    function _auth(address institution, bytes32 action, uint64 deadline, bytes32 params, bytes calldata sig) internal {
        require(block.timestamp <= deadline, "Signature expired");
        require(_pqSigned(institution, digest(institution, action, deadline, params), sig), "Institution signature invalid");
        nonces[institution]++;
    }

    /// @notice An institution registers itself, signed with its own ML-DSA-87 key.
    function register(
        address institution,
        string calldata name,
        string calldata country,
        uint8 kind,
        address payout,
        uint64 deadline,
        bytes calldata sig
    ) external {
        require(!institutions[institution].registered, "Already registered");
        require(payout != address(0) && kind <= 2, "Bad registration");
        _auth(institution, "REGISTER", deadline, keccak256(abi.encode(name, country, kind, payout)), sig);
        Institution storage i = institutions[institution];
        (i.name, i.country, i.kind, i.payout, i.registered) = (name, country, kind, payout, true);
        emit Registered(institution, name, kind, payout);
    }

    function proposePayoutChange(address institution, address newPayout, uint64 deadline, bytes calldata sig) external {
        Institution storage i = institutions[institution];
        require(i.registered && newPayout != address(0), "Unknown institution");
        _settle(i);
        _auth(institution, "PAYOUT_CHANGE", deadline, keccak256(abi.encode(newPayout)), sig);
        i.pendingPayout = newPayout;
        i.pendingFrom = uint64(block.timestamp) + PAYOUT_DELAY;
        emit PayoutChangeProposed(institution, newPayout, i.pendingFrom);
    }

    function cancelPayoutChange(address institution, uint64 deadline, bytes calldata sig) external {
        Institution storage i = institutions[institution];
        _settle(i);
        require(i.pendingPayout != address(0), "Nothing pending");
        _auth(institution, "PAYOUT_CANCEL", deadline, bytes32(0), sig);
        (i.pendingPayout, i.pendingFrom) = (address(0), 0);
        emit PayoutChangeCancelled(institution);
    }

    function setSuspended(address institution, bool suspended, uint64 deadline, bytes calldata sig) external {
        Institution storage i = institutions[institution];
        require(i.registered, "Unknown institution");
        _auth(institution, "SUSPEND", deadline, keccak256(abi.encode(suspended)), sig);
        i.suspended = suspended;
        emit Suspended(institution, suspended);
    }

    /// @notice What the institution registered as: 0 school, 1 exam body, 2 university. Self-declared at
    ///         registration (there is no accreditor on chain); a vault uses it as a sanity check only.
    function kindOf(address institution) external view returns (uint8) {
        return institutions[institution].kind;
    }

    /// @notice The address that receives payments for `institution` right now (0 if none).
    function payoutOf(address institution) public view returns (address) {
        Institution storage i = institutions[institution];
        if (!i.registered || i.suspended) return address(0);
        if (i.pendingPayout != address(0) && block.timestamp >= i.pendingFrom) return i.pendingPayout;
        return i.payout;
    }

    function institutionOf(address account) external view returns (Institution memory i) {
        i = institutions[account];
        i.payout = payoutOf(account) == address(0) ? i.payout : payoutOf(account);
        if (i.pendingPayout != address(0) && block.timestamp >= i.pendingFrom) (i.pendingPayout, i.pendingFrom) = (address(0), 0);
    }

    /// @notice Called by a Burse vault after it pays. Only factory-made vaults count.
    function recordReceipt(address institution_, uint256 amount) external {
        require(factory.isBurse(msg.sender), "Only a Burse vault");
        Institution storage i = institutions[institution_];
        i.receipts++;
        i.received += uint128(amount);
        emit Receipt(institution_, msg.sender, amount, i.receipts);
    }

    function _settle(Institution storage i) internal {
        if (i.pendingPayout != address(0) && block.timestamp >= i.pendingFrom) {
            (i.payout, i.pendingPayout, i.pendingFrom) = (i.pendingPayout, address(0), 0);
        }
    }
}
