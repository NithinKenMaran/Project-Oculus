// ============================================================================
//  Oculus ESP32-CAM  -  user settings. Edit these, then flash.
// ============================================================================
#pragma once

// ---- WiFi: the network the laptop is on (phone hotspot works well) ---------
#define WIFI_SSID        "YOUR_WIFI_NAME"
#define WIFI_PASS        "YOUR_WIFI_PASSWORD"
#define WIFI_TIMEOUT_MS  15000          // give up on WIFI_SSID after this long

// ---- Fallback access point (started if WIFI_SSID cannot be joined) ---------
// The stage ESP32 also tries to join this AP, so laptop + CAM + stage can run
// with no router at all. CAM IP in this mode is always 192.168.4.1
#define AP_SSID          "Oculus-CAM"
#define AP_PASS          "oculus2026"   // must be 8+ characters

// ---- Network names ---------------------------------------------------------
#define MDNS_NAME        "oculus-cam"   // -> http://oculus-cam.local
#define WEB_PORT         80             // /, /capture, /status, /light, /control
#define STREAM_PORT      81             // /stream  (MJPEG)
#define STREAM_PORT_2    82             // second /stream, so two apps can watch at once

// ---- Camera defaults (change at runtime with /control) ---------------------
// FRAMESIZE_QVGA (320x240), FRAMESIZE_VGA (640x480), FRAMESIZE_SVGA (800x600),
// FRAMESIZE_XGA (1024x768), FRAMESIZE_UXGA (1600x1200)
#define DEFAULT_FRAMESIZE FRAMESIZE_VGA
#define DEFAULT_QUALITY   12            // 4 (best) .. 63 (worst) JPEG quality
#define DEFAULT_VFLIP     0
#define DEFAULT_HMIRROR   0

// ---- Flash LED (GPIO 4) used as microscope illumination -------------------
#define LIGHT_DEFAULT     0             // 0..255 at boot
