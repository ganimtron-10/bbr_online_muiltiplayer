from __future__ import annotations

import json
import math
from pathlib import Path
import os
import re
from functools import wraps
from threading import RLock
import secrets
import time
from dataclasses import dataclass, field

from flask import Flask, abort, jsonify, redirect, render_template, request, send_from_directory, url_for
from flask_socketio import SocketIO, close_room, emit, join_room


PORT = int(os.environ.get("PORT", "8080"))
PUBLIC_URL = os.environ.get("PUBLIC_URL", "").rstrip("/")
MAX_REMOTE_PLAYERS = min(3, max(1, int(os.environ.get("MAX_REMOTE_PLAYERS", "3"))))
ROOM_CODE = re.compile(r"[A-Z0-9_-]{1,32}")

app = Flask(__name__)
catalog = Path(app.static_folder) / "local-game/courses.json"
courses = json.loads(catalog.read_text()) if catalog.is_file() else {
    "BeachA": {"name": "Paradise Beach", "length": 2258.95109323772, "file": "beach.json"}
}
vehicle_catalog = catalog.with_name("vehicles.json")
vehicles = json.loads(vehicle_catalog.read_text()) if vehicle_catalog.is_file() else {}
app.jinja_env.globals["courses"] = courses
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
    body: int = 1
    driver: str = "Rad"
    paint: int | None = None
    decal: str = "None"


@dataclass
class Room:
    code: str
    host_id: str | None = None
    host_name: str = "Host"
    engine_stage: int = 0
    handling_stage: int = 0
    host_body: int = 1
    host_driver: str = "Rad"
    host_paint: int | None = None
    host_decal: str = "None"
    browser: bool = False
    vehicle: str = "Buggy"
    course: str = "BeachA"
    racing: bool = False
    boosts: bool = True
    oil_enabled: bool = False
    slicks: dict[int, tuple[str, float, float]] = field(default_factory=dict)
    collected: set[tuple[int, int]] = field(default_factory=set)
    laps: int = 1
    started_at: float = 0
    finished: dict[str, dict] = field(default_factory=dict)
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


def body_choice(data, course, vehicle="Buggy"):
    choice = data.get("body", 1)
    if type(choice) is int and 1 <= choice <= vehicles.get(vehicle, courses[course]).get("bodyCount", 1):
        return choice
    return 1


def paint_choice(data, course):
    paint = data.get("paint")
    return paint if type(paint) is int and paint in courses[course].get("paints", {}).values() else None


def decal_choice(data, course):
    choice = data.get("decal")
    return choice if choice in courses[course].get("decals", []) else "None"


def driver_choice(data, course):
    choice = data.get("driver")
    return choice if isinstance(choice, str) and choice in courses[course].get("drivers", {}) else "Rad"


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
        "vehicle": room.vehicle,
        "engineStage": room.engine_stage,
        "handlingStage": room.handling_stage,
        "hostBody": room.host_body,
        "hostPaint": room.host_paint,
        "hostDecal": room.host_decal,
        "hostDriver": room.host_driver,
        "hostId": room.host_id,
        "racing": room.racing,
        "laps": room.laps,
        "results": list(room.finished.values()),
        "course": room.course,
        "players": [
            {
                "id": player.id,
                "name": player.name,
                "slot": player.slot,
                "body": player.body,
                "paint": player.paint,
                "decal": player.decal,
                "driver": player.driver,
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


def lobby_page(code="", error=None):
    available = sorted(
        (room for room in rooms.values() if room.listed and room.host_id and not room.racing and first_open_slot(room)),
        key=lambda room: room.created_at,
    )
    return render_template("lobby.html", available=available, code=code, error=error,
                           prepared=(Path(app.static_folder) / "local-game/beach.json").is_file())


@app.get("/")
@synchronized
def index():
    return lobby_page()


@app.get("/join")
@synchronized
def join_by_code():
    code = request.args.get("code", "").strip().upper()
    if not ROOM_CODE.fullmatch(code):
        return lobby_page(code[:32], "Use letters, numbers, hyphens or underscores for the room code."), 400
    room = rooms.get(code)
    if not room or not room.host_id:
        return lobby_page(code, "No host is waiting in that room. Check the code and try again."), 404
    if room.racing:
        return lobby_page(code, "That race is underway. Join after the finish."), 409
    if first_open_slot(room) is None:
        return lobby_page(code, "That room is full. Try another room."), 409
    return redirect(url_for("browser_race" if room.browser else "play", room=code))


@app.get("/create")
def create():
    return redirect(url_for("host", room=make_room_code()))


@app.get("/host/<room>")
def host(room: str):
    return render_template("host.html", room_code=room.upper(), public_url=PUBLIC_URL, max_guests=MAX_REMOTE_PLAYERS)


@app.get("/play/<room>")
def play(room: str):
    return render_template("player.html", room_code=room.upper(), public_url=PUBLIC_URL)


@app.get("/static/local-game/<asset>")
def game_asset(asset):
    folder = Path(app.static_folder) / "local-game"
    types = {entry["file"]: "application/json" for entry in courses.values()}
    types.update({entry["file"]: "application/json" for entry in vehicles.values()})
    if asset.startswith("driver-") and asset.endswith(".json") and (folder / (asset + ".gz")).is_file():
        types[asset] = "application/json"
    geometry = re.fullmatch(r"models-[0-9a-f]{32}\.json", asset)
    binary_geometry = re.fullmatch(r"geometry-[0-9a-f]{32}\.bin", asset)
    if binary_geometry:
        types[asset] = "application/octet-stream"
    if geometry:
        types[asset] = "application/json"
    types["three.module.min.js"] = "text/javascript"
    if asset not in types:
        if re.fullmatch(r"texture-[0-9a-f]{32}\.webp", asset):
            response = send_from_directory(folder, asset, max_age=31536000)
            response.cache_control.immutable = True
            return response
        return send_from_directory(folder, asset)
    packed = asset + ".gz"
    use_gzip = request.accept_encodings["gzip"] > 0 and (folder / packed).is_file()
    response = send_from_directory(folder, packed if use_gzip else asset, mimetype=types[asset])
    if geometry or binary_geometry:
        response.cache_control.no_cache = None
        response.cache_control.public = True
        response.cache_control.max_age = 31536000
        response.cache_control.immutable = True
    response.vary.add("Accept-Encoding")
    if use_gzip:
        response.headers["Content-Encoding"] = "gzip"
    return response


@app.get("/circuit/new")
def new_browser_race():
    course = request.args.get("course", "BeachA")
    if course not in courses:
        abort(404)
    vehicle = request.args.get("vehicle", "Buggy")
    if vehicle != "Buggy" and vehicle not in vehicles:
        abort(404)
    return redirect(url_for("browser_race", room=make_room_code(), host=1, course=course, vehicle=vehicle))


@app.get("/circuit/room/<room>")
@synchronized
def browser_race(room):
    active = rooms.get(room.upper())
    course = active.course if active else request.args.get("course", "BeachA")
    if course not in courses:
        abort(404)
    vehicle = active.vehicle if active else request.args.get("vehicle", "Buggy")
    if vehicle != "Buggy" and vehicle not in vehicles:
        abort(404)
    return render_template("circuit.html", vehicles=vehicles, vehicle=vehicle, setup=vehicles.get(vehicle, courses[course]), room=room.upper(), course=course, engine_stage=active.engine_stage if active else 0,
                           handling_stage=active.handling_stage if active else 0, host=request.args.get("host") == "1",
                           max_guests=MAX_REMOTE_PLAYERS)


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
    laps = data.get("laps", 1)
    if type(laps) is not int or laps not in (1, 2, 3):
        emit("error:message", "Select one to three laps.")
        return
    course = data.get("course", "BeachA")
    if not isinstance(course, str) or course not in courses:
        emit("error:message", "Select an available course.")
        return
    vehicle = data.get("vehicle", "Buggy")
    if not isinstance(vehicle, str) or (vehicle != "Buggy" and vehicle not in vehicles):
        emit("error:message", "Select an available vehicle.")
        return
    setup = vehicles.get(vehicle, courses[course])
    stage = data.get("engineStage", 0)
    if type(stage) is not int or not 0 <= stage < (len(setup.get("engines", [])) or 1):
        emit("error:message", "Select an available engine stage.")
        return
    handling = data.get("handlingStage", 0)
    if type(handling) is not int or not 0 <= handling < (len(setup.get("handlingStages", [])) or 1):
        emit("error:message", "Select an available handling stage.")
        return
    room = room_state(code)
    room.vehicle = vehicle
    room.course = course
    room.engine_stage = stage
    room.handling_stage = handling
    room.host_body = body_choice(data, course, vehicle)
    room.host_paint = paint_choice(data, course)
    room.host_decal = decal_choice(data, course)
    room.host_driver = driver_choice(data, course)
    room.boosts = data.get("boosts", True) is True
    room.oil_enabled = room.boosts and data.get("oil") is True and "oil" in courses[course]
    room.browser = data.get("browser") is True
    room.laps = laps
    room.remote_limit = limit
    room.listed = data.get("listed") is True

    join_room(code)
    clients[sid] = {"roomCode": code, "role": "host", "startLights": data.get("startLights") is True, "canDance": data.get("danceFever") is True, "canSwap": data.get("telezorp") is True}
    room.host_id = sid
    room.host_name = str(data.get("name") or "Host")[:24]

    emit(
        "host:joined",
        {
            "room": public_room(room),
            "serverClock": time.monotonic() * 1000,
            "invitePath": url_for("browser_race", room=code) if room.browser and not PUBLIC_URL else None,
            "playUrl": origin_url() + url_for("browser_race" if room.browser else "play", room=code),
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

    if room.browser and data.get("course", "BeachA") != room.course:
        emit("join:rejected", "The room course has changed. Reload to join.")
        return
    if room.browser and data.get("vehicle", "Buggy") != room.vehicle:
        emit("join:rejected", "Room vehicle changed. Reload to join.")
        return
    if room.racing or room.browser != (data.get("browser") is True):
        emit("join:rejected", "Race in progress or incompatible client.")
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
        body=body_choice(data, room.course, room.vehicle),
        paint=paint_choice(data, room.course),
        decal=decal_choice(data, room.course),
        driver=driver_choice(data, room.course),
    )
    room.players[sid] = player
    join_room(code)
    clients[sid] = {"roomCode": code, "role": "player", "slot": slot, "startLights": data.get("startLights") is True, "canDance": data.get("danceFever") is True, "canSwap": data.get("telezorp") is True}

    player_payload = {"id": player.id, "name": player.name, "slot": player.slot}
    emit("player:joined", {"room": public_room(room), "serverClock": time.monotonic() * 1000, "player": player_payload})
    socketio.emit("player:joined", player_payload, to=room.host_id)
    emit_room(room)


@socketio.on("race:start")
@synchronized
def start_race():
    room = rooms.get(clients.get(request.sid, {}).get("roomCode"))
    if room and room.browser and room.host_id == request.sid and not room.racing:
        room.racing = True
        lights = courses[room.course].get("startLights")
        if not all(clients[sid]["startLights"] for sid in (room.host_id, *room.players)):
            lights = None
        room.started_at = time.monotonic() + (lights["go"] if lights else 2)
        room.finished.clear()
        room.collected.clear()
        room.slicks.clear()
        setup = vehicles.get(room.vehicle, courses[room.course])
        engines = setup.get("engines")
        tune = engines[room.engine_stage] if engines else None
        handling_stages = setup.get("handlingStages")
        handling = handling_stages[room.handling_stage] if handling_stages else None
        speed_budget = max(45, tune["maxSpeedMph"] * 0.44704 + 3) if tune else 45
        for sid in (room.host_id, *room.players):
            clients[sid]["distance"] = 0
            clients[sid].update(speedBudget=speed_budget, lastPosition=room.started_at, lateral=(clients[sid].get("slot", 1) - 2.5) * 1.9,
                                item=None, boostUntil=0, ghostUntil=0, discoUntil=0, lift=0, usedAbility=False, swapToken=None, yaw=0)
        socketio.emit("race:go", {"startLights": lights, "goClock": room.started_at * 1000,
                                  "engine": tune, "handling": handling, "laps": room.laps, "boosts":room.boosts, "oil":room.oil_enabled,
                                  "telezorp": courses[room.course].get("telezorp"),
                                  "disco": courses[room.course].get("disco"),
                                  "ghost": courses[room.course].get("ghost")}, to=room.code)
        emit_room(room)


def collect_item(room, client, distance, lateral):
    course = courses[room.course]
    start = client["distance"]
    lap = int(start // course["length"])
    for current in range(lap, min(room.laps, int(distance // course["length"]) + 1)):
        for index, (along, across) in enumerate(course.get("pickups", ())):
            mark = current * course["length"] + along
            if mark < start - 2 or mark > distance + 2 or (current, index) in room.collected:
                continue
            fraction = min(1, max(0, (mark - start) / max(.001, distance-start)))
            crossing = client["lateral"] + fraction * (lateral-client["lateral"])
            if abs(across-crossing) <= 2:
                client["item"] = "oil" if room.oil_enabled and index % 2 else "boost"
                room.collected.add((current, index))
                client["itemSerial"] = len(room.collected)
                socketio.emit("race:pickup", [request.sid, current, index, client["item"]], to=room.code)
                return


@socketio.on("race:use")
@socketio.on("race:boost")
@synchronized
def use_item():
    client = clients.get(request.sid, {})
    room = rooms.get(client.get("roomCode"))
    now = time.monotonic()
    if (room and room.racing and room.boosts and request.sid not in room.finished
            and client.get("item") and now >= client["boostUntil"]):
        item = client["item"]
        client["item"] = None
        if item == "oil":
            along = (client["distance"] - 3) % courses[room.course]["length"]
            slick_id = client["itemSerial"]
            room.slicks[slick_id] = (request.sid, along, client["lateral"])
            socketio.emit("race:oil-drop", [request.sid, slick_id, along, client["lateral"]], to=room.code)
            return
        duration = courses[room.course]["boostSeconds"]
        client["boostUntil"] = now + duration
        socketio.emit("race:boost", [request.sid, duration], to=room.code)


@socketio.on("race:ghost")
@synchronized
def use_ghost():
    sid = request.sid
    client = clients.get(sid, {})
    room = rooms.get(client.get("roomCode"))
    now = time.monotonic()
    if not room or not room.racing or sid in room.finished or now < room.started_at or client["usedAbility"]:
        return
    driver = room.host_driver if sid == room.host_id else room.players[sid].driver
    ghost = courses[room.course].get("ghost")
    if driver == "Skeleton" and ghost:
        client["usedAbility"] = True
        client["ghostUntil"] = now + ghost["duration"]
        socketio.emit("race:ghost", sid, to=room.code)


def advance_disco(room, source, previous, current, settings, hit, now):
    length = courses[room.course]["length"]
    radius = settings["radius"]
    for sid in (room.host_id, *room.players):
        if sid == source or sid in hit or sid in room.finished:
            continue
        rival = clients[sid]
        if not rival["canDance"] or now < max(rival["ghostUntil"], rival["discoUntil"]):
            continue
        lane = rival["lateral"]
        height = rival["lift"] - settings["height"]
        reach_squared = radius * radius - lane * lane - height * height
        if reach_squared < 0:
            continue
        reach = math.sqrt(reach_squared)
        # Find the first copy of the rival's position in this swept track interval.
        offset = (rival["distance"] - previous + reach) % length
        if offset <= current - previous + 2 * reach:
            hit.add(sid)
            rival["discoUntil"] = now + settings["duration"]
            socketio.emit("race:disco-hit", sid, to=room.code)


def fly_disco(room, race_start, source, start, origin, settings):
    hit = set()
    previous = origin
    while True:
        with room_lock:
            if rooms.get(room.code) is not room or not room.racing or room.started_at != race_start:
                return
            now = time.monotonic()
            elapsed = min(settings["lifetime"], now - start)
            current = origin + settings["speed"] * elapsed
            advance_disco(room, source, previous, current, settings, hit, now)
            previous = current
            if elapsed >= settings["lifetime"] or all(
                sid == source or sid in hit or sid in room.finished or not clients[sid]["canDance"]
                for sid in (room.host_id, *room.players)
            ):
                return
        socketio.sleep(0.1)


@socketio.on("race:disco")
@synchronized
def use_disco():
    sid = request.sid
    client = clients.get(sid, {})
    room = rooms.get(client.get("roomCode"))
    now = time.monotonic()
    if not room or not room.racing or now < room.started_at or sid in room.finished or client["usedAbility"]:
        return
    choice = room.host_driver if sid == room.host_id else room.players[sid].driver
    settings = courses[room.course].get("disco")
    if choice != "Disco" or not settings or not client["canDance"]:
        return
    client["usedAbility"] = True
    origin = client["distance"]
    socketio.emit("race:disco", [sid, origin], to=room.code)
    socketio.start_background_task(fly_disco, room, room.started_at, sid, now, origin, settings)


def telezorp_gap(room, source, target):
    if target == source or target not in clients or target in room.finished:
        return math.inf
    rival = clients[target]
    if not rival["canSwap"] or rival["swapToken"] or time.monotonic() < rival["ghostUntil"]:
        return math.inf
    gap = rival["distance"] - clients[source]["distance"]
    return gap if gap > 0 else math.inf


def resolve_telezorp(room, start, source, target, settings):
    socketio.sleep(settings["duration"])
    with room_lock:
        if rooms.get(room.code) is not room or not room.racing or room.started_at != start:
            return
        if source not in clients or source in room.finished:
            return
        if clients[source]["swapToken"] or telezorp_gap(room, source, target) > settings["range"]:
            socketio.emit("race:zorp-missed", to=source)
            return
        poses = []
        for sid in (target, source):
            driver = clients[sid]
            poses.append([driver["distance"], driver["lateral"], driver["yaw"]])
        token = secrets.token_hex(6)
        now = time.monotonic()
        moves = []
        for sid, pose in zip((source, target), poses):
            driver = clients[sid]
            driver["distance"], driver["lateral"], driver["yaw"] = pose
            # Ignore pre-swap movement already in flight until this browser applies the swap.
            driver.update(lastPosition=now, swapToken=token)
            moves.append([sid, *pose])
        socketio.emit("race:zorp-swap", [token, moves], to=room.code)


@socketio.on("race:zorp")
@synchronized
def use_telezorp():
    sid = request.sid
    driver = clients.get(sid, {})
    room = rooms.get(driver.get("roomCode"))
    if not room or not room.racing or sid in room.finished or time.monotonic() < room.started_at:
        return
    choice = room.host_driver if sid == room.host_id else room.players[sid].driver
    settings = courses[room.course].get("telezorp")
    if choice != "Alien" or not settings or not driver["canSwap"] or driver["usedAbility"] or driver["swapToken"]:
        return
    driver["usedAbility"] = True
    target = min((room.host_id, *room.players), key=lambda rival: telezorp_gap(room, sid, rival))
    if telezorp_gap(room, sid, target) > settings["range"]:
        emit("race:zorp-missed")
        return
    socketio.emit("race:zorp-lock", [sid, target], to=room.code)
    socketio.start_background_task(resolve_telezorp, room, room.started_at, sid, target, settings)


@socketio.on("race:zorp-ready")
@synchronized
def acknowledge_swap(token):
    client = clients.get(request.sid)
    if client and isinstance(token, str) and token == client.get("swapToken"):
        client["swapToken"] = None


def hit_oil(room, client, distance, lateral):
    course = courses[room.course]
    length = course["length"]
    oil = course["oil"]
    start = client["distance"]
    for slick_id, (owner, along, across) in room.slicks.items():
        if owner == request.sid:
            continue
        lap = math.ceil((start - oil["length"] / 2 - along) / length)
        crossing = along + lap * length
        if crossing > distance + oil["length"] / 2:
            continue
        fraction = min(1, max(0, (crossing - start) / max(.001, distance - start)))
        lane = client["lateral"] + fraction * (lateral - client["lateral"])
        if abs(across - lane) <= oil["width"] / 2:
            del room.slicks[slick_id]
            socketio.emit("race:oil-hit", [request.sid, slick_id, oil["duration"]], to=room.code)
            return


def movement_budget(client, now):
    start = client["lastPosition"]
    elapsed = max(0, now - start)
    boosted = max(0, min(now, client["boostUntil"]) - start)
    return client["speedBudget"] * elapsed + 15 * boosted + 3


@socketio.on("race:position")
@synchronized
def race_position(data):
    client = clients.get(request.sid, {})
    room = rooms.get(client.get("roomCode"))
    if not room or not room.racing or request.sid in room.finished or client.get("swapToken") or not isinstance(data, list) or len(data) not in (2, 3, 4, 5):
        return
    if not all(type(v) in (int, float) and -100000 <= v <= 100000 for v in data):
        return
    if len(data) >= 3 and abs(data[2]) > 1.31:
        return
    if len(data) == 5 and abs(data[4]) > 1:
        return
    lift = data[3] if len(data) >= 4 else 0
    if not 0 <= lift <= 64:
        return
    now = time.monotonic()
    delta = now - client["lastPosition"]
    progress = data[0] - client["distance"]
    if delta < 0.065 or progress < 0 or progress > movement_budget(client, now):
        return
    if lift <= 2 and room.boosts and not client["item"] and now >= client["boostUntil"]:
        collect_item(room, client, data[0], data[1])
    if lift <= 0.15 and room.slicks and now >= client["ghostUntil"]:
        hit_oil(room, client, data[0], data[1])
    client["lift"] = lift
    client["yaw"] = data[2] if len(data) >= 3 else 0
    client["lateral"] = data[1]
    client["distance"] = data[0]
    client["lastPosition"] = now
    socketio.emit("race:position", [request.sid, *data], to=room.code, skip_sid=request.sid)


def check_finish(room):
    if room.racing and {room.host_id, *room.players} <= room.finished.keys():
        room.racing = False
        emit_room(room)


@socketio.on("race:finish")
@synchronized
def finish_race(crossing=None):
    client = clients.get(request.sid, {})
    room = rooms.get(client.get("roomCode"))
    if not room or not room.racing or request.sid in room.finished or client.get("swapToken"):
        return
    finish = room.laps * courses[room.course]["length"]
    if crossing is None:
        # Earlier clients sent a bare finish after a volatile position update.
        if client["distance"] < finish - 15:
            return
    else:
        if type(crossing) not in (int, float) or not finish - .01 <= crossing <= finish + .01:
            return
        now = time.monotonic()
        if now < room.started_at or finish - client["distance"] > movement_budget(client, now):
            return
        client.update(distance=finish, lastPosition=now)
    name = room.host_name if request.sid == room.host_id else room.players[request.sid].name
    room.finished[request.sid] = {
        "name": name,
        "elapsedMs": max(0, round((time.monotonic() - room.started_at) * 1000)),
    }
    socketio.emit("race:finish", [request.sid, len(room.finished)], to=room.code)
    check_finish(room)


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
        check_finish(room)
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
    socketio.run(app, host=os.environ.get("HOST", "0.0.0.0"), port=PORT, allow_unsafe_werkzeug=True)
