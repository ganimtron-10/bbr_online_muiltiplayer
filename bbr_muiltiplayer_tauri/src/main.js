const { invoke } = window.__TAURI__.core;

const els = {
  gameExe: document.querySelector("#gameExe"),
  signalUrl: document.querySelector("#signalUrl"),
  hostName: document.querySelector("#hostName"),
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
  modal: document.querySelector("#modal"),
  modalCard: document.querySelector("#modalCard"),
  modalTitle: document.querySelector("#modalTitle"),
  modalText: document.querySelector("#modalText"),
  modalOk: document.querySelector("#modalOk"),
  modalCancel: document.querySelector("#modalCancel"),
  modeOnline: document.querySelector("#modeOnline"),
  modeLocal: document.querySelector("#modeLocal"),
  signalField: document.querySelector("#signalField"),
  lanField: document.querySelector("#lanField"),
  lanAddress: document.querySelector("#lanAddress"),
  appTagline: document.querySelector("#appTagline"),
  log: document.querySelector("#log")
};

const defaults = {
  gameExe: "C:\\beach buggy remix\\PurpleWindowsStore.exe",
  signalUrl: "https://2play.someless.top",
  roomCode: "BBR001",
  hostName: "Host"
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
let gameRunning = false;
let mode = localStorage.getItem("mode") === "local" ? "local" : "online";
let lastLan = { ip: null, label: "" };
let firewallOk = false;
let lanDetecting = false;
let lanScanned = false;
let lanSeq = 0;
let lastEnv = null;
let installWatch = null;
let modalKind = "";
let modalConfirmFn = null;

// If startup code ever crashes, never leave a frozen splash hiding the error.
window.addEventListener("error", (event) => {
  try {
    document.querySelector("#splash")?.remove();
    log(`Startup error: ${event.message} (${event.filename}:${event.lineno})`);
  } catch {
    /* the page is too broken to report; the splash removal above still ran */
  }
});
window.addEventListener("unhandledrejection", (event) => {
  try {
    log(`Unhandled error: ${event.reason}`);
  } catch {
    /* ignore */
  }
});

loadSettings();
applyMode(mode);
scanLan(); // pre-warm network detection behind the splash so Local opens with no wait

els.checkBtn.addEventListener("click", checkEnvironment);
els.toggleBtn.addEventListener("click", toggleServices);
els.launchBtn.addEventListener("click", launchGame);
els.regenRoomBtn.addEventListener("click", regenerateRoomCode);
els.openHostBtn.addEventListener("click", () => openUrl(lastHostUrl));
els.copyInviteBtn.addEventListener("click", copyInvite);

els.modeOnline.addEventListener("click", () => requestMode("online"));
els.modeLocal.addEventListener("click", () => requestMode("local"));

els.roomCode.addEventListener("change", saveSettings);
els.hostName.addEventListener("change", () => {
  saveSettings();
  if ((uiState === "running" || uiState === "partial") && lastHostUrl) {
    lastHostUrl = "";
    fillUrlsFromFields();
    log(`Host name set to ${hostNameValue()}.`);
  }
});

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

function hideModal(kind) {
  if (typeof kind === "string" && kind && modalKind !== kind) return;
  modalKind = "";
  modalConfirmFn = null;
  els.modal.classList.add("hidden");
}

const splashStart = performance.now();
let splashAnim = null;
if (window.lottie && window.__loadingAnim) {
  splashAnim = window.lottie.loadAnimation({
    container: document.querySelector("#splashAnim"),
    renderer: "svg",
    loop: true,
    autoplay: true,
    animationData: window.__loadingAnim
  });
}

function dismissSplash() {
  const splash = document.querySelector("#splash");
  if (!splash) return;
  const elapsed = performance.now() - splashStart;
  const wait = Math.max(0, 1400 - elapsed);
  setTimeout(() => {
    splash.classList.add("hide");
    setTimeout(() => {
      splashAnim?.destroy();
      splash.remove();
    }, 600);
  }, wait);
}

setUiState("unknown");
Promise.allSettled([
  checkEnvironment(),
  pollServices(false),
  checkConnectivity(),
  pollGame()
]).then(dismissSplash);
setInterval(pollServices, 4000);
setInterval(checkConnectivity, 15000);
setInterval(pollGame, 5000);

function loadSettings() {
  els.gameExe.value = defaults.gameExe;
  // The signal server is fixed to the project VPS and not user-editable.
  els.signalUrl.value = defaults.signalUrl;
  els.roomCode.value = localStorage.getItem("roomCode") || defaults.roomCode;
  els.hostName.value = localStorage.getItem("hostName") || defaults.hostName;
}

function saveSettings() {
  localStorage.setItem("roomCode", els.roomCode.value.trim().toUpperCase());
  localStorage.setItem("hostName", els.hostName.value.trim() || defaults.hostName);
}

function hostNameValue() {
  return els.hostName.value.trim() || defaults.hostName;
}

function requestMode(next) {
  if (next === mode) return;
  if (uiState === "running" || uiState === "partial" || uiState === "starting") {
    showModal(
      "mode",
      "warn",
      "Switch mode?",
      "Services will stop and all players will disconnect.",
      async () => {
        setModeBusy(next);
        await stopForModeSwitch();
        applyMode(next);
      }
    );
    return;
  }
  applyMode(next);
}

function setModeBusy(target) {
  const busy = Boolean(target);
  els.modeOnline.disabled = busy;
  els.modeLocal.disabled = busy;
  els.modeOnline.classList.toggle("loading", target === "online");
  els.modeLocal.classList.toggle("loading", target === "local");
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
    // Pure UI switch — no commands run here. The display paints from the
    // startup pre-warm cache; the authoritative detection happens on Start.
    paintLan();
  }
  setModeBusy(null);
  if (lastEnv) renderChecks(lastEnv);
  log(local
    ? "Local offline mode: players join over your Wi-Fi/hotspot."
    : "Online mode: players join over the internet.");
}

// Scans run in the background; the UI paints instantly from the last known
// values and repaints when a scan lands. seq discards superseded scans.
async function scanLan() {
  const seq = ++lanSeq;
  try {
    const [info, fw] = await Promise.all([
      invoke("lan_info"),
      invoke("firewall_status").catch(() => false)
    ]);
    if (seq !== lanSeq) return;
    lastLan = info;
    firewallOk = fw;
    lanScanned = true;
  } catch {
    return; // keep previous values; the next poll retries
  }
  paintLan();
}

function paintLan() {
  if (mode !== "local") return;
  lanDetecting = !lanScanned;
  els.lanAddress.value = !lanScanned
    ? "Detecting network…"
    : lastLan.ip
      ? `http://${lastLan.ip}:8080  (${lastLan.label})`
      : "No network detected — connect to Wi-Fi or hotspot";
  if (lastEnv) renderChecks(lastEnv);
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
      showModal("service", "err", "Stop failed", String(error));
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
        room: els.roomCode.value.trim().toUpperCase(),
        mode
      });
      lastHostUrl = `${result.host_url}&name=${encodeURIComponent(hostNameValue())}`;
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
      if (mode === "local") scanLan(); // sync the address display + LAN tile with what Start detected
    } catch (error) {
      log(`Start failed: ${error}`);
      showModal("service", "err", "Start failed", String(error));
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

async function checkConnectivity() {
  if (mode === "local") {
    // No background scanning in local mode — detection runs on Start.
    return;
  }
  let net;
  try {
    net = await invoke("connectivity", { signalUrl: els.signalUrl.value.trim() });
  } catch {
    return;
  }
  const changed = lastNet.internet !== net.internet || lastNet.signal !== net.signal;
  if (changed) {
    if (!net.internet) {
      log("No internet connection.");
      showModal("net", "err", "No internet connection", "Connect this PC to the internet so players can join your races.");
    } else if (!net.signal) {
      log("Signal server unreachable.");
      showModal("net", "warn", "Signal server unreachable", `${els.signalUrl.value.trim()} is not responding — check the VPS. Players can't join until it's back.`);
    } else {
      log("Connection to signal server OK.");
      hideModal("net");
    }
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

async function checkEnvironment(quiet) {
  saveSettings();
  els.checkBtn.className = "busy";
  els.checkBtn.textContent = "Checking…";
  els.checkBtn.disabled = true;
  if (!quiet) {
    els.summary.textContent = "Checking host PC setup…";
    log("Checking host PC setup...");
  }
  try {
    const status = await invoke("check_environment", {
      gameExe: els.gameExe.value.trim()
    });
    lastEnv = status;
    renderChecks(status);
    const okCount = Object.values(status).filter((item) => item.ok).length;
    els.summary.textContent = `${okCount}/${Object.values(status).length} checks ready`;
    if (!quiet) log("Check complete.");
  } catch (error) {
    log(`Check failed: ${error}`);
  } finally {
    els.checkBtn.className = "";
    els.checkBtn.textContent = "Check";
    els.checkBtn.disabled = false;
  }
}

const INSTALL_COMMANDS = {
  python: "install_python",
  vigembus: "install_vigembus",
  vgamepad: "install_vgamepad",
  lan: "enable_lan_access"
};

async function startInstall(kind, button) {
  const command = INSTALL_COMMANDS[kind];
  if (!command) return;
  button.disabled = true;
  button.textContent = kind === "lan" ? "Waiting…" : "Installing…";
  try {
    const message = await invoke(command);
    log(message);
    if (kind === "lan") watchFirewall();
    else watchInstall();
  } catch (error) {
    log(`Install failed: ${error}`);
    showModal("install", "err", "Install failed", String(error));
    button.disabled = false;
    button.textContent = kind === "lan" ? "Enable" : "Install";
  }
}

function watchInstall() {
  if (installWatch) return;
  let ticks = 0;
  installWatch = setInterval(async () => {
    ticks += 1;
    await checkEnvironment(true);
    const done = lastEnv && lastEnv.python.ok && lastEnv.vigem.ok && lastEnv.vgamepad.ok;
    if (done || ticks >= 40) {
      clearInterval(installWatch);
      installWatch = null;
      if (done) log("Install complete — Python and driver checks are green.");
    }
  }, 6000);
}

function watchFirewall() {
  let ticks = 0;
  const timer = setInterval(async () => {
    ticks += 1;
    await scanLan();
    if (firewallOk || ticks >= 20) {
      clearInterval(timer);
      if (firewallOk) log("LAN access enabled — players can now connect.");
    }
  }, 3000);
}

async function pollGame() {
  let running;
  try {
    running = await invoke("game_status");
  } catch {
    return;
  }
  if (running === gameRunning) return;
  gameRunning = running;
  paintLaunchBtn();
  log(running ? "Game is running." : "Game closed.");
}

function paintLaunchBtn(busy) {
  if (busy) {
    els.launchBtn.className = "busy wide";
    els.launchBtn.textContent = "Launching…";
    els.launchBtn.disabled = true;
    return;
  }
  els.launchBtn.disabled = false;
  if (gameRunning) {
    els.launchBtn.className = "ok wide";
    els.launchBtn.textContent = "✓ Game Running";
  } else {
    els.launchBtn.className = "secondary wide";
    els.launchBtn.textContent = "Launch Game";
  }
}

async function launchGame() {
  saveSettings();
  const alreadyRunning = gameRunning;
  paintLaunchBtn(true);
  try {
    const message = await invoke("launch_game", {
      gameExe: els.gameExe.value.trim()
    });
    log(alreadyRunning ? "Game focused (already running)." : message);
  } catch (error) {
    log(`Launch failed: ${error}`);
    showModal("game", "err", "Game launch failed", String(error));
  } finally {
    setTimeout(async () => {
      await pollGame();
      paintLaunchBtn();
    }, 2500);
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
  const pythonOk = status.python.ok;
  const rows = [
    ["Python", status.python, "python"],
    ["Local web app", status.local_web, null],
    ["ViGEmBus", status.vigem, "vigembus"],
    ["vgamepad", status.vgamepad, "vgamepad"],
    ["Game", status.game_exe, null]
  ];
  if (mode === "local") {
    if (lanDetecting) {
      rows.push(["LAN access", { ok: false, wait: true, message: "Detecting network…" }, null]);
    } else {
      const lanOk = Boolean(lastLan.ip) && firewallOk;
      const message = !lastLan.ip
        ? "Connect this PC to Wi-Fi or a hotspot"
        : firewallOk
          ? `Players can reach this PC (${lastLan.label})`
          : "Click Enable so players can connect";
      rows.push(["LAN access", { ok: lanOk, message }, lastLan.ip && !firewallOk ? "lan" : null]);
    }
  }
  els.statusGrid.classList.toggle("six", rows.length === 6);
  els.statusGrid.innerHTML = rows
    .map(([name, item, install]) => {
      const cls = item.wait ? "wait" : item.ok ? "ok" : "";
      let installBtn = "";
      if (!item.ok && install) {
        // Python is the prerequisite: everything else installs after it.
        const gated = install !== "python" && install !== "lan" && !pythonOk;
        const label = install === "lan" ? "Enable" : "Install";
        installBtn = gated
          ? `<button class="tile-install" disabled title="Install Python first">Needs Python</button>`
          : `<button class="tile-install" data-install="${install}">${label}</button>`;
      }
      // Driver stuck half-installed: a restart finishes it, not another
      // install — a pulsing icon next to the title opens the restart modal.
      const needsRestart = name === "ViGEmBus" && !item.ok && /repair|restart/i.test(item.message);
      const alertIcon = needsRestart
        ? `<button class="tile-alert" data-restart="1" title="Windows restart needed — click for details">⚠️</button>`
        : "";
      return `
        <div class="status-item ${item.ok ? "good" : ""}">
          <span class="dot ${cls}"></span>
          <strong>${escapeHtml(name)}${alertIcon}</strong>
          <small>${escapeHtml(item.message)}</small>
          ${installBtn}
        </div>
      `;
    })
    .join("");
}

els.statusGrid.addEventListener("click", (event) => {
  const button = event.target.closest("[data-install]");
  if (button) startInstall(button.dataset.install, button);
  const restart = event.target.closest("[data-restart]");
  if (restart) confirmRestart();
});

function confirmRestart() {
  showModal(
    "restart",
    "warn",
    "Restart this PC?",
    "You may need to restart this PC if the driver is still red after installing. Save your work, then click Yes to restart now.",
    async () => {
      try {
        log(await invoke("restart_pc"));
      } catch (error) {
        log(`Restart failed: ${error}`);
        showModal("restart", "err", "Restart failed", String(error));
      }
    }
  );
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
