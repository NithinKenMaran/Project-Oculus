// ============================================================================
//  Oculus stage controller (plain ESP32 DevKit)  -  user settings
//  Drives 4 hobby servos: X stage, Y stage, Z (camera focus), lens turret.
// ============================================================================
#pragma once

// ---- WiFi -------------------------------------------------------------------
// 1) joins WIFI_SSID (same network as the laptop and the ESP32-CAM)
// 2) if that fails, joins the ESP32-CAM's fallback AP (CAM_AP_SSID)
// 3) if that fails too, starts its own AP "Oculus-Stage" (IP 192.168.4.1)
// USB serial always works regardless of WiFi.
#define WIFI_SSID        "YOUR_WIFI_NAME"
#define WIFI_PASS        "YOUR_WIFI_PASSWORD"
#define WIFI_TIMEOUT_MS  12000
#define CAM_AP_SSID      "Oculus-CAM"      // must match AP_SSID in oculus_cam/config.h
#define CAM_AP_PASS      "oculus2026"
#define OWN_AP_SSID      "Oculus-Stage"
#define OWN_AP_PASS      "oculus2026"
#define MDNS_NAME        "oculus-stage"    // -> http://oculus-stage.local
#define HTTP_PORT        80

// The stage forwards LIGHT / /light to the camera so a serial-only GUI can
// still dim the illumination. mDNS name of the CAM without ".local", or an IP.
#define CAM_HOST         "oculus-cam"

// ---- Servo pins (ESP32 DevKit GPIO numbers) --------------------------------
// Chosen because they do not glitch at boot and are not strapping pins.
#define PIN_X     32
#define PIN_Y     33
#define PIN_Z     25
#define PIN_LENS  26

// ---- Servo kind per axis ----------------------------------------------------
// SERVO_POSITIONAL : normal 180 deg servo (Futaba S3003, SG90). Absolute angle.
// SERVO_CONTINUOUS : 360 deg "continuous rotation" servo. Speed control only;
//                    position is estimated from run time (CONT_DEG_PER_SEC).
#define MODE_X     SERVO_POSITIONAL
#define MODE_Y     SERVO_POSITIONAL
#define MODE_Z     SERVO_POSITIONAL
#define MODE_LENS  SERVO_POSITIONAL

// ---- Travel limits in degrees (positional servos) --------------------------
// Narrow these once the gears are on so a servo never drives a rack into the
// end of the frame. HOME is the boot / "home" angle: mount gears with the
// servo sitting at this angle and the stage centred.
#define X_MIN 0
#define X_MAX 180
#define X_HOME 90
#define Y_MIN 0
#define Y_MAX 180
#define Y_HOME 90
#define Z_MIN 0
#define Z_MAX 180
#define Z_HOME 90
#define LENS_MIN 0
#define LENS_MAX 180
#define LENS_HOME 0

// Flip direction if "+" moves the wrong way (1 = flipped)
#define X_INVERT 0
#define Y_INVERT 0
#define Z_INVERT 0
#define LENS_INVERT 0

// ---- Pulse widths (microseconds) for 0 deg and 180 deg ---------------------
// S3003 and SG90 both like roughly 500..2400 us. If a servo buzzes at an end
// stop, shrink this range a little.
#define S3003_MIN_US 500
#define S3003_MAX_US 2400
#define SG90_MIN_US  500
#define SG90_MAX_US  2400

// ---- Default sweep speed, degrees per second -------------------------------
// Slow = smooth, steady image. GUI can change it per move with &speed=.
#define SPEED_X     40
#define SPEED_Y     40
#define SPEED_Z     20
#define SPEED_LENS  60

// ---- Lens turret slots (angles of the SG90, in degrees) --------------------
// Calibrate: GOTO LENS <angle> until a lens sits under the camera hole, write
// the angle here. LENS_SLOT_COUNT must match the number of entries.
#define LENS_SLOT_COUNT 4
#define LENS_SLOT_ANGLES {0, 60, 120, 180}

// ---- Continuous-rotation servos only ---------------------------------------
#define CONT_STOP_US      1500   // pulse that holds the servo still (trim per servo)
#define CONT_RUN_US       150    // +/- offset from STOP when running (bigger = faster)
#define CONT_DEG_PER_SEC  120    // measured rotation speed at CONT_RUN_US (for position estimate)

// ---- Power saving ------------------------------------------------------------
// Stop sending pulses to an axis this many ms after it stops moving (0 = never).
// Cuts servo hum and current draw; the gears usually hold the stage in place.
// Keep 0 on Z if the camera sags when released.
#define IDLE_RELEASE_MS_X     0
#define IDLE_RELEASE_MS_Y     0
#define IDLE_RELEASE_MS_Z     0
#define IDLE_RELEASE_MS_LENS  1500
