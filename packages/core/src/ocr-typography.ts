/**
 * Typography recognition and restoration for in-place OCR text editing.
 *
 * Unlike loose bounding-box heuristics (`boxHeight * 0.74`), this estimates each line's
 * real ink bounds, baseline, foreground/background colours, font family, weight, italic
 * slant, and exact CSS font size directly from the screenshot pixels:
 *
 * 1. Extract a deskewed full-resolution patch for the line with a small background halo.
 * 2. Separate background (solid or vertical gradient) and foreground ink using perceptual
 *    colour distance + Otsu thresholding to build a soft anti-aliased ink alpha map and
 *    sample the core ink colour (excluding anti-aliased fringe pixels).
 * 3. Measure exact tight ink bounds (`inkTop..inkBottom`, `inkLeft..inkRight`) and use
 *    Canvas `TextMetrics` (`actualBoundingBoxAscent + actualBoundingBoxDescent`) on the
 *    known OCR text to calibrate CSS `fontSize` and exact alphabetic baseline `baselineY`.
 * 4. Run fast two-stage render-by-synthesis matching (Normalized Cross-Correlation on the
 *    ink alpha map across installed OS fonts, weights, styles, and fine size steps).
 */

import { isCjkChar, quadBounds, quadLength, quadThickness, type OcrLine } from './ocr-layout';

export interface LineTypography {
  /** Matched CSS font-family stack (primary matched face + matching generic fallback). */
  family: string;
  /** Matched primary family name (empty when generic fallback only). */
  primaryFamily: string;
  /** Matched CSS font-weight (300..800). */
  weight: number;
  /** Matched CSS font-style ('normal' | 'italic'). */
  style: 'normal' | 'italic';
  /** Calibrated CSS font size in image pixels. */
  size: number;
  /** Exact alphabetic baseline Y in line-local coordinates (from quad top edge). */
  baselineY: number;
  /** Tight ink bounds in line-local coordinates (along and across the line). */
  inkLeft: number;
  inkRight: number;
  inkTop: number;
  inkBottom: number;
  /** Background colour (top / uniform) and optional bottom gradient colour. */
  bg: string;
  bgBottom: string;
  /** Core foreground ink colour (anti-aliasing fringe excluded). */
  ink: string;
  /** Measured font classification hints. */
  isSerif: boolean;
  isMono: boolean;
  /** Natural-to-observed horizontal ratio (close to 1 when the font matches well). */
  scaleX: number;
  /** Best Normalized Cross-Correlation score in [-1, 1] (higher = stronger visual match). */
  score: number;
  /** Ink coverage fraction in [0, 1] (kept for compatibility with page-level fallbacks). */
  cover: number;
}

export interface InkAnalysis {
  alpha: Float32Array;
  w: number;
  h: number;
  bgTop: [number, number, number];
  bgBottom: [number, number, number];
  graded: boolean;
  ink: [number, number, number];
  inkOk: boolean;
  inkLeft: number;
  inkRight: number;
  inkTop: number;
  inkBottom: number;
  cover: number;
  strokeRatio: number;
  slantHint: boolean;
}

export const FALLBACK_SANS =
  '"Segoe UI", system-ui, -apple-system, Roboto, "Noto Sans", "Microsoft YaHei", "PingFang SC", sans-serif';
export const FALLBACK_SERIF =
  'Georgia, "Times New Roman", "Noto Serif", "Songti SC", SimSun, "Noto Serif CJK SC", serif';
export const FALLBACK_MONO =
  'Consolas, "Cascadia Mono", "SF Mono", Menlo, "Courier New", monospace';

type CandidateCategory = 'sans' | 'serif' | 'mono';

interface FontCandidate {
  name: string;
  stack: string;
  category: CandidateCategory;
  cjk: boolean;
}

const LATIN_CANDIDATES: FontCandidate[] = [
  { name: 'Segoe UI', stack: `"Segoe UI", ${FALLBACK_SANS}`, category: 'sans', cjk: false },
  { name: 'Arial', stack: `Arial, Helvetica, ${FALLBACK_SANS}`, category: 'sans', cjk: false },
  { name: 'Helvetica Neue', stack: `"Helvetica Neue", Helvetica, Arial, ${FALLBACK_SANS}`, category: 'sans', cjk: false },
  { name: 'Inter', stack: `Inter, ${FALLBACK_SANS}`, category: 'sans', cjk: false },
  { name: 'Roboto', stack: `Roboto, ${FALLBACK_SANS}`, category: 'sans', cjk: false },
  { name: 'Calibri', stack: `Calibri, ${FALLBACK_SANS}`, category: 'sans', cjk: false },
  { name: 'Verdana', stack: `Verdana, ${FALLBACK_SANS}`, category: 'sans', cjk: false },
  { name: 'Tahoma', stack: `Tahoma, ${FALLBACK_SANS}`, category: 'sans', cjk: false },
  { name: 'Trebuchet MS', stack: `"Trebuchet MS", ${FALLBACK_SANS}`, category: 'sans', cjk: false },
  { name: 'Noto Sans', stack: `"Noto Sans", ${FALLBACK_SANS}`, category: 'sans', cjk: false },
  { name: 'Liberation Sans', stack: `"Liberation Sans", ${FALLBACK_SANS}`, category: 'sans', cjk: false },
  { name: 'Times New Roman', stack: `"Times New Roman", ${FALLBACK_SERIF}`, category: 'serif', cjk: false },
  { name: 'Georgia', stack: `Georgia, ${FALLBACK_SERIF}`, category: 'serif', cjk: false },
  { name: 'Cambria', stack: `Cambria, ${FALLBACK_SERIF}`, category: 'serif', cjk: false },
  { name: 'Garamond', stack: `Garamond, ${FALLBACK_SERIF}`, category: 'serif', cjk: false },
  { name: 'Palatino Linotype', stack: `"Palatino Linotype", Palatino, ${FALLBACK_SERIF}`, category: 'serif', cjk: false },
  { name: 'Noto Serif', stack: `"Noto Serif", ${FALLBACK_SERIF}`, category: 'serif', cjk: false },
  { name: 'Consolas', stack: `Consolas, ${FALLBACK_MONO}`, category: 'mono', cjk: false },
  { name: 'Cascadia Mono', stack: `"Cascadia Mono", ${FALLBACK_MONO}`, category: 'mono', cjk: false },
  { name: 'Cascadia Code', stack: `"Cascadia Code", ${FALLBACK_MONO}`, category: 'mono', cjk: false },
  { name: 'Courier New', stack: `"Courier New", ${FALLBACK_MONO}`, category: 'mono', cjk: false },
  { name: 'JetBrains Mono', stack: `"JetBrains Mono", ${FALLBACK_MONO}`, category: 'mono', cjk: false },
  { name: 'Fira Code', stack: `"Fira Code", ${FALLBACK_MONO}`, category: 'mono', cjk: false },
  { name: 'Menlo', stack: `Menlo, ${FALLBACK_MONO}`, category: 'mono', cjk: false },
  { name: 'DejaVu Sans Mono', stack: `"DejaVu Sans Mono", ${FALLBACK_MONO}`, category: 'mono', cjk: false },
];

const CJK_CANDIDATES: FontCandidate[] = [
  { name: 'Microsoft YaHei', stack: `"Microsoft YaHei", ${FALLBACK_SANS}`, category: 'sans', cjk: true },
  { name: 'PingFang SC', stack: `"PingFang SC", ${FALLBACK_SANS}`, category: 'sans', cjk: true },
  { name: 'DengXian', stack: `DengXian, ${FALLBACK_SANS}`, category: 'sans', cjk: true },
  { name: 'SimHei', stack: `SimHei, ${FALLBACK_SANS}`, category: 'sans', cjk: true },
  { name: 'Noto Sans SC', stack: `"Noto Sans SC", "Noto Sans CJK SC", ${FALLBACK_SANS}`, category: 'sans', cjk: true },
  { name: 'Yu Gothic', stack: `"Yu Gothic", ${FALLBACK_SANS}`, category: 'sans', cjk: true },
  { name: 'Malgun Gothic', stack: `"Malgun Gothic", ${FALLBACK_SANS}`, category: 'sans', cjk: true },
  { name: 'SimSun', stack: `SimSun, ${FALLBACK_SERIF}`, category: 'serif', cjk: true },
  { name: 'Songti SC', stack: `"Songti SC", ${FALLBACK_SERIF}`, category: 'serif', cjk: true },
  { name: 'Noto Serif SC', stack: `"Noto Serif SC", "Noto Serif CJK SC", ${FALLBACK_SERIF}`, category: 'serif', cjk: true },
  { name: 'FangSong', stack: `FangSong, ${FALLBACK_SERIF}`, category: 'serif', cjk: true },
  { name: 'KaiTi', stack: `KaiTi, ${FALLBACK_SERIF}`, category: 'serif', cjk: true },
  { name: 'Yu Mincho', stack: `"Yu Mincho", ${FALLBACK_SERIF}`, category: 'serif', cjk: true },
];

const GENERIC_CANDIDATES: FontCandidate[] = [
  { name: '', stack: FALLBACK_SANS, category: 'sans', cjk: false },
  { name: '', stack: FALLBACK_SERIF, category: 'serif', cjk: false },
  { name: '', stack: FALLBACK_MONO, category: 'mono', cjk: false },
];

const rgbStr = (c: [number, number, number]) => `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
const lum = (c: [number, number, number]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

export function fontSpec(t: Pick<LineTypography, 'style' | 'weight' | 'size' | 'family'>): string {
  return `${t.style === 'italic' ? 'italic ' : ''}${t.weight} ${t.size}px ${t.family}`;
}

/** Dominant colour of a set of RGB samples in 12-level buckets, averaged within the winning bucket. */
function dominantColor(pts: [number, number, number][]): [number, number, number] {
  if (!pts.length) return [255, 255, 255];
  const buckets = new Map<number, { n: number; r: number; g: number; b: number }>();
  for (const p of pts) {
    const kr = Math.floor(p[0] / 12);
    const kg = Math.floor(p[1] / 12);
    const kb = Math.floor(p[2] / 12);
    const key = (kr << 10) | (kg << 5) | kb;
    const hit = buckets.get(key);
    if (hit) {
      hit.n++;
      hit.r += p[0];
      hit.g += p[1];
      hit.b += p[2];
    } else {
      buckets.set(key, { n: 1, r: p[0], g: p[1], b: p[2] });
    }
  }
  let best = { n: 0, r: 255, g: 255, b: 255 };
  for (const b of buckets.values()) if (b.n > best.n) best = b;
  return [Math.round(best.r / best.n), Math.round(best.g / best.n), Math.round(best.b / best.n)];
}

/** Perceptual colour distance against a background colour (keeps coloured text crisp on neutral backgrounds). */
function colorDist(r: number, g: number, b: number, bg: [number, number, number]): number {
  const dr = r - bg[0];
  const dg = g - bg[1];
  const db = b - bg[2];
  const weighted = Math.sqrt(0.30 * dr * dr + 0.59 * dg * dg + 0.11 * db * db);
  const peak = Math.max(Math.abs(dr), Math.abs(dg), Math.abs(db)) * 0.85;
  return Math.max(weighted, peak);
}

/** Otsu's threshold over a 256-bin histogram, clamped to a minimum contrast floor. */
function otsuThreshold(hist: Uint32Array, total: number, minThresh = 22): number {
  if (total <= 0) return minThresh;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0;
  let wB = 0;
  let bestVar = -1;
  let bestT = minThresh;
  for (let t = 0; t < 255; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const diff = mB - mF;
    const between = wB * wF * diff * diff;
    if (between > bestVar) {
      bestVar = between;
      bestT = t;
    }
  }
  return Math.max(minThresh, bestT);
}

/**
 * Separate foreground ink from background inside a deskewed line patch (`pad` pixels of outer
 * margin on every side), returning a continuous anti-aliased alpha mask, tight ink bounds,
 * core foreground colour, background colour(s), stroke-ratio, and italic slant cue.
 */
export function analyzeInkMask(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  padX = 0,
  padY = 0,
  vertical = false,
): InkAnalysis {
  const topSamples: [number, number, number][] = [];
  const botSamples: [number, number, number][] = [];
  const allBgSamples: [number, number, number][] = [];

  const innerX0 = Math.min(w - 1, Math.max(0, padX));
  const innerX1 = Math.max(innerX0 + 1, Math.min(w, w - padX));
  const innerY0 = Math.min(h - 1, Math.max(0, padY));
  const innerY1 = Math.max(innerY0 + 1, Math.min(h, h - padY));

  const rimBand = Math.max(1, Math.min(2, padY || 1));
  const strideX = Math.max(1, Math.floor(w / 80));
  const strideY = Math.max(1, Math.floor(h / 24));
  for (let y = 0; y < h; y++) {
    const isTopRim = y < rimBand;
    const isBotRim = y >= h - rimBand;
    const sampleInteriorRow = y % strideY === 0;
    for (let x = 0; x < w; x++) {
      const isSideRim = x < rimBand || x >= w - rimBand;
      if (!isTopRim && !isBotRim && !isSideRim && !(sampleInteriorRow && x % strideX === 0)) continue;
      const o = (y * w + x) * 4;
      // Ignore out-of-bounds transparent halo pixels (e.g. lines near image edges or rotated corners).
      if (rgba[o + 3] < 128) continue;
      const p: [number, number, number] = [rgba[o], rgba[o + 1], rgba[o + 2]];
      allBgSamples.push(p);
      if (y < h / 2) topSamples.push(p);
      else botSamples.push(p);
    }
  }

  const bgFlat = dominantColor(allBgSamples);
  const bgTopRaw = dominantColor(topSamples.length ? topSamples : allBgSamples);
  const bgBotRaw = dominantColor(botSamples.length ? botSamples : allBgSamples);
  const graded =
    topSamples.length >= 4 &&
    botSamples.length >= 4 &&
    Math.abs(bgTopRaw[0] - bgBotRaw[0]) +
      Math.abs(bgTopRaw[1] - bgBotRaw[1]) +
      Math.abs(bgTopRaw[2] - bgBotRaw[2]) >
      18;
  const bgTop: [number, number, number] = graded ? bgTopRaw : bgFlat;
  const bgBottom: [number, number, number] = graded ? bgBotRaw : bgFlat;

  const dists = new Float32Array(w * h);
  const hist = new Uint32Array(256);
  let innerCount = 0;
  for (let y = 0; y < h; y++) {
    const f = h > 1 ? y / (h - 1) : 0;
    const rowBg: [number, number, number] = graded
      ? [
          bgTop[0] + (bgBottom[0] - bgTop[0]) * f,
          bgTop[1] + (bgBottom[1] - bgTop[1]) * f,
          bgTop[2] + (bgBottom[2] - bgTop[2]) * f,
        ]
      : bgFlat;
    const inY = y >= innerY0 && y < innerY1;
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      if (rgba[o + 3] < 128) {
        dists[y * w + x] = 0;
        continue;
      }
      const d = colorDist(rgba[o], rgba[o + 1], rgba[o + 2], rowBg);
      dists[y * w + x] = d;
      if (inY && x >= innerX0 && x < innerX1) {
        hist[Math.min(255, Math.round(d))]++;
        innerCount++;
      }
    }
  }

  const thresh = otsuThreshold(hist, innerCount, 20);
  // Find 96th percentile of ink pixel distances so peak opacity catches true core pixels on thin 12-16px stems.
  let inkBinsTotal = 0;
  for (let i = Math.ceil(thresh); i < 256; i++) inkBinsTotal += hist[i];
  let peakDist = thresh + 24;
  if (inkBinsTotal > 0) {
    let acc = 0;
    const target = Math.max(1, Math.floor(inkBinsTotal * 0.96));
    for (let i = Math.ceil(thresh); i < 256; i++) {
      acc += hist[i];
      if (acc >= target) {
        peakDist = Math.max(thresh + 10, i);
        break;
      }
    }
  }

  // Compute core ink colour from the strongest inner stroke pixels (top ~4% of ink distances,
  // skipping the single most extreme outlier pixel so stray noise never skews the colour).
  // Even hairline 1px stems (small UI / italic / SimSun CJK) hit true full opacity at stroke junctions.
  const coreCandidates: { d: number; o: number }[] = [];
  let inkPixels = 0;
  for (let y = innerY0; y < innerY1; y++) {
    for (let x = innerX0; x < innerX1; x++) {
      const idx = y * w + x;
      if (rgba[idx * 4 + 3] < 128) continue;
      const d = dists[idx];
      if (d >= thresh) {
        inkPixels++;
        coreCandidates.push({ d, o: idx * 4 });
      }
    }
  }
  coreCandidates.sort((a, b) => b.d - a.d);
  const skipOutlier = coreCandidates.length >= 12 ? 1 : 0;
  const takeCount = Math.max(4, Math.min(48, Math.round(coreCandidates.length * 0.05)));
  const coreSlice = coreCandidates.slice(skipOutlier, skipOutlier + takeCount);

  const medianOf = (arr: number[]) => {
    if (!arr.length) return 0;
    arr.sort((a, b) => a - b);
    return arr[arr.length >> 1];
  };

  let ink: [number, number, number] = [
    medianOf(coreSlice.map((p) => rgba[p.o])),
    medianOf(coreSlice.map((p) => rgba[p.o + 1])),
    medianOf(coreSlice.map((p) => rgba[p.o + 2])),
  ];
  const avgBg: [number, number, number] = [
    Math.round((bgTop[0] + bgBottom[0]) / 2),
    Math.round((bgTop[1] + bgBottom[1]) / 2),
    Math.round((bgTop[2] + bgBottom[2]) / 2),
  ];
  const inkDist = coreSlice.length > 0 ? colorDist(ink[0], ink[1], ink[2], avgBg) : 0;
  const inkOk = inkDist >= 28;
  if (!inkOk) {
    ink = lum(avgBg) > 128 ? [24, 24, 24] : [242, 242, 242];
  }

  // Linear Porter-Duff alpha matte from noise floor to true core ink distance.
  // Preserves full anti-aliased stroke coverage so bold weights and thin descender tips stay intact.
  const noiseFloor = Math.min(10, thresh * 0.12);
  const fullDist = Math.max(20, inkOk ? inkDist : peakDist);
  const spanDist = Math.max(12, fullDist - noiseFloor);
  const alpha = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    if (rgba[i * 4 + 3] < 128) {
      alpha[i] = 0;
      continue;
    }
    const d = dists[i];
    alpha[i] = d <= noiseFloor ? 0 : Math.min(1, (d - noiseFloor) / spanDist);
  }

  // Tight vertical ink bounds: scan inside the OCR quad first, allowing seamless 0-gap
  // expansion into the halo if a glyph slightly overshot the PaddleOCR box.
  // Constant floor (independent of line length) prevents chopping a single descender on a wide line.
  const rowSum = new Float32Array(h);
  const rowCov = new Float32Array(h);
  const scanW = Math.max(1, innerX1 - innerX0);
  for (let y = 0; y < h; y++) {
    let s = 0;
    let c = 0;
    for (let x = innerX0; x < innerX1; x++) {
      const a = alpha[y * w + x];
      s += a;
      if (a >= 0.35) c++;
    }
    rowSum[y] = s;
    rowCov[y] = c / scanW;
  }

  const rowCut = 0.35;
  let inkTop = innerY0;
  while (inkTop < innerY1 - 1 && rowSum[inkTop] < rowCut) inkTop++;
  let inkBottom = innerY1 - 1;
  while (inkBottom > inkTop && rowSum[inkBottom] < rowCut) inkBottom--;

  // Allow contiguous outward expansion into halo if text touches the quad boundary.
  while (inkTop > 0 && rowSum[inkTop] >= rowCut && rowSum[inkTop - 1] >= rowCut) inkTop--;
  while (inkBottom < h - 1 && rowSum[inkBottom] >= rowCut && rowSum[inkBottom + 1] >= rowCut) inkBottom++;

  // Strip a detached full-width horizontal rule/underline at the very bottom if separated by a gap.
  if (inkBottom - inkTop >= 8 && rowCov[inkBottom] > 0.85) {
    let r = inkBottom;
    while (r > inkTop + 4 && rowCov[r] > 0.85) r--;
    if (r > inkTop + 4 && rowSum[r] < rowCut) {
      while (r > inkTop && rowSum[r] < rowCut) r--;
      if (r > inkTop + 3) inkBottom = r;
    }
  }

  // Tight horizontal ink bounds over [inkTop..inkBottom].
  const colSum = new Float32Array(w);
  for (let x = 0; x < w; x++) {
    let s = 0;
    for (let y = inkTop; y <= inkBottom; y++) s += alpha[y * w + x];
    colSum[x] = s;
  }
  const colCut = 0.35;
  let inkLeft = innerX0;
  while (inkLeft < innerX1 - 1 && colSum[inkLeft] < colCut) inkLeft++;
  let inkRight = innerX1 - 1;
  while (inkRight > inkLeft && colSum[inkRight] < colCut) inkRight--;
  while (inkLeft > 0 && colSum[inkLeft] >= colCut && colSum[inkLeft - 1] >= colCut) inkLeft--;
  while (inkRight < w - 1 && colSum[inkRight] >= colCut && colSum[inkRight + 1] >= colCut) inkRight++;

  const inkH = Math.max(1, inkBottom - inkTop + 1);
  const inkW = Math.max(1, inkRight - inkLeft + 1);

  // Horizontal stroke-run median normalized by glyph thickness (intrinsic bold indicator, works on 1-line shots).
  const glyphSpan = Math.max(1, vertical ? inkW : inkH);
  const runs: number[] = [];
  const yMid0 = inkTop + Math.floor(inkH * 0.2);
  const yMid1 = inkBottom - Math.floor(inkH * 0.15);
  for (let y = yMid0; y <= yMid1; y++) {
    let run = 0;
    for (let x = inkLeft; x <= inkRight + 1; x++) {
      if (x <= inkRight && alpha[y * w + x] >= 0.45) run++;
      else if (run > 0) {
        if (run <= glyphSpan * 0.45) runs.push(run);
        run = 0;
      }
    }
  }
  runs.sort((a, b) => a - b);
  const medStroke = runs.length ? runs[runs.length >> 1] : 0;
  const strokeRatio = medStroke / glyphSpan;

  // Shear projection energy cue for right-leaning italic slant (k > 0 aligns top-right leaning stems).
  let slantHint = false;
  if (inkH >= 9 && inkW >= 12) {
    const shearEnergy = (k: number): number => {
      const shiftMax = Math.ceil(Math.abs(k) * inkH) + 2;
      const bins = new Float32Array(inkW + shiftMax * 2);
      for (let dy = 0; dy < inkH; dy++) {
        const y = inkTop + dy;
        const shift = Math.round(k * dy) + shiftMax;
        for (let dx = 0; dx < inkW; dx++) {
          const a = alpha[y * w + inkLeft + dx];
          if (a > 0.1) bins[dx + shift] += a;
        }
      }
      let e = 0;
      for (let i = 0; i < bins.length; i++) e += bins[i] * bins[i];
      return e;
    };
    const e0 = shearEnergy(0);
    const ePos = Math.max(shearEnergy(0.16), shearEnergy(0.22), shearEnergy(0.28));
    const eNeg = Math.max(shearEnergy(-0.16), shearEnergy(-0.22));
    slantHint = e0 > 0 && ePos > e0 * 1.03 && ePos > eNeg * 1.04;
  }

  const cover = inkPixels / Math.max(1, innerCount);
  return {
    alpha,
    w,
    h,
    bgTop,
    bgBottom,
    graded,
    ink,
    inkOk,
    inkLeft,
    inkRight,
    inkTop,
    inkBottom,
    cover,
    strokeRatio,
    slantHint,
  };
}

let cachedLatinFonts: FontCandidate[] | null = null;
let cachedCjkFonts: FontCandidate[] | null = null;

/** Detect which candidate faces are actually installed on this host (cached once per session). */
export function detectInstalledFonts(ctx: CanvasRenderingContext2D, cjk: boolean): FontCandidate[] {
  if (cjk && cachedCjkFonts) return cachedCjkFonts;
  if (!cjk && cachedLatinFonts) return cachedLatinFonts;

  const probe = cjk ? '中文测试字体宽度永国Abg123' : 'mmmmmmmmmmlli1W@#gjpq0O';
  const baseFamilies = ['monospace', 'serif', 'sans-serif'] as const;
  const baseWidths = baseFamilies.map((g) => {
    ctx.font = `400 72px ${g}`;
    return ctx.measureText(probe).width;
  });

  const pool = cjk ? CJK_CANDIDATES : LATIN_CANDIDATES;
  const seenSig = new Set<string>();
  const installed: FontCandidate[] = [];
  for (const cand of pool) {
    const widths = baseFamilies.map((g) => {
      ctx.font = `400 72px "${cand.name}", ${g}`;
      return ctx.measureText(probe).width;
    });
    const differs = widths.some((w, i) => Math.abs(w - baseWidths[i]) > 0.2);
    if (!differs) continue;
    // CJK and monospace faces often share fixed advance widths (e.g. 0.60em across Courier/Fira/JetBrains/Menlo),
    // so key them by name instead of advance-width signature to keep all installed coding/CJK faces eligible.
    const sig = cjk || cand.category === 'mono' ? cand.name : widths.map((w) => Math.round(w * 2)).join(',');
    if (seenSig.has(sig)) continue;
    seenSig.add(sig);
    installed.push(cand);
  }
  const result = installed.length ? installed : GENERIC_CANDIDATES;
  if (cjk) cachedCjkFonts = result;
  else cachedLatinFonts = result;
  return result;
}

/** Zero-mean Normalized Cross-Correlation + mean-density delta between two alpha maps over an aligned window. */
export function computeNcc(
  obs: Float32Array,
  obsW: number,
  obsX0: number,
  obsY0: number,
  winW: number,
  winH: number,
  ren: Uint8ClampedArray,
  renW: number,
  renH: number,
  renX0: number,
  renY0: number,
  stepX = 1,
): number {
  return computeNccStats(obs, obsW, obsX0, obsY0, winW, winH, ren, renW, renH, renX0, renY0, stepX).ncc;
}

function computeNccStats(
  obs: Float32Array,
  obsW: number,
  obsX0: number,
  obsY0: number,
  winW: number,
  winH: number,
  ren: Uint8ClampedArray,
  renW: number,
  renH: number,
  renX0: number,
  renY0: number,
  stepX = 1,
  obsPre?: { mean: number; varSum: number; count: number },
): { ncc: number; meanA: number; meanB: number } {
  let n = obsPre ? obsPre.count : 0;
  let sumA = 0;
  let sumB = 0;
  for (let y = 0; y < winH; y++) {
    const oy = (obsY0 + y) * obsW;
    const ry = renY0 + y;
    const rowInRen = ry >= 0 && ry < renH;
    const rOff = ry * renW;
    for (let x = 0; x < winW; x += stepX) {
      if (!obsPre) {
        sumA += obs[oy + obsX0 + x];
        n++;
      }
      const rx = renX0 + x;
      if (rowInRen && rx >= 0 && rx < renW) sumB += ren[(rOff + rx) * 4 + 3] / 255;
    }
  }
  if (n < 4) return { ncc: -1, meanA: 0, meanB: 0 };
  const meanA = obsPre ? obsPre.mean : sumA / n;
  const meanB = sumB / n;
  let cov = 0;
  let varA = obsPre ? obsPre.varSum : 0;
  let varB = 0;
  for (let y = 0; y < winH; y++) {
    const oy = (obsY0 + y) * obsW;
    const ry = renY0 + y;
    const rowInRen = ry >= 0 && ry < renH;
    const rOff = ry * renW;
    for (let x = 0; x < winW; x += stepX) {
      const da = obs[oy + obsX0 + x] - meanA;
      const rx = renX0 + x;
      const b = rowInRen && rx >= 0 && rx < renW ? ren[(rOff + rx) * 4 + 3] / 255 : 0;
      const db = b - meanB;
      cov += da * db;
      if (!obsPre) varA += da * da;
      varB += db * db;
    }
  }
  const denom = Math.sqrt(varA * varB);
  return { ncc: denom > 1e-6 ? cov / denom : -1, meanA, meanB };
}

interface CalibratedMetrics {
  size: number;
  sizeByHeight: number;
  sizeByWidth: number;
  ascRatio: number;
  predWidth: number;
  widthRatio: number;
  aspectErr: number;
  refLeft: number;
}

/**
 * Calibrate exact CSS fontSize from observed tight ink bounds using Canvas TextMetrics
 * on the exact OCR text. `inkW` is typically 8-15x larger than `inkH`, so `sizeByWidth`
 * avoids ±0.5px vertical quantization causing 4-6px horizontal phase drift across the line
 * whenever `sizeByWidth` agrees with `sizeByHeight`.
 */
function calibrateForCandidate(
  ctx: CanvasRenderingContext2D,
  text: string,
  family: string,
  weight: number,
  style: 'normal' | 'italic',
  inkH: number,
  inkW: number,
): CalibratedMetrics {
  const refSize = 100;
  ctx.font = `${style === 'italic' ? 'italic ' : ''}${weight} ${refSize}px ${family}`;
  const m = ctx.measureText(text);
  const hasActual =
    typeof m.actualBoundingBoxAscent === 'number' &&
    typeof m.actualBoundingBoxDescent === 'number' &&
    m.actualBoundingBoxAscent + m.actualBoundingBoxDescent > 5;
  const refAsc = hasActual ? m.actualBoundingBoxAscent : refSize * 0.72;
  const refDesc = hasActual ? Math.max(0, m.actualBoundingBoxDescent) : /[gjpqy,;_]/.test(text) ? refSize * 0.21 : 0;
  const refH = Math.max(10, refAsc + refDesc);
  const refLeft = hasActual && typeof m.actualBoundingBoxLeft === 'number' ? m.actualBoundingBoxLeft : 0;
  const refRight = hasActual && typeof m.actualBoundingBoxRight === 'number' ? m.actualBoundingBoxRight : m.width;
  const refW = Math.max(1, refLeft + refRight);

  const sizeByHeight = Math.max(5, Math.min(400, (inkH * refSize) / refH));
  const sizeByWidth = Math.max(5, Math.min(400, (inkW * refSize) / refW));
  const aspectRatio = sizeByWidth / sizeByHeight;
  const aspectErr = Math.abs(aspectRatio - 1);

  // When the line is wide enough and width/height agree within ~14%, prefer the far higher-precision
  // width-calibrated size (snapped to an integer when within 0.15px, matching OS hinting/bitmap strikes).
  let size = sizeByHeight;
  if (inkW >= inkH * 2.2 && aspectErr <= 0.14) {
    size = sizeByWidth;
    const nearest = Math.round(size);
    if (Math.abs(size - nearest) <= 0.16) size = nearest;
  }
  const predWidth = (refW * size) / refSize;
  const widthRatio = predWidth > 0 ? inkW / predWidth : 1;
  return {
    size,
    sizeByHeight,
    sizeByWidth,
    ascRatio: refAsc / refH,
    predWidth,
    widthRatio,
    aspectErr,
    refLeft: (refLeft * size) / refSize,
  };
}

function isMostlyCjk(text: string): boolean {
  let cjk = 0;
  let letters = 0;
  for (const ch of text) {
    if (isCjkChar(ch)) {
      cjk++;
      letters++;
    } else if (/[\p{L}\p{N}]/u.test(ch)) {
      letters++;
    }
  }
  return letters > 0 && cjk >= letters * 0.45;
}

/** Extract a deskewed horizontal patch of the line directly from the full-resolution image. */
export function extractDeskewedLinePatch(
  img: CanvasImageSource,
  imgNaturalW: number,
  imgNaturalH: number,
  pageW: number,
  pageH: number,
  line: OcrLine,
): { rgba: Uint8ClampedArray; w: number; h: number; padX: number; padY: number; scale: number } | null {
  if (!imgNaturalW || !imgNaturalH || !pageW || !pageH) return null;
  const sx = imgNaturalW / pageW;
  const sy = imgNaturalH / pageH;
  const avgScale = (sx + sy) / 2;

  if (line.vertical) {
    const b = quadBounds(line.quad);
    const natW = Math.max(1, b.width * sx);
    const natH = Math.max(1, b.height * sy);
    const down = Math.min(1, 1024 / Math.max(natW, natH));
    const scale = avgScale * down;
    const padX = Math.max(2, Math.round(b.width * 0.14 * scale));
    const padY = Math.max(2, Math.round(b.width * 0.14 * scale));
    const w = Math.max(4, Math.round(b.width * scale) + padX * 2);
    const h = Math.max(4, Math.round(b.height * scale) + padY * 2);
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.save();
    ctx.translate(padX, padY);
    ctx.scale(scale, scale);
    ctx.translate(-b.x, -b.y);
    ctx.drawImage(img, 0, 0, pageW, pageH);
    ctx.restore();
    return { rgba: ctx.getImageData(0, 0, w, h).data, w, h, padX, padY, scale };
  }

  const q = line.quad;
  const len = quadLength(q);
  const th = quadThickness(q);
  if (len < 2 || th < 2) return null;

  // Cap patch pixel dimensions to keep extraction & NCC fast even on huge 4K headlines.
  const maxDim = 640;
  const natLen = len * avgScale;
  const natTh = th * avgScale;
  const down = Math.min(1, maxDim / Math.max(natLen, natTh, 1));
  const scale = avgScale * down;

  const padX = Math.max(3, Math.round(th * 0.18 * scale));
  const padY = Math.max(3, Math.round(th * 0.22 * scale));
  const w = Math.max(8, Math.round(len * scale) + padX * 2);
  const h = Math.max(8, Math.round(th * scale) + padY * 2);

  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  const angle = Math.atan2(q[1][1] - q[0][1], q[1][0] - q[0][0]);
  ctx.save();
  ctx.translate(padX, padY);
  ctx.scale(scale, scale);
  ctx.rotate(-angle);
  ctx.translate(-q[0][0], -q[0][1]);
  ctx.drawImage(img, 0, 0, pageW, pageH);
  ctx.restore();

  return { rgba: ctx.getImageData(0, 0, w, h).data, w, h, padX, padY, scale };
}

/** Shared scratch canvas for rendering candidate glyphs during matching. */
let scratchCanvas: HTMLCanvasElement | null = null;
let scratchCtx: CanvasRenderingContext2D | null = null;

function getScratch(w: number, h: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  if (typeof document === 'undefined') return null;
  if (!scratchCanvas) {
    scratchCanvas = document.createElement('canvas');
    scratchCtx = scratchCanvas.getContext('2d', { willReadFrequently: true });
  }
  if (!scratchCtx) return null;
  if (scratchCanvas.width < w || scratchCanvas.height < h) {
    scratchCanvas.width = Math.max(scratchCanvas.width, w);
    scratchCanvas.height = Math.max(scratchCanvas.height, h);
  }
  return { canvas: scratchCanvas, ctx: scratchCtx };
}

function releaseScratch(): void {
  if (!scratchCanvas) return;
  // Shrink backing buffer so large atlases are not retained in GPU/RAM after matching finishes.
  if (scratchCanvas.width > 256 || scratchCanvas.height > 256) {
    scratchCanvas.width = 1;
    scratchCanvas.height = 1;
  }
}

/**
 * Estimate complete typography (family, weight, italic, calibrated fontSize, exact baseline,
 * foreground & background colours) for a recognised OCR line.
 */
export function estimateLineTypography(
  img: CanvasImageSource,
  imgNaturalW: number,
  imgNaturalH: number,
  pageW: number,
  pageH: number,
  line: OcrLine,
  opts: { preferredFamily?: string; fastOnly?: boolean } = {},
): LineTypography | null {
  try {
    return estimateLineTypographyInner(img, imgNaturalW, imgNaturalH, pageW, pageH, line, opts);
  } finally {
    releaseScratch();
  }
}

function estimateLineTypographyInner(
  img: CanvasImageSource,
  imgNaturalW: number,
  imgNaturalH: number,
  pageW: number,
  pageH: number,
  line: OcrLine,
  opts: { preferredFamily?: string; fastOnly?: boolean } = {},
): LineTypography | null {
  let patch: ReturnType<typeof extractDeskewedLinePatch> = null;
  try {
    patch = extractDeskewedLinePatch(img, imgNaturalW, imgNaturalH, pageW, pageH, line);
  } catch {
    return null;
  }
  if (!patch) return null;

  const { rgba, w, h, padX, padY, scale } = patch;
  const ink = analyzeInkMask(rgba, w, h, padX, padY, line.vertical);
  const bg = rgbStr(ink.bgTop);
  const bgBottom = rgbStr(ink.bgBottom);
  const inkStr = rgbStr(ink.ink);

  const inkLeft = (ink.inkLeft - padX) / scale;
  const inkRight = (ink.inkRight + 1 - padX) / scale;
  const inkTop = (ink.inkTop - padY) / scale;
  const inkBottom = (ink.inkBottom + 1 - padY) / scale;
  const inkW = Math.max(1, ink.inkRight - ink.inkLeft + 1);
  const inkH = Math.max(1, ink.inkBottom - ink.inkTop + 1);

  const text = (line.text || '').trim();
  const cjk = isMostlyCjk(text);
  const th = line.vertical ? quadBounds(line.quad).width : quadThickness(line.quad);
  const fallbackSize = line.vertical ? Math.max(5, th * 0.8) : Math.max(5, th * 0.74);

  // Vertical lines or very tiny / empty / low-contrast fragments use box-thickness calibration.
  if (line.vertical || !text || !ink.inkOk || inkH < 7 || inkW < 4) {
    const roughWeight = ink.strokeRatio >= 0.145 ? 700 : 400;
    const baseY = line.vertical
      ? inkTop + (inkBottom - inkTop) * 0.86
      : inkH < 7
        ? th * 0.74
        : inkTop + (inkBottom - inkTop) * (cjk ? 0.86 : 0.78);
    return {
      family: FALLBACK_SANS,
      primaryFamily: '',
      weight: roughWeight,
      style: 'normal',
      size: fallbackSize,
      baselineY: baseY,
      inkLeft,
      inkRight,
      inkTop,
      inkBottom,
      bg,
      bgBottom,
      ink: inkStr,
      isSerif: false,
      isMono: false,
      scaleX: 1,
      score: 0,
      cover: ink.cover,
    };
  }

  const margin = 4;
  const slotW = Math.min(720, inkW + margin * 2);
  const slotH = Math.min(200, inkH + margin * 2);
  const winW = Math.min(inkW, slotW - margin * 2);
  const winH = Math.min(inkH, slotH - margin * 2);
  const scratch = getScratch(slotW, slotH);
  if (!scratch) {
    return {
      family: FALLBACK_SANS,
      primaryFamily: '',
      weight: ink.strokeRatio >= 0.145 ? 700 : 400,
      style: 'normal',
      size: fallbackSize,
      baselineY: inkTop + (inkBottom - inkTop) * 0.78,
      inkLeft,
      inkRight,
      inkTop,
      inkBottom,
      bg,
      bgBottom,
      ink: inkStr,
      isSerif: false,
      isMono: false,
      scaleX: 1,
      score: 0,
      cover: ink.cover,
    };
  }

  const candidates = detectInstalledFonts(scratch.ctx, cjk);
  const initStyle: 'normal' | 'italic' = !cjk && ink.slantHint ? 'italic' : 'normal';
  const stepX = Math.max(1, Math.floor(winW / 140));

  // Precompute observed ink mean and variance once for the entire line.
  let obsSum = 0;
  let obsCount = 0;
  for (let y = 0; y < winH; y++) {
    const oy = (ink.inkTop + y) * w;
    for (let x = 0; x < winW; x += stepX) {
      obsSum += ink.alpha[oy + ink.inkLeft + x];
      obsCount++;
    }
  }
  const obsMean = obsCount > 0 ? obsSum / obsCount : 0;
  let obsVarSum = 0;
  for (let y = 0; y < winH; y++) {
    const oy = (ink.inkTop + y) * w;
    for (let x = 0; x < winW; x += stepX) {
      const d = ink.alpha[oy + ink.inkLeft + x] - obsMean;
      obsVarSum += d * d;
    }
  }
  const obsPre = { mean: obsMean, varSum: obsVarSum, count: obsCount };

  interface BatchJob {
    cand: FontCandidate;
    weight: number;
    style: 'normal' | 'italic';
    sizeMul: number;
    scX: number;
    ratio: number;
    aspectErr: number;
    sizePx: number;
    ascRatio: number;
    ascPx: number;
    leftPad: number;
  }

  interface ScoredJob {
    cand: FontCandidate;
    weight: number;
    style: 'normal' | 'italic';
    score: number;
    rawNcc: number;
    sizePx: number;
    ascRatio: number;
    scaleX: number;
    dx: number;
    dy: number;
  }

  const buildJobs = (
    specs: { cand: FontCandidate; weight: number; style: 'normal' | 'italic'; sizeMul?: number; allowStretch?: boolean }[],
  ): BatchJob[] => {
    const jobs: BatchJob[] = [];
    const seen = new Set<string>();
    const ctx = scratch.ctx;
    for (const sp of specs) {
      const sizeMul = sp.sizeMul ?? 1;
      const cal = calibrateForCandidate(ctx, text, sp.cand.stack, sp.weight, sp.style, inkH, inkW);
      const sizePx = Math.max(5, cal.size * sizeMul);
      const predW = cal.predWidth * sizeMul;
      const ratio = predW > 0 ? inkW / predW : 1;
      if (ratio < 0.65 || ratio > 1.48) continue;

      ctx.font = `${sp.style === 'italic' ? 'italic ' : ''}${sp.weight} ${sizePx}px ${sp.cand.stack}`;
      const m = ctx.measureText(text);
      const ascPx =
        typeof m.actualBoundingBoxAscent === 'number' && m.actualBoundingBoxAscent > 1
          ? m.actualBoundingBoxAscent
          : sizePx * cal.ascRatio;
      const leftPad = typeof m.actualBoundingBoxLeft === 'number' ? m.actualBoundingBoxLeft : 0;

      const scales = [1];
      if (sp.allowStretch !== false && Math.abs(ratio - 1) > 0.025 && Math.abs(ratio - 1) <= 0.22) {
        scales.push(ratio);
      }
      for (const scX of scales) {
        const key = `${sp.cand.name}|${sp.weight}|${sp.style}|${Math.round(sizePx * 10)}|${Math.round(scX * 100)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        jobs.push({
          cand: sp.cand,
          weight: sp.weight,
          style: sp.style,
          sizeMul,
          scX,
          ratio,
          aspectErr: cal.aspectErr,
          sizePx,
          ascRatio: cal.ascRatio,
          ascPx,
          leftPad,
        });
      }
    }
    return jobs;
  };

  /**
   * Render a stage of candidates in vertical atlas chunks capped at <= 2048px tall
   * (safe on iOS WKWebView / Android WebView) with one getImageData readback per chunk.
   */
  const evalBatch = (jobs: BatchJob[], maxDxCap = 1): ScoredJob[] => {
    if (!jobs.length) return [];
    const perChunk = Math.max(1, Math.floor(2048 / Math.max(1, slotH)));
    const out: ScoredJob[] = [];
    for (let offset = 0; offset < jobs.length; offset += perChunk) {
      const slice = jobs.slice(offset, offset + perChunk);
      const totalH = slice.length * slotH;
      const atlas = getScratch(slotW, totalH);
      if (!atlas) return out;
      const ctx = atlas.ctx;
      ctx.clearRect(0, 0, slotW, totalH);
      for (let i = 0; i < slice.length; i++) {
        const j = slice[i];
        const yBase = i * slotH;
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, yBase, slotW, slotH);
        ctx.clip();
        ctx.font = `${j.style === 'italic' ? 'italic ' : ''}${j.weight} ${j.sizePx}px ${j.cand.stack}`;
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'alphabetic';
        ctx.translate(margin, yBase + margin + j.ascPx);
        if (j.scX !== 1) ctx.scale(j.scX, 1);
        ctx.fillText(text, j.leftPad, 0);
        ctx.restore();
      }
      const renData = ctx.getImageData(0, 0, slotW, totalH).data;
      for (let i = 0; i < slice.length; i++) {
        const j = slice[i];
        const yBase = i * slotH;
        let bestCombined = -2;
        let bestRaw = -2;
        let bestDx = 0;
        let bestDy = 0;
        const maxDx = j.scX === 1 ? maxDxCap : 1;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -maxDx; dx <= maxDx; dx++) {
            const st = computeNccStats(
              ink.alpha,
              w,
              ink.inkLeft,
              ink.inkTop,
              winW,
              winH,
              renData,
              slotW,
              totalH,
              margin + dx,
              yBase + margin + dy,
              stepX,
              obsPre,
            );
            // Penalise ink-density mismatch so bold vs regular weights separate sharply.
            const combined = st.ncc - Math.abs(st.meanB - st.meanA) * 0.45;
            if (combined > bestCombined) {
              bestCombined = combined;
              bestRaw = st.ncc;
              bestDx = dx;
              bestDy = dy;
            }
          }
        }
        const stretchPenalty =
          (j.scX === 1 ? Math.abs(j.ratio - 1) * 0.1 : Math.abs(j.scX - 1) * 0.32) + j.aspectErr * 0.12;
        const prefBonus = opts.preferredFamily && j.cand.name === opts.preferredFamily ? 0.012 : 0;
        out.push({
          cand: j.cand,
          weight: j.weight,
          style: j.style,
          score: bestCombined - stretchPenalty + prefBonus,
          rawNcc: bestRaw,
          sizePx: j.sizePx,
          ascRatio: j.ascRatio,
          scaleX: j.scX,
          dx: bestDx,
          dy: bestDy,
        });
      }
    }
    return out;
  };

  // Fast path for huge pages when the same script's dominant family is already known;
  // falls through to full matching if the line looks like a different face (e.g. a code block).
  if (opts.fastOnly && opts.preferredFamily) {
    const pref = candidates.find((c) => c.name === opts.preferredFamily);
    if (pref) {
      const fastScored = evalBatch(
        buildJobs([
          { cand: pref, weight: 400, style: initStyle },
          { cand: pref, weight: 700, style: initStyle },
        ]),
      );
      fastScored.sort((a, b) => b.score - a.score);
      const r = fastScored[0];
      if (r && r.rawNcc >= 0.72) {
        const sizeImg = r.sizePx / scale;
        scratch.ctx.font = `${r.style === 'italic' ? 'italic ' : ''}${r.weight} ${r.sizePx}px ${pref.stack}`;
        const fm = scratch.ctx.measureText(text);
        const fastAsc =
          typeof fm.actualBoundingBoxAscent === 'number' && fm.actualBoundingBoxAscent > 1
            ? fm.actualBoundingBoxAscent
            : r.sizePx * r.ascRatio;
        const baselineY = (ink.inkTop + fastAsc - r.dy - padY) / scale;
        return {
          family: pref.stack,
          primaryFamily: pref.name,
          weight: r.weight,
          style: r.style,
          size: sizeImg,
          baselineY,
          inkLeft: (ink.inkLeft - r.dx - padX) / scale,
          inkRight,
          inkTop,
          inkBottom,
          bg,
          bgBottom,
          ink: inkStr,
          isSerif: pref.category === 'serif',
          isMono: pref.category === 'mono',
          scaleX: Math.max(0.88, Math.min(1.12, r.scaleX)),
          score: r.rawNcc,
          cover: ink.cover,
        };
      }
    }
  }

  // Stage 1 (Coarse): test Regular (400) and Bold (700) at natural width across installed families in ONE atlas readback.
  const coarseSpecs: { cand: FontCandidate; weight: number; style: 'normal' | 'italic'; allowStretch: boolean }[] = [];
  const ranked = candidates
    .map((cand) => {
      const cal4 = calibrateForCandidate(scratch.ctx, text, cand.stack, 400, initStyle, inkH, inkW);
      const cal7 = calibrateForCandidate(scratch.ctx, text, cand.stack, 700, initStyle, inkH, inkW);
      return { cand, ratioErr: Math.min(cal4.aspectErr, cal7.aspectErr) };
    })
    .sort((a, b) => a.ratioErr - b.ratioErr)
    .slice(0, 14);

  for (const { cand } of ranked) {
    coarseSpecs.push({ cand, weight: 400, style: initStyle, allowStretch: false });
    coarseSpecs.push({ cand, weight: 700, style: initStyle, allowStretch: false });
    if (initStyle === 'italic') {
      coarseSpecs.push({ cand, weight: 400, style: 'normal', allowStretch: false });
      coarseSpecs.push({ cand, weight: 700, style: 'normal', allowStretch: false });
    }
  }
  const coarse = evalBatch(buildJobs(coarseSpecs), 1);
  coarse.sort((a, b) => b.score - a.score);

  // Stage 2 (Fine): refine weight, italic style, and subpixel size across top 3 families in ONE atlas readback.
  const topFamilies: FontCandidate[] = [];
  for (const tr of coarse) {
    if (!topFamilies.some((f) => f.name === tr.cand.name)) topFamilies.push(tr.cand);
    if (topFamilies.length >= 3) break;
  }

  // Canonical weight order ensures 400 wins ties over 300/500 and 700 wins ties over 600
  // on faces that only ship Regular and Bold.
  const weightsToTry = cjk ? [400, 700, 600] : [400, 700, 600, 500, 300];
  const stylesToTry: ('normal' | 'italic')[] = cjk ? ['normal'] : ['normal', 'italic'];
  const fineSpecs: { cand: FontCandidate; weight: number; style: 'normal' | 'italic'; sizeMul?: number; allowStretch?: boolean }[] = [];
  topFamilies.forEach((cand, idx) => {
    const famLead = coarse.find((c) => c.cand.name === cand.name);
    for (const style of idx < 2 || ink.slantHint ? stylesToTry : [famLead?.style || 'normal']) {
      for (const weight of weightsToTry) {
        fineSpecs.push({ cand, weight, style, sizeMul: 1, allowStretch: idx < 2 });
      }
    }
    if (famLead && idx < 2) {
      for (const mul of [0.92, 0.96, 0.98, 1.02, 1.05, 1.09]) {
        fineSpecs.push({ cand, weight: famLead.weight, style: famLead.style, sizeMul: mul, allowStretch: false });
      }
    }
  });
  const fine = evalBatch(buildJobs(fineSpecs), 2);
  const allScored = [...coarse, ...fine];
  // Stable selection preserving canonical weight priority when scores are nearly identical (< 1e-4).
  let best: ScoredJob = allScored[0] || {
    cand: GENERIC_CANDIDATES[0],
    weight: 400,
    style: 'normal',
    score: 0,
    rawNcc: 0,
    sizePx: fallbackSize * scale,
    ascRatio: 0.78,
    scaleX: 1,
    dx: 0,
    dy: 0,
  };
  for (const s of allScored) {
    if (s.score > best.score + 1e-4) best = s;
  }

  const sizeImg = Math.max(4, best.sizePx / scale);
  // Exact alphabetic baseline Y from the matched candidate's own ascent + subpixel dy refinement.
  scratch.ctx.font = `${best.style === 'italic' ? 'italic ' : ''}${best.weight} ${best.sizePx}px ${best.cand.stack}`;
  const finalM = scratch.ctx.measureText(text);
  const finalAsc =
    typeof finalM.actualBoundingBoxAscent === 'number' && finalM.actualBoundingBoxAscent > 1
      ? finalM.actualBoundingBoxAscent
      : best.sizePx * best.ascRatio;
  const baselineY = (ink.inkTop + finalAsc - best.dy - padY) / scale;
  const adjInkLeft = (ink.inkLeft - best.dx - padX) / scale;

  // Recover exact true ink colour by measuring the matched font's own peak same-polarity
  // DirectWrite/Skia rendering coverage (`peakRef`). On hairline 12-18px UI / italic / SimSun
  // strokes where even pure #000 on #fff peaks below 100% opacity, scaling `(ink - bg)` by
  // `1 / peakRef` restores the exact CSS colour without any sensitivity to subpixel shifts.
  let finalInkStr = inkStr;
  if (ink.inkOk && best.rawNcc >= 0.72) {
    const sc = getScratch(slotW, slotH);
    if (sc) {
      const sctx = sc.ctx;
      const avgBg: [number, number, number] = [
        (ink.bgTop[0] + ink.bgBottom[0]) / 2,
        (ink.bgTop[1] + ink.bgBottom[1]) / 2,
        (ink.bgTop[2] + ink.bgBottom[2]) / 2,
      ];
      const lightBg = lum(avgBg) > 128;
      sctx.save();
      sctx.fillStyle = lightBg ? '#ffffff' : '#000000';
      sctx.fillRect(0, 0, slotW, slotH);
      sctx.font = `${best.style === 'italic' ? 'italic ' : ''}${best.weight} ${best.sizePx}px ${best.cand.stack}`;
      sctx.fillStyle = lightBg ? '#000000' : '#ffffff';
      sctx.textAlign = 'left';
      sctx.textBaseline = 'alphabetic';
      const leftPad = typeof finalM.actualBoundingBoxLeft === 'number' ? finalM.actualBoundingBoxLeft : 0;
      sctx.translate(margin, margin + finalAsc);
      if (best.scaleX !== 1) sctx.scale(best.scaleX, 1);
      sctx.fillText(text, leftPad, 0);
      sctx.restore();
      const rd = sctx.getImageData(0, 0, slotW, slotH).data;
      const covs: number[] = [];
      for (let y = 0; y < slotH; y++) {
        for (let x = 0; x < slotW; x++) {
          const o = (y * slotW + x) * 4;
          const gray = 0.299 * rd[o] + 0.587 * rd[o + 1] + 0.114 * rd[o + 2];
          const cov = lightBg ? (255 - gray) / 255 : gray / 255;
          if (cov >= 0.25) covs.push(cov);
        }
      }
      if (covs.length >= 6) {
        covs.sort((a, b) => b - a);
        const skip = covs.length >= 12 ? 1 : 0;
        const take = Math.max(4, Math.min(48, Math.round(covs.length * 0.05)));
        const peakRef = covs[skip + (take >> 1)];
        if (peakRef >= 0.35 && peakRef < 0.99) {
          const gain = Math.min(1.85, 1 / peakRef);
          const rec: [number, number, number] = [
            Math.max(0, Math.min(255, Math.round(avgBg[0] + (ink.ink[0] - avgBg[0]) * gain))),
            Math.max(0, Math.min(255, Math.round(avgBg[1] + (ink.ink[1] - avgBg[1]) * gain))),
            Math.max(0, Math.min(255, Math.round(avgBg[2] + (ink.ink[2] - avgBg[2]) * gain))),
          ];
          if (colorDist(rec[0], rec[1], rec[2], avgBg) >= 28) {
            finalInkStr = rgbStr(rec);
          }
        }
      }
    }
  }

  return {
    family: best.cand.stack,
    primaryFamily: best.cand.name,
    weight: best.weight,
    style: best.style,
    size: sizeImg,
    baselineY,
    inkLeft: adjInkLeft,
    inkRight,
    inkTop,
    inkBottom,
    bg,
    bgBottom,
    ink: finalInkStr,
    isSerif: best.cand.category === 'serif',
    isMono: best.cand.category === 'mono',
    scaleX: Math.max(0.88, Math.min(1.12, best.scaleX)),
    score: best.rawNcc,
    cover: ink.cover,
  };
}
