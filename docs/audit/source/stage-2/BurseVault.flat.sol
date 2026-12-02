// SPDX-License-Identifier: MIT
pragma solidity =0.8.28;

// contracts/evm/BurseTypes.sol

// Shared types for BurseVault and BurseFactory.

uint8 constant KIND_SCHOOL = 0;
uint8 constant KIND_EXAMS = 1;
uint8 constant KIND_UNIVERSITY = 2;

uint8 constant ROLE_GUARDIAN = 0;
uint8 constant ROLE_CHILD = 1;

// Mode flags. CLASSICAL_SUNSET and QDAY can both be set.
uint8 constant MODE_CLASSICAL_SUNSET = 1;
uint8 constant MODE_QDAY = 2;
uint8 constant MODE_RELEASED = 4;
uint8 constant MODE_RETIRED = 8;
uint8 constant MODE_MIGRATED = 16;

// Last Key actions.
uint8 constant LK_ENTER_QDAY = 1;
uint8 constant LK_REMOVE_INSTITUTION = 2;
uint8 constant LK_MIGRATE = 3;
uint8 constant LK_CHILD_COME_OF_AGE_QDAY = 4;

struct Stage {
    uint8 kind; // KIND_*
    uint16 fromAge;
    uint16 toAge;
    uint16 periodsPerYear;
    uint128 capPerPeriod;
}

struct LastKeyState {
    bytes32 commitment;
    bytes32 pkSeed;
    uint32 generation;
}

struct Config {
    address token;
    address registry;
    address parent;
    address child;
    address agent;
    uint64 birthTime;
    uint64 secondsPerYear; // 31,557,600 in production; 60 in the demo vault
    uint64 classicalSunset; // 1 Jan 2031 (NIST IR 8547: classical signatures deprecated after 2030)
    uint16 purposeUntilAge; // default 25
    bool revocable;
    address floatAccount;
    uint128 floatPerPeriod;
    uint128 stipendPerMonth;
    Stage[] stages;
    LastKeyState guardianKey;
    LastKeyState childKey;
}

struct PlaybookRule {
    address payee; // a registered institution, or the child (stipend)
    address payout; // fixed at signing
    uint128 amountPerPeriod;
    uint8 stageIndex;
    uint32 firstPeriod;
    uint32 lastPeriod;
}

/// What a successor vault inherits on migration (invariant 9).
struct Inherit {
    address predecessor;
    address guardian;
    bool handedOver;
    bool purposeEnded;
    uint8 mode; // QDAY is kept: a successor of a Q-Day vault is a Q-Day vault
    uint64 qdayAt;
    uint64 playbookSetAt; // the original signing time, so an old Playbook stays eligible
    bytes32 playbookTextHash;
    PlaybookRule[] playbook;
    address[] institutions;
}

struct Invoice {
    address vault;
    address school;
    bytes32 studentRef; // keccak(childAccount | schoolSalt): the school's reference, not the child's name
    uint8 stage;
    uint32 periodIndex;
    uint128 amount;
    uint64 dueAt;
    bytes32 itemsHash; // hash of the sealed line items and attachments
    uint64 nonce;
}

struct Attestation {
    address vault;
    address university;
    bytes32 studentRef;
    uint64 graduatedAt;
    uint64 nonce;
}

// contracts/evm/LastKey.sol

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

// contracts/evm/PqAuth.sol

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

// contracts/evm/BurseStorage.sol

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

// contracts/evm/BurseVault.sol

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
