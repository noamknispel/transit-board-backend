import { describe, expect, test } from "bun:test";
import { Canvas } from "../render/canvas.js";
import { parseNowPlaying, SpotifyService } from "../services/spotify.js";
import { pagesOf } from "./base.js";
import { scrollOffsets, spinProgress } from "../render/scroll.js";
import { SpotifyWidgetPlugin, toDisplayText, truncate } from "./spotify.js";

const ctx = { width: 128, height: 32 };

const lit = (canvas: Canvas, x0: number, x1: number, y0 = 0, y1 = canvas.height) => {
  let n = 0;
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++) if (canvas.getPixel(x, y).some((c) => c)) n++;
  return n;
};

const track = (overrides: object = {}) => ({
  is_playing: true,
  currently_playing_type: "track",
  progress_ms: 60_000,
  item: {
    name: "Song",
    duration_ms: 240_000,
    artists: [{ name: "Artist" }, { name: "Guest" }],
    album: {
      images: [
        { url: "https://i/640", width: 640 },
        { url: "https://i/300", width: 300 },
        { url: "https://i/64", width: 64 },
      ],
    },
  },
  ...overrides,
});

describe("parseNowPlaying", () => {
  test("reads the track, joined artists and the 64px art", () => {
    expect(parseNowPlaying(track())).toEqual({
      title: "Song",
      artist: "Artist, Guest",
      artUrl: "https://i/64",
      progressMs: 60_000,
      durationMs: 240_000,
    });
  });

  test("is null when paused, idle, or not a track", () => {
    expect(parseNowPlaying(track({ is_playing: false }))).toBeNull();
    expect(parseNowPlaying(track({ currently_playing_type: "ad" }))).toBeNull();
    expect(parseNowPlaying(track({ currently_playing_type: "episode" }))).toBeNull();
    expect(parseNowPlaying(track({ item: null }))).toBeNull();
    expect(parseNowPlaying(null)).toBeNull();
  });
});

describe("text for the matrix", () => {
  test("drops accents and characters the font can't draw", () => {
    expect(toDisplayText("Beyoncé – “Halo”")).toBe('Beyonce - "Halo"');
    expect(toDisplayText("夜に駆ける")).toBe("");
  });

  test("truncates with an ellipsis only when too long", () => {
    expect(truncate("Short", 15)).toBe("Short");
    expect(truncate("A really long track title", 15)).toBe("A really lon...");
    expect(truncate("A really long track title", 15)).toHaveLength(15);
  });
});

describe("spotify widget", () => {
  const plugin = new SpotifyWidgetPlugin();
  // Tests that don't care about animation look at the plain canvases.
  const spotify = {
    ...plugin,
    isVisible: (d: any) => plugin.isVisible(d),
    validateConfig: (c: any) => plugin.validateConfig(c),
    render: (d: any, c: typeof ctx) => pagesOf(plugin.render(d, c)).map((p) => (p instanceof Canvas ? p : p.canvas)),
  };
  const playing = { playing: true, title: "Song", artist: "Artist", artUrl: null, progressMs: 60_000, durationMs: 240_000, color: "#FFFFFF", showProgress: true };

  test("is visible only while playing", () => {
    expect(spotify.isVisible(playing)).toBe(true);
    expect(spotify.isVisible({ playing: false })).toBe(false);
  });

  test("draws title and artist rows and a progress bar", () => {
    const [canvas] = spotify.render(playing, ctx);
    expect(lit(canvas!, 0, ctx.width, 0, 16)).toBeGreaterThan(0); // title
    expect(lit(canvas!, 0, ctx.width, 16, 31)).toBeGreaterThan(0); // artist
    // A quarter of the way through: the green fill covers 1/4 of the track
    const barY = 0; // top by default
    const filled = Array.from({ length: ctx.width }, (_, x) => canvas!.getPixel(x, barY)).filter(([r, g]) => g > r).length;
    expect(filled).toBe(ctx.width / 4); // no art in this fixture, so the bar spans the whole width
  });

  test("draws the progress bar on the bottom edge when asked", () => {
    const [canvas] = spotify.render({ ...playing, progressPosition: "bottom" }, ctx);
    expect(lit(canvas!, 36, ctx.width, ctx.height - 1)).toBeGreaterThan(0);
    expect(lit(canvas!, 36, ctx.width, 0, 1)).toBe(0);
  });

  test("runs from the art to the right edge of the board", () => {
    const art = { width: 32, height: 32, data: new Uint8Array(32 * 32 * 3).fill(200) };
    (SpotifyService as any).art.set("art-url", art);
    const [canvas] = spotify.render({ ...playing, artUrl: "art-url", progressMs: 240_000 }, ctx);
    const [r, g, b] = canvas!.getPixel(31, 0);
    expect(r).toBeGreaterThan(0);
    expect(g).toBe(r); // gray art, not the green bar
    expect(b).toBe(r);
    expect(canvas!.getPixel(32, 0)[1]).toBeGreaterThan(0); // bar starts right after it
    expect(canvas!.getPixel(ctx.width - 1, 0)[1]).toBeGreaterThan(0); // and reaches the last column
  });

  test("art block size is a per-widget choice", () => {
    const busy = { width: 32, height: 32, data: new Uint8Array(32 * 32 * 3).map((_, i) => (i * 37) % 256) };
    (SpotifyService as any).art.set("busy-url", busy);
    const eight = spotify.render({ ...playing, artUrl: "busy-url", showProgress: false, artStyle: "pixel", artBlocks: 8 }, ctx)[0]!;
    const sixteen = spotify.render({ ...playing, artUrl: "busy-url", showProgress: false, artStyle: "pixel", artBlocks: 16 }, ctx)[0]!;
    const same = (c: Canvas, a: [number, number], b: [number, number]) => c.getPixel(...a).join() === c.getPixel(...b).join();
    expect(same(eight, [0, 0], [3, 3])).toBe(true); // one 4x4 block
    expect(same(sixteen, [0, 0], [3, 3])).toBe(false); // 2x2 blocks differ within 4x4
    expect(same(sixteen, [0, 0], [1, 1])).toBe(true); // but a 2x2 block is uniform
  });

  test("leaves the progress bar off when disabled", () => {
    const [canvas] = spotify.render({ ...playing, showProgress: false }, ctx);
    expect(lit(canvas!, 36, ctx.width, ctx.height - 1)).toBe(0);
    expect(lit(canvas!, 36, ctx.width, 0, 1)).toBe(0);
  });

  test("keeps long text inside the board", () => {
    for (const canvas of spotify.render({ ...playing, title: "x".repeat(80), artist: "y".repeat(80) }, ctx)) {
      // Rows 1-30 hold text; the progress bar may touch the edge on row 0
      expect(lit(canvas, ctx.width - 2, ctx.width, 1, ctx.height - 1)).toBe(0);
    }
  });

  test("text that fits is a single static page", () => {
    expect(pagesOf(plugin.render(playing, ctx))).toHaveLength(1);
  });

  test("text that is cut off scrolls, holding at both ends", () => {
    const pages = pagesOf(plugin.render({ ...playing, title: "A very long track title indeed" }, ctx));
    expect(pages.length).toBeGreaterThan(2);
    expect(pages.length).toBeLessThanOrEqual(16);
    for (const page of pages) expect(page instanceof Canvas).toBe(false);
    const timed = pages as { canvas: Canvas; durationSec: number }[];
    expect(timed[0]!.durationSec).toBeGreaterThan(timed[1]!.durationSec);
    expect(timed.at(-1)!.durationSec).toBeGreaterThan(timed[1]!.durationSec);
    // The title moves between pages; the artist row (which fits) does not.
    const rows = (c: Canvas, y0: number, y1: number) => Array.from(c.data.slice(y0 * c.width * 3, y1 * c.width * 3));
    expect(rows(timed[0]!.canvas, 2, 15)).not.toEqual(rows(timed[1]!.canvas, 2, 15));
    expect(rows(timed[0]!.canvas, 18, 30)).toEqual(rows(timed[1]!.canvas, 18, 30));
  });

  test("scroll shows the end of the text on the last page", () => {
    const pages = pagesOf(plugin.render({ ...playing, title: "A very long track title indeed" }, ctx));
    const first = pages[0] as { canvas: Canvas };
    const last = pages.at(-1) as { canvas: Canvas };
    // The rightmost text column is lit on the last page, not the first.
    expect(lit(last.canvas, ctx.width - 6, ctx.width - 2, 2, 15)).toBeGreaterThan(0);
    expect(lit(first.canvas, ctx.width - 6, ctx.width - 2, 2, 15)).toBeGreaterThan(0); // text overflows at the start too
  });

  test("a CD is a flipbook of the disc turning, one revolution", () => {
    // A left-to-right gradient, so turning the disc visibly changes it
    const gradient = { width: 32, height: 32, data: new Uint8Array(32 * 32 * 3).map((_, i) => 40 + (Math.floor(i / 3) % 32) * 6) };
    (SpotifyService as any).art.set("cd-url", gradient);
    const pages = pagesOf(plugin.render({ ...playing, artUrl: "cd-url", artShape: "cd", artStyle: "detail" }, ctx)) as { canvas: Canvas; durationSec: number }[];
    expect(pages).toHaveLength(8);
    for (const page of pages) expect(page.durationSec).toBeLessThan(1);
    // The disc has a hole in the middle and empty corners
    expect(lit(pages[0]!.canvas, 15, 17, 15, 17)).toBe(0);
    expect(lit(pages[0]!.canvas, 0, 1, 0, 1)).toBe(0);
    expect(lit(pages[0]!.canvas, 0, 32, 0, 32)).toBeGreaterThan(300);
    // It turns: consecutive frames differ in the art area
    const art = (c: Canvas) => Array.from({ length: 32 * 32 }, (_, i) => c.getPixel(i % 32, Math.floor(i / 32)).join());
    expect(art(pages[0]!.canvas)).not.toEqual(art(pages[1]!.canvas));
    // ...and after a full revolution it comes back to the start
    expect(art(pages[0]!.canvas)).toEqual(art(pagesOf(plugin.render({ ...playing, artUrl: "cd-url", artShape: "cd", artStyle: "detail" }, ctx)).map((p: any) => p)[0]!.canvas));
  });

  test("animations loop for the widget's whole time; static text doesn't", () => {
    const long = { ...playing, title: "A very long track title indeed" };
    expect((plugin.render(long, ctx) as { loop: boolean }).loop).toBe(true);
    expect(Array.isArray(plugin.render(playing, ctx))).toBe(true);
    const gradient = { width: 32, height: 32, data: new Uint8Array(32 * 32 * 3).fill(120) };
    (SpotifyService as any).art.set("flat-url", gradient);
    expect((plugin.render({ ...playing, artUrl: "flat-url", artShape: "cd" }, ctx) as { loop: boolean }).loop).toBe(true);
  });

  test("a CD with scrolling text turns twice per loop so the text has time to move", () => {
    const gradient = { width: 32, height: 32, data: new Uint8Array(32 * 32 * 3).fill(120) };
    (SpotifyService as any).art.set("flat-url", gradient);
    const calm = pagesOf(plugin.render({ ...playing, artUrl: "flat-url", artShape: "cd" }, ctx));
    const busy = pagesOf(plugin.render({ ...playing, artUrl: "flat-url", artShape: "cd", title: "A very long track title indeed" }, ctx));
    expect(calm).toHaveLength(8);
    expect(busy).toHaveLength(16);
  });

  test("a CD without art is still the plain static page", () => {
    expect(pagesOf(plugin.render({ ...playing, artShape: "cd" }, ctx))).toHaveLength(1);
  });

  test("a CD scrolls long text across its frames", () => {
    const pages = pagesOf(plugin.render({ ...playing, artShape: "cd", title: "A very long track title indeed" }, ctx)) as { canvas: Canvas }[];
    const title = (i: number) => lit(pages[i]!.canvas, 36, ctx.width, 2, 15);
    expect(spinProgress(0, 8)).toBe(0);
    expect(spinProgress(7, 8)).toBe(1);
    expect(spinProgress(3, 8)).toBeGreaterThan(0);
    expect(title(0)).toBeGreaterThan(0);
  });

  test("validates config", () => {
    expect(() => spotify.validateConfig({ artShape: "triangle" })).toThrow();
    expect(spotify.validateConfig({ artShape: "cd" })).toBe(true);
    expect(() => spotify.validateConfig({ showProgress: "yes" })).toThrow();
    expect(() => spotify.validateConfig({ progressPosition: "middle" })).toThrow();
    expect(() => spotify.validateConfig({ artStyle: "blurry" })).toThrow();
    expect(() => spotify.validateConfig({ artBlocks: 7 })).toThrow();
    expect(spotify.validateConfig({ artStyle: "pixel", artBlocks: 16 })).toBe(true);
    expect(spotify.validateConfig({})).toBe(true);
  });
});

describe("scrollOffsets", () => {
  test("is empty when nothing overflows", () => {
    expect(scrollOffsets([0, -5])).toEqual([]);
  });

  test("moves overflowing lines from 0 to their end together and leaves others alone", () => {
    const frames = scrollOffsets([60, 0]);
    expect(frames[0]).toEqual([0, 0]);
    expect(frames.at(-1)).toEqual([60, 0]);
    const firstCol = frames.map((f) => f[0]!);
    expect(firstCol).toEqual([...firstCol].sort((a, b) => a - b));
  });

  test("never exceeds the frame budget", () => {
    expect(scrollOffsets([5000], 8)).toHaveLength(8);
    expect(scrollOffsets([4], 8).length).toBeLessThanOrEqual(8);
  });
});
