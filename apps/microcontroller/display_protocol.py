# Decoder for the backend's GET /devices/<id>/display payload (protocol version 2).
#
# The wire format is documented in apps/backend/src/render/encode.ts.
# This module has no hardware dependencies so it can be unit-tested on a
# laptop (see tests/test_display_protocol.py). Copy it to /CIRCUITPY/ next
# to code.py.
#
# The payload is a list of clips, one per widget. A clip is a chain of frames
# that share a palette: the first frame is whole, each later one is the
# rectangles that changed. Frames are read from a stream of byte chunks
# (response.iter_content) and kept exactly as sent, a few hundred bytes each,
# so a long animation fits in RAM; apply_patch draws them when they are due.

import struct

MAGIC = b"TB"
SUPPORTED_VERSION = 2
FIXED_HEADER = 16
BRIGHTNESS_UNSET = 255

KIND_FULL = 0
KIND_RECTS = 1
FLAG_LOOP = 1


class ProtocolError(Exception):
    pass


class StreamReader:
    """Pull exact byte counts out of an iterator of byte chunks."""

    def __init__(self, chunks):
        self._chunks = iter(chunks)
        self._buf = b""
        self._pos = 0

    def read_into(self, dest, n):
        """Fill dest[0:n] from the stream."""
        out = memoryview(dest)
        filled = 0
        while filled < n:
            if self._pos >= len(self._buf):
                try:
                    self._buf = next(self._chunks)
                except StopIteration:
                    raise ProtocolError("body ended early")
                self._pos = 0
                continue
            take = min(n - filled, len(self._buf) - self._pos)
            out[filled:filled + take] = memoryview(self._buf)[self._pos:self._pos + take]
            filled += take
            self._pos += take

    def read(self, n):
        out = bytearray(n)
        self.read_into(out, n)
        return out


class Clip:
    """One widget's worth of frames."""

    __slots__ = ("show", "loops", "palette", "durations", "kinds", "payloads", "wrap_kind", "wrap")

    def __init__(self, show, loops, palette):
        self.show = show            # seconds a looping clip stays up (0 when it plays once)
        self.loops = loops
        self.palette = palette      # R,G,B bytes
        self.durations = []         # seconds, one per frame
        self.kinds = []             # KIND_FULL or KIND_RECTS, one per frame
        self.payloads = []          # the bytes as sent, one per frame
        self.wrap_kind = KIND_FULL  # patch from the last frame back to the first
        self.wrap = None

    def __len__(self):
        return len(self.payloads)


def read_display(chunks):
    """
    Decode a display payload from an iterable of byte chunks.

    Returns (settings, clips). settings is a dict with poll_after, width,
    height and brightness (None when unset); clips is a list of Clip.
    """
    reader = StreamReader(chunks)

    head = reader.read(FIXED_HEADER)
    if head[0:2] != MAGIC:
        raise ProtocolError("bad magic")
    (version, header_len, clip_count, _flags,
     poll_after, width, height, brightness) = struct.unpack("<BBBBHHHB", head[2:13])

    if version != SUPPORTED_VERSION:
        raise ProtocolError("unsupported protocol version %d" % version)
    if header_len < FIXED_HEADER:
        raise ProtocolError("bad header length")
    if header_len > FIXED_HEADER:
        reader.read(header_len - FIXED_HEADER)  # fields added by newer servers

    settings = {
        "poll_after": poll_after,
        "width": width,
        "height": height,
        "brightness": None if brightness == BRIGHTNESS_UNSET else brightness,
    }

    clips = []
    for _ in range(clip_count):
        show_tenths, frame_count, flags, palette_count = struct.unpack("<HBBH", reader.read(6))
        if frame_count < 1:
            raise ProtocolError("empty clip")
        if palette_count < 1 or palette_count > 256:
            raise ProtocolError("bad palette size")
        clip = Clip(show_tenths / 10, bool(flags & FLAG_LOOP), reader.read(palette_count * 3))
        for _f in range(frame_count):
            tenths, kind, length = struct.unpack("<HBH", reader.read(5))
            clip.durations.append(tenths / 10)
            clip.kinds.append(kind)
            clip.payloads.append(reader.read(length))
        if clip.loops and frame_count >= 2:
            kind, length = struct.unpack("<BH", reader.read(3))
            clip.wrap_kind = kind
            clip.wrap = reader.read(length)
        clips.append(clip)

    return settings, clips


def apply_patch(kind, payload, width, height, put, scratch):
    """
    Draw one frame's payload onto what is already there.

    put(x, y, w, h, data) copies w*h palette indices (row-major) onto the
    bitmap at (x, y); on the board it is bitmaptools.arrayblit. scratch is a
    reusable width*height bytearray for run-length packed frames.
    """
    n = width * height
    if kind == KIND_FULL:
        if len(payload) == n:
            put(0, 0, width, height, payload)  # sent raw
            return
        view = memoryview(scratch)
        pos = 0
        for i in range(0, len(payload), 2):
            end = pos + payload[i]
            view[pos:end] = bytes((payload[i + 1],)) * (end - pos)
            pos = end
        if pos != n:
            raise ProtocolError("bad frame")
        put(0, 0, width, height, scratch)
    elif kind == KIND_RECTS:
        data = memoryview(payload)
        off = 1
        for _ in range(payload[0]):
            x, y, w, h = struct.unpack_from("<HHHH", payload, off)
            off += 8
            put(x, y, w, h, data[off:off + w * h])
            off += w * h
    else:
        raise ProtocolError("unknown frame kind %d" % kind)


class Player:
    """
    Plays clips on a panel: when each frame or clip is due, what to draw, how
    a loop wraps, and how the clocks pause during a download. Hardware-free so
    it can be tested on a laptop; code.py supplies the panel.

    panel needs: begin() (start a batch of drawing), set_palette(rgb_bytes),
    put(x, y, w, h, data), commit() (show the batch).
    """

    def __init__(self, panel, width, height, scratch):
        self.panel = panel
        self.width = width
        self.height = height
        self.scratch = scratch
        self.clips = []
        self.clip_index = 0
        self.frame_index = 0
        self.next_at = 0.0     # when the current frame is done
        self.ends_at = None    # when a looping clip's time is up (None: plays once)
        self.drawn = False     # is a picture up (as opposed to a status message)?

    def _draw_to(self, clip, upto):
        """Rebuild the picture as it is after frame `upto`, as one visible change."""
        panel = self.panel
        panel.begin()
        panel.set_palette(clip.palette)
        for k in range(upto + 1):
            apply_patch(clip.kinds[k], clip.payloads[k], self.width, self.height, panel.put, self.scratch)
        panel.commit()
        self.drawn = True

    def _patch(self, kind, payload):
        panel = self.panel
        panel.begin()
        apply_patch(kind, payload, self.width, self.height, panel.put, self.scratch)
        panel.commit()

    def clear(self):
        """Drop the clips (to free memory, or stop showing stale data)."""
        self.clips = []

    def hide(self):
        """A status message replaced the picture; it must be redrawn before the next patch."""
        self.drawn = False

    def start(self, index, now):
        self.clip_index = index
        clip = self.clips[index]
        self._draw_to(clip, 0)
        self.frame_index = 0
        self.next_at = now + clip.durations[0]
        self.ends_at = now + clip.show if clip.loops else None

    def load(self, clips, now):
        """
        Take new clips. The first load starts at the first clip; later ones keep
        the place in the rotation (same clip, same frame) so a data refresh
        doesn't restart it.
        """
        self.clips = clips
        if not clips:
            return
        if not self.drawn:
            self.start(0, now)
            return
        self.clip_index %= len(clips)
        clip = clips[self.clip_index]
        self.frame_index = min(self.frame_index, len(clip) - 1)
        self._draw_to(clip, self.frame_index)
        if not clip.loops:
            self.ends_at = None
        elif self.ends_at is None:
            self.ends_at = now + clip.show

    def redraw(self):
        """Put the picture back after a status message."""
        if self.clips and not self.drawn:
            self._draw_to(self.clips[self.clip_index], self.frame_index)

    def pause(self, seconds):
        """The picture stayed up while something else blocked; give it that time back."""
        self.next_at += seconds
        if self.ends_at is not None:
            self.ends_at += seconds

    def frame_seconds(self):
        """How long the current frame lasts, or None with nothing to play."""
        if not self.clips:
            return None
        return self.clips[self.clip_index].durations[self.frame_index]

    def _next_clip(self, now):
        clip = self.clips[self.clip_index]
        if len(self.clips) == 1 and len(clip) == 1:
            # One still picture: nothing to redraw, just keep it up
            self.next_at = now + clip.durations[0]
            return
        self.start((self.clip_index + 1) % len(self.clips), now)

    def step(self, now):
        """Move on to the next frame or clip if one is due."""
        if not self.clips or not self.drawn:
            return
        ended = self.ends_at is not None and now >= self.ends_at
        if now < self.next_at and not ended:
            return
        clip = self.clips[self.clip_index]
        if ended:
            self._next_clip(now)
        elif self.frame_index + 1 < len(clip):
            self.frame_index += 1
            self._patch(clip.kinds[self.frame_index], clip.payloads[self.frame_index])
            self.next_at = now + clip.durations[self.frame_index]
        elif clip.loops and clip.wrap is not None:
            # End of the chain with time left: patch back to frame 0 and go round again
            self._patch(clip.wrap_kind, clip.wrap)
            self.frame_index = 0
            self.next_at = now + clip.durations[0]
        else:
            self._next_clip(now)
