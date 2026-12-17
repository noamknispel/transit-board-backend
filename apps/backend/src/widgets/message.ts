import type { RenderResult, WidgetPlugin } from "./base.js";
import { Canvas, parseColor, WHITE } from "../render/canvas.js";
import { CHAR_WIDTH, measureText } from "../render/font.js";
import { rowCenter, type RenderContext } from "../render/layout.js";
import { drawClipped, scrollOffsets } from "../render/scroll.js";

const MARGIN = 2;
/** The hold at each end of a scroll, and the time per step in between. */
const HOLD_SEC = 1.5;
const STEP_SEC = 0.2;
/** Longest message the board will carry, so one message can't fill its memory. */
export const MAX_TEXT = 200;

/**
 * Message widget plugin
 * Displays a text message; long text scrolls when `scroll` is on and is cut off otherwise
 */
export class MessageWidgetPlugin implements WidgetPlugin {
  type = "message";
  name = "Message";
  description = "Display a text message, scrolling it when it is too long";
  defaultConfig = {
    text: "Hello!",
    color: "#FFFFFF",
    scroll: false,
  };

  validateConfig(config: any): boolean {
    if (!config || typeof config !== "object") {
      throw new Error("Config must be an object");
    }

    if (typeof config.text !== "string") {
      throw new Error("text must be a string");
    }

    if (config.text.length === 0) {
      throw new Error("text cannot be empty");
    }

    if (config.text.length > MAX_TEXT) {
      throw new Error(`text can be at most ${MAX_TEXT} characters`);
    }

    if (config.color !== undefined && typeof config.color !== "string") {
      throw new Error("color must be a string");
    }

    if (config.scroll !== undefined && typeof config.scroll !== "boolean") {
      throw new Error("scroll must be a boolean");
    }

    return true;
  }

  async getData(config: any): Promise<any> {
    this.validateConfig(config);

    // Return the config as-is - static content
    return {
      text: config.text,
      color: config.color || this.defaultConfig.color,
      scroll: config.scroll || this.defaultConfig.scroll,
    };
  }

  render(data: any, ctx: RenderContext): RenderResult {
    const text = String(data.text ?? "");
    const color = parseColor(data.color, WHITE);
    const window = Math.max(0, ctx.width - 2 * MARGIN);
    const overflow = measureText(text) - window;

    // Fits, or scrolling is off: one page, cut to the width of the panel.
    if (overflow <= 0 || data.scroll !== true) {
      const canvas = new Canvas(ctx.width, ctx.height);
      canvas.text(text.slice(0, Math.floor(window / CHAR_WIDTH)), MARGIN, rowCenter(0), color);
      return [canvas];
    }

    // Too long: hold, slide to the end, hold, and start over until the widget's time is up.
    const offsets = scrollOffsets([overflow]);
    return {
      loop: true,
      pages: offsets.map(([offset], i) => {
        const canvas = new Canvas(ctx.width, ctx.height);
        drawClipped(canvas, text, offset!, MARGIN, 0, window, color);
        return { canvas, durationSec: i === 0 || i === offsets.length - 1 ? HOLD_SEC : STEP_SEC };
      }),
    };
  }
}
