// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;

import "./utils/EIP712.sol";
import "./utils/ECDSA.sol";

/**
 * @title YourweiProofOfCreation
 * @notice Cryptographic timestamped media registry anchoring cloaked assets, perceptual dHashes,
 * and EIP-712 provenance on Boltevm.
 */
contract YourweiProofOfCreation is EIP712 {
    using ECDSA for bytes32;

    struct CreationProof {
        bytes32 contentHash;
        bytes32 perceptualDHash;
        string metadataUri;
        address creator;
        uint256 timestamp;
        uint256 blockNumber;
    }

    bytes32 public constant CREATION_PROOF_TYPEHASH =
        keccak256("CreationProof(bytes32 contentHash,bytes32 perceptualDHash,string metadataUri,address creator,uint256 timestamp,uint256 blockNumber)");

    // Mapping from contentHash (Keccak256) to CreationProof
    mapping(bytes32 => CreationProof) private _proofs;

    // Relayer nonces to prevent replay attacks on meta-transactions
    mapping(address => uint256) public nonces;

    // Events
    event CreationAnchored(
        bytes32 indexed contentHash,
        bytes32 perceptualDHash,
        string metadataUri,
        address indexed creator,
        uint256 timestamp,
        uint256 blockNumber
    );

    event CreationAnchoredWithSig(
        bytes32 indexed contentHash,
        address indexed creator,
        address indexed relayer,
        uint256 nonce
    );

    // Errors
    error ProofAlreadyExists(bytes32 contentHash);
    error InvalidCreatorAddress();
    error InvalidSignature();
    error ProofNotFound(bytes32 contentHash);

    constructor() EIP712("YourweiProofOfCreation", "1") {}

    /**
     * @notice Directly anchors a media asset's cryptographic proof to Boltevm.
     * @param creator The creator/author address.
     * @param contentHash Keccak-256 hash of media file.
     * @param perceptualDHash 64-bit difference hash (stored in bytes32).
     * @param metadataUri IPFS or decentralized metadata URI.
     */
    function anchorCreation(
        address creator,
        bytes32 contentHash,
        bytes32 perceptualDHash,
        string calldata metadataUri
    ) external returns (CreationProof memory) {
        if (creator == address(0)) revert InvalidCreatorAddress();
        if (_proofs[contentHash].timestamp != 0) revert ProofAlreadyExists(contentHash);

        CreationProof memory proof = CreationProof({
            contentHash: contentHash,
            perceptualDHash: perceptualDHash,
            metadataUri: metadataUri,
            creator: creator,
            timestamp: block.timestamp,
            blockNumber: block.number
        });

        _proofs[contentHash] = proof;

        emit CreationAnchored(
            contentHash,
            perceptualDHash,
            metadataUri,
            creator,
            block.timestamp,
            block.number
        );

        return proof;
    }

    /**
     * @notice Gasless provenance anchoring via EIP-712 meta-transaction.
     * @param proof The structured creation proof authored by the creator.
     * @param signature The EIP-712 cryptographic signature from creator.
     */
    function anchorCreationWithSig(
        CreationProof calldata proof,
        bytes calldata signature
    ) external returns (CreationProof memory) {
        if (proof.creator == address(0)) revert InvalidCreatorAddress();
        if (_proofs[proof.contentHash].timestamp != 0) revert ProofAlreadyExists(proof.contentHash);

        bytes32 structHash = keccak256(
            abi.encode(
                CREATION_PROOF_TYPEHASH,
                proof.contentHash,
                proof.perceptualDHash,
                keccak256(bytes(proof.metadataUri)),
                proof.creator,
                proof.timestamp,
                proof.blockNumber
            )
        );

        bytes32 digest = _hashTypedDataV4(structHash);
        address recovered = digest.recover(signature);
        if (recovered != proof.creator) revert InvalidSignature();

        uint256 currentNonce = nonces[proof.creator]++;
        _proofs[proof.contentHash] = proof;

        emit CreationAnchored(
            proof.contentHash,
            proof.perceptualDHash,
            proof.metadataUri,
            proof.creator,
            proof.timestamp,
            proof.blockNumber
        );

        emit CreationAnchoredWithSig(proof.contentHash, proof.creator, msg.sender, currentNonce);

        return proof;
    }

    /**
     * @notice Verifies whether a media creation proof existed prior to or at a claimed timestamp.
     * @param contentHash Keccak-256 hash of media file.
     * @param claimedTimestamp Timestamp against which priority is evaluated.
     */
    function verifyPriorArt(bytes32 contentHash, uint256 claimedTimestamp) external view returns (bool) {
        CreationProof storage proof = _proofs[contentHash];
        if (proof.timestamp == 0) return false;
        return proof.timestamp <= claimedTimestamp;
    }

    /**
     * @notice Retrieves the full CreationProof record for a content hash.
     */
    function getProof(bytes32 contentHash) external view returns (CreationProof memory) {
        return _proofs[contentHash];
    }
}
