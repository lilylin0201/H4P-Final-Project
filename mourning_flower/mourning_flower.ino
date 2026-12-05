// =============================================================
// Mourning Flower: Arduino
// Light sensor  -> sends "DARK" / "LIGHT" to the laptop server
// Laptop server -> sends "BOB" / "LEAN" / "REST" to move the flower
//
// Wiring
// Board: Seeed XIAO ESP32-C6 (3.3V logic: never connect 5V to an input pin)
//   Photoresistor: one leg to 3V3 (NOT 5V), other leg to A0
//   10k resistor:  from A0 to GND
//   Head servo:    signal -> pin 9
//   Stem servo:    signal -> pin 10
//   Servo power:   red/brown to a separate 5-6V supply,
//                  and connect that supply's GND to Arduino GND
// =============================================================

// The standard Servo library does not run on ESP32 boards, so the servos
// are driven with the ESP32's built-in PWM (LEDC). Nothing to install.
class FlowerServo {
  int pin = -1;
 public:
  void attach(int p) {
    pin = p;
    ledcAttach(pin, 50, 14);                  // 50 Hz servo signal, 14-bit steps
  }
  void write(int angle) {
    angle = constrain(angle, 0, 180);
    long pulseUs = map(angle, 0, 180, 544, 2400);       // same range as Arduino's Servo
    ledcWrite(pin, (uint32_t)(pulseUs * 16383L / 20000L)); // pulse within a 20 ms frame
  }
};

// ---------- PINS ----------
const int LIGHT_PIN = A0;
const int HEAD_PIN  = D9;
const int STEM_PIN  = D10;

// ---------- LIGHT SENSOR (calibrate these, see notes) ----------
// The ESP32 reads 0-4095 (not 0-1023 like an Uno), so these are 4x the Uno values.
const int DARK_BELOW  = 40;           // reading below this = dark
const int LIGHT_ABOVE = 85;           // reading above this = light
const unsigned long STABLE_MS = 200;    // must stay changed this long (filters flickers)
const unsigned long REPORT_MS = 1000;   // re-send DARK/LIGHT this often, so the server never misses it
const bool REPORT_LEVEL = true;         // send the raw reading to the server twice a second
                                        // (the server shows it in its terminal)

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
FlowerServo head, stem;
enum Mode { REST, BOB, LEAN };
Mode mode = REST;

float headPos = HEAD_REST;
float stemPos = STEM_REST;
float lightLevel = 2048;

bool isDark = false;
unsigned long changeStarted = 0;
unsigned long lastMove = 0;
unsigned long lastDebug = 0;
unsigned long lastReport = 0;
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

  // Keep reminding the server of the current state. If the server started
  // (or reconnected) after the last change, it catches up within a second.
  // The server ignores repeats, so this is harmless.
  if (millis() - lastReport > REPORT_MS) {
    lastReport = millis();
    Serial.println(isDark ? "DARK" : "LIGHT");
  }

  if (REPORT_LEVEL && millis() - lastDebug > 500) {
    lastDebug = millis();
    Serial.print("LEVEL ");
    Serial.print((int)lightLevel);
    Serial.print(" ");
    Serial.print(DARK_BELOW);
    Serial.print(" ");
    Serial.println(LIGHT_ABOVE);     // e.g. "LEVEL 1834 1200 1600": reading, dark-below, light-above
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
  float stemEase = 0.04;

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

  if (!isDark) { headEase = 0.25; stemEase = 0.25; }   // lights on: snap back to rest fast

  headPos += (headTarget - headPos) * headEase;
  stemPos += (stemTarget - stemPos) * stemEase;

  head.write((int)headPos);
  stem.write((int)stemPos);
}
