# Tauri Host App — Service State UI

**Date:** 2026-07-05
**Goal:** Start/Stop must visibly reflect the real state of the host services (Flask :8080 + input agent :28999) so the UI never feels frozen or ambiguous.

## Problem

Clicking Start/Stop gives no visual state change. After Stop nothing says "stopped"; Start never shows "running". The UI also can't tell when services die outside the app or when the app restarts while services are still up.

## Design

### Backend (src-tauri/src/lib.rs)

New Tauri command:

```rust
#[derive(Serialize)]
struct LiveStatus { flask: bool, agent: bool }

#[tauri::command]
fn service_status() -> LiveStatus {
    LiveStatus { flask: port_listening(8080), agent: port_listening(28999) }
}
```

Registered in the invoke handler. No other backend changes.

### Frontend state machine (src/main.js)

`uiState ∈ { unknown, stopped, starting, running, stopping, partial }`

- Derived from polling: `flask && agent → running`, `!flask && !agent → stopped`, mixed → `partial`.
- `starting` / `stopping` are transient, set by button clicks; the next poll after the invoke resolves confirms the real state.
- Poll `service_status` on load and every 4s (skip while a transition is in flight).
- If state flips without a button click, log it: "Services stopped outside the app." / "Services detected running."

### Toggle button (replaces Start + Stop)

| state | label | style | enabled |
|---|---|---|---|
| stopped | ▶ Start | primary | yes |
| starting | Starting… | primary | no |
| running | ■ Stop | danger (red) | yes |
| stopping | Stopping… | danger | no |
| partial | ■ Stop | danger | yes (Stop cleans up both) |
| unknown | … | secondary | no (first poll pending) |

Click behavior: stopped→invoke start_services; running/partial→invoke stop_services. On start success: fill URLs, enable Open/Copy. On stop success: URLs reset to "-", Open/Copy disabled, log "Services stopped." On error: log and let the next poll set the state.

### Status pill (workspace header, next to summary)

`● Running` green / `○ Stopped` grey / `◐ Flask only` / `◐ Agent only` amber. Same source of truth as the button.

### HTML/CSS

- `index.html`: button grid becomes Check + toggleBtn on row 1, Launch Game spanning row 2; add pill element in the toolbar.
- `styles.css`: `.danger` button variant, `.pill.on/.off/.mixed`, busy (disabled) styling reuses existing disabled look.

### Connectivity check (no-internet message)

Backend command, zero new dependencies (std `TcpStream::connect_timeout`, 3s):

```rust
#[derive(Serialize)]
struct Connectivity { internet: bool, signal: bool }

#[tauri::command]
fn connectivity(signal_url: String) -> Connectivity {
    // internet: TCP 1.1.1.1:443; signal: TCP <signal host>:<443|80 from URL>
}
```

- UI calls it on load, on Start click, and every 15s (webview CSP stays locked down — the check runs in Rust, not fetch).
- Amber/red banner above the status grid:
  - internet=false → "⚠ No internet connection — connect to the internet so players can join."
  - internet=true, signal=false → "⚠ Signal server unreachable: <url> — check the VPS."
  - both true → banner hidden.
- Start is NOT blocked while offline (local services still work); the banner + a log line carry the warning.

## Error handling

- start_services throws → state returns to stopped, error logged.
- stop_services throws → poll decides truth on next tick.
- Poll invoke fails (shouldn't) → keep last state, log once.

## Test plan

1. `tauri dev` reload; with services already running the app must open showing ● Running + ■ Stop (real-state detection).
2. Kill agent process externally → pill flips to ◐ Agent only within ~4s, log line appears.
3. Stop → button shows Stopping… then ▶ Start, URLs reset, pill ○ Stopped.
4. Start → Starting… then ■ Stop, URLs filled, pill ● Running.
5. Connectivity: normal → no banner; set signal URL to an unreachable host → "Signal server unreachable" banner within ~15s; (no-internet case verified by logic review — can't cut the machine's internet mid-session).
6. Screenshot each state.
