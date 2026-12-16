"""
Host-side tests for display_protocol.py (run with plain CPython):

    cd apps/microcontroller && python3 -m unittest discover tests

tests/fixtures/clips.bin is written by the backend's real encoder
(tests/make_fixture.ts), so these check the firmware's decoder against it.
"""
import json
import os
import struct
import sys
import unittest

HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, ".."))

from display_protocol import (  # noqa: E402
    KIND_FULL, KIND_RECTS, ProtocolError, apply_patch, read_display,
)

with open(os.path.join(HERE, "fixtures", "clips.bin"), "rb") as f:
    BODY = f.read()
with open(os.path.join(HERE, "fixtures", "clips.json")) as f:
    EXPECTED = json.load(f)

W, H = EXPECTED["width"], EXPECTED["height"]


def chunked(data, size):
    return [data[i:i + size] for i in range(0, len(data), size)]


class Screen:
    """Stands in for the displayio bitmap: put() is what bitmaptools.arrayblit does."""

    def __init__(self):
        self.pixels = [0] * (W * H)
        self.blits = 0

    def put(self, x, y, w, h, data):
        self.blits += 1
        for row in range(h):
            for col in range(w):
                self.pixels[(y + row) * W + x + col] = data[row * w + col]

    def rgb(self, palette):
        out = []
        for index in self.pixels:
            out.extend(palette[index * 3:index * 3 + 3])
        return out


def play(clip):
    """Draw every frame of `clip` in order, returning what the screen showed after each."""
    screen = Screen()
    scratch = bytearray(W * H)
    shown = []
    for kind, payload in zip(clip.kinds, clip.payloads):
        apply_patch(kind, payload, W, H, screen.put, scratch)
        shown.append(screen.rgb(clip.palette))
    return screen, shown, scratch


class ReadDisplayTests(unittest.TestCase):
    def test_settings(self):
        settings, clips = read_display([BODY])
        self.assertEqual(settings, {"poll_after": 12, "width": W, "height": H, "brightness": 70})
        self.assertEqual(len(clips), 3)

    def test_every_frame_matches_what_the_encoder_was_given(self):
        _, clips = read_display([BODY])
        for clip, want in zip(clips, EXPECTED["clips"]):
            _, shown, _ = play(clip)
            self.assertEqual(len(shown), len(want["frames"]))
            for got, frame in zip(shown, want["frames"]):
                self.assertEqual(got, frame["rgb"])

    def test_durations_and_clip_timing(self):
        _, clips = read_display([BODY])
        looping, still, pages = clips
        self.assertTrue(looping.loops)
        self.assertAlmostEqual(looping.show, 10.0)
        self.assertEqual([round(d, 1) for d in looping.durations], [0.3, 0.3, 0.3, 0.3])
        self.assertFalse(still.loops)
        self.assertEqual(still.show, 0)
        # the two red frames were joined into one that lasts as long as both
        self.assertEqual([round(d, 1) for d in pages.durations], [3.0, 4.0])

    def test_a_looping_clip_wraps_back_to_its_first_frame(self):
        _, clips = read_display([BODY])
        looping = clips[0]
        screen, shown, scratch = play(looping)
        apply_patch(looping.wrap_kind, looping.wrap, W, H, screen.put, scratch)
        self.assertEqual(screen.rgb(looping.palette), shown[0])
        # and it can go round again
        apply_patch(looping.kinds[1], looping.payloads[1], W, H, screen.put, scratch)
        self.assertEqual(screen.rgb(looping.palette), shown[1])

    def test_clips_that_dont_loop_have_no_wrap_patch(self):
        _, clips = read_display([BODY])
        self.assertIsNone(clips[1].wrap)
        self.assertIsNone(clips[2].wrap)

    def test_small_changes_are_drawn_as_rectangles_not_whole_frames(self):
        _, clips = read_display([BODY])
        looping = clips[0]
        self.assertEqual(looping.kinds[0], KIND_FULL)
        self.assertTrue(all(k == KIND_RECTS for k in looping.kinds[1:]))
        screen, _, _ = play(looping)
        # one blit per rectangle, never more than a few per frame
        self.assertLess(screen.blits, 4 * 4 + 4)

    def test_arbitrary_chunk_boundaries(self):
        for size in (1, 2, 3, 7, 16, 100, 4096):
            settings, clips = read_display(chunked(BODY, size))
            self.assertEqual(settings["width"], W, size)
            _, shown, _ = play(clips[0])
            self.assertEqual(shown[2], EXPECTED["clips"][0]["frames"][2]["rgb"], size)

    def test_brightness_unset(self):
        body = bytearray(BODY)
        body[12] = 255
        settings, _ = read_display([bytes(body)])
        self.assertIsNone(settings["brightness"])

    def test_unknown_header_fields_are_skipped(self):
        body = bytearray(BODY)
        body[3] = 20  # header_len: four extra bytes from a newer server
        body[16:16] = b"\x01\x02\x03\x04"
        settings, clips = read_display([bytes(body)])
        self.assertEqual(settings["poll_after"], 12)
        self.assertEqual(len(clips), 3)

    def test_rejects_garbage(self):
        with self.assertRaisesRegex(ProtocolError, "magic"):
            read_display([b"XX" + BODY[2:]])
        body = bytearray(BODY)
        body[2] = 1  # the old format
        with self.assertRaisesRegex(ProtocolError, "version"):
            read_display([bytes(body)])
        with self.assertRaisesRegex(ProtocolError, "ended early"):
            read_display([BODY[:-5]])
        with self.assertRaisesRegex(ProtocolError, "ended early"):
            read_display([BODY[:10]])


class ApplyPatchTests(unittest.TestCase):
    def test_raw_whole_frame(self):
        screen = Screen()
        data = bytes(range(W * H))
        apply_patch(KIND_FULL, data, W, H, screen.put, bytearray(W * H))
        self.assertEqual(bytes(screen.pixels), data)

    def test_run_length_whole_frame(self):
        screen = Screen()
        packed = bytes([100, 7, W * H - 100, 1])  # 100 pixels of 7, then the rest of 1
        apply_patch(KIND_FULL, packed, W, H, screen.put, bytearray(W * H))
        self.assertEqual(screen.pixels[:100], [7] * 100)
        self.assertEqual(screen.pixels[100:], [1] * (W * H - 100))

    def test_run_length_runs_can_be_the_maximum_255(self):
        # a 16x16 screen is 256 pixels: runs of 255 and 1
        screen = Screen()
        screen.pixels = [0] * 256
        view_w, view_h = 16, 16
        puts = []
        apply_patch(KIND_FULL, bytes([255, 4, 1, 5]), view_w, view_h, lambda x, y, w, h, d: puts.append(bytes(d)), bytearray(256))
        self.assertEqual(puts[0], bytes([4] * 255 + [5]))

    def test_rectangles_land_where_they_say(self):
        screen = Screen()
        payload = bytes([2]) + struct.pack("<HHHH", 3, 1, 2, 2) + bytes([1, 2, 3, 4]) + struct.pack("<HHHH", 0, 7, 1, 1) + bytes([9])
        apply_patch(KIND_RECTS, payload, W, H, screen.put, bytearray(W * H))
        self.assertEqual(screen.pixels[1 * W + 3:1 * W + 5], [1, 2])
        self.assertEqual(screen.pixels[2 * W + 3:2 * W + 5], [3, 4])
        self.assertEqual(screen.pixels[7 * W], 9)
        self.assertEqual(sum(1 for p in screen.pixels if p), 5)

    def test_truncated_run_length_frame_is_an_error(self):
        with self.assertRaises(ProtocolError):
            apply_patch(KIND_FULL, bytes([10, 1]), W, H, Screen().put, bytearray(W * H))

    def test_unknown_kind_is_an_error(self):
        with self.assertRaises(ProtocolError):
            apply_patch(9, b"", W, H, Screen().put, bytearray(W * H))


if __name__ == "__main__":
    unittest.main()
