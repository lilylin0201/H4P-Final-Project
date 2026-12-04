# Mourning Flower: server

## Setup (once)
1. Install Node.js from nodejs.org (the LTS version).
2. Open a terminal in this folder and run:
   ```
   npm install
   ```
3. Copy `.env.example` to a new file called `.env` and fill in:
   - `ANTHROPIC_API_KEY`: from platform.claude.com (leave blank to use backup lines)
   - `SERIAL_PATH`: your Arduino port (leave blank to test without it)
     - Mac: run `ls /dev/tty.usb*` to find it
     - Windows: check Device Manager > Ports, e.g. `COM3`

## Run
```
npm start
```
The terminal prints a link for audience phones. Phones must be on the same Wi-Fi as the laptop.

## Test without the Arduino
With the terminal window focused, press:
- `d` lights dim (she starts her monologue)
- `l` lights on (everything resets)
- `m` send a test message
- `k` send a test kiss

## What talks to what
| From | To | Message |
|---|---|---|
| Arduino | server | `DARK` / `LIGHT` (one per line, 9600 baud) |
| server | Arduino | `BOB` / `LEAN` / `REST` |
| phone | server | `{type:"message", text}` or `{type:"kiss"}` |
| server | screen | `{type:"bubble", speaker:"her"/"friend", text}` |
| server | screen | `{type:"motion", who:"her"/"friend", action:"bob"/"lean"/"rest"}` |
| server | screen | `{type:"state", state}` and `{type:"reset"}` |
| screen | server | `{type:"light", value:"dark"/"light"}` (testing only) |

The screen connects to `ws://localhost:3000/?role=screen`.

## Things to tweak (top of server.js)
- `MONOLOGUE`: her opening lines
- `SYSTEM_PROMPT`: her personality
- `BACKUP_REPLIES`: used if the API is down
- Timing constants: pauses, how long a kiss lasts
