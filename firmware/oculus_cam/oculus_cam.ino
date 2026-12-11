// ============================================================================
//  Project Oculus - ESP32-CAM firmware (AI-Thinker board, OV2640)
//
//  Port 80 : GET /            tiny test page (live view + light slider)
//            GET /capture     one JPEG still
//            GET /status      JSON status
//            GET /light?level=0..255          flash-LED brightness
//            GET /control?var=<name>&val=<int> camera sensor settings
//  Port 81 : GET /stream      MJPEG stream (multipart/x-mixed-replace)
//  Port 82 : GET /stream      second, independent MJPEG stream
//  Serial  : 115200 baud, lines "STATUS" and "LIGHT <0..255>"
//
//  Every HTTP response carries  Access-Control-Allow-Origin: *
//  Settings live in config.h. Full API in ../README.md
// ============================================================================
#include <Arduino.h>
#include <WiFi.h>
#include <ESPmDNS.h>
#include "esp_camera.h"
#include "esp_http_server.h"
#include "soc/soc.h"
#include "soc/rtc_cntl_reg.h"
#include "config.h"
#include "camera_pins.h"

#define FW_VERSION "oculus-cam 1.0"

static httpd_handle_t g_webHttpd     = NULL;   // port WEB_PORT
static httpd_handle_t g_streamHttpd  = NULL;   // port STREAM_PORT
static httpd_handle_t g_streamHttpd2 = NULL;   // port STREAM_PORT_2
static int            g_lightLevel   = 0;      // 0..255, current flash LED PWM
static bool           g_apMode       = false;  // true if running our own AP
static volatile int   g_streamClients = 0;     // active /stream connections

// ---------------------------------------------------------------------------
//  Flash LED (illumination)
// ---------------------------------------------------------------------------
#define LIGHT_PWM_FREQ 5000
#define LIGHT_PWM_BITS 8
#if ESP_ARDUINO_VERSION_MAJOR < 3
#define LIGHT_PWM_CH 7      // LEDC channel 7 (timer 3); camera XCLK uses channel 0 / timer 0
#endif

static void lightInit() {
#if ESP_ARDUINO_VERSION_MAJOR >= 3
  ledcAttach(FLASH_LED_GPIO, LIGHT_PWM_FREQ, LIGHT_PWM_BITS);
#else
  ledcSetup(LIGHT_PWM_CH, LIGHT_PWM_FREQ, LIGHT_PWM_BITS);
  ledcAttachPin(FLASH_LED_GPIO, LIGHT_PWM_CH);
#endif
}

static void setLight(int level) {
  if (level < 0) level = 0;
  if (level > 255) level = 255;
  g_lightLevel = level;
#if ESP_ARDUINO_VERSION_MAJOR >= 3
  ledcWrite(FLASH_LED_GPIO, level);
#else
  ledcWrite(LIGHT_PWM_CH, level);
#endif
}

// ---------------------------------------------------------------------------
//  Camera
// ---------------------------------------------------------------------------
static bool cameraInit() {
  camera_config_t c = {};
  c.ledc_channel = LEDC_CHANNEL_0;
  c.ledc_timer   = LEDC_TIMER_0;
  c.pin_d0 = Y2_GPIO_NUM;  c.pin_d1 = Y3_GPIO_NUM;  c.pin_d2 = Y4_GPIO_NUM;
  c.pin_d3 = Y5_GPIO_NUM;  c.pin_d4 = Y6_GPIO_NUM;  c.pin_d5 = Y7_GPIO_NUM;
  c.pin_d6 = Y8_GPIO_NUM;  c.pin_d7 = Y9_GPIO_NUM;
  c.pin_xclk  = XCLK_GPIO_NUM;
  c.pin_pclk  = PCLK_GPIO_NUM;
  c.pin_vsync = VSYNC_GPIO_NUM;
  c.pin_href  = HREF_GPIO_NUM;
  c.pin_sccb_sda = SIOD_GPIO_NUM;
  c.pin_sccb_scl = SIOC_GPIO_NUM;
  c.pin_pwdn  = PWDN_GPIO_NUM;
  c.pin_reset = RESET_GPIO_NUM;
  c.xclk_freq_hz = 20000000;
  c.pixel_format = PIXFORMAT_JPEG;
  c.grab_mode    = CAMERA_GRAB_LATEST;   // always serve the newest frame

  if (psramFound()) {
    c.frame_size   = FRAMESIZE_UXGA;     // allocate for the largest size...
    c.jpeg_quality = DEFAULT_QUALITY;
    c.fb_count     = 2;
    c.fb_location  = CAMERA_FB_IN_PSRAM;
  } else {
    c.frame_size   = FRAMESIZE_QVGA;
    c.jpeg_quality = 15;
    c.fb_count     = 1;
    c.fb_location  = CAMERA_FB_IN_DRAM;
  }

  esp_err_t err = esp_camera_init(&c);
  if (err != ESP_OK) {
    Serial.printf("[cam] init failed 0x%x - check ribbon cable / power\n", err);
    return false;
  }
  sensor_t *s = esp_camera_sensor_get();
  if (psramFound()) s->set_framesize(s, DEFAULT_FRAMESIZE);  // ...then drop to default
  s->set_vflip(s, DEFAULT_VFLIP);
  s->set_hmirror(s, DEFAULT_HMIRROR);
  return true;
}

// ---------------------------------------------------------------------------
//  HTTP helpers
// ---------------------------------------------------------------------------
static void addCors(httpd_req_t *req) {
  httpd_resp_set_hdr(req, "Access-Control-Allow-Origin", "*");
  httpd_resp_set_hdr(req, "Cache-Control", "no-store");
}

static esp_err_t sendJson(httpd_req_t *req, const String &json, const char *status = "200 OK") {
  addCors(req);
  httpd_resp_set_status(req, status);
  httpd_resp_set_type(req, "application/json");
  return httpd_resp_send(req, json.c_str(), json.length());
}

// Read one query parameter into out (max outLen). Returns true if present.
static bool queryParam(httpd_req_t *req, const char *key, char *out, size_t outLen) {
  size_t qlen = httpd_req_get_url_query_len(req) + 1;
  if (qlen <= 1 || qlen > 256) return false;
  char buf[256];
  if (httpd_req_get_url_query_str(req, buf, qlen) != ESP_OK) return false;
  return httpd_query_key_value(buf, key, out, outLen) == ESP_OK;
}

static String ipString() {
  return g_apMode ? WiFi.softAPIP().toString() : WiFi.localIP().toString();
}

static String statusJson() {
  sensor_t *s = esp_camera_sensor_get();
  String ip = ipString();
  String j = "{\"ok\":true";
  j += ",\"device\":\"oculus-cam\",\"fw\":\"" FW_VERSION "\"";
  j += ",\"ip\":\"" + ip + "\"";
  j += ",\"mode\":\"" + String(g_apMode ? "ap" : "sta") + "\"";
  j += ",\"rssi\":" + String(g_apMode ? 0 : WiFi.RSSI());
  j += ",\"light\":" + String(g_lightLevel);
  j += ",\"framesize\":" + String(s ? (int)s->status.framesize : -1);
  j += ",\"quality\":" + String(s ? (int)s->status.quality : -1);
  j += ",\"vflip\":" + String(s ? (int)s->status.vflip : 0);
  j += ",\"hmirror\":" + String(s ? (int)s->status.hmirror : 0);
  j += ",\"stream_clients\":" + String((int)g_streamClients);
  j += ",\"psram\":" + String(psramFound() ? "true" : "false");
  j += ",\"uptime_ms\":" + String(millis());
  j += ",\"stream_url\":\"http://" + ip + ":" + String(STREAM_PORT) + "/stream\"";
  j += ",\"stream_url_2\":\"http://" + ip + ":" + String(STREAM_PORT_2) + "/stream\"";
  j += ",\"capture_url\":\"http://" + ip + "/capture\"}";
  return j;
}

// ---------------------------------------------------------------------------
//  Handlers
// ---------------------------------------------------------------------------
static esp_err_t captureHandler(httpd_req_t *req) {
  camera_fb_t *fb = esp_camera_fb_get();
  if (!fb) {
    return sendJson(req, "{\"ok\":false,\"error\":\"camera capture failed\"}", "500 Internal Server Error");
  }
  addCors(req);
  httpd_resp_set_type(req, "image/jpeg");
  httpd_resp_set_hdr(req, "Content-Disposition", "inline; filename=capture.jpg");
  esp_err_t res;
  if (fb->format == PIXFORMAT_JPEG) {
    res = httpd_resp_send(req, (const char *)fb->buf, fb->len);
  } else {
    uint8_t *jpg = NULL; size_t jpgLen = 0;
    bool ok = frame2jpg(fb, 80, &jpg, &jpgLen);
    res = ok ? httpd_resp_send(req, (const char *)jpg, jpgLen) : ESP_FAIL;
    if (jpg) free(jpg);
  }
  esp_camera_fb_return(fb);
  return res;
}

#define PART_BOUNDARY "oculusframeboundary"
static const char *STREAM_CONTENT_TYPE = "multipart/x-mixed-replace;boundary=" PART_BOUNDARY;
static const char *STREAM_BOUNDARY     = "\r\n--" PART_BOUNDARY "\r\n";
static const char *STREAM_PART         = "Content-Type: image/jpeg\r\nContent-Length: %u\r\n\r\n";

static esp_err_t streamHandler(httpd_req_t *req) {
  addCors(req);
  esp_err_t res = httpd_resp_set_type(req, STREAM_CONTENT_TYPE);
  if (res != ESP_OK) return res;
  httpd_resp_set_hdr(req, "X-Framerate", "auto");
  g_streamClients++;
  char partHdr[64];
  while (true) {
    camera_fb_t *fb = esp_camera_fb_get();
    if (!fb) { res = ESP_FAIL; break; }
    uint8_t *jpg = fb->buf; size_t jpgLen = fb->len; bool converted = false;
    if (fb->format != PIXFORMAT_JPEG) {
      converted = frame2jpg(fb, 80, &jpg, &jpgLen);
      if (!converted) { esp_camera_fb_return(fb); res = ESP_FAIL; break; }
    }
    res = httpd_resp_send_chunk(req, STREAM_BOUNDARY, strlen(STREAM_BOUNDARY));
    if (res == ESP_OK) {
      size_t hl = snprintf(partHdr, sizeof(partHdr), STREAM_PART, (unsigned)jpgLen);
      res = httpd_resp_send_chunk(req, partHdr, hl);
    }
    if (res == ESP_OK) res = httpd_resp_send_chunk(req, (const char *)jpg, jpgLen);
    if (converted) free(jpg);
    esp_camera_fb_return(fb);
    if (res != ESP_OK) break;      // client went away
  }
  g_streamClients--;
  return res;
}

static esp_err_t statusHandler(httpd_req_t *req) { return sendJson(req, statusJson()); }

static esp_err_t lightHandler(httpd_req_t *req) {
  char v[8];
  if (!queryParam(req, "level", v, sizeof(v))) {
    return sendJson(req, "{\"ok\":false,\"error\":\"missing level (0..255)\"}", "400 Bad Request");
  }
  setLight(atoi(v));
  return sendJson(req, "{\"ok\":true,\"light\":" + String(g_lightLevel) + "}");
}

// /control?var=<name>&val=<int>
//   framesize (0..13, see README), quality (4..63), brightness/contrast/saturation (-2..2),
//   vflip/hmirror (0/1), awb/aec/agc (0/1), ae_level (-2..2), special_effect (0..6)
static esp_err_t controlHandler(httpd_req_t *req) {
  char var[24], val[12];
  if (!queryParam(req, "var", var, sizeof(var)) || !queryParam(req, "val", val, sizeof(val))) {
    return sendJson(req, "{\"ok\":false,\"error\":\"need var and val\"}", "400 Bad Request");
  }
  int v = atoi(val);
  sensor_t *s = esp_camera_sensor_get();
  int r = -1;
  if      (!strcmp(var, "framesize"))      r = s->set_framesize(s, (framesize_t)v);
  else if (!strcmp(var, "quality"))        r = s->set_quality(s, v);
  else if (!strcmp(var, "brightness"))     r = s->set_brightness(s, v);
  else if (!strcmp(var, "contrast"))       r = s->set_contrast(s, v);
  else if (!strcmp(var, "saturation"))     r = s->set_saturation(s, v);
  else if (!strcmp(var, "vflip"))          r = s->set_vflip(s, v);
  else if (!strcmp(var, "hmirror"))        r = s->set_hmirror(s, v);
  else if (!strcmp(var, "awb"))            r = s->set_whitebal(s, v);
  else if (!strcmp(var, "aec"))            r = s->set_exposure_ctrl(s, v);
  else if (!strcmp(var, "agc"))            r = s->set_gain_ctrl(s, v);
  else if (!strcmp(var, "ae_level"))       r = s->set_ae_level(s, v);
  else if (!strcmp(var, "special_effect")) r = s->set_special_effect(s, v);
  else if (!strcmp(var, "light"))          { setLight(v); r = 0; }
  else return sendJson(req, "{\"ok\":false,\"error\":\"unknown var\"}", "400 Bad Request");
  if (r != 0) return sendJson(req, "{\"ok\":false,\"error\":\"sensor rejected value\"}", "400 Bad Request");
  return sendJson(req, "{\"ok\":true,\"var\":\"" + String(var) + "\",\"val\":" + String(v) + "}");
}

static esp_err_t indexHandler(httpd_req_t *req) {
  String ip = ipString();
  String h =
    "<!doctype html><html><head><meta name=viewport content='width=device-width'>"
    "<title>Oculus CAM</title><style>body{font-family:sans-serif;background:#111;color:#eee;text-align:center}"
    "img{max-width:100%;border:1px solid #444}a{color:#7cf}</style></head><body>"
    "<h2>Oculus ESP32-CAM</h2><img src='http://" + ip + ":" + String(STREAM_PORT) + "/stream'><p>"
    "Light <input type=range min=0 max=255 value=" + String(g_lightLevel) +
    " onchange=\"fetch('/light?level='+this.value)\"> &nbsp; "
    "<a href='/capture' target=_blank>Capture still</a> &nbsp; <a href='/status'>Status JSON</a></p>"
    "</body></html>";
  addCors(req);
  httpd_resp_set_type(req, "text/html");
  return httpd_resp_send(req, h.c_str(), h.length());
}

static void startServers() {
  httpd_config_t cfg = HTTPD_DEFAULT_CONFIG();
  cfg.server_port = WEB_PORT;
  cfg.ctrl_port   = 32768;
  cfg.max_uri_handlers = 8;
  httpd_uri_t uris[] = {
    {"/",        HTTP_GET, indexHandler,   NULL},
    {"/capture", HTTP_GET, captureHandler, NULL},
    {"/status",  HTTP_GET, statusHandler,  NULL},
    {"/light",   HTTP_GET, lightHandler,   NULL},
    {"/control", HTTP_GET, controlHandler, NULL},
  };
  if (httpd_start(&g_webHttpd, &cfg) == ESP_OK) {
    for (auto &u : uris) httpd_register_uri_handler(g_webHttpd, &u);
  }

  httpd_uri_t streamUri = {"/stream", HTTP_GET, streamHandler, NULL};
  // Each httpd instance has its own task, so two viewers can stream in parallel.
  cfg.server_port = STREAM_PORT;   cfg.ctrl_port = 32769;
  if (httpd_start(&g_streamHttpd, &cfg) == ESP_OK)  httpd_register_uri_handler(g_streamHttpd, &streamUri);
  cfg.server_port = STREAM_PORT_2; cfg.ctrl_port = 32770;
  if (httpd_start(&g_streamHttpd2, &cfg) == ESP_OK) httpd_register_uri_handler(g_streamHttpd2, &streamUri);
}

// ---------------------------------------------------------------------------
//  WiFi
// ---------------------------------------------------------------------------
static void wifiStart() {
  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);              // lower latency for streaming
  WiFi.setHostname(MDNS_NAME);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  Serial.printf("[wifi] joining \"%s\"", WIFI_SSID);
  uint32_t t0 = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - t0 < WIFI_TIMEOUT_MS) {
    delay(300); Serial.print('.');
  }
  Serial.println();
  if (WiFi.status() == WL_CONNECTED) {
    g_apMode = false;
    Serial.printf("[wifi] connected, IP %s\n", WiFi.localIP().toString().c_str());
  } else {
    WiFi.disconnect(true);
    WiFi.mode(WIFI_AP);
    WiFi.softAP(AP_SSID, AP_PASS);
    g_apMode = true;
    Serial.printf("[wifi] could not join; started AP \"%s\" (pass \"%s\"), IP %s\n",
                  AP_SSID, AP_PASS, WiFi.softAPIP().toString().c_str());
  }
  if (MDNS.begin(MDNS_NAME)) {
    MDNS.addService("http", "tcp", WEB_PORT);
    Serial.printf("[mdns] http://%s.local\n", MDNS_NAME);
  }
}

// ---------------------------------------------------------------------------
//  Serial commands:  STATUS | LIGHT <0..255>
// ---------------------------------------------------------------------------
static void handleSerial() {
  static String line;
  while (Serial.available()) {
    char ch = Serial.read();
    if (ch == '\r') continue;
    if (ch != '\n') { if (line.length() < 64) line += ch; continue; }
    line.trim(); line.toUpperCase();
    if (line == "STATUS") Serial.println(statusJson());
    else if (line.startsWith("LIGHT ")) { setLight(line.substring(6).toInt());
      Serial.println("{\"ok\":true,\"light\":" + String(g_lightLevel) + "}"); }
    else if (line.length()) Serial.println("{\"ok\":false,\"error\":\"commands: STATUS, LIGHT <0..255>\"}");
    line = "";
  }
}

void setup() {
  WRITE_PERI_REG(RTC_CNTL_BROWN_OUT_REG, 0);   // ESP32-CAM browns out on WiFi start with weak USB power
  Serial.begin(115200);
  Serial.println("\n[oculus] " FW_VERSION);
  pinMode(RED_LED_GPIO, OUTPUT);
  digitalWrite(RED_LED_GPIO, HIGH);            // off (active low)

  if (!cameraInit()) {
    // Blink the red LED forever so the failure is visible without a serial monitor.
    while (true) { digitalWrite(RED_LED_GPIO, !digitalRead(RED_LED_GPIO)); delay(200); }
  }
  lightInit();
  setLight(LIGHT_DEFAULT);
  wifiStart();
  startServers();
  digitalWrite(RED_LED_GPIO, LOW);             // solid red = ready
  Serial.printf("[ready] stream  http://%s:%d/stream\n", ipString().c_str(), STREAM_PORT);
  Serial.printf("[ready] capture http://%s/capture\n", ipString().c_str());
}

void loop() {
  handleSerial();
  // If we lose the router, try to come back (station mode only).
  static uint32_t lastCheck = 0;
  if (!g_apMode && millis() - lastCheck > 10000) {
    lastCheck = millis();
    if (WiFi.status() != WL_CONNECTED) { Serial.println("[wifi] lost, reconnecting"); WiFi.reconnect(); }
  }
  delay(10);
}
