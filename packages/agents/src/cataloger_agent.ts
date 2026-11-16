export interface ParsedAttributes {
  weight?: string;
  dimensions?: { length: number; width: number; height: number };
  materials?: string[];
}

export class CatalogerAgent {
  /**
   * Ingests merchant raw notes and extracts structured physical attributes.
   */
  static parseMerchantNotes(notes: string): ParsedAttributes {
    const result: ParsedAttributes = {};

    const weightMatch = notes.match(/(\d+\s*(?:g|kg|lbs|oz))/i);
    if (weightMatch) result.weight = weightMatch[1];

    const dimMatch = notes.match(/(\d+)\s*cm\s*x\s*(\d+)\s*cm\s*x\s*(\d+)\s*cm/i);
    if (dimMatch) {
      result.dimensions = {
        length: Number(dimMatch[1]),
        width: Number(dimMatch[2]),
        height: Number(dimMatch[3]),
      };
    }

    const commonMaterials = ['stoneware', 'ceramic', 'clay', 'cotton', 'silk', 'leather', 'gold', 'silver', 'wood'];
    const found = commonMaterials.filter((m) => notes.toLowerCase().includes(m));
    if (found.length > 0) result.materials = found;

    return result;
  }

  /**
   * Synthesizes non-derivative, SEO-optimized copy for catalog listings.
   */
  static generateProductCopy(title: string, materials: string[] = []): string {
    const matStr = materials.length > 0 ? materials.join(' and ') : 'premium material';
    return `Handcrafted ${title.toLowerCase()} forged with meticulous care from ${matStr}, balancing timeless form with enduring function.`;
  }
}
