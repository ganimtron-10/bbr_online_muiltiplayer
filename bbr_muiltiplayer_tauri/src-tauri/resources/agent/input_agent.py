from __future__ import annotations

import argparse
import base64
import ctypes
import hashlib
import json
import os
import socketserver
import struct
import threading
import time
from pathlib import Path


HOST = "127.0.0.1"
WS_PORT = 28999


VK = {
    "BACKSPACE": 0x08,
    "TAB": 0x09,
    "ENTER": 0x0D,
    "SHIFT": 0x10,
    "CTRL": 0x11,
    "ALT": 0x12,
    "ESC": 0x1B,
    "SPACE": 0x20,
    "LEFT": 0x25,
    "UP": 0x26,
    "RIGHT": 0x27,
    "DOWN": 0x28,
    "A": 0x41,
    "D": 0x44,
    "E": 0x45,
    "I": 0x49,
    "J": 0x4A,
    "K": 0x4B,
    "L": 0x4C,
    "O": 0x4F,
    "P": 0x50,
    "S": 0x53,
    "U": 0x55,
    "W": 0x57,
    "NUM4": 0x64,
    "NUM5": 0x65,
    "NUM6": 0x66,
    "NUM8": 0x68,
    "ADD": 0x6B,
    "SUBTRACT": 0x6D,
}

KEYBOARD_MAPS = {
    2: {
        "up": "W",
        "down": "S",
        "left": "A",
        "right": "D",
        "action": "SPACE",
        "drift": "SHIFT",
        "power": "E",
        "pause": "ESC",
    },
    3: {
        "up": "I",
        "down": "K",
        "left": "J",
        "right": "L",
        "action": "ENTER",
        "drift": "U",
        "power": "O",
        "pause": "P",
    },
    4: {
        "up": "NUM8",
        "down": "NUM5",
        "left": "NUM4",
        "right": "NUM6",
        "action": "ENTER",
        "drift": "SUBTRACT",
        "power": "ADD",
        "pause": "P",
    },
}


class KEYBDINPUT(ctypes.Structure):
    _fields_ = [
        ("wVk", ctypes.c_ushort),
        ("wScan", ctypes.c_ushort),
        ("dwFlags", ctypes.c_ulong),
        ("time", ctypes.c_ulong),
        ("dwExtraInfo", ctypes.c_void_p),
    ]


class INPUT_UNION(ctypes.Union):
    _fields_ = [("ki", KEYBDINPUT)]


class INPUT(ctypes.Structure):
    _fields_ = [("type", ctypes.c_ulong), ("union", INPUT_UNION)]


class KeyboardOutput:
    def __init__(self) -> None:
        self.pressed: set[int] = set()
        self.lock = threading.Lock()

    def plug(self, slot: int) -> None:
        pass

    def unplug(self, slot: int) -> None:
        self.release_slot(slot)

    def unplug_all(self) -> None:
        self.release_all()

    def apply(self, slot: int, buttons: dict[str, bool]) -> None:
        mapping = KEYBOARD_MAPS.get(slot, KEYBOARD_MAPS[2])
        wanted = {VK[key] for name, key in mapping.items() if buttons.get(name)}
        managed = {VK[key] for key in mapping.values()}
        with self.lock:
            for code in sorted(wanted - self.pressed):
                self._send(code, True)
                self.pressed.add(code)
            for code in sorted((managed - wanted) & self.pressed):
                self._send(code, False)
                self.pressed.remove(code)

    def release_slot(self, slot: int) -> None:
        mapping = KEYBOARD_MAPS.get(slot, KEYBOARD_MAPS[2])
        managed = {VK[key] for key in mapping.values()}
        with self.lock:
            for code in sorted(managed & self.pressed):
                self._send(code, False)
                self.pressed.remove(code)

    def release_all(self) -> None:
        with self.lock:
            for code in sorted(self.pressed):
                self._send(code, False)
            self.pressed.clear()

    def _send(self, vk: int, down: bool) -> None:
        flags = 0 if down else 0x0002
        item = INPUT(1, INPUT_UNION(KEYBDINPUT(vk, 0, flags, 0, None)))
        ctypes.windll.user32.SendInput(1, ctypes.byref(item), ctypes.sizeof(item))


class GamepadOutput:
    def __init__(self, max_slots: int = 4) -> None:
        import vgamepad as vg

        self.vg = vg
        # Pads are plugged in on demand (one per connected player) so the game
        # never sees phantom controllers. Probe once so a missing ViGEmBus
        # still fails fast at startup.
        probe = vg.VX360Gamepad()
        del probe
        self.gamepads = {}
        self.max_slots = max_slots
        self.lock = threading.Lock()

    def plug(self, slot: int) -> None:
        with self.lock:
            if slot in self.gamepads or not 2 <= slot <= self.max_slots:
                return
            self.gamepads[slot] = self.vg.VX360Gamepad()
        print(f"[agent] plugged virtual pad for slot {slot}")

    def unplug(self, slot: int) -> None:
        with self.lock:
            pad = self.gamepads.pop(slot, None)
        if pad is not None:
            del pad
            print(f"[agent] unplugged virtual pad for slot {slot}")

    def unplug_all(self) -> None:
        for slot in list(self.gamepads):
            self.unplug(slot)

    def apply(self, slot: int, buttons: dict[str, bool]) -> None:
        self.plug(slot)
        pad = self.gamepads.get(slot)
        if not pad:
            return

        x = 0.0
        if buttons.get("left"):
            x -= 1.0
        if buttons.get("right"):
            x += 1.0

        with self.lock:
            # Up/Down are pure triggers (RT = gas, LT = brake); vertical menu
            # navigation comes from the d-pad, not the stick.
            pad.left_joystick_float(x_value_float=x, y_value_float=0.0)
            pad.right_trigger(value=255 if buttons.get("up") or buttons.get("action") else 0)
            pad.left_trigger(value=255 if buttons.get("down") else 0)
            self._button(pad, self.vg.XUSB_BUTTON.XUSB_GAMEPAD_DPAD_UP, buttons.get("up"))
            self._button(pad, self.vg.XUSB_BUTTON.XUSB_GAMEPAD_DPAD_DOWN, buttons.get("down"))
            self._button(pad, self.vg.XUSB_BUTTON.XUSB_GAMEPAD_DPAD_LEFT, buttons.get("left"))
            self._button(pad, self.vg.XUSB_BUTTON.XUSB_GAMEPAD_DPAD_RIGHT, buttons.get("right"))
            self._button(pad, self.vg.XUSB_BUTTON.XUSB_GAMEPAD_A, buttons.get("power") or buttons.get("a"))
            self._button(pad, self.vg.XUSB_BUTTON.XUSB_GAMEPAD_B, buttons.get("b"))
            self._button(pad, self.vg.XUSB_BUTTON.XUSB_GAMEPAD_X, buttons.get("drift") or buttons.get("x"))
            self._button(pad, self.vg.XUSB_BUTTON.XUSB_GAMEPAD_Y, buttons.get("y"))
            self._button(pad, self.vg.XUSB_BUTTON.XUSB_GAMEPAD_START, buttons.get("pause"))
            pad.update()

    def release_slot(self, slot: int) -> None:
        pad = self.gamepads.get(slot)
        if not pad:
            return
        with self.lock:
            pad.left_joystick_float(0.0, 0.0)
            pad.right_trigger(0)
            pad.left_trigger(0)
            for button in (
                self.vg.XUSB_BUTTON.XUSB_GAMEPAD_A,
                self.vg.XUSB_BUTTON.XUSB_GAMEPAD_B,
                self.vg.XUSB_BUTTON.XUSB_GAMEPAD_X,
                self.vg.XUSB_BUTTON.XUSB_GAMEPAD_Y,
                self.vg.XUSB_BUTTON.XUSB_GAMEPAD_START,
                self.vg.XUSB_BUTTON.XUSB_GAMEPAD_DPAD_UP,
                self.vg.XUSB_BUTTON.XUSB_GAMEPAD_DPAD_DOWN,
                self.vg.XUSB_BUTTON.XUSB_GAMEPAD_DPAD_LEFT,
                self.vg.XUSB_BUTTON.XUSB_GAMEPAD_DPAD_RIGHT,
            ):
                pad.release_button(button)
            pad.update()

    def release_all(self) -> None:
        for slot in list(self.gamepads):
            self.release_slot(slot)

    @staticmethod
    def _button(pad, button, pressed: bool | None) -> None:
        if pressed:
            pad.press_button(button)
        else:
            pad.release_button(button)


class InputState:
    def __init__(self, output) -> None:
        self.output = output
        self.last_seen: dict[int, float] = {}
        self.lock = threading.Lock()
        self.running = True
        threading.Thread(target=self._watchdog, daemon=True).start()

    def apply_packet(self, packet: dict) -> None:
        ptype = packet.get("type")
        if ptype == "plug":
            slot = int(packet.get("slot") or 0)
            if 2 <= slot <= 4:
                self.output.plug(slot)
            return
        if ptype == "unplug":
            slot = int(packet.get("slot") or 0)
            if 2 <= slot <= 4:
                with self.lock:
                    self.last_seen.pop(slot, None)
                self.output.unplug(slot)
            return
        if ptype != "input":
            return
        slot = int(packet.get("slot") or 2)
        buttons = packet.get("input", {}).get("buttons", {})
        if not isinstance(buttons, dict):
            return
        with self.lock:
            self.last_seen[slot] = time.monotonic()
        self.output.apply(slot, buttons)

    def close(self) -> None:
        self.running = False
        self.output.release_all()

    def _watchdog(self) -> None:
        while self.running:
            now = time.monotonic()
            stale: list[int] = []
            with self.lock:
                for slot, seen in list(self.last_seen.items()):
                    if now - seen > 0.6:
                        stale.append(slot)
                        del self.last_seen[slot]
            for slot in stale:
                self.output.release_slot(slot)
            time.sleep(0.1)


class WebSocketHandler(socketserver.BaseRequestHandler):
    input_state: InputState

    def handle(self) -> None:
        if not self._handshake():
            return
        print(f"[input] browser connected from {self.client_address[0]}")
        try:
            while True:
                frame = self._read_frame()
                if frame is None:
                    break
                opcode, payload = frame
                if opcode == 0x8:
                    break
                if opcode != 0x1:
                    continue
                try:
                    packet = json.loads(payload.decode("utf-8"))
                    self.input_state.apply_packet(packet)
                except Exception as exc:
                    print(f"[input] bad packet: {exc}")
        finally:
            # Host page gone: release everything and remove the virtual pads
            # so the game does not keep phantom controllers around.
            self.input_state.output.release_all()
            self.input_state.output.unplug_all()
            print("[input] browser disconnected")

    def _handshake(self) -> bool:
        data = b""
        while b"\r\n\r\n" not in data:
            chunk = self.request.recv(4096)
            if not chunk:
                return False
            data += chunk
            if len(data) > 16384:
                return False

        headers = {}
        for line in data.decode("latin1").split("\r\n")[1:]:
            if ":" in line:
                key, value = line.split(":", 1)
                headers[key.strip().lower()] = value.strip()

        key = headers.get("sec-websocket-key")
        if not key:
            return False

        accept = base64.b64encode(
            hashlib.sha1((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()).digest()
        ).decode()
        response = (
            "HTTP/1.1 101 Switching Protocols\r\n"
            "Upgrade: websocket\r\n"
            "Connection: Upgrade\r\n"
            f"Sec-WebSocket-Accept: {accept}\r\n"
            "\r\n"
        )
        self.request.sendall(response.encode("ascii"))
        return True

    def _read_exact(self, size: int) -> bytes | None:
        data = b""
        while len(data) < size:
            chunk = self.request.recv(size - len(data))
            if not chunk:
                return None
            data += chunk
        return data

    def _read_frame(self) -> tuple[int, bytes] | None:
        header = self._read_exact(2)
        if not header:
            return None
        first, second = header
        opcode = first & 0x0F
        masked = bool(second & 0x80)
        length = second & 0x7F
        if length == 126:
            ext = self._read_exact(2)
            if not ext:
                return None
            length = struct.unpack("!H", ext)[0]
        elif length == 127:
            ext = self._read_exact(8)
            if not ext:
                return None
            length = struct.unpack("!Q", ext)[0]

        mask = self._read_exact(4) if masked else b""
        payload = self._read_exact(length)
        if payload is None:
            return None
        if masked:
            payload = bytes(byte ^ mask[i % 4] for i, byte in enumerate(payload))
        return opcode, payload


class ThreadedTCPServer(socketserver.ThreadingMixIn, socketserver.TCPServer):
    allow_reuse_address = True
    daemon_threads = True


def start_ws(input_state: InputState) -> ThreadedTCPServer:
    WebSocketHandler.input_state = input_state
    server = ThreadedTCPServer((HOST, WS_PORT), WebSocketHandler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def choose_output(mode: str):
    if mode in {"auto", "gamepad"}:
        try:
            output = GamepadOutput()
            print("[agent] virtual Xbox gamepad mode enabled")
            return output
        except Exception as exc:
            if mode == "gamepad":
                raise SystemExit(f"Virtual gamepad mode failed: {exc}") from exc
            print(f"[agent] virtual gamepad unavailable, using keyboard mode: {exc}")
    print("[agent] keyboard mode enabled")
    return KeyboardOutput()


def main() -> None:
    parser = argparse.ArgumentParser(description="BBR Online Windows input agent")
    parser.add_argument("--mode", choices=["auto", "keyboard", "gamepad"], default="auto")
    parser.add_argument("--signal", default=os.environ.get("BBR_SIGNAL_URL", ""))
    parser.add_argument("--room", default=os.environ.get("BBR_ROOM", ""))
    args = parser.parse_args()

    output = choose_output(args.mode)
    input_state = InputState(output)
    ws = start_ws(input_state)

    local_room = args.room.strip().upper() or "BBR001"
    host_url = f"http://127.0.0.1:8080/host/{local_room}"
    if args.signal:
        host_url += f"?signal={args.signal.rstrip('/')}"
    print("[agent] open the Flask host page on this PC:")
    print(f"[agent] {host_url}")
    print(f"[agent] input websocket: ws://{HOST}:{WS_PORT}")
    print("[agent] press Ctrl+C to stop")

    try:
        while True:
            time.sleep(1)
    except KeyboardInterrupt:
        print("\n[agent] stopping")
    finally:
        input_state.close()
        ws.shutdown()


if __name__ == "__main__":
    main()
