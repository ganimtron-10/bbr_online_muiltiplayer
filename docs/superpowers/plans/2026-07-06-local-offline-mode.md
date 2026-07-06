# Local Offline Multiplayer Mode Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an Online / Local mode toggle to the Tauri host app; Local mode runs everything on the host PC so players join over the same Wi-Fi/hotspot with zero internet, at 1080p60.

**Architecture:** Reuse the bundled Flask server (already a full signaling server bound to `0.0.0.0:8080`) as the LAN server. `start_services` gains a `mode`; in local mode Flask gets `PUBLIC_URL=http://<lan-ip>:8080` + `LAN_MODE=1`, the host page stays on `127.0.0.1` (secure context for screen capture), and the invite becomes `http://<lan-ip>:8080/play/ROOM`. New Rust commands detect the LAN IP and manage a firewall rule. Templates emit `iceServers: []` in LAN mode; host page gains a LAN Ultra quality profile.

**Tech Stack:** Tauri 2 (Rust), vanilla JS frontend, Flask + Socket.IO (bundled, Python), PowerShell for system queries.

**Spec:** `docs/superpowers/specs/2026-07-06-local-offline-mode-design.md`

## Global Constraints

- Online mode behavior must remain byte-for-byte identical (same start args, URLs, checks, modals).
- Firewall rule display name, exactly: `BBR Muiltiplayer Host (TCP 8080)` — inbound, TCP, port 8080 only.
- Host page URL in local mode: `http://127.0.0.1:8080/host/<ROOM>?signal=http://127.0.0.1:8080&lan=1`.
- Player invite in local mode: `http://<lan-ip>:8080/play/<ROOM>`.
- LAN Ultra profile: 1920×1080, 60 fps, 8,000,000 bps (relayed 6,000,000), localStorage key `bbr.qualityMode.lan`, default only when `lan=1`.
- localStorage key for the mode: `mode`, values `online` (default) / `local`.
- The VPS copies in `online/` are NOT touched by this feature.
- All work happens in `bbr_muiltiplayer_tauri/` (plus docs). Working directory for `cargo` commands: `bbr_muiltiplayer_tauri/src-tauri`; for `node`/`npm`: `bbr_muiltiplayer_tauri`.

---

### Task 1: Rust pure helpers (IP pick + URL build) with tests

**Files:**
- Modify: `bbr_muiltiplayer_tauri/src-tauri/src/lib.rs` (add helpers near top, tests module at bottom)

**Interfaces:**
- Produces: `fn is_private_ipv4(ip: &str) -> bool`; `fn pick_lan_ip(candidates: &[(String, String)]) -> Option<(String, String)>` returning `(ip, label)` where label ∈ {"Windows hotspot", "Wi-Fi", "LAN"}; `fn build_urls(room: &str, signal: &str, lan_ip: Option<&str>) -> (String, String)` returning `(host_url, player_url)`. Tasks 2–3 call these.

- [ ] **Step 0: Ensure git exists (one-time)**

```powershell
Set-Location "c:\Users\someless\Desktop\BBR ONLINE MULTIPLAYER"
if (-not (Test-Path .git)) { git init; git add .; git commit -m "chore: baseline before local offline mode" }
```

- [ ] **Step 1: Write the failing tests** — append to the END of `lib.rs`:

```rust
#[cfg(test)]
mod tests {
    use super::*;

    fn c(ip: &str, alias: &str) -> (String, String) {
        (ip.to_string(), alias.to_string())
    }

    #[test]
    fn private_ranges() {
        assert!(is_private_ipv4("192.168.1.5"));
        assert!(is_private_ipv4("10.0.0.2"));
        assert!(is_private_ipv4("172.16.0.1"));
        assert!(is_private_ipv4("172.31.255.1"));
        assert!(!is_private_ipv4("172.32.0.1"));
        assert!(!is_private_ipv4("8.8.8.8"));
        assert!(!is_private_ipv4("169.254.10.1"));
        assert!(!is_private_ipv4("127.0.0.1"));
        assert!(!is_private_ipv4("not-an-ip"));
    }

    #[test]
    fn hotspot_wins_over_wifi() {
        let picked = pick_lan_ip(&[
            c("192.168.1.20", "Wi-Fi"),
            c("192.168.137.1", "Local Area Connection* 12"),
        ])
        .unwrap();
        assert_eq!(picked, ("192.168.137.1".to_string(), "Windows hotspot".to_string()));
    }

    #[test]
    fn wifi_wins_over_ethernet() {
        let picked = pick_lan_ip(&[
            c("192.168.1.10", "Ethernet"),
            c("192.168.1.20", "Wi-Fi"),
        ])
        .unwrap();
        assert_eq!(picked, ("192.168.1.20".to_string(), "Wi-Fi".to_string()));
    }

    #[test]
    fn wlan_alias_counts_as_wifi() {
        let picked = pick_lan_ip(&[c("10.42.0.7", "WLAN")]).unwrap();
        assert_eq!(picked.1, "Wi-Fi");
    }

    #[test]
    fn ethernet_fallback_labelled_lan() {
        let picked = pick_lan_ip(&[c("10.1.2.3", "Ethernet 2")]).unwrap();
        assert_eq!(picked, ("10.1.2.3".to_string(), "LAN".to_string()));
    }

    #[test]
    fn no_usable_ip() {
        assert!(pick_lan_ip(&[c("169.254.1.1", "Ethernet"), c("127.0.0.1", "Loopback")]).is_none());
        assert!(pick_lan_ip(&[]).is_none());
    }

    #[test]
    fn urls_online() {
        let (host, player) = build_urls("BBR001", "https://2play.someless.top", None);
        assert_eq!(host, "http://127.0.0.1:8080/host/BBR001?signal=https://2play.someless.top");
        assert_eq!(player, "https://2play.someless.top/play/BBR001");
    }

    #[test]
    fn urls_local() {
        let (host, player) = build_urls("BBR001", "", Some("192.168.137.1"));
        assert_eq!(host, "http://127.0.0.1:8080/host/BBR001?signal=http://127.0.0.1:8080&lan=1");
        assert_eq!(player, "http://192.168.137.1:8080/play/BBR001");
    }
}
```

- [ ] **Step 2: Run tests to verify they fail**

Run (in `bbr_muiltiplayer_tauri/src-tauri`): `cargo test`
Expected: compile error — `is_private_ipv4`, `pick_lan_ip`, `build_urls` not found.

- [ ] **Step 3: Implement the helpers** — insert into `lib.rs` directly BEFORE `fn local_port_open(port: u16) -> bool {`:

```rust
fn is_private_ipv4(ip: &str) -> bool {
    let octets: Vec<u8> = ip.split('.').filter_map(|p| p.parse().ok()).collect();
    if octets.len() != 4 {
        return false;
    }
    match octets[0] {
        10 => true,
        172 => (16..=31).contains(&octets[1]),
        192 => octets[1] == 168,
        _ => false,
    }
}

// Candidates are (ipv4, interface alias) pairs from Windows. Preference:
// Windows Mobile Hotspot subnet, then a wireless adapter, then any private IP.
fn pick_lan_ip(candidates: &[(String, String)]) -> Option<(String, String)> {
    let usable: Vec<&(String, String)> = candidates
        .iter()
        .filter(|(ip, _)| is_private_ipv4(ip))
        .collect();
    if let Some((ip, _)) = usable.iter().find(|(ip, _)| ip.starts_with("192.168.137.")) {
        return Some((ip.clone(), "Windows hotspot".to_string()));
    }
    let is_wifi = |alias: &str| {
        let a = alias.to_lowercase();
        a.contains("wi-fi") || a.contains("wifi") || a.contains("wlan") || a.contains("wireless")
    };
    if let Some((ip, _)) = usable.iter().find(|(_, alias)| is_wifi(alias)) {
        return Some((ip.clone(), "Wi-Fi".to_string()));
    }
    usable.first().map(|(ip, _)| (ip.clone(), "LAN".to_string()))
}

fn build_urls(room: &str, signal: &str, lan_ip: Option<&str>) -> (String, String) {
    match lan_ip {
        Some(ip) => (
            format!("http://127.0.0.1:8080/host/{room}?signal=http://127.0.0.1:8080&lan=1"),
            format!("http://{ip}:8080/play/{room}"),
        ),
        None => (
            format!("http://127.0.0.1:8080/host/{room}?signal={signal}"),
            format!("{signal}/play/{room}"),
        ),
    }
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `cargo test`
Expected: `test result: ok. 8 passed` (warnings about unused functions are fine at this stage).

- [ ] **Step 5: Commit**

```powershell
git add bbr_muiltiplayer_tauri/src-tauri/src/lib.rs
git commit -m "feat: LAN ip selection and mode-aware url builders with tests"
```

---

### Task 2: Rust commands — lan_info, firewall_status, enable_lan_access

**Files:**
- Modify: `bbr_muiltiplayer_tauri/src-tauri/src/lib.rs`

**Interfaces:**
- Consumes: `pick_lan_ip` (Task 1).
- Produces: Tauri commands `lan_info() -> LanInfo {ip: Option<String>, label: String}`, `firewall_status() -> bool`, `enable_lan_access() -> Result<String, String>`; plus `fn lan_info_impl() -> LanInfo` used by Task 3. Frontend (Task 7) invokes all three by these exact names.

- [ ] **Step 1: Add the LanInfo struct and impl** — insert directly AFTER the `build_urls` function from Task 1:

```rust
#[derive(Serialize, Clone)]
struct LanInfo {
    ip: Option<String>,
    label: String,
}

fn lan_info_impl() -> LanInfo {
    let out = run_text(
        "powershell",
        &[
            "-NoProfile",
            "-Command",
            "Get-NetIPConfiguration -ErrorAction SilentlyContinue | Where-Object { $_.NetAdapter.Status -eq 'Up' } | ForEach-Object { foreach ($a in $_.IPv4Address) { \"$($a.IPAddress)|$($_.InterfaceAlias)\" } }",
        ],
        None,
    )
    .unwrap_or_default();
    let candidates: Vec<(String, String)> = out
        .lines()
        .filter_map(|line| {
            let (ip, alias) = line.trim().split_once('|')?;
            Some((ip.trim().to_string(), alias.trim().to_string()))
        })
        .collect();
    match pick_lan_ip(&candidates) {
        Some((ip, label)) => LanInfo { ip: Some(ip), label },
        None => LanInfo {
            ip: None,
            label: "No network detected".to_string(),
        },
    }
}

#[tauri::command]
fn lan_info() -> LanInfo {
    lan_info_impl()
}

const FIREWALL_RULE: &str = "BBR Muiltiplayer Host (TCP 8080)";

#[tauri::command]
fn firewall_status() -> bool {
    let script = format!(
        "if (Get-NetFirewallRule -DisplayName '{FIREWALL_RULE}' -ErrorAction SilentlyContinue) {{ 'YES' }}"
    );
    run_text("powershell", &["-NoProfile", "-Command", &script], None)
        .map(|s| s.contains("YES"))
        .unwrap_or(false)
}

#[tauri::command]
fn enable_lan_access() -> Result<String, String> {
    // Elevation happens in a child powershell (UAC prompt); '' escapes quotes
    // inside the single-quoted -Command argument.
    let script = format!(
        "try {{ Start-Process powershell -Verb RunAs -ArgumentList '-NoProfile','-WindowStyle','Hidden','-Command','New-NetFirewallRule -DisplayName ''{FIREWALL_RULE}'' -Direction Inbound -Action Allow -Protocol TCP -LocalPort 8080 | Out-Null' -ErrorAction Stop; 'LAUNCHED' }} catch {{ \"CANCELLED: $($_.Exception.Message)\" }}"
    );
    let out = run_text("powershell", &["-NoProfile", "-Command", &script], None)?;
    if out.contains("LAUNCHED") {
        Ok("Windows will ask for permission — click Yes. The LAN tile turns green automatically.".to_string())
    } else {
        Err("Permission was declined — click Enable again and choose Yes so players can connect.".to_string())
    }
}
```

- [ ] **Step 2: Register the commands** — in `pub fn run()`, extend `generate_handler!`:

```rust
        .invoke_handler(tauri::generate_handler![
            check_environment,
            start_services,
            stop_services,
            open_url,
            launch_game,
            service_status,
            connectivity,
            game_status,
            install_python,
            install_vigembus,
            install_vgamepad,
            lan_info,
            firewall_status,
            enable_lan_access
        ])
```

- [ ] **Step 3: Verify it compiles and existing tests still pass**

Run: `cargo test`
Expected: `8 passed`, no compile errors.

- [ ] **Step 4: Smoke-test the detection on this machine**

Run: `powershell -NoProfile -Command "Get-NetIPConfiguration -ErrorAction SilentlyContinue | Where-Object { $_.NetAdapter.Status -eq 'Up' } | ForEach-Object { foreach ($a in $_.IPv4Address) { \"$($a.IPAddress)|$($_.InterfaceAlias)\" } }"`
Expected: at least one `IP|Alias` line matching this PC's network.

- [ ] **Step 5: Commit**

```powershell
git add bbr_muiltiplayer_tauri/src-tauri/src/lib.rs
git commit -m "feat: lan_info, firewall_status and enable_lan_access commands"
```

---

### Task 3: start_services gains a mode

**Files:**
- Modify: `bbr_muiltiplayer_tauri/src-tauri/src/lib.rs:352-430` (`start_services`)

**Interfaces:**
- Consumes: `lan_info_impl`, `build_urls` (Tasks 1–2).
- Produces: `start_services(state, signal_url: String, room: String, mode: String)` — `mode` is `"online"` or `"local"`. Frontend invokes with `{ signalUrl, room, mode }`. Returns the existing `ServiceStatus` (unchanged shape).

- [ ] **Step 1: Replace the whole `start_services` function** with:

```rust
#[tauri::command]
fn start_services(
    state: tauri::State<'_, Mutex<ProcessState>>,
    signal_url: String,
    room: String,
    mode: String,
) -> Result<ServiceStatus, String> {
    let clean_room = room.trim().to_uppercase();
    if clean_room.is_empty() {
        return Err("Room code is required.".to_string());
    }

    let local_mode = mode.trim().eq_ignore_ascii_case("local");

    let signal = signal_url.trim().trim_end_matches('/').to_string();
    if !local_mode && signal.is_empty() {
        return Err("Signal URL is required.".to_string());
    }

    let lan_ip: Option<String> = if local_mode {
        match lan_info_impl().ip {
            Some(ip) => Some(ip),
            None => {
                return Err(
                    "No Wi-Fi or hotspot network detected. Connect this PC to a Wi-Fi or hotspot first."
                        .to_string(),
                )
            }
        }
    } else {
        None
    };

    // What players use to reach the server; Flask also prints it into invite links.
    let public_url = match &lan_ip {
        Some(ip) => format!("http://{ip}:8080"),
        None => signal.clone(),
    };
    // Where the host page and input agent reach signaling; local play stays on loopback.
    let signal_for_host = if local_mode {
        "http://127.0.0.1:8080".to_string()
    } else {
        signal.clone()
    };

    let mut guard = state.lock().map_err(|_| "Process state lock failed")?;
    if let Some(mut child) = guard.agent.take() {
        let _ = child.kill();
    }
    kill_port(28999);

    let local_web_dir = write_bundled_local_web()?;
    let local_web_dir_text = local_web_dir.to_string_lossy().to_string();

    let pyp = py_program();
    // Always restart Flask so PUBLIC_URL / LAN_MODE match the selected mode.
    if let Some(mut child) = guard.flask.take() {
        let _ = child.kill();
    }
    kill_port(8080);
    let flask_msg = {
        let mut cmd = Command::new(&pyp);
        cmd.args(["-3", "app.py"])
            .current_dir(&local_web_dir_text)
            .env("PORT", "8080")
            .env("PUBLIC_URL", &public_url)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        if local_mode {
            cmd.env("LAN_MODE", "1");
        }
        let child = hidden(&mut cmd)
            .spawn()
            .map_err(|e| format!("Could not start Flask app: {e}"))?;
        guard.flask = Some(child);
        if local_mode {
            format!("Flask started on 8080 (LAN mode, public {public_url})")
        } else {
            "Flask started on 8080".to_string()
        }
    };

    let agent_path = write_bundled_agent()?;
    let agent_path_text = agent_path.to_string_lossy().to_string();
    let agent_cwd = agent_path
        .parent()
        .map(|p| p.to_path_buf())
        .unwrap_or_else(|| std::env::temp_dir());

    let mut agent_cmd = Command::new(&pyp);
    agent_cmd
        .args([
            "-3",
            &agent_path_text,
            "--mode",
            "gamepad",
            "--signal",
            &signal_for_host,
            "--room",
            &clean_room,
        ])
        .current_dir(agent_cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    let agent = hidden(&mut agent_cmd)
        .spawn()
        .map_err(|e| format!("Could not start gamepad input agent: {e}"))?;
    guard.agent = Some(agent);

    let (host_url, player_url) = build_urls(&clean_room, &signal_for_host, lan_ip.as_deref());

    Ok(ServiceStatus {
        flask: flask_msg,
        agent: "Gamepad input agent started on 28999".to_string(),
        host_url,
        player_url,
    })
}
```

Note the one deliberate behavior change for BOTH modes: Flask is now always restarted on Start (previously reused if running) so its env always matches the mode. The returned online URLs are identical to before (Task 1 test `urls_online` proves the format).

- [ ] **Step 2: Verify compile + tests**

Run: `cargo test`
Expected: `8 passed`.

- [ ] **Step 3: Commit**

```powershell
git add bbr_muiltiplayer_tauri/src-tauri/src/lib.rs
git commit -m "feat: start_services local mode - lan public url, LAN_MODE env, loopback signaling"
```

---

### Task 4: Bundled Flask + templates — LAN_MODE → no ICE servers

**Files:**
- Modify: `bbr_muiltiplayer_tauri/src-tauri/resources/local/app.py`
- Modify: `bbr_muiltiplayer_tauri/src-tauri/resources/local/templates/host.html:9-23`
- Modify: `bbr_muiltiplayer_tauri/src-tauri/resources/local/templates/player.html:9-23`

**Interfaces:**
- Consumes: `LAN_MODE=1` env set by Task 3.
- Produces: templates receive `lan_mode` bool; in LAN mode both pages define `window.BBR_RTC_CONFIG = { iceServers: [] }` (hook already read by `host.js`/`player.js` `rtcConfig()`).

- [ ] **Step 1: app.py — read the env.** After the line `MAX_REMOTE_PLAYERS = int(os.environ.get("MAX_REMOTE_PLAYERS", "3"))` add:

```python
LAN_MODE = os.environ.get("LAN_MODE", "") == "1"
```

- [ ] **Step 2: app.py — pass it to both templates.** Replace the two render calls:

```python
@app.get("/host/<room>")
def host(room: str):
    return render_template("host.html", room_code=room.upper(), public_url=PUBLIC_URL, lan_mode=LAN_MODE)


@app.get("/play/<room>")
def play(room: str):
    return render_template("player.html", room_code=room.upper(), public_url=PUBLIC_URL, lan_mode=LAN_MODE)
```

- [ ] **Step 3: host.html — make the RTC config conditional.** Replace the `<script>window.BBR_RTC_CONFIG = ...</script>` block (lines 9–23) with:

```html
    <script>
      {% if lan_mode %}
      window.BBR_RTC_CONFIG = { iceServers: [] };
      {% else %}
      window.BBR_RTC_CONFIG = {
        iceServers: [
          { urls: "stun:stun.l.google.com:19302" },
          {
            urls: [
              "turn:2play.someless.top:3478?transport=udp",
              "turn:2play.someless.top:3478?transport=tcp"
            ],
            username: "bbr",
            credential: "db8b7c6a319cdacdd32f00aa153667b6"
          }
        ]
      };
      {% endif %}
    </script>
```

- [ ] **Step 4: player.html — the exact same replacement** (its lines 9–23 are identical).

- [ ] **Step 5: Verify Python syntax + template rendering**

Run (in `bbr_muiltiplayer_tauri/src-tauri/resources/local`):
`py -3 -m py_compile app.py`
Expected: no output (success).
Then render-check both templates:
`py -3 -c "import os; os.environ['LAN_MODE']='1'; import app; c=app.app.test_client(); h=c.get('/host/TEST').data.decode(); p=c.get('/play/TEST').data.decode(); assert 'iceServers: []' in h and 'turn:' not in h, 'host template wrong'; assert 'iceServers: []' in p and 'turn:' not in p, 'player template wrong'; print('LAN render OK')"`
Expected: `LAN render OK` (requires `py -3 -m pip install flask flask-socketio` already present — it is, the app runs on this machine).

- [ ] **Step 6: Commit**

```powershell
git add bbr_muiltiplayer_tauri/src-tauri/resources/local
git commit -m "feat: LAN_MODE drops STUN/TURN so offline hotspot connects instantly"
```

---

### Task 5: host.js — LAN Ultra profile + LAN defaults

**Files:**
- Modify: `bbr_muiltiplayer_tauri/src-tauri/resources/local/static/host.js`

**Interfaces:**
- Consumes: `lan=1` query param (set by Task 3's host URL).
- Produces: `lanUltra` entry in `QUALITY_PROFILES`; dropdown option injected at runtime; per-mode localStorage key `bbr.qualityMode.lan`.

- [ ] **Step 1: LAN flag + storage key.** After `const roomCode = getRoomCode();` (line 3) add:

```js
const LAN_MODE = new URL(location.href).searchParams.get("lan") === "1";
const QUALITY_KEY = LAN_MODE ? "bbr.qualityMode.lan" : "bbr.qualityMode";
```

- [ ] **Step 2: Add the profile.** Inside `QUALITY_PROFILES`, before `mobile:`, add:

```js
  lanUltra: {
    label: "LAN Ultra - same Wi-Fi",
    width: 1920,
    height: 1080,
    fps: 60,
    bitrate: 8000000,
    relayedBitrate: 6000000
  },
```

- [ ] **Step 3: Inject the option and default per mode.** Replace the line
`els.qualityMode.value = localStorage.getItem("bbr.qualityMode") || "mobile";` with:

```js
if (LAN_MODE) {
  const lanOption = document.createElement("option");
  lanOption.value = "lanUltra";
  lanOption.textContent = "LAN Ultra - 1080p60";
  els.qualityMode.prepend(lanOption);
}
els.qualityMode.value = localStorage.getItem(QUALITY_KEY) || (LAN_MODE ? "lanUltra" : "mobile");
```

- [ ] **Step 4: Persist to the per-mode key.** In the `qualityMode` change handler replace
`localStorage.setItem("bbr.qualityMode", els.qualityMode.value);` with:

```js
  localStorage.setItem(QUALITY_KEY, els.qualityMode.value);
```

- [ ] **Step 5: Toast text.** In `showQualityToast()`, add to the object literal (before `mobile:`):

```js
    lanUltra: "LAN Ultra: full 1080p 60 FPS for same-network play.",
```

- [ ] **Step 6: Verify syntax**

Run (in `bbr_muiltiplayer_tauri`): `node --check src-tauri/resources/local/static/host.js`
Expected: no output (success).

- [ ] **Step 7: Commit**

```powershell
git add bbr_muiltiplayer_tauri/src-tauri/resources/local/static/host.js
git commit -m "feat: LAN Ultra 1080p60 quality profile, default when lan=1"
```

---

### Task 6: Tauri UI markup + styles (toggle, LAN field, confirm modal)

**Files:**
- Modify: `bbr_muiltiplayer_tauri/src/index.html`
- Modify: `bbr_muiltiplayer_tauri/src/styles.css`

**Interfaces:**
- Produces element ids consumed by Task 7: `modeOnline`, `modeLocal`, `signalField`, `lanField`, `lanAddress`, `appTagline`, `modalCancel`. CSS classes: `.hidden`, `.mode-toggle`, `.mode-btn(.active)`, `.hint`, `.status-grid.six`, `.modal-actions`.

- [ ] **Step 1: index.html — tag the tagline and add the toggle.** Replace:

```html
        <div>
          <h1>BBR Muiltiplayer Host</h1>
          <p class="subtle">Host split-screen races online from this PC.</p>
        </div>
```

with:

```html
        <div>
          <h1>BBR Muiltiplayer Host</h1>
          <p class="subtle" id="appTagline">Host split-screen races online from this PC.</p>
        </div>

        <div class="mode-toggle">
          <button id="modeOnline" type="button" class="mode-btn active">🌐 Online</button>
          <button id="modeLocal" type="button" class="mode-btn">📶 Local</button>
        </div>
```

- [ ] **Step 2: index.html — id the signal field and add the LAN field.** Replace:

```html
        <label>
          Signal server
          <input id="signalUrl" spellcheck="false" readonly />
        </label>
```

with:

```html
        <label id="signalField">
          Signal server
          <input id="signalUrl" spellcheck="false" readonly />
        </label>

        <label id="lanField" class="hidden">
          Local address (players connect here)
          <input id="lanAddress" spellcheck="false" readonly value="Detecting…" />
          <small class="hint">Connect all players to the same Wi-Fi or hotspot as this PC.</small>
        </label>
```

- [ ] **Step 3: index.html — modal gains a Cancel button.** Replace:

```html
      <div class="modal-card" id="modalCard">
        <h3 id="modalTitle">Warning</h3>
        <p id="modalText"></p>
        <button id="modalOk">OK</button>
      </div>
```

with:

```html
      <div class="modal-card" id="modalCard">
        <h3 id="modalTitle">Warning</h3>
        <p id="modalText"></p>
        <div class="modal-actions">
          <button id="modalOk">OK</button>
          <button id="modalCancel" class="secondary hidden">Cancel</button>
        </div>
      </div>
```

- [ ] **Step 4: styles.css — append at the end of the file:**

```css
.hidden {
  display: none;
}

.mode-toggle {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 4px;
  padding: 4px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--panel-2);
}

.mode-btn {
  min-height: 30px;
  border-radius: 6px;
  border-color: transparent;
  background: transparent;
  color: var(--muted);
  font-weight: 800;
}

.mode-btn.active {
  background: var(--accent);
  color: #06130d;
}

.hint {
  color: var(--muted);
  font-size: 10.5px;
  font-weight: 400;
  line-height: 1.3;
}

.status-grid.six {
  grid-template-columns: repeat(6, minmax(0, 1fr));
}

.modal-actions {
  display: flex;
  justify-content: center;
  gap: 8px;
}
```

- [ ] **Step 5: Commit**

```powershell
git add bbr_muiltiplayer_tauri/src/index.html bbr_muiltiplayer_tauri/src/styles.css
git commit -m "feat: mode toggle, LAN address field and confirm-capable modal markup"
```

---

### Task 7: main.js — mode logic, LAN tile, per-mode connectivity

**Files:**
- Modify: `bbr_muiltiplayer_tauri/src/main.js`

**Interfaces:**
- Consumes: ids/classes from Task 6; commands `lan_info`, `firewall_status`, `enable_lan_access` (Task 2); `start_services(..., mode)` (Task 3).
- Produces: localStorage key `mode` (`online`/`local`).

- [ ] **Step 1: els additions.** In the `els` object add:

```js
  modeOnline: document.querySelector("#modeOnline"),
  modeLocal: document.querySelector("#modeLocal"),
  signalField: document.querySelector("#signalField"),
  lanField: document.querySelector("#lanField"),
  lanAddress: document.querySelector("#lanAddress"),
  appTagline: document.querySelector("#appTagline"),
  modalCancel: document.querySelector("#modalCancel"),
```

- [ ] **Step 2: mode state.** After `let gameRunning = false;` add:

```js
let mode = localStorage.getItem("mode") === "local" ? "local" : "online";
let lastLan = { ip: null, label: "" };
let firewallOk = false;
```

- [ ] **Step 3: confirm-capable modal.** Replace the whole block

```js
let modalKind = "";
els.modalOk.addEventListener("click", hideModal);

function showModal(kind, tone, title, text) {
  modalKind = kind;
  els.modalCard.className = `modal-card ${tone}`;
  els.modalTitle.textContent = title;
  els.modalText.textContent = text;
  els.modal.classList.remove("hidden");
}
```

with:

```js
let modalKind = "";
let modalConfirmFn = null;
els.modalOk.addEventListener("click", () => {
  const run = modalConfirmFn;
  hideModal();
  if (run) run();
});
els.modalCancel.addEventListener("click", () => hideModal());

function showModal(kind, tone, title, text, confirmFn = null) {
  modalKind = kind;
  modalConfirmFn = confirmFn;
  els.modalCard.className = `modal-card ${tone}`;
  els.modalTitle.textContent = title;
  els.modalText.textContent = text;
  els.modalOk.textContent = confirmFn ? "Yes" : "OK";
  els.modalCancel.classList.toggle("hidden", !confirmFn);
  els.modal.classList.remove("hidden");
}
```

and in `hideModal` add `modalConfirmFn = null;` after `modalKind = "";`.

- [ ] **Step 4: mode switching + LAN refresh.** After the `els.regenRoomBtn.addEventListener(...)` line add listeners, and add the functions after `hostNameValue()`:

```js
els.modeOnline.addEventListener("click", () => requestMode("online"));
els.modeLocal.addEventListener("click", () => requestMode("local"));
```

```js
function requestMode(next) {
  if (next === mode) return;
  if (uiState === "running" || uiState === "partial" || uiState === "starting") {
    showModal(
      "mode",
      "warn",
      "Switch mode?",
      "Services will stop and all players will disconnect.",
      async () => {
        await stopForModeSwitch();
        applyMode(next);
      }
    );
    return;
  }
  applyMode(next);
}

async function stopForModeSwitch() {
  setUiState("stopping");
  try {
    log(await invoke("stop_services"));
  } catch (error) {
    log(`Stop failed: ${error}`);
  }
  clearUrls();
  els.summary.textContent = "Services stopped";
  setUiState("stopped");
}

function applyMode(next) {
  mode = next;
  localStorage.setItem("mode", mode);
  const local = mode === "local";
  els.modeOnline.classList.toggle("active", !local);
  els.modeLocal.classList.toggle("active", local);
  els.signalField.classList.toggle("hidden", local);
  els.lanField.classList.toggle("hidden", !local);
  els.appTagline.textContent = local
    ? "Host split-screen races on your Wi-Fi or hotspot — no internet needed."
    : "Host split-screen races online from this PC.";
  clearUrls();
  if (uiState === "running" || uiState === "partial") fillUrlsFromFields();
  if (local) {
    hideModal("net");
    refreshLan();
  }
  if (lastEnv) renderChecks(lastEnv);
  log(local
    ? "Local offline mode: players join over your Wi-Fi/hotspot."
    : "Online mode: players join over the internet.");
}

async function refreshLan() {
  try {
    lastLan = await invoke("lan_info");
  } catch {
    return;
  }
  els.lanAddress.value = lastLan.ip
    ? `http://${lastLan.ip}:8080  (${lastLan.label})`
    : "No network detected — connect to Wi-Fi or hotspot";
  try {
    firewallOk = await invoke("firewall_status");
  } catch {
    firewallOk = false;
  }
  if (lastEnv) renderChecks(lastEnv);
}
```

Note: `lastEnv` is declared later in the file (`let lastEnv = null;` before `checkEnvironment`) — declarations are hoisted per `let` order at top level; move `let lastEnv = null;` and `let installWatch = null;` UP to sit next to `let gameRunning = false;` so `applyMode`/`refreshLan` never hit the temporal dead zone when called during init.

- [ ] **Step 5: apply the mode at startup.** Immediately after `loadSettings();` add:

```js
applyMode(mode);
```

Because `applyMode` only re-renders checks when `lastEnv` exists, calling it before the first `checkEnvironment()` is safe.

- [ ] **Step 6: per-mode connectivity.** At the top of `checkConnectivity()` add:

```js
  if (mode === "local") {
    refreshLan();
    return;
  }
```

- [ ] **Step 7: pass the mode on start.** In `toggleServices`, replace the invoke:

```js
      const result = await invoke("start_services", {
        signalUrl: els.signalUrl.value.trim(),
        room: els.roomCode.value.trim().toUpperCase(),
        mode
      });
```

- [ ] **Step 8: local URLs when services detected running.** Replace `fillUrlsFromFields()` with:

```js
function fillUrlsFromFields() {
  if (lastHostUrl) return;
  const room = els.roomCode.value.trim().toUpperCase();
  if (!room) return;
  if (mode === "local") {
    if (!lastLan.ip) return;
    lastHostUrl = `http://127.0.0.1:8080/host/${room}?signal=http://127.0.0.1:8080&lan=1&name=${encodeURIComponent(hostNameValue())}`;
    lastPlayerUrl = `http://${lastLan.ip}:8080/play/${room}`;
  } else {
    const signal = els.signalUrl.value.trim().replace(/\/$/, "");
    if (!signal) return;
    lastHostUrl = `http://127.0.0.1:8080/host/${room}?signal=${signal}&name=${encodeURIComponent(hostNameValue())}`;
    lastPlayerUrl = `${signal}/play/${room}`;
  }
  els.hostUrl.textContent = lastHostUrl;
  els.playerUrl.textContent = lastPlayerUrl;
  els.openHostBtn.disabled = false;
  els.copyInviteBtn.disabled = false;
  els.summary.textContent = "Host services running";
}
```

- [ ] **Step 9: LAN tile in the status grid.** In `INSTALL_COMMANDS` add `lan: "enable_lan_access"`. Then replace `renderChecks(status)` with:

```js
function renderChecks(status) {
  const pythonOk = status.python.ok;
  const rows = [
    ["Python", status.python, "python"],
    ["Local web app", status.local_web, null],
    ["ViGEmBus", status.vigem, "vigembus"],
    ["vgamepad", status.vgamepad, "vgamepad"],
    ["Game", status.game_exe, null]
  ];
  if (mode === "local") {
    const lanOk = Boolean(lastLan.ip) && firewallOk;
    const message = !lastLan.ip
      ? "Connect this PC to Wi-Fi or a hotspot"
      : firewallOk
        ? `Players can reach this PC (${lastLan.label})`
        : "Click Enable so players can connect";
    rows.push(["LAN access", { ok: lanOk, message }, lastLan.ip && !firewallOk ? "lan" : null]);
  }
  els.statusGrid.classList.toggle("six", rows.length === 6);
  els.statusGrid.innerHTML = rows
    .map(([name, item, install]) => {
      const cls = item.ok ? "ok" : "";
      let installBtn = "";
      if (!item.ok && install) {
        // Python is the prerequisite: everything else installs after it.
        const gated = install !== "python" && install !== "lan" && !pythonOk;
        const label = install === "lan" ? "Enable" : "Install";
        installBtn = gated
          ? `<button class="tile-install" disabled title="Install Python first">Needs Python</button>`
          : `<button class="tile-install" data-install="${install}">${label}</button>`;
      }
      return `
        <div class="status-item ${item.ok ? "good" : ""}">
          <span class="dot ${cls}"></span>
          <strong>${escapeHtml(name)}</strong>
          <small>${escapeHtml(item.message)}</small>
          ${installBtn}
        </div>
      `;
    })
    .join("");
}
```

- [ ] **Step 10: firewall watcher.** In `startInstall`, replace `button.textContent = "Installing…";` with:

```js
  button.textContent = kind === "lan" ? "Waiting…" : "Installing…";
```

and replace `watchInstall();` with:

```js
    if (kind === "lan") watchFirewall();
    else watchInstall();
```

and in the same function's `catch` block replace `button.textContent = "Install";` with:

```js
    button.textContent = kind === "lan" ? "Enable" : "Install";
```

then add after `watchInstall()`:

```js
function watchFirewall() {
  let ticks = 0;
  const timer = setInterval(async () => {
    ticks += 1;
    await refreshLan();
    if (firewallOk || ticks >= 20) {
      clearInterval(timer);
      if (firewallOk) log("LAN access enabled — players can now connect.");
    }
  }, 3000);
}
```

- [ ] **Step 11: Verify syntax**

Run (in `bbr_muiltiplayer_tauri`): `node --check src/main.js`
Expected: no output.

- [ ] **Step 12: Commit**

```powershell
git add bbr_muiltiplayer_tauri/src/main.js
git commit -m "feat: online/local mode switching, LAN tile with one-click firewall enable"
```

---

### Task 8: Documentation

**Files:**
- Modify: `github_public_updates/README.md`
- Modify: `docs/DEVELOPMENT.md`

- [ ] **Step 1: README — replace the "📶 Best results: same Wi-Fi" section** with:

```markdown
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
```

- [ ] **Step 2: docs/DEVELOPMENT.md — append:**

```markdown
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
```

- [ ] **Step 3: Commit**

```powershell
git add github_public_updates/README.md docs/DEVELOPMENT.md
git commit -m "docs: local offline multiplayer mode"
```

---

### Task 9: Build + verification

- [ ] **Step 1: Full test + build**

Run (in `bbr_muiltiplayer_tauri/src-tauri`): `cargo test` → Expected: `8 passed`.
Run (in `bbr_muiltiplayer_tauri`): `npm run tauri build -- --bundles nsis,msi` → Expected: `Finished 2 bundles` with the two installer paths.

- [ ] **Step 2: Smoke-test on this machine (it is the real host PC)**

1. Launch `src-tauri\target\release\bbr-muiltiplayer-tauri.exe`.
2. Toggle 📶 Local → Local address shows a real IP; LAN tile red with **Enable** (or green if rule exists).
3. Click **Enable** → UAC → tile green. Verify: `powershell -NoProfile -Command "Get-NetFirewallRule -DisplayName 'BBR Muiltiplayer Host (TCP 8080)' | Select DisplayName,Enabled,Direction"`.
4. **Start** → log shows `Flask started on 8080 (LAN mode, public http://<ip>:8080)`; invite shows `http://<ip>:8080/play/<ROOM>`.
5. **Open Host Page** → quality dropdown shows **LAN Ultra - 1080p60** preselected; page connects to `http://127.0.0.1:8080`.
6. From a phone on the same network open the invite → player page loads, Join works.
7. Toggle back 🌐 Online (confirm dialog stops services) → Start → invite is `https://2play.someless.top/play/<ROOM>` — unchanged online behavior.

- [ ] **Step 3: Device matrix (release gate, manual)**

Offline Windows hotspot + Android Chrome; phone hotspot + laptop; home router — per spec Testing section. Verify video plays, inputs drive the game, gamepad over `http://` noted if blocked.

- [ ] **Step 4: Final commit**

```powershell
git add -A
git commit -m "feat: local offline multiplayer mode v1"
```
