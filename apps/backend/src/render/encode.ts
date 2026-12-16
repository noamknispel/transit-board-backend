import { createHash } from "node:crypto";
import { Canvas } from "./canvas.js";

/**
 * Display payload. Every widget is a clip. All integers are
 * little-endian. *
 *   Header (16 bytes)
 *     0   u8   'T'
 *     1   u8   'B'
 *     2   u8   protocol version (2; 1 was the old loose-frame format)
 *     3   u8   header length in bytes (16): firmware skips any extra bytes
 *     4   u8   clip count
 *     5   u8   flags (reserved, 0)
 *     6   u16  poll-after seconds: how long to wait before asking again
 *     8   u16  width
 *     10  u16  height
 *     12  u8   brightness 0-100, or 255 = leave unchanged
 *     13  3x   reserved
 *
 *   Then, per clip (one clip per widget, shown in order):
 *     u16  show time in tenths of a second. Looping clips repeat their frames
 *          until this much time has passed; 0 for a clip that plays once.
 *     u8   frame count (1-255)
 *     u8   flags: bit 0 = loops
 *     u16  palette entry count (1-256)
 *     N*3  palette, R,G,B bytes, shared by every frame of the clip
 *     per frame:
 *       u16  duration in tenths of a second
 *       u8   kind: 0 = whole frame, 1 = rectangles drawn over the previous frame
 *       u16  payload length
 *       ...  payload
 *     if the clip loops and has 2+ frames, one more patch that turns the last
 *     frame back into the first (so the loop needs no second copy of frame 0):
 *       u8 kind, u16 payload length, payload
 *
 *   Whole-frame payload: W*H bytes of palette indices, row-major. When
 *   run-length encoding is smaller, (run length 1-255, index) byte pairs
 *   instead; a payload of exactly W*H bytes is always the raw form.
 *
 *   Rectangles payload: u8 count, then per rectangle u16 x, u16 y, u16 w, u16 h
 *   and w*h palette indices (row-major), copied onto the previous frame.
 *
 *   The first frame of a clip is always a whole frame.
 *
 * Most animations change a small part of the screen from one frame to the
 * next, so a frame usually costs a few hundred bytes instead of 4 KB, and a
 * frame that is held for a while is one frame with a long duration.
 */
export const PROTOCOL_VERSION = 2;
export const HEADER_LENGTH = 16;
export const BRIGHTNESS_UNSET = 255;

export interface EncodedFrame {
  canvas: Canvas;
  /** Seconds the frame stays on screen. */
  durationSec: number;
}

export interface DisplaySettings {
  width: number;
  height: number;
  pollAfterSec: number;
  /** 0-100, or omit to leave the device's brightness alone. */
  brightness?: number;
  /**
   * Scale every palette color to this percentage (default 100). The matrix
   * driver's own brightness is effectively on/off, so dimming happens here.
   */
  dimPercent?: number;
  /**
   * Per-channel gain [r, g, b] applied to every palette color, to correct a
   * panel whose channels aren't equally bright (a blue-heavy white, say).
   * Values above 1 are fine while there is dimming headroom; results clamp at 255.
   */
  colorBalance?: readonly [number, number, number];
  /**
   * The firmware's rgbmatrix bit_depth (default 5). It sets how many
   * brightness levels a channel has, which is what dimmed colors are rounded to.
   */
  bitDepth?: number;
}

export const DEFAULT_BIT_DEPTH = 5;

// With rgbmatrix bit_depth=4 a channel only has 16 brightness levels, 16 apart
// on the 0-255 scale (5 bits: 32 levels, 8 apart), and anything below one level
// shows as off. Each dimmed channel is rounded to the nearest level rather than
// left for the panel to truncate or lifted to the first level. That keeps the
// balance between channels (lifting only the weak ones turns dark reds purple)
// and lets faint shadows go fully off instead of all becoming the same dim gray.
const levelStep = (bitDepth: number) => 1 << (8 - bitDepth);

type Balance = readonly [number, number, number];
const NEUTRAL: Balance = [1, 1, 1];

export function adjustColor(color: number, percent: number, balance: Balance, bitDepth = DEFAULT_BIT_DEPTH): number {
  const neutral = balance[0] === 1 && balance[1] === 1 && balance[2] === 1;
  if (percent >= 100 && neutral) return color;
  const step = levelStep(bitDepth);
  const scale = (c: number, gain: number) => {
    const v = ((c * percent) / 100) * gain;
    // Undimmed colors are left for the firmware to truncate; dimmed ones snap to a level.
    return Math.min(255, percent >= 100 ? Math.round(v) : Math.round(v / step) * step);
  };
  return (
    (scale((color >> 16) & 255, balance[0]) << 16) |
    (scale((color >> 8) & 255, balance[1]) << 8) |
    scale(color & 255, balance[2])
  );
}

/**
 * What the panel will actually light for `canvas`: the same dimming and color
 * balance the encoder applies, then the firmware's truncation to
 * `bitDepth` bits per channel. For previews.
 *
 * The LEDs emit light in proportion to the level, but a monitor shows pixel
 * values with a gamma (~2.2), so showing levels as plain pixel values makes the
 * preview look far darker than the panel does. The result is encoded for a
 * monitor (`viewGamma`, default 2.2) so it looks like the panel; pass 1 to get
 * the raw levels on a 0-255 scale.
 */
export function simulatePanel(
  canvas: Canvas,
  settings: Pick<DisplaySettings, "dimPercent" | "colorBalance" | "bitDepth"> & { viewGamma?: number },
): Canvas {
  const bitDepth = settings.bitDepth ?? DEFAULT_BIT_DEPTH;
  const shift = 8 - bitDepth;
  const top = (1 << bitDepth) - 1;
  const viewGamma = settings.viewGamma ?? 2.2;
  const lit = (v: number) => Math.round(255 * (((v >> shift) / top) ** (1 / viewGamma)));
  const out = new Canvas(canvas.width, canvas.height);
  const cache = new Map<number, [number, number, number]>();
  for (let p = 0; p < canvas.width * canvas.height; p++) {
    const key = (canvas.data[p * 3]! << 16) | (canvas.data[p * 3 + 1]! << 8) | canvas.data[p * 3 + 2]!;
    let rgb = cache.get(key);
    if (!rgb) {
      const c = adjustColor(key, settings.dimPercent ?? 100, settings.colorBalance ?? NEUTRAL, bitDepth);
      rgb = [lit((c >> 16) & 255), lit((c >> 8) & 255), lit(c & 255)];
      cache.set(key, rgb);
    }
    out.data.set(rgb, p * 3);
  }
  return out;
}

export interface EncodedDisplay {
  body: Uint8Array;
  /** Strong validator for If-None-Match. */
  etag: string;
}

export const KIND_FULL = 0;
export const KIND_RECTS = 1;
const FLAG_LOOP = 1;
const MAX_PALETTE = 256;
/** Unchanged rows needed between two changed bands to send them as separate rectangles. */
const BAND_GAP = 3;
const MAX_RECTS = 8;

export interface Clip {
  frames: EncodedFrame[];
  /**
   * Seconds the clip stays on screen. When it is longer than one pass through
   * the frames, they repeat. Omit to play the frames once.
   */
  showSec?: number;
}

interface IndexedClip {
  palette: number[];
  frames: { pixels: Uint8Array; tenths: number }[];
}

const clamp16 = (n: number) => Math.min(65535, Math.max(1, Math.round(n)));

/** Join neighbouring identical frames into one that lasts as long as both did. */
export function mergeIdentical(frames: EncodedFrame[]): EncodedFrame[] {
  const out: EncodedFrame[] = [];
  for (const f of frames) {
    const last = out[out.length - 1];
    if (last && Buffer.compare(last.canvas.data, f.canvas.data) === 0) {
      out[out.length - 1] = { canvas: last.canvas, durationSec: last.durationSec + f.durationSec };
    } else {
      out.push(f);
    }
  }
  return out;
}

/** One palette for every frame of a clip. Overflowing colors snap to the nearest entry. */
function indexClip(frames: EncodedFrame[], width: number, height: number): IndexedClip {
  const palette: number[] = [];
  const lookup = new Map<number, number>();
  const overflow: { frame: number; p: number }[] = [];
  const indexed = frames.map((f, fi) => {
    if (f.canvas.width !== width || f.canvas.height !== height) {
      throw new Error("Frame size does not match display size");
    }
    const pixels = new Uint8Array(width * height);
    const data = f.canvas.data;
    for (let p = 0; p < pixels.length; p++) {
      const key = (data[p * 3]! << 16) | (data[p * 3 + 1]! << 8) | data[p * 3 + 2]!;
      let idx = lookup.get(key);
      if (idx === undefined) {
        if (palette.length >= MAX_PALETTE) {
          overflow.push({ frame: fi, p });
          continue;
        }
        idx = palette.length;
        palette.push(key);
        lookup.set(key, idx);
      }
      pixels[p] = idx;
    }
    return { pixels, tenths: clamp16(f.durationSec * 10) };
  });

  for (const { frame, p } of overflow) {
    const data = frames[frame]!.canvas.data;
    const r = data[p * 3]!, g = data[p * 3 + 1]!, b = data[p * 3 + 2]!;
    let best = 0, bestDist = Infinity;
    palette.forEach((c, i) => {
      const dr = ((c >> 16) & 255) - r, dg = ((c >> 8) & 255) - g, db = (c & 255) - b;
      const d = dr * dr + dg * dg + db * db;
      if (d < bestDist) { bestDist = d; best = i; }
    });
    indexed[frame]!.pixels[p] = best;
  }
  return { palette, frames: indexed };
}

/** Whole-frame payload: run-length pairs when that is smaller, else the raw indices. */
export function fullPayload(pixels: Uint8Array): Uint8Array {
  const n = pixels.length;
  const pairs: number[] = [];
  let i = 0;
  while (i < n) {
    const v = pixels[i]!;
    let j = i + 1;
    while (j < n && j - i < 255 && pixels[j] === v) j++;
    pairs.push(j - i, v);
    i = j;
    if (pairs.length >= n) return pixels; // not smaller: stop early and send raw
  }
  return pairs.length >= n ? pixels : Uint8Array.from(pairs);
}

interface Rect { x: number; y: number; w: number; h: number }

/** The changed area between two frames as a few rectangles (rows are grouped into bands). */
export function changedRects(prev: Uint8Array, cur: Uint8Array, width: number, height: number): Rect[] {
  const rows: { y: number; x0: number; x1: number }[] = [];
  for (let y = 0; y < height; y++) {
    let x0 = -1, x1 = -1;
    for (let x = 0; x < width; x++) {
      if (prev[y * width + x] !== cur[y * width + x]) {
        if (x0 < 0) x0 = x;
        x1 = x;
      }
    }
    if (x0 >= 0) rows.push({ y, x0, x1 });
  }
  if (rows.length === 0) return [];

  const bands: Rect[] = [];
  let start = 0;
  for (let i = 1; i <= rows.length; i++) {
    if (i === rows.length || rows[i]!.y - rows[i - 1]!.y >= BAND_GAP) {
      const band = rows.slice(start, i);
      const x0 = Math.min(...band.map((r) => r.x0));
      const x1 = Math.max(...band.map((r) => r.x1));
      bands.push({ x: x0, y: band[0]!.y, w: x1 - x0 + 1, h: band[band.length - 1]!.y - band[0]!.y + 1 });
      start = i;
    }
  }
  if (bands.length <= MAX_RECTS) return bands;
  const x0 = Math.min(...bands.map((b) => b.x));
  const x1 = Math.max(...bands.map((b) => b.x + b.w - 1));
  const y0 = bands[0]!.y;
  const last = bands[bands.length - 1]!;
  return [{ x: x0, y: y0, w: x1 - x0 + 1, h: last.y + last.h - y0 }];
}

function rectsPayload(rects: Rect[], cur: Uint8Array, width: number): Uint8Array {
  const size = 1 + rects.reduce((n, r) => n + 8 + r.w * r.h, 0);
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  out[0] = rects.length;
  let off = 1;
  for (const r of rects) {
    view.setUint16(off, r.x, true);
    view.setUint16(off + 2, r.y, true);
    view.setUint16(off + 4, r.w, true);
    view.setUint16(off + 6, r.h, true);
    off += 8;
    for (let y = 0; y < r.h; y++) {
      out.set(cur.subarray((r.y + y) * width + r.x, (r.y + y) * width + r.x + r.w), off);
      off += r.w;
    }
  }
  return out;
}

/** The smaller of "draw these rectangles over the previous frame" and "send the whole frame". */
function framePatch(prev: Uint8Array, cur: Uint8Array, width: number, height: number): { kind: number; payload: Uint8Array } {
  const whole = fullPayload(cur);
  const rects = rectsPayload(changedRects(prev, cur, width, height), cur, width);
  return rects.length < whole.length ? { kind: KIND_RECTS, payload: rects } : { kind: KIND_FULL, payload: whole };
}

export function encodeDisplay(clips: Clip[], settings: DisplaySettings): EncodedDisplay {
  if (clips.length > 255) throw new Error("Too many clips");
  const { width, height } = settings;
  if (width * height > 65535) throw new Error("Display too large for the protocol");

  const dim = settings.dimPercent ?? 100;
  const balance = settings.colorBalance ?? ([1, 1, 1] as const);
  const bitDepth = settings.bitDepth ?? DEFAULT_BIT_DEPTH;

  type Chunk = Uint8Array;
  const chunks: Chunk[] = [];

  const header = new Uint8Array(HEADER_LENGTH);
  const hv = new DataView(header.buffer);
  header[0] = 0x54; // 'T'
  header[1] = 0x42; // 'B'
  header[2] = PROTOCOL_VERSION;
  header[3] = HEADER_LENGTH;
  header[4] = clips.length;
  hv.setUint16(6, settings.pollAfterSec, true);
  hv.setUint16(8, width, true);
  hv.setUint16(10, height, true);
  header[12] = settings.brightness === undefined ? BRIGHTNESS_UNSET : Math.round(settings.brightness);
  chunks.push(header);

  for (const clip of clips) {
    const frames = mergeIdentical(clip.frames);
    if (frames.length === 0 || frames.length > 255) throw new Error("A clip needs 1-255 frames");
    const { palette, frames: indexed } = indexClip(frames, width, height);

    const onePass = indexed.reduce((n, f) => n + f.tenths, 0);
    const showTenths = clip.showSec === undefined ? 0 : clamp16(clip.showSec * 10);
    // Only clips that actually repeat need the wrap-around patch.
    const loops = indexed.length > 1 && showTenths > onePass;

    const head = new Uint8Array(6 + palette.length * 3);
    const v = new DataView(head.buffer);
    v.setUint16(0, loops ? showTenths : 0, true);
    head[2] = indexed.length;
    head[3] = loops ? FLAG_LOOP : 0;
    v.setUint16(4, palette.length, true);
    let off = 6;
    for (const original of palette) {
      const color = adjustColor(original, dim, balance, bitDepth);
      head[off++] = (color >> 16) & 255;
      head[off++] = (color >> 8) & 255;
      head[off++] = color & 255;
    }
    chunks.push(head);

    indexed.forEach((f, i) => {
      const patch =
        i === 0 ? { kind: KIND_FULL, payload: fullPayload(f.pixels) } : framePatch(indexed[i - 1]!.pixels, f.pixels, width, height);
      const meta = new Uint8Array(5);
      new DataView(meta.buffer).setUint16(0, f.tenths, true);
      meta[2] = patch.kind;
      new DataView(meta.buffer).setUint16(3, patch.payload.length, true);
      chunks.push(meta, patch.payload);
    });

    if (loops) {
      const wrap = framePatch(indexed[indexed.length - 1]!.pixels, indexed[0]!.pixels, width, height);
      const meta = new Uint8Array(3);
      meta[0] = wrap.kind;
      new DataView(meta.buffer).setUint16(1, wrap.payload.length, true);
      chunks.push(meta, wrap.payload);
    }
  }

  const body = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) {
    body.set(c, at);
    at += c.length;
  }
  const etag = `"${createHash("sha1").update(body).digest("hex").slice(0, 16)}"`;
  return { body, etag };
}

/**
 * Canvases for previews: a few frames of each clip, evenly spaced and always
 * including the first, so an animation doesn't turn the preview into a tower.
 */
export function clipCanvases(clips: Clip[], perClip = 6): Canvas[] {
  return clips.flatMap((clip) => {
    const frames = mergeIdentical(clip.frames);
    if (frames.length <= perClip) return frames.map((f) => f.canvas);
    return Array.from({ length: perClip }, (_, i) => frames[Math.floor((i * frames.length) / perClip)]!.canvas);
  });
}
