import { z } from 'zod';

export const ThemeArchetypeEnum = z.enum([
  'ATELIER_EARTH',
  'SOVEREIGN_CYBER',
  'CLEAN_MINIMAL',
  'ARTISAN_WOODCRAFT',
]);
export type ThemeArchetype = z.infer<typeof ThemeArchetypeEnum>;

export const ColorTokensSchema = z.object({
  bg: z.string(),
  surface: z.string(),
  surfaceElevated: z.string(),
  surfaceMuted: z.string(),
  textPrimary: z.string(),
  textSecondary: z.string(),
  textMuted: z.string(),
  brandPrimary: z.string(),
  brandSecondary: z.string(),
  brandAccent: z.string(),
  borderSubtle: z.string(),
  borderStrong: z.string(),
  borderFocus: z.string(),
  badgeBg: z.string(),
  badgeText: z.string(),
  success: z.string().default('#10B981'),
  error: z.string().default('#EF4444'),
  warning: z.string().default('#F59E0B'),
});
export type ColorTokens = z.infer<typeof ColorTokensSchema>;

export const TypographyTokensSchema = z.object({
  fontHeading: z.string(),
  fontBody: z.string(),
  fontMono: z.string(),
  sizeBase: z.string().default('16px'),
  scaleRatio: z.number().default(1.25),
  lineHeightNormal: z.string().default('1.5'),
  lineHeightTight: z.string().default('1.15'),
  letterSpacingHeading: z.string().default('-0.02em'),
});
export type TypographyTokens = z.infer<typeof TypographyTokensSchema>;

export const SpacingTokensSchema = z.object({
  containerMax: z.string().default('1280px'),
  containerPadding: z.string().default('1.5rem'),
  sectionPaddingY: z.string().default('5rem'),
});
export type SpacingTokens = z.infer<typeof SpacingTokensSchema>;

export const ShapeTokensSchema = z.object({
  radiusSm: z.string().default('4px'),
  radiusMd: z.string().default('8px'),
  radiusLg: z.string().default('16px'),
  radiusFull: z.string().default('9999px'),
  borderWidth: z.string().default('1px'),
  shadowSm: z.string(),
  shadowMd: z.string(),
  shadowLg: z.string(),
  backdropBlur: z.string().default('none'),
});
export type ShapeTokens = z.infer<typeof ShapeTokensSchema>;

export const ThemeConfigSchema = z.object({
  archetype: ThemeArchetypeEnum,
  mode: z.enum(['auto', 'light', 'dark']).default('auto'),
  light: z.object({
    colors: ColorTokensSchema,
    shapes: ShapeTokensSchema,
  }),
  dark: z.object({
    colors: ColorTokensSchema,
    shapes: ShapeTokensSchema,
  }),
  typography: TypographyTokensSchema,
  spacing: SpacingTokensSchema.default({
    containerMax: '1280px',
    containerPadding: '1.5rem',
    sectionPaddingY: '5rem',
  }),
});
export type ThemeConfig = z.infer<typeof ThemeConfigSchema>;
