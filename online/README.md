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
