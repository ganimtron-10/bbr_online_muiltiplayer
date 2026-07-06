# BBR Online Multiplayer

This project adds practical online multiplayer to **Beach Buggy Racing Remix** by using the game's existing split-screen mode.

It does **not** add native netcode inside the game executable. Instead, the host PC runs the real game locally, shares the game window through WebRTC, and remote players send controller input back to the host PC. The host PC turns those remote inputs into virtual Xbox controllers, so the game sees them as normal split-screen players.

## Current Architecture

```text
Host PC
  Tauri desktop app
    - starts bundled local Flask host page
    - starts bundled input agent
    - creates virtual Xbox controllers through ViGEmBus + vgamepad
    - launches the game from C:\beach buggy remix\PurpleWindowsStore.exe

VPS
  online Flask app
    - serves remote player page
    - creates rooms
    - handles WebRTC signaling

Remote player
  browser
    - opens invite link
    - receives game stream
    - sends keyboard/gamepad/touch input
```

The host is always Player 1. Remote players become Players 2, 3, and 4. That is why `MAX_REMOTE_PLAYERS` is `3`.

## Folder Layout

```text
C:\Users\someless\Desktop\BBR ONLINE MULTIPLAYER
  online\
  bbr_muiltiplayer_tauri\
```

### `online\`

This is the folder to upload to the Docker VPS.

It contains the public Flask server for remote players and signaling:

```text
online\
  app.py
  requirements.txt
  templates\
  static\
  Dockerfile
  docker-compose.yml
  .dockerignore
```

Use this with Nginx Proxy Manager:

```text
bbr_online_muiltiplayer : 8000
```

Before deploying, edit:

```text
online\docker-compose.yml
```

Set:

```yaml
PUBLIC_URL: "https://your-real-domain.example"
SECRET_KEY: "change-this-secret-key"
```

Do not put the Tauri app on the VPS. The VPS only needs `online\`.

### `bbr_muiltiplayer_tauri\`

This is the Windows host desktop app.

It bundles:

- local Flask host web app
- Python input agent
- host control UI

The Tauri app starts the local host page from temporary internal files. There is no separate `local\` folder anymore.

The Tauri app asks for:

```text
Signal server
Room code
```

The game path is locked to:

```text
C:\beach buggy remix\PurpleWindowsStore.exe
```

The game itself is expected to stay in:

```text
C:\beach buggy remix
```

## Important Ports

On the host PC:

```text
127.0.0.1:8080   local Flask host page started by Tauri
127.0.0.1:28999  bundled input agent WebSocket
```

On the VPS:

```text
8000             Flask app inside Docker container
443              public HTTPS through Nginx Proxy Manager
```

## Host Flow

1. Run the Tauri app.
2. Enter the VPS signal server, for example:
   ```text
   https://your-domain.example
   ```
3. Use the existing room code or click **Generate**.
4. Click **Start**.
5. Click **Open Host Page**.
6. On the host page, click:
   ```text
   Connect Server
   Connect Input Agent
   Share Game Window
   ```
7. Launch the game from Tauri or manually.
8. Enter split-screen mode in the game.
9. Share the player invite link:
   ```text
   https://your-domain.example/play/ROOMCODE
   ```

Remote players never use `127.0.0.1`. Only the host uses local URLs.

## Remote Player Flow

Remote player opens the invite link in a browser.

They can use:

- keyboard
- touch controls
- Xbox controller
- DualShock / DualSense
- any gamepad supported by their browser's Gamepad API

Their controller does not pair to the host PC. It pairs to their own device, then the browser sends input over WebRTC.

## Host PC Requirements

The host PC needs:

- Beach Buggy Racing Remix installed in `C:\beach buggy remix`
- Python available as `py -3`
- ViGEmBus installed and running
- Python package `vgamepad` installed
- good upload internet

Useful command:

```powershell
py -3 -m pip install vgamepad
```

The Tauri app checks these items.

## What Not To Change Accidentally

- Do not re-add a separate `local\` folder. Local Flask is bundled inside Tauri.
- Do not upload `bbr_muiltiplayer_tauri\` to the VPS.
- Do not set `MAX_REMOTE_PLAYERS` to `4` unless changing game logic; host is Player 1, so 3 remote players makes 4 total.
- Do not make the game executable editable in the Tauri UI; this project assumes the game always lives in `C:\beach buggy remix`.
- Do not remove `static\socket.io.min.js` from `online\`; Flask uses it for browser Socket.IO.

## Current Status

The project currently has:

- Flask online signaling/player web app
- Docker deployment files for VPS
- Tauri host desktop app
- bundled local Flask host page inside Tauri
- bundled Python input agent inside Tauri
- virtual Xbox controller mode through ViGEmBus + `vgamepad`
- room code generation in Tauri
- locked game executable path

Next likely work:

- test full host-player connection across the VPS
- add TURN/coturn support if WebRTC direct connections fail
- build Tauri release installer
- polish host page flow so Tauri can open/connect steps more automatically

## Local offline mode (added 2026-07-06)

The Tauri app has an Online / Local toggle. Local mode reuses the bundled Flask server as the LAN server:

| Aspect | Online | Local |
|---|---|---|
| Flask `PUBLIC_URL` | VPS URL | `http://<lan-ip>:8080` |
| Flask `LAN_MODE` | unset | `1` (templates emit `iceServers: []`) |
| Host page | `?signal=<vps>` | `?signal=http://127.0.0.1:8080&lan=1` |
| Player invite | `<vps>/play/R` | `http://<lan-ip>:8080/play/R` |
| Agent `--signal` | VPS URL | `http://127.0.0.1:8080` |

LAN IP detection prefers `192.168.137.x` (Windows Mobile Hotspot), then Wi-Fi adapters, then any private IP (`lan_info` command). LAN play needs the inbound firewall rule `BBR Muiltiplayer Host (TCP 8080)` — created by the `enable_lan_access` command via one UAC prompt. `start_services` now always restarts Flask so env vars match the selected mode. Host page quality profile `lanUltra` (1080p60, 8 Mbps) is default when `lan=1`.

## Bundled Python runtime (added 2026-07-07)

The app ships python.org embeddable Python 3.14.3 with Flask/Flask-SocketIO/vgamepad preinstalled, plus the ViGEmBus 1.22.0 setup exe, under `src-tauri/resources/` (git-ignored). `prepare-python.ps1` assembles both; it runs automatically via `beforeDevCommand`/`beforeBuildCommand` (`-IfMissing` makes it a fast no-op). All Python spawns use the bundled `python.exe` (no `py -3`, no user Python). `install_python`/`install_vgamepad` commands were removed; `install_vigembus` launches the bundled setup offline.
