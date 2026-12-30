/**
 * Screen capture helpers (docs/OCR_CONTEXT_CAPTURE.md Phase 1).
 * Uses Electron desktopCapturer + nativeImage.crop — portable, no native deps.
 */

import { desktopCapturer, screen, nativeImage, NativeImage } from 'electron';
import { createHash } from 'crypto';
import { ContextBounds } from './context-capture';
import { wrapConsole } from '../logger';
import {
  ensureMacScreenRecordingForCapture,
  getMacScreenRecordingStatus,
  promptOpenMacScreenRecordingSettings,
} from './mac-screen-recording';

const console = wrapConsole('screen-capture');

export interface CaptureResult {
  image: NativeImage;
  png: Buffer;
  bounds: ContextBounds;
  displayId: number;
  imageHash: string;
  /** Physical pixels used for the thumbnail / crop. */
  scaleFactor: number;
}

function hashPng(png: Buffer): string {
  return createHash('sha1').update(png).digest('hex').slice(0, 16);
}

/**
 * Linux Wayland: KWin ScreenShot2 captures without a dialog when the installed
 * desktop entry grants it (deb / rpm). Elsewhere desktopCapturer goes through the
 * screencast portal, which asks the user to pick a screen on every capture.
 */
function captureViaKwin(bounds: ContextBounds): CaptureResult | null {
  if (process.platform !== 'linux' || !process.env.WAYLAND_DISPLAY) return null;
  let shot: { width: number; height: number; data: Buffer } | null = null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    shot = require('../../native-addon').captureArea?.(bounds.x, bounds.y, bounds.width, bounds.height) || null;
  } catch {
    shot = null;
  }
  if (!shot || shot.width < 4 || shot.height < 4) return null;
  const image = nativeImage.createFromBitmap(shot.data, { width: shot.width, height: shot.height });
  const png = image.toPNG();
  const display = screen.getDisplayNearestPoint({ x: Math.round(bounds.x), y: Math.round(bounds.y) });
  return {
    image,
    png,
    bounds: { ...bounds },
    displayId: display.id,
    imageHash: hashPng(png),
    scaleFactor: shot.width / bounds.width,
  };
}

let silentCaptureProbe: boolean | null = null;

/**
 * False only on a Wayland session where every capture would open the portal
 * picker. Hover OCR fires on its own, so it must not run there.
 */
export function canCaptureWithoutPrompt(): boolean {
  if (process.platform !== 'linux' || !process.env.WAYLAND_DISPLAY) return true;
  if (silentCaptureProbe === null) {
    silentCaptureProbe = captureViaKwin({ x: 0, y: 0, width: 8, height: 8 }) !== null;
    console.log('Silent screen capture on Wayland', silentCaptureProbe ? 'via KWin' : 'unavailable (portal only)');
  }
  return silentCaptureProbe;
}

/** Intersection of two rectangles in DIP coordinates, or null when disjoint. */
export function intersectRect(a: ContextBounds, b: ContextBounds): ContextBounds | null {
  const left = Math.max(a.x, b.x);
  const top = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  if (right <= left || bottom <= top) return null;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * Match a Display to its desktopCapturer screen source across OS quirks:
 * 1) Exact display_id (Windows/macOS),
 * 2) Delimited id token in source.id (e.g. `screen:<displayId>:0`),
 * 3) Array index when counts match (Linux X11 often leaves display_id empty),
 * 4) First source fallback.
 */
export function matchDisplaySource<T extends { id: string; display_id?: string }>(
  display: Pick<Electron.Display, 'id'>,
  displays: readonly Pick<Electron.Display, 'id'>[],
  sources: readonly T[],
): T | null {
  if (!sources.length) return null;
  const idStr = String(display.id);
  const byDisplayId = sources.find((s) => !!s.display_id && String(s.display_id) === idStr);
  if (byDisplayId) return byDisplayId;
  const byToken = sources.find((s) => {
    if (typeof s.id !== 'string') return false;
    const parts = s.id.split(':');
    return parts[0] === 'screen' && parts[1] === idStr;
  });
  if (byToken) return byToken;
  if (sources.length === displays.length) {
    const idx = displays.findIndex((d) => d.id === display.id);
    if (idx >= 0 && sources[idx]) return sources[idx];
  }
  return sources[0] || null;
}

interface DisplaySlice {
  display: Electron.Display;
  rect: ContextBounds;
  image: NativeImage;
  pixelWidth: number;
  pixelHeight: number;
  scaleFactor: number;
}

function cropSourceForRect(
  source: Electron.DesktopCapturerSource,
  display: Electron.Display,
  rect: ContextBounds,
): DisplaySlice | null {
  const full = source.thumbnail;
  if (full.isEmpty()) return null;

  const scale = display.scaleFactor || 1;
  const { x: dx, y: dy, width: dw, height: dh } = display.bounds;
  // Packaged Electron on Windows often returns a thumbnail whose pixel size
  // does not match thumbnailSize (DIP vs physical). Crop in *that* bitmap's
  // space or OCR sees sliced glyphs ("c e n t r i f i c").
  const fullSize = full.getSize();
  const sx = dw > 0 ? fullSize.width / dw : scale;
  const sy = dh > 0 ? fullSize.height / dh : scale;
  const usedScale = (sx + sy) / 2;

  const cropX = Math.max(0, Math.round((rect.x - dx) * sx));
  const cropY = Math.max(0, Math.round((rect.y - dy) * sy));
  const cropW = Math.min(fullSize.width - cropX, Math.max(0, Math.round(rect.width * sx)));
  const cropH = Math.min(fullSize.height - cropY, Math.max(0, Math.round(rect.height * sy)));
  if (cropW < 1 || cropH < 1) return null;

  try {
    const cropped = full.crop({ x: cropX, y: cropY, width: cropW, height: cropH });
    return { display, rect, image: cropped, pixelWidth: cropW, pixelHeight: cropH, scaleFactor: usedScale };
  } catch (error) {
    console.error('nativeImage.crop failed', error);
    return null;
  }
}

/** Stitch slices from multiple displays (possibly different DPIs) into one BGRA bitmap. */
export function stitchDisplaySlices(
  slices: ReadonlyArray<{ rect: ContextBounds; image: NativeImage; scaleFactor: number }>,
): { image: NativeImage; bounds: ContextBounds; scaleFactor: number } | null {
  if (!slices.length) return null;
  const minX = Math.min(...slices.map((s) => s.rect.x));
  const minY = Math.min(...slices.map((s) => s.rect.y));
  const maxX = Math.max(...slices.map((s) => s.rect.x + s.rect.width));
  const maxY = Math.max(...slices.map((s) => s.rect.y + s.rect.height));
  const unionBounds: ContextBounds = {
    x: minX,
    y: minY,
    width: Math.max(0, maxX - minX),
    height: Math.max(0, maxY - minY),
  };
  const outScale = Math.max(1, ...slices.map((s) => (Number.isFinite(s.scaleFactor) && s.scaleFactor > 0 ? s.scaleFactor : 1)));
  const outW = Math.round(unionBounds.width * outScale);
  const outH = Math.round(unionBounds.height * outScale);
  if (outW < 4 || outH < 4) return null;

  const outBuf = Buffer.alloc(outW * outH * 4);
  const dstStride = outW * 4;

  for (const slice of slices) {
    const dstX = Math.max(0, Math.round((slice.rect.x - unionBounds.x) * outScale));
    const dstY = Math.max(0, Math.round((slice.rect.y - unionBounds.y) * outScale));
    const dstW = Math.min(outW - dstX, Math.round(slice.rect.width * outScale));
    const dstH = Math.min(outH - dstY, Math.round(slice.rect.height * outScale));
    if (dstW < 1 || dstH < 1) continue;
    const srcSize = slice.image.getSize();
    const fitted =
      srcSize.width === dstW && srcSize.height === dstH
        ? slice.image
        : slice.image.resize({ width: dstW, height: dstH, quality: 'good' });
    const fittedSize = fitted.getSize();
    const srcBuf = fitted.toBitmap();
    const srcStride = fittedSize.width * 4;
    const rowBytes = Math.min(fittedSize.width, dstW) * 4;
    const rows = Math.min(fittedSize.height, dstH);
    for (let row = 0; row < rows; row++) {
      srcBuf.copy(outBuf, (dstY + row) * dstStride + dstX * 4, row * srcStride, row * srcStride + rowBytes);
    }
  }

  return {
    image: nativeImage.createFromBitmap(outBuf, { width: outW, height: outH }),
    bounds: unionBounds,
    scaleFactor: outScale,
  };
}

/**
 * Capture a rectangle in **DIP** screen coordinates (Electron's usual space).
 * Supports both single-display captures (at native DPI) and rectangles spanning
 * multiple displays (even with mixed DPI scaling).
 */
export async function captureScreenRegion(bounds: ContextBounds): Promise<CaptureResult | null> {
  if (bounds.width < 4 || bounds.height < 4) {
    console.warn('Region too small', bounds);
    return null;
  }

  const viaKwin = captureViaKwin(bounds);
  if (viaKwin) return viaKwin;

  if (!(await ensureMacScreenRecordingForCapture())) {
    return null;
  }

  const center = { x: Math.round(bounds.x + bounds.width / 2), y: Math.round(bounds.y + bounds.height / 2) };
  const allDisplays =
    typeof screen.getAllDisplays === 'function' ? screen.getAllDisplays() : [screen.getDisplayNearestPoint(center)];
  let hits = allDisplays
    .map((display) => ({ display, rect: intersectRect(bounds, display.bounds) }))
    .filter((h): h is { display: Electron.Display; rect: ContextBounds } => !!h.rect);

  if (!hits.length) {
    const nearest = screen.getDisplayNearestPoint(center);
    const rect = intersectRect(bounds, nearest.bounds);
    if (!rect) return null;
    hits = [{ display: nearest, rect }];
  }

  const thumbW = Math.max(1, ...hits.map((h) => Math.round(h.display.bounds.width * (h.display.scaleFactor || 1))));
  const thumbH = Math.max(1, ...hits.map((h) => Math.round(h.display.bounds.height * (h.display.scaleFactor || 1))));

  let sources: Electron.DesktopCapturerSource[];
  try {
    sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: thumbW, height: thumbH },
    });
  } catch (error) {
    // Wayland portal dismissed or timed out.
    console.warn('desktopCapturer.getSources failed', String(error));
    return null;
  }

  if (!sources.length) {
    console.error('No desktopCapturer screen source');
    return null;
  }

  const slices: DisplaySlice[] = [];
  for (const hit of hits) {
    const source = matchDisplaySource(hit.display, allDisplays, sources);
    if (!source) continue;
    if (source.thumbnail.isEmpty()) {
      console.error('Empty thumbnail from desktopCapturer');
      if (process.platform === 'darwin' && getMacScreenRecordingStatus() === 'denied') {
        await promptOpenMacScreenRecordingSettings();
      }
      return null;
    }
    const slice = cropSourceForRect(source, hit.display, hit.rect);
    if (slice) slices.push(slice);
  }

  if (!slices.length) {
    console.warn('Crop too small after scale', bounds);
    return null;
  }

  // Fast path: single display — zero resampling or extra buffer copy.
  if (slices.length === 1) {
    const only = slices[0];
    if (only.pixelWidth < 4 || only.pixelHeight < 4) {
      console.warn('Crop too small after scale', { width: only.pixelWidth, height: only.pixelHeight });
      return null;
    }
    const png = only.image.toPNG();
    return {
      image: only.image,
      png,
      bounds: only.rect,
      displayId: only.display.id,
      imageHash: hashPng(png),
      scaleFactor: only.scaleFactor,
    };
  }

  const stitched = stitchDisplaySlices(slices);
  if (!stitched) return null;
  const png = stitched.image.toPNG();
  const primaryHit = screen.getDisplayNearestPoint(center);
  return {
    image: stitched.image,
    png,
    bounds: stitched.bounds,
    displayId: primaryHit.id,
    imageHash: hashPng(png),
    scaleFactor: stitched.scaleFactor,
  };
}

/**
 * Capture a rectangle centered on a DIP screen point (explicit “grab under cursor”).
 */
export async function captureAroundPoint(
  x: number,
  y: number,
  halfWidth = 140,
  halfHeight = 56,
): Promise<CaptureResult | null> {
  const display = screen.getDisplayNearestPoint({ x, y });
  const { x: dx, y: dy, width: dw, height: dh } = display.bounds;
  const left = Math.max(dx, Math.round(x - halfWidth));
  const top = Math.max(dy, Math.round(y - halfHeight));
  const right = Math.min(dx + dw, Math.round(x + halfWidth));
  const bottom = Math.min(dy + dh, Math.round(y + halfHeight));
  return captureScreenRegion({
    x: left,
    y: top,
    width: Math.max(4, right - left),
    height: Math.max(4, bottom - top),
  });
}
