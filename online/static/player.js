const $ = (id) => document.getElementById(id);

const roomCode = getRoomCode();

function makeControls() {
  return {
    up: false,
    down: false,
    left: false,
    right: false,
    action: false,
    drift: false,
    power: false,
    pause: false,
    a: false,
    b: false,
    x: false,
    y: false
  };
}

// Each input source is tracked separately, then merged, so an idle
// gamepad can never wipe out keyboard or touch presses.
const sources = {
  keyboard: makeControls(),
  touch: makeControls(),
  gamepad: makeControls(),
  zone: makeControls()
};
const controls = makeControls();
let mergedControlsSignature = JSON.stringify(controls);
let lastSentControlsSignature = "";
let controlSendQueued = false;

function refreshControls() {
  for (const key of Object.keys(controls)) {
    controls[key] =
      sources.keyboard[key] || sources.touch[key] || sources.gamepad[key] || sources.zone[key];
  }
  paintTouchControls();
  const signature = controlsSignature();
  if (signature !== mergedControlsSignature) {
    mergedControlsSignature = signature;
    queueControlSend();
  }
}

let socket = null;
let pc = null;
let controlChannel = null;
let player = null;
let gamepadIndex = null;
let hostDisplayName = "";

const els = {
  roomCode: $("roomCode"),
  serverUrl: $("serverUrl"),
  playerName: $("playerName"),
  joinRoom: $("joinRoom"),
  remoteVideo: $("remoteVideo"),
  empty: $("empty"),
  log: $("log"),
  serverDot: $("serverDot"),
  serverStatus: $("serverStatus"),
  hostDot: $("hostDot"),
  hostStatus: $("hostStatus"),
  controlDot: $("controlDot"),
  controlStatus: $("controlStatus"),
  stage: $("stage"),
  stageTools: $("stageTools"),
  fsBtn: $("fsBtn"),
  ctlBtn: $("ctlBtn"),
  touchControls: $("touchControls"),
  zonePad: $("zonePad"),
  modal: $("modal"),
  modalCard: $("modalCard"),
  modalTitle: $("modalTitle"),
  modalText: $("modalText"),
  modalAction: $("modalAction"),
  modalClose: $("modalClose"),
  leaveBtn: $("leaveBtn")
};

els.roomCode.textContent = roomCode;
els.serverUrl.value = defaultServerUrl();
els.playerName.value = localStorage.getItem("bbr.playerName") || "Player";
els.playerName.addEventListener("change", () => {
  localStorage.setItem("bbr.playerName", els.playerName.value.trim());
});
els.joinRoom.addEventListener("click", joinRoom);

function hostLabel() {
  return hostDisplayName ? `Host (${hostDisplayName})` : "Host";
}

let modalKind = "";
let modalActionFn = null;
let joinTimer = null;

els.modalClose.addEventListener("click", () => {
  if (modalKind === "hint") localStorage.setItem("bbr.hideHint", "1");
  hideModal();
});
els.modalAction.addEventListener("click", () => {
  const run = modalActionFn;
  hideModal();
  if (run) run();
});

function showModal(kind, tone, title, text, actionLabel, actionFn) {
  modalKind = kind;
  els.modalCard.className = `modal-card ${tone}`;
  els.modalTitle.textContent = title;
  els.modalText.textContent = text;
  if (actionLabel) {
    els.modalAction.textContent = actionLabel;
    els.modalAction.classList.remove("hidden");
    modalActionFn = actionFn;
  } else {
    els.modalAction.classList.add("hidden");
    modalActionFn = null;
  }
  els.modal.classList.remove("hidden");
}

function hideModal() {
  modalKind = "";
  modalActionFn = null;
  els.modal.classList.add("hidden");
}

function showJoinRetry(reason) {
  setBtn(els.joinRoom, "", "Join Room", false);
  els.leaveBtn.classList.add("hidden");
  showModal(
    "retry",
    "err",
    "Couldn't join the room",
    reason,
    "Try Again",
    () => joinRoom()
  );
}

els.leaveBtn.addEventListener("click", () => {
  showModal(
    "leave",
    "warn",
    "Leave the room?",
    "You'll disconnect from the host. You can rejoin anytime from this page.",
    "Leave",
    () => leaveRoom()
  );
});

window.addEventListener("offline", () => {
  log("Internet disconnected.");
  showModal(
    "net",
    "err",
    "Internet disconnected",
    "Your internet connection dropped. We'll reconnect automatically when it's back — or tap Reconnect to retry now.",
    "Reconnect",
    () => joinRoom()
  );
});

window.addEventListener("online", () => {
  log("Internet is back — reconnecting…");
});

function leaveRoom() {
  clearTimeout(joinTimer);
  socket?.removeAllListeners();
  socket?.disconnect();
  socket = null;
  closePeer();
  player = null;
  hostDisplayName = "";
  setDot(els.serverDot, false);
  els.serverStatus.textContent = "Left the room";
  setDot(els.hostDot, false);
  els.hostStatus.textContent = "Host waiting";
  setDot(els.controlDot, false);
  els.controlStatus.textContent = "Controls idle";
  setBtn(els.joinRoom, "", "Join Room", false);
  els.leaveBtn.classList.add("hidden");
  log("You left the room.");
}

if (localStorage.getItem("bbr.hideHint") !== "1") {
  showModal(
    "hint",
    "warn",
    "💡 Optimized for PC gameplay",
    "For best results open this link in Chrome on a desktop with a gamepad or keyboard. Phones work with touch controls + fullscreen.",
    null,
    null
  );
}

let fsTimer = null;
els.fsBtn.addEventListener("click", toggleFullscreen);
document.addEventListener("fullscreenchange", paintFsButton);
for (const eventName of ["pointermove", "pointerdown"]) {
  els.stage.addEventListener(eventName, pokeFsButton);
}
pokeFsButton();

// Touch control modes: classic pad -> edge/zone mode -> hidden.
const TOUCH_MODES = ["pad", "zone", "off"];
const MODE_ICON = { pad: "🎮", zone: "👆", off: "🚫" };
const MODE_LABEL = {
  pad: "Touch controls: gamepad. Tap for zone mode.",
  zone: "Touch controls: zones. Tap to hide controls.",
  off: "Touch controls hidden. Tap for gamepad."
};
let touchMode = localStorage.getItem("bbr.touchMode") || "pad";
if (!TOUCH_MODES.includes(touchMode)) touchMode = "pad";
const zoneHeld = new Map();

els.ctlBtn.addEventListener("click", () => {
  setTouchMode(TOUCH_MODES[(TOUCH_MODES.indexOf(touchMode) + 1) % TOUCH_MODES.length]);
});

function setTouchMode(mode) {
  touchMode = mode;
  localStorage.setItem("bbr.touchMode", mode);
  els.touchControls.classList.toggle("hidden", mode !== "pad");
  els.zonePad.classList.toggle("hidden", mode !== "zone");
  els.ctlBtn.textContent = MODE_ICON[mode];
  els.ctlBtn.setAttribute("aria-label", MODE_LABEL[mode]);
  els.ctlBtn.setAttribute("aria-pressed", mode === "off" ? "false" : "true");
  zoneHeld.clear();
  for (const key of Object.keys(sources.zone)) sources.zone[key] = false;
  if (mode === "zone") {
    // Zone mode drives itself: gas is held automatically (pure RT),
    // the player only steers, brakes, and fires powers.
    sources.zone.action = true;
  }
  refreshControls();
}
setTouchMode(touchMode);

function bindZoneControls() {
  const press = (element, apply) => {
    element.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      try {
        element.setPointerCapture(event.pointerId);
      } catch {
        // capture is best-effort
      }
      apply(true);
    });
    for (const eventName of ["pointerup", "pointercancel", "lostpointercapture"]) {
      element.addEventListener(eventName, () => apply(false));
    }
  };

  document.querySelectorAll("[data-zone]").forEach((zone) => {
    const direction = zone.dataset.zone;
    press(zone, (value) => {
      sources.zone[direction] = value;
      zone.classList.toggle("active", value);
      refreshControls();
    });
  });

  document.querySelectorAll("[data-zonebtn]").forEach((button) => {
    const control = button.dataset.zonebtn;
    press(button, (value) => {
      let held = zoneHeld.get(control);
      if (!held) {
        held = new Set();
        zoneHeld.set(control, held);
      }
      if (value) held.add(button);
      else held.delete(button);
      sources.zone[control] = held.size > 0;
      button.classList.toggle("active", value);
      refreshControls();
    });
  });
}
bindZoneControls();

bindKeyboard();
bindTouchControls();
window.addEventListener("gamepadconnected", (event) => {
  gamepadIndex = event.gamepad.index;
  log(`Gamepad connected: ${event.gamepad.id}`);
});
window.addEventListener("gamepaddisconnected", () => {
  gamepadIndex = null;
  log("Gamepad disconnected.");
});

setInterval(pollGamepad, 16);
setInterval(() => sendControls(true), 80);

function getRoomCode() {
  const url = new URL(location.href);
  const fromQuery = url.searchParams.get("room");
  if (fromQuery) return fromQuery.trim().toUpperCase();

  const parts = location.pathname.split("/").filter(Boolean);
  const last = parts[parts.length - 1];
  if (last && last !== "play" && last !== "player.html") {
    return last.trim().toUpperCase();
  }
  return "";
}

function defaultServerUrl() {
  const url = new URL(location.href);
  const query = url.searchParams.get("signal") || "";
  if (query) return query.replace(/\/$/, "");
  return location.origin;
}

async function joinRoom() {
  const serverUrl = els.serverUrl.value.trim().replace(/\/$/, "");
  if (!roomCode || !serverUrl) {
    log("Missing room or signal server.");
    return;
  }

  setBtn(els.joinRoom, "busy", "Joining…", true);
  setDot(els.serverDot, "wait");
  els.serverStatus.textContent = "Loading socket client";

  player = null;
  clearTimeout(joinTimer);
  joinTimer = setTimeout(() => {
    if (player) return;
    showJoinRetry("Could not reach the server. Check your internet connection and try again.");
  }, 12000);

  try {
    await loadSocketIo(serverUrl);
    socket?.removeAllListeners();
    socket?.disconnect();
    socket = window.io(serverUrl, {
      transports: ["websocket", "polling"],
      reconnection: true
    });
    bindSocket();
  } catch (error) {
    clearTimeout(joinTimer);
    setDot(els.serverDot, false);
    els.serverStatus.textContent = "Server load failed";
    log(`Join failed: ${error.message}`);
    showJoinRetry(`Join failed: ${error.message}`);
  }
}

function bindSocket() {
  socket.on("connect", () => {
    socket.emit("player:join", {
      roomCode,
      name: els.playerName.value.trim() || "Player"
    });
    setDot(els.serverDot, true);
    els.serverStatus.textContent = "Server connected";
  });

  socket.on("disconnect", (reason) => {
    setDot(els.serverDot, false);
    els.serverStatus.textContent = "Server disconnected";
    setBtn(els.joinRoom, "", "Rejoin Room", false);
    // Our own leave/rejoin detaches listeners first, so any disconnect that
    // lands here is the network's or the server's doing.
    if (player && modalKind !== "net") {
      showModal(
        "net",
        "err",
        "Connection lost",
        navigator.onLine
          ? "Lost the connection to the server. Reconnecting automatically — or tap Reconnect to retry now."
          : "Internet disconnected. We'll reconnect automatically when it's back.",
        "Reconnect",
        () => joinRoom()
      );
    }
  });

  socket.on("join:rejected", (message) => {
    clearTimeout(joinTimer);
    log(message);
    showJoinRetry(message);
  });

  socket.on("player:joined", ({ room, player: joined }) => {
    clearTimeout(joinTimer);
    if (modalKind === "retry" || modalKind === "net") hideModal();
    player = joined;
    setBtn(els.joinRoom, "ok", `✓ Joined as Player ${player.slot}`, true);
    els.leaveBtn.classList.remove("hidden");
    log(`Joined as Player ${player.slot}`);
    if (room && room.hostName) {
      hostDisplayName = room.hostName;
      els.hostStatus.textContent = `${hostLabel()} — waiting for stream`;
      log(`Your host is ${hostDisplayName}.`);
    }
  });

  socket.on("room:state", (room) => {
    if (room && room.hostName && room.hostName !== hostDisplayName) {
      hostDisplayName = room.hostName;
      if (pc) {
        els.hostStatus.textContent = `${hostLabel()} ${pc.connectionState}`;
      } else {
        els.hostStatus.textContent = `${hostLabel()} — waiting for stream`;
      }
    }
  });

  socket.on("host:left", () => {
    setDot(els.hostDot, false);
    els.hostStatus.textContent = `${hostLabel()} left`;
    closePeer();
    socket.disconnect();
    showJoinRetry("Host closed the room.");
  });

  socket.on("signal:from-host", async ({ payload }) => {
    if (payload.type === "offer") {
      await acceptOffer(payload);
    } else if (payload.type === "candidate" && payload.candidate && pc) {
      await pc.addIceCandidate(payload.candidate).catch((error) => {
        log(`ICE candidate failed: ${error.message}`);
      });
    }
  });
}

async function acceptOffer(offer) {
  closePeer();
  pc = new RTCPeerConnection(rtcConfig());

  pc.ontrack = (event) => {
    // Minimize the receive jitter buffer: fresher frames beat smoother frames
    // when you're steering a car.
    try {
      event.receiver.playoutDelayHint = 0;
    } catch {}
    try {
      event.receiver.jitterBufferTarget = 0;
    } catch {}
    els.remoteVideo.srcObject = event.streams[0];
    els.empty.style.display = "none";
    els.remoteVideo.play().catch(() => {});
  };

  pc.ondatachannel = (event) => {
    controlChannel = event.channel;
    controlChannel.onopen = () => {
      setDot(els.controlDot, true);
      els.controlStatus.textContent = "Controls connected";
      log("Control channel open.");
    };
    controlChannel.onclose = () => {
      setDot(els.controlDot, false);
      els.controlStatus.textContent = "Controls closed";
    };
  };

  pc.onicecandidate = ({ candidate }) => {
    if (candidate) {
      socket.emit("signal:to-host", {
        roomCode,
        payload: { type: "candidate", candidate }
      });
    }
  };

  pc.onconnectionstatechange = () => {
    if (!pc) return;
    const state = pc.connectionState;
    els.hostStatus.textContent = `${hostLabel()} ${state}`;
    setDot(els.hostDot, state === "connected" ? true : "wait");
    log(`Peer: ${state}`);
    if (state === "failed") {
      setDot(els.hostDot, false);
      closePeer();
      showJoinRetry(
        "The connection to the host failed — this often happens on strict mobile networks. Try again, or switch to Wi-Fi."
      );
    }
  };

  await pc.setRemoteDescription(offer);
  const answer = await pc.createAnswer();
  await pc.setLocalDescription(answer);
  socket.emit("signal:to-host", {
    roomCode,
    payload: pc.localDescription
  });
}

function closePeer() {
  controlChannel?.close();
  pc?.close();
  controlChannel = null;
  pc = null;
  els.remoteVideo.srcObject = null;
  els.empty.style.display = "";
}

function bindKeyboard() {
  // Directions: arrow keys. Face buttons: Enter=OK(A), Esc=Back(B),
  // letters A/S/Z/X mirror the gamepad diamond Y/B/X/A.
  const keys = {
    ArrowUp: "up",
    ArrowDown: "down",
    ArrowLeft: "left",
    ArrowRight: "right",
    Enter: "a",
    Escape: "b",
    KeyA: "y",
    KeyS: "b",
    KeyZ: "x",
    KeyX: "a",
    KeyP: "pause",
    Space: "pause",
    ShiftLeft: "drift",
    ShiftRight: "drift"
  };

  for (const eventName of ["keydown", "keyup"]) {
    window.addEventListener(eventName, (event) => {
      const control = keys[event.code];
      if (!control) return;
      event.preventDefault();
      sources.keyboard[control] = eventName === "keydown";
      refreshControls();
    });
  }
}

function bindTouchControls() {
  document.querySelectorAll("[data-control]").forEach((button) => {
    const control = button.dataset.control;
    const set = (value) => {
      sources.touch[control] = value;
      refreshControls();
    };
    button.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      try {
        button.setPointerCapture(event.pointerId);
      } catch {
        // capture is best-effort; the press must register regardless
      }
      set(true);
    });
    button.addEventListener("pointerup", () => set(false));
    button.addEventListener("pointercancel", () => set(false));
    button.addEventListener("lostpointercapture", () => set(false));
  });
}

function pollGamepad() {
  const pads = navigator.getGamepads ? navigator.getGamepads() : [];
  const pad = gamepadIndex !== null ? pads[gamepadIndex] : [...pads].find(Boolean);
  if (!pad) {
    for (const key of Object.keys(sources.gamepad)) sources.gamepad[key] = false;
    refreshControls();
    return;
  }

  const x = pad.axes[0] || 0;
  const y = pad.axes[1] || 0;
  // Analog stick OR the d-pad (standard-mapping buttons 12-15).
  sources.gamepad.up = y < -0.35 || Boolean(pad.buttons[12]?.pressed);
  sources.gamepad.down = y > 0.35 || Boolean(pad.buttons[13]?.pressed);
  sources.gamepad.left = x < -0.35 || Boolean(pad.buttons[14]?.pressed);
  sources.gamepad.right = x > 0.35 || Boolean(pad.buttons[15]?.pressed);
  sources.gamepad.a = Boolean(pad.buttons[0]?.pressed);
  sources.gamepad.b = Boolean(pad.buttons[1]?.pressed);
  sources.gamepad.x = Boolean(pad.buttons[2]?.pressed);
  sources.gamepad.y = Boolean(pad.buttons[3]?.pressed);
  sources.gamepad.action = Boolean(pad.buttons[7]?.pressed);
  sources.gamepad.drift = Boolean(pad.buttons[6]?.pressed);
  sources.gamepad.pause = Boolean(pad.buttons[9]?.pressed);
  refreshControls();
}

function queueControlSend() {
  if (controlSendQueued) return;
  controlSendQueued = true;
  requestAnimationFrame(() => {
    controlSendQueued = false;
    sendControls(false);
  });
}

function controlsSignature() {
  return JSON.stringify(controls);
}

function sendControls(force = false) {
  if (!controlChannel || controlChannel.readyState !== "open") return;
  if (controlChannel.bufferedAmount > 8192) return;
  const signature = controlsSignature();
  if (!force && signature === lastSentControlsSignature) return;
  lastSentControlsSignature = signature;
  controlChannel.send(JSON.stringify({
    type: "input",
    input: {
      buttons: { ...controls },
      ts: performance.now()
    }
  }));
}

function paintTouchControls() {
  document.querySelectorAll("[data-control]").forEach((button) => {
    button.setAttribute("aria-pressed", controls[button.dataset.control] ? "true" : "false");
  });
}

function setDot(dot, state) {
  dot.classList.toggle("on", state === true);
  dot.classList.toggle("wait", state === "wait");
}

function setBtn(button, cls, label, disabled) {
  button.className = cls;
  button.textContent = label;
  button.disabled = disabled;
}

async function toggleFullscreen() {
  try {
    if (document.fullscreenElement) {
      await document.exitFullscreen();
    } else if (els.stage.requestFullscreen) {
      await els.stage.requestFullscreen();
    } else if (els.remoteVideo.webkitEnterFullscreen) {
      els.remoteVideo.webkitEnterFullscreen();
    }
  } catch (error) {
    log(`Fullscreen failed: ${error.message}`);
  }
  pokeFsButton();
}

function paintFsButton() {
  const active = Boolean(document.fullscreenElement);
  els.fsBtn.textContent = active ? "✕" : "⛶";
  els.fsBtn.setAttribute("aria-label", active ? "Exit fullscreen" : "Enter fullscreen");
}

function pokeFsButton() {
  els.stageTools.classList.remove("fs-hidden");
  clearTimeout(fsTimer);
  fsTimer = setTimeout(() => els.stageTools.classList.add("fs-hidden"), 2500);
}

function log(message) {
  const time = new Date().toLocaleTimeString();
  els.log.textContent += `[${time}] ${message}\n`;
  els.log.scrollTop = els.log.scrollHeight;
}

function rtcConfig() {
  return window.BBR_RTC_CONFIG || {
    iceServers: [{ urls: "stun:stun.l.google.com:19302" }]
  };
}

function loadSocketIo(serverUrl) {
  if (window.io) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = `${serverUrl}/static/socket.io.min.js`;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("Could not load socket.io client."));
    document.head.append(script);
  });
}
