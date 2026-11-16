import { describe, expect, it } from 'bun:test';
import {
  ThemeEngine,
  THEME_ARCHETYPES,
  atelierEarthTheme,
  sovereignCyberTheme,
  cleanMinimalTheme,
  artisanWoodcraftTheme,
  type ThemeArchetype,
} from '../src/index.js';

describe('ThemeEngine & Aesthetic Archetypes', () => {
  const archetypes: ThemeArchetype[] = [
    'ATELIER_EARTH',
    'SOVEREIGN_CYBER',
    'CLEAN_MINIMAL',
    'ARTISAN_WOODCRAFT',
  ];

  it('provides all 4 valid aesthetic archetypes in THEME_ARCHETYPES', () => {
    for (const arch of archetypes) {
      const config = THEME_ARCHETYPES[arch];
      expect(config).toBeDefined();
      expect(config.archetype).toBe(arch);
      expect(config.light.colors.bg).toBeDefined();
      expect(config.dark.colors.bg).toBeDefined();
      expect(config.typography.fontHeading).toBeDefined();
    }
  });

  it('ThemeEngine.getArchetype returns a clean clone of the archetype', () => {
    const cyber = ThemeEngine.getArchetype('SOVEREIGN_CYBER');
    expect(cyber.archetype).toBe('SOVEREIGN_CYBER');
    expect(cyber.dark.colors.bg).toBe('#030712');
    expect(cyber.dark.colors.brandPrimary).toBe('#A855F7');

    // Mutating the returned copy does not pollute the original
    cyber.dark.colors.bg = '#000000';
    expect(sovereignCyberTheme.dark.colors.bg).toBe('#030712');
  });

  it('ThemeEngine.getArchetype throws on unknown archetype name', () => {
    expect(() => {
      ThemeEngine.getArchetype('NON_EXISTENT_THEME' as any);
    }).toThrow('Unknown theme archetype');
  });

  describe('Archetype-Specific Characteristics', () => {
    it('Atelier Earth features warm limestone tones and serif typography', () => {
      expect(atelierEarthTheme.light.colors.bg).toBe('#FAF7F2');
      expect(atelierEarthTheme.light.colors.brandPrimary).toBe('#B35D38');
      expect(atelierEarthTheme.typography.fontHeading).toContain('Cormorant Garamond');
      expect(atelierEarthTheme.light.shapes.radiusMd).toBe('8px');
    });

    it('Sovereign Cyber features obsidian dark mode, neon glow, and backdrop blur', () => {
      expect(sovereignCyberTheme.dark.colors.bg).toBe('#030712');
      expect(sovereignCyberTheme.dark.colors.brandSecondary).toBe('#06B6D4');
      expect(sovereignCyberTheme.dark.shapes.backdropBlur).toBe('blur(20px)');
      expect(sovereignCyberTheme.dark.shapes.shadowMd).toContain('rgba(6, 182, 212');
    });

    it('Clean Minimal enforces zero border radii and zero shadows', () => {
      expect(cleanMinimalTheme.light.colors.bg).toBe('#FFFFFF');
      expect(cleanMinimalTheme.light.colors.brandPrimary).toBe('#18181B');
      expect(cleanMinimalTheme.light.shapes.radiusSm).toBe('0px');
      expect(cleanMinimalTheme.light.shapes.radiusMd).toBe('0px');
      expect(cleanMinimalTheme.light.shapes.radiusLg).toBe('0px');
      expect(cleanMinimalTheme.light.shapes.shadowSm).toBe('none');
      expect(cleanMinimalTheme.light.shapes.shadowMd).toBe('none');
    });

    it('Artisan Woodcraft features parchment, walnut, and warm brass accents', () => {
      expect(artisanWoodcraftTheme.light.colors.bg).toBe('#F5F2EB');
      expect(artisanWoodcraftTheme.light.colors.brandPrimary).toBe('#6E4327');
      expect(artisanWoodcraftTheme.light.colors.brandAccent).toBe('#C89D42');
      expect(artisanWoodcraftTheme.typography.fontHeading).toContain('Fraunces');
    });
  });

  describe('CSS Variables Generation', () => {
    it('generates complete CSS custom properties with light/dark adaptation', () => {
      const css = ThemeEngine.generateCssVariables(atelierEarthTheme);

      // :root checks
      expect(css).toContain(':root {');
      expect(css).toContain('--yw-font-heading:');
      expect(css).toContain('--yw-font-body:');
      expect(css).toContain('--yw-container-max:');
      expect(css).toContain('--yw-color-bg: #FAF7F2;');
      expect(css).toContain('--yw-color-brand-primary: #B35D38;');

      // System dark mode media query
      expect(css).toContain('@media (prefers-color-scheme: dark)');
      expect(css).toContain(':root:not([data-theme="light"])');
      expect(css).toContain('--yw-color-bg: #1C1815;');

      // Explicit data-theme attributes
      expect(css).toContain('[data-theme="dark"]');
      expect(css).toContain('[data-theme="light"]');
    });

    it('respects explicit dark mode in generation', () => {
      const css = ThemeEngine.generateCssVariables(sovereignCyberTheme, 'dark');
      // Root default should be dark bg
      expect(css).toContain('--yw-color-bg: #030712;');
    });
  });

  describe('Token Overrides & Customization', () => {
    it('merges custom colors and typography overrides without destroying defaults', () => {
      const customized = ThemeEngine.applyOverrides(atelierEarthTheme, {
        light: {
          colors: {
            brandPrimary: '#E65100', // Custom vivid orange
          },
        },
        typography: {
          fontHeading: "'Playfair Display', serif",
        },
      });

      expect(customized.light.colors.brandPrimary).toBe('#E65100');
      expect(customized.light.colors.bg).toBe('#FAF7F2'); // Preserved default
      expect(customized.typography.fontHeading).toBe("'Playfair Display', serif");
      expect(customized.typography.fontBody).toBe(atelierEarthTheme.typography.fontBody); // Preserved
    });
  });

  describe('Contrast Calculation (WCAG 2.1)', () => {
    it('calculates 21:1 for pure black and pure white', () => {
      const contrast = ThemeEngine.checkContrast('#000000', '#ffffff');
      expect(contrast).toBe(21);
    });

    it('validates primary text on light background exceeds WCAG AA (4.5:1)', () => {
      const bg = atelierEarthTheme.light.colors.bg;
      const text = atelierEarthTheme.light.colors.textPrimary;
      const contrast = ThemeEngine.checkContrast(bg, text);
      expect(contrast).toBeGreaterThan(4.5);
    });

    it('validates primary text on dark background exceeds WCAG AA (4.5:1)', () => {
      const bg = sovereignCyberTheme.dark.colors.bg;
      const text = sovereignCyberTheme.dark.colors.textPrimary;
      const contrast = ThemeEngine.checkContrast(bg, text);
      expect(contrast).toBeGreaterThan(4.5);
    });
  });
});
