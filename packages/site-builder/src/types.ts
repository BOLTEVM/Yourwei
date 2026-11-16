import { z } from 'zod';
import {
  ThemeConfigSchema,
  type ThemeConfig,
} from './theme/types.js';
import {
  HeroBlockSchema,
  type HeroBlock,
  BlockResponsiveVisibilitySchema,
  BlockStyleOverridesSchema,
} from './blocks/hero.js';
import {
  ProductGridBlockSchema,
  type ProductGridBlock,
} from './blocks/product_grid.js';
import {
  ServiceBookingBlockSchema,
  type ServiceBookingBlock,
} from './blocks/service_booking.js';
import {
  StoryBlockSchema,
  type StoryBlock,
} from './blocks/story.js';
import {
  TestimonialBlockSchema,
  type TestimonialBlock,
} from './blocks/testimonial.js';
import {
  FaqBlockSchema,
  type FaqBlock,
} from './blocks/faq.js';
import {
  HeaderBlockSchema,
  type HeaderBlock,
} from './blocks/header.js';
import {
  FooterBlockSchema,
  type FooterBlock,
} from './blocks/footer.js';
import {
  ProductDetailBlockSchema,
  type ProductDetailBlock,
} from './blocks/product_detail.js';
import {
  RichTextBlockSchema,
  type RichTextBlock,
} from './blocks/rich_text.js';

export const BlockTypeEnum = z.enum([
  'HERO',
  'PRODUCT_GRID',
  'SERVICE_BOOKING',
  'STORY',
  'TESTIMONIAL',
  'FAQ',
  'HEADER',
  'FOOTER',
  'PRODUCT_DETAIL',
  'RICH_TEXT',
]);
export type BlockType = z.infer<typeof BlockTypeEnum>;

export {
  BlockResponsiveVisibilitySchema,
  BlockStyleOverridesSchema,
  HeroBlockSchema,
  ProductGridBlockSchema,
  ServiceBookingBlockSchema,
  StoryBlockSchema,
  TestimonialBlockSchema,
  FaqBlockSchema,
  HeaderBlockSchema,
  FooterBlockSchema,
  ProductDetailBlockSchema,
  RichTextBlockSchema,
};

export type {
  HeroBlock,
  ProductGridBlock,
  ServiceBookingBlock,
  StoryBlock,
  TestimonialBlock,
  FaqBlock,
  HeaderBlock,
  FooterBlock,
  ProductDetailBlock,
  RichTextBlock,
};

export const BlockBaseSchema = z.object({
  id: z.string().min(1),
  order: z.number().int().nonnegative(),
  visible: z.boolean().default(true),
  visibility: BlockResponsiveVisibilitySchema.default({ desktop: true, tablet: true, mobile: true }),
  styles: BlockStyleOverridesSchema.default({}),
});
export type BlockBase = z.infer<typeof BlockBaseSchema>;

export const AnyBlockInstanceSchema = z.discriminatedUnion('type', [
  HeroBlockSchema,
  ProductGridBlockSchema,
  ServiceBookingBlockSchema,
  StoryBlockSchema,
  TestimonialBlockSchema,
  FaqBlockSchema,
  HeaderBlockSchema,
  FooterBlockSchema,
  ProductDetailBlockSchema,
  RichTextBlockSchema,
]);
export type AnyBlockInstance = z.infer<typeof AnyBlockInstanceSchema>;

export interface RenderContext {
  storeId: string;
  theme?: ThemeConfig;
  mode?: 'light' | 'dark' | 'auto';
  antiScraping?: {
    enableCanvasCloaking?: boolean;
    seed?: string;
  };
  currency?: string;
  requestHost?: string;
}

export interface BlockDefinition<T extends BlockType = BlockType> {
  type: T;
  name: string;
  description: string;
  schema: z.ZodType<any>;
  defaultProps: Record<string, any>;
  render: (block: any, context: RenderContext) => string;
}

export const SeoMetadataSchema = z.object({
  title: z.string().min(1).max(70),
  description: z.string().max(160).default(''),
  canonicalUrl: z.string().url().optional(),
  ogImageUrl: z.string().url().optional(),
  keywords: z.array(z.string()).default([]),
  robots: z.string().default('index, follow'),
});
export type SeoMetadata = z.infer<typeof SeoMetadataSchema>;

export const PageLayoutTreeSchema = z.object({
  version: z.literal('1.0.0').default('1.0.0'),
  pageId: z.string().min(1),
  storeId: z.string().min(1),
  slug: z.string().min(1).regex(/^[a-z0-9_-]+$/, 'Slug must be url-safe lowercase'),
  title: z.string().min(1),
  seo: SeoMetadataSchema.default({ title: 'Sovereign Storefront' }),
  themeConfig: ThemeConfigSchema,
  header: HeaderBlockSchema,
  blocks: z.array(AnyBlockInstanceSchema).max(50).default([]),
  footer: FooterBlockSchema,
  customCss: z.string().max(32768).optional(),
  createdAt: z.number().int().positive().default(() => Date.now()),
  updatedAt: z.number().int().positive().default(() => Date.now()),
});
export type PageLayoutTree = z.infer<typeof PageLayoutTreeSchema>;

/**
 * Serialization and deserialization helper with schema validation.
 */
export class PageLayoutTreeSerializer {
  static serialize(tree: PageLayoutTree, pretty = false): string {
    const validated = PageLayoutTreeSchema.parse(tree);
    return JSON.stringify(validated, null, pretty ? 2 : 0);
  }

  static deserialize(jsonString: string): PageLayoutTree {
    const parsedRaw = JSON.parse(jsonString);
    const result = PageLayoutTreeSchema.safeParse(parsedRaw);
    if (!result.success) {
      const issueDetails = result.error.issues
        .map((iss) => `[${iss.path.join('.')}] ${iss.message}`)
        .join('; ');
      throw new Error(`Invalid PageLayoutTree JSON: ${issueDetails}`);
    }
    return result.data;
  }
}

/**
 * Immutable tree manipulation helpers.
 */
export function addBlock(
  tree: PageLayoutTree,
  block: AnyBlockInstance,
  index?: number
): PageLayoutTree {
  const cloned = structuredClone(tree);
  const blocks = [...cloned.blocks];

  if (index !== undefined && index >= 0 && index <= blocks.length) {
    blocks.splice(index, 0, block);
  } else {
    blocks.push(block);
  }

  // Re-index order numbers
  blocks.forEach((b, i) => {
    b.order = i;
  });

  cloned.blocks = blocks;
  cloned.updatedAt = Date.now();
  return PageLayoutTreeSchema.parse(cloned);
}

export function removeBlock(tree: PageLayoutTree, blockId: string): PageLayoutTree {
  const cloned = structuredClone(tree);
  const blocks = cloned.blocks.filter((b) => b.id !== blockId);

  blocks.forEach((b, i) => {
    b.order = i;
  });

  cloned.blocks = blocks;
  cloned.updatedAt = Date.now();
  return PageLayoutTreeSchema.parse(cloned);
}

export function reorderBlocks(
  tree: PageLayoutTree,
  fromIndex: number,
  toIndex: number
): PageLayoutTree {
  const cloned = structuredClone(tree);
  const blocks = [...cloned.blocks];

  if (
    fromIndex < 0 ||
    fromIndex >= blocks.length ||
    toIndex < 0 ||
    toIndex >= blocks.length
  ) {
    throw new Error(`Invalid reorder indices: from ${fromIndex} to ${toIndex} (length ${blocks.length})`);
  }

  const [moved] = blocks.splice(fromIndex, 1);
  if (!moved) {
    throw new Error(`No block found at fromIndex ${fromIndex}`);
  }
  blocks.splice(toIndex, 0, moved);

  blocks.forEach((b, i) => {
    b.order = i;
  });

  cloned.blocks = blocks;
  cloned.updatedAt = Date.now();
  return PageLayoutTreeSchema.parse(cloned);
}

export function updateBlockProps<T extends Record<string, any>>(
  tree: PageLayoutTree,
  blockId: string,
  newProps: Partial<T>
): PageLayoutTree {
  const cloned = structuredClone(tree);

  if (cloned.header.id === blockId) {
    cloned.header.props = { ...cloned.header.props, ...newProps } as any;
    cloned.updatedAt = Date.now();
    return PageLayoutTreeSchema.parse(cloned);
  }

  if (cloned.footer.id === blockId) {
    cloned.footer.props = { ...cloned.footer.props, ...newProps } as any;
    cloned.updatedAt = Date.now();
    return PageLayoutTreeSchema.parse(cloned);
  }

  const target = cloned.blocks.find((b) => b.id === blockId);
  if (!target) {
    throw new Error(`Block with id ${blockId} not found in PageLayoutTree`);
  }

  target.props = { ...target.props, ...newProps } as any;
  cloned.updatedAt = Date.now();
  return PageLayoutTreeSchema.parse(cloned);
}

export function duplicateBlock(tree: PageLayoutTree, blockId: string): PageLayoutTree {
  const cloned = structuredClone(tree);
  const index = cloned.blocks.findIndex((b) => b.id === blockId);
  if (index === -1) {
    throw new Error(`Block with id ${blockId} not found for duplication`);
  }

  const original = cloned.blocks[index]!;
  const duplicate = structuredClone(original);
  duplicate.id = `${original.id}_copy_${Date.now()}`;
  duplicate.order = index + 1;

  cloned.blocks.splice(index + 1, 0, duplicate);
  cloned.blocks.forEach((b, i) => {
    b.order = i;
  });

  cloned.updatedAt = Date.now();
  return PageLayoutTreeSchema.parse(cloned);
}
