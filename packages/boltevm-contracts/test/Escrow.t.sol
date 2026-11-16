// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;

import "../contracts/YourweiEscrow.sol";

interface Vm {
    function prank(address) external;
    function deal(address, uint256) external;
    function expectRevert(bytes calldata) external;
}

abstract contract TestBase {
    function assertTrue(bool condition) internal pure {
        require(condition, "Assertion failed: expected true");
    }

    function assertFalse(bool condition) internal pure {
        require(!condition, "Assertion failed: expected false");
    }

    function assertEq(uint256 a, uint256 b) internal pure {
        require(a == b, "Assertion failed: uints not equal");
    }

    function assertEq(address a, address b) internal pure {
        require(a == b, "Assertion failed: addresses not equal");
    }

    function assertEq(bytes32 a, bytes32 b) internal pure {
        require(a == b, "Assertion failed: bytes32 not equal");
    }
}

// Reentrancy attack simulator
contract MaliciousReceiver {
    YourweiEscrow internal escrowContract;
    bytes32 internal targetEscrowId;
    uint256 public attackCount;
    uint256 public blockedReentries;

    constructor(YourweiEscrow _escrowContract) {
        escrowContract = _escrowContract;
    }

    function setTarget(bytes32 _target) external {
        targetEscrowId = _target;
    }

    receive() external payable {
        attackCount++;
        if (attackCount < 3) {
            // Attempt reentrancy attack. It must revert; swallow the revert so the payout itself
            // still succeeds and the test can observe that the reentry was refused.
            try escrowContract.releaseEscrowOnDelivery(targetEscrowId, "carrier_proof") {} catch {
                blockedReentries++;
            }
        }
    }
}

contract EscrowTest is TestBase {
    Vm internal constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    YourweiEscrow internal escrow;
    address internal oracle = address(0x3333333333333333333333333333333333333333);

    address internal merchant = address(0x1111111111111111111111111111111111111111);
    address internal buyer = address(0x2222222222222222222222222222222222222222);

    receive() external payable {}

    function setUp() public {
        escrow = new YourweiEscrow(oracle);
    }

    function testProtocolFeeZeroInvariant() public view {
        assertEq(escrow.PROTOCOL_FEE_BPS(), 0);
    }

    function testCreateAndReleaseNativeEscrow() public {
        bytes32 escrowId = keccak256("esc_order_001");
        uint256 amount = 1 ether;

        YourweiEscrow.Escrow memory rec = escrow.createEscrow{value: amount}(
            escrowId,
            "ord_001",
            merchant,
            buyer,
            address(0),
            amount,
            true,
            86400
        );

        assertEq(rec.amount, amount);
        assertEq(uint256(rec.state), uint256(YourweiEscrow.EscrowState.FUNDED));

        vm.prank(oracle);
        (uint256 payout, uint256 fee) = escrow.releaseEscrowOnDelivery(escrowId, "USPS_TRACKING_123");
        assertEq(payout, amount);
        assertEq(fee, 0);

        YourweiEscrow.Escrow memory postRelease = escrow.getEscrow(escrowId);
        assertEq(uint256(postRelease.state), uint256(YourweiEscrow.EscrowState.RELEASED));
    }

    function testFuzzEscrowZeroFeeInvariant(uint128 fuzzAmount) public {
        if (fuzzAmount == 0) return;
        bytes32 escrowId = keccak256(abi.encodePacked("fuzz_escrow", fuzzAmount));

        // Invariant: fee is always 0, payout is always 100%
        uint256 fee = (uint256(fuzzAmount) * escrow.PROTOCOL_FEE_BPS()) / 10000;
        uint256 payout = uint256(fuzzAmount) - fee;
        assertEq(fee, 0);
        assertEq(payout, uint256(fuzzAmount));
    }

    function testReentrancyProtection() public {
        MaliciousReceiver attacker = new MaliciousReceiver(escrow);
        bytes32 attackEscrowId = keccak256("attack_escrow");
        attacker.setTarget(attackEscrowId);

        escrow.createEscrow{value: 0.5 ether}(
            attackEscrowId,
            "ord_attack",
            address(attacker),
            buyer,
            address(0),
            0.5 ether,
            false,
            86400
        );

        // State changes to RELEASED before transfer, and nonReentrant lock prevents reentrant call
        vm.prank(buyer);
        escrow.releaseEscrowOnDelivery(attackEscrowId, "");
        assertEq(attacker.attackCount(), 1);
        assertEq(attacker.blockedReentries(), 1);
        assertEq(address(attacker).balance, 0.5 ether);
    }

    function _fund(bytes32 id, bool oracleRequired) internal {
        escrow.createEscrow{value: 1 ether}(id, "ord", merchant, buyer, address(0), 1 ether, oracleRequired, 86400);
    }

    function testMerchantCannotSelfRelease() public {
        bytes32 id = keccak256("merchant_self_release");
        _fund(id, true);
        vm.prank(merchant);
        vm.expectRevert(abi.encodeWithSelector(YourweiEscrow.UnauthorizedCaller.selector, merchant));
        escrow.releaseEscrowOnDelivery(id, "fake_tracking");
    }

    function testStrangerCannotReleaseNonOracleEscrow() public {
        bytes32 id = keccak256("stranger_release");
        _fund(id, false);
        vm.prank(address(0xBEEF));
        vm.expectRevert(abi.encodeWithSelector(YourweiEscrow.UnauthorizedCaller.selector, address(0xBEEF)));
        escrow.releaseEscrowOnDelivery(id, "x");
    }

    function testOracleCannotReleaseNonOracleEscrow() public {
        bytes32 id = keccak256("oracle_non_gated");
        _fund(id, false);
        vm.prank(oracle);
        vm.expectRevert(abi.encodeWithSelector(YourweiEscrow.UnauthorizedCaller.selector, oracle));
        escrow.releaseEscrowOnDelivery(id, "proof");
    }

    function testOracleNeedsProof() public {
        bytes32 id = keccak256("oracle_empty_proof");
        _fund(id, true);
        vm.prank(oracle);
        vm.expectRevert(abi.encodeWithSelector(YourweiEscrow.CarrierProofRequired.selector));
        escrow.releaseEscrowOnDelivery(id, "");
    }

    function testBuyerCanConfirmWithoutProof() public {
        bytes32 id = keccak256("buyer_confirms");
        _fund(id, true);
        uint256 before = merchant.balance;
        vm.prank(buyer);
        escrow.releaseEscrowOnDelivery(id, "");
        assertEq(merchant.balance - before, 1 ether);
    }

    function testZeroOracleRejected() public {
        vm.expectRevert(abi.encodeWithSelector(YourweiEscrow.ZeroOracle.selector));
        new YourweiEscrow(address(0));
    }
}
