# BBR Online Multiplayer

## Browser multiplayer

1. Open the server’s home page, pick one of the 15 circuits and select **Create browser room**.
2. Choose the room vehicle, engine, handling and lap count. Each driver can choose a character, body style, paint and decal.
3. Select **Create room** and share the invite link or room code. Enable **Public room** during setup to list the race on the home page.
4. Once up to four drivers are ready, select **Start race**. The finish screen lists each driver’s time and lets the host start a rematch.

Each player’s browser runs the driving simulation and renders the circuit with WebGL. The server delivers assets and coordinates rooms, driver positions and finishes. Android emulation and video encoding are unnecessary on the host.

This is a partial port of Beach Buggy Racing 1.2.22. The build imports assets from the original APK and compiles selected driving routines to WebAssembly. The browser implements the race loop and multiplayer rules. Self-hosting requires the matching APK for asset preparation. [Setup instructions and port coverage](web-engine/README.md#run-a-browser-race)

## Windows split-screen streaming

The Windows host app streams Beach Buggy Racing Remix to friends’ browsers.

![BBR Muiltiplayer Host app](assets/host-app.png)

> 🚧 **This is the first public version.** The project is actively developed and will keep receiving updates — check back for new releases.

---

## What is this?

Beach Buggy Racing Remix only supports **local split-screen** — everyone has to sit at the same PC with their own controller. This project removes that limit.

With BBR Online Multiplayer, one player (the **host**) runs the real game on their PC. Friends join from anywhere by opening a link in their browser. They see the host's game screen live, and their button presses travel back to the host PC, where they are turned into **virtual Xbox controllers**. The game genuinely believes four people are sitting on the same couch — but they can be in four different houses.

Key points:

- **No modification to the game itself.** No injected netcode, no patched executable. The game runs exactly as normal, in its built-in split-screen mode.
- **Remote players install nothing.** They only need a web browser — on PC, laptop, or even a phone.
- **Up to 4 players total.** The host is always Player 1; up to 3 remote players join as Players 2–4.
- **Remote players can use** a keyboard, on-screen touch controls, or any gamepad their browser supports (Xbox, DualShock/DualSense, generic pads).

## How it works (under the hood)

The system has three parts:

| Part | Where it runs | What it does |
|------|--------------|--------------|
| **Host desktop app** (this repo: `bbr_muiltiplayer_tauri/`) | Host's Windows PC | Runs service checks, starts a bundled local web app and input agent, creates virtual Xbox controllers through the ViGEmBus driver, launches the game, and streams the game window |
| **Signal server** (this repo: `online/`) | A small public server (Docker + Flask) | Creates room codes, serves the remote-player web page, and helps the host and players find each other (WebRTC signaling) |
| **Player page** | Remote player's browser | Shows the live game video and sends the player's inputs back to the host |

The actual game video and controller inputs flow over a **direct WebRTC connection** between the host and each player — the signal server only introduces them to each other. On the host PC, incoming inputs are fed to **ViGEmBus + vgamepad**, which create real virtual Xbox controllers, so the game picks the remote players up as normal local players.

## What the host needs

- **Windows PC** with **Beach Buggy Racing Remix** installed **using BBR Manager v3**.
  📥 Download BBR Manager v3 here: **[github.com/boyoftime/bbr-manager-v3 — v6.0.0](https://github.com/boyoftime/bbr-manager-v3/releases/tag/v6.0.0)**

  > ⚠️ **This matters:** the host app checks for the game exactly where BBR Manager installs it (`C:\beach buggy remix\PurpleWindowsStore.exe`). If the game was installed any other way, the app won't detect it — install it with BBR Manager v3 first.
- The **BBR Muiltiplayer Host** app (installer from the [Releases](../../releases) page)
- A decent **upload** internet speed if playing over the internet (streaming video to up to 3 players)

Don't worry about technical prerequisites — **everything is built into the app**: it ships its own Python runtime and virtual-controller stack, so there is nothing to download. The app checks everything on launch; the only install it ever asks for is the **ViGEmBus driver** (one click, one wizard, bundled inside the app — works offline).

## How to host a race (step by step)

1. **Install the game with [BBR Manager v3](https://github.com/boyoftime/bbr-manager-v3/releases/tag/v6.0.0)** (if you haven't already), then **install and launch** the BBR Muiltiplayer Host app.
2. **Make the tiles green.** The app checks its five requirements at the top. Click the install button on any red tile and follow the installer — the check turns green by itself. If the **Game** tile is red, it means the game isn't installed via BBR Manager v3 yet (see above).
3. **Pick your name and room code.** The signal server address is already filled in. Click **Generate** for a fresh room code.
4. Click **Start** — this starts the bundled web app and the virtual-controller input agent.
5. Click **Open Host Page**, then on that page click **Connect Server**, **Connect Input Agent**, and **Share Game Window** (pick the game window when the browser asks what to share).
6. Click **Launch Game** and enter **split-screen mode** in the game. You are Player 1.
7. Click **Copy Invite** and send the link to your friends.

## How friends join

1. Open the invite link (looks like `https://…/play/ROOMCODE`) in any browser.
2. Enter a name and choose controls — keyboard, touch, or plug in / pair a gamepad to **their own** device.
3. That's it. When the host is in split-screen mode, they're in the race as Player 2, 3, or 4.

## 📶 Local offline multiplayer (same Wi-Fi / hotspot)

The host app has two modes — pick one with the toggle at the top:

- **🌐 Online** — friends join over the internet through an invite link. Works anywhere.
- **📶 Local** — everyone connects to the **same Wi-Fi or hotspot**, and the whole game session runs on the host PC. **No internet needed at all**, ultra-low latency, and the stream runs at full **1080p 60 FPS** by default. This is the smoothest way to play.

Local mode works with any of these setups:

1. The host PC turns on **Windows Mobile Hotspot** and friends join it.
2. Someone shares a **phone hotspot** and everyone (including the host PC) joins it.
3. Everyone is already on the **same home Wi-Fi router**.

How to use it: flip the toggle to **📶 Local**, click **Enable** on the "LAN access" tile the first time (Windows asks for permission once), press **Start**, and share the invite — it looks like `http://192.168.137.1:8080/play/BBR001`. Friends open it in their browser like normal.

Playing **Online** over the internet works great too — stream quality then depends mostly on the host's upload speed.

## Roadmap

This is version 1 — the foundation. Planned improvements include:

- Smoother host flow (fewer manual connect steps)
- TURN relay support for networks where a direct connection can't be established
- Ongoing polish, fixes, and quality-of-life updates

## For developers

- `bbr_muiltiplayer_tauri/` — the Windows host app (Tauri 2). Build with `npm install`, then `npm run tauri build` (produces NSIS + MSI installers).
- `online/` — the public signal server (Flask), deployable with Docker Compose. Set `PUBLIC_URL` and `SECRET_KEY` in `docker-compose.yml` before deploying.
- Internal architecture notes live in [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

---

Made with ❤️ by **Someless** — huge thanks to everyone supporting the project.
