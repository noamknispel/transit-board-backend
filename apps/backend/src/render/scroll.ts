import { Canvas, type RGB } from "./canvas.js";
import { ROW_HEIGHT } from "./layout.js";

/** Longest a scroll may be, in frames (start and end holds included). */
export const SCROLL_MAX_FRAMES = 16;
/** Smallest jump between frames; more frames than this buys smoothness, at a cost in bytes. */
export const SCROLL_MIN_STEP_PX = 3;

/**
 * Horizontal offsets (px) for each frame of a scroll, as one entry per frame
 * per line: every line that overflows its window moves from 0 to its own
 * `overflow`, arriving together on the last frame. Lines that fit stay at 0.
 * Returns [] when nothing overflows.
 */
export function scrollOffsets(overflows: number[], maxFrames = SCROLL_MAX_FRAMES): number[][] {
  const longest = Math.max(0, ...overflows);
  if (longest <= 0) return [];
  // Prefer a smooth step, but never exceed the frame budget (start + end holds included).
  const moving = Math.min(maxFrames - 2, Math.max(1, Math.ceil(longest / SCROLL_MIN_STEP_PX)));
  const frames: number[][] = [overflows.map(() => 0)];
  for (let k = 1; k <= moving; k++) {
    frames.push(overflows.map((o) => Math.round((Math.max(0, o) * k) / (moving + 1))));
  }
  frames.push(overflows.map((o) => Math.max(0, o)));
  return frames;
}

/** How far through its scroll the text is on frame `k` of `frames`: held at the start and end, moving in between. */
export function spinProgress(k: number, frames: number, hold = Math.floor(frames / 4)): number {
  const moving = frames - 1 - 2 * hold;
  if (moving <= 0) return 0;
  return Math.min(1, Math.max(0, (k - hold) / moving));
}

/**
 * Draw `text` shifted left by `offset` into a window `width` wide whose left
 * edge is at `x` on text row `row`; anything outside the window is clipped.
 */
export function drawClipped(canvas: Canvas, text: string, offset: number, x: number, row: number, width: number, color: RGB): void {
  const strip = new Canvas(width, ROW_HEIGHT);
  strip.text(text, -offset, ROW_HEIGHT / 2, color);
  const y0 = row * ROW_HEIGHT;
  for (let y = 0; y < ROW_HEIGHT; y++) {
    for (let xx = 0; xx < width; xx++) {
      const px = strip.getPixel(xx, y);
      if (px[0] || px[1] || px[2]) canvas.setPixel(x + xx, y0 + y, px);
    }
  }
}
