# Project Oculus firmware

There are two boards, and each one runs its own sketch.

| Folder | Board | Job |
|---|---|---|
| `oculus_cam/` | AI-Thinker **ESP32-CAM** (OV2640) | Serves the live MJPEG video, still JPEG captures, and the illumination LED |
| `oculus_stage/` | Plain **ESP32 DevKit** (the board you also use to flash the CAM) | Drives 4 servos: X stage, Y stage, Z focus, and the lens turret |

The laptop apps talk to both boards over WiFi using HTTP GET requests. The stage board also takes the same commands over USB serial, so the controller GUI still works if WiFi misbehaves on demo day.

Both sketches compile without warnings on **Arduino-ESP32 core 2.0.17**. They are also written to build on core 3.x.

```
   Laptop (controller GUI + web app)
      |  WiFi (phone hotspot / router)          USB serial (optional)
      +-------------------+--------------------------+
      |                   |                          |
 ESP32-CAM          ESP32 DevKit  <------------------+
 oculus-cam.local   oculus-stage.local
 :80  /capture      :80  /set /move /jog /stop /lens /status ...
 :81  /stream             |
 :82  /stream (2nd)       +-- GPIO32 -> X servo    (Futaba S3003)
 GPIO4 flash LED          +-- GPIO33 -> Y servo    (Futaba S3003)
                          +-- GPIO25 -> Z servo    (Futaba S3003)
                          +-- GPIO26 -> Lens servo (SG90)
```

---

## 1. Wiring

### Stage servos (ESP32 DevKit)

| Servo wire | Connect to |
|---|---|
| Orange / yellow / white (signal) | GPIO pin from the table below |
| Red (+) | **External 5–6 V supply, +** (3 A or more) |
| Brown / black (−) | External supply − **and** an ESP32 GND pin (the grounds must be shared) |

| Axis name in the API | Servo | GPIO | Constant in `config.h` |
|---|---|---|---|
| `x` | Futaba S3003 | 32 | `PIN_X` |
| `y` | Futaba S3003 | 33 | `PIN_Y` |
| `z` | Futaba S3003 | 25 | `PIN_Z` |
| `lens` | SG90 | 26 | `PIN_LENS` |

> Do not power the servos from the ESP32's 5V/VIN pin. One S3003 can pull around 1 A when it stalls, so three of them will reset the ESP32 or brown out the laptop's USB port. A 5 V 3 A adapter, a 4×AA pack, or a USB power bank with a cut cable all work.

> At power-up each servo jumps straight to its **home angle** (`X_HOME`, `Y_HOME`, `Z_HOME` = 90°, `LENS_HOME` = 0°). Power the board on once *before* you attach the gears. Then fit the pinions with the stage centred and the turret on lens 0.

### ESP32-CAM

It needs a **5 V** supply of 500 mA or more on the `5V` and `GND` pins. The firmware uses the on-board white flash LED (GPIO4) as the microscope light. The small red LED on the back stays **solid when the board is ready** and **blinks fast if the camera failed** (usually a loose ribbon cable).

---

## 2. Arduino IDE setup (do once)

1. Open Arduino IDE 2.x and go to **File → Preferences → Additional boards manager URLs**. Add:
   `https://espressif.github.io/arduino-esp32/package_esp32_index.json`
2. Open **Tools → Board → Boards Manager**, search for **esp32** (by Espressif Systems), and install it. Version 2.0.17 is the tested one; 3.x should also work.
3. Mac only: if no serial port appears for the DevKit, install the CP210x or CH340 USB driver, depending on which chip is on the board.

No extra libraries are needed. Everything the sketches use (`esp_camera`, `WiFi`, `WebServer`, `ESPmDNS`, `HTTPClient`) comes with the ESP32 core.

---

## 3. Configure

Edit these files before you flash:

- `oculus_cam/config.h`: set `WIFI_SSID` and `WIFI_PASS`.
- `oculus_stage/config.h`: set the same `WIFI_SSID` and `WIFI_PASS`.

Use the network the laptop will be on. A phone hotspot is the safest choice at the venue, because college WiFi often blocks device-to-device traffic. Hotspots must be **2.4 GHz**, because the ESP32 cannot join 5 GHz.

What happens when WiFi is not available:

- **CAM**: if it can't join `WIFI_SSID` within 15 s, it creates its own network `Oculus-CAM` (password `oculus2026`). The CAM's IP is then `192.168.4.1`.
- **Stage**: it tries `WIFI_SSID`, then joins `Oculus-CAM`, and if both fail it creates `Oculus-Stage`. That means the laptop can join `Oculus-CAM` and reach **both** boards with no router at all.

---

## 4. Flashing

Flash the CAM **first**, using the DevKit as a USB-serial adapter. Then flash the DevKit with its own stage firmware.

### 4a. ESP32-CAM, using the ESP32 DevKit as the programmer

The ESP32-CAM has no USB port. Holding the DevKit's own chip in reset leaves its USB-serial chip free to talk to the CAM.

| DevKit pin | → | ESP32-CAM pin |
|---|---|---|
| `EN` | → | DevKit `GND` (jumper on the DevKit itself, holds its chip in reset) |
| `TX0` (GPIO1) | → | `U0T` (GPIO1), **TX to TX** |
| `RX0` (GPIO3) | → | `U0R` (GPIO3), **RX to RX** |
| `5V` / `VIN` | → | `5V` |
| `GND` | → | `GND` |
| | | CAM `IO0` → CAM `GND` (puts it in flash mode) |

TX goes to TX here on purpose. With the DevKit chip held in reset, its `TX0` and `RX0` pins carry the USB chip's lines straight through, already crossed.

1. Wire everything as in the table, plug the DevKit into the laptop, then press the CAM's `RST` button (on the underside).
2. Open `oculus_cam/oculus_cam.ino`.
3. Set **Tools → Board → AI Thinker ESP32-CAM**, **Tools → Port →** the DevKit's port, and **Upload Speed** 115200. If uploads fail, drop it to 57600.
4. Click **Upload**. If the IDE gets stuck on `Connecting....`, press the CAM's `RST` once.
5. When it says "Hard resetting", **remove the `IO0`–`GND` wire** and press `RST` again.
6. Open the Serial Monitor at **115200**. It shows lines like these:
   ```
   [wifi] connected, IP 192.168.43.57
   [ready] stream  http://192.168.43.57:81/stream
   ```
   Open `http://<that IP>/` in a browser to check the live view.

If you have an **ESP32-CAM-MB** (the little USB daughterboard), plug the CAM into it and skip all of the wiring above.

### 4b. ESP32 DevKit (stage firmware)

1. **Remove the `EN`–`GND` jumper** and disconnect the CAM.
2. Open `oculus_stage/oculus_stage.ino`.
3. Set **Tools → Board → ESP32 Dev Module** and **Port →** the DevKit's port.
4. Click **Upload**. If it hangs on `Connecting....`, hold the DevKit's `BOOT` button until the upload starts.
5. Open the Serial Monitor at 115200 with line ending set to **Newline**. Type `HELP` and then `STATUS`.

You can reflash the CAM later by putting the `EN`–`GND` jumper back. The stage firmware on the DevKit is not touched by that.

---

## 5. ESP32-CAM API (`oculus-cam.local`)

Every response includes `Access-Control-Allow-Origin: *` and `Cache-Control: no-store`, so browser apps can draw `/capture` onto a canvas.

| Method & path | Query params (name: type) | Returns |
|---|---|---|
| `GET /` (port 80) | none | Test page with the live view and a light slider |
| `GET /capture` (port 80) | none | One JPEG image (`image/jpeg`) |
| `GET /stream` (**port 81**) | none | MJPEG stream (`multipart/x-mixed-replace`). Usable directly as `<img src>` |
| `GET /stream` (**port 82**) | none | Second, independent stream, so the web app and the GUI can both watch. Each one gets roughly half the frame rate |
| `GET /status` (port 80) | none | JSON, see below |
| `GET /light` (port 80) | `level`: int 0–255 | `{"ok":true,"light":int}` |
| `GET /control` (port 80) | `var`: string, `val`: int | `{"ok":true,"var":string,"val":int}` |

`/status` JSON keys:

| Key | Type | Meaning |
|---|---|---|
| `ok` | bool | always `true` |
| `device` | string | `"oculus-cam"` |
| `fw` | string | firmware version |
| `ip` | string | the board's IP |
| `mode` | string | `"sta"` (joined WiFi) or `"ap"` (own network) |
| `rssi` | int | WiFi signal in dBm (0 in AP mode) |
| `light` | int | current LED level, 0–255 |
| `framesize` | int | current resolution code (table below) |
| `quality` | int | JPEG quality, 4 (best) to 63 |
| `vflip`, `hmirror` | int | 0 or 1 |
| `stream_clients` | int | number of open `/stream` connections |
| `psram` | bool | whether PSRAM was found (`false` caps the resolution at QVGA) |
| `uptime_ms` | int | milliseconds since boot |
| `stream_url`, `stream_url_2`, `capture_url` | string | full URLs |

`/control` values for `var`:

| `var` | `val` range | Notes |
|---|---|---|
| `framesize` | int | 5 = QVGA 320×240, **8 = VGA 640×480 (default)**, 9 = SVGA 800×600, 10 = XGA 1024×768, 12 = SXGA 1280×1024, 13 = UXGA 1600×1200 |
| `quality` | 4–63 | lower = better and larger |
| `brightness`, `contrast`, `saturation`, `ae_level` | −2 to 2 | |
| `vflip`, `hmirror`, `awb`, `aec`, `agc` | 0 or 1 | |
| `special_effect` | 0–6 | 0 none, 2 grayscale |
| `light` | 0–255 | same as `/light` |

The CAM's serial port (115200) accepts `STATUS` and `LIGHT <0..255>`.

---

## 6. Stage API (`oculus-stage.local`, port 80)

**Units:** every angle and every distance is an **integer number of servo degrees**. Speeds are **degrees per second**. The axis names are exactly `x`, `y`, `z` and `lens`. `l`, `t` and `turret` are also accepted for `lens`.

Every reply is one JSON object. Success returns HTTP 200 with `"ok":true`. Bad input returns HTTP 400 with `{"ok":false,"error":"<message>"}`. Every response includes `Access-Control-Allow-Origin: *`.

Moves are **non-blocking**. The reply comes back straight away while the servo sweeps smoothly toward the target. Poll `/status` and wait for `busy` to be `false`.

| HTTP | Serial line | Params (name: type) | What it does |
|---|---|---|---|
| `GET /status` | `STATUS` | none | Full status (see below) |
| `GET /set` | `SET X 90 [speed]` | `axis`: string, `angle`: int, `speed`: int optional | Go to an absolute angle. The angle is clamped to the axis limits |
| `GET /goto` | `GOTO X 90 [speed]` | `axis`, `pos`: int, `speed` optional | Alias of `/set` |
| `GET /move` | `MOVE X -5 [speed]` | `axis`, `delta`: int signed (alias `steps`), `speed` optional | Relative nudge, added to the current target |
| `GET /jog` | `JOG X 1 [speed]` | `axis`, `dir`: int −1, 0 or 1, `speed` optional | Keep moving toward that limit until `/stop`. `dir=0` stops |
| `GET /stop` | `STOP [axis]` | `axis` optional; leave it out or use `all` | Stop where it is |
| `GET /home` | `HOME ALL` / `HOME X` | `axis`: axis name or `all`; leave it out for all | Positional servos go to their home angle. Continuous servos reset the position estimate to 0 |
| `GET /lens` | `LENS 2` | `slot`: int 0…`LENS_SLOT_COUNT−1`, `speed` optional | Rotate the turret to a lens slot |
| `GET /speed` | `SPEED X 30` | `axis`, `value`: int deg/s 1–600 (alias `speed`) | Change the default speed of an axis |
| `GET /release` | `RELEASE [axis]` | `axis` optional | Stop the servo pulses so the servos go limp. Any later move re-engages them |
| `GET /light` | `LIGHT 128` | `level`: int 0–255 | Forwarded to the CAM's `/light`. Lets a serial-only GUI control the light |
| `GET /help` | `HELP` | none | List of commands |

Reply to `/set`, `/move`, `/jog`, `/stop`, `/home` and `/release`:

```json
{"ok":true,"pos":{"x":90,"y":90,"z":90,"lens":0},"busy":true}
```

Here `pos` holds the **current angles** in degrees, all of type int, and `pos.lens` is the lens *angle*.

Reply to `/lens`: `{"ok":true,"slot":int,"angle":int,"pos":{...}}`

Reply to `/status`:

```json
{"ok":true,"device":"oculus-stage","fw":"oculus-stage 1.0","units":"deg",
 "x":90,"y":90,"z":90,"lens":0,"lens_angle":0,"busy":false,
 "pos":{"x":90,"y":90,"z":90,"lens":0},
 "mode":{"x":"pos","y":"pos","z":"pos","lens":"pos"},
 "limits":{"x":[0,180],"y":[0,180],"z":[0,180],"lens":[0,180]},
 "speed":{"x":40,"y":40,"z":20,"lens":60},
 "target":{"x":90,"y":90,"z":90,"lens":0},
 "attached":{"x":true,"y":true,"z":true,"lens":true},
 "lens_slots":[0,60,120,180],
 "net":"sta","ip":"192.168.43.58","uptime_ms":12345}
```

| Key | Type | Meaning |
|---|---|---|
| `x`, `y`, `z` | int | current angle in degrees |
| `lens` | int | **slot index** the turret sits on, or `-1` while moving or between slots |
| `lens_angle` | int | current turret angle in degrees |
| `busy` | bool | `true` while any axis is moving |
| `pos` | object of int | current angles of all four axes. `pos.lens` is an angle, not a slot |
| `mode` | object of string | `"pos"` (180° servo) or `"cont"` (360° servo) |
| `limits` | object of `[int,int]` | allowed `[min,max]` angle per axis |
| `speed` | object of int | default deg/s per axis |
| `target` | object of int | angle each axis is heading to |
| `attached` | object of bool | `false` after `/release` or an idle release |
| `lens_slots` | array of int | turret angle of each slot |
| `net` | string | `"sta"`, `"cam-ap"` or `"ap"` |
| `ip` | string | the board's IP |
| `uptime_ms` | int | milliseconds since boot |

Serial details: 115200 baud, newline-terminated, case-insensitive. Each command gets exactly **one JSON line** back. The board also prints a few `[wifi] ...` log lines at boot; ignore any line that does not start with `{`.

Quick test from a terminal:

```bash
curl "http://oculus-stage.local/move?axis=x&delta=10"
curl "http://oculus-stage.local/lens?slot=1"
curl "http://oculus-stage.local/status"
```

---

## 7. Calibrating on the real build

1. Before fitting the gears, flash the stage board and power it. Every servo goes to its home angle.
2. Fit the pinions with the X/Y stage centred, the camera at mid-height, and lens 0 under the camera hole.
3. Use `SET X <angle>` (or the GUI) to find the furthest safe angle in each direction. Write those angles into `X_MIN` / `X_MAX` (and the Y and Z equivalents) in `config.h`, then reflash.
4. Turret: use `SET LENS <angle>` to find the angle where each lens lines up with the camera hole, and write the angles into `LENS_SLOT_ANGLES`. If the turret has a different number of lenses, change `LENS_SLOT_COUNT` to match.
5. If "+" moves an axis the wrong way, set its `*_INVERT` to 1.
6. If a servo buzzes at either end of its travel, narrow `S3003_MIN_US` / `S3003_MAX_US` (or the SG90 equivalents) a little.

**Travel note:** a positional servo turns at most about 180°, so an axis travels about π × the pinion's pitch diameter. For example, a 20 mm pinion gives about 31 mm, which is plenty for scanning a slide.

**If a servo is the 360° continuous kind:** set its `MODE_*` to `SERVO_CONTINUOUS`. Next, adjust `CONT_STOP_US` until the servo stays still at rest. Then set `CONT_DEG_PER_SEC` from a timed spin. Position for that axis becomes an estimate, and `/jog` + `/stop` is the most natural way to drive it.

---

## 8. Troubleshooting

| Symptom | Fix |
|---|---|
| CAM red LED blinks fast | Camera init failed. Reseat the ribbon cable (latch up, insert, latch down) and power-cycle |
| CAM keeps rebooting, `Brownout` in the log | Weak 5 V supply. Use a 5 V 1 A+ source, not the 3.3 V pin |
| `oculus-cam.local` doesn't resolve (Windows) | Use the IP printed on serial or shown in `/status`. Installing Bonjour Print Services also fixes `.local` |
| Laptop can't reach either board but both are on WiFi | The network isolates clients (common on college WiFi). Use a phone hotspot or the `Oculus-CAM` fallback network |
| Stage jerks or the ESP32 resets when servos move | Servos are powered from the ESP32. Give them their own supply and share GND |
| Web app on **Vercel** (https) can't show the feed | Browsers block `http://` content on `https://` pages (mixed content). Run the web app locally over http for the live feed, or use the screenshots or recordings it captured |
| Upload stuck on `Connecting....` | CAM: check `IO0`→`GND`, then press `RST`. DevKit: hold `BOOT` |
