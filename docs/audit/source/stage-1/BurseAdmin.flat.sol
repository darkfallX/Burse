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
        for (uint256 i = institutionList.length; i > 0; --i) {
            address a = institutionList[i - 1];
            if (listings[a].activeFrom > block.timestamp) _remove(a);
        }
        emit ModeChanged(mode, reason);
    }

    function _retire() internal {
        agent = address(0);
        mode |= MODE_RETIRED;
        emit AgentRetired();
    }
}

// contracts/evm/BurseAdmin.sol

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
        listings[institution] = Listing(activeFrom, true);
        institutionList.push(institution);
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
