# Host + Player Web Pages Redesign

**Date:** 2026-07-05 · **Approved:** user ("go")

## Goals

1. Buttons show connection state (connecting/connected) so users understand what is connected.
2. Both pages styled to match the Tauri desktop app (charcoal `#131414`, panels `#1e2020`, emerald `#10b981`, amber `#f59e0b`, cream primary buttons `#f4f1e8`/dark text), responsive on desktop and mobile.
3. Player page: fullscreen toggle icon on the video stage (remote users need it to see well); touch controls stay usable inside fullscreen; iPhone fallback to native video fullscreen.
4. Player page: dismissible hint — "Optimized for PC gameplay…" (dismissal saved in localStorage `bbr.hideHint`).

## Button states

| Button | idle | busy (amber) | connected (green) | on drop |
|---|---|---|---|---|
| Connect Server | Connect Server | Connecting… | ✓ Server Connected (disabled) | Reconnect Server (enabled) |
| Connect Input Agent | Connect Input Agent | Connecting… | ✓ Agent Connected (disabled) | Reconnect Input Agent |
| Share Game Window | Share Game Window | Choosing window… | ✓ Sharing — click to change (enabled) | Share Game Window |
| Join Room (player) | Join Room | Joining… | ✓ Joined as Player N (disabled) | Rejoin Room |

CSS: `button.busy` amber, `button.ok` emerald; helper `setBtn(btn, {state, label, disabled})` in both JS files.

## Layout

- Desktop: unchanged two-column (sidebar 360px + stage).
- Mobile (≤860px): single column; on the **player** page the stage (video + overlaid touch controls + fs button) moves to the top (`.page-player .stage { order: -1 }`), 60vh tall; host page keeps sidebar first.
- `<body class="page-host|page-player">` distinguishes pages.

## Fullscreen

- `#fsBtn` floats top-right of `.stage` (player only): enter `⛶` / exit `✕`; fullscreens the stage element so touch controls remain overlaid; auto-hides after 2.5s idle, reappears on pointer move/down; iPhone (no element fullscreen) falls back to `video.webkitEnterFullscreen()`.

## Sync & deploy

`online/` is canonical → copy templates+static to `bbr_muiltiplayer_tauri/src-tauri/resources/local/` and `%TEMP%\bbr_muiltiplayer_tauri\local_web\`. User re-uploads `online/static` + `online/templates` to the VPS.

## Addendum (user, same day)

- Desktop (≥861px): dense app-like sidebar, everything fits with zero page/sidebar scroll; PC hint hidden entirely on desktop (redundant there, caused overflow). Hint remains on mobile.
- Player stage gets a tools cluster (top-right, auto-hiding): fullscreen ⛶ + controls-visibility toggle 🎮 (persisted, `bbr.hideTouch`).
- Touch controls: d-pad stays left; right side becomes an Xbox diamond — Y top / X left / B right / A bottom (Xbox colors) + a small center Pause pill. New control keys `a/b/x/y` flow end-to-end: player page → datachannel → agent maps to XUSB A/B/X/Y (legacy `power`→A, `drift`→X keep working for keyboard). Gamepad passthrough: physical buttons 0-3 → a/b/x/y, RT (btn 7) → accelerate, LT (btn 6) → drift, Start (btn 9) → pause. Gas on touch = hold Up (agent: up → RT).

## Verification

Playwright E2E v3: desktop run asserts button state labels at each step, video flow, fullscreen enter/exit, hint visible + dismiss persists, keyboard input still actuates virtual pad (regression); mobile context (390×844 touch) screenshots player page layout. Screenshots reviewed by eye.
