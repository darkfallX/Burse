// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {BurseFactory} from "../../contracts/evm/BurseFactory.sol";
import {BurseVault} from "../../contracts/evm/BurseVault.sol";
import {BurseAdmin} from "../../contracts/evm/BurseAdmin.sol";
import {BurseRegistry, IBurseFactoryView} from "../../contracts/evm/BurseRegistry.sol";
import {BaselineVault, IERC20b} from "../../contracts/evm/BaselineVault.sol";
import "../../contracts/evm/BurseTypes.sol";
import {VM, Pqc, Lk, FfiPqcVerify, KeyStatus, Token} from "./Helpers.sol";

/// Real ML-DSA-87 signatures (FIPS 204, through vm.ffi) and real Last Key signatures throughout.
/// Diana's pqcVerify (0x0a01) and pqcKeyStatus (0x0a02) are replaced by doubles that run the same checks.
contract BurseFixture {
    uint256 constant YEAR = 31_557_600;
    uint256 constant DAY = 1 days;
    uint128 constant TERM_CAP = 1_000e6;
    uint128 constant UNI_CAP = 3_000e6;
    uint128 constant FLOAT = 50e6;
    uint128 constant STIPEND = 200e6;

    bytes32 constant PARENT_SEED = bytes32(uint256(0xA1));
    bytes32 constant CHILD_SEED = bytes32(uint256(0xC1));
    bytes32 constant CHILD_NEW_SEED = bytes32(uint256(0xC2));
    bytes32 constant AGENT_SEED = bytes32(uint256(0xA9));
    bytes32 constant SCHOOL_SEED = bytes32(uint256(0x5C));
    bytes32 constant UNI_SEED = bytes32(uint256(0x0B));
    bytes32 constant EVIL_SEED = bytes32(uint256(0xE7));
    bytes32 constant LK_PARENT = keccak256("parent paper key");
    bytes32 constant LK_CHILD = keccak256("child paper key");

    address parent = address(0xA11CE);
    address child = address(0xC0DE);
    address agent = address(0xA6E47);
    address school = address(0x5C11001);
    address schoolPayout = address(0x5C11002);
    address uni = address(0x0B1);
    address uniPayout = address(0x0B2);
    address evil = address(0xE7E7);
    address floatAcct = address(0xF10A7);
    address newFloat = address(0xF10A8);

    KeyStatus keys;
    Token token;
    BurseRegistry registry;
    BurseFactory factory;
    BurseVault vault;
    BurseAdmin admin; // the vault, seen through the admin ABI
    uint64 birth;

    function setUp() public virtual {
        VM.warp(2_000_000_000); // 2033: well inside a trust's life
        VM.etch(address(0x0a01), address(new FfiPqcVerify()).code);
        keys = new KeyStatus();
        VM.etch(address(0x0a02), address(keys).code);
        keys = KeyStatus(address(0x0a02));
        keys.set(parent, Pqc.key(PARENT_SEED));
        keys.set(child, Pqc.key(CHILD_SEED));
        keys.set(agent, Pqc.key(AGENT_SEED));
        keys.set(school, Pqc.key(SCHOOL_SEED));
        keys.set(uni, Pqc.key(UNI_SEED));
        keys.set(evil, Pqc.key(EVIL_SEED));

        token = new Token();
        factory = new BurseFactory(address(new BurseAdmin()));
        registry = new BurseRegistry(IBurseFactoryView(address(factory)));
        _register(school, SCHOOL_SEED, "Enugu Crown Secondary (demo)", 0, schoolPayout);
        _register(uni, UNI_SEED, "UNN Demo", 2, uniPayout);
        _register(evil, EVIL_SEED, "Totally Real Academy", 0, evil);

        birth = uint64(block.timestamp - 10 * YEAR); // Amara is 10
        vault = BurseVault(payable(factory.create(_config())));
        admin = BurseAdmin(address(vault));
        token.mint(address(vault), 20_000e6);

        _addInstitution(school, SCHOOL_SEED);
        _addInstitution(uni, UNI_SEED);
        VM.warp(block.timestamp + 7 * DAY);
    }

    function _config() internal view returns (Config memory c) {
        c.token = address(token);
        c.registry = address(registry);
        (c.parent, c.child, c.agent) = (parent, child, agent);
        (c.birthTime, c.secondsPerYear, c.classicalSunset) = (birth, uint64(YEAR), uint64(birth + 15 * YEAR));
        c.purposeUntilAge = 25;
        c.floatAccount = floatAcct;
        (c.floatPerPeriod, c.stipendPerMonth) = (FLOAT, STIPEND);
        c.stages = new Stage[](2);
        c.stages[0] = Stage(KIND_SCHOOL, 10, 16, 3, TERM_CAP);
        c.stages[1] = Stage(KIND_UNIVERSITY, 18, 22, 2, UNI_CAP);
        (bytes32 gc, bytes32 gs) = Lk.key(LK_PARENT, ROLE_GUARDIAN, 1);
        (bytes32 cc, bytes32 cs) = Lk.key(LK_CHILD, ROLE_CHILD, 1);
        c.guardianKey = LastKeyState(gc, gs, 1);
        c.childKey = LastKeyState(cc, cs, 1);
    }

    // ---------- signing helpers ----------

    function _sign(bytes32 seed, bytes32 digest) internal view returns (bytes memory) {
        return Pqc.sign(seed, abi.encodePacked(digest));
    }

    function _register(address who, bytes32 seed, string memory name, uint8 kind, address payout) internal {
        uint64 dl = uint64(block.timestamp + 1 hours);
        bytes32 d = registry.digest(who, "REGISTER", dl, keccak256(abi.encode(name, "NG", kind, payout)));
        registry.register(who, name, "NG", kind, payout, dl, _sign(seed, d));
    }

    function _guardianSig(bytes32 seed, address signer, bytes32 action, bytes32 params) internal view returns (uint64 dl, bytes memory sig) {
        dl = uint64(block.timestamp + 1 hours);
        sig = _sign(seed, BurseVault(vault).actionDigest(signer, action, dl, params));
    }

    function _addInstitution(address inst, bytes32 instSeed) internal {
        uint64 dl = uint64(block.timestamp + 1 hours);
        bytes memory accept = _sign(instSeed, vault.actionDigest(inst, "ACCEPT", dl, keccak256(abi.encode(vault.guardian()))));
        bytes memory g = _sign(PARENT_SEED, vault.actionDigest(parent, "ADD_INSTITUTION", dl, keccak256(abi.encode(inst))));
        admin.proposeInstitution(inst, dl, g, accept);
    }

    function _invoice(address from, uint8 stageIdx, uint128 amount, uint64 nonce) internal view returns (Invoice memory inv) {
        (uint32 p,) = vault.currentPeriod(stageIdx);
        inv = Invoice(address(vault), from, keccak256(abi.encode(child, "salt")), stageIdx, p, amount, uint64(block.timestamp), keccak256("items"), nonce);
    }

    function _invoiceSig(bytes32 seed, Invoice memory inv) internal view returns (bytes memory) {
        return _sign(seed, keccak256(abi.encode("BURSE-INVOICE-V1", block.chainid, inv)));
    }

    function _key(Invoice memory inv) internal pure returns (bytes32) {
        return keccak256(abi.encode(inv.school, inv.stage, inv.periodIndex, inv.nonce));
    }

    function _decision(Invoice memory inv, bytes32 root) internal view returns (bytes memory) {
        return _sign(AGENT_SEED, keccak256(abi.encode("BURSE-DECISION-V1", block.chainid, address(vault), _key(inv), root)));
    }

    function _pay(Invoice memory inv) internal {
        bytes memory s = _invoiceSig(SCHOOL_SEED, inv);
        bytes memory a = _decision(inv, bytes32("journal"));
        VM.prank(agent);
        vault.payInvoice(inv, s, bytes32("journal"), a);
    }

    function _playbook() internal view returns (PlaybookRule[] memory rules) {
        (uint32 p,) = vault.currentPeriod(0);
        rules = new PlaybookRule[](1);
        rules[0] = PlaybookRule(school, schoolPayout, 800e6, 0, p, p + 20);
    }

    function _setPlaybook() internal {
        PlaybookRule[] memory rules = _playbook();
        bytes32 params = keccak256(abi.encode(rules, keccak256("letter")));
        (uint64 dl, bytes memory sig) = _guardianSig(PARENT_SEED, parent, "SET_PLAYBOOK", params);
        admin.setPlaybook(rules, keccak256("letter"), dl, sig);
    }

    function _lastKey(bytes32 seed, uint8 role, uint32 gen, uint8 action, bytes memory params, bytes32 nextSeed)
        internal
        view
        returns (bytes32 nextC, bytes32 nextS, bytes32[67] memory sig)
    {
        (nextC, nextS) = Lk.key(nextSeed, role, 1);
        bytes32 m = vault.lastKeyMessage(role, gen, action, params, nextC, nextS);
        (,, sig) = Lk.sign(seed, role, gen, m);
    }
}

contract BurseVaultTest is BurseFixture {
    // ---------------- paying schools ----------------

    function test_agentPaysSignedInvoiceToRegisteredPayout() public {
        Invoice memory inv = _invoice(school, 0, 400e6, 1);
        _pay(inv);
        require(token.balanceOf(schoolPayout) == 400e6, "school not paid");
        require(vault.spentOf(0, inv.periodIndex) == 400e6, "spent not counted");
        require(registry.institutionOf(school).receipts == 1, "receipt not recorded");
    }

    function test_invoicePaidOnlyOnce() public {
        Invoice memory inv = _invoice(school, 0, 100e6, 7);
        _pay(inv);
        bytes memory s = _invoiceSig(SCHOOL_SEED, inv);
        bytes memory a = _decision(inv, bytes32("journal"));
        VM.prank(agent);
        VM.expectRevert(bytes("Invoice already paid"));
        vault.payInvoice(inv, s, bytes32("journal"), a);
    }

    function test_overCapNeedsApproval() public {
        Invoice memory inv = _invoice(school, 0, TERM_CAP + 1, 2);
        bytes memory s = _invoiceSig(SCHOOL_SEED, inv);
        bytes memory a = _decision(inv, bytes32("journal"));
        VM.prank(agent);
        VM.expectRevert(bytes("Over cap: needs approval"));
        vault.payInvoice(inv, s, bytes32("journal"), a);

        (uint64 dl, bytes memory g) = _guardianSig(PARENT_SEED, parent, "APPROVE", keccak256(abi.encode(_key(inv), uint128(TERM_CAP + 1))));
        VM.prank(agent);
        vault.payWithApproval(inv, s, TERM_CAP + 1, dl, g, bytes32("journal"), a);
        require(token.balanceOf(schoolPayout) == TERM_CAP + 1, "approved not paid");
    }

    function test_forgedSchoolSignatureRefused() public {
        Invoice memory inv = _invoice(school, 0, 100e6, 3);
        bytes memory forged = _invoiceSig(EVIL_SEED, inv); // a real ML-DSA-87 signature, wrong key
        bytes memory a = _decision(inv, bytes32("journal"));
        VM.prank(agent);
        VM.expectRevert(bytes("School signature invalid"));
        vault.payInvoice(inv, forged, bytes32("journal"), a);
    }

    /// A stolen classical agent key (the EVM sender) without the agent's ML-DSA key moves nothing.
    function test_agentDecisionSignatureRequired() public {
        Invoice memory inv = _invoice(school, 0, 100e6, 4);
        bytes memory s = _invoiceSig(SCHOOL_SEED, inv);
        bytes memory wrong = _sign(EVIL_SEED, keccak256(abi.encode("BURSE-DECISION-V1", block.chainid, address(vault), _key(inv), bytes32("journal"))));
        VM.prank(agent);
        VM.expectRevert(bytes("Agent decision sig invalid"));
        vault.payInvoice(inv, s, bytes32("journal"), wrong);
    }

    function test_onlyAgentPays() public {
        Invoice memory inv = _invoice(school, 0, 100e6, 5);
        bytes memory s = _invoiceSig(SCHOOL_SEED, inv);
        bytes memory a = _decision(inv, bytes32("journal"));
        VM.expectRevert(bytes("Only the agent"));
        vault.payInvoice(inv, s, bytes32("journal"), a);
    }

    function test_newInstitutionWaitsSevenDays() public {
        _addInstitution(evil, EVIL_SEED);
        Invoice memory inv = _invoice(evil, 0, 100e6, 1);
        bytes memory s = _invoiceSig(EVIL_SEED, inv);
        bytes memory a = _decision(inv, bytes32("journal"));
        VM.prank(agent);
        VM.expectRevert(bytes("Not an active institution"));
        vault.payInvoice(inv, s, bytes32("journal"), a);
    }

    function test_removeInstitutionIsInstant() public {
        (uint64 dl, bytes memory g) = _guardianSig(PARENT_SEED, parent, "REMOVE_INSTITUTION", keccak256(abi.encode(school)));
        admin.removeInstitution(school, dl, g);
        require(!vault.isActiveInstitution(school), "still active");
    }

    // ---------------- S2: the Q-Day core ----------------

    /// The one number: an attacker holding the parent's own ML-DSA-87 key moves 0 after Q-Day mode;
    /// the same key drains a pqcVerify-only vault completely. The school is still paid from the Playbook.
    function test_S2_qdayAttackerMovesNothing_playbookStillPays_baselineDrained() public {
        BaselineVault baseline = new BaselineVault(IERC20b(address(token)), parent);
        token.mint(address(baseline), 20_000e6);

        _setPlaybook();
        VM.warp(block.timestamp + 31 * DAY);
        VM.prank(agent);
        vault.enterQDay(3, 0, "");

        uint256 before = token.balanceOf(address(vault));
        uint64 dl = uint64(block.timestamp + 1 hours);

        // 1. add their own "school"
        bytes memory accept = _sign(EVIL_SEED, vault.actionDigest(evil, "ACCEPT", dl, keccak256(abi.encode(parent))));
        bytes memory g1 = _sign(PARENT_SEED, vault.actionDigest(parent, "ADD_INSTITUTION", dl, keccak256(abi.encode(evil))));
        VM.expectRevert(bytes("Q-Day: new sigs not trusted"));
        admin.proposeInstitution(evil, dl, g1, accept);

        // 2. replace the Playbook with one that pays them
        PlaybookRule[] memory rules = new PlaybookRule[](1);
        rules[0] = PlaybookRule(evil, evil, 900e6, 0, 0, 100);
        bytes memory g2 = _sign(PARENT_SEED, vault.actionDigest(parent, "SET_PLAYBOOK", dl, keccak256(abi.encode(rules, bytes32(0)))));
        VM.expectRevert(bytes("Q-Day: new sigs not trusted"));
        admin.setPlaybook(rules, bytes32(0), dl, g2);

        // 3. approve an over-cap payment (even to the real school)
        Invoice memory inv = _invoice(school, 0, 5_000e6, 99);
        bytes memory g3 = _sign(PARENT_SEED, vault.actionDigest(parent, "APPROVE", dl, keccak256(abi.encode(_key(inv), uint128(5_000e6)))));
        bytes memory s3 = _invoiceSig(SCHOOL_SEED, inv);
        bytes memory a3 = _decision(inv, bytes32("j"));
        VM.prank(agent);
        VM.expectRevert(bytes("Q-Day: new sigs not trusted"));
        vault.payWithApproval(inv, s3, 5_000e6, dl, g3, bytes32("j"), a3);

        // 4. take the money out (release)
        bytes memory g4 = _sign(PARENT_SEED, vault.actionDigest(parent, "RELEASE", dl, bytes32(0)));
        VM.expectRevert();
        admin.release(dl, g4);

        require(token.balanceOf(address(vault)) == before, "attacker moved money");

        // The school is still paid, from a Playbook signed before Q-Day mode.
        (uint32 p,) = vault.currentPeriod(0);
        vault.payPlaybook(0, p); // anyone can call it, as a keeper
        require(token.balanceOf(schoolPayout) == 800e6, "playbook did not pay");
        VM.expectRevert(bytes("Already paid this period"));
        vault.payPlaybook(0, p);

        // Baseline: the same key drains the pqcVerify-only vault.
        uint64 bdl = uint64(block.timestamp + 1 hours);
        baseline.send(evil, 20_000e6, bdl, _sign(PARENT_SEED, baseline.digest(evil, 20_000e6, bdl)));
        require(token.balanceOf(address(baseline)) == 0, "baseline not drained");
    }

    /// Invariant 5: a Playbook younger than 30 days at Q-Day never pays (a forger can't plant one).
    function test_youngPlaybookNeverPays() public {
        _setPlaybook();
        VM.warp(block.timestamp + 29 * DAY);
        VM.prank(agent);
        vault.enterQDay(3, 0, "");
        VM.warp(block.timestamp + 365 * DAY);
        (uint32 p,) = vault.currentPeriod(0);
        VM.expectRevert(bytes("Playbook under 30 days old"));
        vault.payPlaybook(0, p);
    }

    function test_normalPaymentsStopInQDay() public {
        VM.prank(agent);
        vault.enterQDay(1, 0, "");
        Invoice memory inv = _invoice(school, 0, 100e6, 1);
        bytes memory s = _invoiceSig(SCHOOL_SEED, inv);
        bytes memory a = _decision(inv, bytes32("journal"));
        VM.prank(agent);
        VM.expectRevert(bytes("Q-Day: new sigs not trusted"));
        vault.payInvoice(inv, s, bytes32("journal"), a);
        uint32 term = vault.termIndex();
        VM.prank(agent);
        VM.expectRevert(bytes("Float closed"));
        vault.topUpFloat(term);
    }

    function test_strangerCannotEnterQDayWithoutSignature() public {
        VM.prank(evil);
        VM.expectRevert(bytes("Guardian signature invalid"));
        vault.enterQDay(1, uint64(block.timestamp + 1), "");
    }

    // ---------------- Last Keys ----------------

    function test_lastKeyEntersQDayAndCannotBeReused() public {
        bytes memory params = abi.encode(uint8(9));
        (bytes32 nc, bytes32 ns, bytes32[67] memory sig) = _lastKey(LK_PARENT, ROLE_GUARDIAN, 1, LK_ENTER_QDAY, params, keccak256("next"));
        vault.lastKeyAction(ROLE_GUARDIAN, LK_ENTER_QDAY, params, nc, ns, sig);
        require(vault.mode() & MODE_QDAY != 0, "not in Q-Day mode");
        (bytes32 c,, uint32 gen) = vault.guardianKey();
        require(c == nc && gen == 2, "commitment not replaced");
        VM.expectRevert(bytes("Last Key signature invalid"));
        vault.lastKeyAction(ROLE_GUARDIAN, LK_ENTER_QDAY, params, nc, ns, sig);
    }

    function test_childLastKeyCannotMigrate() public {
        bytes memory params = abi.encode(_migrateParams());
        (bytes32 nc, bytes32 ns, bytes32[67] memory sig) = _lastKey(LK_CHILD, ROLE_CHILD, 1, LK_MIGRATE, params, keccak256("n"));
        VM.expectRevert(bytes("Guardian key only"));
        vault.lastKeyAction(ROLE_CHILD, LK_MIGRATE, params, nc, ns, sig);
    }

    function _migrateParams() internal view returns (BurseStorageMigrate memory p) {
        (bytes32 gc, bytes32 gs) = Lk.key(keccak256("fresh parent sheet"), ROLE_GUARDIAN, 1);
        (bytes32 cc, bytes32 cs) = Lk.key(keccak256("fresh child sheet"), ROLE_CHILD, 1);
        p = BurseStorageMigrate(parent, agent, floatAcct, LastKeyState(gc, gs, 1), LastKeyState(cc, cs, 1));
    }

    /// Gemini's catch, fixed: a Q-Day migration lands in a successor that stays in Q-Day mode and keeps
    /// the Playbook's original signing time, so the school is paid there next period (no deadlock).
    function test_qdayMigrationKeepsPlaybookPayingInSuccessor() public {
        _setPlaybook();
        VM.warp(block.timestamp + 31 * DAY);
        VM.prank(agent);
        vault.enterQDay(3, 0, "");
        (uint32 p,) = vault.currentPeriod(0);
        vault.payPlaybook(0, p);

        bytes memory params = abi.encode(_migrateParams());
        (bytes32 nc, bytes32 ns, bytes32[67] memory sig) = _lastKey(LK_PARENT, ROLE_GUARDIAN, 1, LK_MIGRATE, params, keccak256("n2"));
        uint256 bal = token.balanceOf(address(vault));
        vault.lastKeyAction(ROLE_GUARDIAN, LK_MIGRATE, params, nc, ns, sig);

        BurseVault next = BurseVault(payable(vault.successor()));
        require(factory.isBurse(address(next)), "successor not a Burse");
        require(token.balanceOf(address(next)) == bal && token.balanceOf(address(vault)) == 0, "funds not moved");
        require(next.mode() & MODE_QDAY != 0, "successor left Q-Day mode");
        require(next.child() == child && next.playbookSetAt() == vault.playbookSetAt(), "inheritance broken");

        // Same period can't be paid twice across the migration.
        VM.expectRevert(bytes("Already paid this period"));
        next.payPlaybook(0, p);
        // Next period pays in the successor.
        VM.warp(block.timestamp + YEAR / 3);
        (uint32 p2,) = next.currentPeriod(0);
        next.payPlaybook(0, p2);
        require(token.balanceOf(schoolPayout) == 1_600e6, "successor playbook did not pay");
        // The old vault is closed.
        VM.expectRevert(bytes("Vault closed"));
        vault.payPlaybook(0, p2);
    }

    function test_migrationOutsideQDayWaitsAndGuardianCanCancel() public {
        bytes memory params = abi.encode(_migrateParams());
        (bytes32 nc, bytes32 ns, bytes32[67] memory sig) = _lastKey(LK_PARENT, ROLE_GUARDIAN, 1, LK_MIGRATE, params, keccak256("n3"));
        vault.lastKeyAction(ROLE_GUARDIAN, LK_MIGRATE, params, nc, ns, sig);
        VM.expectRevert(bytes("No migration ready"));
        vault.executeMigration();
        (uint64 dl, bytes memory g) = _guardianSig(PARENT_SEED, parent, "CANCEL_MIGRATION", bytes32(0));
        admin.cancelMigration(dl, g);
        VM.warp(block.timestamp + 8 * DAY);
        VM.expectRevert(bytes("No migration ready"));
        vault.executeMigration();
    }

    // ---------------- the handover at 18 ----------------

    function _comeOfAge() internal {
        VM.warp(birth + 18 * YEAR + 1);
        keys.set(child, Pqc.key(CHILD_NEW_SEED)); // MsgRotatePQCKey: the child's own new key
        (bytes32 gc, bytes32 gs) = Lk.key(keccak256("amara's own sheet"), ROLE_GUARDIAN, 1);
        bytes32 params = keccak256(abi.encode(newFloat, gc, gs));
        (uint64 dl, bytes memory sig) = _guardianSig(CHILD_NEW_SEED, child, "COME_OF_AGE", params);
        admin.comeOfAge(newFloat, gc, gs, dl, sig);
    }

    function test_comeOfAgeEndsParentPowersWithoutParent() public {
        _comeOfAge();
        require(vault.guardian() == child && vault.handedOver() && vault.floatAccount() == newFloat, "not handed over");
        // Invariant 7: the parent's signature no longer works for any guardian action.
        (uint64 dl, bytes memory g) = _guardianSig(PARENT_SEED, parent, "PAUSE", bytes32(0));
        VM.expectRevert(bytes("Guardian signature invalid"));
        admin.pause(dl, g);
        // The parent's paper Last Key no longer works either.
        bytes memory params = abi.encode(uint8(1));
        (bytes32 nc, bytes32 ns, bytes32[67] memory sig) = _lastKey(LK_PARENT, ROLE_GUARDIAN, 1, LK_ENTER_QDAY, params, keccak256("x"));
        VM.expectRevert(bytes("Last Key signature invalid"));
        vault.lastKeyAction(ROLE_GUARDIAN, LK_ENTER_QDAY, params, nc, ns, sig);
    }

    function test_comeOfAgeNeedsTheChildsCurrentKey() public {
        VM.warp(birth + 18 * YEAR + 1);
        keys.set(child, Pqc.key(CHILD_NEW_SEED));
        (bytes32 gc, bytes32 gs) = Lk.key(keccak256("s"), ROLE_GUARDIAN, 1);
        bytes32 params = keccak256(abi.encode(newFloat, gc, gs));
        // The old child code (which the parent knew) is worthless after rotation.
        (uint64 dl, bytes memory sig) = _guardianSig(CHILD_SEED, child, "COME_OF_AGE", params);
        VM.expectRevert(bytes("Child signature invalid"));
        admin.comeOfAge(newFloat, gc, gs, dl, sig);
    }

    function test_comeOfAgeNotBefore18() public {
        (bytes32 gc, bytes32 gs) = Lk.key(keccak256("s"), ROLE_GUARDIAN, 1);
        VM.expectRevert(bytes("Not yet 18"));
        admin.comeOfAge(newFloat, gc, gs, uint64(block.timestamp + 1), "");
    }

    function test_stipendAfterHandoverOnly() public {
        uint32 m0 = vault.monthIndex();
        VM.prank(agent);
        VM.expectRevert(bytes("Only after the handover"));
        vault.payStipend(m0);
        _comeOfAge();
        uint32 m = vault.monthIndex();
        VM.prank(agent);
        vault.payStipend(m);
        require(token.balanceOf(child) == STIPEND, "stipend not paid");
    }

    function test_graduationThenRelease() public {
        _comeOfAge();
        VM.warp(birth + 21 * YEAR);
        Attestation memory att = Attestation(address(vault), uni, bytes32("ref"), uint64(block.timestamp), 1);
        bytes memory us = _sign(UNI_SEED, keccak256(abi.encode("BURSE-GRADUATION-V1", block.chainid, att)));
        admin.graduate(att, us);
        uint256 bal = token.balanceOf(address(vault));
        (uint64 dl, bytes memory g) = _guardianSig(CHILD_NEW_SEED, child, "RELEASE", bytes32(0));
        admin.release(dl, g);
        require(token.balanceOf(child) == bal, "not released to the child");
        VM.prank(agent);
        vault.retireAgent();
        require(vault.agent() == address(0), "agent not retired");
    }

    function test_releaseBlockedWhilePurposeLockOn() public {
        (uint64 dl, bytes memory g) = _guardianSig(PARENT_SEED, parent, "RELEASE", bytes32(0));
        VM.expectRevert(bytes("Purpose lock still on"));
        admin.release(dl, g);
    }

    // ---------------- sunset 1 and the float ----------------

    function test_floatOncePerTermThenClassicalSunsetStopsIt() public {
        uint32 t = vault.termIndex();
        VM.prank(agent);
        vault.topUpFloat(t);
        require(token.balanceOf(floatAcct) == FLOAT, "float not topped up");
        VM.prank(agent);
        VM.expectRevert(bytes("Wrong term or already done"));
        vault.topUpFloat(t);

        VM.warp(birth + 15 * YEAR);
        vault.enterClassicalSunset();
        uint32 t2 = vault.termIndex();
        VM.prank(agent);
        VM.expectRevert(bytes("Float closed"));
        vault.topUpFloat(t2);
    }

    function test_pauseIsInstantUnpauseWaits() public {
        (uint64 dl, bytes memory g) = _guardianSig(PARENT_SEED, parent, "PAUSE", bytes32(0));
        admin.pause(dl, g);
        require(vault.isPaused(), "not paused");
        (dl, g) = _guardianSig(PARENT_SEED, parent, "UNPAUSE", bytes32(0));
        admin.unpause(dl, g);
        require(vault.isPaused(), "unpaused too soon");
        VM.warp(block.timestamp + DAY);
        require(!vault.isPaused(), "still paused");
    }

    function test_registryPayoutChangeWaits14Days() public {
        uint64 dl = uint64(block.timestamp + 1 hours);
        bytes32 d = registry.digest(school, "PAYOUT_CHANGE", dl, keccak256(abi.encode(evil)));
        registry.proposePayoutChange(school, evil, dl, _sign(SCHOOL_SEED, d));
        require(registry.payoutOf(school) == schoolPayout, "changed early");
        _pay(_invoice(school, 0, 100e6, 11));
        require(token.balanceOf(schoolPayout) == 100e6, "paid to the new address early");
        VM.warp(block.timestamp + 14 days);
        require(registry.payoutOf(school) == evil, "change not effective");
    }

    // ---------------- v3 fixes (from the 2 Dec audit) ----------------

    /// The shared implementation can't be initialized by anyone, so its delegatecall fallback can't be aimed.
    function test_v3_implementationIsLocked() public {
        BurseVault impl = BurseVault(payable(factory.implementation()));
        Inherit memory none;
        VM.expectRevert(bytes("Already initialized"));
        impl.initialize(_config(), none);
    }

    /// Graduation can't end the purpose lock before the handover, even with a real university.
    function test_v3_graduateNeedsHandover() public {
        Attestation memory att = Attestation(address(vault), uni, bytes32("ref"), uint64(block.timestamp), 1);
        bytes memory us = _sign(UNI_SEED, keccak256(abi.encode("BURSE-GRADUATION-V1", block.chainid, att)));
        VM.expectRevert(bytes("Only after the handover"));
        admin.graduate(att, us);
    }

    /// A school (kind 0) can't sign a graduation.
    function test_v3_graduateNeedsAUniversity() public {
        _comeOfAge();
        Attestation memory att = Attestation(address(vault), school, bytes32("ref"), uint64(block.timestamp), 1);
        bytes memory ss = _sign(SCHOOL_SEED, keccak256(abi.encode("BURSE-GRADUATION-V1", block.chainid, att)));
        VM.expectRevert(bytes("Not a university"));
        admin.graduate(att, ss);
    }

    /// Release always pays the child, even when the parent is still guardian at the end of the purpose lock.
    function test_v3_releaseAlwaysPaysTheChild() public {
        VM.warp(birth + 25 * YEAR + 1);
        uint256 bal = token.balanceOf(address(vault));
        (uint64 dl, bytes memory g) = _guardianSig(PARENT_SEED, parent, "RELEASE", bytes32(0));
        admin.release(dl, g);
        require(token.balanceOf(child) == bal && token.balanceOf(parent) == 0, "release did not go to the child");
    }

    /// The old drain: a parent lists a fake "university", graduates the child at 10, releases to themselves.
    function test_v3_parentCannotDrainWithAFakeUniversity() public {
        keys.set(address(0xFA4E), Pqc.key(EVIL_SEED));
        _register(address(0xFA4E), EVIL_SEED, "Fake University", 2, evil);
        _addInstitution(address(0xFA4E), EVIL_SEED);
        VM.warp(block.timestamp + 8 * DAY);
        Attestation memory att = Attestation(address(vault), address(0xFA4E), bytes32("ref"), uint64(block.timestamp), 1);
        bytes memory fs_ = _sign(EVIL_SEED, keccak256(abi.encode("BURSE-GRADUATION-V1", block.chainid, att)));
        VM.expectRevert(bytes("Only after the handover"));
        admin.graduate(att, fs_);
        (uint64 dl, bytes memory g) = _guardianSig(PARENT_SEED, parent, "RELEASE", bytes32(0));
        VM.expectRevert(bytes("Purpose lock still on"));
        admin.release(dl, g);
    }

    /// Q-Day mode cancels a school still in its waiting period; it never becomes active.
    function test_v3_qdayCancelsPendingInstitution() public {
        _addInstitution(evil, EVIL_SEED);
        require(vault.institutions().length == 3, "not proposed");
        VM.prank(agent);
        vault.enterQDay(3, 0, "");
        VM.warp(block.timestamp + 8 * DAY);
        require(!vault.isActiveInstitution(evil), "pending school survived Q-Day");
        require(vault.institutions().length == 2, "pending school still listed");
    }

    /// QCAI stage 1 (unbounded loop): a stolen guardian key can't flood the list to block Q-Day mode.
    /// The list stops at 16, and entering Q-Day mode clears every waiting school in one pass.
    function test_v4_institutionListIsCappedAndQDayClearsItInOnePass() public {
        for (uint256 i; i < 14; ++i) {
            bytes32 seed = keccak256(abi.encode("flood", i));
            address a = address(uint160(0xF100 + i));
            keys.set(a, Pqc.key(seed));
            _register(a, seed, "Flood Academy", 0, a);
            _addInstitution(a, seed);
        }
        require(vault.institutions().length == 16, "not at the cap");
        bytes32 extraSeed = keccak256("one too many");
        address extra = address(uint160(0xF1FF));
        keys.set(extra, Pqc.key(extraSeed));
        _register(extra, extraSeed, "One Too Many", 0, extra);
        uint64 dl = uint64(block.timestamp + 1 hours);
        bytes memory accept = _sign(extraSeed, vault.actionDigest(extra, "ACCEPT", dl, keccak256(abi.encode(vault.guardian()))));
        bytes memory g = _sign(PARENT_SEED, vault.actionDigest(parent, "ADD_INSTITUTION", dl, keccak256(abi.encode(extra))));
        VM.expectRevert(bytes("Too many institutions"));
        admin.proposeInstitution(extra, dl, g, accept);

        uint256 gasBefore = gasleft();
        VM.prank(agent);
        vault.enterQDay(3, 0, "");
        uint256 used = gasBefore - gasleft();
        require(used < 1_000_000, "Q-Day entry too expensive with a full list");
        address[] memory left = vault.institutions();
        require(left.length == 2, "waiting schools survived Q-Day");
        require(vault.isActiveInstitution(school) && vault.isActiveInstitution(uni), "an active school was removed");
    }

    /// QCAI stage 1 (initialize access): a live vault (a clone the factory created and initialized in the
    /// same transaction) can't be initialized again by anyone, the factory included.
    function test_v4_aCloneCannotBeInitializedAgain() public {
        Inherit memory none;
        Config memory c = _config();
        c.parent = evil;
        VM.prank(evil);
        VM.expectRevert(bytes("Already initialized"));
        vault.initialize(c, none);
        VM.prank(address(factory));
        VM.expectRevert(bytes("Already initialized"));
        vault.initialize(c, none);
        require(vault.guardian() == parent, "guardian changed");
    }

    /// QCAI stage 1 (_days overflow): a year may be shorter than real time, never longer, so a period in
    /// days always fits. A slower-than-real year is refused at creation.
    function test_v4_aYearCannotBeLongerThanReal() public {
        Config memory c = _config();
        c.secondsPerYear = uint64(YEAR) + 1;
        VM.expectRevert(bytes("Bad config"));
        factory.create(c);
        c.secondsPerYear = uint64(YEAR);
        require(factory.create(c) != address(0), "a real-time trust was refused");
    }

    /// A Playbook rule for a school that is no longer listed pays nothing.
    function test_v3_playbookSkipsARemovedPayee() public {
        _setPlaybook();
        VM.warp(block.timestamp + 31 * DAY);
        (uint64 dl, bytes memory g) = _guardianSig(PARENT_SEED, parent, "REMOVE_INSTITUTION", keccak256(abi.encode(school)));
        admin.removeInstitution(school, dl, g);
        VM.prank(agent);
        vault.enterQDay(3, 0, "");
        (uint32 p,) = vault.currentPeriod(0);
        VM.expectRevert(bytes("Payee not an active institution"));
        vault.payPlaybook(0, p);
        require(token.balanceOf(schoolPayout) == 0, "paid a removed payee");
    }

    function _migrateNormally() internal returns (BurseVault next) {
        bytes memory params = abi.encode(_migrateParams());
        (bytes32 nc, bytes32 ns, bytes32[67] memory sig) = _lastKey(LK_PARENT, ROLE_GUARDIAN, 1, LK_MIGRATE, params, keccak256("v3"));
        vault.lastKeyAction(ROLE_GUARDIAN, LK_MIGRATE, params, nc, ns, sig);
        VM.warp(block.timestamp + 7 * DAY + 1);
        vault.executeMigration();
        next = BurseVault(payable(vault.successor()));
    }

    /// A migration keeps each school's original activation time: it never skips the 7-day wait.
    function test_v3_migrationKeepsTheWaitingPeriod() public {
        bytes memory params = abi.encode(_migrateParams());
        (bytes32 nc, bytes32 ns, bytes32[67] memory sig) = _lastKey(LK_PARENT, ROLE_GUARDIAN, 1, LK_MIGRATE, params, keccak256("v3w"));
        vault.lastKeyAction(ROLE_GUARDIAN, LK_MIGRATE, params, nc, ns, sig);
        VM.warp(block.timestamp + 6 * DAY);
        _addInstitution(evil, EVIL_SEED); // active only 7 days from now
        VM.warp(block.timestamp + 1 * DAY + 1);
        vault.executeMigration();
        BurseVault next = BurseVault(payable(vault.successor()));
        require(next.isActiveInstitution(school), "active school lost");
        require(!next.isActiveInstitution(evil), "migration skipped the waiting period");
        VM.warp(block.timestamp + 7 * DAY);
        require(next.isActiveInstitution(evil), "waiting school never activated");
    }

    /// The float and the stipend can't be paid twice for the same term or month across a migration.
    function test_v3_floatAndStipendNotPaidTwiceAcrossMigration() public {
        uint32 t = vault.termIndex();
        VM.prank(agent);
        vault.topUpFloat(t);
        BurseVault next = _migrateNormally();
        require(next.termIndex() == t, "test needs the same term");
        VM.prank(agent);
        VM.expectRevert(bytes("Wrong term or already done"));
        next.topUpFloat(t);
        require(next.floatDone(t) && next.isActiveInstitution(school), "counters or listing lost");
    }
}

/// Mirror of BurseStorage.MigrateParams for abi.encode in tests (same field order and types).
struct BurseStorageMigrate {
    address newGuardian;
    address newAgent;
    address newFloat;
    LastKeyState guardianKey;
    LastKeyState childKey;
}
