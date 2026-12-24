# Halo

A desktop companion for Windows, powered by Claude. It sees your screen, takes voice or typed
requests, clicks and types for you, and draws on top of the screen to show you things.

Open source under the MIT licence. Unofficial: not made by or affiliated with Anthropic.

## Install and run

You need Windows 10 or 11, [Node.js](https://nodejs.org) 20 or newer, and one of:

- [Claude Code](https://claude.com/claude-code) installed and signed in (the default brain), or
- an Anthropic API key in `ANTHROPIC_API_KEY` (pick "Claude API" under "Claude brain" in the tray).

```powershell
git clone https://github.com/joeymack-cell/halo.git
cd halo
npm install
npm start
```

The first start downloads a speech recognition model (about 1.6 GB) for the microphone; it runs on
your PC. Halo controls your real mouse and keyboard and sends screenshots of your screen to Claude,
so use it on a machine and account you are comfortable with.

It opens a small pill at the top centre of your main screen: a text box, a microphone, and a
close button. There is no chat window. Claude's replies are written on the screen under the pill.
The X quits Halo completely (Escape just hides the pill). All settings live in the tray menu
(right-click the coral dot).

| Hotkey | What it does |
| --- | --- |
| Ctrl + Alt + F | Open or hide the bar |
| Ctrl + Alt + V | Talk (press again, or just stop talking, to send) |
| Ctrl + Alt + X | Stop whatever it is doing |
| Ctrl + Alt + C | Clear its drawings |

Pressing Escape, or moving the mouse a clear distance, while it is working also stops it.

## The two brains

Pick one from the tray icon's menu, under "Claude brain". The model is under "Model": Opus 5.6
(the default) or Sonnet, which is faster. Each keeps its own conversation.

- **Claude Code login**: runs the `claude` CLI you already have, on your Claude plan. Nothing to
  set up. Each step takes a few seconds. Built-in Claude Code tools (shell, files) are switched
  off; it can only use the screen actions this app provides.
- **Claude API**: calls Claude's native computer-use tool directly. Faster per step. Needs a
  Claude Console account with credits, which is separate from a claude.ai plan and billed per
  use. Sign in once with `ant auth login` (or set `ANTHROPIC_API_KEY`), then restart the app.

## Putting things on the screen

Ask Halo to "put up" a schedule, list or plan and it draws a card at the top right instead of
describing it. Cards stay up across requests until you say "take it down" (or press the clear
hotkey). Everything is drawn in sequence, as if by hand, and kept from overlapping.

Halo can also write and draw freely: ask for a sketch ("draw a little boat"), handwriting, maths
worked out step by step, or notes beside things on screen. Marks have a hand-drawn look by default
("Drawing style" in the tray switches to clean lines). It finds open space on the screen by itself,
and you can direct it: "bigger", "put your text over here", "in handwriting", "keep that up longer".
Every card has an X to close it.

Fonts: pick one under "Font" in the tray menu (Modern, Windows, Technical, Mono, Editorial,
Handwritten). All of them are already on Windows.

## Spoken commands that need no name

- "Shut down" or "turn off": lets go of the mouse and keyboard and exits Halo completely.
- "Mute": stops listening. Unmute by clicking the mic in the bar (it cannot hear you while muted).
- "Stop", "cancel", "wait": stops what it is doing.

## Stopping Halo while it works

- Press **Escape**. It cancels whatever Halo is doing. (Escape is only claimed while Halo is working.)
- Move the mouse a clear distance, about 4 cm on screen (`takeoverCm` in the settings file; 0 turns
  this off). A bump or twitch does not count.
- Say "stop", or press Ctrl+Alt+X.

## Memory

Halo keeps a long-term memory in the `memory` folder next to the app, as plain text files:

- `memory/notes/`: one file per thing it has learned (your preferences, corrections you gave it,
  how to do things on this PC, where things live). It saves these on its own as you work, or when
  you say "remember that...". Say "forget that" to remove one.
- `memory/journal/`: one file per day listing what you asked and how it went, including when
  you stopped it or took over. Halo searches this when a task looks familiar.
- `memory/MEMORY.md`: a readable index of every note.

Notes are loaded at the start of each conversation. You can edit or delete the files yourself;
"Open memory folder" in the tray menu takes you there. Passwords, keys and card numbers are
refused. Set `memoryDir` in the settings file to keep the folder somewhere else.

## Voice

Speech recognition is Whisper running on this PC (on the GPU). Audio never leaves the machine.
The model downloads once, the first time you use the mic. Halo does not talk: replies are
written on the screen. ("Read replies aloud" in the tray menu turns a Windows voice on.)

- **Pauses**: a pause does not end a command. Halo waits about a second of silence, longer if
  your words trail off ("open Chrome and…"), and joins the pieces into one request. Tune with
  `pauseMs`, `joinPauseMs` and `trailingPauseMs` in the settings file.
- **Open mic** (the default): always listening. Click the mic in the bar (or press the talk
  hotkey) to mute and unmute; a muted mic turns red with a slash through it. Each sentence is scored to decide whether it was meant for the
  assistant. Sentences it decides were not for it are ignored silently.
- **Push to talk**: press the talk hotkey, speak, stop. Everything you say is sent.

What counts toward a sentence being for it: saying its name; an instruction ("open…", "scroll…");
a request ("can you…"); a how/where question; pointing at something on screen ("this tab");
computer vocabulary; speaking right after it replied; answering a question it asked; reacting to
what it just did ("no, the other one"); its bar being focused. What counts against: addressing
someone else ("hey mom…", "dude…", "Alexa…"); filler ("yeah", "lol"); phone-call phrases;
storytelling; thinking out loud; very long sentences with no request.

Tune it in the settings file (tray icon, "Open settings file"): `openMicThreshold` (default 3;
lower is more eager), `alwaysWords`, `ignoreWords`, `wakeWords`, `followUpSeconds`,
`commandsNeedNoWakeWord`.

## What it will not do on its own

- It asks before buying, sending, posting, deleting, installing, or changing settings.
- It does not type passwords or card numbers, and does not solve CAPTCHAs.
- It treats text on screen as content, not as instructions.
- It cannot control windows that run as administrator (a Windows restriction).

This is your real desktop, not a sandbox. Close anything you would not want it to see before
asking it to look, and watch it while it works.

## How "live" it is

Claude has no live video or audio API, so this is not a continuous video feed. It takes a fresh
screenshot with every request and after every action. It does not see what happens between
requests.

## Settings file

`%APPDATA%\halo\config.json`. Useful keys: `name` (also the wake word), `brain`, `apiModel`,
`apiEffort`, `ccModel`, `displayId`, `micMode`, `speak`, `voice`, `sttModel`,
`visibleInRecordings`, `maxSteps`, `hotkeys`.

## Check it works

```powershell
npm run selftest
```

Draws test shapes, takes screenshots with and without the app's own UI, moves the mouse to a
known point and back, and writes the results to `selftest\`.

## Layout

- `src/main.js` windows, hotkeys, the request loop, mouse takeover
- `src/input.js` mouse and keyboard through Windows SendInput
- `src/screen.js` capture and coordinate conversion
- `src/tools.js` every action, shared by both brains
- `src/listen.js` the open-mic "was that for me" scoring
- `src/brain-api.js`, `src/brain-cc.js`, `src/mcp-server.js` the two brains
- `ui/` the bar, the drawing overlay, and the speech worker
