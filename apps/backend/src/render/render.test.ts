import { describe, expect, test } from "bun:test";
import { BLACK, Canvas, parseColor, WHITE } from "./canvas.js";
import { encodeDisplay, HEADER_LENGTH, simulatePanel } from "./encode.js";
import { CHAR_WIDTH, measureText } from "./font.js";
import { encodePng } from "./png.js";
import { pagesOf } from "../widgets/base.js";
import { MessageWidgetPlugin } from "../widgets/message.js";
import { ClockWidgetPlugin } from "../widgets/clock.js";

const W = 128;
const H = 32;
// The level maths below is written for 4 bits (steps of 16); the production default is 5.
const settings = { width: W, height: H, pollAfterSec: 10, bitDepth: 4 };

function litPixels(canvas: Canvas, x0 = 0, x1 = canvas.width): number {
  let n = 0;
  for (let y = 0; y < canvas.height; y++)
    for (let x = x0; x < x1; x++) {
      const [r, g, b] = canvas.getPixel(x, y);
      if (r || g || b) n++;
    }
  return n;
}

describe("encodeDisplay settings", () => {
  // These tests look at a one-frame clip; its palette starts after the 16 byte header and 6 byte clip head.
  const PALETTE = HEADER_LENGTH + 6;
  const encode = (frames: { canvas: Canvas; durationSec: number }[], s: object) => encodeDisplay([{ frames }], s as typeof settings);
  const frame = () => {
    const c = new Canvas(W, H);
    c.fillRect(0, 0, 4, 4, [255, 0, 0]);
    return c;
  };

  test("dims the palette, rounding each channel to a level the panel can show", () => {
    const c = new Canvas(W, H);
    c.fillRect(0, 0, 1, 1, [255, 100, 0]);
    const { body, etag } = encode([{ canvas: c, durationSec: 4 }], { ...settings, dimPercent: 10 });
    const palette = Array.from(body.slice(PALETTE, PALETTE + 3));
    expect(palette).toEqual([32, 16, 0]); // 255 -> 26 -> 32, 100 -> 10 -> 16, 0 stays off
    // Pixels are untouched, only the palette changes, and so does the etag.
    expect(etag).not.toBe(encode([{ canvas: c, durationSec: 4 }], settings).etag);
  });

  test("dimming turns faint channels off instead of boosting them", () => {
    const c = new Canvas(W, H);
    c.fillRect(0, 0, 1, 1, [30, 20, 10]);
    const { body } = encode([{ canvas: c, durationSec: 4 }], { ...settings, dimPercent: 45 });
    const palette = Array.from(body.slice(PALETTE, PALETTE + 3));
    expect(palette).toEqual([16, 16, 0]); // 30 -> 14 -> 16, 20 -> 9 -> 16, 10 -> 5 -> 0
  });

  test("dimming keeps a dark red red instead of tinting it purple", () => {
    const c = new Canvas(W, H);
    c.fillRect(0, 0, 1, 1, [70, 12, 14]);
    const { body } = encode([{ canvas: c, durationSec: 4 }], { ...settings, dimPercent: 45 });
    // 70,12,14 -> 31,5,6: the faint green and blue go off rather than being lifted to a visible level
    expect(Array.from(body.slice(PALETTE, PALETTE + 3))).toEqual([32, 0, 0]);
  });

  test("color balance scales each channel, with or without dimming", () => {
    const c = new Canvas(W, H);
    c.fillRect(0, 0, 1, 1, [200, 200, 200]);
    const first = (s: object) =>
      Array.from(encode([{ canvas: c, durationSec: 4 }], { ...settings, ...s }).body.slice(PALETTE, PALETTE + 3));
    expect(first({ colorBalance: [1, 0.5, 0.25] })).toEqual([200, 100, 50]);
    // dimmed: 200 * 0.5 = 100 -> level 96/112; the balanced channels follow
    expect(first({ dimPercent: 50, colorBalance: [1, 0.5, 0.25] })).toEqual([96, 48, 32]);
    expect(first({ colorBalance: [1, 1, 1] })).toEqual([200, 200, 200]);
    expect(first({ colorBalance: [2, 1, 1] })[0]).toBe(255); // clamps
  });

  test("more bit depth means finer dimmed levels", () => {
    const c = new Canvas(W, H);
    c.fillRect(0, 0, 1, 1, [100, 100, 100]);
    const first = (bitDepth: number) =>
      encode([{ canvas: c, durationSec: 4 }], { ...settings, dimPercent: 50, bitDepth }).body[PALETTE];
    expect(first(4)).toBe(48); // 50 -> nearest of steps of 16
    expect(first(5)).toBe(48); // 50 -> steps of 8 -> 48
    expect(first(6)).toBe(52); // 50 -> steps of 4 -> 52
  });

  test("brightness 0 in the header turns the panel off", () => {
    const { body } = encode([{ canvas: frame(), durationSec: 4 }], { ...settings, brightness: 0 });
    expect(body[12]).toBe(0);
  });

  test("etag is stable for identical input", () => {
    const a = encode([{ canvas: frame(), durationSec: 4 }], settings);
    const b = encode([{ canvas: frame(), durationSec: 4 }], settings);
    expect(a.etag).toBe(b.etag);
  });

  test("etag changes when pixels, duration, or settings change", () => {
    const base = encode([{ canvas: frame(), durationSec: 4 }], settings).etag;

    const moved = frame();
    moved.setPixel(50, 10, WHITE);
    expect(encode([{ canvas: moved, durationSec: 4 }], settings).etag).not.toBe(base);
    expect(encode([{ canvas: frame(), durationSec: 5 }], settings).etag).not.toBe(base);
    // Settings changes must reach the device even if pixels are identical.
    expect(encode([{ canvas: frame(), durationSec: 4 }], { ...settings, pollAfterSec: 30 }).etag).not.toBe(base);
    expect(encode([{ canvas: frame(), durationSec: 4 }], { ...settings, brightness: 50 }).etag).not.toBe(base);
  });

  test("rejects frames that don't match the display size", () => {
    expect(() => encode([{ canvas: new Canvas(64, 32), durationSec: 1 }], settings)).toThrow();
  });
});

describe("text rendering", () => {
  test("left-aligned text starts at x and advances one cell per char", () => {
    const c = new Canvas(W, H);
    c.text("HI", 10, 8, WHITE);
    expect(litPixels(c, 0, 10)).toBe(0);
    expect(litPixels(c, 10, 10 + measureText("HI"))).toBeGreaterThan(0);
    expect(litPixels(c, 10 + measureText("HI"))).toBe(0);
  });

  test("right-aligned text ends at x", () => {
    const c = new Canvas(W, H);
    c.text("12m", W - 2, 8, WHITE, { align: "right" });
    expect(litPixels(c, 0, W - 2 - 3 * CHAR_WIDTH)).toBe(0);
    expect(litPixels(c, W - 2)).toBe(0);
  });

  test("a row's text stays inside its 16px band", () => {
    const c = new Canvas(W, H);
    c.text("Wakefield gjpqy", 0, 8, WHITE); // includes descenders
    for (let y = 16; y < H; y++)
      for (let x = 0; x < W; x++) expect(c.getPixel(x, y)).toEqual(BLACK);
  });

  test("unsupported characters fall back instead of throwing", () => {
    const c = new Canvas(W, H);
    expect(() => c.text("caf\u00e9 \u{1F687}", 0, 8, WHITE)).not.toThrow();
    expect(litPixels(c)).toBeGreaterThan(0);
  });
});

describe("parseColor", () => {
  test("parses #RRGGBB and #RGB", () => {
    expect(parseColor("#00FFAA")).toEqual([0, 255, 170]);
    expect(parseColor("f00")).toEqual([255, 0, 0]);
  });
  test("falls back on garbage", () => {
    expect(parseColor("nope")).toEqual([255, 255, 255]);
    expect(parseColor(undefined, [1, 2, 3])).toEqual([1, 2, 3]);
  });
});

describe("widget renderers", () => {
  const ctx = { width: W, height: H };

  test("message draws in its configured color on row 0 only", () => {
    const [canvas, ...rest] = pagesOf(new MessageWidgetPlugin().render({ text: "Hello", color: "#00FF00" }, ctx)) as Canvas[];
    expect(rest).toHaveLength(0);
    expect(litPixels(canvas!)).toBeGreaterThan(0);
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const px = canvas!.getPixel(x, y);
        if (px[0] || px[1] || px[2]) {
          expect(px).toEqual([0, 255, 0]);
          expect(y).toBeLessThan(16);
        }
      }
  });

  describe("message marquee", () => {
    const message = new MessageWidgetPlugin();
    const long = "Subway service is running with delays on the A and C lines";
    const litCols = (c: Canvas, x0: number, x1: number) => litPixels(c, x0, x1);

    test("text that fits stays one static page", () => {
      expect(Array.isArray(message.render({ text: "Hello", scroll: true }, ctx))).toBe(true);
    });

    test("long text scrolls and loops when scroll is on", () => {
      const result = message.render({ text: long, color: "#FFFFFF", scroll: true }, ctx);
      expect(Array.isArray(result)).toBe(false);
      const pages = pagesOf(result) as { canvas: Canvas; durationSec: number }[];
      expect((result as { loop: boolean }).loop).toBe(true);
      expect(pages.length).toBeGreaterThan(3);
      expect(pages.length).toBeLessThanOrEqual(16);
      // Holds at both ends, short steps between
      expect(pages[0]!.durationSec).toBeGreaterThan(pages[1]!.durationSec);
      expect(pages.at(-1)!.durationSec).toBeGreaterThan(pages[1]!.durationSec);
      // The text moves and never leaves its row or its margins
      expect(Array.from(pages[0]!.canvas.data)).not.toEqual(Array.from(pages[1]!.canvas.data));
      for (const page of pages) {
        expect(litCols(page.canvas, 0, 2)).toBe(0);
        expect(litCols(page.canvas, W - 2, W)).toBe(0);
        for (let y = 16; y < H; y++) for (let x = 0; x < W; x++) expect(page.canvas.getPixel(x, y)).toEqual([0, 0, 0]);
      }
    });

    test("the last page shows the end of the message", () => {
      const pages = pagesOf(message.render({ text: long, scroll: true }, ctx)) as { canvas: Canvas }[];
      expect(litCols(pages.at(-1)!.canvas, W - 8, W - 2)).toBeGreaterThan(0);
    });

    test("with scroll off, long text is cut to the panel and stays one page", () => {
      const result = message.render({ text: long, scroll: false }, ctx);
      expect(Array.isArray(result)).toBe(true);
      expect(result).toHaveLength(1);
    });

    test("limits the length of a message", () => {
      expect(() => message.validateConfig({ text: "x".repeat(201) })).toThrow();
      expect(message.validateConfig({ text: "x".repeat(200) })).toBe(true);
    });
  });

  test("clock draws both rows", () => {
    const [canvas] = new ClockWidgetPlugin().render(
      { time: "4:15 PM", date: "Nov 11", timezone: "EST" },
      ctx,
    );
    const rowLit = (y0: number) => {
      let n = 0;
      for (let y = y0; y < y0 + 16; y++) for (let x = 0; x < W; x++) if (canvas!.getPixel(x, y).some(Boolean)) n++;
      return n;
    };
    expect(rowLit(0)).toBeGreaterThan(0);
    expect(rowLit(16)).toBeGreaterThan(0);
  });

  test("clock draws a weather icon at the right edge", () => {
    const iconLit = (weather: object) => {
      const [canvas] = new ClockWidgetPlugin().render(
        { time: "4:15 PM", date: "Nov 11", timezone: "EST", weather },
        ctx,
      );
      let n = 0;
      for (let y = 0; y < H; y++) for (let x = W - 18; x < W; x++) if (canvas!.getPixel(x, y).some(Boolean)) n++;
      return n;
    };
    const base = { temp: 45, unit: "F", summary: "RAIN" };
    expect(iconLit({ ...base, icon: "rain", isDay: true })).toBeGreaterThan(20);
    // Every icon draws something, by day and by night.
    for (const icon of ["clear", "partly", "cloudy", "fog", "rain", "snow", "storm"]) {
      expect(iconLit({ ...base, icon, isDay: true })).toBeGreaterThan(0);
      expect(iconLit({ ...base, icon, isDay: false })).toBeGreaterThan(0);
    }
  });
});

describe("encodePng", () => {
  test("produces a valid PNG signature and scales dimensions", () => {
    const png = encodePng([new Canvas(W, H)], 4);
    expect(Array.from(png.slice(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const view = new DataView(png.buffer, png.byteOffset);
    expect(view.getUint32(16)).toBe(W * 4);
    expect(view.getUint32(20)).toBe(H * 4);
  });
});

describe("simulatePanel", () => {
  const canvasOf = (rgb: [number, number, number]) => {
    const c = new Canvas(2, 1);
    c.fillRect(0, 0, 2, 1, rgb);
    return c;
  };

  test("truncates to the panel's levels and shows them on a 0-255 scale", () => {
    // 4 bits: 100 >> 4 = 6 of 15 -> 102; full white stays 255
    expect(simulatePanel(canvasOf([100, 100, 100]), { bitDepth: 4, viewGamma: 1 }).getPixel(0, 0)).toEqual([102, 102, 102]);
    expect(simulatePanel(canvasOf([255, 255, 255]), { bitDepth: 4, viewGamma: 1 }).getPixel(0, 0)).toEqual([255, 255, 255]);
    // 5 bits: 100 >> 3 = 12 of 31 -> 99
    expect(simulatePanel(canvasOf([100, 100, 100]), { bitDepth: 5, viewGamma: 1 }).getPixel(0, 0)).toEqual([99, 99, 99]);
    // and 5 bits is the default
    expect(simulatePanel(canvasOf([100, 100, 100]), { viewGamma: 1 }).getPixel(0, 0)).toEqual([99, 99, 99]);
  });

  test("applies dimming and color balance first", () => {
    // 200 * 0.5 = 100 -> nearest step of 16 = 96 -> level 6 of 15 -> 102; blue * 0.5 -> 50 -> 48 -> level 3 -> 51
    expect(simulatePanel(canvasOf([200, 200, 200]), { dimPercent: 50, colorBalance: [1, 1, 0.5], bitDepth: 4, viewGamma: 1 }).getPixel(0, 0)).toEqual([102, 102, 51]);
  });

  test("encodes the light for a monitor by default, so mid-levels look as bright as on the panel", () => {
    // 5 bits: 100 -> level 12 of 31 = 39% of full light -> 255 * 0.39^(1/2.2) = ~166 on a monitor
    const [r] = simulatePanel(canvasOf([100, 100, 100]), {}).getPixel(0, 0);
    expect(r).toBeGreaterThan(155);
    expect(r).toBeLessThan(175);
    expect(simulatePanel(canvasOf([255, 255, 255]), {}).getPixel(0, 0)).toEqual([255, 255, 255]);
  });

  test("keeps black black and doesn't touch the source canvas", () => {
    const src = canvasOf([30, 20, 10]);
    simulatePanel(src, { dimPercent: 45 });
    expect(src.getPixel(0, 0)).toEqual([30, 20, 10]);
    expect(simulatePanel(canvasOf([0, 0, 0]), { dimPercent: 45 }).getPixel(0, 0)).toEqual([0, 0, 0]);
  });
});
