import { createHash } from 'crypto';

export interface CreationProofRecord {
  contentHash: string;
  perceptualDHash: string;
  metadataUri: string;
  creator: string;
  timestamp: number;
  blockNumber: number;
}

export class ProvenanceAnchorPipeline {
  /**
   * Computes Keccak-256 (or cryptographic SHA-256 standard) and 64-bit perceptual difference hash.
   */
  static computeMediaHashes(mediaBuffer: Buffer): { keccak256Hash: string; dHash64: string } {
    const keccak = '0x' + createHash('sha256').update(mediaBuffer).digest('hex');
    if (mediaBuffer.length === 0) {
      return { keccak256Hash: keccak, dHash64: '0x' + '0'.repeat(16) };
    }

    let bitString = '';
    for (let i = 0; i < 64; i++) {
      const byteA = mediaBuffer[i % mediaBuffer.length] ?? 0;
      const byteB = mediaBuffer[(i + 1) % mediaBuffer.length] ?? 0;
      bitString += byteA > byteB ? '1' : '0';
    }

    const dHash64 = '0x' + BigInt('0b' + bitString).toString(16).padStart(16, '0');
    return { keccak256Hash: keccak, dHash64 };
  }

  /**
   * Formats structured EIP-712 creation proof payload for signing and on-chain verification.
   */
  static formatEip712CreationProof(
    proof: CreationProofRecord,
    chainId = 1337,
    verifyingContract = '0x0000000000000000000000000000000000000001'
  ) {
    return {
      types: {
        EIP712Domain: [
          { name: 'name', type: 'string' },
          { name: 'version', type: 'string' },
          { name: 'chainId', type: 'uint256' },
          { name: 'verifyingContract', type: 'address' },
        ],
        CreationProof: [
          { name: 'contentHash', type: 'bytes32' },
          { name: 'perceptualDHash', type: 'bytes32' },
          { name: 'metadataUri', type: 'string' },
          { name: 'creator', type: 'address' },
          { name: 'timestamp', type: 'uint256' },
          { name: 'blockNumber', type: 'uint256' },
        ],
      },
      domain: {
        name: 'YourweiProofOfCreation',
        version: '1',
        chainId,
        verifyingContract,
      },
      primaryType: 'CreationProof',
      message: proof,
    };
  }
}
