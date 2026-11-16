// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;

import "./utils/EIP712.sol";
import "./utils/ECDSA.sol";

/**
 * @title YourweiStoreRegistry
 * @notice Sovereign merchant store registration mapping wallet addresses to domains and IPFS manifests.
 *
 * Every state-changing call is authorised by the merchant it acts for, either
 *   - directly: msg.sender == merchant (registerStore / updateStore / setStoreActive), or
 *   - relayed: an EIP-712 signature by the merchant (registerStoreWithSig / updateStoreWithSig /
 *     setStoreActiveWithSig), with a per-merchant sequential nonce and a deadline.
 *
 * EIP-712 domain: name "YourweiStoreRegistry", version "1", chainId, verifyingContract.
 * The DomainClaim type is byte-for-byte the one built by packages/domain-manager/src/boltevm_sync.ts.
 *
 * Domains must already be normalised off-chain (lowercase ASCII / punycode). The contract enforces the
 * LDH charset [a-z0-9-.] so "A.com" and "a.com" cannot both be registered.
 */
contract YourweiStoreRegistry is EIP712 {
    struct StoreMetadata {
        address merchantAddress;
        string domain;
        string ipfsManifestHash;
        bool isActive;
        uint256 registeredAt;
    }

    /// @notice Signed registration. Field order matches the EIP-712 type below.
    struct DomainClaim {
        string domain;
        string storeId;
        address merchant;
        string ipfsManifestHash;
        uint256 nonce;
        uint256 deadline;
    }

    /// @notice Signed manifest update for a store the merchant already owns.
    struct StoreUpdate {
        string domain;
        address merchant;
        string ipfsManifestHash;
        uint256 nonce;
        uint256 deadline;
    }

    /// @notice Signed active/inactive toggle for a store the merchant already owns.
    struct StoreStatus {
        string domain;
        address merchant;
        bool isActive;
        uint256 nonce;
        uint256 deadline;
    }

    bytes32 public constant DOMAIN_CLAIM_TYPEHASH = keccak256(
        "DomainClaim(string domain,string storeId,address merchant,string ipfsManifestHash,uint256 nonce,uint256 deadline)"
    );
    bytes32 public constant STORE_UPDATE_TYPEHASH = keccak256(
        "StoreUpdate(string domain,address merchant,string ipfsManifestHash,uint256 nonce,uint256 deadline)"
    );
    bytes32 public constant STORE_STATUS_TYPEHASH = keccak256(
        "StoreStatus(string domain,address merchant,bool isActive,uint256 nonce,uint256 deadline)"
    );

    uint256 private constant MAX_DOMAIN_LENGTH = 253;

    // Mapping from domain name to StoreMetadata
    mapping(string => StoreMetadata) private _storesByDomain;

    // Mapping from merchant wallet to array of domains owned
    mapping(address => string[]) private _merchantStores;

    // Track if domain is registered
    mapping(string => bool) private _isDomainRegistered;

    /// @notice Next valid signature nonce per merchant. Shared by all signed actions.
    mapping(address => uint256) public nonces;

    // Events
    event StoreRegistered(address indexed merchant, string domain, string ipfsManifestHash, uint256 registeredAt);
    event StoreUpdated(address indexed merchant, string domain, string ipfsManifestHash);
    event StoreStatusChanged(address indexed merchant, string domain, bool isActive);
    /// @notice Emitted alongside StoreRegistered when the registration came through a relayed signature.
    event DomainClaimRelayed(address indexed merchant, address indexed relayer, string domain, string storeId, uint256 nonce);
    event NonceUsed(address indexed merchant, uint256 nonce);

    // Errors
    error DomainAlreadyRegistered(string domain);
    error InvalidDomainFormat(string domain);
    error StoreNotFound(string domain);
    error UnauthorizedStoreAccess(address caller, address owner);
    error ZeroMerchant();
    error EmptyManifestHash();
    error SignatureExpired(uint256 deadline, uint256 timestamp);
    error InvalidNonce(address merchant, uint256 expected, uint256 provided);
    error InvalidSignature();
    error InvalidSigner(address recovered, address merchant);

    constructor() EIP712("YourweiStoreRegistry", "1") {}

    // ---------------------------------------------------------------------
    // Direct path: msg.sender is the merchant
    // ---------------------------------------------------------------------

    /**
     * @notice Registers a new store for msg.sender.
     * @param merchant Must equal msg.sender. Kept as an argument for ABI compatibility.
     * @param domain Normalised fully-qualified domain (e.g. "brand.eth").
     * @param ipfsManifestHash IPFS CID of the store manifest.
     */
    function registerStore(
        address merchant,
        string calldata domain,
        string calldata ipfsManifestHash
    ) external returns (StoreMetadata memory) {
        _requireCaller(merchant);
        return _register(merchant, domain, ipfsManifestHash);
    }

    /**
     * @notice Updates the IPFS manifest of a store owned by msg.sender.
     */
    function updateStore(
        address merchant,
        string calldata domain,
        string calldata newIpfsManifestHash
    ) external returns (StoreMetadata memory) {
        _requireCaller(merchant);
        return _update(merchant, domain, newIpfsManifestHash);
    }

    /**
     * @notice Toggles the active status of a store owned by msg.sender.
     */
    function setStoreActive(
        address merchant,
        string calldata domain,
        bool isActive
    ) external {
        _requireCaller(merchant);
        _setActive(merchant, domain, isActive);
    }

    /**
     * @notice Invalidates the caller's current nonce, cancelling any outstanding signed action that uses it.
     */
    function cancelNonce() external {
        uint256 n = nonces[msg.sender];
        nonces[msg.sender] = n + 1;
        emit NonceUsed(msg.sender, n);
    }

    // ---------------------------------------------------------------------
    // Relayed path: EIP-712 signature by the merchant
    // ---------------------------------------------------------------------

    function registerStoreWithSig(
        DomainClaim calldata claim,
        bytes calldata signature
    ) external returns (StoreMetadata memory) {
        _consumeSignature(claim.merchant, claim.nonce, claim.deadline, hashDomainClaim(claim), signature);
        StoreMetadata memory metadata = _register(claim.merchant, claim.domain, claim.ipfsManifestHash);
        emit DomainClaimRelayed(claim.merchant, msg.sender, claim.domain, claim.storeId, claim.nonce);
        return metadata;
    }

    function updateStoreWithSig(
        StoreUpdate calldata update,
        bytes calldata signature
    ) external returns (StoreMetadata memory) {
        _consumeSignature(update.merchant, update.nonce, update.deadline, hashStoreUpdate(update), signature);
        return _update(update.merchant, update.domain, update.ipfsManifestHash);
    }

    function setStoreActiveWithSig(StoreStatus calldata status, bytes calldata signature) external {
        _consumeSignature(status.merchant, status.nonce, status.deadline, hashStoreStatus(status), signature);
        _setActive(status.merchant, status.domain, status.isActive);
    }

    // ---------------------------------------------------------------------
    // EIP-712 helpers (full digests, ready for ecrecover)
    // ---------------------------------------------------------------------

    function DOMAIN_SEPARATOR() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    function hashDomainClaim(DomainClaim calldata claim) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(
                abi.encode(
                    DOMAIN_CLAIM_TYPEHASH,
                    keccak256(bytes(claim.domain)),
                    keccak256(bytes(claim.storeId)),
                    claim.merchant,
                    keccak256(bytes(claim.ipfsManifestHash)),
                    claim.nonce,
                    claim.deadline
                )
            )
        );
    }

    function hashStoreUpdate(StoreUpdate calldata update) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(
                abi.encode(
                    STORE_UPDATE_TYPEHASH,
                    keccak256(bytes(update.domain)),
                    update.merchant,
                    keccak256(bytes(update.ipfsManifestHash)),
                    update.nonce,
                    update.deadline
                )
            )
        );
    }

    function hashStoreStatus(StoreStatus calldata status) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(
                abi.encode(
                    STORE_STATUS_TYPEHASH,
                    keccak256(bytes(status.domain)),
                    status.merchant,
                    status.isActive,
                    status.nonce,
                    status.deadline
                )
            )
        );
    }

    // ---------------------------------------------------------------------
    // Views
    // ---------------------------------------------------------------------

    /**
     * @notice Retrieves store metadata for a given domain.
     */
    function getStore(string calldata domain) external view returns (StoreMetadata memory) {
        if (!_isDomainRegistered[domain]) {
            return StoreMetadata(address(0), "", "", false, 0);
        }
        return _storesByDomain[domain];
    }

    /**
     * @notice Returns all store domains registered by a merchant address.
     */
    function getMerchantStores(address merchant) external view returns (string[] memory) {
        return _merchantStores[merchant];
    }

    // ---------------------------------------------------------------------
    // Internals
    // ---------------------------------------------------------------------

    function _requireCaller(address merchant) internal view {
        if (merchant == address(0)) revert ZeroMerchant();
        if (msg.sender != merchant) revert UnauthorizedStoreAccess(msg.sender, merchant);
    }

    function _consumeSignature(
        address merchant,
        uint256 nonce,
        uint256 deadline,
        bytes32 digest,
        bytes calldata signature
    ) internal {
        if (merchant == address(0)) revert ZeroMerchant();
        if (block.timestamp > deadline) revert SignatureExpired(deadline, block.timestamp);
        uint256 expected = nonces[merchant];
        if (nonce != expected) revert InvalidNonce(merchant, expected, nonce);

        if (signature.length != 65) revert InvalidSignature();
        bytes32 r = bytes32(signature[0:32]);
        bytes32 s = bytes32(signature[32:64]);
        uint8 v = uint8(signature[64]);
        // ECDSA.tryRecover rejects high-s (malleable) signatures and v outside {27, 28}.
        (address signer, ECDSA.RecoverError err) = ECDSA.tryRecover(digest, v, r, s);
        if (err != ECDSA.RecoverError.NoError) revert InvalidSignature();
        if (signer != merchant) revert InvalidSigner(signer, merchant);

        nonces[merchant] = expected + 1;
        emit NonceUsed(merchant, expected);
    }

    function _register(
        address merchant,
        string calldata domain,
        string calldata ipfsManifestHash
    ) internal returns (StoreMetadata memory) {
        if (merchant == address(0)) revert ZeroMerchant();
        if (_isDomainRegistered[domain]) revert DomainAlreadyRegistered(domain);
        _validateDomain(domain);
        if (bytes(ipfsManifestHash).length == 0) revert EmptyManifestHash();

        StoreMetadata memory metadata = StoreMetadata({
            merchantAddress: merchant,
            domain: domain,
            ipfsManifestHash: ipfsManifestHash,
            isActive: true,
            registeredAt: block.timestamp
        });

        _storesByDomain[domain] = metadata;
        _isDomainRegistered[domain] = true;
        _merchantStores[merchant].push(domain);

        emit StoreRegistered(merchant, domain, ipfsManifestHash, block.timestamp);
        return metadata;
    }

    function _ownedStore(address merchant, string calldata domain) internal view returns (StoreMetadata storage store) {
        if (!_isDomainRegistered[domain]) revert StoreNotFound(domain);
        store = _storesByDomain[domain];
        if (store.merchantAddress != merchant) revert UnauthorizedStoreAccess(merchant, store.merchantAddress);
    }

    function _update(
        address merchant,
        string calldata domain,
        string calldata newIpfsManifestHash
    ) internal returns (StoreMetadata memory) {
        StoreMetadata storage store = _ownedStore(merchant, domain);
        if (bytes(newIpfsManifestHash).length == 0) revert EmptyManifestHash();
        store.ipfsManifestHash = newIpfsManifestHash;
        emit StoreUpdated(merchant, domain, newIpfsManifestHash);
        return store;
    }

    function _setActive(address merchant, string calldata domain, bool isActive) internal {
        StoreMetadata storage store = _ownedStore(merchant, domain);
        store.isActive = isActive;
        emit StoreStatusChanged(merchant, domain, isActive);
    }

    /**
     * @dev Requires a normalised hostname: 3..253 bytes of [a-z0-9-.], at least one dot, no empty labels
     *      (no leading/trailing/double dots), and no label starting or ending with '-'.
     *      Uppercase ASCII is rejected so case variants of one domain cannot be registered twice.
     */
    function _validateDomain(string calldata domain) internal pure {
        if (!_isNormalizedDomain(bytes(domain))) revert InvalidDomainFormat(domain);
    }

    function _isNormalizedDomain(bytes calldata b) internal pure returns (bool) {
        uint256 len = b.length;
        if (len < 3 || len > MAX_DOMAIN_LENGTH) return false;

        bool hasDot = false;
        uint256 labelLen = 0;
        bytes1 prev = 0;
        for (uint256 i = 0; i < len; i++) {
            bytes1 c = b[i];
            if (c == ".") {
                if (labelLen == 0 || prev == "-") return false;
                hasDot = true;
                labelLen = 0;
            } else if ((c >= "a" && c <= "z") || (c >= "0" && c <= "9")) {
                labelLen++;
            } else if (c == "-") {
                if (labelLen == 0) return false;
                labelLen++;
            } else {
                return false; // uppercase, whitespace, '_' and non-ASCII are all rejected
            }
            if (labelLen > 63) return false;
            prev = c;
        }
        return hasDot && labelLen != 0 && prev != "-";
    }
}
