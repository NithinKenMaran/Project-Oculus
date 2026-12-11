# Project Oculus – Stage Controller (Python GUI)

A desktop app (Windows / macOS / Linux) that drives the microscope's servos and shows the ESP32-CAM feed.

![screenshot](screenshot.png)

| Control | Axis | Firmware call |
|---|---|---|
| 8-way pad (tap) | `x`, `y` stage | `/move?axis=x&delta=±N` |
| 8-way pad (hold) | `x`, `y` stage | `/jog?axis=x&dir=±1&speed=S` then `/stop?axis=x` on release |
| ⌂ button | `x`, `y` to home angle | `/home?axis=x`, `/home?axis=y` |
| Up / Down (tap or hold) | `z` focus | `/move` or `/jog` on `z` |
| Angle sliders | absolute `x`, `y`, `z` | `/set?axis=z&angle=A` |
| Slot 1–4 | lens turret (slots are empty for the demo; rename them in `lens_slots` once lenses exist) | `/lens?slot=0..3` |
| Light slider | CAM flash LED | CAM `/light?level=0..255` (serial: `LIGHT n`, the stage forwards it) |
| Home all / Release / STOP | all | `/home?axis=all`, `/release`, `/stop` |
| Snapshot | – | saves the current frame to `snapshots/` with x/y/z/lens in the file name |

All values are **integer degrees** (`int`), speeds are **degrees per second** (`int`). This matches `../firmware/README.md` section 6.

## Run it

**macOS:** double-click `run_mac.command` (first time: right-click → Open).
**Windows:** double-click `run_windows.bat`.
Both create a `.venv` once and install `requirements.txt` (Pillow, pyserial).

Manual:
```bash
pip install -r requirements.txt
python oculus_controller.py --sim                                   # no hardware, fake blood smear
python oculus_controller.py --host http://oculus-stage.local --camera http://oculus-cam.local:82/stream
python oculus_controller.py --serial COM5                           # or /dev/cu.usbserial-XXXX on a Mac
```
The mode / host / port / camera fields at the top of the window do the same thing; **Connect** saves them to `config.json`.

On macOS with the python.org installer, Tk is included. With Homebrew Python run `brew install python-tk` if you get "No module named tkinter".

## Modes

| `mode` | What it talks to |
|---|---|
| `sim` | Built-in simulator. X/Y pan a synthetic blood smear, Z blurs it away from focus (sharp at 110°), the turret buttons zoom only if `lens_slots` are named like `"40x"` (default slot names = no zoom). Use it to rehearse the demo. |
| `wifi` | Stage ESP32 over HTTP (`motion_host`), camera over MJPEG (`camera_stream_url`). |
| `serial` | Stage ESP32 over USB at 115200 baud. The camera still comes over Wi-Fi. |

The GUI uses the CAM's **second stream on port 82**, so the web app can keep port 81.
If `.local` names don't resolve (common on Windows without Bonjour, or on phone hotspots), type the IPs from the serial monitor, e.g. `http://192.168.43.58`.

## Keyboard

| Key | Action |
|---|---|
| Arrow keys | X / Y (tap = one step, hold = keep moving) |
| W / S or PgUp / PgDn | focus up / down |
| Shift + tap | 5× step |
| 1–4 | objective slot |
| H | home all |
| Space | STOP |
| C | snapshot |

## config.json (created on first Connect; see `config.example.json`)

| Key | Type | Meaning |
|---|---|---|
| `mode` | str | `"sim"`, `"wifi"` or `"serial"` |
| `motion_host` | str | stage ESP32 base URL |
| `camera_stream_url` | str | MJPEG URL (default `:82/stream`) |
| `camera_capture_url` | str | still JPEG URL, used if the stream fails |
| `camera_light_url` | str | CAM `/light` endpoint |
| `serial_port` | str | e.g. `COM5`, `/dev/cu.usbserial-0001` |
| `serial_baud` | int | 115200 |
| `axes.<x/y/z>.invert` | bool | flip direction if a button moves the wrong way |
| `axes.<x/y/z>.home` | int | home angle used before the firmware reports limits |
| `axes.<x/y/z>.type` | str | `"pos"` or `"cont"`; overwritten by the firmware's `/status` `mode` |
| `nudge_degrees` | list[int] | tap step choices |
| `jog_speed_dps` | int | default hold speed in °/s |
| `hold_delay_ms` | int | press longer than this counts as a hold (300) |
| `lens_slots` | list[str] | button labels for turret slots 0..N-1 |

Limits (`min`/`max`) and servo type come from the firmware's `/status` once connected, so the sliders always match the board.

## Testing without hardware over the network

`mock_device.py` serves the same HTTP API and an MJPEG stream locally:
```bash
python mock_device.py
python oculus_controller.py --host http://127.0.0.1:8080 --camera http://127.0.0.1:8081/stream
```

## Files

| File | What |
|---|---|
| `oculus_controller.py` | the app (single file) |
| `mock_device.py` | fake stage + camera over HTTP |
| `requirements.txt` | Pillow, pyserial |
| `run_mac.command`, `run_windows.bat` | one-click launchers |
| `config.example.json` | sample settings |
