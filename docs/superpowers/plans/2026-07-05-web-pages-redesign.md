# Web Pages Redesign Implementation Plan

> Executed inline by the session that wrote it, same day, against the spec `docs/superpowers/specs/2026-07-05-web-pages-redesign-design.md`. Not a git repo — no commits. Full file contents live in the working tree (canonical: `online/`); this plan records task order and verification.

- [x] Task 1: Rewrite `online/static/styles.css` — Tauri palette vars, cream/emerald/amber button states (`.ok`, `.busy`), hint chip, `.fs-btn` + auto-hide, `.page-player` mobile ordering, fullscreen stage rules.
- [x] Task 2: `online/templates/host.html` — `body.page-host`; `online/templates/player.html` — `body.page-player`, `#pcHint` chip, `#fsBtn` in stage.
- [x] Task 3: `online/static/host.js` — `setBtn` helper; connect-server/agent/capture state transitions incl. drop→reconnect labels.
- [x] Task 4: `online/static/player.js` — join state transitions, fullscreen toggle + auto-hide + iOS fallback, hint dismiss via `localStorage bbr.hideHint`.
- [x] Task 5: Sync templates+static to `resources/local/` and `%TEMP%\bbr_muiltiplayer_tauri\local_web\`.
- [x] Task 6: E2E v3 (desktop assertions incl. regression input→XInput; mobile 390×844 screenshots); eyeball screenshots.
