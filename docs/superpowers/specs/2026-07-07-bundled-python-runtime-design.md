# Bundled Python Runtime + Offline ViGEmBus Installer — Design

Date: 2026-07-07
Status: Approved by user ("yes good")

## Goal

Ship everything inside the Tauri app so a fresh user needs nothing but the game: no Python install, no pip, no downloads. The status grid becomes: Python (always green, bundled), Local web app (green, bundled), vgamepad (green, bundled — tile remains as the bus health check), ViGEmBus (one Install click, runs a setup file shipped inside the app, fully offline), Game (via BBR Manager), LAN access (Local mode only).

This also fixes a latent bug: the current app runs Flask from the *user's* Python but never installs Flask — a fresh machine would fail to start services today.

## Approach (approved)

Bundle the official **python.org embeddable Python 3.14.3 (amd64)** as a Tauri resource with all packages pre-installed in its `Lib\site-packages`. The app runs all Python (Flask server, input agent, vgamepad check) with this private runtime. The ViGEmBus 1.22.0 setup exe is bundled as a resource and launched locally by the Install button (BSD-3 license permits redistribution; add a third-party notice).

Rejected: PyInstaller freezing (brittle with Flask-SocketIO, AV false positives); Rust rewrite (out of scope).

## Bundle contents (built by `prepare-python.ps1`, git-ignored)

```
src-tauri/resources/python-runtime/     ← embeddable zip extracted
  python.exe, python314.dll, python314._pth (with `Lib\site-packages` line added), ...
  Lib/site-packages/                    ← pip install --target
    Flask==3.0.3, Flask-SocketIO==5.3.6, python-socketio==5.11.3,
    simple-websocket==1.0.0, vgamepad (latest)
src-tauri/resources/vigembus/
  ViGEmBus_Setup.exe                    ← v1.22.0 from nefarius GitHub release
```

- No gunicorn (VPS-only, does not run on Windows; the bundled server uses socketio.run).
- The input agent needs only the standard library + vgamepad (verified imports).
- Sources: `https://www.python.org/ftp/python/3.14.3/python-3.14.3-embed-amd64.zip`, `https://github.com/nefarius/ViGEmBus/releases/download/v1.22.0/ViGEmBus_1.22.0_x64_x86_arm64.exe`.

## prepare-python.ps1 (repo root of bbr_muiltiplayer_tauri)

- `-IfMissing` flag: exits fast when the runtime folder already looks complete (marker: `python.exe` + `Lib\site-packages\vgamepad` + vigembus exe).
- Steps: download embed zip → extract to `resources/python-runtime` → append `Lib\site-packages` to `python314._pth` → `py -3 -m pip install --target ...` the pinned packages → download ViGEmBus setup → write `resources/vigembus/ViGEmBus_Setup.exe`.
- Wired as `beforeDevCommand`/`beforeBuildCommand` (with `-IfMissing`) in tauri.conf.json so dev and build self-prepare; clear error text if downloads fail.
- `.gitignore`: both resource folders (≈60 MB unpacked; never committed).

## Tauri config

`bundle.resources`: add `resources/python-runtime` and `resources/vigembus` so installers carry them. Installer size grows ~2 MB → ~20-25 MB (accepted).

## Rust changes (lib.rs)

- New `fn bundled_python(app: &tauri::AppHandle) -> Result<PathBuf, String>`: `app.path().resource_dir()/resources/python-runtime/python.exe`; if missing (dev), fall back to `env!("CARGO_MANIFEST_DIR")/resources/python-runtime/python.exe`; else Err("Python runtime missing — run prepare-python.ps1").
  (Exact resource subpath verified at implementation time — Tauri v2 preserves the configured folder name under resource_dir.)
- Commands gaining `app: tauri::AppHandle` parameter: `check_environment`, `start_services`, `install_vigembus`.
- All Python spawns use the bundled exe, dropping the `-3` launcher flag: Flask (`python.exe app.py`), agent (`python.exe input_agent.py ...`), vgamepad check (`python.exe -c ...`).
- `py_program()` deleted. `install_python` and `install_vgamepad` commands deleted (and removed from `generate_handler!`).
- Python check: bundled exe exists → run `--version` → green "Bundled inside app (Python 3.14)"; missing → red with the prepare hint (dev-only situation).
- `install_vigembus`: spawn the bundled `ViGEmBus_Setup.exe` directly (its own UAC + wizard), no download. Message unchanged ("finish its wizard...").

## Frontend changes (main.js)

- `INSTALL_COMMANDS`: only `vigembus` and `lan` remain.
- `renderChecks`: Python and vgamepad rows get `null` install kind (no buttons); delete the "Needs Python" gating (nothing depends on user Python anymore).
- `watchInstall` completion condition drops `python.ok` (checks vigem + vgamepad).

## Docs

- README (root + github_public_updates copy): requirements section simplifies — "everything is built in; you only need the game (via BBR Manager v3)". Host-requirements bullets updated.
- `docs/DEVELOPMENT.md`: bundling architecture + prepare-python.ps1 usage.
- New `bbr_muiltiplayer_tauri/THIRD-PARTY.md`: Python PSF license note, ViGEmBus BSD-3 redistribution notice, bundled package list.

## Risks / verification points

1. Embeddable `._pth` must include site-packages — verified by running the bundled exe: `python.exe -c "import flask, flask_socketio, vgamepad"` prints a marker (runtime-assembled so tracebacks can't fake it).
2. `pip install --target` mixing with the machine's 3.14 — same interpreter version, safe.
3. vgamepad's bundled ViGEmClient DLL loads under embeddable Python (plain ctypes; proven by check 1 since import connects to the bus).
4. Tauri dev vs build resource paths differ — covered by the dev fallback path.
5. Flask app currently spawned with `current_dir(local_web_dir)` and relative `app.py` — keep temp-dir write flow unchanged; only the interpreter changes.

## Testing

- `prepare-python.ps1` end-to-end on this machine; bundled interpreter import-check passes.
- Dev smoke: all tiles green (Python/vgamepad with no buttons), Start in Local mode works end-to-end with the bundled runtime (Flask serves on LAN, agent on 28999).
- `cargo test` (existing 8 pass).
- Release build: both installers produced; size sanity (~20-25 MB); install on this machine and launch.

## Out of scope

- Auto-running the ViGEmBus wizard silently (driver UAC/wizard stays interactive by design).
- Removing the Python tile (kept, always green, for user reassurance).
- VPS/`online/` unchanged; gunicorn stays in its requirements for Docker.
