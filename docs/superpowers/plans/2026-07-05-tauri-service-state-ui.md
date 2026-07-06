# Tauri Service-State UI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Start/Stop in the BBR Tauri host app becomes one truthful toggle button with a live status pill and a no-internet banner, driven by real service state.

**Architecture:** Two new Tauri commands (`service_status`, `connectivity`) probe TCP ports from Rust (no new crates, no CSP changes). The frontend keeps a tiny state machine (`unknown/stopped/starting/running/stopping/partial`) reconciled by a 4s poll; a 15s poll drives the connectivity banner.

**Tech Stack:** Tauri 2 (Rust std only), vanilla JS/HTML/CSS (no framework), running under `tauri dev` (auto-rebuild on save).

## Global Constraints

- Spec: `docs/superpowers/specs/2026-07-05-tauri-service-state-ui-design.md`
- NOT a git repository — no commit steps; verification is live (tauri dev) per spec test plan.
- No new Rust dependencies; keep webview CSP unchanged.
- Match existing CSS variables (`--accent`, `--accent-2`, `--danger`, `--line`, `--panel-2`) and plain-JS style (no modules, `els` map, `log()`).
- The project has no automated-test infrastructure; each task's verification is a concrete live check with expected output.
- Services are currently RUNNING on this machine (Flask :8080, agent :28999) — the first live check exploits that.

---

### Task 1: Backend commands `service_status` + `connectivity`

**Files:**
- Modify: `bbr_muiltiplayer_tauri/src-tauri/src/lib.rs`

**Interfaces:**
- Produces: `invoke("service_status") -> {flask: bool, agent: bool}` and `invoke("connectivity", {signalUrl: string}) -> {internet: bool, signal: bool}` (camelCase arg maps to `signal_url`).

- [ ] **Step 1: Add imports** — directly below the existing `use std::{...};` block at the top:

```rust
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpStream, ToSocketAddrs};
use std::time::Duration;
```

- [ ] **Step 2: Add probe helpers + commands** — insert above the existing `#[tauri::command] fn check_environment`:

```rust
fn local_port_open(port: u16) -> bool {
    let addr = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), port);
    TcpStream::connect_timeout(&addr, Duration::from_millis(300)).is_ok()
}

fn tcp_reachable(host: &str, port: u16) -> bool {
    let addrs = match (host, port).to_socket_addrs() {
        Ok(addrs) => addrs,
        Err(_) => return false,
    };
    for addr in addrs {
        if TcpStream::connect_timeout(&addr, Duration::from_secs(3)).is_ok() {
            return true;
        }
    }
    false
}

#[derive(Serialize)]
struct LiveStatus {
    flask: bool,
    agent: bool,
}

#[tauri::command]
fn service_status() -> LiveStatus {
    LiveStatus {
        flask: local_port_open(8080),
        agent: local_port_open(28999),
    }
}

#[derive(Serialize)]
struct Connectivity {
    internet: bool,
    signal: bool,
}

#[tauri::command]
fn connectivity(signal_url: String) -> Connectivity {
    let internet = tcp_reachable("1.1.1.1", 443);
    let trimmed = signal_url.trim();
    let is_https = trimmed.starts_with("https://");
    let rest = trimmed
        .strip_prefix("https://")
        .or_else(|| trimmed.strip_prefix("http://"))
        .unwrap_or(trimmed);
    let hostport = rest.split('/').next().unwrap_or("");
    let default_port: u16 = if is_https { 443 } else { 80 };
    let (host, port) = match hostport.rsplit_once(':') {
        Some((h, p)) => (h, p.parse::<u16>().unwrap_or(default_port)),
        None => (hostport, default_port),
    };
    let signal = !host.is_empty() && tcp_reachable(host, port);
    Connectivity { internet, signal }
}
```

- [ ] **Step 3: Register the commands** — in `pub fn run()`, extend the handler list:

```rust
        .invoke_handler(tauri::generate_handler![
            check_environment,
            start_services,
            stop_services,
            open_url,
            launch_game,
            service_status,
            connectivity
        ])
```

- [ ] **Step 4: Verify rebuild** — tauri dev rebuilds on save. Run:
`grep -ac "Finished" <task output file>` → count increased by 1, and no `error[` lines in the tail.

### Task 2: HTML structure + CSS states

**Files:**
- Modify: `bbr_muiltiplayer_tauri/src/index.html`
- Modify: `bbr_muiltiplayer_tauri/src/styles.css`

**Interfaces:**
- Produces DOM ids consumed by Task 3: `#toggleBtn`, `#servicePill`, `#netBanner` (`#startBtn`/`#stopBtn` are REMOVED).

- [ ] **Step 1: Replace the button grid** in `index.html`:

```html
        <div class="button-grid">
          <button id="checkBtn">Check</button>
          <button id="toggleBtn" class="secondary" disabled>…</button>
          <button id="launchBtn" class="secondary wide">Launch Game</button>
        </div>
```

- [ ] **Step 2: Add the status pill** — replace `<h2>Host Session</h2>` with:

```html
            <h2>Host Session <span id="servicePill" class="pill off">…</span></h2>
```

- [ ] **Step 3: Add the banner** — directly after the closing `</section>` of `class="toolbar"`, before the status grid:

```html
        <div id="netBanner" class="banner hidden"></div>
```

- [ ] **Step 4: Append state styles** to `styles.css`:

```css
button.danger {
  background: var(--danger);
  color: #fff;
}

.button-grid .wide {
  grid-column: 1 / -1;
}

.pill {
  display: inline-block;
  margin-left: 10px;
  padding: 3px 12px;
  border-radius: 999px;
  border: 1px solid var(--line);
  font-size: 13px;
  font-weight: 800;
  vertical-align: middle;
}

.pill.on {
  color: #06130d;
  background: var(--accent);
  border-color: transparent;
}

.pill.off {
  color: var(--muted);
  background: var(--panel-2);
}

.pill.mixed {
  color: #1a1203;
  background: var(--accent-2);
  border-color: transparent;
}

.banner {
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 12px 14px;
  font-weight: 700;
}

.banner.warn {
  background: #2b2108;
  border-color: #7c5f10;
  color: #fcd34d;
}

.banner.err {
  background: #2b0e0e;
  border-color: #7c2222;
  color: #fca5a5;
}

.banner.hidden {
  display: none;
}
```

- [ ] **Step 5: Verify** — app reloads; the toggle shows `…` (disabled) until Task 3 lands. No console errors about missing styles.

### Task 3: Frontend state machine (full main.js replacement)

**Files:**
- Modify: `bbr_muiltiplayer_tauri/src/main.js` (replace entire file)

**Interfaces:**
- Consumes: `#toggleBtn`, `#servicePill`, `#netBanner` from Task 2; `service_status`/`connectivity` from Task 1.
- Produces: behavior per spec state table.

- [ ] **Step 1: Replace `main.js` with:**

```js
const { invoke } = window.__TAURI__.core;

const els = {
  gameExe: document.querySelector("#gameExe"),
  signalUrl: document.querySelector("#signalUrl"),
  roomCode: document.querySelector("#roomCode"),
  regenRoomBtn: document.querySelector("#regenRoomBtn"),
  checkBtn: document.querySelector("#checkBtn"),
  toggleBtn: document.querySelector("#toggleBtn"),
  launchBtn: document.querySelector("#launchBtn"),
  openHostBtn: document.querySelector("#openHostBtn"),
  copyInviteBtn: document.querySelector("#copyInviteBtn"),
  hostUrl: document.querySelector("#hostUrl"),
  playerUrl: document.querySelector("#playerUrl"),
  summary: document.querySelector("#summary"),
  statusGrid: document.querySelector("#statusGrid"),
  servicePill: document.querySelector("#servicePill"),
  netBanner: document.querySelector("#netBanner"),
  log: document.querySelector("#log")
};

const defaults = {
  gameExe: "C:\\beach buggy remix\\PurpleWindowsStore.exe",
  signalUrl: "http://127.0.0.1:8080",
  roomCode: "BBR001"
};

const TOGGLE = {
  unknown: { label: "…", cls: "secondary", disabled: true },
  stopped: { label: "▶ Start", cls: "", disabled: false },
  starting: { label: "Starting…", cls: "", disabled: true },
  running: { label: "■ Stop", cls: "danger", disabled: false },
  stopping: { label: "Stopping…", cls: "danger", disabled: true },
  partial: { label: "■ Stop", cls: "danger", disabled: false }
};

let uiState = "unknown";
let lastHostUrl = "";
let lastPlayerUrl = "";
let lastNet = { internet: true, signal: true };

loadSettings();

els.checkBtn.addEventListener("click", checkEnvironment);
els.toggleBtn.addEventListener("click", toggleServices);
els.launchBtn.addEventListener("click", launchGame);
els.regenRoomBtn.addEventListener("click", regenerateRoomCode);
els.openHostBtn.addEventListener("click", () => openUrl(lastHostUrl));
els.copyInviteBtn.addEventListener("click", copyInvite);

for (const input of [els.signalUrl, els.roomCode]) {
  input.addEventListener("change", () => {
    saveSettings();
    checkConnectivity();
  });
}

setUiState("unknown");
checkEnvironment();
pollServices(false);
checkConnectivity();
setInterval(pollServices, 4000);
setInterval(checkConnectivity, 15000);

function loadSettings() {
  els.gameExe.value = defaults.gameExe;
  els.signalUrl.value = localStorage.getItem("signalUrl") || defaults.signalUrl;
  els.roomCode.value = localStorage.getItem("roomCode") || defaults.roomCode;
}

function saveSettings() {
  localStorage.setItem("signalUrl", els.signalUrl.value.trim());
  localStorage.setItem("roomCode", els.roomCode.value.trim().toUpperCase());
}

function setUiState(next, status) {
  uiState = next;
  const t = TOGGLE[next];
  els.toggleBtn.textContent = t.label;
  els.toggleBtn.className = t.cls;
  els.toggleBtn.disabled = t.disabled;

  const pill = els.servicePill;
  if (next === "running") {
    pill.className = "pill on";
    pill.textContent = "● Running";
  } else if (next === "partial") {
    pill.className = "pill mixed";
    pill.textContent = status && status.flask ? "◐ Flask only" : "◐ Agent only";
  } else if (next === "starting" || next === "stopping") {
    pill.className = "pill mixed";
    pill.textContent = next === "starting" ? "◌ Starting…" : "◌ Stopping…";
  } else if (next === "stopped") {
    pill.className = "pill off";
    pill.textContent = "○ Stopped";
  } else {
    pill.className = "pill off";
    pill.textContent = "…";
  }
}

async function pollServices(logChanges = true) {
  if (uiState === "starting" || uiState === "stopping") return;
  let status;
  try {
    status = await invoke("service_status");
  } catch {
    return;
  }
  const next = status.flask && status.agent
    ? "running"
    : !status.flask && !status.agent
      ? "stopped"
      : "partial";
  if (next === uiState) return;

  const prev = uiState;
  setUiState(next, status);
  if (next === "running") fillUrlsFromFields();
  if (next === "stopped") {
    clearUrls();
    els.summary.textContent = "Services stopped";
  }
  if (logChanges !== false && prev !== "unknown") {
    if (next === "stopped") log("Services stopped outside the app.");
    else if (prev === "stopped") log("Services detected running.");
  }
}

async function toggleServices() {
  if (uiState === "running" || uiState === "partial") {
    setUiState("stopping");
    log("Stopping services...");
    try {
      const message = await invoke("stop_services");
      log(message);
      clearUrls();
      els.summary.textContent = "Services stopped";
      setUiState("stopped");
    } catch (error) {
      log(`Stop failed: ${error}`);
      setUiState("unknown");
      pollServices(false);
    }
  } else if (uiState === "stopped") {
    saveSettings();
    setUiState("starting");
    log("Starting Flask and virtual gamepad agent...");
    checkConnectivity();
    try {
      const result = await invoke("start_services", {
        signalUrl: els.signalUrl.value.trim(),
        room: els.roomCode.value.trim().toUpperCase()
      });
      lastHostUrl = result.host_url;
      lastPlayerUrl = result.player_url;
      els.hostUrl.textContent = lastHostUrl;
      els.playerUrl.textContent = lastPlayerUrl;
      els.openHostBtn.disabled = false;
      els.copyInviteBtn.disabled = false;
      els.summary.textContent = "Host services running";
      log(result.flask);
      log(result.agent);
      log(`Host page: ${lastHostUrl}`);
      log(`Invite: ${lastPlayerUrl}`);
      setUiState("running");
    } catch (error) {
      log(`Start failed: ${error}`);
      setUiState("stopped");
      pollServices(false);
    }
  }
}

function clearUrls() {
  lastHostUrl = "";
  lastPlayerUrl = "";
  els.hostUrl.textContent = "-";
  els.playerUrl.textContent = "-";
  els.openHostBtn.disabled = true;
  els.copyInviteBtn.disabled = true;
}

function fillUrlsFromFields() {
  if (lastHostUrl) return;
  const signal = els.signalUrl.value.trim().replace(/\/$/, "");
  const room = els.roomCode.value.trim().toUpperCase();
  if (!signal || !room) return;
  lastHostUrl = `http://127.0.0.1:8080/host/${room}?signal=${signal}`;
  lastPlayerUrl = `${signal}/play/${room}`;
  els.hostUrl.textContent = lastHostUrl;
  els.playerUrl.textContent = lastPlayerUrl;
  els.openHostBtn.disabled = false;
  els.copyInviteBtn.disabled = false;
  els.summary.textContent = "Host services running";
}

async function checkConnectivity() {
  let net;
  try {
    net = await invoke("connectivity", { signalUrl: els.signalUrl.value.trim() });
  } catch {
    return;
  }
  const banner = els.netBanner;
  if (!net.internet) {
    banner.textContent = "⚠ No internet connection — connect to the internet so players can join.";
    banner.className = "banner err";
  } else if (!net.signal) {
    banner.textContent = `⚠ Signal server unreachable: ${els.signalUrl.value.trim()} — check the VPS.`;
    banner.className = "banner warn";
  } else {
    banner.className = "banner hidden";
  }
  if ((!net.internet || !net.signal) && (lastNet.internet !== net.internet || lastNet.signal !== net.signal)) {
    log(net.internet ? "Signal server unreachable." : "No internet connection.");
  }
  lastNet = net;
}

function regenerateRoomCode() {
  const bytes = new Uint8Array(3);
  crypto.getRandomValues(bytes);
  els.roomCode.value = [...bytes]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();
  saveSettings();
  clearUrls();
  if (uiState === "running" || uiState === "partial") fillUrlsFromFields();
  log(`New room code: ${els.roomCode.value}`);
}

async function checkEnvironment() {
  saveSettings();
  setBusy(els.checkBtn, true);
  log("Checking host PC setup...");
  try {
    const status = await invoke("check_environment", {
      gameExe: els.gameExe.value.trim()
    });
    renderChecks(status);
    const okCount = Object.values(status).filter((item) => item.ok).length;
    els.summary.textContent = `${okCount}/${Object.values(status).length} checks ready`;
    log("Check complete.");
  } catch (error) {
    log(`Check failed: ${error}`);
  } finally {
    setBusy(els.checkBtn, false);
  }
}

async function launchGame() {
  saveSettings();
  setBusy(els.launchBtn, true);
  try {
    const message = await invoke("launch_game", {
      gameExe: els.gameExe.value.trim()
    });
    log(message);
  } catch (error) {
    log(`Launch failed: ${error}`);
  } finally {
    setBusy(els.launchBtn, false);
  }
}

async function openUrl(url) {
  if (!url) return;
  try {
    await invoke("open_url", { url });
    log(`Opened: ${url}`);
  } catch (error) {
    log(`Open failed: ${error}`);
  }
}

async function copyInvite() {
  if (!lastPlayerUrl) return;
  await navigator.clipboard.writeText(lastPlayerUrl).catch(() => {});
  log("Invite copied.");
}

function renderChecks(status) {
  const rows = [
    ["Python", status.python],
    ["Local web app", status.local_web],
    ["ViGEmBus", status.vigem],
    ["vgamepad", status.vgamepad],
    ["Game", status.game_exe]
  ];
  els.statusGrid.innerHTML = rows
    .map(([name, item]) => {
      const cls = item.ok ? "ok" : "";
      return `
        <div class="status-item">
          <span class="dot ${cls}"></span>
          <strong>${escapeHtml(name)}</strong>
          <small>${escapeHtml(item.message)}</small>
        </div>
      `;
    })
    .join("");
}

function setBusy(button, busy) {
  button.disabled = busy;
}

function log(message) {
  const stamp = new Date().toLocaleTimeString();
  els.log.textContent += `[${stamp}] ${message}\n`;
  els.log.scrollTop = els.log.scrollHeight;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
```

- [ ] **Step 2: Verify load** — app auto-reloads; within ~1s the pill shows `● Running` and the toggle shows `■ Stop` (services are up), Host page / Player invite auto-fill from the saved field values.

### Task 4: Live verification (spec test plan)

**Files:** none (verification only). Screenshots go to the session scratchpad.

- [ ] **Step 1: Real-state on open** — screenshot the window: expect `● Running` pill, red `■ Stop`, URLs filled. (Spec test 1.)
- [ ] **Step 2: External kill → partial** — `Stop-Process` the input-agent python PID (port 28999 owner); within ~4s expect pill `◐ Agent only` + toggle stays `■ Stop`; log line appears. Screenshot. (Spec test 2.)
- [ ] **Step 3: Stop path** — temp-inject `setTimeout(() => { if (uiState !== "stopped") toggleServices(); }, 2000);` at the end of main.js (the file reloads and stops services). Verify ports 8080/28999 both closed, pill `○ Stopped`, toggle `▶ Start`, URLs `-`. Screenshot. Remove the inject line. (Spec test 3.)
- [ ] **Step 4: Start path** — temp-inject `setTimeout(() => { if (uiState === "stopped") toggleServices(); }, 2000);` → services start, pill `● Running`, URLs filled. Verify ports listening. Screenshot. Remove the inject line. (Spec test 4.)
- [ ] **Step 5: Connectivity banner** — temp-inject `setTimeout(async () => { els.signalUrl.value = "https://unreachable-host-test.invalid"; await checkConnectivity(); }, 2500);` → amber "Signal server unreachable" banner. Screenshot. Remove inject; reload restores saved URL. No-internet branch is logic-reviewed only. (Spec test 5.)
- [ ] **Step 6: Leave state clean** — services RUNNING, signal field `https://2play.someless.top`, room `TEST42`, no inject lines left in main.js.

## Self-Review

- Spec coverage: state table → Task 3 `TOGGLE` map; pill → `setUiState`; polling/reconcile → `pollServices`; connectivity banner + messages → `checkConnectivity` + Task 1 `connectivity`; HTML/CSS → Task 2; test plan → Task 4. URLs reset on stop → `clearUrls`. ✓
- Placeholders: none; all code complete. ✓
- Type consistency: `service_status` returns `{flask, agent}` (used in `pollServices`); `connectivity` returns `{internet, signal}` (used in `checkConnectivity`); Tauri camelCase `signalUrl` → snake_case `signal_url`. DOM ids match Task 2. ✓
