// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {BurseStorage} from "./BurseStorage.sol";
import "./BurseTypes.sol";

/// @title BurseAdmin: the setup and admin half of every Burse vault, run through delegatecall.
/// @notice Every rule here acts on a vault's own storage. Called directly, it holds nothing and
///         controls nothing.
contract BurseAdmin is BurseStorage {

    /// @notice Add a school: the guardian's signature and the school's acceptance, then a 7-day wait.
    function proposeInstitution(
        address institution,
        uint64 deadline,
        bytes calldata guardianSig,
        bytes calldata schoolAcceptSig
    ) external notQDay live {
        require(!listings[institution].listed, "Already listed");
        require(registry.payoutOf(institution) != address(0), "Not in the registry");
        _requireSigned(
            institution, actionDigest(institution, "ACCEPT", deadline, keccak256(abi.encode(guardian))), deadline, schoolAcceptSig,
            "School acceptance invalid"
        );
        nonces[institution]++;
        _guardianAuth("ADD_INSTITUTION", deadline, keccak256(abi.encode(institution)), guardianSig);
        uint64 activeFrom = uint64(block.timestamp) + _days(INSTITUTION_DELAY_DAYS);
        _list(institution, activeFrom);
        emit InstitutionProposed(institution, activeFrom);
    }

    function removeInstitution(address institution, uint64 deadline, bytes calldata guardianSig) external notQDay live {
        _guardianAuth("REMOVE_INSTITUTION", deadline, keccak256(abi.encode(institution)), guardianSig);
        _remove(institution);
    }

    function pause(uint64 deadline, bytes calldata guardianSig) external notQDay live {
        _guardianAuth("PAUSE", deadline, bytes32(0), guardianSig);
        (paused, unpauseAt) = (true, 0);
        emit Paused(true, 0);
    }

    function unpause(uint64 deadline, bytes calldata guardianSig) external notQDay live {
        require(paused, "Not paused");
        _guardianAuth("UNPAUSE", deadline, bytes32(0), guardianSig);
        unpauseAt = uint64(block.timestamp) + _days(UNPAUSE_DELAY_DAYS);
        emit Paused(true, unpauseAt);
    }


    /// @notice Store the Playbook. Each rule pays a fixed amount to a fixed payout, once per period.
    ///         It can only pay in Q-Day mode, and only if signed at least 30 days before Q-Day mode
    ///         began, so a forger can't plant a fresh one.
    function setPlaybook(PlaybookRule[] calldata rules, bytes32 textHash, uint64 deadline, bytes calldata guardianSig) external notQDay live {
        _guardianAuth("SET_PLAYBOOK", deadline, keccak256(abi.encode(rules, textHash)), guardianSig);
        delete playbook;
        for (uint256 i; i < rules.length; ++i) {
            PlaybookRule calldata r = rules[i];
            require(r.stageIndex < stages.length && r.amountPerPeriod > 0, "Bad rule");
            if (r.payee == child) {
                require(r.payout == child, "Stipend pays the child only");
            } else {
                require(listings[r.payee].listed && registry.payoutOf(r.payee) == r.payout, "Payee not listed at payout");
            }
            playbook.push(r);
        }
        playbookSetAt = uint64(block.timestamp);
        playbookTextHash = textHash;
        emit PlaybookSet(textHash, rules.length, playbookSetAt);
    }

    function cancelMigration(uint64 deadline, bytes calldata guardianSig) external notQDay live {
        require(migrationAt != 0, "Nothing pending");
        _guardianAuth("CANCEL_MIGRATION", deadline, bytes32(0), guardianSig);
        delete pendingMigration;
        migrationAt = 0;
        emit MigrationCancelled();
    }


    /// @notice At 18 the child, signing with a key only they know (after MsgRotatePQCKey), becomes
    ///         the guardian. The parent's powers end, the parent's Last Key stops working, and the
    ///         child brings a fresh float account they own, so no parent signature is ever needed.
    function comeOfAge(
        address newFloat,
        bytes32 newGuardianKeyCommitment,
        bytes32 newGuardianKeyPkSeed,
        uint64 deadline,
        bytes calldata childSig
    ) external notQDay live {
        require(!handedOver && ageAt(block.timestamp) >= ADULT_AGE, "Not yet 18");
        require(newGuardianKeyCommitment != bytes32(0), "Missing Last Key");
        bytes32 params = keccak256(abi.encode(newFloat, newGuardianKeyCommitment, newGuardianKeyPkSeed));
        _requireSigned(child, actionDigest(child, "COME_OF_AGE", deadline, params), deadline, childSig, "Child signature invalid");
        nonces[child]++;
        guardian = child;
        handedOver = true;
        floatAccount = newFloat;
        guardianKey = LastKeyState(newGuardianKeyCommitment, newGuardianKeyPkSeed, guardianKey.generation + 1);
        delete childKey; // one person, one key, from now on
        delete pendingRevoke;
        emit HandedOver(child, newFloat);
    }

    /// @notice Graduation ends the purpose lock, so it needs the adult child to be in charge (after the
    ///         handover) and a listed institution that the registry records as a university. A school or
    ///         an exam body can't end it, and neither can anyone before the child is 18.
    function graduate(Attestation calldata att, bytes calldata universitySig) external notQDay live {
        require(handedOver, "Only after the handover");
        require(att.vault == address(this) && isActiveInstitution(att.university), "Not this trust's university");
        require(registry.kindOf(att.university) == KIND_UNIVERSITY, "Not a university");
        require(stages.length > 0, "No stages");
        _requireSigned(att.university, attestationDigest(att), type(uint64).max, universitySig, "University signature invalid");
        purposeEnded = true;
        emit Graduated(att.university, att.graduatedAt);
    }

    function release(uint64 deadline, bytes calldata guardianSig) external notQDay live {
        require(purposeEnded || ageAt(block.timestamp) >= purposeUntilAge, "Purpose lock still on");
        _guardianAuth("RELEASE", deadline, bytes32(0), guardianSig);
        mode |= MODE_RELEASED;
        // The money is the child's: it always goes to the child, whoever the guardian is.
        uint256 amount = token.balanceOf(address(this));
        _send(child, amount);
        emit Released(child, amount);
    }

    function retireAgentByGuardian(uint64 deadline, bytes calldata guardianSig) external notQDay {
        _guardianAuth("RETIRE_AGENT", deadline, bytes32(0), guardianSig);
        _retire();
    }


    function requestRevoke(uint128 amount, uint64 deadline, bytes calldata guardianSig) external notQDay live {
        require(revocable && !handedOver, "Not revocable");
        _guardianAuth("REVOKE", deadline, keccak256(abi.encode(amount)), guardianSig);
        pendingRevoke = PendingRevoke(amount, uint64(block.timestamp) + _days(REVOKE_DELAY_DAYS));
        emit RevokeRequested(amount, pendingRevoke.executeAt);
    }

    function executeRevoke() external live {
        PendingRevoke memory r = pendingRevoke;
        require(r.executeAt != 0 && block.timestamp >= r.executeAt && !handedOver, "No revoke ready");
        delete pendingRevoke;
        _send(parent, r.amount);
        emit Revoked(r.amount);
    }
}
