# BBR Muiltiplayer Tauri Host

This desktop app is for the host PC.

It includes the Python input agent and local Flask web app internally.

Required path:

```text
Game executable:
C:\beach buggy remix\PurpleWindowsStore.exe
```

The Tauri app starts:

- local Flask host page on `127.0.0.1:8080`
- bundled virtual gamepad input agent on `127.0.0.1:28999`
- optional game executable
