// Writes tests/fixtures/clips.bin and clips.json: a display payload built by the
// backend's real encoder, plus the frames it was built from, so the firmware's
// decoder can be checked against the encoder rather than against itself.
//
//   cd apps/backend && bun ../microcontroller/tests/make_fixture.ts
import { Canvas } from "../../backend/src/render/canvas.ts";
import { encodeDisplay, type Clip } from "../../backend/src/render/encode.ts";

const W = 16;
const H = 8;
const RED: [number, number, number] = [255, 0, 0];
const GREEN: [number, number, number] = [0, 255, 0];
const BLUE: [number, number, number] = [0, 0, 255];
const WHITE: [number, number, number] = [255, 255, 255];

const make = (draw: (c: Canvas) => void) => {
  const c = new Canvas(W, H);
  draw(c);
  return c;
};
const noisy = (c: Canvas, seed: number) => {
  for (let p = 0; p < W * H; p++) c.setPixel(p % W, Math.floor(p / W), [(p * 37 + seed) % 256, (p * 91) % 256, 30]);
};

const clips: Clip[] = [
  // A looping animation of busy frames: whole first frame, rectangle patches after, and a wrap patch
  {
    showSec: 10,
    frames: [0, 1, 2, 3].map((i) => ({
      canvas: make((c) => { noisy(c, 0); c.fillRect(i * 3, 2, 3, 2, WHITE); c.setPixel(15, i, RED); }),
      durationSec: 0.3,
    })),
  },
  // A still picture (one flat, run-length packed frame)
  { frames: [{ canvas: make((c) => { c.fillRect(0, 0, W, H, BLUE); c.fillRect(4, 2, 8, 4, GREEN); }), durationSec: 5 }] },
  // Pages shown once each, with a held frame that repeats (merged into one)
  {
    frames: [
      { canvas: make((c) => c.fillRect(0, 0, 8, 8, RED)), durationSec: 2 },
      { canvas: make((c) => c.fillRect(0, 0, 8, 8, RED)), durationSec: 1 },
      { canvas: make((c) => c.fillRect(8, 0, 8, 8, GREEN)), durationSec: 4 },
    ],
  },
];

const encoded = encodeDisplay(clips, { width: W, height: H, pollAfterSec: 12, brightness: 70 });

// What the board should show after each frame of each clip, as RGB triples
const expected = clips.map((clip) => {
  const frames: { durationSec: number; rgb: number[] }[] = [];
  for (const f of clip.frames) {
    const last = frames[frames.length - 1];
    if (last && Buffer.compare(Buffer.from(last.rgb), Buffer.from(f.canvas.data)) === 0) last.durationSec += f.durationSec;
    else frames.push({ durationSec: f.durationSec, rgb: Array.from(f.canvas.data) });
  }
  return { showSec: clip.showSec ?? null, frames };
});

const dir = new URL("./fixtures/", import.meta.url).pathname;
await Bun.write(dir + "clips.bin", encoded.body);
await Bun.write(dir + "clips.json", JSON.stringify({ width: W, height: H, poll: 12, brightness: 70, clips: expected }));
console.log(`wrote ${encoded.body.length} bytes, ${clips.length} clips`);
