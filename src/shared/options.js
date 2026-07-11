'use strict';

// Single source of truth for the styling options offered in the UI and applied by the
// document builder. Shared by preload (exposed to the renderer for building the controls)
// and buildDocument (which consumes the chosen values).

const THEMES = [
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
  { id: 'sepia', label: 'Sepia' },
  { id: 'minimal', label: 'Minimal' },
  { id: 'ocean', label: 'Ocean' },
];

const FONTS = [
  { id: 'system', label: 'System', stack: '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif' },
  { id: 'inter', label: 'Inter', stack: 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif' },
  { id: 'helvetica', label: 'Helvetica', stack: '"Helvetica Neue", Helvetica, Arial, sans-serif' },
  { id: 'georgia', label: 'Georgia', stack: 'Georgia, "Times New Roman", serif' },
  { id: 'merriweather', label: 'Merriweather', stack: 'Merriweather, Georgia, serif' },
  { id: 'palatino', label: 'Palatino', stack: 'Palatino, "Palatino Linotype", "Book Antiqua", serif' },
  { id: 'times', label: 'Times', stack: '"Times New Roman", Times, serif' },
  { id: 'charter', label: 'Charter', stack: 'Charter, "Bitstream Charter", Georgia, serif' },
  { id: 'mono', label: 'Monospace', stack: '"JetBrains Mono", "SF Mono", Menlo, Consolas, monospace' },
];

const MONO_STACK = '"JetBrains Mono", "SF Mono", Menlo, Consolas, "Liberation Mono", monospace';

// Margin presets in millimetres.
const MARGINS = { none: 0, narrow: 10, normal: 20, wide: 30 };

const PAPERS = {
  A4: { label: 'A4', css: 'A4', width: '210mm', height: '297mm' },
  Letter: { label: 'US Letter', css: 'letter', width: '215.9mm', height: '279.4mm' },
};

const DEFAULTS = {
  theme: 'light',
  font: 'system',
  fontSize: 15,
  lineHeight: 1.6,
  margin: 'normal',
  paper: 'A4',
  showPageNumbers: false,
  showToc: false,
  showCover: false,
};

module.exports = { THEMES, FONTS, MONO_STACK, MARGINS, PAPERS, DEFAULTS };
