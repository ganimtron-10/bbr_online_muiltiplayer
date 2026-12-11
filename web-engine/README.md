# Beach Buggy Racing engine experiment

Compile two original Thumb-2 routines from the Android ARMv7 library into WebAssembly ahead of time. The module has one 64 KiB memory page, no imports, and no background loop. The build checks the engine hash before decoding the functions. Unsupported instructions stop the build.

From this directory, using Python 3.12 and Node 18 or newer:

    python3 -m venv .venv
    .venv/bin/pip install -r requirements.txt
    .venv/bin/python compile_engine.py /path/to/bbr-126.apk engine.wasm
    node verify.mjs engine.wasm

The inputs are from Beach Buggy Racing 1.2.22, build 126. The local APK and generated module stay outside version control. The exports preserve the original 32-bit calling convention. The verification script shows how to lay out a track sector, interpolate a racing-line position, and read the maximum-forward-speed calculation.

## Run the BeachA browser race

From the repository root, use Python 3.12 and the verified Beach Buggy Racing 1.2.22 (126) Android APK.

    python3 -m venv .venv
    .venv/bin/pip install -r web-engine/requirements.txt -r online/requirements.txt
    .venv/bin/python web-engine/course_assets.py /path/to/bbr-126.apk online/static/local-game
    HOST=127.0.0.1 PORT=4391 .venv/bin/python online/app.py

Open http://127.0.0.1:4391/circuit/new. Create a room, copy the invite, and start when the drivers are ready. For a LAN race, bind to your LAN address and open the host page using that address before copying the invite. Everyone needs access to the same server. The asset preparation command downloads a checksum-pinned Three.js module once.

The race loads BeachA’s primary waypoint loop and low-detail model geometry from the original game, including the buggy, wheels and scenery. Supported diffuse textures are converted from ETC1 during preparation. The browser samples the original racing line and maximum-speed calculation in WASM. Browser code integrates chassis heading and tire slip against the course. The brake force, vehicle mass, sand friction, and spring and damping coefficients come from the original buggy and surface tables. A vertical body spring follows changes in road elevation. The original four-wheel suspension simulation, combat, alternate routes, engine and effects audio, and career progression remain unported.

Each player renders locally. Remote kart positions arrive up to ten times per second and are interpolated between updates. Rooms support one to three laps, a private invite or public listing, up to four drivers, ordered finishes and a rematch. Keyboard controls are WASD or arrows. Touch controls appear on coarse-pointer devices. The renderer caps its pixel ratio and frame rate, instances repeated scenery, and draws on demand while waiting in a room. The server keeps room and race state in memory. The existing streamed Windows game remains available at /create.

During a race, select **Music** to stream the six-track playlist from the original game at its authored volume. Audio loads on demand and stops when you mute it, leave the room, or the race ends.
