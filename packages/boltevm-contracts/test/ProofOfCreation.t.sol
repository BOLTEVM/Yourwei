// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;

import "../contracts/YourweiProofOfCreation.sol";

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

contract ProofOfCreationTest is TestBase {
    YourweiProofOfCreation internal proofContract;

    address internal creator = address(0x1111111111111111111111111111111111111111);

    function setUp() public {
        proofContract = new YourweiProofOfCreation();
    }

    function testAnchorCreation() public {
        bytes32 contentHash = keccak256("media_content_001");
        bytes32 dHash = bytes32(uint256(0x0102030405060708));

        YourweiProofOfCreation.CreationProof memory proof = proofContract.anchorCreation(
            creator,
            contentHash,
            dHash,
            "ipfs://bafybeicreator"
        );

        assertEq(proof.contentHash, contentHash);
        assertEq(proof.perceptualDHash, dHash);
        assertEq(proof.creator, creator);
        assertTrue(proof.timestamp > 0);
    }

    function testVerifyPriorArt() public {
        bytes32 contentHash = keccak256("ceramic_vase_cloaked");
        bytes32 dHash = bytes32(uint256(0xA1B2C3D4));

        YourweiProofOfCreation.CreationProof memory proof = proofContract.anchorCreation(
            creator,
            contentHash,
            dHash,
            "ipfs://ceramic"
        );

        // Claimed time after creation -> true
        assertTrue(proofContract.verifyPriorArt(contentHash, proof.timestamp + 100));
        // Claimed time at creation -> true
        assertTrue(proofContract.verifyPriorArt(contentHash, proof.timestamp));
        // Claimed time before creation -> false
        if (proof.timestamp > 1) {
            assertFalse(proofContract.verifyPriorArt(contentHash, proof.timestamp - 1));
        }
    }

    // `testFail*` was removed in Foundry 1.x; assert the revert explicitly instead.
    function test_RevertWhen_DuplicateAnchor() public {
        bytes32 contentHash = keccak256("unique_content");
        bytes32 dHash = bytes32(0);

        proofContract.anchorCreation(creator, contentHash, dHash, "ipfs://v1");
        // Should revert because proof for contentHash already exists
        try proofContract.anchorCreation(creator, contentHash, dHash, "ipfs://v2") {
            revert("expected duplicate anchor to revert");
        } catch {}
    }
}
