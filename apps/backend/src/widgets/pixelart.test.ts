import { describe, expect, test } from "bun:test";
import { Canvas } from "../render/canvas.js";
import { pagesOf } from "./base.js";
import { PixelArtWidgetPlugin } from "./pixelart.js";

const art = (width: number, height: number, indices: number[]) => ({
  width,
  height,
  background: "#000010",
  palette: ["#000000", "#ff0000"],
  pixels: Buffer.from(indices).toString("base64"),
});

describe("pixel art widget", () => {
  const plugin = new PixelArtWidgetPlugin();

  test("draws the picture centered on the panel over the background", async () => {
    const data = await plugin.getData(art(2, 2, [1, 0, 0, 1]));
    const [canvas] = pagesOf(plugin.render(data, { width: 10, height: 4 })) as Canvas[];
    // 2x2 art in a 10x4 panel starts at x=4, y=1
    expect(canvas!.getPixel(4, 1)).toEqual([255, 0, 0]);
    expect(canvas!.getPixel(5, 1)).toEqual([0, 0, 0]);
    expect(canvas!.getPixel(5, 2)).toEqual([255, 0, 0]);
    expect(canvas!.getPixel(0, 0)).toEqual([0, 0, 16]);
  });

  test("crops art larger than the panel around its middle", async () => {
    const data = await plugin.getData(art(4, 1, [0, 1, 1, 0]));
    const [canvas] = pagesOf(plugin.render(data, { width: 2, height: 1 })) as Canvas[];
    expect(canvas!.getPixel(0, 0)).toEqual([255, 0, 0]);
    expect(canvas!.getPixel(1, 0)).toEqual([255, 0, 0]);
  });

  test("rejects configs whose pixels don't fit", () => {
    expect(() => plugin.validateConfig(art(2, 2, [0, 0, 0]))).toThrow();
    expect(() => plugin.validateConfig(art(1, 1, [5]))).toThrow();
    expect(() => plugin.validateConfig({ ...art(1, 1, [0]), palette: ["red"] })).toThrow();
    expect(() => plugin.validateConfig({ ...art(1, 1, [0]), width: 0 })).toThrow();
    expect(plugin.validateConfig(art(2, 2, [0, 1, 1, 0]))).toBe(true);
  });

  describe("animation", () => {
    const frames = (...delays: number[]) =>
      delays.map((delayMs, i) => ({ pixels: Buffer.from([i % 2, (i + 1) % 2]).toString("base64"), delayMs }));
    const animated = (extra: object = {}) => ({ width: 2, height: 1, palette: ["#000000", "#ff0000"], frames: frames(200, 300, 200), ...extra });

    test("frames play in order with their own delays, and loop by default", async () => {
      const data = await plugin.getData(animated());
      const result = plugin.render(data, { width: 2, height: 1 });
      expect(Array.isArray(result)).toBe(false);
      expect((result as { loop: boolean }).loop).toBe(true);
      const pages = pagesOf(result) as { canvas: Canvas; durationSec: number }[];
      expect(pages.map((p) => p.durationSec)).toEqual([0.2, 0.3, 0.2]);
      expect(pages[0]!.canvas.getPixel(0, 0)).toEqual([0, 0, 0]);
      expect(pages[1]!.canvas.getPixel(0, 0)).toEqual([255, 0, 0]);
    });

    test("loop can be turned off", async () => {
      const data = await plugin.getData(animated({ loop: false }));
      expect((plugin.render(data, { width: 2, height: 1 }) as { loop: boolean }).loop).toBe(false);
    });

    test("a single frame is a plain picture", async () => {
      const data = await plugin.getData(animated({ frames: frames(500) }));
      expect(Array.isArray(plugin.render(data, { width: 2, height: 1 }))).toBe(true);
    });

    test("validates frames", () => {
      expect(plugin.validateConfig(animated())).toBe(true);
      expect(() => plugin.validateConfig(animated({ frames: [] }))).toThrow();
      expect(() => plugin.validateConfig(animated({ frames: [{ pixels: "AAAA", delayMs: 200 }] }))).toThrow(); // wrong size
      expect(() => plugin.validateConfig(animated({ frames: frames(50) }))).toThrow(); // under 100 ms
      expect(() => plugin.validateConfig(animated({ frames: [{ pixels: Buffer.from([0, 9]).toString("base64"), delayMs: 200 }] }))).toThrow(); // bad index
      expect(() => plugin.validateConfig(animated({ loop: "yes" }))).toThrow();
      expect(() => plugin.validateConfig(animated({ frames: Array.from({ length: 121 }, () => frames(200)[0]) }))).toThrow();
    });

    test("palettes can use all 256 colors", () => {
      const palette = Array.from({ length: 256 }, (_, i) => `#${i.toString(16).padStart(2, "0")}0000`);
      expect(plugin.validateConfig({ ...art(1, 1, [0]), palette })).toBe(true);
      expect(() => plugin.validateConfig({ ...art(1, 1, [0]), palette: [...palette, "#ffffff"] })).toThrow();
    });
  });

  test("default config is valid", () => {
    expect(plugin.validateConfig(plugin.defaultConfig)).toBe(true);
  });
});
