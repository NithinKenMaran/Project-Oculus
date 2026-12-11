#!/usr/bin/env python3
"""
Fake Oculus hardware over HTTP, for testing the controller's Wi-Fi mode
without any ESP32 plugged in. Implements the same API as firmware/README.md:

  stage  : http://127.0.0.1:8080  /status /set /move /jog /stop /home /lens /release
  camera : http://127.0.0.1:8081/stream (MJPEG), /capture and /light?level= on 8081 too

Run:   python mock_device.py
Then:  python oculus_controller.py --host http://127.0.0.1:8080 --camera http://127.0.0.1:8081/stream
"""

import io
import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

from oculus_controller import DEFAULT_CONFIG, SimCamera, SimTransport

SIM = SimTransport(DEFAULT_CONFIG["axes"], len(DEFAULT_CONFIG["lens_slots"]))
CAM = SimCamera(SIM, [4, 10, 40, 100])
CAM.start()


def jpeg() -> bytes:
    while CAM.frame is None:
        time.sleep(0.05)
    b = io.BytesIO()
    CAM.frame.save(b, "JPEG", quality=80)
    return b.getvalue()


class Stage(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _json(self, obj, code=200):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        u = urlparse(self.path)
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        p = u.path.strip("/")
        axis = q.get("axis", "all")
        if p == "status":
            return self._json(SIM.status())
        if p == "set":
            return self._json(SIM.set_angle(axis, int(q.get("angle", 90))))
        if p == "move":
            return self._json(SIM.move(axis, int(q.get("delta", q.get("steps", 0)))))
        if p == "jog":
            return self._json(SIM.jog(axis, int(q.get("dir", 1)), int(q.get("speed", 40))))
        if p == "stop":
            return self._json(SIM.stop(axis))
        if p == "home":
            return self._json(SIM.home(axis))
        if p == "lens":
            return self._json(SIM.lens(int(q.get("slot", 0))))
        if p == "release":
            return self._json(SIM.release())
        if p == "light":
            return self._json(SIM.light(int(q.get("level", 0))))
        if p == "capture":
            body = jpeg()
            self.send_response(200)
            self.send_header("Content-Type", "image/jpeg")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        self._json({"ok": False, "error": "unknown command"}, 400)


class Stream(Stage):
    """Port 8081 plays the ESP32-CAM: /stream here, everything else (light, capture) like port 8080."""

    def do_GET(self):
        if not self.path.startswith("/stream"):
            return super().do_GET()
        self.send_response(200)
        self.send_header("Content-Type", "multipart/x-mixed-replace;boundary=frame")
        self.end_headers()
        try:
            while True:
                f = jpeg()
                self.wfile.write(b"--frame\r\nContent-Type: image/jpeg\r\nContent-Length: "
                                 + str(len(f)).encode() + b"\r\n\r\n" + f + b"\r\n")
                time.sleep(1 / 15)
        except (BrokenPipeError, ConnectionResetError):
            pass


if __name__ == "__main__":
    threading.Thread(target=ThreadingHTTPServer(("127.0.0.1", 8081), Stream).serve_forever, daemon=True).start()
    print("mock stage  http://127.0.0.1:8080   mock camera http://127.0.0.1:8081/stream")
    ThreadingHTTPServer(("127.0.0.1", 8080), Stage).serve_forever()
