# BBR Online VPS Flask App

Upload this folder to the Docker VPS.

This folder serves remote players and handles room/signaling.

Use with Docker/Nginx Proxy Manager:

```text
Proxy host target: bbr_online_muiltiplayer : 8000
```

Before deploying, edit `docker-compose.yml`:

```yaml
PUBLIC_URL: "https://your-domain.example"
SECRET_KEY: "change-this-secret-key"
```

Do not upload the Tauri app to the VPS. The Tauri app is only for the host PC.

## Race rooms

Run the shared room service locally with Python 3.12.

    python3 -m venv .venv
    .venv/bin/pip install -r requirements.txt
    .venv/bin/python app.py

Open http://localhost:8080. Choose **Create room**, select two to four total racers, optionally list the room publicly, and connect the host. Friends can use an invite, type the code, or select a public race with an open seat. Public listings default to off. Use the hosted web page for these new creation controls. The desktop host's existing flow creates invite-only rooms.

On the Windows host, run the upstream Beach Buggy Racing Remix host app and its input agent, share the game window, and start split-screen in the game. The remote browser receives the host's video and sends its controller input over WebRTC. The Mobile preset requests 480p at 30 fps. Use the host game's menus for tracks, cars, and race rules.

Run the room regression suite from this directory with `.venv/bin/python -m unittest discover -s tests`.

For a hosted deployment, set the Compose environment variables `PUBLIC_URL`, `SECRET_KEY`, `TURN_HOST`, `TURN_PUBLIC_IP` and `TURN_PASSWORD` (a random alphanumeric relay credential). For a standalone server, set `ICE_SERVERS` to a JSON array of WebRTC ICE server configurations to enable your own TURN relay.
