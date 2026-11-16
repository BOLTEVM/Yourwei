// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;

import "../contracts/YourweiStoreRegistry.sol";

/// @dev The handful of Foundry cheatcodes these tests use (forge-std is not vendored in this package).
interface IRegistryVm {
    function prank(address sender) external;
    function warp(uint256 timestamp) external;
    function chainId(uint256 newChainId) external;
    function etch(address target, bytes calldata code) external;
    function addr(uint256 privateKey) external pure returns (address);
    function sign(uint256 privateKey, bytes32 digest) external pure returns (uint8 v, bytes32 r, bytes32 s);
    function expectRevert(bytes calldata revertData) external;
}

abstract contract RegistryTestBase {
    IRegistryVm internal constant vm = IRegistryVm(address(uint160(uint256(keccak256("hevm cheat code")))));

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

    function assertEq(string memory a, string memory b) internal pure {
        require(keccak256(bytes(a)) == keccak256(bytes(b)), "Assertion failed: strings not equal");
    }
}

contract StoreRegistryTest is RegistryTestBase {
    YourweiStoreRegistry internal registry;

    uint256 internal constant MERCHANT_PK = 0xA11CE;
    uint256 internal constant OTHER_PK = 0xB0B;
    uint256 internal constant SECP256K1_N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;
    string internal constant CID = "QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG";

    address internal merchant;
    address internal otherMerchant;
    address internal relayer = address(0xBEEF);
    address internal squatter = address(0xBAD);

    function setUp() public {
        registry = new YourweiStoreRegistry();
        merchant = vm.addr(MERCHANT_PK);
        otherMerchant = vm.addr(OTHER_PK);
        vm.warp(1_700_000_000);
    }

    // ------------------------------------------------------------------
    // helpers
    // ------------------------------------------------------------------

    function _claim(string memory domain, uint256 nonce, uint256 deadline)
        internal
        view
        returns (YourweiStoreRegistry.DomainClaim memory)
    {
        return YourweiStoreRegistry.DomainClaim({
            domain: domain,
            storeId: "store_1",
            merchant: merchant,
            ipfsManifestHash: CID,
            nonce: nonce,
            deadline: deadline
        });
    }

    function _sig(uint256 pk, bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        return abi.encodePacked(r, s, v);
    }

    function _signClaim(uint256 pk, YourweiStoreRegistry.DomainClaim memory c) internal view returns (bytes memory) {
        return _sig(pk, registry.hashDomainClaim(c));
    }

    function _registerAsMerchant(string memory domain) internal {
        vm.prank(merchant);
        registry.registerStore(merchant, domain, CID);
    }

    // ------------------------------------------------------------------
    // direct owner path
    // ------------------------------------------------------------------

    function testRegisterStoreDirectByOwner() public {
        vm.prank(merchant);
        YourweiStoreRegistry.StoreMetadata memory store = registry.registerStore(merchant, "pottery.eth", CID);

        assertEq(store.merchantAddress, merchant);
        assertEq(store.domain, "pottery.eth");
        assertEq(store.ipfsManifestHash, CID);
        assertTrue(store.isActive);
        assertEq(store.registeredAt, 1_700_000_000);

        YourweiStoreRegistry.StoreMetadata memory retrieved = registry.getStore("pottery.eth");
        assertEq(retrieved.merchantAddress, merchant);
        // direct path does not touch the signature nonce
        assertEq(registry.nonces(merchant), 0);
    }

    function testGetStoreUnknownReturnsEmpty() public view {
        YourweiStoreRegistry.StoreMetadata memory s = registry.getStore("nobody.eth");
        assertEq(s.merchantAddress, address(0));
        assertFalse(s.isActive);
    }

    function testUpdateStoreManifestByOwner() public {
        _registerAsMerchant("leather.eth");
        vm.prank(merchant);
        YourweiStoreRegistry.StoreMetadata memory updated = registry.updateStore(merchant, "leather.eth", "hash_v2");
        assertEq(updated.ipfsManifestHash, "hash_v2");
        assertEq(registry.getStore("leather.eth").ipfsManifestHash, "hash_v2");
    }

    function testToggleStoreActiveByOwner() public {
        _registerAsMerchant("temp.eth");
        vm.prank(merchant);
        registry.setStoreActive(merchant, "temp.eth", false);
        assertFalse(registry.getStore("temp.eth").isActive);
    }

    function testMerchantStoresList() public {
        _registerAsMerchant("shop1.eth");
        _registerAsMerchant("shop2.eth");
        string[] memory stores = registry.getMerchantStores(merchant);
        assertEq(stores.length, 2);
        assertEq(stores[0], "shop1.eth");
        assertEq(stores[1], "shop2.eth");
    }

    function test_RevertWhen_DuplicateDomain() public {
        _registerAsMerchant("unique.eth");
        vm.prank(otherMerchant);
        vm.expectRevert(abi.encodeWithSelector(YourweiStoreRegistry.DomainAlreadyRegistered.selector, "unique.eth"));
        registry.registerStore(otherMerchant, "unique.eth", CID);
    }

    function test_RevertWhen_EmptyManifest() public {
        vm.prank(merchant);
        vm.expectRevert(abi.encodeWithSelector(YourweiStoreRegistry.EmptyManifestHash.selector));
        registry.registerStore(merchant, "empty.eth", "");
    }

    // ------------------------------------------------------------------
    // squatting / impersonation
    // ------------------------------------------------------------------

    function test_RevertWhen_SquatterRegistersForSomeoneElse() public {
        vm.prank(squatter);
        vm.expectRevert(
            abi.encodeWithSelector(YourweiStoreRegistry.UnauthorizedStoreAccess.selector, squatter, merchant)
        );
        registry.registerStore(merchant, "victim.com", CID);
        assertEq(registry.getStore("victim.com").merchantAddress, address(0));
    }

    function test_RevertWhen_ZeroMerchantDirect() public {
        vm.expectRevert(abi.encodeWithSelector(YourweiStoreRegistry.ZeroMerchant.selector));
        registry.registerStore(address(0), "zero.eth", CID);
    }

    function test_RevertWhen_UpdateByNonOwner() public {
        _registerAsMerchant("luxury.eth");

        // attacker names the real owner as merchant: caller check fails
        vm.prank(squatter);
        vm.expectRevert(
            abi.encodeWithSelector(YourweiStoreRegistry.UnauthorizedStoreAccess.selector, squatter, merchant)
        );
        registry.updateStore(merchant, "luxury.eth", "malicious");

        // attacker names itself as merchant: ownership check fails
        vm.prank(squatter);
        vm.expectRevert(
            abi.encodeWithSelector(YourweiStoreRegistry.UnauthorizedStoreAccess.selector, squatter, merchant)
        );
        registry.updateStore(squatter, "luxury.eth", "malicious");

        assertEq(registry.getStore("luxury.eth").ipfsManifestHash, CID);
    }

    function test_RevertWhen_StatusToggleByNonOwner() public {
        _registerAsMerchant("status.eth");
        vm.prank(squatter);
        vm.expectRevert(
            abi.encodeWithSelector(YourweiStoreRegistry.UnauthorizedStoreAccess.selector, squatter, merchant)
        );
        registry.setStoreActive(merchant, "status.eth", false);

        vm.prank(squatter);
        vm.expectRevert(
            abi.encodeWithSelector(YourweiStoreRegistry.UnauthorizedStoreAccess.selector, squatter, merchant)
        );
        registry.setStoreActive(squatter, "status.eth", false);
        assertTrue(registry.getStore("status.eth").isActive);
    }

    // ------------------------------------------------------------------
    // domain normalisation
    // ------------------------------------------------------------------

    function _expectInvalidDomain(string memory domain) internal {
        vm.prank(merchant);
        vm.expectRevert(abi.encodeWithSelector(YourweiStoreRegistry.InvalidDomainFormat.selector, domain));
        registry.registerStore(merchant, domain, CID);
    }

    function test_RevertWhen_InvalidDomainFormat() public {
        _expectInvalidDomain("invalid");
        _expectInvalidDomain("ab");
        _expectInvalidDomain("A.com");
        _expectInvalidDomain("Shop.Eth");
        _expectInvalidDomain(".abc.com");
        _expectInvalidDomain("abc.com.");
        _expectInvalidDomain("abc..com");
        _expectInvalidDomain("-abc.com");
        _expectInvalidDomain("abc-.com");
        _expectInvalidDomain("ab c.com");
        _expectInvalidDomain("ab_c.com");
        _expectInvalidDomain(unicode"café.com");
    }

    function testCaseVariantsCannotBothRegister() public {
        _registerAsMerchant("a.com");
        _expectInvalidDomain("A.com");
        _registerAsMerchant("xn--caf-dma.com"); // punycode is fine
        _registerAsMerchant("my-shop.co.uk");
    }

    // ------------------------------------------------------------------
    // signed relay path
    // ------------------------------------------------------------------

    function testRegisterWithSigViaRelayer() public {
        YourweiStoreRegistry.DomainClaim memory c = _claim("artisan.com", 0, block.timestamp + 1 hours);
        bytes memory sig = _signClaim(MERCHANT_PK, c);

        vm.prank(relayer);
        YourweiStoreRegistry.StoreMetadata memory s = registry.registerStoreWithSig(c, sig);

        assertEq(s.merchantAddress, merchant);
        assertEq(registry.getStore("artisan.com").merchantAddress, merchant);
        assertEq(registry.nonces(merchant), 1);
    }

    function test_RevertWhen_WrongSigner() public {
        YourweiStoreRegistry.DomainClaim memory c = _claim("artisan.com", 0, block.timestamp + 1 hours);
        bytes memory sig = _signClaim(OTHER_PK, c);

        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(YourweiStoreRegistry.InvalidSigner.selector, otherMerchant, merchant));
        registry.registerStoreWithSig(c, sig);
    }

    function test_RevertWhen_SquatterSignsForSomeoneElse() public {
        // the squatter signs a claim naming the victim as merchant with its own key
        YourweiStoreRegistry.DomainClaim memory c = _claim("victim.com", 0, block.timestamp + 1 hours);
        bytes memory sig = _signClaim(OTHER_PK, c);
        vm.prank(vm.addr(OTHER_PK));
        vm.expectRevert(abi.encodeWithSelector(YourweiStoreRegistry.InvalidSigner.selector, otherMerchant, merchant));
        registry.registerStoreWithSig(c, sig);
    }

    function test_RevertWhen_TamperedClaim() public {
        YourweiStoreRegistry.DomainClaim memory c = _claim("artisan.com", 0, block.timestamp + 1 hours);
        bytes memory sig = _signClaim(MERCHANT_PK, c);
        c.domain = "evil.com";
        // recovers some unrelated address; its value is irrelevant, so only the selector is matched
        assertTrue(_registerRevertSelector(c, sig) == YourweiStoreRegistry.InvalidSigner.selector);
        assertEq(registry.getStore("evil.com").merchantAddress, address(0));
    }

    /// @dev Calls registerStoreWithSig expecting a revert and returns the custom error selector.
    function _registerRevertSelector(YourweiStoreRegistry.DomainClaim memory c, bytes memory sig)
        internal
        returns (bytes4 sel)
    {
        try registry.registerStoreWithSig(c, sig) {
            revert("expected revert");
        } catch (bytes memory err) {
            require(err.length >= 4, "no selector");
            assembly {
                sel := mload(add(err, 0x20))
            }
        }
    }

    function test_RevertWhen_ReplayedNonce() public {
        YourweiStoreRegistry.DomainClaim memory c = _claim("artisan.com", 0, block.timestamp + 1 hours);
        bytes memory sig = _signClaim(MERCHANT_PK, c);
        vm.prank(relayer);
        registry.registerStoreWithSig(c, sig);

        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(YourweiStoreRegistry.InvalidNonce.selector, merchant, 1, 0));
        registry.registerStoreWithSig(c, sig);
    }

    function test_RevertWhen_ReplayedUpdateSignature() public {
        _registerAsMerchant("replay.eth");
        YourweiStoreRegistry.StoreUpdate memory u = YourweiStoreRegistry.StoreUpdate({
            domain: "replay.eth",
            merchant: merchant,
            ipfsManifestHash: "v2",
            nonce: 0,
            deadline: block.timestamp + 1 hours
        });
        bytes memory sig = _sig(MERCHANT_PK, registry.hashStoreUpdate(u));
        vm.prank(relayer);
        registry.updateStoreWithSig(u, sig);
        assertEq(registry.getStore("replay.eth").ipfsManifestHash, "v2");

        // merchant moves on to v3 directly; the old v2 signature cannot roll it back
        vm.prank(merchant);
        registry.updateStore(merchant, "replay.eth", "v3");
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(YourweiStoreRegistry.InvalidNonce.selector, merchant, 1, 0));
        registry.updateStoreWithSig(u, sig);
        assertEq(registry.getStore("replay.eth").ipfsManifestHash, "v3");
    }

    function test_RevertWhen_FutureNonce() public {
        YourweiStoreRegistry.DomainClaim memory c = _claim("artisan.com", 5, block.timestamp + 1 hours);
        bytes memory sig = _signClaim(MERCHANT_PK, c);
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(YourweiStoreRegistry.InvalidNonce.selector, merchant, 0, 5));
        registry.registerStoreWithSig(c, sig);
    }

    function test_RevertWhen_ExpiredDeadline() public {
        uint256 deadline = block.timestamp + 1 hours;
        YourweiStoreRegistry.DomainClaim memory c = _claim("artisan.com", 0, deadline);
        bytes memory sig = _signClaim(MERCHANT_PK, c);
        vm.warp(deadline + 1);
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(YourweiStoreRegistry.SignatureExpired.selector, deadline, deadline + 1));
        registry.registerStoreWithSig(c, sig);
    }

    function testDeadlineIsInclusive() public {
        uint256 deadline = block.timestamp + 1 hours;
        YourweiStoreRegistry.DomainClaim memory c = _claim("artisan.com", 0, deadline);
        bytes memory sig = _signClaim(MERCHANT_PK, c);
        vm.warp(deadline);
        vm.prank(relayer);
        registry.registerStoreWithSig(c, sig);
    }

    function test_RevertWhen_MalleableHighS() public {
        YourweiStoreRegistry.DomainClaim memory c = _claim("artisan.com", 0, block.timestamp + 1 hours);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(MERCHANT_PK, registry.hashDomainClaim(c));
        // (r, n - s, flipped v) recovers the same signer via raw ecrecover but must be rejected
        bytes32 highS = bytes32(SECP256K1_N - uint256(s));
        uint8 flippedV = v == 27 ? 28 : 27;
        assertEq(ecrecover(registry.hashDomainClaim(c), flippedV, r, highS), merchant);

        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(YourweiStoreRegistry.InvalidSignature.selector));
        registry.registerStoreWithSig(c, abi.encodePacked(r, highS, flippedV));
    }

    function test_RevertWhen_NonCanonicalV() public {
        YourweiStoreRegistry.DomainClaim memory c = _claim("artisan.com", 0, block.timestamp + 1 hours);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(MERCHANT_PK, registry.hashDomainClaim(c));
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(YourweiStoreRegistry.InvalidSignature.selector));
        registry.registerStoreWithSig(c, abi.encodePacked(r, s, uint8(v - 27)));
    }

    function test_RevertWhen_BadSignatureLength() public {
        YourweiStoreRegistry.DomainClaim memory c = _claim("artisan.com", 0, block.timestamp + 1 hours);
        bytes memory sig = _signClaim(MERCHANT_PK, c);
        bytes memory short = new bytes(64);
        for (uint256 i = 0; i < 64; i++) short[i] = sig[i];
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(YourweiStoreRegistry.InvalidSignature.selector));
        registry.registerStoreWithSig(c, short);
    }

    function test_RevertWhen_ZeroMerchantSigned() public {
        YourweiStoreRegistry.DomainClaim memory c = _claim("artisan.com", 0, block.timestamp + 1 hours);
        c.merchant = address(0);
        // garbage signature whose ecrecover would return address(0)
        bytes memory sig = abi.encodePacked(bytes32(uint256(1)), bytes32(uint256(1)), uint8(27));
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(YourweiStoreRegistry.ZeroMerchant.selector));
        registry.registerStoreWithSig(c, sig);
    }

    function test_RevertWhen_SignatureFromOtherChain() public {
        YourweiStoreRegistry.DomainClaim memory c = _claim("artisan.com", 0, block.timestamp + 1 hours);
        bytes memory sig = _signClaim(MERCHANT_PK, c);
        vm.chainId(999);
        assertTrue(_registerRevertSelector(c, sig) == YourweiStoreRegistry.InvalidSigner.selector);
    }

    function testCancelNonceInvalidatesOutstandingSignature() public {
        YourweiStoreRegistry.DomainClaim memory c = _claim("artisan.com", 0, block.timestamp + 1 hours);
        bytes memory sig = _signClaim(MERCHANT_PK, c);
        vm.prank(merchant);
        registry.cancelNonce();
        assertEq(registry.nonces(merchant), 1);
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(YourweiStoreRegistry.InvalidNonce.selector, merchant, 1, 0));
        registry.registerStoreWithSig(c, sig);
    }

    function testSignedStatusToggle() public {
        _registerAsMerchant("toggle.eth");
        YourweiStoreRegistry.StoreStatus memory st = YourweiStoreRegistry.StoreStatus({
            domain: "toggle.eth",
            merchant: merchant,
            isActive: false,
            nonce: 0,
            deadline: block.timestamp + 1 hours
        });
        vm.prank(relayer);
        registry.setStoreActiveWithSig(st, _sig(MERCHANT_PK, registry.hashStoreStatus(st)));
        assertFalse(registry.getStore("toggle.eth").isActive);
        assertEq(registry.nonces(merchant), 1);
    }

    function test_RevertWhen_SignedUpdateByNonOwner() public {
        _registerAsMerchant("owned.eth");
        // other merchant validly signs an update for a store it does not own
        YourweiStoreRegistry.StoreUpdate memory u = YourweiStoreRegistry.StoreUpdate({
            domain: "owned.eth",
            merchant: otherMerchant,
            ipfsManifestHash: "hijack",
            nonce: 0,
            deadline: block.timestamp + 1 hours
        });
        bytes memory sig = _sig(OTHER_PK, registry.hashStoreUpdate(u));
        vm.prank(relayer);
        vm.expectRevert(
            abi.encodeWithSelector(YourweiStoreRegistry.UnauthorizedStoreAccess.selector, otherMerchant, merchant)
        );
        registry.updateStoreWithSig(u, sig);
    }

    function testTypehashesMatchSpec() public view {
        assertEq(
            registry.DOMAIN_CLAIM_TYPEHASH(),
            keccak256(
                "DomainClaim(string domain,string storeId,address merchant,string ipfsManifestHash,uint256 nonce,uint256 deadline)"
            )
        );
        assertEq(
            registry.DOMAIN_SEPARATOR(),
            keccak256(
                abi.encode(
                    keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                    keccak256("YourweiStoreRegistry"),
                    keccak256("1"),
                    block.chainid,
                    address(registry)
                )
            )
        );
    }

    // ------------------------------------------------------------------
    // TypeScript (viem) interoperability
    // ------------------------------------------------------------------

    /**
     * The digest and signature below were produced by packages/domain-manager/src/boltevm_sync.ts
     * (hashDomainClaim / account.signTypedData(domainClaimTypedData(...))) with viem for:
     *   key 0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d
     *   chainId 1337, registry 0x2222222222222222222222222222222222222222
     *   claim { domain: "artisan.com", storeId: "s1", merchant: 0x7099...79C8, ipfsManifestHash: CID,
     *           nonce: 0, deadline: 2000000000 }
     * The same constants are asserted in packages/domain-manager/test/domain_manager.test.ts.
     */
    function testViemSignatureIsAcceptedOnChain() public {
        address fixedRegistry = 0x2222222222222222222222222222222222222222;
        vm.etch(fixedRegistry, address(registry).code);
        vm.chainId(1337);
        YourweiStoreRegistry r = YourweiStoreRegistry(fixedRegistry);

        address tsMerchant = 0x70997970C51812dc3A010C7d01b50e0d17dc79C8;
        YourweiStoreRegistry.DomainClaim memory c = YourweiStoreRegistry.DomainClaim({
            domain: "artisan.com",
            storeId: "s1",
            merchant: tsMerchant,
            ipfsManifestHash: CID,
            nonce: 0,
            deadline: 2_000_000_000
        });

        assertEq(r.hashDomainClaim(c), 0x9107e6881c3f737c165f0f0ed8d87471312d4470ecfe195c7d3cf02eabf4c83c);

        bytes memory viemSig =
            hex"96f894060f321b134254cab34bf0928978614c075b1cf9208b735576131bb4c479005db0641ada6382ec2891eafd26acca251eb0d2c0386bfef6ac9eeb3f2c7f1c";
        vm.prank(relayer);
        YourweiStoreRegistry.StoreMetadata memory s = r.registerStoreWithSig(c, viemSig);
        assertEq(s.merchantAddress, tsMerchant);
        assertEq(r.nonces(tsMerchant), 1);
    }
}
