// =============================================================
// Mourning Flower: Arduino
// Light sensor  -> sends "DARK" / "LIGHT" to the laptop server
// Laptop server -> sends "BOB" / "LEAN" / "REST" to move the flower
//
// Wiring
//   Photoresistor: one leg to 5V, other leg to A0
//   10k resistor:  from A0 to GND
//   Head servo:    signal -> pin 9
//   Stem servo:    signal -> pin 10
//   Servo power:   red/brown to a separate 5-6V supply,
//                  and connect that supply's GND to Arduino GND
// =============================================================

#include <Servo.h>

// ---------- PINS ----------
const int LIGHT_PIN = A0;
const int HEAD_PIN  = D9;
const int STEM_PIN  = D10;

// ---------- LIGHT SENSOR (calibrate these, see notes) ----------
const int DARK_BELOW  = 300;            // reading below this = dark
const int LIGHT_ABOVE = 400;            // reading above this = light
const unsigned long STABLE_MS = 800;    // must stay changed this long
const bool DEBUG_LIGHT = false;         // true = print readings to tune

// ---------- SERVO ANGLES (tune to your build) ----------
// Head: resting angle is 30 degrees to the left of the old 90.
// If the head turned RIGHT instead of left, change 120 to 60.
const int HEAD_REST  = 120;             // head's resting position
const int HEAD_BOB   = 12;              // how far she nods either side of rest (degrees)
const float BOB_SPEED = 7.0;            // how fast she nods
const int HEAD_LEAN  = HEAD_REST - 15;  // head tilt during a kiss (follows the stem's lean)

const int STEM_REST  = 90;              // stem upright
const int STEM_LEAN  = STEM_REST - 30;  // stem leaned toward the screen
                                        // (if she leans the wrong way, use STEM_REST + 30)
const int IDLE_SWAY  = 2;               // tiny breathing sway in the dark

// ---------- STATE ----------
Servo head, stem;
enum Mode { REST, BOB, LEAN };
Mode mode = REST;

float headPos = HEAD_REST;
float stemPos = STEM_REST;
float lightLevel = 512;

bool isDark = false;
unsigned long changeStarted = 0;
unsigned long lastMove = 0;
unsigned long lastDebug = 0;
String inbox = "";

void setup() {
  Serial.begin(9600);
  head.attach(HEAD_PIN);
  stem.attach(STEM_PIN);
  head.write(HEAD_REST);
  stem.write(STEM_REST);

  // Start from the room's real light level
  lightLevel = analogRead(LIGHT_PIN);
  isDark = lightLevel < DARK_BELOW;
  Serial.println(isDark ? "DARK" : "LIGHT");
}

void loop() {
  readServer();
  readLight();
  moveFlower();
}

// -------------------------------------------------------------
// Commands from the server: BOB, LEAN, REST (one per line)
// -------------------------------------------------------------
void readServer() {
  while (Serial.available()) {
    char c = Serial.read();
    if (c == '\n' || c == '\r') {
      inbox.trim();
      if (inbox == "BOB")  mode = BOB;
      if (inbox == "LEAN") mode = LEAN;
      if (inbox == "REST") mode = REST;
      inbox = "";
    } else if (inbox.length() < 20) {
      inbox += c;
    }
  }
}

// -------------------------------------------------------------
// Light sensor with smoothing and a gap between the two
// thresholds, so a flicker or a shadow does not trigger it
// -------------------------------------------------------------
void readLight() {
  lightLevel = lightLevel * 0.9 + analogRead(LIGHT_PIN) * 0.1;

  bool wantsDark  = !isDark && lightLevel < DARK_BELOW;
  bool wantsLight =  isDark && lightLevel > LIGHT_ABOVE;

  if (wantsDark || wantsLight) {
    if (changeStarted == 0) changeStarted = millis();
    if (millis() - changeStarted > STABLE_MS) {
      isDark = !isDark;
      changeStarted = 0;
      Serial.println(isDark ? "DARK" : "LIGHT");
      if (!isDark) mode = REST;   // lights on: freeze right away, even before the server answers
    }
  } else {
    changeStarted = 0;
  }

  if (DEBUG_LIGHT && millis() - lastDebug > 500) {
    lastDebug = millis();
    Serial.print("LEVEL ");
    Serial.println((int)lightLevel);
  }
}

// -------------------------------------------------------------
// Smooth movement: ease toward a target instead of snapping
// -------------------------------------------------------------
void moveFlower() {
  if (millis() - lastMove < 15) return;
  lastMove = millis();
  float t = millis() / 1000.0;

  float headTarget = HEAD_REST;
  float stemTarget = STEM_REST;
  float headEase = 0.06;

  if (mode == BOB) {
    headTarget = HEAD_REST + sin(t * BOB_SPEED) * HEAD_BOB;
    headEase = 0.35;
  }
  if (mode == LEAN) {
    stemTarget = STEM_LEAN;
    headTarget = HEAD_LEAN;
  }
  if (mode == REST && isDark) {
    stemTarget = STEM_REST + sin(t * 0.6) * IDLE_SWAY;   // she is alive, waiting
  }

  headPos += (headTarget - headPos) * headEase;
  stemPos += (stemTarget - stemPos) * 0.04;

  head.write((int)headPos);
  stem.write((int)stemPos);
}
