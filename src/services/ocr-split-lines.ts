/**
 * Leak-free, non-blocking line-crop extraction and CHW float tensor builder for PP-OCR.
 *
 * Replaces @gutenye/ocr-common's built-in `splitIntoLineImages` and `ModelBase.imageToInput`:
 * - Allocates the source OpenCV Mat once per image instead of copying it on every contour
 * - Explicitly `.delete()`s every OpenCV Mat / MatVector and copies cropped pixel bytes out of
 *   the Emscripten heap before deleting, preventing permanent WASM heap leaks
 * - Yields periodically to the event loop on multi-line pages so IPC stays responsive
 * - Uses `Float32Array` directly in `fastImageToInput` instead of spreading three large JS arrays
 */

export interface ImageLike {
  data: Uint8Array | Uint8ClampedArray | Buffer;
  width: number;
  height: number;
}

export interface LineImageCrop<T = unknown> {
  box: number[][];
  image: T;
}

/** Build a BGR CHW `Float32Array` tensor payload matching GutenYe's ModelBase.imageToInput. */
export function fastImageToInput(
  image: ImageLike,
  { mean = [0, 0, 0], std = [1, 1, 1] }: { mean?: number[]; std?: number[] } = {},
): { data: Float32Array; width: number; height: number } {
  const count = image.width * image.height;
  const out = new Float32Array(count * 3);
  const src = image.data;
  const m0 = mean[0] ?? 0;
  const m1 = mean[1] ?? 0;
  const m2 = mean[2] ?? 0;
  const s0 = std[0] ?? 1;
  const s1 = std[1] ?? 1;
  const s2 = std[2] ?? 1;
  const gOff = count;
  const rOff = count * 2;
  for (let p = 0, i = 0; p < count; p++, i += 4) {
    out[p] = (src[i + 2] / 255 - m2) / s2;
    out[gOff + p] = (src[i + 1] / 255 - m1) / s1;
    out[rOff + p] = (src[i] / 255 - m0) / s0;
  }
  return {
    data: out,
    width: image.width,
    height: image.height,
  };
}

/**
 * Wait for @techstark/opencv-js WASM initialization without ever returning `cv`
 * from an async function (Emscripten's Module defines `.then`, trapping Promise resolution).
 */
export async function ensureOpenCvReady(cv: any): Promise<void> {
  if (cv && typeof cv.Mat === 'function') return;
  await new Promise<void>((resolve) => {
    const prev = cv.onRuntimeInitialized;
    cv.onRuntimeInitialized = () => {
      try {
        if (typeof prev === 'function') prev();
      } finally {
        resolve();
      }
    };
    if (typeof cv.Mat === 'function') resolve();
  });
}

function intTrunc(num: number): number {
  return num > 0 ? Math.floor(num) : Math.ceil(num);
}

function linalgNorm(p0: number[], p1: number[]): number {
  return Math.hypot(p0[0] - p1[0], p0[1] - p1[1]);
}

function clipVal(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(n, max));
}

function polygonArea(polygon: number[][]): number {
  const n = polygon.length;
  let a = polygon[n - 1];
  let area = 0;
  for (let i = 0; i < n; i++) {
    const b = polygon[i];
    area += a[1] * b[0] - a[0] * b[1];
    a = b;
  }
  return area / 2;
}

function polygonPerimeter(polygon: number[][]): number {
  const n = polygon.length;
  let b = polygon[n - 1];
  let xb = b[0];
  let yb = b[1];
  let perimeter = 0;
  for (let i = 0; i < n; i++) {
    const xa = xb;
    const ya = yb;
    b = polygon[i];
    xb = b[0];
    yb = b[1];
    perimeter += Math.hypot(xa - xb, ya - yb);
  }
  return perimeter;
}

function boxPoints(center: { x: number; y: number }, size: { width: number; height: number }, angle: number): number[][] {
  const theta = (angle * Math.PI) / 180.0;
  const cosTheta = Math.cos(theta);
  const sinTheta = Math.sin(theta);
  const cx = center.x;
  const cy = center.y;
  const dx = size.width * 0.5;
  const dy = size.height * 0.5;
  return [
    [cx - dx * cosTheta + dy * sinTheta, cy - dx * sinTheta - dy * cosTheta],
    [cx + dx * cosTheta + dy * sinTheta, cy + dx * sinTheta - dy * cosTheta],
    [cx + dx * cosTheta - dy * sinTheta, cy + dx * sinTheta + dy * cosTheta],
    [cx - dx * cosTheta - dy * sinTheta, cy - dx * sinTheta + dy * cosTheta],
  ];
}

function getMiniBoxes(cv: any, contour: any): { points: number[][]; sside: number } {
  const boundingBox = cv.minAreaRect(contour);
  const points = boxPoints(boundingBox.center, boundingBox.size, boundingBox.angle).sort((a, b) => a[0] - b[0]);
  const index1 = points[1][1] > points[0][1] ? 0 : 1;
  const index4 = 1 - index1;
  const index2 = points[3][1] > points[2][1] ? 2 : 3;
  const index3 = 5 - index2;
  return {
    points: [points[index1], points[index2], points[index3], points[index4]],
    sside: Math.min(boundingBox.size.height, boundingBox.size.width),
  };
}

function unclipBox(clipper: any, box: number[][], unclipRatio: number): number[] {
  const area = Math.abs(polygonArea(box));
  const length = polygonPerimeter(box);
  if (!(length > 0)) return [];
  const distance = (area * unclipRatio) / length;
  const path = box.map(([x, y]) => ({ X: x, Y: y }));
  const offset = new clipper.ClipperOffset();
  offset.AddPath(path, clipper.JoinType.jtRound, clipper.EndType.etClosedPolygon);
  const expanded: Array<Array<{ X: number; Y: number }>> = [];
  offset.Execute(expanded, distance);
  if (!expanded[0] || expanded[0].length < 3) return [];
  const flat: number[] = [];
  for (const pt of expanded[0]) {
    flat.push(pt.X, pt.Y);
  }
  return flat;
}

function orderPointsClockwise(pts: number[][]): number[][] {
  const sums = pts.map((pt) => pt[0] + pt[1]);
  let i0 = 0;
  let i2 = 0;
  for (let i = 1; i < sums.length; i++) {
    if (sums[i] < sums[i0]) i0 = i;
    if (sums[i] > sums[i2]) i2 = i;
  }
  if (i2 === i0) i2 = (i0 + 2) % pts.length;
  const tmp = pts.filter((_, i) => i !== i0 && i !== i2);
  const diff0 = tmp[1][0] - tmp[0][0];
  const diff1 = tmp[1][1] - tmp[0][1];
  const i1 = diff0 <= diff1 ? 0 : 1;
  const i3 = 1 - i1;
  return [pts[i0], tmp[i1], pts[i2], tmp[i3]];
}

function cropRotatedRegion<T>(
  cv: any,
  sourceMat: any,
  points: number[][],
  ImageRaw: new (data: { data: Uint8Array; width: number; height: number }) => T,
): T | null {
  const cropW = intTrunc(Math.max(linalgNorm(points[0], points[1]), linalgNorm(points[2], points[3])));
  const cropH = intTrunc(Math.max(linalgNorm(points[0], points[3]), linalgNorm(points[1], points[2])));
  if (cropW <= 0 || cropH <= 0) return null;

  const ptsStd = [
    [0, 0],
    [cropW, 0],
    [cropW, cropH],
    [0, cropH],
  ];
  let srcTri: any = null;
  let dstTri: any = null;
  let M: any = null;
  let dst: any = null;
  let rotM: any = null;
  let dstRot: any = null;
  try {
    srcTri = cv.matFromArray(4, 1, cv.CV_32FC2, points.flat());
    dstTri = cv.matFromArray(4, 1, cv.CV_32FC2, ptsStd.flat());
    M = cv.getPerspectiveTransform(srcTri, dstTri);
    dst = new cv.Mat();
    const dsize = new cv.Size(cropW, cropH);
    cv.warpPerspective(sourceMat, dst, M, dsize, cv.INTER_CUBIC, cv.BORDER_REPLICATE, new cv.Scalar());
    const dstH = dst.matSize[0];
    const dstW = dst.matSize[1];
    if (dstH / Math.max(1, dstW) >= 1.5) {
      dstRot = new cv.Mat();
      const dsizeRot = new cv.Size(dst.rows, dst.cols);
      const center = new cv.Point(dst.cols / 2, dst.cols / 2);
      rotM = cv.getRotationMatrix2D(center, 90, 1);
      cv.warpAffine(dst, dstRot, rotM, dsizeRot, cv.INTER_CUBIC, cv.BORDER_REPLICATE, new cv.Scalar());
    }
    const outMat = dstRot || dst;
    // Copy pixels out of WASM HEAPU8 before deleting the OpenCV Mat.
    const copied = new Uint8Array(outMat.data);
    return new ImageRaw({ data: copied, width: outMat.cols, height: outMat.rows });
  } finally {
    rotM?.delete?.();
    dstRot?.delete?.();
    dst?.delete?.();
    M?.delete?.();
    dstTri?.delete?.();
    srcTri?.delete?.();
  }
}

const yieldTick = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * Create a drop-in replacement for GutenYe's `splitIntoLineImages(outputMask, sourceImage)`.
 * Default `unclipRatio = 2.2` keeps PP-OCRv5 recognition crops from clipping characters.
 */
export function createSplitIntoLineImages<T = unknown>(
  cv: any,
  clipper: any,
  ImageRaw: new (data: { data: Uint8Array; width: number; height: number }) => T,
  unclipRatio = 2.2,
) {
  return async function splitIntoLineImages(image: ImageLike, sourceImage: ImageLike): Promise<LineImageCrop<T>[]> {
    await ensureOpenCvReady(cv);
    const w = image.width;
    const h = image.height;
    const edgeRect: LineImageCrop<T>[] = [];
    const src = cv.matFromImageData(image);
    const sourceMat = cv.matFromImageData(sourceImage);
    const contours = new cv.MatVector();
    const hierarchy = new cv.Mat();
    try {
      cv.cvtColor(src, src, cv.COLOR_RGBA2GRAY, 0);
      cv.findContours(src, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
      const total = contours.size();
      const minSize = 3;
      const rx = sourceImage.width / w;
      const ry = sourceImage.height / h;

      for (let i = 0; i < total; i++) {
        if (i > 0 && i % 16 === 0) await yieldTick();
        let cnt: any = null;
        let boxMap: any = null;
        try {
          cnt = contours.get(i);
          const { points, sside } = getMiniBoxes(cv, cnt);
          if (sside < minSize) continue;

          const clipFlat = unclipBox(clipper, points, unclipRatio);
          if (clipFlat.length < 6) continue;
          boxMap = cv.matFromArray(clipFlat.length / 2, 1, cv.CV_32SC2, clipFlat);
          const resultObj = getMiniBoxes(cv, boxMap);
          if (resultObj.sside < minSize + 2) continue;

          const box = resultObj.points;
          for (let j = 0; j < box.length; j++) {
            box[j][0] *= rx;
            box[j][1] *= ry;
          }
          const box1 = orderPointsClockwise(box);
          for (const item of box1) {
            item[0] = clipVal(Math.round(item[0]), 0, sourceImage.width);
            item[1] = clipVal(Math.round(item[1]), 0, sourceImage.height);
          }
          const rectWidth = intTrunc(linalgNorm(box1[0], box1[1]));
          const rectHeight = intTrunc(linalgNorm(box1[0], box1[3]));
          if (rectWidth <= 3 || rectHeight <= 3) continue;

          const cropped = cropRotatedRegion(cv, sourceMat, box, ImageRaw);
          if (!cropped) continue;
          edgeRect.push({ box, image: cropped });
        } finally {
          boxMap?.delete?.();
          cnt?.delete?.();
        }
      }
    } finally {
      hierarchy.delete();
      contours.delete();
      sourceMat.delete();
      src.delete();
    }
    return edgeRect;
  };
}
