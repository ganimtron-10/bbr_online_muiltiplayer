const $ = (id) => document.getElementById(id);

const roomCode = getRoomCode();
const LAN_MODE = new URL(location.href).searchParams.get("lan") === "1";
const QUALITY_KEY = LAN_MODE ? "bbr.qualityMode.lan" : "bbr.qualityMode";
const peers = new Map();
let socket = null;
let localStream = null;
let inputAgent = null;
let inviteUrl = "";

const QUALITY_PROFILES = {
  lanUltra: {
    label: "LAN Ultra - same Wi-Fi",
    width: 1920,
    height: 1080,
    fps: 60,
    bitrate: 8000000,
    relayedBitrate: 6000000
  },
  mobile: {
    label: "Mobile data - fastest",
    width: 854,
    height: 480,
    fps: 30,
    bitrate: 850000,
    relayedBitrate: 650000
  },
  balanced: {
    label: "Balanced",
    width: 960,
    height: 540,
    fps: 45,
    bitrate: 1500000,
    relayedBitrate: 950000
  },
  wifi: {
    label: "Wi-Fi sharp",
    width: 1280,
    height: 720,
    fps: 60,
    bitrate: 2600000,
    relayedBitrate: 1200000
  }
};

const els = {
  roomCode: $("roomCode"),
  serverUrl: $("serverUrl"),
  hostName: $("hostName"),
  qualityMode: $("qualityMode"),
  shareAudio: $("shareAudio"),
  connectServer: $("connectServer"),
  copyInvite: $("copyInvite"),
  startCapture: $("startCapture"),
  connectAgent: $("connectAgent"),
  preview: $("preview"),
  empty: $("empty"),
  players: $("players"),
  log: $("log"),
  serverDot: $("serverDot"),
  serverStatus: $("serverStatus"),
  captureDot: $("captureDot"),
  captureStatus: $("captureStatus"),
  agentDot: $("agentDot"),
  agentStatus: $("agentStatus"),
  resetBtn: $("resetBtn"),
  modal: $("modal"),
  modalCard: $("modalCard"),
  modalTitle: $("modalTitle"),
  modalText: $("modalText"),
  modalAction: $("modalAction"),
  modalClose: $("modalClose"),
  qualityToast: $("qualityToast")
};

let modalActionFn = null;
let toastTimer = null;
els.modalClose.addEventListener("click", hideModal);
els.modalAction.addEventListener("click", () => {
  const run = modalActionFn;
  hideModal();
  if (run) run();
});

function showModal(tone, title, text, actionLabel, actionFn) {
  els.modalCard.className = `modal-card ${tone}`;
  els.modalTitle.textContent = title;
  els.modalText.textContent = text;
  els.modalAction.textContent = actionLabel;
  els.modalAction.classList.remove("hidden");
  modalActionFn = actionFn;
  els.modal.classList.remove("hidden");
}

function hideModal() {
  modalActionFn = null;
  els.modal.classList.add("hidden");
}

function showQualityToast() {
  const text = {
    lanUltra: "LAN Ultra: full 1080p 60 FPS for same-network play.",
    mobile: "Mobile data: lower bitrate and 30 FPS for less steering delay.",
    balanced: "Balanced: clearer video with moderate latency.",
    wifi: "Wi-Fi sharp: best picture for strong low-lag connections."
  }[els.qualityMode.value] || "Choose lower quality when remote players feel steering delay.";
  clearTimeout(toastTimer);
  els.qualityToast.textContent = text;
  els.qualityToast.classList.remove("hidden");
  toastTimer = setTimeout(hideQualityToast, 2400);
}

function hideQualityToast() {
  clearTimeout(toastTimer);
  els.qualityToast.classList.add("hidden");
}

els.resetBtn.addEventListener("click", () => {
  showModal(
    "warn",
    "Disconnect & reset?",
    "All players will be disconnected and this host page will reload fresh.",
    "Disconnect",
    resetHostSession
  );
});

function resetHostSession() {
  log("Resetting host session...");
  for (const playerId of [...peers.keys()]) closePeer(playerId);
  localStream?.getTracks().forEach((track) => track.stop());
  inputAgent?.close();
  socket?.disconnect();
  location.reload();
}

els.roomCode.textContent = roomCode;
els.serverUrl.value = defaultServerUrl();
els.hostName.value = defaultHostName();
els.hostName.addEventListener("change", () => {
  localStorage.setItem("bbr.hostName", els.hostName.value.trim());
});
if (LAN_MODE) {
  const lanOption = document.createElement("option");
  lanOption.value = "lanUltra";
  lanOption.textContent = "LAN Ultra - 1080p60";
  els.qualityMode.prepend(lanOption);
}
els.qualityMode.value = localStorage.getItem(QUALITY_KEY) || (LAN_MODE ? "lanUltra" : "mobile");
const qualityControl = els.qualityMode.closest(".field-label");
qualityControl.addEventListener("mouseenter", () => showQualityToast());
qualityControl.addEventListener("mouseleave", hideQualityToast);
els.qualityMode.addEventListener("focus", () => showQualityToast());
els.qualityMode.addEventListener("blur", hideQualityToast);
els.qualityMode.addEventListener("change", () => {
  localStorage.setItem(QUALITY_KEY, els.qualityMode.value);
  const profile = selectedQuality();
  showQualityToast();
  log(
    localStream
      ? `Quality changed to ${profile.label}. Click Share Game Window again to apply capture size.`
      : `Quality set to ${profile.label}.`
  );
  for (const peer of peers.values()) {
    if (peer.pc) tuneForPath(peer.player, peer.pc, peer.videoSender, 0, true);
  }
});
els.shareAudio.checked = localStorage.getItem("bbr.shareAudio") === "1";
els.shareAudio.addEventListener("change", () => {
  localStorage.setItem("bbr.shareAudio", els.shareAudio.checked ? "1" : "0");
  log(
    localStream
      ? "Audio setting changed. Click Share Game Window again to apply it."
      : `Share audio ${els.shareAudio.checked ? "enabled" : "disabled"}.`
  );
});

function defaultHostName() {
  const fromQuery = new URL(location.href).searchParams.get("name");
  if (fromQuery && fromQuery.trim()) return fromQuery.trim().slice(0, 24);
  return localStorage.getItem("bbr.hostName") || "Host";
}

els.connectServer.addEventListener("click", connectServer);
els.copyInvite.addEventListener("click", copyInvite);
els.startCapture.addEventListener("click", startCapture);
els.connectAgent.addEventListener("click", connectAgent);

setDot(els.serverDot, false);
setDot(els.captureDot, false);
setDot(els.agentDot, false);

function getRoomCode() {
  const url = new URL(location.href);
  const fromQuery = url.searchParams.get("room");
  if (fromQuery) return fromQuery.trim().toUpperCase();

  const parts = location.pathname.split("/").filter(Boolean);
  const last = parts[parts.length - 1];
  if (last && last !== "host" && last !== "host.html") {
    return last.trim().toUpperCase();
  }

  return Math.random().toString(36).slice(2, 8).toUpperCase();
}

function defaultServerUrl() {
  const url = new URL(location.href);
  const saved = localStorage.getItem("bbr.signalServer") || "";
  const query = url.searchParams.get("signal") || "";
  const isLocal = ["localhost", "127.0.0.1", ""].includes(location.hostname);
  if (query) return query.replace(/\/$/, "");
  if (saved) return saved;
  return isLocal && location.port === "28998" ? "" : location.origin;
}

async function connectServer() {
  const serverUrl = els.serverUrl.value.trim().replace(/\/$/, "");
  if (!serverUrl) {
    log("Enter your VPS signal server URL first.");
    return;
  }

  localStorage.setItem("bbr.signalServer", serverUrl);
  setBtn(els.connectServer, "busy", "Connecting…", true);
  els.serverStatus.textContent = "Loading socket client";
  setDot(els.serverDot, "wait");

  try {
    await loadSocketIo(serverUrl);
    socket?.disconnect();
    socket = window.io(serverUrl, {
      transports: ["websocket", "polling"],
      reconnection: true
    });
    bindSocket(serverUrl);
  } catch (error) {
    setBtn(els.connectServer, "", "Connect Server", false);
    els.serverStatus.textContent = "Server load failed";
    setDot(els.serverDot, false);
    log(`Server error: ${error.message}`);
  }
}

function bindSocket(serverUrl) {
  socket.on("connect", () => {
    socket.emit("host:join", {
      roomCode,
      name: els.hostName.value.trim() || "Host"
    });
    els.serverStatus.textContent = "Server connected";
    setDot(els.serverDot, true);
    setBtn(els.connectServer, "ok", "✓ Server Connected", true);
    if (!localStream) els.startCapture.disabled = false;
    els.resetBtn.classList.remove("hidden");
    log(`Connected to ${serverUrl}`);
  });

  socket.on("disconnect", () => {
    els.serverStatus.textContent = "Server disconnected";
    setDot(els.serverDot, false);
    setBtn(els.connectServer, "", "Reconnect Server", false);
  });

  socket.on("host:joined", ({ playUrl }) => {
    inviteUrl = playUrl || `${serverUrl}/play/${roomCode}`;
    els.copyInvite.disabled = false;
    log(`Invite: ${inviteUrl}`);
  });

  socket.on("room:state", renderRoom);
  socket.on("host:replaced", () => log("Another host joined this room."));

  socket.on("player:joined", async (player) => {
    log(`${player.name} joined as slot ${player.slot}`);
    renderPlayer(player);
    if (localStream) await createPeer(player);
  });

  socket.on("player:left", (player) => {
    log(`${player.name} left`);
    closePeer(player.id);
    agentSend({ type: "unplug", slot: player.slot });
    renderRoom({ players: [...peers.values()].map((p) => p.player) });
  });

  socket.on("signal:from-player", async ({ playerId, payload }) => {
    const peer = peers.get(playerId);
    if (!peer) return;

    if (payload.type === "answer") {
      await peer.pc.setRemoteDescription(payload);
      log(`Peer answer received from slot ${peer.player.slot}`);
    } else if (payload.type === "candidate" && payload.candidate) {
      await peer.pc.addIceCandidate(payload.candidate).catch((error) => {
        log(`ICE candidate failed: ${error.message}`);
      });
    }
  });
}

async function startCapture() {
  setBtn(els.startCapture, "busy", "Choosing window…", true);
  try {
    const profile = selectedQuality();
    const stream = await navigator.mediaDevices.getDisplayMedia(captureConstraints(profile));
    const previous = localStream;
    localStream = stream;
    previous?.getTracks().forEach((track) => track.stop());
    els.preview.srcObject = stream;
    els.empty.style.display = "none";
    els.captureStatus.textContent = "Capture running";
    setDot(els.captureDot, true);
    setBtn(els.startCapture, "ok", "✓ Sharing — click to change", false);
    log(`Screen capture started at ${profile.label}.`);

    stream.getVideoTracks()[0]?.addEventListener("ended", () => {
      if (localStream !== stream) return;
      els.captureStatus.textContent = "Capture stopped";
      setDot(els.captureDot, false);
      els.empty.style.display = "";
      setBtn(els.startCapture, "", "Share Game Window", false);
      for (const playerId of peers.keys()) closePeer(playerId);
    });

    for (const peer of peers.values()) {
      await createPeer(peer.player);
    }
  } catch (error) {
    setBtn(els.startCapture, "", "Share Game Window", false);
    log(`Capture failed: ${error.message}`);
  }
}

async function createPeer(player) {
  if (!socket?.connected || !localStream) return;
  closePeer(player.id);

  const pc = new RTCPeerConnection(rtcConfig());
  const dc = pc.createDataChannel("controls", {
    ordered: false,
    maxRetransmits: 0
  });
  peers.set(player.id, { player, pc, dc, videoSender: null });

  const videoTrack = localStream.getVideoTracks()[0];
  if (videoTrack) videoTrack.contentHint = "motion";
  let videoSender = null;
  if (videoTrack) {
    const profile = selectedQuality();
    const transceiver = pc.addTransceiver(videoTrack, {
      direction: "sendonly",
      streams: [localStream],
      sendEncodings: [
        {
          maxBitrate: profile.bitrate,
          maxFramerate: profile.fps,
          scaleResolutionDownBy: 1
        }
      ]
    });
    videoSender = transceiver.sender;
  }
  for (const track of localStream.getTracks()) {
    if (track.kind === "video") continue;
    pc.addTrack(track, localStream);
  }
  peers.get(player.id).videoSender = videoSender;

  pc.onicecandidate = ({ candidate }) => {
    if (candidate) {
      socket.emit("signal:to-player", {
        playerId: player.id,
        payload: { type: "candidate", candidate }
      });
    }
  };

  pc.onconnectionstatechange = () => {
    log(`Slot ${player.slot} peer: ${pc.connectionState}`);
    if (pc.connectionState === "connected") {
      tuneForPath(player, pc, videoSender);
    }
  };

  dc.onopen = () => {
    log(`Controls open for slot ${player.slot}`);
    agentSend({ type: "plug", slot: player.slot });
  };
  dc.onclose = () => log(`Controls closed for slot ${player.slot}`);
  dc.onmessage = (event) => {
    try {
      const message = JSON.parse(event.data);
      if (message.type === "input") {
        forwardInput(player, message.input);
      }
    } catch {
      log(`Bad input packet from slot ${player.slot}`);
    }
  };

  const offer = await pc.createOffer({
    offerToReceiveAudio: false,
    offerToReceiveVideo: false
  });
  await pc.setLocalDescription(offer);
  socket.emit("signal:to-player", {
    playerId: player.id,
    payload: pc.localDescription
  });
  log(`Offer sent to ${player.name}`);
}

// true / false when the selected pair is known, null while it isn't yet.
async function isRelayed(pc) {
  const stats = await pc.getStats();
  let pair = null;
  stats.forEach((report) => {
    if (report.type === "transport" && report.selectedCandidatePairId) {
      pair = stats.get(report.selectedCandidatePairId);
    }
  });
  if (!pair) {
    stats.forEach((report) => {
      if (
        report.type === "candidate-pair" &&
        (report.selected || (report.nominated && report.state === "succeeded"))
      ) {
        pair = report;
      }
    });
  }
  if (!pair || !pair.localCandidateId) return null;
  const local = stats.get(pair.localCandidateId);
  const remote = stats.get(pair.remoteCandidateId);
  return Boolean(
    (local && local.candidateType === "relay") ||
    (remote && remote.candidateType === "relay")
  );
}

// Keep latency low: prefer fresh frames over sharp frames, and cap bitrate so
// slow links don't queue video (queued frames = steering lag). Relayed paths
// (mobile data) get a tighter cap. Encodings only exist after negotiation,
// so this runs once the peer is connected, retrying briefly if needed.
async function tuneForPath(player, pc, sender, attempt = 0) {
  if (!sender || pc.connectionState !== "connected") return;
  try {
    const params = sender.getParameters();
    const relayed = await isRelayed(pc);
    if (relayed === null || !params.encodings || !params.encodings.length) {
      if (attempt < 6) setTimeout(() => tuneForPath(player, pc, sender, attempt + 1), 1000);
      return;
    }
    await applySenderProfile(player, pc, sender, relayed, false);
    log(
      relayed
        ? `Slot ${player.slot} connects via relay — stream tuned for smoother steering.`
        : `Slot ${player.slot} stream capped for low latency.`
    );
  } catch (error) {
    log(`Stream tuning skipped: ${error.message}`);
  }
}

async function applySenderProfile(player, pc, sender, relayed, preConnect = false) {
  if (!sender) return;
  const profile = selectedQuality();
  const params = sender.getParameters();
  if (!params.encodings || !params.encodings.length) params.encodings = [{}];
  params.degradationPreference = "maintain-framerate";
  params.encodings[0].maxBitrate = relayed ? profile.relayedBitrate : profile.bitrate;
  params.encodings[0].maxFramerate = relayed ? Math.min(profile.fps, 30) : profile.fps;
  params.encodings[0].scaleResolutionDownBy = 1;
  await sender.setParameters(params);
  if (!preConnect && pc.connectionState === "connected") {
    log(`Slot ${player.slot} quality profile: ${profile.label}.`);
  }
}

function selectedQuality() {
  return QUALITY_PROFILES[els.qualityMode.value] || QUALITY_PROFILES.mobile;
}

function captureConstraints(profile) {
  return {
    video: {
      frameRate: { ideal: profile.fps, max: profile.fps },
      width: { ideal: profile.width, max: profile.width },
      height: { ideal: profile.height, max: profile.height }
    },
    audio: els.shareAudio.checked
  };
}

function closePeer(playerId) {
  const peer = peers.get(playerId);
  if (!peer) return;
  peer.dc?.close();
  peer.pc?.close();
  peers.delete(playerId);
}

function connectAgent() {
  inputAgent?.close();
  inputAgent = new WebSocket("ws://127.0.0.1:28999");
  els.agentStatus.textContent = "Input agent connecting";
  setDot(els.agentDot, "wait");
  setBtn(els.connectAgent, "busy", "Connecting…", true);

  inputAgent.addEventListener("open", () => {
    els.agentStatus.textContent = "Input agent connected";
    setDot(els.agentDot, true);
    setBtn(els.connectAgent, "ok", "✓ Agent Connected", true);
    log("Input agent connected.");
  });

  inputAgent.addEventListener("close", () => {
    els.agentStatus.textContent = "Input agent disconnected";
    setDot(els.agentDot, false);
    setBtn(els.connectAgent, "secondary", "Reconnect Input Agent", false);
  });

  inputAgent.addEventListener("error", () => {
    els.agentStatus.textContent = "Input agent error";
    setDot(els.agentDot, false);
  });
}

function agentSend(message) {
  if (!inputAgent || inputAgent.readyState !== WebSocket.OPEN) return;
  inputAgent.send(JSON.stringify(message));
}

function forwardInput(player, input) {
  agentSend({
    type: "input",
    playerId: player.id,
    slot: player.slot,
    input
  });
}

async function copyInvite() {
  if (!inviteUrl) return;
  await navigator.clipboard.writeText(inviteUrl).catch(() => {});
  log("Invite link copied.");
}

function renderRoom(room) {
  els.players.textContent = "";
  for (const player of room.players || []) renderPlayer(player);
}

function renderPlayer(player) {
  let row = document.querySelector(`[data-player-id="${player.id}"]`);
  if (!row) {
    row = document.createElement("div");
    row.className = "player";
    row.dataset.playerId = player.id;
    els.players.append(row);
  }
  row.innerHTML = `<span>${escapeHtml(player.name)}</span><strong>P${player.slot}</strong>`;
  if (!peers.has(player.id)) {
    peers.set(player.id, { player, pc: null, dc: null, videoSender: null });
  } else {
    peers.get(player.id).player = player;
  }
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

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
