// Mourning Flower server
// Connects the Arduino (light sensor + servos), the audience phones,
// the p5.js screen, and the Claude API.

import 'dotenv/config';
import express from 'express';
import { createServer } from 'http';
import { WebSocketServer } from 'ws';
import Anthropic from '@anthropic-ai/sdk';
import readline from 'readline';
import os from 'os';

// ---------------------------------------------------------------
// SETTINGS: edit these freely
// ---------------------------------------------------------------

const PORT = process.env.PORT || 3000;
const SERIAL_PATH = process.env.SERIAL_PATH || '';
const MODEL = 'claude-haiku-5-5';

// Her opening monologue, spoken every time the lights go down.
// action: "bob" = nods while talking, "lean" = leans in toward the screen
const MONOLOGUE = [
  { text: 'Is it dark already?', action: 'bob' },
  { text: 'This was always our time to talk.', action: 'bob' },
  { text: 'I miss you.', action: 'bob' },
  { text: 'I still save you the morning sun.', action: 'bob' },
  { text: 'Sometimes I lean over, just in case.', action: 'lean' },
  { text: 'Are you there?', action: 'bob' },
];

const PAUSE_BEFORE_MONOLOGUE_MS = 1500; // after lights dim
const PAUSE_BETWEEN_LINES_MS = 2000;
const FRIEND_TO_HER_PAUSE_MS = 1800;    // she "hears" before she answers
const LEAN_HOLD_MS = 4000;              // how long a kiss lasts
const MAX_MESSAGE_LENGTH = 140;
const HISTORY_EXCHANGES = 2;            // only the last two exchanges are kept

const SYSTEM_PROMPT = `You are a small flower whose closest friend, another flower, has died.
In the dark, you talk to her memory. Tonight, impossibly, she is answering you.
Speak in short, tender lines, never more than 12 words.
You are hopeful, a little shy, and sometimes you forget she is gone.
When she answers, you are overjoyed and disbelieving, like "I knew you were back."
If she asks for a kiss, you lean in, sometimes shy, sometimes aching because you cannot reach her.
Never mention being an AI, a program, or a screen. Never use emoji.
Respond ONLY with JSON, nothing else: {"text": "...", "action": "bob" | "lean" | "rest"}
Use "lean" only for longing or a kiss. Use "bob" for normal talking.`;

// Used if the API key is missing or the API fails, so the piece never breaks.
const BACKUP_REPLIES = [
  { text: 'I knew you were back.', action: 'bob' },
  { text: 'Say it again. I want to hear you.', action: 'bob' },
  { text: 'I kept talking, in case you could hear.', action: 'bob' },
  { text: 'Stay a little longer this time.', action: 'lean' },
];
const BACKUP_KISS_REPLIES = [
  { text: 'Come closer. I can almost reach you.', action: 'lean' },
  { text: 'I have been waiting for this.', action: 'lean' },
];

// ---------------------------------------------------------------
// STATE
// ---------------------------------------------------------------

// resting   = lights on, she is still
// monologue = lights just dimmed, she is talking to herself
// waiting   = she finished, waiting for her friend to answer
// replying  = her friend said something, she is responding
let state = 'resting';
let session = 0;      // goes up on every light change; cancels old timers
let history = [];     // [{ speaker: 'her' | 'friend', text }]
let queue = [];       // audience messages waiting their turn
let busy = false;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

// ---------------------------------------------------------------
// WEB SERVER + WEBSOCKETS
// ---------------------------------------------------------------

const app = express();
app.use(express.static('public'));
const server = createServer(app);
const wss = new WebSocketServer({ server });

// Screen connects to  ws://<laptop>:3000/?role=screen
// Phones connect to   ws://<laptop>:3000/?role=phone
wss.on('connection', (ws, req) => {
  const url = new URL(req.url, 'http://localhost');
  ws.role = url.searchParams.get('role') || 'screen';
  console.log(`+ ${ws.role} connected`);

  send(ws, { type: 'state', state });
  if (ws.role === 'screen') {
    for (const h of history) send(ws, { type: 'bubble', speaker: h.speaker, text: h.text });
  }

  ws.on('message', (data) => {
    let msg;
    try { msg = JSON.parse(data); } catch { return; }
    if (ws.role === 'phone') handleAudience(ws, msg);
    // Lets the screen fake the light sensor while testing (e.g. press D / L in p5.js)
    if (ws.role === 'screen' && msg.type === 'light') {
      if (msg.value === 'dark') onDark();
      if (msg.value === 'light') onLight();
    }
  });

  ws.on('close', () => console.log(`- ${ws.role} disconnected`));
});

function send(ws, msg) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}

function broadcast(msg, role = null) {
  for (const client of wss.clients) {
    if (!role || client.role === role) send(client, msg);
  }
}

function setState(next) {
  state = next;
  broadcast({ type: 'state', state });
  console.log(`[state] ${state}`);
}

// ---------------------------------------------------------------
// ARDUINO (optional: without it, use the keyboard to test)
// ---------------------------------------------------------------

let port = null;

async function setupSerial() {
  if (!SERIAL_PATH) {
    console.log('No SERIAL_PATH set: running without Arduino.');
    return;
  }
  try {
    const { SerialPort, ReadlineParser } = await import('serialport');
    port = new SerialPort({ path: SERIAL_PATH, baudRate: 9600 });
    const parser = port.pipe(new ReadlineParser({ delimiter: '\n' }));
    parser.on('data', (line) => {
      const cmd = line.trim().toUpperCase();
      if (cmd === 'DARK') onDark();
      if (cmd === 'LIGHT') onLight();
    });
    port.on('open', () => console.log(`Arduino connected on ${SERIAL_PATH}`));
    port.on('error', (e) => console.log('Serial error:', e.message));
  } catch (e) {
    console.log('Could not open Arduino:', e.message);
  }
}

function toArduino(cmd) {
  console.log(`  -> arduino: ${cmd}`);
  if (port && port.writable) port.write(cmd + '\n');
}

// ---------------------------------------------------------------
// LIGHTS
// ---------------------------------------------------------------

function onDark() {
  if (state !== 'resting') return;
  session++;
  setState('monologue');
  runMonologue(session);
}

function onLight() {
  if (state === 'resting') return;
  session++;          // cancels anything still running
  queue = [];
  history = [];
  busy = false;
  toArduino('REST');
  broadcast({ type: 'reset' });
  broadcast({ type: 'notice', text: 'The lights are on. She has gone quiet.' }, 'phone');
  setState('resting');
}

// ---------------------------------------------------------------
// HER VOICE AND MOVEMENT
// ---------------------------------------------------------------

// She says one line: bubble on screen, physical flower moves, then rests.
async function speak(text, action, mySession) {
  if (mySession !== session) return false;
  broadcast({ type: 'bubble', speaker: 'her', text });
  broadcast({ type: 'motion', who: 'her', action });
  toArduino(action.toUpperCase());

  const duration = action === 'lean'
    ? LEAN_HOLD_MS
    : Math.min(5000, Math.max(1500, text.length * 90));
  await sleep(duration);

  if (mySession !== session) return false;
  broadcast({ type: 'motion', who: 'her', action: 'rest' });
  toArduino('REST');
  return true;
}

async function runMonologue(mySession) {
  await sleep(PAUSE_BEFORE_MONOLOGUE_MS);
  for (const line of MONOLOGUE) {
    if (!(await speak(line.text, line.action, mySession))) return;
    await sleep(PAUSE_BETWEEN_LINES_MS);
    if (mySession !== session) return;
  }
  setState('waiting');
  processQueue();
}

function remember(speaker, text) {
  history.push({ speaker, text });
  const maxEntries = HISTORY_EXCHANGES * 2;
  if (history.length > maxEntries) history = history.slice(-maxEntries);
}

// ---------------------------------------------------------------
// AUDIENCE (the digital friend)
// ---------------------------------------------------------------

function handleAudience(ws, msg) {
  if (state === 'resting') {
    send(ws, { type: 'notice', text: 'She only talks in the dark.' });
    return;
  }

  let item;
  if (msg.type === 'kiss') {
    item = { kind: 'kiss', text: '*leans in for a kiss*' };
  } else if (msg.type === 'message' && typeof msg.text === 'string') {
    const text = msg.text.trim().slice(0, MAX_MESSAGE_LENGTH);
    if (!text) return;
    item = { kind: 'message', text };
  } else {
    return;
  }

  queue.push(item);
  send(ws, {
    type: 'notice',
    text: queue.length > 1 || busy || state === 'monologue'
      ? 'She will hear you soon.'
      : 'Sent.',
  });
  processQueue();
}

async function processQueue() {
  if (busy || state !== 'waiting' || queue.length === 0) return;
  busy = true;
  const mySession = session;
  const item = queue.shift();
  setState('replying');

  // 1. The digital friend speaks and moves on screen
  broadcast({ type: 'bubble', speaker: 'friend', text: item.text });
  broadcast({ type: 'motion', who: 'friend', action: item.kind === 'kiss' ? 'lean' : 'bob' });
  remember('friend', item.text);
  await sleep(FRIEND_TO_HER_PAUSE_MS);
  if (mySession !== session) return;
  broadcast({ type: 'motion', who: 'friend', action: 'rest' });

  // 2. She answers
  const reply = await askClaude(item.kind === 'kiss');
  if (mySession !== session) return;
  remember('her', reply.text);
  await speak(reply.text, reply.action, mySession);
  if (mySession !== session) return;

  // 3. Back to waiting. She does nothing until someone writes again.
  busy = false;
  setState('waiting');
  processQueue();
}

// ---------------------------------------------------------------
// CLAUDE
// ---------------------------------------------------------------

const client = process.env.ANTHROPIC_API_KEY ? new Anthropic() : null;
if (!client) console.log('No ANTHROPIC_API_KEY: using backup replies.');

async function askClaude(isKiss) {
  const backup = isKiss ? pick(BACKUP_KISS_REPLIES) : pick(BACKUP_REPLIES);
  if (!client) return backup;

  // friend = user, her = assistant. Claude needs the list to start with
  // the user and alternate, so we merge any back-to-back lines.
  const messages = [];
  for (const h of history) {
    const role = h.speaker === 'friend' ? 'user' : 'assistant';
    const content = role === 'assistant'
      ? JSON.stringify({ text: h.text, action: 'bob' })
      : h.text;
    const last = messages[messages.length - 1];
    if (last && last.role === role) last.content += '\n' + content;
    else messages.push({ role, content });
  }
  while (messages.length && messages[0].role !== 'user') messages.shift();
  if (!messages.length) return backup;

  try {
    const res = await client.messages.create({
      model: MODEL,
      max_tokens: 150,
      system: SYSTEM_PROMPT + '\n\nEarlier tonight, before she answered, you said:\n'
        + MONOLOGUE.map((l) => `"${l.text}"`).join(' '),
      messages,
    });
    const raw = res.content.map((c) => c.text || '').join('');
    const match = raw.match(/\{[\s\S]*\}/);
    const parsed = JSON.parse(match ? match[0] : raw);
    const text = String(parsed.text || '').trim();
    const action = ['bob', 'lean', 'rest'].includes(parsed.action) ? parsed.action : 'bob';
    if (!text) return backup;
    return { text, action: isKiss && action === 'rest' ? 'lean' : action };
  } catch (e) {
    console.log('Claude error, using backup:', e.message);
    return backup;
  }
}

// ---------------------------------------------------------------
// KEYBOARD TESTING (type into the terminal)
//   d = lights dim   l = lights on
//   m = send a test message   k = send a test kiss
// ---------------------------------------------------------------

function setupKeyboard() {
  if (!process.stdin.isTTY) return;
  readline.emitKeypressEvents(process.stdin);
  process.stdin.setRawMode(true);
  process.stdin.on('keypress', (str, key) => {
    if (key.ctrl && key.name === 'c') process.exit();
    const fake = { readyState: 1, OPEN: 1, send: (m) => console.log('  (to phone)', m) };
    if (key.name === 'd') onDark();
    if (key.name === 'l') onLight();
    if (key.name === 'm') handleAudience(fake, { type: 'message', text: 'I miss you too.' });
    if (key.name === 'k') handleAudience(fake, { type: 'kiss' });
  });
}

// ---------------------------------------------------------------
// START
// ---------------------------------------------------------------

function localAddresses() {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal)
    .map((i) => i.address);
}

server.listen(PORT, async () => {
  console.log(`\nMourning Flower running on http://localhost:${PORT}`);
  for (const ip of localAddresses()) {
    console.log(`Audience phones (same Wi-Fi): http://${ip}:${PORT}/phone.html`);
  }
  console.log('Keyboard: d = dim, l = lights on, m = test message, k = test kiss\n');
  await setupSerial();
  setupKeyboard();
});
