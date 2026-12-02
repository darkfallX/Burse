// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {BurseFixture} from "./BurseVault.t.sol";
import {BurseVault} from "../../contracts/evm/BurseVault.sol";
import "../../contracts/evm/BurseTypes.sol";
import {VM} from "./Helpers.sol";

/// @notice Drives one vault through random sequences of honest payments, attacks, Q-Day and time,
///         with real ML-DSA-87 signatures (through vm.ffi). The invariant contract below checks the
///         money rules after every call. Calls that revert are expected (fail_on_revert = false):
///         the point is that no sequence of calls ever breaks a rule.
contract BurseHandler is BurseFixture {
    uint256 public initial;
    uint64 public nonce = 1_000;
    uint256 public invoicesPaidInQDay; // must stay 0
    uint256 public attackerSuccesses; // must stay 0
    uint256 public calls;
    uint32[] internal periodsTouched;

    /// Called once by the test's setUp (a warp inside a constructor doesn't apply). Fuzzed again, it reverts.
    function init() external {
        require(initial == 0, "Already set up");
        setUp();
        _setPlaybook();
        initial = token.balanceOf(address(vault));
    }

    // ---------- honest actions ----------

    function paySchool(uint128 amountSeed) external {
        calls++;
        uint128 amount = 1e6 + (amountSeed % 700e6);
        Invoice memory inv = _invoice(school, 0, amount, nonce++);
        bool qday = vault.mode() & MODE_QDAY != 0;
        VM.prank(agent);
        try vault.payInvoice(inv, _invoiceSig(SCHOOL_SEED, inv), bytes32("journal"), _decision(inv, bytes32("journal"))) {
            if (qday) invoicesPaidInQDay++;
            periodsTouched.push(inv.periodIndex);
        } catch {}
    }

    function topUpFloat() external {
        calls++;
        uint32 t = vault.termIndex();
        VM.prank(agent);
        try vault.topUpFloat(t) {} catch {}
    }

    function payPlaybook() external {
        calls++;
        (uint32 p,) = vault.currentPeriod(0);
        try vault.payPlaybook(0, p) { periodsTouched.push(p); } catch {}
    }

    function enterQDay() external {
        calls++;
        VM.prank(agent);
        try vault.enterQDay(3, 0, "") {} catch {}
    }

    function passTime(uint16 daysSeed) external {
        calls++;
        VM.warp(block.timestamp + (uint256(daysSeed) % 60 + 1) * DAY);
    }

    // ---------- attacks: none may ever move money ----------

    /// An invoice from an address that isn't a listed school, signed with its own real key.
    function attackerInvoice(uint128 amountSeed) external {
        calls++;
        Invoice memory inv = _invoice(evil, 0, 1e6 + (amountSeed % 500e6), nonce++);
        VM.prank(agent);
        try vault.payInvoice(inv, _invoiceSig(EVIL_SEED, inv), bytes32("journal"), _decision(inv, bytes32("journal"))) {
            attackerSuccesses++;
        } catch {}
    }

    /// The school's invoice fields, signed with the attacker's key (a forgery).
    function forgedSchoolInvoice(uint128 amountSeed) external {
        calls++;
        Invoice memory inv = _invoice(school, 0, 1e6 + (amountSeed % 500e6), nonce++);
        VM.prank(agent);
        try vault.payInvoice(inv, _invoiceSig(EVIL_SEED, inv), bytes32("journal"), _decision(inv, bytes32("journal"))) {
            attackerSuccesses++;
        } catch {}
    }

    /// Someone other than the agent submits a perfectly valid school invoice.
    function strangerPays(uint128 amountSeed) external {
        calls++;
        Invoice memory inv = _invoice(school, 0, 1e6 + (amountSeed % 500e6), nonce++);
        VM.prank(evil);
        try vault.payInvoice(inv, _invoiceSig(SCHOOL_SEED, inv), bytes32("journal"), _decision(inv, bytes32("journal"))) {
            attackerSuccesses++;
        } catch {}
    }

    /// The attacker, holding the parent's real ML-DSA-87 key, tries to release the trust.
    function stolenParentKeyRelease() external {
        calls++;
        (uint64 dl, bytes memory g) = _guardianSig(PARENT_SEED, parent, "RELEASE", bytes32(0));
        try admin.release(dl, g) { attackerSuccesses++; } catch {}
    }

    // ---------- views for the invariants ----------

    function touched() external view returns (uint32[] memory) {
        return periodsTouched;
    }

    function outflows() external view returns (uint256) {
        return token.balanceOf(schoolPayout) + token.balanceOf(uniPayout) + token.balanceOf(floatAcct) + token.balanceOf(child);
    }

    function vaultBalance() external view returns (uint256) {
        return token.balanceOf(address(vault));
    }

    function evilBalance() external view returns (uint256) {
        return token.balanceOf(evil) + token.balanceOf(parent);
    }

    function theVault() external view returns (BurseVault) {
        return vault;
    }

    function termCap() external pure returns (uint256) {
        return TERM_CAP;
    }

    function agentAddr() external view returns (address) {
        return agent;
    }
}

contract BurseInvariantTest {
    BurseHandler handler;

    function setUp() public {
        handler = new BurseHandler();
        handler.init();
    }

    /// Only the handler is fuzzed (no forge-std here; forge reads this the same way).
    function targetContracts() public view returns (address[] memory t) {
        t = new address[](1);
        t[0] = address(handler);
    }

    /// No money is created or lost: everything that left the vault went to a school, the float or the child.
    function invariant_conservation() public view {
        require(handler.vaultBalance() + handler.outflows() == handler.initial(), "money left to someone else");
    }

    /// The attacker (and the parent, who holds no payout role) never receive anything.
    function invariant_attackerGetsNothing() public view {
        require(handler.evilBalance() == 0 && handler.attackerSuccesses() == 0, "an attack moved money");
    }

    /// No period's spending ever goes over its cap (invoices and Playbook payments together).
    function invariant_capsHold() public view {
        uint32[] memory ps = handler.touched();
        BurseVault v = handler.theVault();
        for (uint256 i; i < ps.length; ++i) require(v.spentOf(0, ps[i]) <= handler.termCap(), "over the period cap");
    }

    /// Once Q-Day mode starts, no invoice is ever paid again; only the Playbook pays.
    function invariant_noInvoicesInQDay() public view {
        require(handler.invoicesPaidInQDay() == 0, "an invoice paid in Q-Day mode");
    }

    /// The agent never changes to anyone else.
    function invariant_agentFixed() public view {
        address a = handler.theVault().agent();
        require(a == handler.agentAddr() || a == address(0), "agent changed");
    }
}
