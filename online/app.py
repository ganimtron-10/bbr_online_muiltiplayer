from __future__ import annotations

import json
import os
import re
from functools import wraps
from threading import RLock
import secrets
import time
from dataclasses import dataclass, field

from flask import Flask, jsonify, redirect, render_template, request, url_for
from flask_socketio import SocketIO, close_room, emit, join_room


PORT = int(os.environ.get("PORT", "8080"))
PUBLIC_URL = os.environ.get("PUBLIC_URL", "").rstrip("/")
MAX_REMOTE_PLAYERS = min(3, max(1, int(os.environ.get("MAX_REMOTE_PLAYERS", "3"))))
ROOM_CODE = re.compile(r"[A-Z0-9_-]{1,32}")

app = Flask(__name__)
app.config["SECRET_KEY"] = os.environ.get("SECRET_KEY", secrets.token_hex(16))
app.jinja_env.globals["ice_servers"] = json.loads(os.environ.get(
    "ICE_SERVERS", '[{"urls":"stun:stun.l.google.com:19302"}]'
))
socketio = SocketIO(app, cors_allowed_origins="*", async_mode="threading")


@dataclass
class Player:
    id: str
    name: str
    slot: int


@dataclass
class Room:
    code: str
    host_id: str | None = None
    host_name: str = "Host"
    listed: bool = False
    remote_limit: int = MAX_REMOTE_PLAYERS
    players: dict[str, Player] = field(default_factory=dict)
    created_at: float = field(default_factory=time.time)


rooms: dict[str, Room] = {}
clients: dict[str, dict[str, object]] = {}


room_lock = RLock()


def synchronized(handler):
    @wraps(handler)
    def wrapped(*args, **kwargs):
        with room_lock:
            return handler(*args, **kwargs)
    return wrapped


def make_room_code() -> str:
    return secrets.token_hex(3).upper()


def room_state(room_code: str) -> Room:
    room = rooms.get(room_code)
    if room is None:
        room = Room(code=room_code)
        rooms[room_code] = room
    return room


def public_room(room: Room) -> dict[str, object]:
    return {
        "code": room.code,
        "hasHost": bool(room.host_id),
        "hostName": room.host_name,
        "players": [
            {
                "id": player.id,
                "name": player.name,
                "slot": player.slot,
                "connected": True,
            }
            for player in room.players.values()
        ],
    }


def first_open_slot(room: Room) -> int | None:
    used = {player.slot for player in room.players.values()}
    for slot in range(2, 2 + room.remote_limit):
        if slot not in used:
            return slot
    return None


def emit_room(room: Room) -> None:
    socketio.emit("room:state", public_room(room), to=room.code)


def origin_url() -> str:
    if PUBLIC_URL:
        return PUBLIC_URL
    return request.host_url.rstrip("/")


@app.get("/")
@synchronized
def index():
    available = sorted(
        (room for room in rooms.values() if room.listed and room.host_id and first_open_slot(room)),
        key=lambda room: room.created_at,
    )
    return render_template("lobby.html", available=available)


@app.get("/join")
def join_by_code():
    code = request.args.get("code", "").strip().upper()
    if not ROOM_CODE.fullmatch(code):
        return "Enter a valid room code.", 400
    return redirect(url_for("play", room=code))


@app.get("/create")
def create():
    return redirect(url_for("host", room=make_room_code()))


@app.get("/host/<room>")
def host(room: str):
    return render_template("host.html", room_code=room.upper(), public_url=PUBLIC_URL, max_guests=MAX_REMOTE_PLAYERS)


@app.get("/play/<room>")
def play(room: str):
    return render_template("player.html", room_code=room.upper(), public_url=PUBLIC_URL)


@app.get("/health")
def health():
    return jsonify({"ok": True, "rooms": len(rooms), "publicUrl": PUBLIC_URL})


@socketio.on("host:join")
@synchronized
def host_join(data):
    sid = request.sid
    code = str(data.get("roomCode", "")).strip().upper()
    if not ROOM_CODE.fullmatch(code) or sid in clients:
        emit("error:message", "Invalid room code or session already joined.")
        return
    if code in rooms and (rooms[code].host_id or rooms[code].players):
        emit("error:message", "That room is in use. Create a new room.")
        return
    limit = data.get("remoteLimit", MAX_REMOTE_PLAYERS)
    if type(limit) is not int or not 1 <= limit <= MAX_REMOTE_PLAYERS:
        emit("error:message", "Invalid player limit.")
        return
    room = room_state(code)
    room.remote_limit = limit
    room.listed = data.get("listed") is True

    join_room(code)
    clients[sid] = {"roomCode": code, "role": "host"}
    room.host_id = sid
    room.host_name = str(data.get("name") or "Host")[:24]

    emit(
        "host:joined",
        {
            "room": public_room(room),
            "playUrl": f"{origin_url()}/play/{code}",
        },
    )
    emit_room(room)


@socketio.on("player:join")
@synchronized
def player_join(data):
    sid = request.sid
    code = str(data.get("roomCode", "")).strip().upper()
    room = rooms.get(code)
    if room is None or not room.host_id:
        emit("join:rejected", "No host is waiting in that room.")
        return

    if sid in clients:
        emit("join:rejected", "Already joined a room.")
        return

    slot = first_open_slot(room)
    if slot is None:
        emit("join:rejected", "This room is full.")
        return

    player = Player(
        id=sid,
        name=str(data.get("name") or f"Player {slot}")[:24],
        slot=slot,
    )
    room.players[sid] = player
    join_room(code)
    clients[sid] = {"roomCode": code, "role": "player", "slot": slot}

    player_payload = {"id": player.id, "name": player.name, "slot": player.slot}
    emit("player:joined", {"room": public_room(room), "player": player_payload})
    socketio.emit("player:joined", player_payload, to=room.host_id)
    emit_room(room)


@socketio.on("signal:to-host")
@synchronized
def signal_to_host(data):
    code = str(data.get("roomCode", "")).strip().upper()
    room = rooms.get(code)
    if room is None or not room.host_id or request.sid not in room.players:
        return
    socketio.emit(
        "signal:from-player",
        {"playerId": request.sid, "payload": data.get("payload")},
        to=room.host_id,
    )


@socketio.on("signal:to-player")
@synchronized
def signal_to_player(data):
    player_id = data.get("playerId")
    client = clients.get(request.sid, {})
    room = rooms.get(client.get("roomCode"))
    if room and room.host_id == request.sid and player_id in room.players:
        socketio.emit(
            "signal:from-host",
            {"hostId": request.sid, "payload": data.get("payload")},
            to=player_id,
        )


@socketio.on("disconnect")
@synchronized
def disconnect():
    sid = request.sid
    client = clients.pop(sid, None)
    if not client:
        return

    code = str(client.get("roomCode", ""))
    room = rooms.get(code)
    if room is None:
        return

    if client.get("role") == "host" and room.host_id == sid:
        room.host_id = None
        socketio.emit("host:left", to=code)
        for player_id in room.players:
            clients.pop(player_id, None)
        close_room(code)
        rooms.pop(code)
        return

    if client.get("role") == "player":
        player = room.players.pop(sid, None)
        if room.host_id and player:
            socketio.emit(
                "player:left",
                {"id": player.id, "name": player.name, "slot": player.slot},
                to=room.host_id,
            )

    emit_room(room)
    if not room.host_id and not room.players:
        rooms.pop(code, None)


if __name__ == "__main__":
    print(f"BBR Flask online server listening on http://0.0.0.0:{PORT}")
    socketio.run(app, host="0.0.0.0", port=PORT, allow_unsafe_werkzeug=True)
