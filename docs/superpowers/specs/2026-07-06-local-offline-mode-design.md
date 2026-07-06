# Local Offline Multiplayer Mode — Design

Date: 2026-07-06
Status: Approved by user (approach A, all four decisions confirmed)

## Goal

Add a mode selector at the top of the Tauri host app: **Online multiplayer** (current behavior, VPS signaling) and **Local offline multiplayer** (everything runs on the host PC; players join over the same Wi-Fi/hotspot; works with zero internet; highest stream quality).

## Decisions (user-confirmed)

1. **Network setups supported:** all three, auto-detected — (a) host PC creates a Windows Mobile Hotspot, (b) everyone joins a phone's hotspot, (c) everyone on the same Wi-Fi router.
2. **Selector UI:** segmented toggle at the top of the sidebar (above "Game executable"). Fields below adapt to the mode. Last choice remembered (localStorage), default Online.
3. **Firewall:** automatic one-click flow — a "LAN access" status tile with an **Enable** button; one UAC prompt adds a permanent inbound rule for TCP 8080 (all profiles, port-scoped). Status readable without elevation.
4. **Quality:** new **"LAN Ultra"** profile (1920×1080, 60 fps, ~8 Mbps) added to the host page, shown and used as default only in Local mode. Online defaults unchanged.

## Architecture (Approach A — reuse the bundled server)

The bundled Flask app (`src-tauri/resources/local/app.py`) is already a complete signaling server: it serves `/host/<room>` and `/play/<room>`, relays WebRTC signaling over Socket.IO, and binds `0.0.0.0:8080`. Local mode reuses it as-is for LAN players.

Mode differences (all decided in `start_services`):

| Aspect | Online (unchanged) | Local (new) |
|---|---|---|
| Flask `PUBLIC_URL` env | VPS URL | `http://<lan-ip>:8080` |
| Flask `LAN_MODE` env | unset | `1` |
| Host page URL | `http://127.0.0.1:8080/host/R?signal=<vps>` | `http://127.0.0.1:8080/host/R?signal=http://127.0.0.1:8080&lan=1` |
| Player invite | `<vps>/play/R` | `http://<lan-ip>:8080/play/R` |
| Agent `--signal` | VPS URL | `http://127.0.0.1:8080` |

The host page stays on `127.0.0.1` (secure context → screen capture keeps working; immune to IP changes). Players hit the LAN IP; both reach the same Flask process and the same room. WebRTC then flows host↔player directly over the LAN.

## Components

### Rust (`src-tauri/src/lib.rs`)

- `lan_info()` → `{ ip: String|null, label: String }`. IPv4 detection via PowerShell (`Get-NetIPAddress`): exclude loopback/APIPA/down interfaces; prefer `192.168.137.x` (Windows Mobile Hotspot), then Wi-Fi adapter private IP, then Ethernet private IP. Label like "Windows hotspot" / "Wi-Fi" / "Ethernet" for the UI.
- `firewall_status()` → bool. Non-elevated check for rule display name `BBR Muiltiplayer Host (TCP 8080)` (`Get-NetFirewallRule`).
- `enable_lan_access()` → launches elevated PowerShell (`Start-Process -Verb RunAs`) running `New-NetFirewallRule -DisplayName 'BBR Muiltiplayer Host (TCP 8080)' -Direction Inbound -Action Allow -Protocol TCP -LocalPort 8080`. UI polls `firewall_status` until green (same pattern as installer watch).
- `start_services(signal_url, room, mode)` — `mode: "online" | "local"`. Local branch: resolve `lan_info()` first (error if no IP: "Connect this PC to a Wi-Fi or hotspot first."), set envs and URLs per the table above.
- `connectivity` stays for Online. Local mode polls `lan_info` instead (no new command); the "No internet connection" modal must never appear in Local mode.

### Frontend (`src/index.html`, `src/main.js`, `src/styles.css`)

- Segmented toggle (🌐 Online / 📶 Local) at sidebar top; `localStorage["mode"]`.
- Local mode: hide Signal server field; show read-only "Local address" field (from `lan_info`, refreshed on Check/Start and on a timer alongside existing polls) + hint text "Connect all players to the same Wi-Fi or hotspot as this PC."
- Status grid gains a **LAN access** tile in Local mode only (dot + Enable button wired like existing install buttons). Other five tiles unchanged.
- Switching modes while services run → confirm modal, then stop services, then switch.
- `toggleServices` passes `mode`; invite/host URLs come from `start_services` response (already the case). `fillUrlsFromFields` needs a Local branch (player URL from last `lan_info`, host URL with `&lan=1`).
- Connectivity interval: Online → `connectivity` (as today); Local → LAN presence only, log line + tile state instead of modals.
- Run-list step 2/3 wording tweaks per mode (small text swap).

### Bundled web resources (`src-tauri/resources/local/`)

- `app.py`: read `LAN_MODE` env → pass `lan_mode` to both templates.
- `templates/host.html`, `templates/player.html`: when `lan_mode`, set `window.BBR_RTC_CONFIG = { iceServers: [] }` before the page script loads (hook already honored by both `host.js:rtcConfig()` and `player.js:rtcConfig()` — confirmed).
- `static/host.js`: parse `lan=1` query flag. When set: add `lanUltra` profile `{1920, 1080, 60fps, 8_000_000 bitrate}` to `QUALITY_PROFILES` (visible in the dropdown only then — inject the `<option>` at runtime), default `qualityMode` to `lanUltra` using a separate localStorage key (`bbr.qualityMode.lan`) so Online keeps `bbr.qualityMode`.
- `static/player.js`: confirm/add the `BBR_RTC_CONFIG` hook.

### Docs

- `github_public_updates/README.md`: new "Local offline multiplayer (same Wi-Fi/hotspot)" section — what it is, the three supported network setups, the one-time LAN-access click, invite-link example; update the existing "Best results: same Wi-Fi" note to point at Local mode as the preferred way.
- `docs/DEVELOPMENT.md`: append Local-mode architecture summary (mode matrix table above).

## Edge cases & errors

- **No network:** Start (Local) fails fast with a clear message; Local-address field shows "No network detected"; LAN tile red.
- **IP change between sessions:** IP re-resolved on every Start; displayed address refreshed with polls.
- **Firewall Enable declined (UAC no):** tile stays red with retry button; Start still allowed (host page works on the PC itself) but log warns players can't join until enabled.
- **Port 8080 already in use:** existing `port_listening`/`kill_port` behavior unchanged.
- **Online regression:** Online path must remain byte-for-byte identical (same start args, URLs, checks).

## Known risks (verify on real devices before release)

1. **mDNS ICE candidates on fully-offline hotspots:** browsers mask host IPs behind `.local` names; usually resolves on the same subnet. Test: offline Windows hotspot + Android phone Chrome; offline phone hotspot + laptop.
2. **Gamepad API over plain HTTP:** some browsers restrict it to secure contexts; keyboard/touch unaffected. Test gamepad on Chrome desktop + Android over `http://<ip>`. Document a limitation if hit.
3. **iOS Safari over plain HTTP:** receive-only video + data channel expected to work; verify once.

## Testing

- Online mode regression: start/stop, URLs, connectivity modals unchanged.
- Local mode on: (a) PC Windows hotspot + phone, (b) phone hotspot + PC + second device, (c) home router; each: invite opens, video plays, inputs drive the game.
- Fresh-PC firewall flow: delete rule → tile red → Enable → UAC → green → phone connects.
- Zero-internet run: hotspot with WAN unplugged / airplane-mode phone hotspot.
- Quality: Local defaults to LAN Ultra; Online still defaults to Mobile; switching modes doesn't leak defaults.

## Out of scope (v1)

- Starting the Windows hotspot from the app; QR code for the invite; TURN relay; simultaneous online+local hosting; changes to `MAX_REMOTE_PLAYERS`.
