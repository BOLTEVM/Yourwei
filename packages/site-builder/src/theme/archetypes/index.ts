import type { ThemeArchetype, ThemeConfig } from '../types.js';
import { atelierEarthTheme } from './atelier_earth.js';
import { sovereignCyberTheme } from './sovereign_cyber.js';
import { cleanMinimalTheme } from './clean_minimal.js';
import { artisanWoodcraftTheme } from './artisan_woodcraft.js';

export {
  atelierEarthTheme,
  sovereignCyberTheme,
  cleanMinimalTheme,
  artisanWoodcraftTheme,
};

export const THEME_ARCHETYPES: Record<ThemeArchetype, ThemeConfig> = {
  ATELIER_EARTH: atelierEarthTheme,
  SOVEREIGN_CYBER: sovereignCyberTheme,
  CLEAN_MINIMAL: cleanMinimalTheme,
  ARTISAN_WOODCRAFT: artisanWoodcraftTheme,
};
