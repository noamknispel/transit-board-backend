import { GifReader } from "omggif";
import { Canvas } from "../render/canvas.js";
import { encodeDisplay } from "../render/encode.js";
import { quantize, type Bitmap } from "../render/image.js";

export type GifFit = "contain" | "cover" | "stretch";

export interface GifImportOptions {
  /** The panel the art will be shown on. */
  width: number;
  height: number;
  fit?: GifFit;
  /** Longest clip to keep; the rest of a longer GIF is dropped. */
  maxSeconds?: number;
  /** Largest the clip may be on the wire (and so in the board's RAM). */
  maxBytes?: number;
}

export interface GifImport {
  /** A Pixel Art widget config. */
  config: {
    width: number;
    height: number;
    background: string;
    palette: string[];
    frames: { pixels: string; delayMs: number }[];
    loop: boolean;
  };
  /** What was reduced to make it fit, in plain words. */
  warnings: string[];
  /** Size of the encoded clip. */
  bytes: number;
  seconds: number;
}

export const GIF_MAX_SECONDS = 6;
export const GIF_MAX_BYTES = 40_000;
const MAX_SOURCE_FRAMES = 500;
/** The protocol counts time in tenths of a second. */
const TICK_MS = 100;

interface SourceFrame {
  /** Full-size RGB (transparent pixels already on black) */
  rgb: Uint8Array;
  delayMs: number;
}

/** Play the GIF out into full-size frames, honouring each frame's disposal. */
export function decodeGif(bytes: Uint8Array): { width: number; height: number; frames: SourceFrame[] } {
  let reader: GifReader;
  try {
    reader = new GifReader(bytes);
  } catch {
    throw new Error("That file isn't a GIF the importer can read");
  }
  const { width, height } = reader;
  const count = reader.numFrames();
  if (count < 1) throw new Error("The GIF has no frames");
  if (count > MAX_SOURCE_FRAMES) throw new Error(`The GIF has ${count} frames; the limit is ${MAX_SOURCE_FRAMES}`);

  const canvas = new Uint8ClampedArray(width * height * 4);
  const frames: SourceFrame[] = [];
  let saved: Uint8ClampedArray | null = null;
  let prev: ReturnType<GifReader["frameInfo"]> | null = null;

  for (let i = 0; i < count; i++) {
    const info = reader.frameInfo(i);
    // Undo the previous frame as it asked before drawing this one
    if (prev) {
      if (prev.disposal === 2) {
        for (let y = prev.y; y < prev.y + prev.height; y++) {
          canvas.fill(0, (y * width + prev.x) * 4, (y * width + prev.x + prev.width) * 4);
        }
      } else if (prev.disposal === 3 && saved) {
        canvas.set(saved);
      }
    }
    saved = info.disposal === 3 ? canvas.slice() : null;
    reader.decodeAndBlitFrameRGBA(i, canvas);

    const rgb = new Uint8Array(width * height * 3);
    for (let p = 0; p < width * height; p++) {
      const a = canvas[p * 4 + 3]! / 255;
      rgb[p * 3] = Math.round(canvas[p * 4]! * a);
      rgb[p * 3 + 1] = Math.round(canvas[p * 4 + 1]! * a);
      rgb[p * 3 + 2] = Math.round(canvas[p * 4 + 2]! * a);
    }
    // Browsers treat a 0 or 1 hundredth delay as 100ms; so do we
    frames.push({ rgb, delayMs: info.delay <= 1 ? 100 : info.delay * 10 });
    prev = info;
  }
  return { width, height, frames };
}

/** Pick the frame showing at each tick, so the clip has even spacing (and time the protocol can express). */
export function resampleTimeline(frames: { delayMs: number }[], tickMs: number, maxMs: number): number[] {
  const total = frames.reduce((n, f) => n + f.delayMs, 0);
  const end = Math.min(total, maxMs);
  const picks: number[] = [];
  let index = 0;
  let frameEnd = frames[0]!.delayMs;
  for (let t = 0; t < end; t += tickMs) {
    while (t >= frameEnd && index < frames.length - 1) {
      index++;
      frameEnd += frames[index]!.delayMs;
    }
    picks.push(index);
  }
  return picks.length > 0 ? picks : [0];
}

/** Resample the `src` crop to w x h: averaging when shrinking, nearest when enlarging. */
function resize(src: Uint8Array, sw: number, crop: { x: number; y: number; w: number; h: number }, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++) {
    const y0 = crop.y + Math.floor((y * crop.h) / h);
    const y1 = Math.max(y0 + 1, crop.y + Math.floor(((y + 1) * crop.h) / h));
    for (let x = 0; x < w; x++) {
      const x0 = crop.x + Math.floor((x * crop.w) / w);
      const x1 = Math.max(x0 + 1, crop.x + Math.floor(((x + 1) * crop.w) / w));
      let r = 0, g = 0, b = 0, n = 0;
      for (let yy = y0; yy < y1; yy++) {
        for (let xx = x0; xx < x1; xx++) {
          const i = (yy * sw + xx) * 3;
          r += src[i]!; g += src[i + 1]!; b += src[i + 2]!; n++;
        }
      }
      out[(y * w + x) * 3] = Math.round(r / n);
      out[(y * w + x) * 3 + 1] = Math.round(g / n);
      out[(y * w + x) * 3 + 2] = Math.round(b / n);
    }
  }
  return out;
}

/** Where the GIF lands on the panel: the size of the art, and which part of the GIF is used. */
export function fitGeometry(sw: number, sh: number, pw: number, ph: number, fit: GifFit) {
  if (fit === "stretch") return { w: pw, h: ph, crop: { x: 0, y: 0, w: sw, h: sh } };
  if (fit === "cover") {
    // Fill the panel and cut off what sticks out, evenly on both sides
    const scale = Math.max(pw / sw, ph / sh);
    const cw = Math.min(sw, Math.round(pw / scale));
    const ch = Math.min(sh, Math.round(ph / scale));
    return { w: pw, h: ph, crop: { x: Math.floor((sw - cw) / 2), y: Math.floor((sh - ch) / 2), w: cw, h: ch } };
  }
  const scale = Math.min(pw / sw, ph / sh);
  return {
    w: Math.max(1, Math.min(pw, Math.round(sw * scale))),
    h: Math.max(1, Math.min(ph, Math.round(sh * scale))),
    crop: { x: 0, y: 0, w: sw, h: sh },
  };
}

const hex = (c: number) => `#${c.toString(16).padStart(6, "0")}`;

/** One shared palette of at most `colors` colors for every frame. */
function indexFrames(frames: Uint8Array[], w: number, h: number, colors: number) {
  // Stack the frames into one tall picture so a single palette is chosen for all of them
  const stacked: Bitmap = { width: w, height: h * frames.length, data: new Uint8Array(w * h * 3 * frames.length) };
  frames.forEach((f, i) => stacked.data.set(f, i * w * h * 3));
  // Flat-color art that already fits keeps its exact colors; median cut would average
  // rare colors into the big ones (a little red into a lot of black).
  const distinct = new Set<number>();
  for (let i = 0; i < stacked.data.length && distinct.size <= colors; i += 3) {
    distinct.add((stacked.data[i]! << 16) | (stacked.data[i + 1]! << 8) | stacked.data[i + 2]!);
  }
  const reduced = distinct.size <= colors ? stacked : quantize(stacked, colors);

  const palette: number[] = [];
  const lookup = new Map<number, number>();
  const pixels = frames.map((_, fi) => {
    const out = new Uint8Array(w * h);
    for (let p = 0; p < w * h; p++) {
      const i = (fi * w * h + p) * 3;
      const key = (reduced.data[i]! << 16) | (reduced.data[i + 1]! << 8) | reduced.data[i + 2]!;
      let idx = lookup.get(key);
      if (idx === undefined) {
        idx = palette.length;
        palette.push(key);
        lookup.set(key, idx);
      }
      out[p] = idx;
    }
    return out;
  });
  return { palette: palette.map(hex), pixels };
}

/** What the clip would cost on the wire when shown on `panel`. */
function clipBytes(pixels: Uint8Array[], palette: string[], delays: number[], w: number, h: number, panel: { width: number; height: number }): number {
  const colors = palette.map((c) => [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)] as const);
  const offX = Math.floor((panel.width - w) / 2);
  const offY = Math.floor((panel.height - h) / 2);
  const frames = pixels.map((px, i) => {
    const canvas = new Canvas(panel.width, panel.height);
    for (let p = 0; p < px.length; p++) canvas.setPixel(offX + (p % w), offY + Math.floor(p / w), colors[px[p]!]!);
    return { canvas, durationSec: delays[i]! / 1000 };
  });
  const total = delays.reduce((n, d) => n + d, 0) / 1000;
  // Shown for twice its length so the wrap-around patch is counted too
  return encodeDisplay([{ frames, showSec: total * 2 }], { ...panel, pollAfterSec: 10 }).body.length;
}

/**
 * Turn a GIF into a Pixel Art config that fits the board: fitted to the panel,
 * cut to a few seconds at an even rate, and cut down in frame rate and colors
 * until it fits the byte budget.
 */
export function importGif(bytes: Uint8Array, opts: GifImportOptions): GifImport {
  const fit = opts.fit ?? "contain";
  const maxMs = (opts.maxSeconds ?? GIF_MAX_SECONDS) * 1000;
  const maxBytes = opts.maxBytes ?? GIF_MAX_BYTES;
  const panel = { width: opts.width, height: opts.height };
  const gif = decodeGif(bytes);
  const warnings: string[] = [];

  const sourceMs = gif.frames.reduce((n, f) => n + f.delayMs, 0);
  if (sourceMs > maxMs) warnings.push(`Kept the first ${maxMs / 1000} seconds of ${(sourceMs / 1000).toFixed(1)}.`);

  const { w, h, crop } = fitGeometry(gif.width, gif.height, panel.width, panel.height, fit);
  const resized = new Map<number, Uint8Array>();
  const fitted = (i: number) => {
    let f = resized.get(i);
    if (!f) resized.set(i, (f = resize(gif.frames[i]!.rgb, gif.width, crop, w, h)));
    return f;
  };

  // Best quality first: full 10 fps and many colors, stepping down until it fits
  const attempts: { ticks: number; colors: number }[] = [
    { ticks: 1, colors: 32 }, { ticks: 1, colors: 16 }, { ticks: 2, colors: 32 }, { ticks: 2, colors: 16 }, { ticks: 3, colors: 16 }, { ticks: 3, colors: 8 }, { ticks: 4, colors: 8 },
  ];
  let best: { pixels: Uint8Array[]; palette: string[]; delays: number[]; bytes: number; attempt: (typeof attempts)[number] } | null = null;
  for (const attempt of attempts) {
    const picks = resampleTimeline(gif.frames, TICK_MS * attempt.ticks, maxMs);
    const { palette, pixels } = indexFrames(picks.map(fitted), w, h, attempt.colors);
    const delays = picks.map(() => TICK_MS * attempt.ticks);
    const bytes = clipBytes(pixels, palette, delays, w, h, panel);
    best = { pixels, palette, delays, bytes, attempt };
    if (bytes <= maxBytes) break;
  }
  const result = best!;
  if (result.attempt.ticks > 1) warnings.push(`Lowered the frame rate to ${(10 / result.attempt.ticks).toFixed(1)} per second to fit the board's memory.`);
  if (result.attempt.colors < 32) warnings.push(`Reduced it to ${result.attempt.colors} colors to fit the board's memory.`);
  if (result.bytes > maxBytes) warnings.push(`Still ${result.bytes} bytes, more than the ${maxBytes} the board has room for; the end of the display may be cut off.`);

  return {
    config: {
      width: w,
      height: h,
      background: "#000000",
      palette: result.palette,
      frames: result.pixels.map((px, i) => ({ pixels: Buffer.from(px).toString("base64"), delayMs: result.delays[i]! })),
      loop: true,
    },
    warnings,
    bytes: result.bytes,
    seconds: result.delays.reduce((n, d) => n + d, 0) / 1000,
  };
}
