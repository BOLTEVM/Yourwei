import {
  ThemeConfigSchema,
  type ThemeConfig,
  type ThemeArchetype,
  type ColorTokens,
  type ShapeTokens,
} from './types.js';
import { THEME_ARCHETYPES } from './archetypes/index.js';

export class ThemeEngine {
  /**
   * Retrieves default configuration for one of the 4 aesthetic archetypes.
   */
  static getArchetype(archetype: ThemeArchetype): ThemeConfig {
    const config = THEME_ARCHETYPES[archetype];
    if (!config) {
      throw new Error(`Unknown theme archetype: ${archetype}`);
    }
    return structuredClone(config);
  }

  /**
   * Validates and returns a typed ThemeConfig.
   */
  static validateTheme(theme: unknown): ThemeConfig {
    return ThemeConfigSchema.parse(theme);
  }

  /**
   * Merges partial overrides into a base theme configuration.
   */
  static applyOverrides(
    base: ThemeConfig,
    overrides: {
      archetype?: ThemeArchetype;
      mode?: 'auto' | 'light' | 'dark';
      light?: { colors?: Partial<ColorTokens>; shapes?: Partial<ShapeTokens> };
      dark?: { colors?: Partial<ColorTokens>; shapes?: Partial<ShapeTokens> };
      typography?: Partial<ThemeConfig['typography']>;
      spacing?: Partial<ThemeConfig['spacing']>;
    }
  ): ThemeConfig {
    const cloned = structuredClone(base);

    if (overrides.archetype) cloned.archetype = overrides.archetype;
    if (overrides.mode) cloned.mode = overrides.mode;

    if (overrides.light?.colors) {
      cloned.light.colors = { ...cloned.light.colors, ...overrides.light.colors };
    }
    if (overrides.light?.shapes) {
      cloned.light.shapes = { ...cloned.light.shapes, ...overrides.light.shapes };
    }
    if (overrides.dark?.colors) {
      cloned.dark.colors = { ...cloned.dark.colors, ...overrides.dark.colors };
    }
    if (overrides.dark?.shapes) {
      cloned.dark.shapes = { ...cloned.dark.shapes, ...overrides.dark.shapes };
    }
    if (overrides.typography) {
      cloned.typography = { ...cloned.typography, ...overrides.typography };
    }
    if (overrides.spacing) {
      cloned.spacing = { ...cloned.spacing, ...overrides.spacing };
    }

    return ThemeConfigSchema.parse(cloned);
  }

  /**
   * Generates complete CSS custom properties with light/dark adaptation and explicit data-theme overrides.
   */
  static generateCssVariables(theme: ThemeConfig, explicitMode?: 'light' | 'dark' | 'auto'): string {
    const validTheme = ThemeConfigSchema.parse(theme);
    const mode = explicitMode ?? validTheme.mode;

    const renderColorVars = (c: ColorTokens) => `
    --yw-color-bg: ${c.bg};
    --yw-color-surface: ${c.surface};
    --yw-color-surface-elevated: ${c.surfaceElevated};
    --yw-color-surface-muted: ${c.surfaceMuted};
    --yw-color-text-primary: ${c.textPrimary};
    --yw-color-text-secondary: ${c.textSecondary};
    --yw-color-text-muted: ${c.textMuted};
    --yw-color-brand-primary: ${c.brandPrimary};
    --yw-color-brand-secondary: ${c.brandSecondary};
    --yw-color-brand-accent: ${c.brandAccent};
    --yw-color-border-subtle: ${c.borderSubtle};
    --yw-color-border-strong: ${c.borderStrong};
    --yw-color-border-focus: ${c.borderFocus};
    --yw-color-badge-bg: ${c.badgeBg};
    --yw-color-badge-text: ${c.badgeText};
    --yw-color-success: ${c.success};
    --yw-color-error: ${c.error};
    --yw-color-warning: ${c.warning};`;

    const renderShapeVars = (s: ShapeTokens) => `
    --yw-radius-sm: ${s.radiusSm};
    --yw-radius-md: ${s.radiusMd};
    --yw-radius-lg: ${s.radiusLg};
    --yw-radius-full: ${s.radiusFull};
    --yw-border-width: ${s.borderWidth};
    --yw-shadow-sm: ${s.shadowSm};
    --yw-shadow-md: ${s.shadowMd};
    --yw-shadow-lg: ${s.shadowLg};
    --yw-backdrop-blur: ${s.backdropBlur};`;

    const typo = validTheme.typography;
    const space = validTheme.spacing;

    const baseTypographyAndSpacing = `
  /* Typography Tokens */
  --yw-font-heading: ${typo.fontHeading};
  --yw-font-body: ${typo.fontBody};
  --yw-font-mono: ${typo.fontMono};
  --yw-font-size-base: ${typo.sizeBase};
  --yw-scale-ratio: ${typo.scaleRatio};
  --yw-line-height-normal: ${typo.lineHeightNormal};
  --yw-line-height-tight: ${typo.lineHeightTight};
  --yw-letter-spacing-heading: ${typo.letterSpacingHeading};

  /* Spacing Tokens */
  --yw-container-max: ${space.containerMax};
  --yw-container-pad: ${space.containerPadding};
  --yw-section-pad-y: ${space.sectionPaddingY};
  --yw-space-1: 0.25rem;
  --yw-space-2: 0.5rem;
  --yw-space-3: 0.75rem;
  --yw-space-4: 1rem;
  --yw-space-6: 1.5rem;
  --yw-space-8: 2rem;
  --yw-space-12: 3rem;`;

    // If explicit mode is 'dark', default root to dark.
    const defaultColorSet = mode === 'dark' ? validTheme.dark.colors : validTheme.light.colors;
    const defaultShapeSet = mode === 'dark' ? validTheme.dark.shapes : validTheme.light.shapes;

    return `
:root {
${baseTypographyAndSpacing}

  /* Default Palette */
${renderColorVars(defaultColorSet)}
${renderShapeVars(defaultShapeSet)}
}

/* System Dark Mode Preference */
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
${renderColorVars(validTheme.dark.colors)}
${renderShapeVars(validTheme.dark.shapes)}
  }
}

/* Explicit User Overrides via data-theme attribute */
[data-theme="dark"] {
${renderColorVars(validTheme.dark.colors)}
${renderShapeVars(validTheme.dark.shapes)}
}

[data-theme="light"] {
${renderColorVars(validTheme.light.colors)}
${renderShapeVars(validTheme.light.shapes)}
}
`.trim();
  }

  /**
   * Calculates WCAG 2.1 relative luminance for a hex color code.
   */
  static getRelativeLuminance(hexColor: string): number {
    const cleanHex = hexColor.replace('#', '').trim();
    let r = 0, g = 0, b = 0;

    if (cleanHex.length === 3) {
      r = parseInt(cleanHex[0]! + cleanHex[0]!, 16);
      g = parseInt(cleanHex[1]! + cleanHex[1]!, 16);
      b = parseInt(cleanHex[2]! + cleanHex[2]!, 16);
    } else if (cleanHex.length >= 6) {
      r = parseInt(cleanHex.substring(0, 2), 16);
      g = parseInt(cleanHex.substring(2, 4), 16);
      b = parseInt(cleanHex.substring(4, 6), 16);
    }

    const sRGB = [r / 255, g / 255, b / 255].map((val) => {
      return val <= 0.04045 ? val / 12.92 : Math.pow((val + 0.055) / 1.055, 2.4);
    });

    return 0.2126 * sRGB[0]! + 0.7152 * sRGB[1]! + 0.0722 * sRGB[2]!;
  }

  /**
   * Calculates WCAG 2.1 contrast ratio between two hex colors (1.0 to 21.0).
   */
  static checkContrast(hexColor1: string, hexColor2: string): number {
    const lum1 = this.getRelativeLuminance(hexColor1);
    const lum2 = this.getRelativeLuminance(hexColor2);
    const brighter = Math.max(lum1, lum2);
    const darker = Math.min(lum1, lum2);
    const ratio = (brighter + 0.05) / (darker + 0.05);
    return Math.round(ratio * 100) / 100;
  }
}
