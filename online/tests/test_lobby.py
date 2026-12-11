import unittest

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
