# Transit Board — Adafruit MatrixPortal M4
# Two chained 64x32 RGB matrices (128x32 total)
#
# The backend renders every widget into pixels; this firmware just polls one
# endpoint, keeps the returned clips (one per widget, as delta-coded frames) in
# RAM, and plays them in turn, looping the ones that animate.
#
#   GET /devices/<id>/display   (If-None-Match -> 304 when nothing changed)
#
# Deploy: copy code.py, display_protocol.py and settings.toml to /CIRCUITPY/
# Install libs: circup install -r requirements.txt

print("=" * 40)
print("TRANSIT BOARD STARTING")
print("=" * 40)

import gc
import time
import board
import microcontroller
import displayio
import framebufferio
import rgbmatrix
import terminalio
import os
import busio
from digitalio import DigitalInOut
from adafruit_esp32spi import adafruit_esp32spi
from adafruit_esp32spi import adafruit_esp32spi_socketpool
import adafruit_requests
import adafruit_connection_manager
from adafruit_display_text import label

from display_protocol import read_display, Player, ProtocolError

try:
    import bitmaptools

    def put(x, y, w, h, data):
        """Copy w*h palette indices onto the frame bitmap at (x, y)."""
        bitmaptools.arrayblit(frame_bitmap, data, x, y, x + w, y + h)
except ImportError:
    def put(x, y, w, h, data):
        i = 0
        for yy in range(y, y + h):
            for xx in range(x, x + w):
                frame_bitmap[xx, yy] = data[i]
                i += 1

# ---------------------------------------------------------------------------
# Config
# ---------------------------------------------------------------------------
SSID = os.getenv("CIRCUITPY_WIFI_SSID")
PASSWORD = os.getenv("CIRCUITPY_WIFI_PASSWORD")
BACKEND_URL = os.getenv("BACKEND_URL", "http://192.168.1.1:3010")
DEVICE_ID = os.getenv("DEVICE_ID", "")
# Fallback only: the backend tells us how often to poll in each response.
POLL_INTERVAL = int(os.getenv("POLL_INTERVAL", "10"))
RECONNECT_DELAY = int(os.getenv("RECONNECT_DELAY", "2"))
# Consecutive failed polls before we stop showing stale data.
MAX_FAILURES = 3
# Consecutive failed WiFi reconnects (each already resets the ESP32) before
# rebooting the whole board.
MAX_RECONNECT_FAILURES = 5
# A download blocks the main loop for a few seconds, which would freeze a scrolling
# animation mid-way. Frames shorter than this are animation steps, so a due poll
# waits for a longer (held) frame, but never more than POLL_MAX_DEFER seconds.
ANIMATION_FRAME_SEC = 1.0
POLL_MAX_DEFER = 8

# Display dimensions (must match the backend's DISPLAY_WIDTH/HEIGHT)
WIDTH = 128
HEIGHT = 32

# Brightness levels per color channel are 2**BIT_DEPTH. More levels look better
# (especially dimmed) but cost RAM and refresh rate: 5 is a good balance, 6 gains
# little and flickers sooner, 4 is the lowest. Set BIT_DEPTH in settings.toml, and
# DISPLAY_BIT_DEPTH to match on the backend.
BIT_DEPTH = min(6, max(4, int(os.getenv("BIT_DEPTH", "5"))))

# ---------------------------------------------------------------------------
# Matrix + Display Init
# ---------------------------------------------------------------------------
print("Initializing display...")
displayio.release_displays()

def make_matrix(bit_depth):
    return rgbmatrix.RGBMatrix(
        width=WIDTH, height=HEIGHT, bit_depth=bit_depth,
        rgb_pins=[
            board.MTX_R1, board.MTX_G1, board.MTX_B1,
            board.MTX_R2, board.MTX_G2, board.MTX_B2,
        ],
        addr_pins=[
            board.MTX_ADDRA, board.MTX_ADDRB,
            board.MTX_ADDRC, board.MTX_ADDRD,
        ],
        clock_pin=board.MTX_CLK,
        latch_pin=board.MTX_LAT,
        output_enable_pin=board.MTX_OE,
        doublebuffer=True,
        tile=1,           # 1 tile tall
        serpentine=False,
    )


try:
    try:
        matrix = make_matrix(BIT_DEPTH)
    except Exception as e:
        # Not enough RAM for the requested depth: fall back to the lowest.
        if BIT_DEPTH == 4:
            raise
        print("bit_depth", BIT_DEPTH, "failed:", e, "- using 4")
        gc.collect()
        BIT_DEPTH = 4
        matrix = make_matrix(BIT_DEPTH)
    print("Matrix bit_depth:", BIT_DEPTH)

    display = framebufferio.FramebufferDisplay(matrix, auto_refresh=True)
    display.brightness = 0.8
    print("Display initialized successfully")
except Exception as e:
    print("DISPLAY INIT ERROR:", e)
    import traceback
    traceback.print_exception(e)
    # Halt here if display fails - no point continuing
    while True:
        time.sleep(1)

# ---------------------------------------------------------------------------
# Display group: one 8-bit indexed bitmap for frames, one label for status
# ---------------------------------------------------------------------------
frame_bitmap = displayio.Bitmap(WIDTH, HEIGHT, 256)
frame_palette = displayio.Palette(256)
frame_grid = displayio.TileGrid(frame_bitmap, pixel_shader=frame_palette)
frame_grid.hidden = True

# One reusable buffer for unpacking run-length packed frames. Claimed up front,
# while the heap is still in one piece: a fresh 4 KB block per frame is what
# used to run the board out of memory on longer animations.
scratch = bytearray(WIDTH * HEIGHT)

status_label = label.Label(
    terminalio.FONT,
    text="",
    color=0xFFFFFF,
    anchor_point=(0.0, 0.5),
    anchored_position=(2, HEIGHT // 4),
)

root_group = displayio.Group()
root_group.append(frame_grid)
root_group.append(status_label)
display.root_group = root_group


def set_status(msg):
    """Show a short device-side message (connecting, errors) instead of a frame."""
    print("Status:", msg)
    frame_grid.hidden = True
    player.hide()
    status_label.text = msg[:18]


# ---------------------------------------------------------------------------
# Clip player (the logic lives in display_protocol.Player so it can be tested)
# ---------------------------------------------------------------------------
class Panel:
    """What the Player draws on: the frame bitmap, its palette and the matrix."""

    def begin(self):
        display.auto_refresh = False  # one visible change per batch

    def set_palette(self, palette):
        for i in range(len(palette) // 3):
            j = i * 3
            frame_palette[i] = (palette[j] << 16) | (palette[j + 1] << 8) | palette[j + 2]

    def put(self, x, y, w, h, data):
        put(x, y, w, h, data)

    def commit(self):
        status_label.text = ""
        frame_grid.hidden = False
        display.refresh()
        display.auto_refresh = True


player = Player(Panel(), WIDTH, HEIGHT, scratch)


# ---------------------------------------------------------------------------
# WiFi + HTTP (ESP32 SPI Setup for MatrixPortal M4)
# ---------------------------------------------------------------------------
print("Setting up ESP32 WiFi...")

# ESP32 SPI pins for MatrixPortal M4
esp32_cs = DigitalInOut(board.ESP_CS)
esp32_ready = DigitalInOut(board.ESP_BUSY)
esp32_reset = DigitalInOut(board.ESP_RESET)
spi = busio.SPI(board.SCK, board.MOSI, board.MISO)

esp = adafruit_esp32spi.ESP_SPIcontrol(spi, esp32_cs, esp32_ready, esp32_reset)
pool = adafruit_esp32spi_socketpool.SocketPool(esp)
requests = adafruit_requests.Session(pool)


def close_sockets():
    """
    Drop every socket the connection manager is holding. A request that fails
    mid-read leaves its socket marked in use, and every later request to the
    same host then fails with "An existing socket is already connected".
    """
    try:
        adafruit_connection_manager.connection_manager_close_all(pool)
    except Exception as close_error:
        print("Socket cleanup error:", close_error)


def init_http_session():
    """Recreate socket pool + HTTP session for ESP32 SPI stack."""
    global pool
    global requests
    close_sockets()
    pool = adafruit_esp32spi_socketpool.SocketPool(esp)
    requests = adafruit_requests.Session(pool)


def hard_reset_esp32():
    """Attempt a hardware reset of the ESP32 coprocessor."""
    print("Hard resetting ESP32...")
    set_status("ESP reset")

    try:
        # Preferred reset path exposed by the ESP32 SPI helper.
        if hasattr(esp, "reset"):
            esp.reset()
        else:
            # Fallback: pulse reset line directly.
            esp32_reset.value = False
            time.sleep(0.05)
            esp32_reset.value = True

        time.sleep(0.75)
        return True
    except Exception as reset_error:
        print("ESP32 reset failed:", reset_error)
        return False


reconnect_failures = 0


def reconnect_wifi():
    """Reconnect WiFi and refresh HTTP session after transport failures."""
    global reconnect_failures
    print("Reconnecting WiFi...")
    # A blip shouldn't blank the panel: with a picture up, keep it and only
    # show status text when there is nothing else to look at.
    if not player.drawn:
        set_status("Reconnect")
    for attempt in range(2):
        try:
            esp.connect_AP(SSID, PASSWORD)
            init_http_session()
            print("Reconnected. IP:", esp.ip_address)
            if not player.drawn:
                set_status("Connected")
            reconnect_failures = 0
            time.sleep(0.5)
            return True
        except Exception as reconnect_error:
            print("Reconnect error:", reconnect_error)

            # The ESP32 locks up in more than one way ("Timed out waiting for
            # SPI char", "ESP32 not responding", ...); reset it once and retry.
            if attempt == 0 and hard_reset_esp32():
                continue
            break

    reconnect_failures += 1
    print("Reconnect failed ({}/{})".format(reconnect_failures, MAX_RECONNECT_FAILURES))
    if reconnect_failures >= MAX_RECONNECT_FAILURES:
        # Resetting the ESP32 alone hasn't helped; reboot the whole board.
        print("Rebooting board...")
        set_status("Rebooting")
        time.sleep(1)
        microcontroller.reset()
    return False

print("Connecting to WiFi:", SSID)
set_status("Connecting")

try:
    esp.connect_AP(SSID, PASSWORD)
    init_http_session()
    print("Connected. IP:", esp.ip_address)
    set_status("Connected")
    time.sleep(1)  # Show connected status briefly
except Exception as e:
    print("WiFi error:", e)
    set_status("WiFi Err")
    time.sleep(2)  # Show error before continuing
    # Keep retrying in the main loop via the poll mechanism


NOT_MODIFIED = object()


def fetch_display(etag):
    """
    Ask the backend for the current display.

    Returns NOT_MODIFIED on a 304, (settings, clips, etag) on a new payload,
    or None on any error.
    """
    url = BACKEND_URL + "/devices/" + DEVICE_ID + "/display"
    request_headers = {"If-None-Match": etag} if etag else {}

    for attempt in range(2):
        print("Fetching:", url, "(attempt", attempt + 1, ")")
        response = None
        try:
            response = requests.get(url, headers=request_headers, timeout=10)
            print("Response status:", response.status_code)

            if response.status_code == 304:
                return NOT_MODIFIED

            if response.status_code != 200:
                print("HTTP error:", response.status_code)
                return None

            new_etag = response.headers.get("etag")

            # What's on screen lives in frame_bitmap, so the old clips are
            # no longer needed. Free them before storing the new ones.
            player.clear()
            gc.collect()
            # If this attempt fails, the retry must be a full download rather
            # than a 304 that leaves us with nothing to rotate.
            request_headers = {}

            settings, new_clips = read_display(response.iter_content(chunk_size=1024))
            print("Received {} clips".format(len(new_clips)))
            return settings, new_clips, new_etag
        except ProtocolError as e:
            # Server spoke something we don't understand; retrying won't help.
            print("Protocol error:", e)
            return None
        except Exception as e:
            print("Fetch error:", e)
            import traceback
            traceback.print_exception(e)

            # The failed response may still own the socket; release it so the
            # retry (or the next poll) can open a fresh one.
            response = None
            close_sockets()

            # Retry once after reconnecting transport/session.
            if attempt == 0:
                time.sleep(RECONNECT_DELAY)
                if reconnect_wifi():
                    continue
            return None
        finally:
            # Every exit path must give the socket back to the connection manager.
            if response is not None:
                try:
                    response.close()
                except Exception:
                    pass

    return None


# ---------------------------------------------------------------------------
# Main Loop
# ---------------------------------------------------------------------------
set_status("Loading...")
print("Starting main loop")

etag = None
poll_interval = POLL_INTERVAL
failures = 0

last_poll = None       # None forces an immediate poll on the first iteration

while True:
    now = time.monotonic()

    # --- Poll backend ---
    poll_due = last_poll is None or (now - last_poll) >= poll_interval
    held = player.frame_seconds()
    if (
        poll_due
        and last_poll is not None
        and held is not None
        and held < ANIMATION_FRAME_SEC
        and (now - last_poll) < poll_interval + POLL_MAX_DEFER
    ):
        poll_due = False  # mid-animation: wait for a held frame

    if poll_due:
        poll_started = time.monotonic()
        # The last download's clips are owned by the player now; drop this
        # reference so the old and new payloads are never in RAM together.
        result = None
        new_clips = None
        gc.collect()
        result = fetch_display(etag)
        # The frame on screen stays up while we download, so the clocks pause
        # (otherwise a slow poll swallows the pause on a frame).
        player.pause(time.monotonic() - poll_started)

        if result is NOT_MODIFIED:
            failures = 0
        elif result is None:
            etag = None  # force a full download next time
            failures += 1
            if failures >= MAX_FAILURES:
                # Don't leave stale arrival times on the wall.
                player.clear()
                set_status("No data")
        else:
            settings, new_clips, new_etag = result
            failures = 0

            if settings["width"] != WIDTH or settings["height"] != HEIGHT:
                player.clear()
                etag = None
                set_status("Size mismatch")
            else:
                etag = new_etag
                if settings["poll_after"] > 0:
                    poll_interval = settings["poll_after"]
                if settings["brightness"] is not None:
                    display.brightness = settings["brightness"] / 100
                player.load(new_clips, time.monotonic())
                result = None
                new_clips = None
                gc.collect()
                print("Free memory:", gc.mem_free(), "bytes")

        # A reconnect may have replaced the picture with status text.
        player.redraw()

        # Poll every poll_interval seconds start to start, not start to finish.
        last_poll = poll_started
        now = time.monotonic()

    # --- Play: next frame or clip when due ---
    player.step(now)

    time.sleep(0.05)
