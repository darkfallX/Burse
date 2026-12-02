// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {BurseVault} from "./BurseVault.sol";
import {LastKeyVerifier} from "./LastKey.sol";
import "./BurseTypes.sol";

/// @title BurseFactory: makes Burse vaults (EIP-1167 minimal clones of one implementation).
/// @notice isBurse() lets the registry and a migrating vault prove an address is a genuine Burse.
///         A successor can only be made by a Burse, from that Burse's own state, so it always has
///         the same child, token, stages and purpose lock (invariant 9). Only the agent, the float,
///         the Last Keys and (outside Q-Day mode) the guardian account can change.
contract BurseFactory {
    address public immutable implementation;
    LastKeyVerifier public immutable lastKeyVerifier;
    address public immutable adminModule;
    mapping(address => bool) public isBurse;
    address[] public vaults;

    event BurseCreated(address indexed vault, address indexed parent, address indexed child, bytes32 configHash);
    event SuccessorCreated(address indexed predecessor, address indexed vault, uint8 mode);

    /// @param adminModule_ the deployed BurseAdmin, shared by every vault.
    constructor(address adminModule_) {
        adminModule = adminModule_;
        implementation = address(new BurseVault());
        lastKeyVerifier = new LastKeyVerifier();
    }

    function create(Config calldata c) external returns (address vault) {
        Inherit memory none;
        vault = _clone();
        BurseVault(vault).initialize(c, none);
        emit BurseCreated(vault, c.parent, c.child, keccak256(abi.encode(c)));
    }

    /// @notice Called by a Burse vault during a Last Key migration. Builds the successor from the
    ///         caller's state. A Q-Day vault's successor stays in Q-Day mode with the original Playbook
    ///         and its original signing time, so the school keeps being paid and no new signature is trusted.
    function migrate(
        address newGuardian,
        address newAgent,
        address newFloat,
        LastKeyState calldata guardianKey,
        LastKeyState calldata childKey
    ) external returns (address vault) {
        require(isBurse[msg.sender], "Only a Burse can migrate");
        BurseVault old = BurseVault(msg.sender);
        bool qday = old.mode() & MODE_QDAY != 0;
        bool handedOver = old.handedOver();

        Config memory c;
        (c.token, c.registry) = (address(old.token()), address(old.registry()));
        // The guardian account changes only outside Q-Day mode and before the handover
        // (a parent replacing a compromised account). In Q-Day mode nothing about who is in charge changes.
        bool newParent = !qday && !handedOver && newGuardian != address(0);
        c.parent = newParent ? newGuardian : old.parent();
        c.child = old.child();
        c.agent = newAgent;
        (c.birthTime, c.secondsPerYear, c.classicalSunset) = (old.birthTime(), old.secondsPerYear(), old.classicalSunset());
        (c.purposeUntilAge, c.revocable) = (old.purposeUntilAge(), old.revocable());
        c.floatAccount = newFloat;
        (c.floatPerPeriod, c.stipendPerMonth) = (old.floatPerPeriod(), old.stipendPerMonth());
        uint256 n = old.stageCount();
        c.stages = new Stage[](n);
        for (uint256 i; i < n; ++i) c.stages[i] = old.stage(i);
        (c.guardianKey, c.childKey) = (guardianKey, childKey);

        Inherit memory inh;
        inh.predecessor = msg.sender;
        inh.guardian = newParent ? newGuardian : old.guardian();
        (inh.handedOver, inh.purposeEnded) = (handedOver, old.purposeEnded());
        inh.mode = old.mode() & (MODE_QDAY | MODE_CLASSICAL_SUNSET);
        inh.qdayAt = old.qdayAt();
        (inh.playbookSetAt, inh.playbookTextHash) = (old.playbookSetAt(), old.playbookTextHash());
        inh.playbook = old.playbookRules();
        inh.institutions = old.institutions();

        vault = _clone();
        BurseVault(vault).initialize(c, inh);
        emit SuccessorCreated(msg.sender, vault, inh.mode);
    }

    function vaultCount() external view returns (uint256) {
        return vaults.length;
    }

    /// @dev EIP-1167 minimal proxy (the standard 55-byte runtime, as in OpenZeppelin's Clones).
    function _clone() internal returns (address vault) {
        address impl = implementation;
        assembly ("memory-safe") {
            let p := mload(0x40)
            mstore(p, 0x3d602d80600a3d3981f3363d3d373d3d3d363d73000000000000000000000000)
            mstore(add(p, 0x14), shl(0x60, impl))
            mstore(add(p, 0x28), 0x5af43d82803e903d91602b57fd5bf30000000000000000000000000000000000)
            vault := create(0, p, 0x37)
        }
        require(vault != address(0), "Clone failed");
        isBurse[vault] = true;
        vaults.push(vault);
    }
}
