declare module "omggif" {
  export interface GifFrameInfo {
    x: number;
    y: number;
    width: number;
    height: number;
    /** Hundredths of a second */
    delay: number;
    /** 0/1: leave, 2: clear to background, 3: restore what was there before */
    disposal: number;
    transparent_index: number | null;
    interlaced: boolean;
  }

  export class GifReader {
    constructor(buf: Uint8Array);
    width: number;
    height: number;
    numFrames(): number;
    frameInfo(frameNum: number): GifFrameInfo;
    /** Draw the frame's pixels into a width*height*4 RGBA buffer, leaving transparent pixels alone. */
    decodeAndBlitFrameRGBA(frameNum: number, pixels: Uint8Array | Uint8ClampedArray): void;
  }

  export class GifWriter {
    constructor(buf: Uint8Array, width: number, height: number, opts?: { palette?: number[]; loop?: number; background?: number });
    addFrame(x: number, y: number, w: number, h: number, indexedPixels: number[] | Uint8Array, opts?: { palette?: number[]; delay?: number; transparent?: number; disposal?: number }): number;
    end(): number;
  }
}
