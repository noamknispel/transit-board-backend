"""
Host-side tests for display_protocol.Player: when frames and clips are due,
how loops wrap, and how the clocks pause. Time is simulated.

    cd apps/microcontroller && python3 -m unittest discover tests
"""
import json
import os
import sys
import unittest

HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, ".."))

from display_protocol import Clip, KIND_FULL, Player, read_display  # noqa: E402

with open(os.path.join(HERE, "fixtures", "clips.bin"), "rb") as f:
    BODY = f.read()
with open(os.path.join(HERE, "fixtures", "clips.json")) as f:
    EXPECTED = json.load(f)

W, H = EXPECTED["width"], EXPECTED["height"]


class FakePanel:
    """Records what the board would show."""

    def __init__(self):
        self.pixels = [0] * (W * H)
        self.palette = b""
        self.commits = 0
        self.in_batch = False

    def begin(self):
        assert not self.in_batch, "nested batch"
        self.in_batch = True

    def set_palette(self, palette):
        self.palette = bytes(palette)

    def put(self, x, y, w, h, data):
        assert self.in_batch, "drawing outside a batch"
        for row in range(h):
            for col in range(w):
                self.pixels[(y + row) * W + x + col] = data[row * w + col]

    def commit(self):
        self.in_batch = False
        self.commits += 1

    def rgb(self):
        out = []
        for index in self.pixels:
            out.extend(self.palette[index * 3:index * 3 + 3])
        return out


def new_player():
    panel = FakePanel()
    return Player(panel, W, H, bytearray(W * H)), panel


def fixture_clips():
    return read_display([BODY])[1]


def frame_rgb(clip, frame):
    return EXPECTED["clips"][clip]["frames"][frame]["rgb"]


def still_clip(seconds):
    """A clip with one whole frame of palette index 1, for timing tests."""
    clip = Clip(0, False, bytes([0, 0, 0, 9, 9, 9]))
    clip.durations.append(seconds)
    clip.kinds.append(KIND_FULL)
    clip.payloads.append(bytes([W * H if W * H < 256 else 0, 1]) if W * H < 256 else bytes([1] * (W * H)))
    return clip


class PlayerTests(unittest.TestCase):
    def test_first_load_draws_the_first_frame_of_the_first_clip(self):
        player, panel = new_player()
        player.load(fixture_clips(), 100.0)
        self.assertEqual(panel.rgb(), frame_rgb(0, 0))
        self.assertTrue(player.drawn)

    def test_frames_advance_when_due_and_not_before(self):
        player, panel = new_player()
        player.load(fixture_clips(), 100.0)
        commits = panel.commits
        player.step(100.2)  # frame 0 lasts 0.3 s
        self.assertEqual(panel.commits, commits)
        player.step(100.3)
        self.assertEqual(panel.rgb(), frame_rgb(0, 1))
        player.step(100.6)
        self.assertEqual(panel.rgb(), frame_rgb(0, 2))

    def test_a_looping_clip_goes_round_until_its_time_is_up(self):
        player, panel = new_player()
        player.load(fixture_clips(), 100.0)  # clip 0 loops, 4 frames x 0.3 s, shown for 10 s
        t = 100.0
        seen = []
        while t + 0.3 < 110.0:  # stop short of the 10 s the clip is shown for
            t += 0.3
            player.step(t)
            seen.append(panel.rgb())
        # It came back to frame 0 at least once, and never left clip 0
        self.assertIn(frame_rgb(0, 0), seen[3:])
        self.assertEqual(player.clip_index, 0)
        for rgb in seen:
            self.assertIn(rgb, [frame_rgb(0, k) for k in range(4)])

    def test_when_a_looping_clips_time_is_up_the_next_clip_starts(self):
        player, panel = new_player()
        player.load(fixture_clips(), 100.0)
        player.step(110.0)
        self.assertEqual(player.clip_index, 1)
        self.assertEqual(panel.rgb(), frame_rgb(1, 0))

    def test_clips_that_play_once_move_on_after_their_last_frame(self):
        player, panel = new_player()
        player.load(fixture_clips(), 100.0)
        player.step(110.0)             # into the still picture (5 s)
        player.step(114.9)
        self.assertEqual(player.clip_index, 1)
        player.step(115.0)             # into the pages: 3 s then 4 s
        self.assertEqual(player.clip_index, 2)
        self.assertEqual(panel.rgb(), frame_rgb(2, 0))
        player.step(118.0)
        self.assertEqual(panel.rgb(), frame_rgb(2, 1))
        player.step(122.0)             # and back round to the start
        self.assertEqual(player.clip_index, 0)
        self.assertEqual(panel.rgb(), frame_rgb(0, 0))

    def test_one_still_picture_is_not_redrawn(self):
        player, panel = new_player()
        player.load([still_clip(5)], 100.0)
        commits = panel.commits
        for t in (105.0, 110.0, 200.0):
            player.step(t)
        self.assertEqual(panel.commits, commits)

    def test_pause_gives_back_the_time_a_download_took(self):
        player, panel = new_player()
        player.load(fixture_clips(), 100.0)
        player.pause(2.0)             # a 2 s download while frame 0 was up
        player.step(100.4)
        self.assertEqual(panel.rgb(), frame_rgb(0, 0))  # still its frame: 0.3 s hasn't passed since the pause
        player.step(102.3)
        self.assertEqual(panel.rgb(), frame_rgb(0, 1))
        # and the looping clip's end moved too
        player.step(111.9)
        self.assertEqual(player.clip_index, 0)
        player.step(112.0)
        self.assertEqual(player.clip_index, 1)

    def test_new_data_keeps_the_place_in_the_rotation(self):
        player, panel = new_player()
        player.load(fixture_clips(), 100.0)
        player.step(100.3)
        player.step(100.6)            # on frame 2 of clip 0
        player.clear()
        player.load(fixture_clips(), 100.7)
        self.assertEqual(player.clip_index, 0)
        self.assertEqual(player.frame_index, 2)
        self.assertEqual(panel.rgb(), frame_rgb(0, 2))  # rebuilt through the patches
        player.step(100.8)            # not due yet: frame 2 began at 100.6 and the refresh didn't reset its clock
        self.assertEqual(player.frame_index, 2)
        player.step(100.95)
        self.assertEqual(panel.rgb(), frame_rgb(0, 3))

    def test_new_data_with_fewer_frames_keeps_the_place_in_range(self):
        player, panel = new_player()
        player.load(fixture_clips(), 100.0)
        for t in (100.3, 100.6, 100.9):
            player.step(t)            # frame 3
        clips = fixture_clips()
        shorter = Clip(0, False, clips[1].palette)
        shorter.durations, shorter.kinds, shorter.payloads = clips[1].durations, clips[1].kinds, clips[1].payloads
        player.load([shorter, clips[1]], 101.0)
        self.assertEqual(player.frame_index, 0)
        self.assertEqual(panel.rgb(), frame_rgb(1, 0))

    def test_a_status_message_hides_the_picture_and_redraw_restores_it(self):
        player, panel = new_player()
        player.load(fixture_clips(), 100.0)
        player.step(100.3)
        player.hide()                 # code.py showed "Reconnect"
        player.step(110.0)            # nothing is drawn over a status message
        self.assertEqual(player.frame_index, 1)
        panel.pixels = [0] * (W * H)
        player.redraw()
        self.assertEqual(panel.rgb(), frame_rgb(0, 1))

    def test_load_after_a_status_message_starts_from_the_top(self):
        player, panel = new_player()
        player.load(fixture_clips(), 100.0)
        player.step(110.0)
        self.assertEqual(player.clip_index, 1)
        player.clear()
        player.hide()
        player.load(fixture_clips(), 120.0)
        self.assertEqual(player.clip_index, 0)
        self.assertEqual(panel.rgb(), frame_rgb(0, 0))

    def test_frame_seconds_tells_the_main_loop_when_to_poll(self):
        player, _ = new_player()
        self.assertIsNone(player.frame_seconds())
        player.load(fixture_clips(), 100.0)
        self.assertAlmostEqual(player.frame_seconds(), 0.3)   # an animation step: wait
        player.step(110.0)
        self.assertAlmostEqual(player.frame_seconds(), 5.0)   # a held picture: safe to poll

    def test_every_draw_is_one_batch(self):
        player, panel = new_player()
        player.load(fixture_clips(), 100.0)
        for t in range(1, 300):
            player.step(100.0 + t * 0.1)
            self.assertFalse(panel.in_batch)


if __name__ == "__main__":
    unittest.main()
