# Bundled Python Runtime + Offline ViGEmBus Installer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship a private Python runtime (with Flask/Socket.IO/vgamepad preinstalled) and the ViGEmBus setup inside the app, so users install nothing except the game.

**Architecture:** `prepare-python.ps1` assembles `src-tauri/resources/python-runtime` (python.org embeddable 3.14.3 + pip `--target` site-packages) and `src-tauri/resources/vigembus/ViGEmBus_Setup.exe`; both are git-ignored, auto-prepared via `beforeDevCommand`/`beforeBuildCommand`, and bundled via `bundle.resources`. Rust resolves the runtime from `resource_dir()` (dev fallback: `CARGO_MANIFEST_DIR`) and uses it for every Python spawn; the user-Python installers are deleted.

**Tech Stack:** Tauri 2 (Rust), PowerShell 5.1 build script, python.org embeddable package.

**Spec:** `docs/superpowers/specs/2026-07-07-bundled-python-runtime-design.md`

## Global Constraints

- Package pins exactly: `Flask==3.0.3 Flask-SocketIO==5.3.6 python-socketio==5.11.3 simple-websocket==1.0.0 vgamepad` (no gunicorn).
- Embeddable source: `https://www.python.org/ftp/python/3.14.3/python-3.14.3-embed-amd64.zip`; ViGEmBus: `https://github.com/nefarius/ViGEmBus/releases/download/v1.22.0/ViGEmBus_1.22.0_x64_x86_arm64.exe`.
- Success markers assembled at runtime (`'BUNDLE_' + 'OK'`, existing `'VGAMEPAD_' + 'READY'`) — tracebacks echo source lines, so literal markers would false-positive.
- The `-3` launcher flag must not be passed to the bundled `python.exe` (it is a `py.exe` flag).
- `online/` (VPS) untouched.
- Working directory for `cargo`: `bbr_muiltiplayer_tauri/src-tauri`; for `node`/`npm`/script runs: `bbr_muiltiplayer_tauri`.

---

### Task 1: prepare-python.ps1 + config wiring + assemble the runtime

**Files:**
- Create: `bbr_muiltiplayer_tauri/prepare-python.ps1`
- Modify: `bbr_muiltiplayer_tauri/src-tauri/tauri.conf.json` (build hooks + bundle resources)
- Modify: `.gitignore` (repo root)

**Interfaces:**
- Produces: `src-tauri/resources/python-runtime/python.exe` (+ `Lib/site-packages`), `src-tauri/resources/vigembus/ViGEmBus_Setup.exe` on disk; `-IfMissing` fast no-op. Task 2 consumes these paths.

- [ ] **Step 1: Write the script** — create `bbr_muiltiplayer_tauri/prepare-python.ps1`:

```powershell
param([switch]$IfMissing)
$ErrorActionPreference = "Stop"

$root = $PSScriptRoot
$runtime = Join-Path $root "src-tauri\resources\python-runtime"
$vigemDir = Join-Path $root "src-tauri\resources\vigembus"
$vigemExe = Join-Path $vigemDir "ViGEmBus_Setup.exe"
$pkgMarker = Join-Path $runtime "Lib\site-packages\vgamepad"

if ($IfMissing -and (Test-Path (Join-Path $runtime "python.exe")) -and (Test-Path $pkgMarker) -and (Test-Path $vigemExe)) {
  Write-Host "Bundled runtime present - nothing to do."
  exit 0
}

[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$ver = "3.14.3"
$zipUrl = "https://www.python.org/ftp/python/$ver/python-$ver-embed-amd64.zip"
$zip = Join-Path $env:TEMP "python-embed-$ver.zip"
Write-Host "Downloading embeddable Python $ver..."
Invoke-WebRequest -UseBasicParsing -Uri $zipUrl -OutFile $zip

if (Test-Path $runtime) { Remove-Item $runtime -Recurse -Force }
New-Item -ItemType Directory -Force $runtime | Out-Null
Expand-Archive -Path $zip -DestinationPath $runtime -Force

$pth = Get-ChildItem $runtime -Filter "python*._pth" | Select-Object -First 1
if (-not $pth) { throw "._pth file not found in embeddable package" }
Add-Content -Path $pth.FullName -Value "Lib\site-packages" -Encoding ascii

Write-Host "Installing packages into the runtime..."
py -3 -m pip install --target (Join-Path $runtime "Lib\site-packages") --no-warn-script-location `
  Flask==3.0.3 Flask-SocketIO==5.3.6 python-socketio==5.11.3 simple-websocket==1.0.0 vgamepad

New-Item -ItemType Directory -Force $vigemDir | Out-Null
Write-Host "Downloading ViGEmBus setup..."
Invoke-WebRequest -UseBasicParsing -Uri "https://github.com/nefarius/ViGEmBus/releases/download/v1.22.0/ViGEmBus_1.22.0_x64_x86_arm64.exe" -OutFile $vigemExe

Write-Host "Done - bundled runtime ready."
```

- [ ] **Step 2: tauri.conf.json** — replace the `build` section and extend `bundle`:

```json
  "build": {
    "frontendDist": "../src",
    "beforeDevCommand": "powershell -NoProfile -ExecutionPolicy Bypass -File prepare-python.ps1 -IfMissing",
    "beforeBuildCommand": "powershell -NoProfile -ExecutionPolicy Bypass -File prepare-python.ps1 -IfMissing"
  },
```

and inside `"bundle"` add after `"targets": "all",`:

```json
    "resources": [
      "resources/python-runtime",
      "resources/vigembus"
    ],
```

- [ ] **Step 3: .gitignore (repo root)** — append:

```
bbr_muiltiplayer_tauri/src-tauri/resources/python-runtime/
bbr_muiltiplayer_tauri/src-tauri/resources/vigembus/
```

- [ ] **Step 4: Run it for real**

Run (in `bbr_muiltiplayer_tauri`): `powershell -NoProfile -ExecutionPolicy Bypass -File prepare-python.ps1`
Expected: downloads, extracts, pip installs, "Done - bundled runtime ready."

- [ ] **Step 5: Prove the runtime works (the critical check)**

Run: `& "src-tauri\resources\python-runtime\python.exe" -c "import flask, flask_socketio, vgamepad; print('BUNDLE_' + 'OK')"`
Expected: `BUNDLE_OK` (vgamepad import also proves the ViGEmClient DLL loads and reaches the bus).
Then: `powershell -NoProfile -ExecutionPolicy Bypass -File prepare-python.ps1 -IfMissing` → Expected: "Bundled runtime present - nothing to do." (fast).

- [ ] **Step 6: Commit**

```powershell
git add bbr_muiltiplayer_tauri/prepare-python.ps1 bbr_muiltiplayer_tauri/src-tauri/tauri.conf.json .gitignore
git commit -m "feat: build script assembles bundled python runtime and vigembus setup"
```

---

### Task 2: Rust — use the bundled runtime everywhere

**Files:**
- Modify: `bbr_muiltiplayer_tauri/src-tauri/src/lib.rs`

**Interfaces:**
- Consumes: resource folders from Task 1.
- Produces: `fn bundled_resource(app: &tauri::AppHandle, parts: &[&str]) -> Result<PathBuf, String>`; commands `check_environment(app, game_exe)`, `start_services(app, state, signal_url, room, mode)`, `install_vigembus(app)`. Deleted: `py_program`, `install_python`, `install_vgamepad`. Frontend (Task 3) must stop invoking the deleted commands.

- [ ] **Step 1: Import Manager.** Change `use serde::Serialize;` line area — add after it:

```rust
use tauri::Manager;
```

- [ ] **Step 2: Add the resolver** — insert directly BEFORE `fn is_private_ipv4`:

```rust
// Resources live under resource_dir() in installed builds; during `tauri dev`
// resolution can differ, so fall back to the source tree. parts is the path
// under resources/, e.g. ["python-runtime", "python.exe"].
fn bundled_resource(app: &tauri::AppHandle, parts: &[&str]) -> Result<PathBuf, String> {
    let rel: PathBuf = parts.iter().collect();
    if let Ok(dir) = app.path().resource_dir() {
        let p = dir.join("resources").join(&rel);
        if p.exists() {
            return Ok(p);
        }
    }
    let dev = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources").join(&rel);
    if dev.exists() {
        return Ok(dev);
    }
    Err(format!(
        "Bundled resource missing ({}) — run prepare-python.ps1 in bbr_muiltiplayer_tauri.",
        rel.display()
    ))
}

fn bundled_python(app: &tauri::AppHandle) -> Result<String, String> {
    bundled_resource(app, &["python-runtime", "python.exe"]).map(|p| p.to_string_lossy().to_string())
}
```

- [ ] **Step 3: Delete `py_program()`** (whole function) and **delete `install_python` and `install_vgamepad`** (whole functions).

- [ ] **Step 4: `install_vigembus` runs the bundled setup.** Replace its body:

```rust
#[tauri::command]
async fn install_vigembus(app: tauri::AppHandle) -> Result<String, String> {
    let setup = bundled_resource(&app, &["vigembus", "ViGEmBus_Setup.exe"])?;
    // Start-Process handles the UAC elevation prompt; a direct spawn would
    // fail with ERROR_ELEVATION_REQUIRED.
    let path = setup.to_string_lossy().replace('\'', "''");
    let script = format!("Start-Process -FilePath '{path}'; 'LAUNCHED'");
    let out = run_text("powershell", &["-NoProfile", "-Command", &script], None)?;
    if out.contains("LAUNCHED") {
        Ok("ViGEmBus installer launched — finish its wizard (accept the driver prompt), the check turns green automatically.".to_string())
    } else {
        Err(format!("Could not launch the bundled ViGEmBus installer: {out}"))
    }
}
```

- [ ] **Step 5: `check_environment` uses the bundle.** Change the signature and the python/vgamepad checks:

```rust
#[tauri::command]
async fn check_environment(app: tauri::AppHandle, game_exe: String) -> EnvStatus {
    let python = match bundled_python(&app) {
        Ok(p) => {
            let ver = run_text(&p, &["--version"], None).unwrap_or_default();
            Check {
                ok: true,
                message: if ver.is_empty() {
                    "Bundled inside app".to_string()
                } else {
                    format!("Bundled inside app ({})", ver.lines().next().unwrap_or("").trim())
                },
            }
        }
        Err(e) => Check { ok: false, message: e },
    };
```

and the vgamepad check block becomes (drop `-3`, use the bundle; keep the runtime-assembled marker):

```rust
    let vgamepad_text = match bundled_python(&app) {
        Ok(p) => run_text(
            &p,
            &[
                "-c",
                // The success marker is concatenated at runtime: Python tracebacks
                // echo this source line, so a literal marker would appear in the
                // FAILURE output too and fool the contains() check below.
                "import vgamepad as vg; p=vg.VX360Gamepad(); p.update(); print('VGAMEPAD_' + 'READY')",
            ],
            None,
        ),
        Err(e) => Err(e),
    };
```

(The `let pyp = py_program();` line at the top of the function is deleted; the rest of the function — vigem check, game check, struct build — is unchanged.)

- [ ] **Step 6: `start_services` spawns with the bundle.** Add `app: tauri::AppHandle` as the FIRST parameter; replace `let pyp = py_program();` with:

```rust
    let pyp = bundled_python(&app)?;
```

and change both spawn arg lists to drop the launcher flag: Flask `cmd.args(["app.py"])` (was `["-3", "app.py"]`); agent args become:

```rust
        .args([
            &agent_path_text,
            "--mode",
            "gamepad",
            "--signal",
            &signal_for_host,
            "--room",
            &clean_room,
        ])
```

- [ ] **Step 7: Handler list.** In `generate_handler!` remove `install_python,` and `install_vgamepad,` (keep `install_vigembus`).

- [ ] **Step 8: Compile + tests**

Run (in `src-tauri`): `cargo test`
Expected: `8 passed`, no errors, no dead-code warnings (py_program gone).

- [ ] **Step 9: Commit**

```powershell
git add bbr_muiltiplayer_tauri/src-tauri/src/lib.rs
git commit -m "feat: all python spawns use the bundled runtime; offline vigembus installer"
```

---

### Task 3: Frontend — drop the deleted installers

**Files:**
- Modify: `bbr_muiltiplayer_tauri/src/main.js`

**Interfaces:**
- Consumes: commands from Task 2 (`install_python`/`install_vgamepad` no longer exist — invoking them would throw).

- [ ] **Step 1: INSTALL_COMMANDS** — replace with:

```js
const INSTALL_COMMANDS = {
  vigembus: "install_vigembus",
  lan: "enable_lan_access"
};
```

- [ ] **Step 2: renderChecks rows** — Python and vgamepad lose their install kinds:

```js
  const rows = [
    ["Python", status.python, null],
    ["Local web app", status.local_web, null],
    ["ViGEmBus", status.vigem, "vigembus"],
    ["vgamepad", status.vgamepad, null],
    ["Game", status.game_exe, null]
  ];
```

- [ ] **Step 3: remove the Python gating.** In the row-render map, delete the `const pythonOk = status.python.ok;` line (top of `renderChecks`) and replace the button block:

```js
      let installBtn = "";
      if (!item.ok && install) {
        const label = install === "lan" ? "Enable" : "Install";
        installBtn = `<button class="tile-install" data-install="${install}">${label}</button>`;
      }
```

- [ ] **Step 4: watchInstall condition** — replace the `done` line:

```js
    const done = lastEnv && lastEnv.vigem.ok && lastEnv.vgamepad.ok;
```

and its success log with `log("Install complete — driver checks are green.");`

- [ ] **Step 5: Verify**

Run (in `bbr_muiltiplayer_tauri`): `node --check src/main.js` → no output.
Also: `Select-String -Path src/main.js -Pattern "install_python|install_vgamepad|pythonOk"` → no matches.

- [ ] **Step 6: Commit**

```powershell
git add bbr_muiltiplayer_tauri/src/main.js
git commit -m "feat: python and vgamepad tiles are bundled - no install buttons"
```

---

### Task 4: Docs + third-party notices

**Files:**
- Modify: `README.md`, `github_public_updates/README.md`
- Modify: `docs/DEVELOPMENT.md`
- Create: `bbr_muiltiplayer_tauri/THIRD-PARTY.md`

- [ ] **Step 1: README (both copies)** — replace the "What the host needs" bullets about prerequisites with:

```markdown
Don't worry about technical prerequisites — **everything is built into the app**: it ships its own Python runtime and virtual-controller stack, so there is nothing to download. The app checks everything on launch; the only install it ever asks for is the **ViGEmBus driver** (one click, one wizard, bundled inside the app — works offline).
```

(Keep the BBR Manager v3 game requirement bullets unchanged.) Apply the same edit to `github_public_updates/README.md`.

- [ ] **Step 2: DEVELOPMENT.md** — append:

```markdown
## Bundled Python runtime (added 2026-07-07)

The app ships python.org embeddable Python 3.14.3 with Flask/Flask-SocketIO/vgamepad preinstalled, plus the ViGEmBus 1.22.0 setup exe, under `src-tauri/resources/` (git-ignored). `prepare-python.ps1` assembles both; it runs automatically via `beforeDevCommand`/`beforeBuildCommand` (`-IfMissing` makes it a fast no-op). All Python spawns use the bundled `python.exe` (no `py -3`, no user Python). `install_python`/`install_vgamepad` commands were removed; `install_vigembus` launches the bundled setup offline.
```

- [ ] **Step 3: THIRD-PARTY.md**:

```markdown
# Third-party components bundled with BBR Muiltiplayer Host

- **Python 3.14.3 (embeddable)** — © Python Software Foundation, PSF License. https://www.python.org/
- **ViGEmBus 1.22.0 setup** — © Nefarius Software Solutions e.U., BSD-3-Clause. https://github.com/nefarius/ViGEmBus
- **Python packages** (installed into the bundled runtime): Flask (BSD-3), Flask-SocketIO (MIT), python-socketio (MIT), simple-websocket (MIT), vgamepad (MIT, bundles ViGEmClient).
```

- [ ] **Step 4: Commit**

```powershell
git add README.md github_public_updates/README.md docs/DEVELOPMENT.md bbr_muiltiplayer_tauri/THIRD-PARTY.md
git commit -m "docs: bundled runtime - user installs nothing but the game"
```

---

### Task 5: End-to-end verification + release build

- [ ] **Step 1: Dev smoke.** `npm run tauri dev` (background). Expected on this machine: Python tile green "Bundled inside app (Python 3.14.3)" with NO install button; vgamepad green, NO button; ViGEmBus green (driver fixed earlier).

- [ ] **Step 2: Local-mode Start with the bundle.** In the app: 📶 Local → Start. Expected log: "Flask started on 8080 (LAN mode, public http://...)" + agent started. Verify from shell: `curl.exe -s http://127.0.0.1:8080/health` returns `{"ok":true,...}` — this proves Flask runs on the BUNDLED interpreter (user Python no longer involved). Stop services after.

- [ ] **Step 3: Offline-installer sanity.** Click Install on ViGEmBus tile (should launch instantly from disk — cancel the wizard; driver already fine).

- [ ] **Step 4: cargo test** → `8 passed`.

- [ ] **Step 5: Release build.** `npm run tauri build -- --bundles nsis,msi` → 2 bundles; check sizes (expect ~20-30 MB each); confirm `python-runtime` and `vigembus` folders exist inside the built app resources (`src-tauri\target\release\resources\` or unpacked bundle dir).

- [ ] **Step 6: Final commit** (anything remaining) + report installer paths.
