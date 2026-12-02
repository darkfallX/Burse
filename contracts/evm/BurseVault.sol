// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {BurseStorage, IFactory, IERC20, IRegistry, IPredecessor} from "./BurseStorage.sol";
import "./BurseTypes.sol";

/// @title BurseVault: a parent's money for a child's education, paid straight to the school.
/// @notice One vault per child. The agent pays school-signed invoices within per-term caps; the
///         parent approves anything over the cap; at 18 the child takes control; the money still goes
///         only to registered institutions until graduation or the purpose-lock age.
///
///         Rule: every action that redirects money waits; every action that protects money is instant.
///
///         Three sunsets:
///           1. Classical sunset (calendar): no float top-ups after 1 Jan 2031.
///           2. Algorithm migration (chain governance): handled off chain; the vault stores accounts,
///              not keys, so migrated ML-DSA keys are picked up from pqcKeyStatus automatically.
///           3. Q-Day mode: if ML-DSA itself can no longer be trusted, every path that needs a new
///              signature stops. The school is still paid from the Playbook the parent signed at least
///              30 days earlier, and only a hash-based Last Key (keccak256 only) can move the trust.
contract BurseVault is BurseStorage {

    /// @dev The implementation behind every clone is locked at deployment, so nobody can initialize it
    ///      and point its delegatecall fallback at their own module. Clones run no constructor.
    constructor() {
        factory = address(1);
    }

    function initialize(Config calldata c, Inherit calldata inh) external {
        require(factory == address(0), "Already initialized");
        require(c.parent != address(0) && c.child != address(0) && c.token != address(0), "Bad config");
        // A trust may run faster than real time (the demos do), never slower, so _days(n) is at most n days.
        require(c.secondsPerYear > 0 && c.secondsPerYear <= YEAR && c.purposeUntilAge >= ADULT_AGE && c.stages.length > 0, "Bad config");
        factory = msg.sender;
        token = IERC20(c.token);
        registry = IRegistry(c.registry);
        (parent, child, agent) = (c.parent, c.child, c.agent);
        (birthTime, secondsPerYear, classicalSunset) = (c.birthTime, c.secondsPerYear, c.classicalSunset);
        (purposeUntilAge, revocable) = (c.purposeUntilAge, c.revocable);
        (floatAccount, floatPerPeriod, stipendPerMonth) = (c.floatAccount, c.floatPerPeriod, c.stipendPerMonth);
        for (uint256 i; i < c.stages.length; ++i) {
            Stage calldata s = c.stages[i];
            require(s.toAge > s.fromAge && s.periodsPerYear > 0 && s.kind <= KIND_UNIVERSITY, "Bad stage");
            stages.push(s);
        }
        guardianKey = c.guardianKey;
        childKey = c.childKey;
        guardian = inh.guardian == address(0) ? c.parent : inh.guardian;
        if (inh.predecessor != address(0)) {
            predecessor = inh.predecessor;
            (handedOver, purposeEnded, mode, qdayAt) = (inh.handedOver, inh.purposeEnded, inh.mode, inh.qdayAt);
            (playbookSetAt, playbookTextHash) = (inh.playbookSetAt, inh.playbookTextHash);
            for (uint256 i; i < inh.playbook.length; ++i) playbook.push(inh.playbook[i]);
            for (uint256 i; i < inh.institutions.length; ++i) {
                // Keep each school's original activation time: a migration never skips the 7-day wait.
                (uint64 activeFrom,) = IPredecessor(inh.predecessor).listings(inh.institutions[i]);
                _list(inh.institutions[i], activeFrom);
            }
        }
    }


    /// @notice The agent pays a school-signed invoice within the stage's cap for that period.
    ///         Three ML-DSA-87 facts are checked on chain: the school signed these exact fields, and the
    ///         agent signed its decision (binding the payment to its journal), so a stolen classical
    ///         agent key alone moves nothing.
    function payInvoice(Invoice calldata inv, bytes calldata schoolSig, bytes32 journalRoot, bytes calldata agentSig)
        external notQDay
        onlyAgent
        live
    {
        bytes32 key = _checkInvoice(inv, schoolSig, journalRoot, agentSig);
        require(spentOf(inv.stage, inv.periodIndex) + inv.amount <= stages[inv.stage].capPerPeriod, "Over cap: needs approval");
        _pay(inv, key, false, journalRoot);
    }

    /// @notice Pays above the cap, or a new item, with the guardian's ML-DSA-87 approval for this invoice.
    function payWithApproval(
        Invoice calldata inv,
        bytes calldata schoolSig,
        uint128 maxAmount,
        uint64 approvalDeadline,
        bytes calldata guardianSig,
        bytes32 journalRoot,
        bytes calldata agentSig
    ) external notQDay onlyAgent live {
        bytes32 key = _checkInvoice(inv, schoolSig, journalRoot, agentSig);
        require(inv.amount <= maxAmount, "Above the approved amount");
        _guardianAuth("APPROVE", approvalDeadline, keccak256(abi.encode(key, maxAmount)), guardianSig);
        _pay(inv, key, true, journalRoot);
    }

    function _checkInvoice(Invoice calldata inv, bytes calldata schoolSig, bytes32 journalRoot, bytes calldata agentSig)
        internal
        view
        returns (bytes32 key)
    {
        require(mode & MODE_QDAY == 0, "Q-Day: new sigs not trusted");
        require(!isPaused(), "Paused");
        require(inv.vault == address(this), "Invoice is for another vault");
        require(isActiveInstitution(inv.school), "Not an active institution");
        require(inv.amount > 0, "Zero amount");
        require(_periodPayable(inv.stage, inv.periodIndex), "Period not payable");
        require(!purposeEnded, "Purpose lock ended");
        key = invoiceKey(inv);
        require(!isPaid(key), "Invoice already paid");
        require(_pqSigned(inv.school, invoiceDigest(inv), schoolSig), "School signature invalid");
        require(_pqSigned(agent, decisionDigest(key, journalRoot), agentSig), "Agent decision sig invalid");
    }

    function _pay(Invoice calldata inv, bytes32 key, bool approved, bytes32 journalRoot) internal {
        address payout = registry.payoutOf(inv.school);
        require(payout != address(0), "No payout address");
        paid[key] = true;
        spent[inv.stage][inv.periodIndex] += inv.amount;
        _send(payout, inv.amount);
        registry.recordReceipt(inv.school, inv.amount);
        emit Paid(inv.school, payout, key, inv.stage, inv.periodIndex, inv.amount, approved, journalRoot);
    }


    /// @notice Small expenses for this term go to the float account, whose spending rules
    ///         (per-transaction and daily caps, fUSD only, an expiring term key) are enforced by
    ///         QoreChain's x/abstractaccount module. Stops for good at the classical sunset.
    function topUpFloat(uint32 term) external onlyAgent live {
        require(mode & (MODE_QDAY | MODE_CLASSICAL_SUNSET) == 0, "Float closed");
        require(block.timestamp < classicalSunset, "Classical sunset: no more float");
        require(!isPaused() && !purposeEnded, "Paused or ended");
        require(term == termIndex() && !floatDone(term), "Wrong term or already done");
        require(floatAccount != address(0) && floatPerPeriod > 0, "No float");
        floatToppedUp[term] = true;
        _send(floatAccount, floatPerPeriod);
        emit FloatToppedUp(floatAccount, term, floatPerPeriod);
    }

    /// @notice University living stipend: straight to the adult child's own account, once a month.
    function payStipend(uint32 month) external onlyAgent live {
        require(mode & MODE_QDAY == 0, "Q-Day mode: use the Playbook");
        require(handedOver && !isPaused(), "Only after the handover");
        require(!purposeEnded && ageAt(block.timestamp) < purposeUntilAge, "Purpose lock ended");
        require(month == monthIndex() && !stipendDone(month) && stipendPerMonth > 0, "Wrong month or already paid");
        stipendPaid[month] = true;
        _send(child, stipendPerMonth);
        emit StipendPaid(child, month, stipendPerMonth);
    }

    function anchorJournal(bytes32 root, uint64 count) external onlyAgent {
        emit JournalAnchored(root, count);
    }

    /// @notice In Q-Day mode the agent, or anyone as a keeper, pays the school from the Playbook.
    ///         No new signature is needed or trusted.
    function payPlaybook(uint256 ruleIndex, uint32 period) external live {
        require(mode & MODE_QDAY != 0, "Only in Q-Day mode");
        require(playbookEligible(), "Playbook under 30 days old");
        PlaybookRule storage r = playbook[ruleIndex];
        require(r.payee == child || isActiveInstitution(r.payee), "Payee not an active institution");
        require(period >= r.firstPeriod && period <= r.lastPeriod, "Period outside the rule");
        require(_periodPayable(r.stageIndex, period), "Period not payable");
        bytes32 key = keccak256(abi.encode(playbookSetAt, ruleIndex, period));
        require(!playbookPaid(key), "Already paid this period");
        require(spentOf(r.stageIndex, period) + r.amountPerPeriod <= stages[r.stageIndex].capPerPeriod, "Over this period's cap");
        playbookPaidKeys[key] = true;
        spent[r.stageIndex][period] += r.amountPerPeriod;
        _send(r.payout, r.amountPerPeriod);
        emit PlaybookPaid(ruleIndex, period, r.payout, r.amountPerPeriod);
    }


    /// @notice Sunset 1. Anyone may call it once the date has passed.
    function enterClassicalSunset() external {
        require(block.timestamp >= classicalSunset, "Not yet");
        require(mode & MODE_CLASSICAL_SUNSET == 0, "Already set");
        mode |= MODE_CLASSICAL_SUNSET;
        emit ModeChanged(mode, 1);
    }

    /// @notice Sunset 3. The agent may enter Q-Day mode on its own: it only removes powers.
    ///         The guardian may enter it with a signature; either Last Key may enter it at any time.
    function enterQDay(uint8 reason, uint64 deadline, bytes calldata guardianSig) external live {
        if (msg.sender != agent || agent == address(0)) {
            _guardianAuth("ENTER_QDAY", deadline, keccak256(abi.encode(reason)), guardianSig);
        }
        _enterQDay(reason);
    }


    /// @notice Act with a paper Last Key. The commitment is replaced in the same call, so each
    ///         key signs once.
    function lastKeyAction(
        uint8 role,
        uint8 action,
        bytes calldata params,
        bytes32 nextCommitment,
        bytes32 nextPkSeed,
        bytes32[67] calldata sig
    ) external live {
        require(role <= ROLE_CHILD, "Bad role");
        LastKeyState storage k = role == ROLE_GUARDIAN ? guardianKey : childKey;
        bytes32 m = lastKeyMessage(role, k.generation, action, params, nextCommitment, nextPkSeed);
        require(IFactory(factory).lastKeyVerifier().verify(k.commitment, k.pkSeed, m, sig), "Last Key signature invalid");
        require(nextCommitment != bytes32(0) && nextCommitment != k.commitment, "Need a fresh next commitment");
        (k.commitment, k.pkSeed) = (nextCommitment, nextPkSeed);
        k.generation++;
        emit LastKeyUsed(role, action, k.generation);

        if (action == LK_ENTER_QDAY) {
            if (mode & MODE_QDAY == 0) _enterQDay(abi.decode(params, (uint8)));
        } else if (action == LK_REMOVE_INSTITUTION) {
            require(role == ROLE_GUARDIAN, "Guardian key only");
            _remove(abi.decode(params, (address)));
        } else if (action == LK_MIGRATE) {
            require(role == ROLE_GUARDIAN, "Guardian key only");
            MigrateParams memory p = abi.decode(params, (MigrateParams));
            if (mode & MODE_QDAY != 0) {
                _migrate(p);
            } else {
                // Outside Q-Day mode a migration redirects money, so it waits 7 days and the
                // guardian's ML-DSA signature can cancel it.
                pendingMigration = params;
                migrationAt = uint64(block.timestamp) + _days(MIGRATE_DELAY_DAYS);
                emit MigrationScheduled(migrationAt);
            }
        } else if (action == LK_CHILD_COME_OF_AGE_QDAY) {
            require(role == ROLE_CHILD && mode & MODE_QDAY != 0, "Child key, in Q-Day mode only");
            require(!handedOver && ageAt(block.timestamp) >= ADULT_AGE, "Not yet 18");
            (bytes32 c, bytes32 s) = abi.decode(params, (bytes32, bytes32));
            require(c != bytes32(0), "Missing guardian key");
            guardian = child;
            handedOver = true;
            guardianKey = LastKeyState(c, s, guardianKey.generation + 1);
            emit HandedOver(child, floatAccount);
        } else {
            revert("Unknown action");
        }
    }

    function executeMigration() external live {
        require(migrationAt != 0 && block.timestamp >= migrationAt, "No migration ready");
        MigrateParams memory p = abi.decode(pendingMigration, (MigrateParams));
        delete pendingMigration;
        migrationAt = 0;
        _migrate(p);
    }

    /// @dev The successor is made by the factory in the same transaction, from this vault's own state:
    ///      the same child, stages, purpose lock and spent counters (invariant 9). A Q-Day vault's
    ///      successor stays in Q-Day mode and keeps the Playbook's original signing time, so the school
    ///      is still paid (and Invariant 5 still holds there).
    function _migrate(MigrateParams memory p) internal {
        address next = IFactory(factory).migrate(p.newGuardian, p.newAgent, p.newFloat, p.guardianKey, p.childKey);
        successor = next;
        mode |= MODE_MIGRATED;
        uint256 amount = token.balanceOf(address(this));
        _send(next, amount);
        emit Migrated(next, amount);
    }

    /// @notice The agent retires itself (or the guardian retires it). Zero forever (invariant 8).
    function retireAgent() external {
        require(msg.sender == agent && agent != address(0), "Only the agent");
        _retire();
    }

    /// @notice Setup and admin actions (adding schools, the Playbook, the handover, graduation,
    ///         release, revocable mode) live in BurseAdmin and run here, on this vault's storage.
    fallback() external {
        address module = IFactory(factory).adminModule();
        assembly {
            calldatacopy(0, 0, calldatasize())
            let ok := delegatecall(gas(), module, 0, calldatasize(), 0, 0)
            returndatacopy(0, 0, returndatasize())
            switch ok
            case 0 { revert(0, returndatasize()) }
            default { return(0, returndatasize()) }
        }
    }
}
