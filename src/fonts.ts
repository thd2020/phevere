/**
 * Fonts shared with the phone app, bundled so every window renders the same offline
 * and where Google Fonts is blocked. Imported by the pop-up and main-window entries.
 *
 * WOFF2-only (Electron 28+ has full WOFF2 support), Source Serif 4 `wght` axis
 * (instead of `opsz`), and only needed scripts (latin, latin-ext, cyrillic, greek;
 * dropping legacy .woff, cyrillic-ext, and vietnamese saves ~925 KiB uncompressible).
 */

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-var-requires */

const RANGE = {
  latin:
    'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD',
  latinExt:
    'U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF',
  cyrillic: 'U+0301,U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116',
  greek: 'U+0370-0377,U+037A-037F,U+0384-038A,U+038C,U+038E-03A1,U+03A3-03FF',
} as const;

interface FontFaceSpec {
  family: string;
  weight: string;
  style: 'normal' | 'italic';
  url: string;
  format: 'woff2' | 'woff2-variations';
  range: string;
}

// Static literal require() calls so webpack emits only these exact .woff2 assets.
const FACES: FontFaceSpec[] = [
  // Outfit (400–700: latin, latin-ext)
  { family: 'Outfit', weight: '400', style: 'normal', format: 'woff2', range: RANGE.latinExt, url: require('@fontsource/outfit/files/outfit-latin-ext-400-normal.woff2') },
  { family: 'Outfit', weight: '400', style: 'normal', format: 'woff2', range: RANGE.latin, url: require('@fontsource/outfit/files/outfit-latin-400-normal.woff2') },
  { family: 'Outfit', weight: '500', style: 'normal', format: 'woff2', range: RANGE.latinExt, url: require('@fontsource/outfit/files/outfit-latin-ext-500-normal.woff2') },
  { family: 'Outfit', weight: '500', style: 'normal', format: 'woff2', range: RANGE.latin, url: require('@fontsource/outfit/files/outfit-latin-500-normal.woff2') },
  { family: 'Outfit', weight: '600', style: 'normal', format: 'woff2', range: RANGE.latinExt, url: require('@fontsource/outfit/files/outfit-latin-ext-600-normal.woff2') },
  { family: 'Outfit', weight: '600', style: 'normal', format: 'woff2', range: RANGE.latin, url: require('@fontsource/outfit/files/outfit-latin-600-normal.woff2') },
  { family: 'Outfit', weight: '700', style: 'normal', format: 'woff2', range: RANGE.latinExt, url: require('@fontsource/outfit/files/outfit-latin-ext-700-normal.woff2') },
  { family: 'Outfit', weight: '700', style: 'normal', format: 'woff2', range: RANGE.latin, url: require('@fontsource/outfit/files/outfit-latin-700-normal.woff2') },

  // Source Serif 4 Variable (wght normal + italic: latin, latin-ext, cyrillic, greek)
  { family: 'Source Serif 4 Variable', weight: '200 900', style: 'normal', format: 'woff2-variations', range: RANGE.cyrillic, url: require('@fontsource-variable/source-serif-4/files/source-serif-4-cyrillic-wght-normal.woff2') },
  { family: 'Source Serif 4 Variable', weight: '200 900', style: 'normal', format: 'woff2-variations', range: RANGE.greek, url: require('@fontsource-variable/source-serif-4/files/source-serif-4-greek-wght-normal.woff2') },
  { family: 'Source Serif 4 Variable', weight: '200 900', style: 'normal', format: 'woff2-variations', range: RANGE.latinExt, url: require('@fontsource-variable/source-serif-4/files/source-serif-4-latin-ext-wght-normal.woff2') },
  { family: 'Source Serif 4 Variable', weight: '200 900', style: 'normal', format: 'woff2-variations', range: RANGE.latin, url: require('@fontsource-variable/source-serif-4/files/source-serif-4-latin-wght-normal.woff2') },
  { family: 'Source Serif 4 Variable', weight: '200 900', style: 'italic', format: 'woff2-variations', range: RANGE.cyrillic, url: require('@fontsource-variable/source-serif-4/files/source-serif-4-cyrillic-wght-italic.woff2') },
  { family: 'Source Serif 4 Variable', weight: '200 900', style: 'italic', format: 'woff2-variations', range: RANGE.greek, url: require('@fontsource-variable/source-serif-4/files/source-serif-4-greek-wght-italic.woff2') },
  { family: 'Source Serif 4 Variable', weight: '200 900', style: 'italic', format: 'woff2-variations', range: RANGE.latinExt, url: require('@fontsource-variable/source-serif-4/files/source-serif-4-latin-ext-wght-italic.woff2') },
  { family: 'Source Serif 4 Variable', weight: '200 900', style: 'italic', format: 'woff2-variations', range: RANGE.latin, url: require('@fontsource-variable/source-serif-4/files/source-serif-4-latin-wght-italic.woff2') },

  // IBM Plex Mono (400–600: latin, latin-ext, cyrillic)
  { family: 'IBM Plex Mono', weight: '400', style: 'normal', format: 'woff2', range: RANGE.cyrillic, url: require('@fontsource/ibm-plex-mono/files/ibm-plex-mono-cyrillic-400-normal.woff2') },
  { family: 'IBM Plex Mono', weight: '400', style: 'normal', format: 'woff2', range: RANGE.latinExt, url: require('@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-ext-400-normal.woff2') },
  { family: 'IBM Plex Mono', weight: '400', style: 'normal', format: 'woff2', range: RANGE.latin, url: require('@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2') },
  { family: 'IBM Plex Mono', weight: '500', style: 'normal', format: 'woff2', range: RANGE.cyrillic, url: require('@fontsource/ibm-plex-mono/files/ibm-plex-mono-cyrillic-500-normal.woff2') },
  { family: 'IBM Plex Mono', weight: '500', style: 'normal', format: 'woff2', range: RANGE.latinExt, url: require('@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-ext-500-normal.woff2') },
  { family: 'IBM Plex Mono', weight: '500', style: 'normal', format: 'woff2', range: RANGE.latin, url: require('@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-500-normal.woff2') },
  { family: 'IBM Plex Mono', weight: '600', style: 'normal', format: 'woff2', range: RANGE.cyrillic, url: require('@fontsource/ibm-plex-mono/files/ibm-plex-mono-cyrillic-600-normal.woff2') },
  { family: 'IBM Plex Mono', weight: '600', style: 'normal', format: 'woff2', range: RANGE.latinExt, url: require('@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-ext-600-normal.woff2') },
  { family: 'IBM Plex Mono', weight: '600', style: 'normal', format: 'woff2', range: RANGE.latin, url: require('@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-600-normal.woff2') },

  // Phone fonts lack IPA letters (ɪ ʌ ɒ ˈ); Charis SIL covers them.
  { family: 'Charis SIL', weight: '400', style: 'normal', format: 'woff2', range: RANGE.latinExt, url: require('@fontsource/charis-sil/files/charis-sil-latin-ext-400-normal.woff2') },
  { family: 'Charis SIL', weight: '400', style: 'normal', format: 'woff2', range: RANGE.latin, url: require('@fontsource/charis-sil/files/charis-sil-latin-400-normal.woff2') },
];

if (typeof document !== 'undefined' && !document.querySelector('style[data-phevere-fonts]')) {
  const style = document.createElement('style');
  style.setAttribute('data-phevere-fonts', '1');
  style.textContent = FACES.map(
    (f) =>
      `@font-face{font-family:${JSON.stringify(f.family)};font-style:${f.style};font-display:swap;font-weight:${f.weight};src:url(${JSON.stringify(f.url)}) format('${f.format}');unicode-range:${f.range};}`,
  ).join('\n');
  document.head.appendChild(style);
}
