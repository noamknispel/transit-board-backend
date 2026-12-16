import type { Canvas } from "../render/canvas.js";
import type { RenderContext } from "../render/layout.js";

/** A page that sets its own on-screen time, for animation (e.g. scrolling text). */
export interface TimedPage {
  canvas: Canvas;
  durationSec: number;
}

/**
 * What a widget's render() can return: plain pages, or an animation that
 * repeats for as long as the widget is on screen (a spinning disc, a blinking
 * face). Looping needs a device that speaks protocol v2; older firmware plays
 * the pages once.
 */
export interface WidgetClip {
  pages: (Canvas | TimedPage)[];
  loop?: boolean;
}

export type RenderResult = (Canvas | TimedPage)[] | WidgetClip;

/** A widget's pages, whichever form render() returned them in. */
export function pagesOf(result: RenderResult): (Canvas | TimedPage)[] {
  return Array.isArray(result) ? result : result.pages;
}

/**
 * Base interface for widget plugins
 * Each widget type implements this interface to provide data and draw it
 */
export interface WidgetPlugin {
  type: string;
  name: string;
  description: string;
  defaultConfig: object;
  
  /**
   * Fetch/generate data for this widget type
   * @param config Widget-specific configuration
   * @param deviceId The device requesting the data
   * @returns Widget data to send to the device
   */
  getData(config: any, deviceId: string): Promise<any>;
  
  /**
   * Draw this widget's data.
   * @param data The value returned by getData()
   * @param ctx Size of the display to draw for
   * @returns One canvas per "page". Each page is shown for the widget's
   *          configured duration (e.g. transit pages through its arrivals).
   *          A page may instead be a TimedPage to choose its own duration.
   */
  render(data: any, ctx: RenderContext): RenderResult;

  /**
   * Optional: whether the widget has anything to show right now. Hidden
   * widgets are left out of the rotation (and don't count as show-only).
   * Widgets without this method are always visible.
   */
  isVisible?(data: any, now: Date): boolean;

  /**
   * Validate widget configuration
   * @param config Configuration to validate
   * @returns true if valid, throws error if invalid
   */
  validateConfig(config: any): boolean;
}
