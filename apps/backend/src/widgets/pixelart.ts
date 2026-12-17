import type { RenderResult, WidgetPlugin } from "./base.js";
import { Canvas, parseColor, BLACK } from "../render/canvas.js";
import type { RenderContext } from "../render/layout.js";

/** Largest drawing the editor can make; anything bigger than the panel is cropped when shown. */
export const MAX_ART_WIDTH = 256;
export const MAX_ART_HEIGHT = 64;
/** Each widget has its own palette on the wire, so art may use all 256 colors. */
export const MAX_ART_COLORS = 256;
/** Most frames an animation may have, and the range of a frame's time on screen. */
export const MAX_ART_FRAMES = 120;
export const MIN_DELAY_MS = 100;
export const MAX_DELAY_MS = 60_000;

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

/**
 * Pixel art widget plugin
 * A picture drawn (or imported) in the dashboard, centered on the panel.
 *
 * Config: `palette` is up to 256 "#RRGGBB" colors and `pixels` is base64 of
 * width*height bytes, one palette index per pixel, row-major from the top-left.
 *
 * An animation (an imported GIF) uses `frames` instead: a list of
 * { pixels, delayMs } that share the palette and size. It loops for as long as
 * the widget is on screen unless `loop` is false.
 */
export class PixelArtWidgetPlugin implements WidgetPlugin {
  type = "pixelart";
  name = "Pixel Art";
  description = "Show a picture drawn or imported in the dashboard";
  defaultConfig = {
    width: 128,
    height: 32,
    background: "#000000",
    palette: ["#000000"],
    pixels: Buffer.alloc(128 * 32).toString("base64"),
  };

  validateConfig(config: any): boolean {
    if (!config || typeof config !== "object") {
      throw new Error("Config must be an object");
    }

    const { width, height, background, palette, pixels, frames, loop } = config;

    if (!Number.isInteger(width) || width < 1 || width > MAX_ART_WIDTH) {
      throw new Error(`width must be a whole number from 1 to ${MAX_ART_WIDTH}`);
    }
    if (!Number.isInteger(height) || height < 1 || height > MAX_ART_HEIGHT) {
      throw new Error(`height must be a whole number from 1 to ${MAX_ART_HEIGHT}`);
    }

    if (background !== undefined && (typeof background !== "string" || !HEX_COLOR.test(background))) {
      throw new Error("background must be a #RRGGBB color");
    }

    if (!Array.isArray(palette) || palette.length < 1 || palette.length > MAX_ART_COLORS) {
      throw new Error(`palette must have 1 to ${MAX_ART_COLORS} colors`);
    }
    if (!palette.every((c) => typeof c === "string" && HEX_COLOR.test(c))) {
      throw new Error("palette colors must be #RRGGBB strings");
    }

    const check = (b64: unknown, where: string) => {
      if (typeof b64 !== "string") {
        throw new Error(`${where} must be a base64 string`);
      }
      const bytes = Buffer.from(b64, "base64");
      if (bytes.length !== width * height) {
        throw new Error(`${where} must hold ${width * height} entries (width x height), got ${bytes.length}`);
      }
      if (bytes.some((i) => i >= palette.length)) {
        throw new Error(`${where} refer to a palette color that doesn't exist`);
      }
    };

    if (frames !== undefined) {
      if (!Array.isArray(frames) || frames.length < 1 || frames.length > MAX_ART_FRAMES) {
        throw new Error(`frames must be a list of 1 to ${MAX_ART_FRAMES} frames`);
      }
      frames.forEach((f: any, i: number) => {
        if (!f || typeof f !== "object") throw new Error(`frame ${i + 1} must be an object`);
        check(f.pixels, `frame ${i + 1} pixels`);
        if (!Number.isInteger(f.delayMs) || f.delayMs < MIN_DELAY_MS || f.delayMs > MAX_DELAY_MS) {
          throw new Error(`frame ${i + 1} delayMs must be a whole number from ${MIN_DELAY_MS} to ${MAX_DELAY_MS}`);
        }
      });
    } else {
      check(pixels, "pixels");
    }
    if (loop !== undefined && typeof loop !== "boolean") {
      throw new Error("loop must be a boolean");
    }

    return true;
  }

  async getData(config: any): Promise<any> {
    this.validateConfig(config);
    const { width, height, background, palette, pixels, frames, loop } = config;
    return {
      width,
      height,
      background: background ?? "#000000",
      palette,
      // One picture is a one-frame animation
      frames: frames ?? [{ pixels, delayMs: 0 }],
      loop: loop !== false,
    };
  }

  render(data: any, ctx: RenderContext): RenderResult {
    const background = parseColor(data.background, BLACK);
    const colors = (data.palette as string[]).map((c) => parseColor(c, BLACK));
    const width: number = data.width;
    const height: number = data.height;
    // Smaller art sits in the middle; larger art is cropped around its middle.
    const offX = Math.floor((ctx.width - width) / 2);
    const offY = Math.floor((ctx.height - height) / 2);

    const draw = (pixels: string): Canvas => {
      const canvas = new Canvas(ctx.width, ctx.height);
      canvas.fillRect(0, 0, ctx.width, ctx.height, background);
      const bytes = Buffer.from(pixels, "base64");
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const color = colors[bytes[y * width + x]!];
          if (color) canvas.setPixel(offX + x, offY + y, color);
        }
      }
      return canvas;
    };

    // Data from before animations existed carries `pixels` alone
    const frames: { pixels: string; delayMs: number }[] = data.frames ?? [{ pixels: data.pixels, delayMs: 0 }];
    if (frames.length === 1) return [draw(frames[0]!.pixels)];
    return {
      loop: data.loop !== false,
      pages: frames.map((f) => ({ canvas: draw(f.pixels), durationSec: f.delayMs / 1000 })),
    };
  }
}
