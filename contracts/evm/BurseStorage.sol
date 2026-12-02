// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {PqAuth} from "./PqAuth.sol";
import {LastKeyVerifier} from "./LastKey.sol";
import "./BurseTypes.sol";

interface IERC20 {
    function transfer(address to, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
}

interface IRegistry {
    function payoutOf(address institution) external view returns (address);
    function kindOf(address institution) external view returns (uint8);
    function recordReceipt(address institution, uint256 amount) external;
}

interface IFactory {
    function migrate(
        address newGuardian,
        address newAgent,
        address newFloat,
        LastKeyState calldata guardianKey,
        LastKeyState calldata childKey
    ) external returns (address);
    function lastKeyVerifier() external view returns (LastKeyVerifier);
    function adminModule() external view returns (address);
}

interface IPredecessor {
    function spentOf(uint8 stage, uint32 period) external view returns (uint256);
    function isPaid(bytes32 key) external view returns (bool);
    function playbookPaid(bytes32 key) external view returns (bool);
    function floatDone(uint32 term) external view returns (bool);
    function stipendDone(uint32 month) external view returns (bool);
    function listings(address institution) external view returns (uint64 activeFrom, bool listed);
}

/// @title BurseStorage: the state, events and shared rules of a Burse vault.
/// @dev BurseVault and BurseAdmin both inherit this and declare no state of their own, so the admin
///      module runs on the vault's storage through delegatecall. (Split only to fit EIP-170's size limit.)
abstract contract BurseStorage is PqAuth {
    uint256 internal constant YEAR = 31_557_600;
    uint256 internal constant INSTITUTION_DELAY_DAYS = 7;
    uint256 internal constant PLAYBOOK_MIN_AGE_DAYS = 30;
    uint256 internal constant REVOKE_DELAY_DAYS = 30;
    uint256 internal constant MIGRATE_DELAY_DAYS = 7;
    uint256 internal constant UNPAUSE_DELAY_DAYS = 1;
    /// @dev A child's trust lists a handful of schools. The cap keeps every loop over the list (removal,
    ///      and the clean-up on entering Q-Day mode) far inside a block, even if a stolen guardian key
    ///      tries to flood it to block Q-Day mode (QCAI stage 1, the unbounded-loop finding).
    uint256 internal constant MAX_INSTITUTIONS = 16;
    uint16 internal constant ADULT_AGE = 18;

    // ---------- configuration (set once) ----------
    address public factory;
    IERC20 public token;
    IRegistry public registry;
    address public parent;
    address public child;
    address public agent; // can only ever become zero
    uint64 public birthTime;
    uint64 public secondsPerYear;
    uint64 public classicalSunset;
    uint16 public purposeUntilAge;
    bool public revocable;
    uint128 public floatPerPeriod;
    uint128 public stipendPerMonth;
    Stage[] internal stages;
    address public predecessor;

    // ---------- state ----------
    address public guardian;
    address public floatAccount; // replaced once, by the child, at the handover
    bool public handedOver;
    bool public purposeEnded;
    uint8 public mode;
    uint64 public qdayAt;
    bool public paused;
    uint64 public unpauseAt;
    address public successor;

    struct Listing {
        uint64 activeFrom;
        bool listed;
    }

    mapping(address => Listing) public listings;
    address[] internal institutionList;
    mapping(uint8 => mapping(uint32 => uint256)) internal spent;
    mapping(bytes32 => bool) internal paid;
    mapping(uint32 => bool) public floatToppedUp;
    mapping(uint32 => bool) public stipendPaid;
    mapping(bytes32 => bool) internal playbookPaidKeys;
    mapping(address => uint256) public nonces;

    LastKeyState public guardianKey;
    LastKeyState public childKey;

    PlaybookRule[] internal playbook;
    uint64 public playbookSetAt;
    bytes32 public playbookTextHash;

    struct PendingRevoke {
        uint128 amount;
        uint64 executeAt;
    }

    PendingRevoke public pendingRevoke;

    struct MigrateParams {
        address newGuardian;
        address newAgent;
        address newFloat;
        LastKeyState guardianKey;
        LastKeyState childKey;
    }

    bytes public pendingMigration; // abi-encoded MigrateParams
    uint64 public migrationAt;

    // ---------- events ----------
    event InstitutionProposed(address indexed institution, uint64 activeFrom);
    event InstitutionRemoved(address indexed institution);
    event Paid(address indexed institution, address indexed payout, bytes32 indexed invoiceKey, uint8 stage, uint32 period, uint256 amount, bool approved, bytes32 journalRoot);
    event FloatToppedUp(address indexed floatAccount, uint32 period, uint256 amount);
    event StipendPaid(address indexed child, uint32 month, uint256 amount);
    event PlaybookSet(bytes32 textHash, uint256 rules, uint64 setAt);
    event PlaybookPaid(uint256 indexed rule, uint32 period, address payout, uint256 amount);
    event ModeChanged(uint8 mode, uint8 reason);
    event Paused(bool paused, uint64 unpauseAt);
    event HandedOver(address indexed child, address newFloat);
    event Graduated(address indexed university, uint64 graduatedAt);
    event Released(address indexed to, uint256 amount);
    event AgentRetired();
    event LastKeyUsed(uint8 role, uint8 action, uint32 newGeneration);
    event MigrationScheduled(uint64 executeAt);
    event MigrationCancelled();
    event Migrated(address indexed successor, uint256 amount);
    event RevokeRequested(uint128 amount, uint64 executeAt);
    event Revoked(uint128 amount);
    event JournalAnchored(bytes32 root, uint64 count);


    function _days(uint256 n) internal view returns (uint64) {
        uint256 d = (n * 1 days * secondsPerYear) / YEAR;
        return uint64(d == 0 ? 1 : d);
    }

    function ageAt(uint256 t) public view returns (uint256) {
        return t <= birthTime ? 0 : (t - birthTime) / secondsPerYear;
    }

    /// @notice The period of stage `s` that is running now, and whether the stage has started.
    function currentPeriod(uint8 s) public view returns (uint32 period, bool started) {
        Stage storage st = stages[s];
        uint256 start = uint256(birthTime) + uint256(st.fromAge) * secondsPerYear;
        if (block.timestamp < start) return (0, false);
        return (uint32(((block.timestamp - start) * st.periodsPerYear) / secondsPerYear), true);
    }

    /// @notice An invoice or rule may pay the current period, or the previous one (one period's grace).
    function _periodPayable(uint8 s, uint32 p) internal view returns (bool) {
        require(s < stages.length, "No such stage");
        Stage storage st = stages[s];
        (uint32 cur, bool started) = currentPeriod(s);
        uint256 total = uint256(st.toAge - st.fromAge) * st.periodsPerYear;
        return started && p < total && (p == cur || p + 1 == cur);
    }

    function termIndex() public view returns (uint32) {
        return uint32(((block.timestamp - birthTime) * 3) / secondsPerYear);
    }

    function monthIndex() public view returns (uint32) {
        return uint32(((block.timestamp - birthTime) * 12) / secondsPerYear);
    }


    function actionDigest(address signer, bytes32 action, uint64 deadline, bytes32 params) public view returns (bytes32) {
        return keccak256(abi.encode("BURSE-V1", block.chainid, address(this), action, signer, nonces[signer], deadline, params));
    }

    function invoiceKey(Invoice calldata inv) public pure returns (bytes32) {
        return keccak256(abi.encode(inv.school, inv.stage, inv.periodIndex, inv.nonce));
    }

    function invoiceDigest(Invoice calldata inv) internal view returns (bytes32) {
        return keccak256(abi.encode("BURSE-INVOICE-V1", block.chainid, inv));
    }

    function decisionDigest(bytes32 key, bytes32 journalRoot) internal view returns (bytes32) {
        return keccak256(abi.encode("BURSE-DECISION-V1", block.chainid, address(this), key, journalRoot));
    }

    function attestationDigest(Attestation calldata att) internal view returns (bytes32) {
        return keccak256(abi.encode("BURSE-GRADUATION-V1", block.chainid, att));
    }

    function lastKeyMessage(uint8 role, uint32 generation, uint8 action, bytes calldata params, bytes32 nextCommitment, bytes32 nextPkSeed)
        public
        view
        returns (bytes32)
    {
        return keccak256(
            abi.encode("BURSE-LK-MSG-v1", block.chainid, address(this), role, generation, action, keccak256(params), nextCommitment, nextPkSeed)
        );
    }

    /// @dev Every ML-DSA-checked state change goes through here or through _requireSigned, and both
    ///      refuse in Q-Day mode (invariant 4: in Q-Day mode a new signature is worth nothing).
    function _guardianAuth(bytes32 action, uint64 deadline, bytes32 params, bytes calldata sig) internal {
        _requireSigned(guardian, actionDigest(guardian, action, deadline, params), deadline, sig, "Guardian signature invalid");
        nonces[guardian]++;
    }

    function _requireSigned(address signer, bytes32 digest, uint64 deadline, bytes calldata sig, string memory why) internal view {
        require(mode & MODE_QDAY == 0, "Q-Day: new sigs not trusted");
        require(block.timestamp <= deadline, "Signature expired");
        require(_pqSigned(signer, digest, sig), why);
    }


    /// Every path that trusts a *new* ML-DSA signature refuses first in Q-Day mode, so the refusal
    /// reason is always the Q-Day one (the check in _requireSigned stays as the backstop).
    modifier notQDay() {
        require(mode & MODE_QDAY == 0, "Q-Day: new sigs not trusted");
        _;
    }

    modifier live() {
        require(mode & (MODE_RELEASED | MODE_MIGRATED) == 0, "Vault closed");
        _;
    }

    modifier onlyAgent() {
        require(msg.sender == agent && agent != address(0), "Only the agent");
        _;
    }

    function isPaused() public view returns (bool) {
        return paused && (unpauseAt == 0 || block.timestamp < unpauseAt);
    }

    function spentOf(uint8 s, uint32 p) public view returns (uint256) {
        return spent[s][p] + (predecessor == address(0) ? 0 : IPredecessor(predecessor).spentOf(s, p));
    }

    function isPaid(bytes32 key) public view returns (bool) {
        return paid[key] || (predecessor != address(0) && IPredecessor(predecessor).isPaid(key));
    }

    function playbookPaid(bytes32 key) public view returns (bool) {
        return playbookPaidKeys[key] || (predecessor != address(0) && IPredecessor(predecessor).playbookPaid(key));
    }

    /// @notice Float and stipend counters follow the trust across a migration, like spentOf and isPaid,
    ///         so a successor can't pay the same term's float or the same month's stipend twice.
    function floatDone(uint32 term) public view returns (bool) {
        return floatToppedUp[term] || (predecessor != address(0) && IPredecessor(predecessor).floatDone(term));
    }

    function stipendDone(uint32 month) public view returns (bool) {
        return stipendPaid[month] || (predecessor != address(0) && IPredecessor(predecessor).stipendDone(month));
    }

    function isActiveInstitution(address a) public view returns (bool) {
        Listing memory l = listings[a];
        return l.listed && block.timestamp >= l.activeFrom;
    }

    function stageCount() external view returns (uint256) {
        return stages.length;
    }

    function stage(uint256 i) external view returns (Stage memory) {
        return stages[i];
    }

    function institutions() external view returns (address[] memory) {
        return institutionList;
    }

    function playbookRules() external view returns (PlaybookRule[] memory) {
        return playbook;
    }

    function playbookEligible() public view returns (bool) {
        uint256 at = mode & MODE_QDAY != 0 ? qdayAt : block.timestamp;
        return playbookSetAt != 0 && uint256(playbookSetAt) + _days(PLAYBOOK_MIN_AGE_DAYS) <= at;
    }

    function balance() public view returns (uint256) {
        return token.balanceOf(address(this));
    }

    function _send(address to, uint256 amount) internal {
        require(token.transfer(to, amount), "Token transfer failed");
    }

    function _list(address institution, uint64 activeFrom) internal {
        require(institutionList.length < MAX_INSTITUTIONS, "Too many institutions");
        listings[institution] = Listing(activeFrom, true);
        institutionList.push(institution);
    }

    function _remove(address institution) internal {
        require(listings[institution].listed, "Not listed");
        delete listings[institution];
        for (uint256 i; i < institutionList.length; ++i) {
            if (institutionList[i] == institution) {
                institutionList[i] = institutionList[institutionList.length - 1];
                institutionList.pop();
                break;
            }
        }
        emit InstitutionRemoved(institution);
    }

    function _enterQDay(uint8 reason) internal {
        require(mode & MODE_QDAY == 0, "Already in Q-Day mode");
        mode |= MODE_QDAY;
        qdayAt = uint64(block.timestamp);
        // Cancel everything that was waiting to redirect money.
        delete pendingRevoke;
        delete pendingMigration;
        migrationAt = 0;
        // A school still in its waiting period is cancelled: no new listing can take effect in Q-Day mode.
        // One pass, removing in place: everything after i has been checked, so the last entry can fill i.
        for (uint256 i = institutionList.length; i > 0; ) {
            --i;
            address a = institutionList[i];
            if (listings[a].activeFrom > block.timestamp) {
                delete listings[a];
                institutionList[i] = institutionList[institutionList.length - 1];
                institutionList.pop();
                emit InstitutionRemoved(a);
            }
        }
        emit ModeChanged(mode, reason);
    }

    function _retire() internal {
        agent = address(0);
        mode |= MODE_RETIRED;
        emit AgentRetired();
    }
}
