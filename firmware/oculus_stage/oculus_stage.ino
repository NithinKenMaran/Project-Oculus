// ============================================================================
//  Project Oculus - stage controller firmware (plain ESP32 DevKit)
//
//  Drives 4 hobby servos with smooth, speed-limited sweeps:
//    x    : X stage   (Futaba S3003)
//    y    : Y stage   (Futaba S3003)
//    z    : camera focus up/down (Futaba S3003)
//    lens : lens turret (SG90)
//
//  Same commands over HTTP (port 80) and USB serial (115200, one line each).
//  Every reply is one JSON object. Full API: ../README.md
//  Settings: config.h
// ============================================================================
#include <Arduino.h>
#include <WiFi.h>
#include <WebServer.h>
#include <ESPmDNS.h>
#include <HTTPClient.h>

enum ServoMode { SERVO_POSITIONAL, SERVO_CONTINUOUS };
#include "config.h"

#define FW_VERSION "oculus-stage 1.0"
#define NUM_AXES 4
#define SERVO_HZ 50
#define SERVO_BITS 16
#define SERVO_PERIOD_US 20000
#define UPDATE_MS 10            // motion update interval

struct Axis {
  const char *name;       // "x", "y", "z", "lens"
  uint8_t     pin;        // GPIO
  uint8_t     ledcCh;     // LEDC channel (Arduino core 2.x only)
  ServoMode   mode;
  int         minDeg, maxDeg, homeDeg;
  uint16_t    minUs, maxUs;   // pulse at 0 deg / 180 deg
  bool        invert;
  float       speed;      // deg/s default for this axis
  uint32_t    idleReleaseMs;
  // --- runtime state ---
  float       pos;        // current angle (deg). For continuous: estimated angle
  float       target;     // destination angle (deg)
  float       moveSpeed;  // deg/s of the move in progress
  bool        attached;   // pulses being sent
  uint32_t    lastMoveMs; // millis() when it last moved
};

static Axis axes[NUM_AXES] = {
  {"x",    PIN_X,    0, MODE_X,    X_MIN,    X_MAX,    X_HOME,    S3003_MIN_US, S3003_MAX_US, X_INVERT,    SPEED_X,    IDLE_RELEASE_MS_X},
  {"y",    PIN_Y,    1, MODE_Y,    Y_MIN,    Y_MAX,    Y_HOME,    S3003_MIN_US, S3003_MAX_US, Y_INVERT,    SPEED_Y,    IDLE_RELEASE_MS_Y},
  {"z",    PIN_Z,    2, MODE_Z,    Z_MIN,    Z_MAX,    Z_HOME,    S3003_MIN_US, S3003_MAX_US, Z_INVERT,    SPEED_Z,    IDLE_RELEASE_MS_Z},
  {"lens", PIN_LENS, 3, MODE_LENS, LENS_MIN, LENS_MAX, LENS_HOME, SG90_MIN_US,  SG90_MAX_US,  LENS_INVERT, SPEED_LENS, IDLE_RELEASE_MS_LENS},
};
static const int LENS_SLOTS[LENS_SLOT_COUNT] = LENS_SLOT_ANGLES;
static const int LENS_AXIS = 3;

static WebServer server(HTTP_PORT);
static String    g_netMode = "none";   // "sta", "cam-ap", "ap"
static IPAddress g_camIp;              // resolved CAM address (cached)

// ---------------------------------------------------------------------------
//  Low-level servo output
// ---------------------------------------------------------------------------
static void pwmAttach(Axis &a) {
#if ESP_ARDUINO_VERSION_MAJOR >= 3
  ledcAttach(a.pin, SERVO_HZ, SERVO_BITS);
#else
  ledcSetup(a.ledcCh, SERVO_HZ, SERVO_BITS);
  ledcAttachPin(a.pin, a.ledcCh);
#endif
}

static void pwmWriteUs(Axis &a, uint32_t us) {
  uint32_t duty = (uint32_t)((uint64_t)us * ((1UL << SERVO_BITS) - 1) / SERVO_PERIOD_US);
#if ESP_ARDUINO_VERSION_MAJOR >= 3
  ledcWrite(a.pin, duty);
#else
  ledcWrite(a.ledcCh, duty);
#endif
}

static uint32_t angleToUs(const Axis &a, float deg) {
  if (a.invert) deg = 180.0f - deg;
  return a.minUs + (uint32_t)((a.maxUs - a.minUs) * deg / 180.0f + 0.5f);
}

static void releaseAxis(Axis &a) { pwmWriteUs(a, 0); a.attached = false; }   // 0 us = no pulse, servo goes limp

static bool isMoving(const Axis &a) { return fabsf(a.target - a.pos) > 0.01f; }

static float clampF(float v, float lo, float hi) { return v < lo ? lo : (v > hi ? hi : v); }

// Lower/upper reachable angle for an axis. Continuous servos have no hard limit.
static float axisMin(const Axis &a) { return a.mode == SERVO_POSITIONAL ? a.minDeg : -1e7f; }
static float axisMax(const Axis &a) { return a.mode == SERVO_POSITIONAL ? a.maxDeg :  1e7f; }

static void startMove(Axis &a, float targetDeg, float speed) {
  a.target    = clampF(targetDeg, axisMin(a), axisMax(a));
  a.moveSpeed = speed > 0 ? speed : a.speed;
  a.attached  = true;
  a.lastMoveMs = millis();
}

static void stopAxis(Axis &a) { a.target = a.pos; }

// Called every UPDATE_MS: walk each axis toward its target at moveSpeed.
static void updateMotion(float dt) {
  uint32_t now = millis();
  for (auto &a : axes) {
    if (isMoving(a)) {
      float step = a.moveSpeed * dt;
      float diff = a.target - a.pos;
      a.pos = (fabsf(diff) <= step) ? a.target : a.pos + (diff > 0 ? step : -step);
      a.lastMoveMs = now;
      a.attached = true;
      if (a.mode == SERVO_POSITIONAL) {
        pwmWriteUs(a, angleToUs(a, a.pos));
      } else {
        int dir = (diff > 0) ? 1 : -1;
        if (a.invert) dir = -dir;
        pwmWriteUs(a, CONT_STOP_US + dir * CONT_RUN_US);
      }
    } else if (a.attached) {
      if (a.mode == SERVO_CONTINUOUS) pwmWriteUs(a, CONT_STOP_US);   // hold still
      else pwmWriteUs(a, angleToUs(a, a.pos));
      if (a.idleReleaseMs && now - a.lastMoveMs > a.idleReleaseMs) releaseAxis(a);
    }
  }
}

// ---------------------------------------------------------------------------
//  JSON helpers
// ---------------------------------------------------------------------------
static int axisIndex(String name) {
  name.toLowerCase();
  if (name == "l" || name == "t" || name == "turret") name = "lens";
  for (int i = 0; i < NUM_AXES; i++) if (name == axes[i].name) return i;
  return -1;
}

static int currentLensSlot() {
  for (int i = 0; i < LENS_SLOT_COUNT; i++)
    if (fabsf(axes[LENS_AXIS].pos - LENS_SLOTS[i]) < 2.0f && !isMoving(axes[LENS_AXIS])) return i;
  return -1;
}

static bool anyBusy() { for (auto &a : axes) if (isMoving(a)) return true; return false; }

static String ipString() {
  return g_netMode == "ap" ? WiFi.softAPIP().toString() : WiFi.localIP().toString();
}

static String posJson() {
  String j = "{";
  for (int i = 0; i < NUM_AXES; i++) {
    if (i) j += ",";
    j += "\"" + String(axes[i].name) + "\":" + String((int)lroundf(axes[i].pos));
  }
  return j + "}";
}

static String statusJson() {
  String j = "{\"ok\":true,\"device\":\"oculus-stage\",\"fw\":\"" FW_VERSION "\",\"units\":\"deg\"";
  j += ",\"x\":" + String((int)lroundf(axes[0].pos));
  j += ",\"y\":" + String((int)lroundf(axes[1].pos));
  j += ",\"z\":" + String((int)lroundf(axes[2].pos));
  j += ",\"lens\":" + String(currentLensSlot());
  j += ",\"lens_angle\":" + String((int)lroundf(axes[LENS_AXIS].pos));
  j += ",\"busy\":" + String(anyBusy() ? "true" : "false");
  j += ",\"pos\":" + posJson();
  j += ",\"mode\":{";
  for (int i = 0; i < NUM_AXES; i++) {
    if (i) j += ",";
    j += "\"" + String(axes[i].name) + "\":\"" + (axes[i].mode == SERVO_POSITIONAL ? "pos" : "cont") + "\"";
  }
  j += "},\"limits\":{";
  for (int i = 0; i < NUM_AXES; i++) {
    if (i) j += ",";
    j += "\"" + String(axes[i].name) + "\":[" + String(axes[i].minDeg) + "," + String(axes[i].maxDeg) + "]";
  }
  j += "},\"speed\":{";
  for (int i = 0; i < NUM_AXES; i++) {
    if (i) j += ",";
    j += "\"" + String(axes[i].name) + "\":" + String((int)axes[i].speed);
  }
  j += "},\"target\":{";
  for (int i = 0; i < NUM_AXES; i++) {
    if (i) j += ",";
    j += "\"" + String(axes[i].name) + "\":" + String((int)lroundf(axes[i].target));
  }
  j += "},\"attached\":{";
  for (int i = 0; i < NUM_AXES; i++) {
    if (i) j += ",";
    j += "\"" + String(axes[i].name) + "\":" + (axes[i].attached ? "true" : "false");
  }
  j += "},\"lens_slots\":[";
  for (int i = 0; i < LENS_SLOT_COUNT; i++) { if (i) j += ","; j += String(LENS_SLOTS[i]); }
  j += "],\"net\":\"" + g_netMode + "\",\"ip\":\"" + ipString() + "\",\"uptime_ms\":" + String(millis()) + "}";
  return j;
}

static String okMove() {
  return "{\"ok\":true,\"pos\":" + posJson() + ",\"busy\":" + String(anyBusy() ? "true" : "false") + "}";
}

static String err(const String &msg) { return "{\"ok\":false,\"error\":\"" + msg + "\"}"; }

// ---------------------------------------------------------------------------
//  Camera light proxy
// ---------------------------------------------------------------------------
static String camLight(int level) {
  if ((uint32_t)g_camIp == 0) {
    if (!g_camIp.fromString(CAM_HOST)) {
      g_camIp = MDNS.queryHost(CAM_HOST, 2000);
      if (g_netMode == "cam-ap" && (uint32_t)g_camIp == 0) g_camIp = WiFi.gatewayIP();
    }
  }
  if ((uint32_t)g_camIp == 0) return err("camera not found on network");
  HTTPClient http;
  http.setTimeout(2000);
  http.begin("http://" + g_camIp.toString() + "/light?level=" + String(level));
  int code = http.GET();
  String body = code > 0 ? http.getString() : "";
  http.end();
  if (code != 200) { g_camIp = IPAddress(); return err("camera did not answer"); }
  return body;
}

// ---------------------------------------------------------------------------
//  Command core, shared by HTTP and serial.
//  verb: SET MOVE JOG STOP HOME LENS SPEED RELEASE LIGHT STATUS HELP
//  Returns JSON; sets ok=false (HTTP 400) on bad input.
// ---------------------------------------------------------------------------
static String execute(String verb, const String &a1, const String &a2, const String &a3, bool &ok) {
  verb.toUpperCase();
  ok = true;
  auto need = [&](int &idx) -> bool {
    idx = axisIndex(a1);
    if (idx < 0) { ok = false; return false; }
    return true;
  };
  int i;

  if (verb == "STATUS") return statusJson();

  if (verb == "SET" || verb == "GOTO") {               // SET <axis> <angle> [speed]
    if (!need(i)) return err("axis must be x, y, z or lens");
    if (!a2.length()) { ok = false; return err("missing angle"); }
    startMove(axes[i], a2.toFloat(), a3.toFloat());
    return okMove();
  }
  if (verb == "MOVE") {                                // MOVE <axis> <delta> [speed]
    if (!need(i)) return err("axis must be x, y, z or lens");
    if (!a2.length()) { ok = false; return err("missing delta"); }
    startMove(axes[i], axes[i].target + a2.toFloat(), a3.toFloat());
    return okMove();
  }
  if (verb == "JOG") {                                 // JOG <axis> <-1|1> [speed]
    if (!need(i)) return err("axis must be x, y, z or lens");
    int dir = a2.toInt();
    if (dir == 0) { stopAxis(axes[i]); return okMove(); }
    startMove(axes[i], dir > 0 ? axisMax(axes[i]) : axisMin(axes[i]), a3.toFloat());
    return okMove();
  }
  if (verb == "STOP") {                                // STOP [axis]
    if (!a1.length() || a1.equalsIgnoreCase("all")) { for (auto &a : axes) stopAxis(a); return okMove(); }
    if (!need(i)) return err("axis must be x, y, z, lens or all");
    stopAxis(axes[i]);
    return okMove();
  }
  if (verb == "HOME") {                                // HOME <axis|all>
    for (int k = 0; k < NUM_AXES; k++) {
      if (a1.length() && !a1.equalsIgnoreCase("all") && axisIndex(a1) != k) continue;
      Axis &a = axes[k];
      if (a.mode == SERVO_POSITIONAL) startMove(a, a.homeDeg, 0);
      else { a.pos = a.target = 0; }                   // zero the estimate
    }
    if (a1.length() && !a1.equalsIgnoreCase("all") && axisIndex(a1) < 0) { ok = false; return err("unknown axis"); }
    return okMove();
  }
  if (verb == "LENS") {                                // LENS <slot>
    int slot = a1.toInt();
    if (!a1.length() || slot < 0 || slot >= LENS_SLOT_COUNT) { ok = false; return err("slot must be 0.." + String(LENS_SLOT_COUNT - 1)); }
    startMove(axes[LENS_AXIS], LENS_SLOTS[slot], a2.toFloat());
    return "{\"ok\":true,\"slot\":" + String(slot) + ",\"angle\":" + String(LENS_SLOTS[slot]) + ",\"pos\":" + posJson() + "}";
  }
  if (verb == "SPEED") {                               // SPEED <axis> <deg/s>
    if (!need(i)) return err("axis must be x, y, z or lens");
    float v = a2.toFloat();
    if (v <= 0 || v > 600) { ok = false; return err("speed must be 1..600 deg/s"); }
    axes[i].speed = v;
    return "{\"ok\":true,\"axis\":\"" + String(axes[i].name) + "\",\"speed\":" + String((int)v) + "}";
  }
  if (verb == "RELEASE") {                             // RELEASE [axis]
    for (int k = 0; k < NUM_AXES; k++) {
      if (a1.length() && !a1.equalsIgnoreCase("all") && axisIndex(a1) != k) continue;
      stopAxis(axes[k]); releaseAxis(axes[k]);
    }
    return okMove();
  }
  if (verb == "LIGHT") {                               // LIGHT <0..255>  (forwarded to CAM)
    String r = camLight(constrain(a1.toInt(), 0, 255));
    ok = r.startsWith("{\"ok\":true");
    return r;
  }
  if (verb == "HELP") {
    return "{\"ok\":true,\"commands\":[\"STATUS\",\"SET <axis> <deg> [speed]\",\"MOVE <axis> <delta> [speed]\","
           "\"JOG <axis> <-1|1> [speed]\",\"STOP [axis]\",\"HOME <axis|ALL>\",\"LENS <slot>\","
           "\"SPEED <axis> <deg/s>\",\"RELEASE [axis]\",\"LIGHT <0..255>\"],\"axes\":[\"x\",\"y\",\"z\",\"lens\"]}";
  }
  ok = false;
  return err("unknown command, send HELP");
}

// ---------------------------------------------------------------------------
//  HTTP
// ---------------------------------------------------------------------------
static String arg(const char *a, const char *b = nullptr) {
  if (server.hasArg(a)) return server.arg(a);
  if (b && server.hasArg(b)) return server.arg(b);
  return "";
}

static void reply(const String &json, bool ok) {
  server.sendHeader("Access-Control-Allow-Origin", "*");
  server.sendHeader("Cache-Control", "no-store");
  server.send(ok ? 200 : 400, "application/json", json);
}

static void route(const char *path, const char *verb, const char *k1, const char *k1b,
                  const char *k2, const char *k2b, const char *k3) {
  server.on(path, HTTP_GET, [=]() {
    bool ok;
    String r = execute(verb, k1 ? arg(k1, k1b) : "", k2 ? arg(k2, k2b) : "", k3 ? arg(k3) : "", ok);
    reply(r, ok);
  });
}

static void startHttp() {
  //    path        verb       arg1 (alias)          arg2 (alias)             arg3
  route("/status",  "STATUS",  nullptr, nullptr,     nullptr, nullptr,        nullptr);
  route("/set",     "SET",     "axis",  nullptr,     "angle", "pos",          "speed");
  route("/goto",    "SET",     "axis",  nullptr,     "pos",   "angle",        "speed");
  route("/move",    "MOVE",    "axis",  nullptr,     "delta", "steps",        "speed");
  route("/jog",     "JOG",     "axis",  nullptr,     "dir",   nullptr,        "speed");
  route("/stop",    "STOP",    "axis",  nullptr,     nullptr, nullptr,        nullptr);
  route("/home",    "HOME",    "axis",  nullptr,     nullptr, nullptr,        nullptr);
  route("/lens",    "LENS",    "slot",  nullptr,     "speed", nullptr,        nullptr);
  route("/speed",   "SPEED",   "axis",  nullptr,     "value", "speed",        nullptr);
  route("/release", "RELEASE", "axis",  nullptr,     nullptr, nullptr,        nullptr);
  route("/light",   "LIGHT",   "level", nullptr,     nullptr, nullptr,        nullptr);
  route("/help",    "HELP",    nullptr, nullptr,     nullptr, nullptr,        nullptr);
  server.on("/", HTTP_GET, []() {
    server.sendHeader("Access-Control-Allow-Origin", "*");
    server.send(200, "text/html",
      "<!doctype html><title>Oculus stage</title><body style='font-family:sans-serif'>"
      "<h2>Oculus stage controller</h2><p>Try <a href='/status'>/status</a>, "
      "<a href='/move?axis=x&delta=10'>/move?axis=x&amp;delta=10</a>, "
      "<a href='/move?axis=x&delta=-10'>/move?axis=x&amp;delta=-10</a>, "
      "<a href='/lens?slot=1'>/lens?slot=1</a>, <a href='/home?axis=all'>/home?axis=all</a>, "
      "<a href='/help'>/help</a></p></body>");
  });
  server.onNotFound([]() { reply(err("unknown path, see /help"), false); });
  server.begin();
}

// ---------------------------------------------------------------------------
//  Serial:  "<VERB> [a1] [a2] [a3]"  ->  one JSON line
// ---------------------------------------------------------------------------
static void handleSerial() {
  static String line;
  while (Serial.available()) {
    char ch = Serial.read();
    if (ch == '\r') continue;
    if (ch != '\n') { if (line.length() < 96) line += ch; continue; }
    line.trim();
    if (line.length()) {
      String tok[4]; int n = 0, start = 0;
      for (int k = 0; k <= (int)line.length() && n < 4; k++) {
        if (k == (int)line.length() || line[k] == ' ') {
          if (k > start) tok[n++] = line.substring(start, k);
          start = k + 1;
        }
      }
      bool ok;
      Serial.println(execute(tok[0], tok[1], tok[2], tok[3], ok));
    }
    line = "";
  }
}

// ---------------------------------------------------------------------------
//  WiFi
// ---------------------------------------------------------------------------
static bool tryJoin(const char *ssid, const char *pass) {
  WiFi.begin(ssid, pass);
  Serial.printf("[wifi] joining \"%s\"", ssid);
  uint32_t t0 = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - t0 < WIFI_TIMEOUT_MS) {
    delay(300); Serial.print('.');
    handleSerial();                     // stay usable over USB while waiting
  }
  Serial.println();
  if (WiFi.status() == WL_CONNECTED) return true;
  WiFi.disconnect(true);
  delay(100);
  return false;
}

static void wifiStart() {
  WiFi.mode(WIFI_STA);
  WiFi.setHostname(MDNS_NAME);
  if (tryJoin(WIFI_SSID, WIFI_PASS))            g_netMode = "sta";
  else if (tryJoin(CAM_AP_SSID, CAM_AP_PASS))   g_netMode = "cam-ap";
  else {
    WiFi.mode(WIFI_AP);
    WiFi.softAP(OWN_AP_SSID, OWN_AP_PASS);
    g_netMode = "ap";
  }
  Serial.printf("[wifi] mode %s, IP %s\n", g_netMode.c_str(), ipString().c_str());
  if (MDNS.begin(MDNS_NAME)) {
    MDNS.addService("http", "tcp", HTTP_PORT);
    Serial.printf("[mdns] http://%s.local\n", MDNS_NAME);
  }
}

// ---------------------------------------------------------------------------
void setup() {
  Serial.begin(115200);
  delay(200);
  Serial.println("\n[oculus] " FW_VERSION);
  // Servos snap to their home angle at power-up; mount gears with that in mind.
  for (auto &a : axes) {
    pwmAttach(a);
    a.pos = a.target = (a.mode == SERVO_POSITIONAL) ? a.homeDeg : 0;
    a.moveSpeed = a.speed;
    a.attached = true;
    a.lastMoveMs = millis();
    pwmWriteUs(a, a.mode == SERVO_POSITIONAL ? angleToUs(a, a.pos) : CONT_STOP_US);
    delay(150);                         // stagger start-up current spikes
  }
  wifiStart();
  startHttp();
  Serial.println("[ready] send HELP for commands");
  bool ok;
  Serial.println(execute("STATUS", "", "", "", ok));
}

void loop() {
  static uint32_t lastUpdate = millis();
  uint32_t now = millis();
  if (now - lastUpdate >= UPDATE_MS) {
    updateMotion((now - lastUpdate) / 1000.0f);
    lastUpdate = now;
  }
  server.handleClient();
  handleSerial();
  static uint32_t lastCheck = 0;
  if (g_netMode != "ap" && now - lastCheck > 10000) {
    lastCheck = now;
    if (WiFi.status() != WL_CONNECTED) WiFi.reconnect();
  }
}
