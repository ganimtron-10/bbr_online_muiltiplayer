import time
import unittest
from unittest.mock import patch

import app as server


class LobbyTests(unittest.TestCase):
    def setUp(self):
        self.http = server.app.test_client()

    def connect(self):
        client = server.socketio.test_client(server.app)
        self.addCleanup(lambda: client.disconnect() if client.is_connected() else None)
        return client

    def host(self, code, **options):
        client = self.connect()
        client.emit("host:join", {"roomCode": code, **options})
        return client

    def test_private_invites_and_public_capacity(self):
        private = self.host("PRIVATE")
        host = self.host("RACE", listed=True, remoteLimit=1)
        self.assertNotIn(b"/play/PRIVATE", self.http.get("/").data)
        self.assertIn(b"/play/RACE", self.http.get("/").data)
        self.assertEqual(self.http.get("/join?code=race").location, "/play/RACE")
        driver = self.connect()
        driver.emit("player:join", {"roomCode": "RACE"})
        self.assertEqual(server.rooms["RACE"].players[next(iter(server.rooms["RACE"].players))].slot, 2)
        self.assertNotIn(b"/play/RACE", self.http.get("/").data)
        other = self.connect()
        other.emit("player:join", {"roomCode": "RACE"})
        self.assertIn("join:rejected", [e["name"] for e in other.get_received()])
        driver.disconnect()
        self.assertIn(b"/play/RACE", self.http.get("/").data)
        host.disconnect()
        private.disconnect()
        self.assertFalse(server.rooms)

    def test_room_code_errors_keep_players_in_lobby(self):
        for code, status in (("bad/code", 400), ("missing", 404)):
            page = self.http.get("/join", query_string={"code": code})
            self.assertEqual(page.status_code, status)
            self.assertIn(b'aria-describedby="join-error"', page.data)
            self.assertIn(b'action="/join"', page.data)
        host = self.host("BUSY", browser=True, remoteLimit=1)
        guest = self.connect()
        guest.emit("player:join", {"roomCode": "BUSY", "browser": True})
        page = self.http.get("/join?code=busy")
        self.assertEqual(page.status_code, 409)
        self.assertIn(b"room is full", page.data)
        host.emit("race:start")
        self.assertIn(b"race is underway", self.http.get("/join?code=busy").data)

    def test_room_engine_is_shared_and_sets_movement_budget(self):
        starter = {"maxSpeedMph": 92, "horsepower": 300, "redline": 6000, "idleRpm": 1000}
        upgraded = {**starter, "maxSpeedMph": 132, "horsepower": 600, "redline": 9500}
        with patch.dict(server.courses["BeachA"], {"engines": [starter, upgraded]}):
            for invalid in (-1, 2, "1", True):
                self.host("BADTUNE", browser=True, engineStage=invalid)
                self.assertNotIn("BADTUNE", server.rooms)
            host = self.host("TUNED", browser=True, engineStage=1)
            guest = self.connect()
            guest.emit("player:join", {"roomCode": "TUNED", "browser": True, "engineStage": 0})
            self.assertIn(b"600 hp", self.http.get("/circuit/room/TUNED").data)
            room = server.rooms["TUNED"]
            for _ in range(2):
                host.emit("race:start")
                for peer in (host, guest):
                    go = next(e for e in peer.get_received() if e["name"] == "race:go")
                    self.assertEqual(go["args"][0]["engine"], upgraded)
                for sid in (room.host_id, *room.players):
                    driver = server.clients[sid]
                    self.assertGreater(server.movement_budget(driver, driver["lastPosition"] + 1), 60)
                room.racing = False

    def test_handling_choice_is_independent_of_engine_and_applies_to_rematch(self):
        tunes = [{"steeringFactor": 1, "tractionFactor": 1}, {"steeringFactor": 1.4, "tractionFactor": 1.4}]
        with patch.dict(server.courses["BeachA"], {"handlingStages": tunes}):
            for invalid in (-1, 2, True, "1"):
                self.host("BADGRIP", browser=True, handlingStage=invalid)
                self.assertNotIn("BADGRIP", server.rooms)
            host = self.host("GRIP", browser=True, handlingStage=1)
            guest = self.connect()
            guest.emit("player:join", {"roomCode": "GRIP", "browser": True, "handlingStage": 0})
            room = server.rooms["GRIP"]
            self.assertEqual(room.engine_stage, 0)
            self.assertIn(b"140% grip", self.http.get("/circuit/room/GRIP").data)
            for _ in range(2):
                host.emit("race:start")
                for client in (host, guest):
                    go = next(e for e in client.get_received() if e["name"] == "race:go")
                    self.assertEqual(go["args"][0]["handling"], tunes[1])
                room.racing = False

    def test_room_shares_buggy_bodies_and_drivers(self):
        with patch.dict(server.courses["BeachA"], {"bodyCount": 4, "drivers": {"Rad": "Rez", "Hula": "Leilani"}}):
            host = self.host("GARAGE", browser=True, body=3, driver="Hula")
            guest = self.connect()
            guest.emit("player:join", {"roomCode": "GARAGE", "browser": True, "body": 4, "driver": "Rad"})
            state = server.public_room(server.rooms["GARAGE"])
            self.assertEqual(state["hostDriver"], "Hula")
            self.assertEqual(state["players"][0]["driver"], "Rad")
            self.assertEqual(state["hostBody"], 3)
            self.assertEqual(state["players"][0]["body"], 4)
            host.emit("race:start")
            self.assertEqual(server.public_room(server.rooms["GARAGE"])["players"], state["players"])
            self.host("FALLBACK", browser=True, body=99, driver=["bad"])
            self.assertEqual(server.rooms["FALLBACK"].host_body, 1)
            self.assertEqual(server.rooms["FALLBACK"].host_driver, "Rad")

    def test_room_keeps_selected_paint_including_black(self):
        with patch.dict(server.courses["BeachA"], {"paints": {"Black": 0, "BrightRed": 0xba1a00}, "decals": ["Flames", "Checker"]}):
            host = self.host("PAINT", browser=True, paint=0, decal="Flames")
            guest = self.connect()
            guest.emit("player:join", {"roomCode": "PAINT", "browser": True, "paint": 0xba1a00, "decal": "Checker"})
            host.emit("race:start")
            snapshot = server.public_room(server.rooms["PAINT"])
            self.assertEqual(snapshot["hostDecal"], "Flames")
            self.assertEqual(snapshot["players"][0]["decal"], "Checker")
            self.assertEqual(server.decal_choice({"decal": "missing"}, "BeachA"), "None")
            self.assertEqual(snapshot["hostPaint"], 0)
            self.assertEqual(snapshot["players"][0]["paint"], 0xba1a00)
            for invalid in (None, False, -1, 0xffffff, [0]):
                self.assertIsNone(server.paint_choice({"paint": invalid}, "BeachA"))

    def test_host_collision_and_cross_room_signals(self):
        owner = self.host("FIRST")
        outsider = self.host("SECOND")
        rejected = self.host("FIRST")
        self.assertIn("error:message", [e["name"] for e in rejected.get_received()])
        guest = self.connect()
        guest.emit("player:join", {"roomCode": "FIRST"})
        guest.get_received()
        target = next(iter(server.rooms["FIRST"].players))
        message = {"playerId": target, "payload": {"type": "offer"}}
        outsider.emit("signal:to-player", message)
        self.assertFalse(guest.get_received())
        owner.emit("signal:to-player", message)
        self.assertEqual(guest.get_received()[0]["name"], "signal:from-host")

    def test_create_opens_host_and_invalid_limits_are_rejected(self):
        page = self.http.get("/create", follow_redirects=True)
        self.assertIn(b'id="remoteLimit"', page.data)
        self.assertIn(b'id="listed"', page.data)
        self.assertEqual(self.http.get("/join?code=%2F").status_code, 400)
        invalid = self.host("INVALID", remoteLimit=4)
        self.assertIn("error:message", [e["name"] for e in invalid.get_received()])
        self.assertNotIn("INVALID", server.rooms)

    def test_browser_race_positions_finish_and_rematch(self):
        host = self.host("BEACH", browser=True, remoteLimit=1, listed=True)
        guest = self.connect()
        guest.emit("player:join", {"roomCode": "BEACH", "browser": True})
        guest.get_received()
        guest.emit("race:start")
        self.assertFalse(server.rooms["BEACH"].racing)
        host.emit("race:start")
        room = server.rooms["BEACH"]
        self.assertTrue(room.racing)
        self.assertTrue(any(e["name"] == "race:go" for e in guest.get_received()))
        target = server.clients[room.host_id]
        target["lastPosition"] -= 3
        host.emit("race:position", [24, -1, 8])
        self.assertFalse(guest.get_received())
        for invalid in ([24, -1, 0, -1], [24, -1, 0, 65], [24, -1, 2, 1], [24, -1, 0, 65, 1], [24, -1, 0, 0, 2]):
            host.emit("race:position", invalid)
            self.assertFalse(guest.get_received())
        host.emit("race:position", [23, -1, .42, 2.15])
        self.assertEqual(guest.get_received()[0]["args"][0], [room.host_id, 23, -1, .42, 2.15])
        target["lastPosition"] -= .15
        host.emit("race:position", [24, -1, .42])
        self.assertEqual(guest.get_received()[0]["args"][0], [room.host_id, 24, -1, .42])
        target["lastPosition"] -= .15
        host.emit("race:position", [25, -1, .4, 0, -1])
        self.assertEqual(guest.get_received()[0]["args"][0], [room.host_id, 25, -1, .4, 0, -1])
        host.emit("race:finish")
        self.assertFalse(room.finished)
        stranger = self.connect()
        stranger.emit("player:join", {"roomCode": "BEACH", "browser": True})
        self.assertIn("join:rejected", [e["name"] for e in stranger.get_received()])
        target["lastPosition"] -= 70
        host.emit("race:position", [2258, -1])
        host.emit("race:finish")
        host.emit("race:finish")
        self.assertEqual(len(room.finished), 1)
        self.assertTrue(room.racing)
        guest.disconnect()
        self.assertFalse(room.racing)
        host.emit("race:start")
        self.assertTrue(room.racing)
        self.assertEqual(len(room.finished), 0)
        self.assertEqual(target["distance"], 0)

    def test_results_survive_finisher_departure_until_rematch(self):
        host = self.host("TIMES", browser=True, name="Marina")
        guest = self.connect()
        guest.emit("player:join", {"roomCode": "TIMES", "browser": True, "name": "Kai"})
        host.emit("race:start")
        room = server.rooms["TIMES"]
        room.started_at -= 130
        length = server.courses[room.course]["length"]
        for sid, client in [(next(iter(room.players)), guest), (room.host_id, host)]:
            server.clients[sid]["lastPosition"] = room.started_at
            client.emit("race:finish", round(length, 2))
            if client is guest:
                guest.disconnect()
        self.assertFalse(room.racing)
        newcomer = self.connect()
        newcomer.emit("player:join", {"roomCode": "TIMES", "browser": True})
        snapshot = newcomer.get_received()[0]["args"][0]["room"]["results"]
        self.assertEqual([r["name"] for r in snapshot], ["Kai", "Marina"])
        self.assertGreaterEqual(snapshot[0]["elapsedMs"], 128000)
        self.assertGreaterEqual(snapshot[1]["elapsedMs"], snapshot[0]["elapsedMs"])
        host.emit("race:start")
        self.assertEqual(server.public_room(room)["results"], [])

    def test_telezorp_swaps_positions_and_requires_fresh_input(self):
        settings = {"drivers": {"Alien": "B'Zorp"}, "telezorp": {"range": 120, "duration": 0}}
        with patch.dict(server.courses["BeachA"], settings):
            host = self.host("ZORP", browser=True, driver="Alien", telezorp=True)
            guest = self.connect()
            guest.emit("player:join", {"roomCode": "ZORP", "browser": True, "telezorp": True})
            room = server.rooms["ZORP"]
            source = server.clients[room.host_id]
            target_id = next(iter(room.players))
            target = server.clients[target_id]
            host.emit("race:start")
            host.emit("race:zorp")
            self.assertFalse(source["usedAbility"])
            room.started_at -= 5
            target.update(distance=80, lateral=3, yaw=.4)
            guest.emit("race:zorp")
            self.assertFalse(target["usedAbility"])
            host.emit("race:zorp")
            deadline = time.monotonic() + 2
            while not source["swapToken"] and time.monotonic() < deadline:
                server.socketio.sleep(.01)
            token = source["swapToken"]
            self.assertTrue(token)
            self.assertEqual((source["distance"], source["lateral"], source["yaw"]), (80, 3, .4))
            self.assertEqual(target["distance"], 0)
            target["lastPosition"] -= 4
            guest.emit("race:zorp-ready", "stale")
            guest.emit("race:position", [80, 3])
            self.assertEqual(target["distance"], 0)
            guest.emit("race:zorp-ready", token)
            guest.emit("race:position", [4, 0])
            self.assertEqual(target["distance"], 4)
            host.emit("race:zorp-ready", token)
            target["distance"] = 90
            host.emit("race:zorp")
            self.assertEqual(source["distance"], 80)
            self.assertEqual(sum(event["name"] == "race:zorp-lock" for event in host.get_received()), 1)

    def test_telezorp_misses_outside_range(self):
        settings = {"drivers": {"Alien": "B'Zorp"}, "telezorp": {"range": 120, "duration": 2}}
        with patch.dict(server.courses["BeachA"], settings):
            host = self.host("MISS", browser=True, driver="Alien", telezorp=True)
            guest = self.connect()
            guest.emit("player:join", {"roomCode": "MISS", "browser": True, "telezorp": True})
            host.emit("race:start")
            room = server.rooms["MISS"]
            room.started_at -= 5
            server.clients[next(iter(room.players))]["distance"] = 121
            host.emit("race:zorp")
            self.assertTrue(any(e["name"] == "race:zorp-missed" for e in host.get_received()))
            self.assertEqual(server.clients[room.host_id]["distance"], 0)

    def test_room_vehicle_selects_guest_assets_and_race_tuning(self):
        rally = {"name": "Rally Pro", "file": "vehicle-Rally.json", "bodyCount": 4,
                 "engines": [{"horsepower": 260, "maxSpeedMph": 93}],
                 "handlingStages": [{"steeringFactor": 1.2, "tractionFactor": 1.4}]}
        with patch.dict(server.vehicles, {"Rally": rally}):
            host = self.host("RALLY", browser=True, vehicle="Rally", body=4)
            room = server.rooms["RALLY"]
            self.assertEqual(server.public_room(room)["vehicle"], "Rally")
            self.assertEqual(room.host_body, 4)
            page = self.http.get("/circuit/room/RALLY?vehicle=Buggy")
            self.assertIn(b'data-vehicle-file="vehicle-Rally.json"', page.data)
            guest = self.connect()
            guest.emit("player:join", {"roomCode": "RALLY", "browser": True})
            self.assertIn("join:rejected", [e["name"] for e in guest.get_received()])
            guest.emit("player:join", {"roomCode": "RALLY", "browser": True, "vehicle": "Rally"})
            host.emit("race:start")
            go = next(e["args"][0] for e in guest.get_received() if e["name"] == "race:go")
            self.assertEqual(go["engine"], rally["engines"][0])
            self.assertEqual(go["handling"], rally["handlingStages"][0])

    def test_start_lights_use_one_room_clock_and_support_older_clients(self):
        settings = {"startLights": {"go": 5}}
        with patch.dict(server.courses["BeachA"], settings):
            host = self.host("LIGHTS", browser=True, startLights=True)
            guest = self.connect()
            guest.emit("player:join", {"roomCode": "LIGHTS", "browser": True, "startLights": True})
            clock = next(e["args"][0]["serverClock"] for e in guest.get_received() if e["name"] == "player:joined")
            host.emit("race:start")
            def go(client):
                return next(e["args"][0] for e in client.get_received() if e["name"] == "race:go")
            data = go(host)
            self.assertEqual(go(guest)["goClock"], data["goClock"])
            self.assertGreaterEqual(data["goClock"] - clock, 5000)
            self.assertEqual(data["startLights"], settings["startLights"])
            room = server.rooms["LIGHTS"]
            self.assertEqual(data["goClock"], room.started_at * 1000)
            room.racing = False
            legacy = self.connect()
            legacy.emit("player:join", {"roomCode": "LIGHTS", "browser": True})
            now = time.monotonic()
            host.emit("race:start")
            self.assertIsNone(go(host)["startLights"])
            self.assertAlmostEqual(room.started_at - now, 2, delta=0.2)

    def test_dance_fever_hits_once_across_lap_line_and_resets_for_rematch(self):
        disco = {"speed": 200, "lifetime": 0.25, "radius": 20, "height": 4, "duration": 5}
        with patch.dict(server.courses["BeachA"], {"disco": disco, "length": 500, "drivers": {"Disco": "Disco Jimmy"}}):
            host = self.host("DISCO", browser=True, driver="Disco", danceFever=True)
            guest = self.connect()
            guest.emit("player:join", {"roomCode": "DISCO", "browser": True, "danceFever": True})
            host.emit("race:start")
            room = server.rooms["DISCO"]
            source = server.clients[room.host_id]
            target_id = next(iter(room.players))
            rival = server.clients[target_id]
            host.emit("race:disco")
            self.assertFalse(source["usedAbility"])
            room.started_at -= 3
            source["distance"] = 475
            rival["distance"] = 12
            guest.emit("race:disco")
            self.assertFalse(rival["usedAbility"])
            host.emit("race:disco")
            host.emit("race:disco")
            deadline = time.monotonic() + 2
            while not rival["discoUntil"] and time.monotonic() < deadline:
                server.socketio.sleep(.01)
            self.assertGreater(rival["discoUntil"], time.monotonic())
            events = [e["name"] for e in guest.get_received()]
            self.assertEqual(events.count("race:disco"), 1)
            self.assertEqual(events.count("race:disco-hit"), 1)
            room.racing = False
            host.emit("race:start")
            self.assertEqual(rival["discoUntil"], 0)
            self.assertFalse(source["usedAbility"])
            for changes in ({"ghostUntil": time.monotonic() + 8}, {"lift": 30}, {"lateral": 30}):
                with patch.dict(rival, changes):
                    hit = set()
                    server.advance_disco(room, room.host_id, 0, 40, disco, hit, time.monotonic())
                    self.assertFalse(hit)

    def test_ghost_ride_blocks_oil_once_per_race(self):
        settings = {"drivers": {"Skeleton": "McSkelly"}, "ghost": {"duration": 8},
                    "oil": {"width": 4, "length": 4, "duration": 5}, "pickups": []}
        with patch.dict(server.courses["BeachA"], settings):
            host = self.host("GHOST", browser=True, driver="Skeleton")
            guest = self.connect()
            guest.emit("player:join", {"roomCode": "GHOST", "browser": True})
            host.emit("race:start")
            room = server.rooms["GHOST"]
            client = server.clients[room.host_id]
            guest.get_received()
            host.emit("race:ghost")
            self.assertFalse(client["usedAbility"])
            room.started_at -= 3
            guest.emit("race:ghost")
            self.assertFalse(guest.get_received())
            host.emit("race:ghost")
            host.emit("race:ghost")
            self.assertEqual([e["name"] for e in guest.get_received()], ["race:ghost"])
            room.slicks[1] = (next(iter(room.players)), 3, 0)
            client["lastPosition"] -= 3
            host.emit("race:position", [3, 0])
            self.assertIn(1, room.slicks)
            client["ghostUntil"] = 0
            client["lastPosition"] -= .2
            host.emit("race:position", [4, 0])
            self.assertFalse(room.slicks)
            room.racing = False
            host.emit("race:start")
            self.assertFalse(client["usedAbility"])
            self.assertEqual(client["ghostUntil"], 0)

    def test_reliable_finish_after_lost_positions(self):
        circuit = {"name": "Test", "file": "test.json", "length": 100.254}
        with patch.dict(server.courses, {"TEST": circuit}):
            host = self.host("LOSS", browser=True, course="TEST")
            guest = self.connect()
            guest.emit("player:join", {"roomCode": "LOSS", "browser": True, "course": "TEST"})
            host.emit("race:start")
            room = server.rooms["LOSS"]
            driver = server.clients[room.host_id]
            host.emit("race:finish", 100.25)
            self.assertFalse(room.finished)
            room.started_at -= 5
            driver["lastPosition"] -= 4
            host.emit("race:position", [70, 0])
            for invalid in (True, "100.25", 80, 105, 100.25):
                host.emit("race:finish", invalid)
                self.assertFalse(room.finished)
            driver["lastPosition"] -= 1
            host.emit("race:finish", 100.25)
            host.emit("race:finish", 100.25)
            self.assertEqual(driver["distance"], circuit["length"])
            finishes = [e["args"][0] for e in guest.get_received() if e["name"] == "race:finish"]
            self.assertEqual(finishes, [[room.host_id, 1]])

    def test_browser_room_routes_and_client_modes(self):
        self.host("CIRCUIT", browser=True, listed=True)
        self.assertEqual(self.http.get("/join?code=circuit").location, "/circuit/room/CIRCUIT")
        self.assertIn(b"/circuit/room/CIRCUIT", self.http.get("/").data)
        self.assertIn(b'aria-label="Paradise Beach racing circuit"', self.http.get("/circuit/new", follow_redirects=True).data)
        guest = self.connect()
        guest.emit("player:join", {"roomCode": "CIRCUIT"})
        self.assertEqual(guest.get_received()[0]["name"], "join:rejected")

    def test_invite_and_finish_use_host_course(self):
        circuit = {"name": "Crab Cove", "length": 1929.565, "file": "BeachB.json"}
        with patch.dict(server.courses, {"BeachB": circuit}):
            host = self.host("CRAB", browser=True, course="BeachB", laps=2, listed=True)
            page = self.http.get("/circuit/room/CRAB?course=BeachA").data
            self.assertIn(b'data-course-file="BeachB.json"', page)
            self.assertIn(b'Crab Cove', self.http.get("/").data)
            guest = self.connect()
            guest.emit("player:join", {"roomCode": "CRAB", "browser": True, "course": "BeachA"})
            self.assertEqual(guest.get_received()[0]["name"], "join:rejected")
            guest.emit("player:join", {"roomCode": "CRAB", "browser": True, "course": "BeachB"})
            self.assertEqual(guest.get_received()[0]["name"], "player:joined")
            host.emit("race:start")
            room = server.rooms["CRAB"]
            driver = server.clients[room.host_id]
            driver["lastPosition"] -= 120
            host.emit("race:position", [1929, 0])
            host.emit("race:finish")
            self.assertFalse(room.finished)
            driver["lastPosition"] -= 120
            host.emit("race:position", [3860, 0])
            host.emit("race:finish")
            self.assertIn(room.host_id, room.finished)

    def test_shared_boost_can_be_claimed_once_per_lap(self):
        circuit = {"name": "Test", "file": "test.json", "length": 100,
                   "pickups": [[10, 0]], "boostSeconds": 3}
        with patch.dict(server.courses, {"TEST": circuit}):
            host = self.host("BOOST", browser=True, course="TEST", laps=2)
            guest = self.connect()
            guest.emit("player:join", {"roomCode": "BOOST", "browser": True, "course": "TEST"})
            host.emit("race:start")
            room = server.rooms["BOOST"]
            for sid, client in [(room.host_id, host), (next(iter(room.players)), guest)]:
                server.clients[sid]["lastPosition"] -= 4
                client.emit("race:position", [10, 0])
            self.assertEqual(room.collected, {(0, 0)})
            guest.get_received()
            guest.emit("race:boost")
            host.emit("race:boost")
            host.emit("race:boost")
            events = [e for e in guest.get_received() if e["name"] == "race:boost"]
            self.assertEqual([e["args"][0] for e in events], [[room.host_id, 3]])
            driver = server.clients[next(iter(room.players))]
            driver["lastPosition"] -= 4
            guest.emit("race:position", [110, 0])
            self.assertTrue(driver["item"])
            self.assertEqual(room.collected, {(0, 0), (1, 0)})

    def test_oil_slick_affects_one_grounded_opponent(self):
        circuit = {"name": "Test", "file": "test.json", "length": 100,
                   "pickups": [[8, 20], [10, 0]], "boostSeconds": 3,
                   "oil": {"width": 4, "length": 4, "duration": 5}}
        with patch.dict(server.courses, {"TEST": circuit}):
            host = self.host("OIL", browser=True, course="TEST", oil=True, laps=2)
            guest = self.connect()
            guest.emit("player:join", {"roomCode": "OIL", "browser": True, "course": "TEST"})
            host.emit("race:start")
            room = server.rooms["OIL"]
            driver = server.clients[room.host_id]
            rival = server.clients[next(iter(room.players))]
            driver["lastPosition"] -= 4
            host.emit("race:position", [10, 0])
            self.assertEqual(driver["item"], "oil")
            host.emit("race:use")
            host.emit("race:use")
            self.assertEqual(room.slicks, {1: (room.host_id, 7, 0)})
            driver["lastPosition"] -= 5
            host.emit("race:position", [107, 0])
            rival["lastPosition"] -= 4
            guest.emit("race:position", [10, 0, 0, 2])
            self.assertEqual(len(room.slicks), 1)
            rival["lastPosition"] -= 5
            guest.emit("race:position", [110, 0])
            hits = [e for e in guest.get_received() if e["name"] == "race:oil-hit"]
            self.assertEqual([e["args"][0] for e in hits], [[next(iter(room.players)), 1, 5]])
            self.assertFalse(room.slicks)

    def test_unknown_course_is_rejected_before_room_creation(self):
        self.assertEqual(self.http.get("/circuit/new?course=missing").status_code, 404)
        host = self.host("UNKNOWN", browser=True, course="missing")
        self.assertEqual(host.get_received()[0]["name"], "error:message")
        self.assertNotIn("UNKNOWN", server.rooms)
