import type { TimedPage, WidgetPlugin } from "./base.js";
import { Canvas, hexToRgb, parseColor, WHITE, type RGB } from "../render/canvas.js";
import { CHAR_WIDTH, measureText } from "../render/font.js";
import { drawBitmap, drawDisc, styleArt, type ArtStyle } from "../render/image.js";
import { ROW_HEIGHT, rowCenter, type RenderContext } from "../render/layout.js";
import { ART_SIZE, SpotifyService } from "../services/spotify.js";

const ARTIST_COLOR = hexToRgb(0xa0a0a0);
const PROGRESS_TRACK = hexToRgb(0x303030);
const PROGRESS_FILL = hexToRgb(0x1db954);
const TEXT_GAP = 4;
/** Blocks across the 32px art in the pixel style: 8 is chunky (4x4 pixels each), 16 finer, 4 chunkiest. */
export const ART_BLOCK_CHOICES = [4, 8, 16];
const RIGHT_MARGIN = 2;
/** Scrolling: hold the start and end so the text can be read, and keep the frame count (device RAM) small. */
const SCROLL_START_HOLD_SEC = 2.5;
const SCROLL_END_HOLD_SEC = 1.5;
const SCROLL_STEP_SEC = 0.3;
const SCROLL_MAX_FRAMES = 8;
const SCROLL_MIN_STEP_PX = 3;
/**
 * The spinning CD is a short flipbook of the disc at evenly spaced angles, one
 * revolution long. Every frame also carries a step of the text scroll, so
 * titles still scroll while the disc turns. Each frame costs board RAM, so
 * keep it small.
 */
const SPIN_FRAMES = 8;
const SPIN_STEP_SEC = 0.3;
const SPIN_TEXT_HOLD_FRAMES = 2;
export const ART_SHAPES = ["square", "cd"];

/**
 * Make `text` drawable in the ASCII-only bitmap font: accents are dropped
 * ("Beyonce"), typographic punctuation is flattened, anything else is removed.
 */
export function toDisplayText(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/[^\x20-\x7e]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Cut `text` to `max` characters, ending in "..." when it was shortened. */
export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return max <= 3 ? text.slice(0, max) : `${text.slice(0, max - 3)}...`;
}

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

/** How far through its scroll the text is on spin frame `k`: held at the start and end, moving in between. */
export function spinProgress(k: number, frames = SPIN_FRAMES, hold = SPIN_TEXT_HOLD_FRAMES): number {
  const moving = frames - 1 - 2 * hold;
  if (moving <= 0) return 0;
  return Math.min(1, Math.max(0, (k - hold) / moving));
}

/** Draw `text` shifted left by `offset` into a window; anything outside the window is clipped. */
function drawClipped(canvas: Canvas, text: string, offset: number, x: number, row: number, width: number, color: RGB): void {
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

/**
 * Spotify "Now Playing" widget plugin
 * Album art with the track and artist; only shown while a track is playing
 */
export class SpotifyWidgetPlugin implements WidgetPlugin {
  type = "spotify";
  name = "Now Playing";
  description = "Show the track currently playing on Spotify";
  defaultConfig = {
    color: "#FFFFFF",
    showProgress: true,
    progressPosition: "top",
    artStyle: "pixel",
    artShape: "square",
  };

  private service = new SpotifyService();

  validateConfig(config: any): boolean {
    if (!config || typeof config !== "object") {
      throw new Error("Config must be an object");
    }

    if (config.color !== undefined && typeof config.color !== "string") {
      throw new Error("color must be a string");
    }

    if (config.showProgress !== undefined && typeof config.showProgress !== "boolean") {
      throw new Error("showProgress must be a boolean");
    }

    if (config.progressPosition !== undefined && !["top", "bottom"].includes(config.progressPosition)) {
      throw new Error("progressPosition must be 'top' or 'bottom'");
    }

    if (config.artStyle !== undefined && !["pixel", "detail"].includes(config.artStyle)) {
      throw new Error("artStyle must be 'pixel' or 'detail'");
    }

    if (config.artShape !== undefined && !ART_SHAPES.includes(config.artShape)) {
      throw new Error(`artShape must be one of ${ART_SHAPES.join(", ")}`);
    }

    if (config.artBlocks !== undefined && !ART_BLOCK_CHOICES.includes(config.artBlocks)) {
      throw new Error(`artBlocks must be one of ${ART_BLOCK_CHOICES.join(", ")}`);
    }

    return true;
  }

  async getData(config: any): Promise<any> {
    this.validateConfig(config);

    const color = config.color || this.defaultConfig.color;
    const showProgress = config.showProgress ?? this.defaultConfig.showProgress;
    const progressPosition = config.progressPosition === "bottom" ? "bottom" : "top";
    const artStyle: ArtStyle = config.artStyle === "detail" ? "detail" : "pixel";
    const artShape = config.artShape === "cd" ? "cd" : "square";
    // Widgets without a choice use the backend default (SPOTIFY_ART_BLOCKS)
    const artBlocks: number | undefined = ART_BLOCK_CHOICES.includes(config.artBlocks) ? config.artBlocks : undefined;

    const { nowPlaying, fetchedAt } = await this.service.getNowPlaying();
    if (!nowPlaying) return { playing: false, color, showProgress, progressPosition, artStyle, artShape, artBlocks };

    return {
      playing: true,
      title: nowPlaying.title,
      artist: nowPlaying.artist,
      artUrl: nowPlaying.artUrl,
      // The answer may be a few seconds old; the track has kept moving since.
      progressMs: Math.min(nowPlaying.durationMs, nowPlaying.progressMs + (Date.now() - fetchedAt)),
      durationMs: nowPlaying.durationMs,
      color,
      showProgress,
      progressPosition,
      artStyle,
      artShape,
      artBlocks,
    };
  }

  isVisible(data: any): boolean {
    return data.playing === true;
  }

  render(data: any, ctx: RenderContext): (Canvas | TimedPage)[] {
    const decoded = SpotifyService.getArt(data.artUrl);
    const art =
      decoded &&
      styleArt(decoded, data.artStyle === "detail" ? "detail" : "pixel", undefined, ART_BLOCK_CHOICES.includes(data.artBlocks) ? data.artBlocks : undefined);

    const textX = art ? ART_SIZE + TEXT_GAP : 2;
    const windowWidth = Math.max(0, ctx.width - RIGHT_MARGIN - textX);

    // Row 0: title, row 1: artist
    const lines = [
      { text: toDisplayText(String(data.title ?? "")), color: parseColor(data.color, WHITE) },
      { text: toDisplayText(String(data.artist ?? "")), color: ARTIST_COLOR },
    ];

    const spinning = Boolean(art) && data.artShape === "cd";
    const draw = (offsets: number[], angle = 0): Canvas => {
      const canvas = new Canvas(ctx.width, ctx.height);
      if (art) {
        const artY = Math.floor((ctx.height - ART_SIZE) / 2);
        if (spinning) drawDisc(canvas, art, 0, artY, angle);
        else drawBitmap(canvas, art, 0, artY);
      }
      lines.forEach((line, row) => drawClipped(canvas, line.text, offsets[row]!, textX, row, windowWidth, line.color));

      // Thin progress bar along the top or bottom edge, from the art to the right edge
      const duration = Number(data.durationMs) || 0;
      if (data.showProgress !== false && duration > 0) {
        const barX = art ? ART_SIZE : 0;
        const barWidth = ctx.width - barX;
        const filled = Math.round((barWidth * Math.min(duration, Math.max(0, Number(data.progressMs) || 0))) / duration);
        const y = data.progressPosition === "bottom" ? ctx.height - 1 : 0;
        canvas.fillRect(barX, y, barWidth, 1, PROGRESS_TRACK);
        canvas.fillRect(barX, y, filled, 1, PROGRESS_FILL);
      }
      return canvas;
    };

    if (spinning) {
      const overflows = lines.map((l) => Math.max(0, measureText(l.text) - windowWidth));
      return Array.from({ length: SPIN_FRAMES }, (_, k) => ({
        canvas: draw(
          overflows.map((o) => Math.round(o * spinProgress(k))),
          (2 * Math.PI * k) / SPIN_FRAMES,
        ),
        durationSec: SPIN_STEP_SEC,
      }));
    }

    // Text that doesn't fit scrolls into view; text that fits stays put.
    const scroll = scrollOffsets(lines.map((l) => measureText(l.text) - windowWidth));
    if (scroll.length === 0) return [draw([0, 0])];
    return scroll.map((offsets, i) => ({
      canvas: draw(offsets),
      durationSec: i === 0 ? SCROLL_START_HOLD_SEC : i === scroll.length - 1 ? SCROLL_END_HOLD_SEC : SCROLL_STEP_SEC,
    }));
  }
}
