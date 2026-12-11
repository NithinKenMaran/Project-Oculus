#!/usr/bin/env python3
"""
Project Oculus - stage controller GUI.

Controls the 3D-printed microscope prototype, driven by hobby servos:
  * x, y  : slide stage (Futaba S3003, rack and pinion)
  * z     : camera / eyepiece carriage up-down = focus (Futaba S3003)
  * lens  : objective turret (SG90), selected by slot number
and shows the live ESP32-CAM feed.

All positions are integer degrees. Click a direction = one nudge of N degrees;
hold it = the servo keeps moving (firmware /jog) until you let go (/stop).
Works for 180-degree positional and 360-degree continuous servos alike.

Runs on Windows, macOS and Linux with Python 3.9+. Needs Pillow;
pyserial only for USB-serial mode.

    python oculus_controller.py            # uses config.json next to this file
    python oculus_controller.py --sim      # simulator, no hardware needed
    python oculus_controller.py --host http://oculus-stage.local --camera http://oculus-cam.local:82/stream
    python oculus_controller.py --serial COM5          (or /dev/cu.usbserial-0001)
"""

from __future__ import annotations

import argparse
import io
import json
import math
import os
import queue
import random
import sys
import threading
import time
import tkinter as tk
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime
from tkinter import ttk

try:
    from PIL import Image, ImageDraw, ImageFilter, ImageTk
except ImportError:  # pragma: no cover
    print("Pillow is required:  pip install pillow")
    sys.exit(1)

try:
    import serial  # type: ignore
    import serial.tools.list_ports  # type: ignore
except ImportError:  # pyserial is optional
    serial = None

APP_DIR = os.path.dirname(os.path.abspath(__file__))
CONFIG_PATH = os.path.join(APP_DIR, "config.json")
SNAPSHOT_DIR = os.path.join(APP_DIR, "snapshots")

MOTION_AXES = ("x", "y", "z")

DEFAULT_CONFIG: dict = {
    "mode": "sim",                                        # "sim" | "wifi" | "serial"
    "motion_host": "http://oculus-stage.local",          # stage ESP32 base URL (or its IP)
    "camera_stream_url": "http://oculus-cam.local:82/stream",  # :82 = 2nd stream, web app uses :81
    "camera_capture_url": "http://oculus-cam.local/capture",
    "camera_light_url": "http://oculus-cam.local/light",  # flash LED lives on the CAM
    "serial_port": "",
    "serial_baud": 115200,
    "http_timeout_s": 2.0,
    # Per-axis defaults. The firmware's /status "limits" and "mode" override min/max/type once connected.
    # type: "pos" (180-degree positional servo) or "cont" (360-degree continuous servo)
    "axes": {
        "x": {"type": "pos", "min": 0, "max": 180, "home": 90, "invert": False, "label": "Stage X"},
        "y": {"type": "pos", "min": 0, "max": 180, "home": 90, "invert": False, "label": "Stage Y"},
        "z": {"type": "pos", "min": 0, "max": 180, "home": 90, "invert": False, "label": "Focus Z"},
    },
    "nudge_degrees": [1, 2, 5, 10],                       # degrees per click
    "default_nudge_index": 1,
    "jog_speed_dps": 40,                                  # degrees/second while a button is held
    "hold_delay_ms": 300,                                 # press longer than this = continuous jog
    "status_poll_ms": 700,
    "lens_slots": ["Slot 1", "Slot 2", "Slot 3", "Slot 4"],  # labels for firmware slots 0..N-1 (empty for the demo; e.g. "40x" once lenses exist)
}


def load_config() -> dict:
    cfg = json.loads(json.dumps(DEFAULT_CONFIG))
    if os.path.exists(CONFIG_PATH):
        try:
            with open(CONFIG_PATH, "r", encoding="utf-8") as f:
                user = json.load(f)
            for k, v in user.items():
                if k == "axes" and isinstance(v, dict):
                    for a, ax in v.items():
                        cfg["axes"].setdefault(a, {}).update(ax)
                else:
                    cfg[k] = v
        except Exception as e:  # keep running with defaults
            print(f"config.json ignored: {e}")
    return cfg


def save_config(cfg: dict) -> None:
    with open(CONFIG_PATH, "w", encoding="utf-8") as f:
        json.dump(cfg, f, indent=2)


# ---------------------------------------------------------------------------
# Transports: one small interface, three implementations.
# Every call returns a dict: the firmware's JSON reply ({"ok": bool, ...}).
# ---------------------------------------------------------------------------
class Transport:
    name = "base"

    def status(self) -> dict: ...                                     # {"x","y","z","lens","mode","limits",...}
    def set_angle(self, axis: str, angle: int) -> dict: ...           # absolute degrees
    def move(self, axis: str, delta: int) -> dict: ...                # relative degrees
    def jog(self, axis: str, direction: int, speed: int) -> dict: ... # runs until stop / limit
    def stop(self, axis: str = "all") -> dict: ...
    def home(self, axis: str = "all") -> dict: ...
    def lens(self, slot: int) -> dict: ...
    def release(self) -> dict: ...                                    # detach PWM, servos go limp
    def close(self) -> None: ...


class HttpTransport(Transport):
    """Stage ESP32 web API (port 80):
    /status  /set?axis=&angle=  /move?axis=&delta=  /jog?axis=&dir=&speed=  /stop?axis=
    /home?axis=  /lens?slot=  /release"""

    name = "wifi"

    def __init__(self, base_url: str, timeout: float = 2.0):
        if not base_url.startswith("http"):
            base_url = "http://" + base_url
        self.base_url: str = base_url.rstrip("/")
        self.timeout: float = timeout

    def _get(self, path: str, **params) -> dict:
        q = urllib.parse.urlencode({k: v for k, v in params.items() if v is not None})
        url = f"{self.base_url}/{path}" + (f"?{q}" if q else "")
        try:
            with urllib.request.urlopen(url, timeout=self.timeout) as r:
                body = r.read().decode("utf-8", "replace").strip()
        except urllib.error.HTTPError as e:  # firmware answers errors with HTTP 400 + JSON
            body = e.read().decode("utf-8", "replace").strip()
        try:
            return json.loads(body) if body else {"ok": True}
        except json.JSONDecodeError:
            return {"ok": True, "raw": body}

    def status(self):
        return self._get("status")

    def set_angle(self, axis, angle):
        return self._get("set", axis=axis, angle=int(angle))

    def move(self, axis, delta):
        return self._get("move", axis=axis, delta=int(delta))

    def jog(self, axis, direction, speed):
        return self._get("jog", axis=axis, dir=int(direction), speed=int(speed))

    def stop(self, axis="all"):
        return self._get("stop") if axis == "all" else self._get("stop", axis=axis)

    def home(self, axis="all"):
        return self._get("home", axis=axis)

    def lens(self, slot):
        return self._get("lens", slot=int(slot))

    def release(self):
        return self._get("release")


class SerialTransport(Transport):
    """Text lines at 115200 baud: STATUS, SET X 90, MOVE X -5, JOG X 1 40, STOP [X],
    HOME ALL, LENS 2, RELEASE, LIGHT 128. Each command is answered with one JSON line."""

    name = "serial"

    def __init__(self, port: str, baud: int = 115200, timeout: float = 2.0):
        if serial is None:
            raise RuntimeError("pyserial not installed:  pip install pyserial")
        if not port:
            raise RuntimeError("pick a serial port first")
        self.ser = serial.Serial(port, baud, timeout=timeout)
        self.lock = threading.Lock()
        time.sleep(2.0)  # most ESP32 boards reset when the port opens
        self.ser.reset_input_buffer()

    def _cmd(self, line: str) -> dict:
        with self.lock:
            self.ser.write((line + "\n").encode())
            deadline = time.time() + 3.0
            while time.time() < deadline:
                raw = self.ser.readline().decode("utf-8", "replace").strip()
                if raw.startswith("{"):
                    try:
                        return json.loads(raw)
                    except json.JSONDecodeError:
                        pass
                # anything else is boot chatter / debug prints: skip it
            return {"ok": False, "error": "no reply"}

    def status(self):
        return self._cmd("STATUS")

    def set_angle(self, axis, angle):
        return self._cmd(f"SET {axis.upper()} {int(angle)}")

    def move(self, axis, delta):
        return self._cmd(f"MOVE {axis.upper()} {int(delta)}")

    def jog(self, axis, direction, speed):
        return self._cmd(f"JOG {axis.upper()} {int(direction)} {int(speed)}")

    def light(self, level: int) -> dict:  # stage board forwards this to the CAM
        return self._cmd(f"LIGHT {int(level)}")

    def stop(self, axis="all"):
        return self._cmd("STOP" if axis == "all" else f"STOP {axis.upper()}")

    def home(self, axis="all"):
        return self._cmd(f"HOME {axis.upper()}")

    def lens(self, slot):
        return self._cmd(f"LENS {int(slot)}")

    def release(self):
        return self._cmd("RELEASE")

    def close(self):
        try:
            self.ser.close()
        except Exception:
            pass


class SimTransport(Transport):
    """In-process fake stage that behaves like the firmware: angles in degrees,
    jog moves at <speed> deg/s until stop or the travel limit."""

    name = "sim"

    def __init__(self, axes_cfg: dict, n_slots: int):
        self.axes_cfg: dict = axes_cfg
        self.angle: dict[str, float] = {a: float(axes_cfg[a]["home"]) for a in MOTION_AXES}
        self.jog_rate: dict[str, float] = {a: 0.0 for a in MOTION_AXES}  # signed deg/s
        self.lens_slot: int = 0
        self.n_slots: int = n_slots
        self.light_level: int = 0
        self.lock = threading.Lock()
        self._t: float = time.time()

    def _integrate(self):
        now = time.time()
        dt, self._t = now - self._t, now
        for a in MOTION_AXES:
            if self.jog_rate[a]:
                self.angle[a] = self._clamp(a, self.angle[a] + self.jog_rate[a] * dt)

    def _clamp(self, axis: str, v: float) -> float:
        c = self.axes_cfg[axis]
        return max(c["min"], min(c["max"], v))

    def _snap(self) -> dict:
        return {"ok": True, **{a: int(round(self.angle[a])) for a in MOTION_AXES},
                "lens": self.lens_slot, "busy": any(self.jog_rate.values()), "light": self.light_level,
                "mode": {a: self.axes_cfg[a].get("type", "pos") for a in MOTION_AXES},
                "limits": {a: [self.axes_cfg[a]["min"], self.axes_cfg[a]["max"]] for a in MOTION_AXES}}

    def status(self):
        with self.lock:
            self._integrate()
            return self._snap()

    def set_angle(self, axis, angle):
        time.sleep(0.02)
        with self.lock:
            self._integrate()
            self.jog_rate[axis] = 0.0
            self.angle[axis] = self._clamp(axis, angle)
            return self._snap()

    def move(self, axis, delta):
        with self.lock:
            self._integrate()
            target = self.angle[axis] + delta
        return self.set_angle(axis, target)

    def jog(self, axis, direction, speed):
        with self.lock:
            self._integrate()
            self.jog_rate[axis] = float(direction * speed)
            return self._snap()

    def stop(self, axis="all"):
        with self.lock:
            self._integrate()
            for a in (MOTION_AXES if axis == "all" else (axis,)):
                self.jog_rate[a] = 0.0
            return self._snap()

    def home(self, axis="all"):
        for a in (MOTION_AXES if axis == "all" else (axis,)):
            self.set_angle(a, self.axes_cfg[a]["home"])
        return self.status()

    def lens(self, slot):
        time.sleep(0.3)
        with self.lock:
            self.lens_slot = int(slot) % self.n_slots
            return self._snap()

    def release(self):
        return self.stop()

    def light(self, level: int) -> dict:
        self.light_level = int(level)
        return {"ok": True}


# ---------------------------------------------------------------------------
# Camera sources
# ---------------------------------------------------------------------------
class MjpegCamera(threading.Thread):
    """Reads an MJPEG multipart stream (ESP32-CAM :81/stream). Falls back to
    polling the still-image URL if the stream cannot be opened."""

    def __init__(self, stream_url: str, capture_url: str = "", timeout: float = 5.0):
        super().__init__(daemon=True)
        self.stream_url: str = stream_url
        self.capture_url: str = capture_url
        self.timeout: float = timeout
        self.frame: Image.Image | None = None
        self.error: str = ""
        self.fps: float = 0.0
        self._stop_evt = threading.Event()

    def stop(self):
        self._stop_evt.set()

    def _tick(self, t_last: float) -> float:
        now = time.time()
        self.fps = 0.8 * self.fps + 0.2 / max(now - t_last, 1e-3)
        return now

    def run(self):
        while not self._stop_evt.is_set():
            try:
                self._run_stream()
            except Exception as e:
                self.error = f"stream: {e}"
                if self.capture_url:
                    try:
                        self._run_poll()
                    except Exception as e2:
                        self.error = f"stream: {e} | capture: {e2}"
                self._stop_evt.wait(2.0)

    def _run_stream(self):
        with urllib.request.urlopen(self.stream_url, timeout=self.timeout) as r:
            self.error = ""
            buf = b""
            t_last = time.time()
            while not self._stop_evt.is_set():
                chunk = r.read(4096)
                if not chunk:
                    raise IOError("stream ended")
                buf += chunk
                a = buf.find(b"\xff\xd8")
                b = buf.find(b"\xff\xd9", a + 2) if a != -1 else -1
                if a != -1 and b != -1:
                    jpg, buf = buf[a:b + 2], buf[b + 2:]
                    try:
                        self.frame = Image.open(io.BytesIO(jpg)).convert("RGB")
                        t_last = self._tick(t_last)
                    except Exception:
                        pass
                if len(buf) > 2_000_000:
                    buf = b""

    def _run_poll(self):
        t_last = time.time()
        for _ in range(50):  # then go back and retry the stream
            if self._stop_evt.is_set():
                return
            with urllib.request.urlopen(self.capture_url, timeout=self.timeout) as r:
                self.frame = Image.open(io.BytesIO(r.read())).convert("RGB")
            self.error = ""
            t_last = self._tick(t_last)
            self._stop_evt.wait(0.2)


class SimCamera(threading.Thread):
    """Synthetic blood smear. The view follows the SimTransport: x/y angles pan the
    slide, z defocuses away from the focal plane, the lens slot sets magnification."""

    W, H = 640, 480
    FOCUS_Z_DEG = 110       # angle where the image is sharp
    BLUR_PER_DEG = 0.35

    def __init__(self, sim: SimTransport, lens_mags: list[float]):
        super().__init__(daemon=True)
        self.sim: SimTransport = sim
        self.lens_mags: list[float] = lens_mags
        self.frame: Image.Image | None = None
        self.error: str = ""
        self.fps: float = 0.0
        self._stop_evt = threading.Event()
        self.slide: Image.Image = self._make_slide(3600, 2400)

    def stop(self):
        self._stop_evt.set()

    @staticmethod
    def _make_slide(w: int, h: int) -> Image.Image:
        rnd = random.Random(7)
        img = Image.new("RGB", (w, h), (236, 222, 214))
        d = ImageDraw.Draw(img)
        for _ in range(int(w * h / 1400)):  # red cells with pale centres
            x, y, r = rnd.uniform(0, w), rnd.uniform(0, h), rnd.uniform(14, 19)
            d.ellipse((x - r, y - r, x + r, y + r), fill=(205, 110, 120), outline=(170, 80, 95), width=2)
            d.ellipse((x - r * 0.45, y - r * 0.45, x + r * 0.45, y + r * 0.45), fill=(222, 150, 155))
        for _ in range(int(w * h / 90000)):  # white cells, purple lobed nuclei
            x, y, r = rnd.uniform(0, w), rnd.uniform(0, h), rnd.uniform(24, 32)
            d.ellipse((x - r, y - r, x + r, y + r), fill=(225, 200, 225))
            for _k in range(3):
                ox, oy, rr = rnd.uniform(-9, 9), rnd.uniform(-9, 9), r * 0.42
                d.ellipse((x + ox - rr, y + oy - rr, x + ox + rr, y + oy + rr), fill=(105, 55, 140))
        for _ in range(int(w * h / 9000)):  # platelets
            x, y = rnd.uniform(0, w), rnd.uniform(0, h)
            d.ellipse((x - 3, y - 3, x + 3, y + 3), fill=(140, 90, 160))
        return img

    def run(self):
        t_last = time.time()
        while not self._stop_evt.is_set():
            st = self.sim.status()
            mag = self.lens_mags[st["lens"] % len(self.lens_mags)]
            zoom = (mag / min(self.lens_mags)) ** 0.6           # compressed so high power stays crisp
            cw, ch = self.W * 2.0 / zoom, self.H * 2.0 / zoom  # crop size on the slide
            cx = self.slide.width * (st["x"] / 180.0)
            cy = self.slide.height * (st["y"] / 180.0)
            cx = max(cw / 2, min(self.slide.width - cw / 2, cx))
            cy = max(ch / 2, min(self.slide.height - ch / 2, cy))
            box = (int(cx - cw / 2), int(cy - ch / 2), int(cx + cw / 2), int(cy + ch / 2))
            f = self.slide.crop(box).resize((self.W, self.H), Image.LANCZOS)
            blur = abs(st["z"] - self.FOCUS_Z_DEG) * self.BLUR_PER_DEG * math.sqrt(zoom)
            if blur > 0.3:
                f = f.filter(ImageFilter.GaussianBlur(min(blur, 18)))
            lvl = st.get("light", 0)
            if lvl:
                f = Image.blend(f, Image.new("RGB", f.size, (255, 255, 255)), lvl / 255 * 0.35)
            self.frame = f
            now = time.time()
            self.fps = 0.8 * self.fps + 0.2 / max(now - t_last, 1e-3)
            t_last = now
            self._stop_evt.wait(1 / 20)


# ---------------------------------------------------------------------------
# GUI helpers
# ---------------------------------------------------------------------------
class FlatButton(tk.Label):
    """Label-as-button so colours work on macOS (Aqua ignores tk.Button bg).
    Set .command for a plain click, or .on_press / .on_release for hold behaviour."""

    def __init__(self, master, text: str, command=None, bg="#2b3440", fg="white",
                 active="#3d4a5a", font=("Helvetica", 12, "bold"), width=None, pady=8, **kw):
        super().__init__(master, text=text, bg=bg, fg=fg, font=font, padx=10, pady=pady,
                         cursor="hand2", width=width, **kw)
        self.base_bg: str = bg
        self.active_bg: str = active
        self.command = command
        self.on_press = None
        self.on_release = None
        self._down: bool = False
        self.bind("<ButtonPress-1>", self._press)
        self.bind("<ButtonRelease-1>", self._release)
        self.bind("<Enter>", lambda e: self.config(bg=self.active_bg))
        self.bind("<Leave>", self._leave)

    def set_base(self, bg: str):
        self.base_bg = bg
        self.config(bg=bg)

    def _press(self, _e):
        self._down = True
        self.config(relief="sunken")
        if self.on_press:
            self.on_press()

    def _release(self, _e):
        if not self._down:
            return
        self._down = False
        self.config(relief="flat")
        if self.on_release:
            self.on_release()
        elif self.command:
            self.command()

    def _leave(self, _e):
        self.config(bg=self.base_bg, relief="flat")
        if self._down and self.on_release:  # dragged off while held: treat as release
            self._down = False
            self.on_release()


class Hold:
    """Tap = one nudge of N degrees. Hold past hold_delay_ms = jog until released."""

    def __init__(self, app: "OculusController", dirs: dict[str, int]):
        self.app = app
        self.dirs: dict[str, int] = dirs     # axis -> +1 / -1
        self.active: bool = False
        self.jogging: bool = False
        self.mult: int = 1
        self._timer: str | None = None

    def press(self, mult: int = 1):
        if self.active:
            return
        self.active, self.jogging, self.mult = True, False, mult
        self._timer = self.app.after(self.app.cfg["hold_delay_ms"], self._start_jog)

    def _start_jog(self):
        self._timer = None
        self.jogging = True
        self.app.jog_axes(self.dirs)

    def release(self):
        if not self.active:
            return
        self.active = False
        if self._timer:
            self.app.after_cancel(self._timer)
            self._timer = None
            self.app.nudge_axes(self.dirs, self.mult)
        elif self.jogging:
            self.app.stop_axes(self.dirs)
        self.jogging = False


# ---------------------------------------------------------------------------
# Main application
# ---------------------------------------------------------------------------
BG = "#1b2129"
PANEL = "#232b35"
FIELD = "#11161c"
FG = "#e6edf3"
MUTED = "#8b98a5"
ACCENT = "#3fb68b"
BTN = "#2b3440"
WARN = "#e67e22"


class OculusController(tk.Tk):
    def __init__(self, cfg: dict):
        super().__init__()
        self.cfg: dict = cfg
        self.title("Project Oculus - Stage Controller")
        self.configure(bg=BG)
        self.minsize(1150, 720)

        self.transport: Transport | None = None
        self.camera: MjpegCamera | SimCamera | None = None
        self.jobs: "queue.Queue[tuple]" = queue.Queue()      # (label: str, fn: callable, quiet: bool)
        self.results: "queue.Queue[tuple]" = queue.Queue()   # (label: str, result: dict | Exception, quiet: bool)
        self.pending: int = 0                                # jobs submitted but not yet answered
        self.angle: dict[str, int] = {a: int(cfg["axes"][a]["home"]) for a in MOTION_AXES}
        self.lens_slot: int = 0                              # -1 = turret between slots
        self.busy: bool = False
        self._slider_after: dict[str, str] = {}
        self._light_after: str | None = None
        self._syncing_sliders: bool = False
        self._key_holds: dict[str, Hold] = {}
        self._keys_down: set[str] = set()
        self._tk_img = None

        self.mode_var = tk.StringVar(value=cfg["mode"])
        self.host_var = tk.StringVar(value=cfg["motion_host"])
        self.cam_var = tk.StringVar(value=cfg["camera_stream_url"])
        self.port_var = tk.StringVar(value=cfg["serial_port"])
        self.nudge_var = tk.IntVar(value=cfg["nudge_degrees"][cfg["default_nudge_index"]])
        self.speed_var = tk.IntVar(value=cfg["jog_speed_dps"])
        self.light_var = tk.IntVar(value=0)
        self.slider_vars: dict[str, tk.IntVar] = {a: tk.IntVar(value=self.angle[a]) for a in MOTION_AXES}
        self.conn_var = tk.StringVar(value="Disconnected")

        self._style()
        self._build()
        self._bind_keys()

        threading.Thread(target=self._worker, daemon=True).start()
        self.after(40, self._pump_results)
        self.after(50, self._refresh_camera)
        self.after(cfg["status_poll_ms"], self._poll_status)
        self.protocol("WM_DELETE_WINDOW", self._on_close)

        if cfg["mode"] == "sim":
            self.after(200, self.connect)

    # ---------------- helpers ----------------
    def axis_cfg(self, axis: str) -> dict:
        return self.cfg["axes"][axis]

    def is_cont(self, axis: str) -> bool:
        return self.axis_cfg(axis).get("type", "pos") == "cont"

    def _sign(self, axis: str, v: int) -> int:
        return -v if self.axis_cfg(axis).get("invert") else v

    # ---------------- layout ----------------
    def _style(self):
        s = ttk.Style(self)
        try:
            s.theme_use("clam")
        except tk.TclError:
            pass
        s.configure(".", background=PANEL, foreground=FG, fieldbackground=FIELD)
        s.configure("TRadiobutton", background=PANEL, foreground=FG)
        s.map("TRadiobutton", background=[("active", PANEL)])
        s.configure("TCombobox", fieldbackground=FIELD, foreground=FG, arrowcolor=FG, background=BTN)
        s.map("TCombobox", fieldbackground=[("readonly", FIELD)], foreground=[("readonly", FG)],
              selectbackground=[("readonly", FIELD)], selectforeground=[("readonly", FG)])
        s.configure("TEntry", fieldbackground=FIELD, foreground=FG, insertcolor=FG)
        s.configure("Horizontal.TScale", background=PANEL, troughcolor=FIELD)

    def _panel(self, master, title: str) -> tk.Frame:
        f = tk.Frame(master, bg=PANEL, padx=10, pady=8)
        tk.Label(f, text=title.upper(), bg=PANEL, fg=MUTED, font=("Helvetica", 10, "bold")).pack(anchor="w")
        return f

    def _hold_button(self, master, text: str, dirs: dict[str, int], **kw) -> FlatButton:
        b = FlatButton(master, text, **kw)
        h = Hold(self, dirs)
        b.on_press, b.on_release = h.press, h.release
        return b

    def _build(self):
        # --- connection bar ---
        top = tk.Frame(self, bg=PANEL, padx=10, pady=8)
        top.pack(fill="x", padx=10, pady=(10, 6))
        tk.Label(top, text="Mode", bg=PANEL, fg=MUTED).pack(side="left")
        ttk.Combobox(top, textvariable=self.mode_var, values=["sim", "wifi", "serial"],
                     width=7, state="readonly").pack(side="left", padx=(4, 12))
        tk.Label(top, text="Stage", bg=PANEL, fg=MUTED).pack(side="left")
        ttk.Entry(top, textvariable=self.host_var, width=22).pack(side="left", padx=(4, 12))
        tk.Label(top, text="Port", bg=PANEL, fg=MUTED).pack(side="left")
        self.port_box = ttk.Combobox(top, textvariable=self.port_var, width=14, postcommand=self._list_ports)
        self.port_box.pack(side="left", padx=(4, 12))
        tk.Label(top, text="Camera", bg=PANEL, fg=MUTED).pack(side="left")
        ttk.Entry(top, textvariable=self.cam_var, width=28).pack(side="left", padx=(4, 12))
        FlatButton(top, "Connect", self.connect, bg=ACCENT, active="#52c99d", pady=4).pack(side="left")
        FlatButton(top, "Disconnect", self.disconnect, pady=4).pack(side="left", padx=6)
        self.conn_lbl = tk.Label(top, textvariable=self.conn_var, bg=PANEL, fg=MUTED)
        self.conn_lbl.pack(side="left", padx=10)

        self._build_log()
        body = tk.Frame(self, bg=BG)
        body.pack(fill="both", expand=True, padx=10)

        # --- left: camera ---
        left = self._panel(body, "Live camera")
        left.pack(side="left", fill="both", expand=True, padx=(0, 6))
        self.video = tk.Label(left, bg="black", text="No video", fg=MUTED, compound="center")
        self.video.pack(fill="both", expand=True, pady=(6, 6))
        row = tk.Frame(left, bg=PANEL)
        row.pack(fill="x")
        FlatButton(row, "Snapshot (C)", self.snapshot, pady=4).pack(side="left")
        FlatButton(row, "Restart stream", self.start_camera, pady=4).pack(side="left", padx=6)
        tk.Label(row, text="Light", bg=PANEL, fg=MUTED).pack(side="left", padx=(16, 4))
        ttk.Scale(row, from_=0, to=255, variable=self.light_var, orient="horizontal", length=160,
                  command=lambda _v: self._debounce_light()).pack(side="left")
        self.fps_lbl = tk.Label(row, text="", bg=PANEL, fg=MUTED)
        self.fps_lbl.pack(side="right")

        # --- right: controls ---
        right = tk.Frame(body, bg=BG)
        right.pack(side="right", fill="y")

        mv = self._panel(right, "Move  (tap = one step, hold = keep moving)")
        mv.pack(fill="x", pady=(0, 6))
        mrow = tk.Frame(mv, bg=PANEL)
        mrow.pack(pady=6)
        pad = tk.Frame(mrow, bg=PANEL)
        pad.pack(side="left")
        grid = [
            (0, 0, "↖", {"x": -1, "y": -1}), (0, 1, "▲", {"y": -1}), (0, 2, "↗", {"x": 1, "y": -1}),
            (1, 0, "◀", {"x": -1}),                                   (1, 2, "▶", {"x": 1}),
            (2, 0, "↙", {"x": -1, "y": 1}),  (2, 1, "▼", {"y": 1}),  (2, 2, "↘", {"x": 1, "y": 1}),
        ]
        for r, c, t, dirs in grid:
            self._hold_button(pad, t, dirs, width=3, font=("Helvetica", 16, "bold")).grid(row=r, column=c, padx=3, pady=3)
        FlatButton(pad, "⌂", self.center_xy, width=3, font=("Helvetica", 16, "bold"),
                   bg="#3a3f4a").grid(row=1, column=1, padx=3, pady=3)
        tk.Label(pad, text="Stage X / Y", bg=PANEL, fg=MUTED).grid(row=3, column=0, columnspan=3)

        zpad = tk.Frame(mrow, bg=PANEL)
        zpad.pack(side="left", padx=(18, 0))
        self._hold_button(zpad, "▲ Up", {"z": 1}, font=("Helvetica", 13, "bold"), width=6, pady=14).pack(pady=3)
        self._hold_button(zpad, "▼ Down", {"z": -1}, font=("Helvetica", 13, "bold"), width=6, pady=14).pack(pady=3)
        tk.Label(zpad, text="Focus Z", bg=PANEL, fg=MUTED).pack()

        nrow = tk.Frame(mv, bg=PANEL)
        nrow.pack(fill="x", pady=(4, 0))
        tk.Label(nrow, text="Tap step (°)", bg=PANEL, fg=MUTED).pack(side="left")
        for s in self.cfg["nudge_degrees"]:
            ttk.Radiobutton(nrow, text=str(s), value=s, variable=self.nudge_var).pack(side="left", padx=4)
        srow = tk.Frame(mv, bg=PANEL)
        srow.pack(fill="x")
        tk.Label(srow, text="Hold speed", bg=PANEL, fg=MUTED).pack(side="left")
        ttk.Scale(srow, from_=5, to=120, variable=self.speed_var, orient="horizontal",
                  length=170).pack(side="left", padx=6)
        self.speed_lbl = tk.Label(srow, text="", bg=PANEL, fg=FG, width=7)
        self.speed_lbl.pack(side="left")

        af = self._panel(right, "Servo angles  (drag to go to an angle)")
        af.pack(fill="x", pady=(0, 6))
        self.angle_lbls: dict[str, tk.Label] = {}
        self.sliders: dict[str, ttk.Scale] = {}
        for a in MOTION_AXES:
            ac = self.axis_cfg(a)
            r = tk.Frame(af, bg=PANEL)
            r.pack(fill="x", pady=2)
            tk.Label(r, text=ac.get("label", a.upper()), bg=PANEL, fg=FG, width=8, anchor="w").pack(side="left")
            sc = ttk.Scale(r, from_=ac["min"], to=ac["max"], variable=self.slider_vars[a],
                           orient="horizontal", length=200, command=lambda _v, a=a: self._slider_moved(a))
            sc.pack(side="left", padx=4)
            self.sliders[a] = sc
            lbl = tk.Label(r, text="", bg=PANEL, fg=FG, width=9, font=("Courier", 12, "bold"))
            lbl.pack(side="left")
            self.angle_lbls[a] = lbl

        lf = self._panel(right, "Objective turret  (keys 1-4)")
        lf.pack(fill="x", pady=(0, 6))
        lr = tk.Frame(lf, bg=PANEL)
        lr.pack(pady=4)
        self.lens_btns: list[FlatButton] = []
        for i, name in enumerate(self.cfg["lens_slots"]):
            b = FlatButton(lr, name, lambda i=i: self.set_lens(i), width=5, pady=6)
            b.pack(side="left", padx=3)
            self.lens_btns.append(b)

        pf = self._panel(right, "Slide position")
        pf.pack(fill="x", pady=(0, 6))
        self.map = tk.Canvas(pf, width=320, height=90, bg=FIELD, highlightthickness=0)
        self.map.pack(pady=(4, 4))
        prow = tk.Frame(pf, bg=PANEL)
        prow.pack(fill="x")
        FlatButton(prow, "Home all (H)", self.home_all, pady=4).pack(side="left")
        FlatButton(prow, "Release", self.release, pady=4).pack(side="left", padx=6)
        FlatButton(prow, "STOP (space)", self.stop, bg="#c0392b", active="#e74c3c",
                   font=("Helvetica", 13, "bold"), pady=6).pack(side="right")

        self._render_state()

    def _build_log(self):
        lg = self._panel(self, "Log")
        lg.pack(side="bottom", fill="x", padx=10, pady=(6, 10))
        self.log_txt = tk.Text(lg, height=4, bg=FIELD, fg=MUTED, relief="flat",
                               font=("Courier", 10), state="disabled")
        self.log_txt.pack(fill="x")
        tk.Label(lg, bg=PANEL, fg=MUTED, font=("Helvetica", 10),
                 text="Keys: arrows = X/Y  |  W/S or PgUp/PgDn = focus  |  tap = step, hold = move  |  "
                      "Shift+tap = ×5  |  1-4 = objective  |  H = home  |  space = stop  |  C = snapshot"
                 ).pack(anchor="w", pady=(4, 0))

    # ---------------- keyboard ----------------
    def _typing(self) -> bool:
        return isinstance(self.focus_get(), (tk.Entry, ttk.Entry, ttk.Combobox))

    def _bind_keys(self):
        keymap: dict[str, dict[str, int]] = {
            "Left": {"x": -1}, "Right": {"x": 1}, "Up": {"y": -1}, "Down": {"y": 1},
            "w": {"z": 1}, "W": {"z": 1}, "Prior": {"z": 1},
            "s": {"z": -1}, "S": {"z": -1}, "Next": {"z": -1},
        }
        for k, dirs in keymap.items():
            self._key_holds[k] = Hold(self, dirs)

        def down(e):
            if self._typing():
                return None
            k = e.keysym
            if k in self._key_holds:
                self._keys_down.add(k)
                self._key_holds[k].press(5 if (e.state & 0x0001) else 1)  # Hold ignores OS auto-repeat
                return "break"
            if k == "space":
                self.stop()
            elif k in ("c", "C"):
                self.snapshot()
            elif k in ("h", "H"):
                self.home_all()
            elif k.isdigit() and 1 <= int(k) <= len(self.cfg["lens_slots"]):
                self.set_lens(int(k) - 1)
            return None

        def up(e):
            k = e.keysym
            if k not in self._key_holds:
                return
            self._keys_down.discard(k)

            # OS auto-repeat sends release+press pairs; only release if the key stays up
            def check(k=k):
                if k not in self._keys_down:
                    self._key_holds[k].release()
            self.after(40, check)

        self.bind_all("<KeyPress>", down)
        self.bind_all("<KeyRelease>", up)

    # ---------------- motion commands ----------------
    def nudge_axes(self, dirs: dict[str, int], mult: int = 1):
        t = self._need()
        if not t:
            return
        for axis, d in dirs.items():
            delta = self._sign(axis, d * int(self.nudge_var.get()) * mult)
            self.submit(f"move {axis} {delta:+d}°", lambda a=axis, dl=delta: t.move(a, dl))

    def jog_axes(self, dirs: dict[str, int]):
        t = self._need()
        if not t:
            return
        sp = int(self.speed_var.get())
        for axis, d in dirs.items():
            sd = self._sign(axis, d)
            self.submit(f"jog {axis} {sd:+d} @ {sp}°/s", lambda a=axis, sd=sd: t.jog(a, sd, sp))

    def stop_axes(self, dirs: dict[str, int]):
        t = self.transport
        if not t:
            return
        for axis in dirs:
            self.submit(f"stop {axis}", lambda a=axis: t.stop(a), quiet=True)

    def _slider_moved(self, axis: str):
        if self._syncing_sliders or self.is_cont(axis):
            return
        self.angle_lbls[axis].config(text=f"{int(self.slider_vars[axis].get()):>4}°")
        if axis in self._slider_after:
            self.after_cancel(self._slider_after[axis])
        self._slider_after[axis] = self.after(120, lambda: self._send_slider(axis))

    def _send_slider(self, axis: str):
        self._slider_after.pop(axis, None)
        t = self._need()
        if t:
            ang = int(self.slider_vars[axis].get())
            self.submit(f"set {axis} {ang}°", lambda: t.set_angle(axis, ang))

    def _list_ports(self):
        ports = []
        if serial is not None:
            ports = [p.device for p in serial.tools.list_ports.comports()]
        self.port_box["values"] = ports or ["(no ports / pyserial missing)"]

    # ---------------- background worker ----------------
    def _worker(self):
        while True:
            label, fn, quiet = self.jobs.get()
            try:
                res = fn()
            except Exception as e:
                res = e
            self.results.put((label, res, quiet))

    def submit(self, label: str, fn, quiet: bool = False):
        self.pending += 1
        self.jobs.put((label, fn, quiet))

    def _pump_results(self):
        try:
            while True:
                label, res, quiet = self.results.get_nowait()
                self.pending = max(0, self.pending - 1)
                if isinstance(res, Exception):
                    self.log(f"{label}: ERROR {res}")
                    if label == "connect":
                        self.conn_var.set("Connection failed")
                        self.conn_lbl.config(fg="#e74c3c")
                    continue
                if label == "connect":
                    self.transport = res
                    self.conn_var.set(f"Connected ({res.name})")
                    self.conn_lbl.config(fg=ACCENT)
                    self.log(f"connected via {res.name}")
                    self.start_camera()
                    self.submit("status", res.status, quiet=True)
                    continue
                if isinstance(res, dict):
                    self._apply_status(res)
                    if res.get("ok") is False:
                        self.log(f"{label}: {res.get('error', res)}")
                    elif not quiet:
                        self.log(f"{label} ok")
        except queue.Empty:
            pass
        self.after(40, self._pump_results)

    def _apply_status(self, res: dict):
        """Reads x/y/z/lens (top level or under "pos"), plus "mode" and "limits" from /status."""
        p = res.get("pos") if isinstance(res.get("pos"), dict) else res
        changed = False
        for a in MOTION_AXES:
            if a in p:
                try:
                    self.angle[a] = int(round(float(p[a])))
                    changed = True
                except (TypeError, ValueError):
                    pass
        if "lens" in res:  # top-level "lens" is the slot index (-1 = between slots); pos.lens is an angle
            try:
                self.lens_slot = int(res["lens"])
                changed = True
            except (TypeError, ValueError):
                pass
        if "slot" in res:  # /lens reply
            try:
                self.lens_slot = int(res["slot"])
                changed = True
            except (TypeError, ValueError):
                pass
        if isinstance(res.get("busy"), bool):
            self.busy = res["busy"]
        if isinstance(res.get("mode"), dict):
            for a, m in res["mode"].items():
                if a in MOTION_AXES and m in ("pos", "cont"):
                    self.axis_cfg(a)["type"] = m
        if isinstance(res.get("limits"), dict):
            for a, lim in res["limits"].items():
                if a in MOTION_AXES and isinstance(lim, list) and len(lim) == 2:
                    ac = self.axis_cfg(a)
                    if [ac["min"], ac["max"]] != lim:
                        ac["min"], ac["max"] = int(lim[0]), int(lim[1])
                        self.sliders[a].configure(from_=ac["min"], to=ac["max"])
        if changed:
            self._render_state()

    # ---------------- connection ----------------
    def connect(self):
        self.disconnect(quiet=True)
        mode = self.mode_var.get()
        self.cfg.update(mode=mode, motion_host=self.host_var.get().strip(),
                        camera_stream_url=self.cam_var.get().strip(), serial_port=self.port_var.get().strip())
        try:
            save_config(self.cfg)
        except Exception:
            pass
        self.conn_var.set("Connecting...")
        self.conn_lbl.config(fg=MUTED)
        cfg = self.cfg

        def make():
            if mode == "sim":
                return SimTransport(cfg["axes"], len(cfg["lens_slots"]))
            if mode == "serial":
                t = SerialTransport(cfg["serial_port"], int(cfg["serial_baud"]))
            else:
                t = HttpTransport(cfg["motion_host"], float(cfg["http_timeout_s"]))
            t.status()  # proves the link works
            return t

        self.submit("connect", make)

    def disconnect(self, quiet: bool = False):
        if self.camera:
            self.camera.stop()
            self.camera = None
        if self.transport:
            self.transport.close()
            self.transport = None
        if not quiet:
            self.conn_var.set("Disconnected")
            self.conn_lbl.config(fg=MUTED)
            self.log("disconnected")

    def start_camera(self):
        if self.camera:
            self.camera.stop()
        if isinstance(self.transport, SimTransport):
            mags: list[float] = []
            for s in self.cfg["lens_slots"]:
                try:
                    mags.append(float(str(s).lower().rstrip("x")))
                except ValueError:
                    mags.append(1.0)  # empty slot: no magnification change
            self.camera = SimCamera(self.transport, mags)
            self.log("camera: simulated blood smear")
        else:
            url = self.cam_var.get().strip()
            if not url:
                return
            self.camera = MjpegCamera(url, self.cfg.get("camera_capture_url", ""))
            self.log(f"camera: {url}")
        self.camera.start()

    # ---------------- actions ----------------
    def _need(self) -> Transport | None:
        if not self.transport:
            self.log("not connected")
        return self.transport

    def set_lens(self, slot: int):
        t = self._need()
        if t:
            self.submit(f"objective {self.cfg['lens_slots'][slot]}", lambda: t.lens(slot))

    def center_xy(self):
        t = self._need()
        if t:
            self.submit("home x", lambda: t.home("x"))
            self.submit("home y", lambda: t.home("y"))

    def home_all(self):
        t = self._need()
        if t:
            self.submit("home all", lambda: t.home("all"))

    def stop(self):
        t = self._need()
        if t:
            try:  # drop moves still waiting in the queue
                while True:
                    self.jobs.get_nowait()
                    self.pending = max(0, self.pending - 1)
            except queue.Empty:
                pass
            self.submit("STOP", lambda: t.stop("all"))

    def release(self):
        """Detach servo PWM so the motors stop buzzing / heating while idle."""
        t = self._need()
        if t:
            self.submit("release", t.release)

    def _debounce_light(self):
        if self._light_after:
            self.after_cancel(self._light_after)
        self._light_after = self.after(150, self._send_light)

    def _send_light(self):
        """The flash LED is on the ESP32-CAM, so outside the simulator it goes straight to the CAM."""
        t = self.transport
        if not t:
            return
        lvl = int(self.light_var.get())
        if isinstance(t, (SimTransport, SerialTransport)):  # serial: stage board forwards LIGHT to the CAM
            self.submit(f"light {lvl}", lambda: t.light(lvl), quiet=True)
            return
        url = self.cfg.get("camera_light_url", "")
        if not url:
            return
        timeout = float(self.cfg["http_timeout_s"])

        def go():
            with urllib.request.urlopen(f"{url}?level={lvl}", timeout=timeout) as r:
                r.read()
            return {"ok": True}

        self.submit(f"light {lvl}", go, quiet=True)

    def snapshot(self):
        if not self.camera or self.camera.frame is None:
            self.log("no frame to save")
            return
        os.makedirs(SNAPSHOT_DIR, exist_ok=True)
        a = self.angle
        lens = self.cfg["lens_slots"][self.lens_slot] if 0 <= self.lens_slot < len(self.cfg["lens_slots"]) else "lens"
        name = datetime.now().strftime("%Y%m%d_%H%M%S") + f"_x{a['x']}_y{a['y']}_z{a['z']}_{lens}.jpg"
        path = os.path.join(SNAPSHOT_DIR, name)
        self.camera.frame.save(path, quality=92)
        self.log(f"saved {path}")

    # ---------------- periodic UI ----------------
    def _poll_status(self):
        t = self.transport
        if t and self.pending == 0 and not self._slider_after:
            self.submit("status", t.status, quiet=True)
        self.speed_lbl.config(text=f"{int(self.speed_var.get())}°/s")
        self.after(self.cfg["status_poll_ms"], self._poll_status)

    def _refresh_camera(self):
        cam = self.camera
        if cam and cam.frame is not None:
            frame = cam.frame
            w = max(self.video.winfo_width(), 320)
            h = max(self.video.winfo_height(), 240)
            scale = min(w / frame.width, h / frame.height)
            img = frame.resize((max(1, int(frame.width * scale)), max(1, int(frame.height * scale))), Image.BILINEAR)
            self._tk_img = ImageTk.PhotoImage(img)
            self.video.config(image=self._tk_img, text="")
            self.fps_lbl.config(text=f"{cam.fps:4.1f} fps")
        elif cam and cam.error:
            self.video.config(image="", text=f"Waiting for camera...\n{cam.error}")
            self.fps_lbl.config(text="")
        self.after(50, self._refresh_camera)

    def _render_state(self):
        a = self.angle
        self._syncing_sliders = True
        try:
            for ax in MOTION_AXES:
                if ax not in self._slider_after:  # don't fight the user mid-drag
                    self.slider_vars[ax].set(a[ax])
                cont = self.is_cont(ax)
                self.sliders[ax].state(["disabled"] if cont else ["!disabled"])
                self.angle_lbls[ax].config(text=f"{a[ax]:>4}°" + (" ⟳" if cont else ""))
        finally:
            self._syncing_sliders = False
        for i, b in enumerate(self.lens_btns):
            b.set_base(ACCENT if i == self.lens_slot else BTN)

        # slide holder with three coloured sample wells, like the CAD model
        c = self.map
        c.delete("all")
        W, H, m = 320, 90, 8
        c.create_rectangle(m, m, W - m, H - m, outline=WARN, width=2)
        seg = (W - 2 * m - 12) / 3
        for i, col in enumerate(("#6c3483", "#1e8449", "#922b21")):  # purple / green / red wells
            x0 = m + 6 + i * seg
            c.create_rectangle(x0 + 3, m + 14, x0 + seg - 3, H - m - 14, fill=col, outline="")
        ax_, ay_ = self.axis_cfg("x"), self.axis_cfg("y")
        fx = (a["x"] - ax_["min"]) / max(1, ax_["max"] - ax_["min"])
        fy = (a["y"] - ay_["min"]) / max(1, ay_["max"] - ay_["min"])
        cx, cy = m + fx * (W - 2 * m), m + fy * (H - 2 * m)
        c.create_oval(cx - 7, cy - 7, cx + 7, cy + 7, outline="white", width=2)
        c.create_line(cx - 11, cy, cx + 11, cy, fill="white")
        c.create_line(cx, cy - 11, cx, cy + 11, fill="white")
        if self.lens_slot < 0:
            c.create_text(W - 12, H - 14, text="turret between slots", fill=WARN, anchor="e", font=("Helvetica", 9))

    def log(self, msg: str):
        self.log_txt.config(state="normal")
        self.log_txt.insert("end", f"{datetime.now():%H:%M:%S}  {msg}\n")
        self.log_txt.see("end")
        lines = int(self.log_txt.index("end-1c").split(".")[0])
        if lines > 300:
            self.log_txt.delete("1.0", f"{lines - 300}.0")
        self.log_txt.config(state="disabled")

    def _on_close(self):
        if self.transport:
            try:
                self.transport.stop("all")
            except Exception:
                pass
        self.disconnect(quiet=True)
        self.destroy()


def main():
    ap = argparse.ArgumentParser(description="Project Oculus stage controller")
    ap.add_argument("--sim", action="store_true", help="simulator mode, no hardware")
    ap.add_argument("--host", help="stage ESP32 URL, e.g. http://oculus-stage.local or http://192.168.1.50")
    ap.add_argument("--camera", help="camera MJPEG URL, e.g. http://oculus-cam.local:82/stream")
    ap.add_argument("--serial", help="serial port, e.g. COM5 or /dev/cu.usbserial-0001")
    a = ap.parse_args()
    cfg = load_config()
    if a.host:
        cfg["mode"], cfg["motion_host"] = "wifi", a.host
    if a.serial:
        cfg["mode"], cfg["serial_port"] = "serial", a.serial
    if a.camera:
        cfg["camera_stream_url"] = a.camera
        # ESP32-CAM: streams on :81/:82, /capture and /light on the normal web port
        u = urllib.parse.urlparse(a.camera if "://" in a.camera else "http://" + a.camera)
        base = f"{u.scheme}://{u.hostname}" + (f":{u.port}" if u.port and u.port not in (81, 82) else "")
        cfg["camera_capture_url"], cfg["camera_light_url"] = base + "/capture", base + "/light"
    if a.sim:
        cfg["mode"] = "sim"
    OculusController(cfg).mainloop()


if __name__ == "__main__":
    main()
