import { describe, expect, test } from "bun:test";
import { Canvas } from "./canvas.js";
import { changedRects, clipCanvases, encodeDisplay, fullPayload, KIND_FULL, KIND_RECTS, mergeIdentical, type Clip } from "./encode.js";

const W = 16;
const H = 8;
const settings = { width: W, height: H, pollAfterSec: 10, brightness: 100 };

const RED: [number, number, number] = [255, 0, 0];
const GREEN: [number, number, number] = [0, 255, 0];
const BLUE: [number, number, number] = [0, 0, 255];

function canvas(draw: (c: Canvas) => void): Canvas {
  const c = new Canvas(W, H);
  draw(c);
  return c;
}

/** A reference decoder written from the format description, not from the encoder. */
function decode(body: Uint8Array) {
  const view = new DataView(body.buffer, body.byteOffset, body.byteLength);
  expect(String.fromCharCode(body[0]!, body[1]!)).toBe("TB");
  const header = { version: body[2]!, clips: body[4]!, poll: view.getUint16(6, true), width: view.getUint16(8, true), height: view.getUint16(10, true), brightness: body[12]! };
  const n = header.width * header.height;
  let off = body[3]!;

  const readFull = (len: number) => {
    const data = body.subarray(off, off + len);
    off += len;
    if (len === n) return Uint8Array.from(data);
    const out = new Uint8Array(n);
    let pos = 0;
    for (let i = 0; i < len; i += 2) for (let k = 0; k < data[i]!; k++) out[pos++] = data[i + 1]!;
    expect(pos).toBe(n);
    return out;
  };
  const applyPatch = (kind: number, len: number, prev: Uint8Array | null) => {
    if (kind === KIND_FULL) return readFull(len);
    const out = Uint8Array.from(prev!);
    const end = off + len;
    const count = body[off++]!;
    for (let r = 0; r < count; r++) {
      const x = view.getUint16(off, true), y = view.getUint16(off + 2, true), w = view.getUint16(off + 4, true), h = view.getUint16(off + 6, true);
      off += 8;
      for (let yy = 0; yy < h; yy++) for (let xx = 0; xx < w; xx++) out[(y + yy) * header.width + x + xx] = body[off++]!;
    }
    expect(off).toBe(end);
    return out;
  };

  const clips = [];
  for (let c = 0; c < header.clips; c++) {
    const show = view.getUint16(off, true);
    const count = body[off + 2]!;
    const flags = body[off + 3]!;
    const paletteCount = view.getUint16(off + 4, true);
    off += 6;
    const palette: number[][] = [];
    for (let i = 0; i < paletteCount; i++) palette.push([body[off++]!, body[off++]!, body[off++]!]);
    const frames: { tenths: number; pixels: Uint8Array }[] = [];
    for (let f = 0; f < count; f++) {
      const tenths = view.getUint16(off, true);
      const kind = body[off + 2]!;
      const len = view.getUint16(off + 3, true);
      off += 5;
      frames.push({ tenths, pixels: applyPatch(kind, len, frames[f - 1]?.pixels ?? null) });
    }
    let wrap: Uint8Array | null = null;
    if (flags & 1 && count >= 2) {
      const kind = body[off]!;
      const len = view.getUint16(off + 1, true);
      off += 3;
      wrap = applyPatch(kind, len, frames[count - 1]!.pixels);
    }
    clips.push({ show, loops: Boolean(flags & 1), palette, frames, wrap });
  }
  expect(off).toBe(body.length);
  return { header, clips };
}

/** The colors a decoded frame shows, as a Canvas-style RGB byte array. */
const colorsOf = (clip: ReturnType<typeof decode>["clips"][number], pixels: Uint8Array): number[] =>
  Array.from(pixels).flatMap((i) => clip.palette[i]!);

describe("encodeDisplay", () => {
  test("writes a version 2 header", () => {
    const { body } = encodeDisplay([{ frames: [{ canvas: canvas(() => {}), durationSec: 1 }] }], settings);
    const { header } = decode(body);
    expect(header).toEqual({ version: 2, clips: 1, poll: 10, width: W, height: H, brightness: 100 });
  });

  test("every frame decodes back to exactly what was drawn", () => {
    const frames = [0, 1, 2, 3].map((i) => ({
      canvas: canvas((c) => {
        c.fillRect(0, 0, W, H, BLUE);
        c.fillRect(i * 3, 2, 4, 3, RED);
        c.setPixel(15, i, GREEN);
      }),
      durationSec: 0.2,
    }));
    const { clips } = decode(encodeDisplay([{ frames }], settings).body);
    expect(clips).toHaveLength(1);
    clips[0]!.frames.forEach((f, i) => expect(colorsOf(clips[0]!, f.pixels)).toEqual(Array.from(frames[i]!.canvas.data)));
  });

  test("a small change costs far less than a whole frame", () => {
    const busy = (x: number) =>
      canvas((c) => {
        for (let p = 0; p < W * H; p++) c.setPixel(p % W, Math.floor(p / W), [(p * 37) % 256, (p * 91) % 256, 30]);
        c.setPixel(x, 0, [255, 255, 255]);
      });
    const frames = [0, 1, 2, 3, 4, 5].map((i) => ({ canvas: busy(i), durationSec: 0.1 }));
    const one = encodeDisplay([{ frames: frames.slice(0, 1) }], settings).body.length;
    const six = encodeDisplay([{ frames }], settings).body.length;
    // Five more frames add far less than five more whole frames would
    expect(six - one).toBeLessThan(5 * W * H * 0.5);
  });

  test("neighbouring identical frames become one longer frame", () => {
    const a = canvas((c) => c.fillRect(0, 0, 4, 4, RED));
    const b = canvas((c) => c.fillRect(0, 0, 8, 4, RED));
    const merged = mergeIdentical([
      { canvas: a, durationSec: 1 },
      { canvas: a, durationSec: 1.5 },
      { canvas: b, durationSec: 0.3 },
      { canvas: a, durationSec: 0.3 },
    ]);
    expect(merged.map((f) => f.durationSec)).toEqual([2.5, 0.3, 0.3]);
    const { clips } = decode(encodeDisplay([{ frames: [{ canvas: a, durationSec: 1 }, { canvas: a, durationSec: 1 }] }], settings).body);
    expect(clips[0]!.frames).toHaveLength(1);
    expect(clips[0]!.frames[0]!.tenths).toBe(20);
  });

  test("a looping clip carries a patch back to its first frame", () => {
    const frames = [0, 1, 2].map((i) => ({ canvas: canvas((c) => c.fillRect(i * 2, 0, 3, 3, RED)), durationSec: 0.3 }));
    const { clips } = decode(encodeDisplay([{ frames, showSec: 10 }], settings).body);
    const clip = clips[0]!;
    expect(clip.loops).toBe(true);
    expect(clip.show).toBe(100);
    expect(colorsOf(clip, clip.wrap!)).toEqual(Array.from(frames[0]!.canvas.data));
  });

  test("a clip shown for no longer than one pass doesn't loop", () => {
    const frames = [0, 1].map((i) => ({ canvas: canvas((c) => c.fillRect(i, 0, 2, 2, RED)), durationSec: 5 }));
    const { clips } = decode(encodeDisplay([{ frames, showSec: 10 }], settings).body);
    expect(clips[0]!.loops).toBe(false);
    expect(clips[0]!.show).toBe(0);
    expect(clips[0]!.wrap).toBeNull();
  });

  test("a palette is shared by every frame of a clip, and brightness dims it", () => {
    const frames = [RED, GREEN].map((color) => ({ canvas: canvas((c) => c.fillRect(0, 0, W, H, color)), durationSec: 1 }));
    const { clips } = decode(encodeDisplay([{ frames }], { ...settings, dimPercent: 50, bitDepth: 8 }).body);
    expect(clips[0]!.palette).toEqual([[128, 0, 0], [0, 128, 0]]);
  });

  test("etag is stable for identical input and changes with the pixels", () => {
    const mk = (color: typeof RED): Clip[] => [{ frames: [{ canvas: canvas((c) => c.fillRect(0, 0, 2, 2, color)), durationSec: 1 }] }];
    expect(encodeDisplay(mk(RED), settings).etag).toBe(encodeDisplay(mk(RED), settings).etag);
    expect(encodeDisplay(mk(RED), settings).etag).not.toBe(encodeDisplay(mk(GREEN), settings).etag);
  });

  test("rejects frames of the wrong size", () => {
    expect(() => encodeDisplay([{ frames: [{ canvas: new Canvas(4, 4), durationSec: 1 }] }], settings)).toThrow();
  });
});

describe("clipCanvases", () => {
  test("a long animation is sampled, a short one is shown whole", () => {
    const frame = (i: number) => ({ canvas: canvas((c) => c.fillRect(0, 0, i + 1, 1, RED)), durationSec: 0.1 });
    const long = { frames: Array.from({ length: 40 }, (_, i) => frame(i)) };
    const short = { frames: [frame(0), frame(1), frame(2)] };
    const shown = clipCanvases([long, short]);
    expect(shown).toHaveLength(6 + 3);
    expect(shown[0]).toBe(long.frames[0]!.canvas); // first frame is always there
  });
});

describe("payload helpers", () => {
  test("whole frames are run-length packed only when that is smaller", () => {
    expect(Array.from(fullPayload(new Uint8Array(100).fill(3)))).toEqual([100, 3]);
    const noisy = Uint8Array.from({ length: 64 }, (_, i) => i % 7);
    expect(fullPayload(noisy)).toBe(noisy);
  });

  test("runs longer than 255 are split", () => {
    expect(Array.from(fullPayload(new Uint8Array(300).fill(1)))).toEqual([255, 1, 45, 1]);
  });

  test("changedRects groups nearby rows and separates distant ones", () => {
    const a = new Uint8Array(W * H);
    const b = new Uint8Array(W * H);
    b[1 * W + 3] = 1;
    b[2 * W + 5] = 1;
    b[7 * W + 14] = 1;
    expect(changedRects(a, b, W, H)).toEqual([
      { x: 3, y: 1, w: 3, h: 2 },
      { x: 14, y: 7, w: 1, h: 1 },
    ]);
    expect(changedRects(a, a, W, H)).toEqual([]);
  });

  test("uses rectangles for a small change and a whole frame for a big one", () => {
    // A busy picture: run-length packing can't shrink it, so a small change is best sent as a rectangle
    const noisy = (c: Canvas) => { for (let p = 0; p < W * H; p++) c.setPixel(p % W, Math.floor(p / W), [(p * 37) % 256, (p * 91) % 256, 30]); };
    const base = canvas(noisy);
    const small = canvas((c) => { noisy(c); c.setPixel(2, 2, RED); });
    const big = canvas((c) => { for (let p = 0; p < W * H; p++) c.setPixel(p % W, Math.floor(p / W), [(p * 5) % 256, (p * 11) % 256, 9]); });
    const kinds = (second: Canvas) => {
      const bytes = encodeDisplay([{ frames: [{ canvas: base, durationSec: 1 }, { canvas: second, durationSec: 1 }] }], settings).body;
      // header 16 + clip head 6 + palette, then frame 0 (5 + payload), then frame 1's meta
      const palette = new DataView(bytes.buffer).getUint16(16 + 4, true);
      const frame0 = 16 + 6 + palette * 3;
      const len0 = new DataView(bytes.buffer).getUint16(frame0 + 3, true);
      return bytes[frame0 + 5 + len0 + 2];
    };
    expect(kinds(small)).toBe(KIND_RECTS);
    expect(kinds(big)).toBe(KIND_FULL);
  });
});
