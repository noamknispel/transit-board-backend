import { describe, expect, test } from "bun:test";
import { GifWriter } from "omggif";
import { decodeGif, fitGeometry, importGif, resampleTimeline } from "./gif.js";
import { PixelArtWidgetPlugin } from "../widgets/pixelart.js";
import { pagesOf } from "../widgets/base.js";
import { Canvas } from "../render/canvas.js";

const RED = 0xff0000, GREEN = 0x00ff00, BLUE = 0x0000ff, BLACK = 0x000000;

interface GifFrame {
  /** Palette indices, w*h; omit for a frame of `fill` */
  pixels?: number[];
  fill?: number;
  delay?: number; // hundredths of a second
  rect?: [number, number, number, number];
  disposal?: number;
  transparent?: number;
}

/** A GIF written with omggif, so the tests exercise the real format. */
function makeGif(w: number, h: number, frames: GifFrame[], palette = [BLACK, RED, GREEN, BLUE]): Uint8Array {
  const buf = new Uint8Array(w * h * frames.length * 4 + 4096);
  const writer = new GifWriter(buf, w, h, { palette, loop: 0 });
  for (const f of frames) {
    const [x, y, fw, fh] = f.rect ?? [0, 0, w, h];
    writer.addFrame(x, y, fw, fh, f.pixels ?? new Array(fw * fh).fill(f.fill ?? 0), { delay: f.delay ?? 10, disposal: f.disposal ?? 0, transparent: f.transparent });
  }
  return buf.slice(0, writer.end());
}

const panel = { width: 16, height: 8 };

describe("decodeGif", () => {
  test("reads size, frames and delays (a delay of 1/100 s counts as 100 ms, like browsers)", () => {
    const gif = decodeGif(makeGif(4, 2, [{ fill: 1, delay: 20 }, { fill: 2, delay: 1 }]));
    expect([gif.width, gif.height]).toEqual([4, 2]);
    expect(gif.frames.map((f) => f.delayMs)).toEqual([200, 100]);
    expect(Array.from(gif.frames[0]!.rgb.slice(0, 3))).toEqual([255, 0, 0]);
    expect(Array.from(gif.frames[1]!.rgb.slice(0, 3))).toEqual([0, 255, 0]);
  });

  test("a frame that only covers part of the picture draws over the one before it", () => {
    const gif = decodeGif(makeGif(4, 1, [{ fill: 1 }, { rect: [2, 0, 2, 1], fill: 2 }]));
    const px = (f: number, x: number) => Array.from(gif.frames[f]!.rgb.slice(x * 3, x * 3 + 3));
    expect(px(1, 0)).toEqual([255, 0, 0]); // kept
    expect(px(1, 3)).toEqual([0, 255, 0]); // painted over
  });

  test("disposal 2 clears the previous frame's area, disposal 3 restores what was under it", () => {
    const clear = decodeGif(makeGif(2, 1, [{ fill: 1, disposal: 2 }, { rect: [0, 0, 1, 1], fill: 3, transparent: undefined }]));
    expect(Array.from(clear.frames[1]!.rgb.slice(3, 6))).toEqual([0, 0, 0]); // pixel 1 was cleared, not left red

    const restore = decodeGif(makeGif(2, 1, [{ fill: 1 }, { rect: [0, 0, 1, 1], fill: 3, disposal: 3 }, { rect: [1, 0, 1, 1], fill: 2 }]));
    expect(Array.from(restore.frames[2]!.rgb.slice(0, 3))).toEqual([255, 0, 0]); // the blue came off again
  });

  test("rejects files that aren't GIFs", () => {
    expect(() => decodeGif(new Uint8Array([1, 2, 3, 4]))).toThrow("isn't a GIF");
  });
});

describe("resampleTimeline", () => {
  test("picks the frame showing at each tick", () => {
    const frames = [{ delayMs: 300 }, { delayMs: 100 }, { delayMs: 200 }];
    expect(resampleTimeline(frames, 100, 10_000)).toEqual([0, 0, 0, 1, 2, 2]);
    expect(resampleTimeline(frames, 200, 10_000)).toEqual([0, 0, 2]);
  });

  test("stops at the time limit", () => {
    expect(resampleTimeline([{ delayMs: 5000 }], 100, 1000)).toHaveLength(10);
  });
});

describe("fitGeometry", () => {
  test("contain keeps the shape, cover fills and crops, stretch fills", () => {
    expect(fitGeometry(32, 32, 128, 32, "contain")).toMatchObject({ w: 32, h: 32 });
    expect(fitGeometry(64, 16, 128, 32, "contain")).toMatchObject({ w: 128, h: 32 });
    const cover = fitGeometry(32, 32, 128, 32, "cover");
    expect([cover.w, cover.h]).toEqual([128, 32]);
    expect(cover.crop).toEqual({ x: 0, y: 12, w: 32, h: 8 }); // the middle band
    expect(fitGeometry(32, 32, 128, 32, "stretch")).toMatchObject({ w: 128, h: 32, crop: { w: 32, h: 32 } });
  });
});

describe("importGif", () => {
  test("produces a pixel art config the widget accepts, centered shape kept", () => {
    const gif = makeGif(8, 8, [{ fill: 1, delay: 10 }, { fill: 2, delay: 10 }, { fill: 3, delay: 10 }]);
    const { config, warnings, seconds } = importGif(gif, { ...panel, fit: "contain" });
    expect([config.width, config.height]).toEqual([8, 8]); // fits the 16x8 panel as is
    expect(config.frames).toHaveLength(3);
    expect(config.frames.every((f) => f.delayMs === 100)).toBe(true);
    expect(seconds).toBeCloseTo(0.3);
    expect(warnings).toEqual([]);
    expect(new PixelArtWidgetPlugin().validateConfig(config)).toBe(true);
  });

  test("the imported art renders as the GIF's colors", async () => {
    const gif = makeGif(2, 2, [{ fill: 1, delay: 10 }, { fill: 3, delay: 10 }]);
    const { config } = importGif(gif, { width: 2, height: 2, fit: "stretch" });
    const plugin = new PixelArtWidgetPlugin();
    const pages = pagesOf(plugin.render(await plugin.getData(config), { width: 2, height: 2 })) as { canvas: Canvas }[];
    expect(pages[0]!.canvas.getPixel(0, 0)).toEqual([255, 0, 0]);
    expect(pages[1]!.canvas.getPixel(1, 1)).toEqual([0, 0, 255]);
  });

  test("a long GIF is cut to the time limit, with a note", () => {
    const gif = makeGif(4, 4, Array.from({ length: 30 }, (_, i) => ({ fill: i % 4, delay: 50 }))); // 15 s
    const { config, warnings } = importGif(gif, { ...panel, maxSeconds: 3 });
    expect(config.frames.reduce((n, f) => n + f.delayMs, 0)).toBeLessThanOrEqual(3000);
    expect(warnings.some((w) => w.includes("first 3 seconds"))).toBe(true);
  });

  test("a clip too big for the budget loses frame rate and colors until it fits", () => {
    // Noisy frames that all differ: expensive to send
    const noisy = (seed: number) => Array.from({ length: 16 * 8 }, (_, p) => ((p * 7 + seed * 13) % 4));
    const gif = makeGif(16, 8, Array.from({ length: 20 }, (_, i) => ({ pixels: noisy(i), delay: 10 })));
    const roomy = importGif(gif, { ...panel, maxBytes: 1_000_000 });
    const tight = importGif(gif, { ...panel, maxBytes: 1500 });
    expect(roomy.warnings).toEqual([]);
    expect(tight.bytes).toBeLessThan(roomy.bytes);
    expect(tight.config.frames.length).toBeLessThan(roomy.config.frames.length);
    expect(tight.warnings.some((w) => w.includes("frame rate"))).toBe(true);
  });

  test("says so when it can't fit at all", () => {
    const noisy = (seed: number) => Array.from({ length: 16 * 8 }, (_, p) => ((p * 7 + seed * 13) % 4));
    const gif = makeGif(16, 8, Array.from({ length: 20 }, (_, i) => ({ pixels: noisy(i), delay: 10 })));
    expect(importGif(gif, { ...panel, maxBytes: 10 }).warnings.some((w) => w.includes("room for"))).toBe(true);
  });

  test("a GIF with few colors keeps them exactly, even rare ones", () => {
    // Mostly black with a few red pixels: median cut would blend the red into the black
    const pixels = new Array(16 * 8).fill(0);
    pixels[5] = 1;
    pixels[40] = 1;
    const { config } = importGif(makeGif(16, 8, [{ pixels, delay: 10 }, { pixels: pixels.map((p) => (p ? 2 : 0)), delay: 10 }]), { ...panel, fit: "stretch" });
    expect([...config.palette].sort()).toEqual(["#000000", "#00ff00", "#ff0000"]);
  });

  test("one shared palette stays within the color limit", () => {
    const gif = makeGif(8, 8, [{ fill: 1 }, { fill: 2 }, { fill: 3 }]);
    expect(importGif(gif, panel).config.palette.length).toBeLessThanOrEqual(32);
  });
});
