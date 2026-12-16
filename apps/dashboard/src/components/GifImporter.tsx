import { useEffect, useRef, useState } from 'react';
import { api } from '../api/client';
import { decodePixels } from '../pixelart';
import type { GifArt, GifFit } from '../types';

interface GifImporterProps {
  value: GifArt | null;
  onChange: (next: GifArt | null) => void;
}

const FITS: Array<[GifFit, string]> = [
  ['contain', 'Fit inside (keep the whole picture)'],
  ['cover', 'Fill the board (crop the edges)'],
  ['stretch', 'Stretch to the board'],
];

/** Upload a GIF, have the backend fit it to the board, and preview it playing. */
export function GifImporter({ value, onChange }: GifImporterProps) {
  const [fit, setFit] = useState<GifFit>('contain');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notes, setNotes] = useState<string[]>([]);
  const [size, setSize] = useState<{ bytes: number; seconds: number } | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const lastFile = useRef<File | null>(null);

  const convert = async (file: File, nextFit: GifFit) => {
    setBusy(true);
    setError('');
    try {
      const result = await api.importGif(file, nextFit);
      onChange(result.config);
      setNotes(result.warnings);
      setSize({ bytes: result.bytes, seconds: result.seconds });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't read that GIF.");
    } finally {
      setBusy(false);
    }
  };

  const onFile = (file: File | undefined) => {
    if (!file) return;
    lastFile.current = file;
    convert(file, fit);
  };

  // Play the converted frames at their own pace, at 4x
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !value) return;
    const { width, height, palette, frames } = value;
    const scale = Math.max(2, Math.min(5, Math.floor(512 / width)));
    canvas.width = width * scale;
    canvas.height = height * scale;
    const ctx = canvas.getContext('2d')!;
    const decoded = frames.map((f) => decodePixels(f.pixels, width * height));
    let index = 0;
    let timer: ReturnType<typeof setTimeout>;
    const show = () => {
      const px = decoded[index]!;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          ctx.fillStyle = palette[px[y * width + x]!] ?? '#000000';
          ctx.fillRect(x * scale, y * scale, scale, scale);
        }
      }
      timer = setTimeout(() => {
        index = (index + 1) % frames.length;
        show();
      }, frames[index]!.delayMs);
    };
    show();
    return () => clearTimeout(timer);
  }, [value]);

  return (
    <div className="mb-4 rounded-lg border border-ops-700 bg-ops-950/65 p-3">
      <p className="mb-2 text-sm font-semibold">Animated GIF</p>
      <div className="flex flex-wrap items-end gap-3">
        <label className="tb-btn-secondary cursor-pointer">
          {busy ? 'Converting…' : value ? 'Choose another GIF' : 'Import GIF'}
          <input type="file" accept="image/gif" className="hidden" disabled={busy} onChange={(e) => { onFile(e.target.files?.[0]); e.target.value = ''; }} />
        </label>
        <div>
          <label className="tb-label">Fit</label>
          <select
            value={fit}
            onChange={(e) => {
              const next = e.target.value as GifFit;
              setFit(next);
              if (lastFile.current) convert(lastFile.current, next);
            }}
            className="tb-input"
          >
            {FITS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </div>
        {value && (
          <button type="button" className="tb-btn-secondary" onClick={() => { onChange(null); setNotes([]); setSize(null); lastFile.current = null; }}>
            Remove GIF, draw instead
          </button>
        )}
      </div>

      {value && (
        <div className="mt-3">
          <div className="max-h-[40vh] overflow-auto rounded-lg border border-ops-700 bg-black p-2">
            <canvas ref={canvasRef} className="block max-w-none" style={{ imageRendering: 'pixelated' }} />
          </div>
          <label className="tb-check-label mt-3">
            <input
              type="checkbox"
              className="tb-checkbox"
              checked={value.loop}
              onChange={(e) => onChange({ ...value, loop: e.target.checked })}
            />
            Repeat for as long as the widget is shown
          </label>
          <p className="mt-2 text-xs text-ops-300">
            {value.frames.length} frames, {size ? `${size.seconds.toFixed(1)} seconds` : ''}
            {size ? `, about ${(size.bytes / 1024).toFixed(1)} KB for the board` : ''}.
            Without repeat it plays once and the widget moves on.
          </p>
        </div>
      )}
      {notes.map((n) => <p key={n} className="mt-1 text-xs text-amber-300">{n}</p>)}
      {error && <p className="mt-1 text-xs text-red-300">{error}</p>}
      {!value && <p className="mt-2 text-xs text-ops-300">Up to 6 seconds at 10 frames per second. Longer or busier GIFs are trimmed to fit the board&apos;s memory.</p>}
    </div>
  );
}
