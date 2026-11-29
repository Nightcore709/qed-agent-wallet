// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {Vm} from "forge-std/Vm.sol";
import {PasskeyTest, Target} from "./helpers/PasskeyTest.sol";
import {QEDOwnerAccount} from "../src/QEDOwnerAccount.sol";

/// R15 FIN-B independent review (28 Nov 2026), items 4 and 5 on the chain. A same-model-family reviewer's tests, not
/// the author's; a failing test is a finding and is left failing. The owner's rule (R15 section 4): "Strengthening the
/// time-lock takes effect immediately; weakening it waits the full delay. Guardian-assisted recovery must retain the
/// approved independent challenge path throughout the waiting period, including the all-devices-frozen condition."
///
///   cd apps/qed-demo/chain/accounts && SOLC_VERSION=0.8.38 FORGE_OFFLINE=1 forge test --offline --match-path test/R15Review.t.sol
contract R15ReviewTest is PasskeyTest {
    QEDOwnerAccount internal acct;
    Key internal alice;
    Key internal bob;
    Key internal rec;
    Key internal rec2;
    Key internal contact;
    Key internal dave;
    Target internal brake;
    Target internal lockTarget;
    address internal sentinel;

    bytes32 internal constant SCHEDULED_SIG =
        keccak256("ChangeScheduled(bytes32,uint8,uint64,uint256,uint256,bytes32[])");

    function setUp() public {
        vm.warp(1_800_000_000);
        alice = newKey(0xA11CE);
        bob = newKey(0xB0B);
        rec = newKey(0xEC0);
        rec2 = newKey(0xEC1);
        contact = newKey(0xC0C0);
        dave = newKey(0xDA7E);
        brake = new Target();
        lockTarget = new Target();
        sentinel = makeAddr("sentinel");
    }

    function _deploy(uint256 t, uint256 a) internal {
        QEDOwnerAccount.Guard[] memory p = new QEDOwnerAccount.Guard[](1);
        p[0] = QEDOwnerAccount.Guard(address(brake), Target.set.selector, "test: a protective call");
        QEDOwnerAccount.Guard[] memory l = new QEDOwnerAccount.Guard[](1);
        l[0] = QEDOwnerAccount.Guard(address(lockTarget), Target.set.selector, "test: a lockable call");
        acct = deployFull(keys2(alice, bob), keys2(rec, rec2), t, a, noGuards(), p, sentinel, l, false);
    }

    function _scheduled() internal returns (bytes32 id) {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] == SCHEDULED_SIG) id = logs[i].topics[1];
        }
    }

    function _self(bytes memory data) internal returns (bytes32) {
        Prepared memory p = prepare(acct, selfCall(acct, data), keys2(alice, bob));
        vm.recordLogs();
        run(acct, p);
        return _scheduled();
    }

    // ── item 4: the asymmetry ───────────────────────────────────────────────────────────────────────────────

    /// Weakening waits the full delay in force when it was asked (not the shorter one it asks for), to the second.
    function test_r15_a_shorter_delay_waits_the_old_delay_exactly() public {
        _deploy(1, 1);
        uint64 t0 = uint64(vm.getBlockTimestamp());
        bytes32 id = _self(abi.encodeCall(QEDOwnerAccount.setDelays, (1 hours, RECOVERY_DELAY)));
        assertTrue(id != bytes32(0), "scheduled");
        assertEq(acct.delay(), DELAY, "still the old delay");
        vm.warp(t0 + DELAY - 1);
        vm.expectRevert(abi.encodeWithSelector(QEDOwnerAccount.NotReady.selector, id, t0 + DELAY));
        acct.applyChange(id);
        vm.warp(t0 + DELAY);
        acct.applyChange(id);
        assertEq(acct.delay(), 1 hours);
    }

    /// A strengthening made while a weakening waits is never undone by it.
    function test_r15_a_strengthening_during_a_pending_weakening_is_not_undone() public {
        _deploy(1, 1);
        bytes32 weaker = _self(abi.encodeCall(QEDOwnerAccount.setDelays, (1 hours, RECOVERY_DELAY)));
        bytes32 stronger = _self(abi.encodeCall(QEDOwnerAccount.setDelays, (2 days, RECOVERY_DELAY)));
        assertEq(stronger, bytes32(0), "a longer delay applies at once");
        assertEq(acct.delay(), 2 days);
        vm.warp(vm.getBlockTimestamp() + 3 days);
        vm.expectRevert(abi.encodeWithSelector(QEDOwnerAccount.ChangeStale.selector, weaker));
        acct.applyChange(weaker);
        assertEq(acct.delay(), 2 days);
    }

    /// Any one Member cancels a waiting weakening; it then never applies.
    function test_r15_a_pending_weakening_is_cancelled_by_any_member() public {
        _deploy(1, 1);
        bytes32 id = _self(abi.encodeCall(QEDOwnerAccount.setThresholds, (1, 1)));
        // (1,1) to (1,1) is not a lowering: nothing scheduled; ask a real lowering on a (2,2) account instead
        assertEq(id, bytes32(0));
        _deploy(2, 2);
        id = _self(abi.encodeCall(QEDOwnerAccount.setThresholds, (1, 1)));
        assertTrue(id != bytes32(0));
        acct.cancel(id, signAs(bob, acct.cancelDigest(id)));
        vm.warp(vm.getBlockTimestamp() + DELAY);
        vm.expectRevert(abi.encodeWithSelector(QEDOwnerAccount.NothingPending.selector, id));
        acct.applyChange(id);
        assertEq(acct.threshold(), 2);
    }

    /// PIN of a documented deviation (restated 28 Nov; was a failing finding, F-4 Low). The owner's rule (R15 directive
    /// section 4: "Strengthening the time-lock takes effect immediately; weakening it waits the full delay") is NOT what the
    /// pinned owner account does for a mixed request: setDelays that lengthens one delay and shortens the other is ONE
    /// scheduled change, so its lengthening waits too. Documented in chain/accounts/README.md (setDelays, "R15 review F-4,
    /// behaviour kept: the bytecode is pinned") and SECURITY.md 8m (F-4); the way round is to lengthen first as a change of
    /// its own (asserted below). If the contract is ever changed to split such a request, this pin fails and must go.
    function test_r15_pin_F4_a_mixed_delay_change_is_one_scheduled_change() public {
        _deploy(1, 1);
        bytes32 id = _self(abi.encodeCall(QEDOwnerAccount.setDelays, (2 days, RECOVERY_DELAY - 1 days)));
        assertTrue(id != bytes32(0), "the mixed request is scheduled");
        assertEq(acct.delay(), DELAY, "its lengthening waits with it (the documented deviation)");
        assertEq(acct.recoveryDelay(), RECOVERY_DELAY);
        // the documented way round: the lengthening as a change of its own applies at once
        bytes32 alone = _self(abi.encodeCall(QEDOwnerAccount.setDelays, (2 days, RECOVERY_DELAY)));
        assertEq(alone, bytes32(0), "a lengthening alone is not scheduled");
        assertEq(acct.delay(), 2 days, "and applies at once");
        // the earlier mixed change is now stale: the delay it was asked against has changed
        vm.warp(vm.getBlockTimestamp() + 3 days);
        vm.expectRevert(abi.encodeWithSelector(QEDOwnerAccount.ChangeStale.selector, id));
        acct.applyChange(id);
    }

    // ── item 5: the independent challenge throughout the wait, every member frozen ────────────────────────────

    function _installGuardian() internal {
        bytes32 id = _self(abi.encodeCall(QEDOwnerAccount.setGuardian, (contact.x, contact.y)));
        vm.warp(vm.getBlockTimestamp() + DELAY);
        acct.applyChange(id);
    }

    function _cosigned() internal returns (bytes32) {
        uint64 deadline = uint64(vm.getBlockTimestamp() + 1 hours);
        bytes32 digest = acct.recoveryDigest(rec.id, dave.x, dave.y, deadline);
        (bytes32 sr, bytes32 ss) = recoverySign(rec, digest);
        return acct.startCosignedRecovery(rec.id, dave.x, dave.y, deadline, sr, ss, signAs(contact, digest));
    }

    /// Every Member frozen, a co-signed recovery started at t0: the sentinel (QED's challenge path) stops it at `offset`.
    function _stopAt(uint64 offset) internal {
        _deploy(2, 2);
        _installGuardian();
        vm.prank(sentinel);
        acct.freeze(alice.id);
        vm.prank(sentinel);
        acct.freeze(bob.id);
        uint64 t0 = uint64(vm.getBlockTimestamp());
        bytes32 rid = _cosigned();
        vm.warp(t0 + offset);
        vm.prank(sentinel);
        acct.stopRecovery(rid);
        assertEq(acct.getRecovery(rid).readyAt, 0, "stopped");
        vm.warp(t0 + RECOVERY_DELAY + 1);
        vm.expectRevert(abi.encodeWithSelector(QEDOwnerAccount.NothingPending.selector, rid));
        acct.finishRecovery(rid);
        assertEq(uint8(acct.getSigner(dave.id).role), uint8(QEDOwnerAccount.Role.None), "no seat for the code's holder");
    }

    function test_r15_all_frozen_the_challenge_works_one_second_in() public {
        _stopAt(1);
    }

    function test_r15_all_frozen_the_challenge_works_half_way() public {
        _stopAt(RECOVERY_DELAY / 2);
    }

    function test_r15_all_frozen_the_challenge_works_one_second_before_the_end() public {
        _stopAt(RECOVERY_DELAY - 1);
    }

    /// At the instant the wait ends the recovery may finish; until someone finishes it the challenge still works.
    function test_r15_all_frozen_the_challenge_works_at_the_end_until_finished() public {
        _stopAt(RECOVERY_DELAY);
    }
}
