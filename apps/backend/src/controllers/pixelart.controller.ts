import { GIF_MAX_BYTES, GIF_MAX_SECONDS, importGif, type GifFit } from "../services/gif.js";

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const FITS: GifFit[] = ["contain", "cover", "stretch"];
const PANEL = {
  width: Number(process.env.DISPLAY_WIDTH || "128"),
  height: Number(process.env.DISPLAY_HEIGHT || "32"),
};

/**
 * POST /pixelart/import-gif?fit=contain|cover|stretch
 *
 * The body is the GIF file. Answers with a Pixel Art widget config (frames
 * fitted to the panel, one shared palette), what was reduced to make it fit the
 * board, and its size. The dashboard puts the config into a widget.
 */
export const importGifFile = async (req: Request) => {
  const fit = (new URL(req.url).searchParams.get("fit") || "contain") as GifFit;
  if (!FITS.includes(fit)) return Response.json({ error: `fit must be one of ${FITS.join(", ")}` }, { status: 400 });

  const declared = Number(req.headers.get("content-length") || "0");
  if (declared > MAX_UPLOAD_BYTES) return Response.json({ error: "That file is over 10 MB" }, { status: 413 });
  const bytes = new Uint8Array(await req.arrayBuffer());
  if (bytes.length === 0) return Response.json({ error: "Send the GIF as the request body" }, { status: 400 });
  if (bytes.length > MAX_UPLOAD_BYTES) return Response.json({ error: "That file is over 10 MB" }, { status: 413 });

  try {
    return Response.json(importGif(bytes, { ...PANEL, fit, maxSeconds: GIF_MAX_SECONDS, maxBytes: GIF_MAX_BYTES }));
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Could not read that GIF" }, { status: 400 });
  }
};
