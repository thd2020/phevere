/**
 * Clipboard bitmap helpers (docs/OCR_CONTEXT_CAPTURE.md Phase 6).
 */

import { clipboard, nativeImage } from 'electron';
import { createHash } from 'crypto';
import { wrapConsole } from '../logger';

const console = wrapConsole('clipboard-image');

/** Pixel budget for whole-image OCR (~2048×2048); matches PAGE_PIXELS in ocr-engine.ts. */
export const MAX_OCR_IMAGE_PIXELS = 4_200_000;

export interface ClipboardImageCapture {
  png: Buffer;
  imageHash: string;
  width: number;
  height: number;
}

let clipboardSeqFn: (() => number) | null | undefined;

/**
 * Windows clipboard change counter (`GetClipboardSequenceNumber`), or `null` when unavailable.
 * Checking an integer avoids decoding or PNG-encoding large bitmaps when nothing changed.
 */
export function getClipboardSequenceNumber(): number | null {
  if (process.platform !== 'win32') return null;
  if (clipboardSeqFn === null) return null;
  if (clipboardSeqFn !== undefined) {
    try {
      return clipboardSeqFn();
    } catch {
      return null;
    }
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const koffi = require('koffi') as {
      load: (name: string) => { func: (sig: string) => () => number };
    };
    const user32 = koffi.load('user32.dll');
    clipboardSeqFn = user32.func('uint32 __stdcall GetClipboardSequenceNumber()');
    return clipboardSeqFn();
  } catch {
    clipboardSeqFn = null;
    return null;
  }
}

/** True when the clipboard advertises at least one image MIME format (cheap metadata check). */
export function hasClipboardImage(): boolean {
  try {
    return clipboard.availableFormats().some((f) => f.startsWith('image/'));
  } catch {
    return false;
  }
}

/** Fit `width`×`height` inside `maxPixels` while preserving aspect ratio. */
export function computeScaledDimensions(
  width: number,
  height: number,
  maxPixels = MAX_OCR_IMAGE_PIXELS,
): { width: number; height: number; scaled: boolean } {
  if (width <= 0 || height <= 0 || maxPixels <= 0 || width * height <= maxPixels) {
    return { width, height, scaled: false };
  }
  const k = Math.sqrt(maxPixels / (width * height));
  return {
    width: Math.max(1, Math.round(width * k)),
    height: Math.max(1, Math.round(height * k)),
    scaled: true,
  };
}

function hashPng(png: Buffer): string {
  return createHash('sha1').update(png).digest('hex').slice(0, 16);
}

/**
 * Fast fingerprint for platforms without `GetClipboardSequenceNumber`: hashes image dimensions
 * and a 32×32 thumbnail bitmap instead of running PNG compression on huge bitmaps.
 */
export function readClipboardImageSignature(): string | null {
  try {
    if (!hasClipboardImage()) return null;
    const img = clipboard.readImage();
    if (!img || img.isEmpty()) return null;
    const size = img.getSize();
    if (size.width < 8 || size.height < 8) return null;
    const thumb = img.resize({ width: 32, height: 32, quality: 'good' }).toBitmap();
    return createHash('sha1')
      .update(`${size.width}x${size.height}:`)
      .update(thumb)
      .digest('hex')
      .slice(0, 16);
  } catch (error) {
    console.warn('readClipboardImageSignature failed', error);
    return null;
  }
}

function captureNativeImage(
  img: Electron.NativeImage | null | undefined,
  maxPixels = MAX_OCR_IMAGE_PIXELS,
): ClipboardImageCapture | null {
  if (!img || img.isEmpty()) return null;
  const size = img.getSize();
  if (size.width < 8 || size.height < 8) return null;
  const target = computeScaledDimensions(size.width, size.height, maxPixels);
  const finalImg = target.scaled
    ? img.resize({ width: target.width, height: target.height, quality: 'good' })
    : img;
  const finalSize = finalImg.getSize();
  if (finalSize.width < 1 || finalSize.height < 1) return null;
  const png = finalImg.toPNG();
  if (!png || png.length < 32) return null;
  return {
    png,
    imageHash: hashPng(png),
    width: finalSize.width,
    height: finalSize.height,
  };
}

/** Read the current clipboard image if present and non-empty, downscaled to `maxPixels`. */
export function readClipboardImage(opts?: { maxPixels?: number }): ClipboardImageCapture | null {
  try {
    if (!hasClipboardImage()) return null;
    return captureNativeImage(clipboard.readImage(), opts?.maxPixels ?? MAX_OCR_IMAGE_PIXELS);
  } catch (error) {
    console.warn('readClipboardImage failed', error);
    return null;
  }
}

/** Load a local image file into PNG for OCR, downscaled to `maxPixels`. */
export function loadImageFileAsPng(
  filePath: string,
  opts?: { maxPixels?: number },
): ClipboardImageCapture | null {
  try {
    return captureNativeImage(nativeImage.createFromPath(filePath), opts?.maxPixels ?? MAX_OCR_IMAGE_PIXELS);
  } catch (error) {
    console.warn('loadImageFileAsPng failed', error);
    return null;
  }
}

/** Decode a data URL or raw base64 PNG/JPEG buffer from the renderer, downscaled to `maxPixels`. */
export function pngFromBase64(
  data: string,
  opts?: { maxPixels?: number },
): ClipboardImageCapture | null {
  try {
    const raw = data.includes(',') ? data.split(',')[1] : data;
    const buf = Buffer.from(raw, 'base64');
    return captureNativeImage(nativeImage.createFromBuffer(buf), opts?.maxPixels ?? MAX_OCR_IMAGE_PIXELS);
  } catch (error) {
    console.warn('pngFromBase64 failed', error);
    return null;
  }
}
