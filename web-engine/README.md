# Beach Buggy Racing engine experiment

The build lifts two Thumb-2 routines from the original Android ARMv7 library and includes a hand port of the chassis drag force in WebAssembly. The module has one 64 KiB memory page, no imports, and no background loop. The build checks the engine hash before decoding the functions. Unsupported instructions stop the build.

From this directory, using Python 3.12 and Node 18 or newer:

    python3 -m venv .venv
    .venv/bin/pip install -r requirements.txt
    .venv/bin/python compile_engine.py /path/to/bbr-126.apk engine.wasm
    node verify.mjs engine.wasm
    node verify-contacts.mjs

The inputs are from Beach Buggy Racing 1.2.22, build 126. The local APK and generated module stay outside version control. The two lifted exports preserve the original 32-bit calling convention. The drag export accepts a velocity vector, drag coefficient, wheel contact count and a force accumulator. The verification script shows how to lay out a track sector, interpolate a racing-line position, read the maximum-forward-speed calculation and accumulate drag.

## Run a browser race

From the repository root, use Python 3.12 and the verified Beach Buggy Racing 1.2.22 (126) Android APK.

    python3 -m venv .venv
    .venv/bin/pip install -r web-engine/requirements.txt -r online/requirements.txt
    .venv/bin/python web-engine/course_assets.py /path/to/bbr-126.apk online/static/local-game
    HOST=127.0.0.1 PORT=4391 .venv/bin/python online/app.py

Open http://127.0.0.1:4391/circuit/new. Select a circuit and a buggy body, create a room, copy the invite, and start when the drivers are ready. Each driver can preview and choose one of the four original body stages before joining. The original low-detail Rez model sits at the buggy’s authored driver offset in all four bodies. It uses one textured mesh and 216 triangles per kart. The room keeps the selected models through a rematch. The body choice is cosmetic. Every driver uses the starter buggy’s stage-zero 92 mph speed setting from the APK’s Cars spreadsheet. The throttle model still uses a fixed acceleration. For a LAN race, bind to your LAN address and open the host page using that address before copying the invite. Everyone needs access to the same server. The asset preparation command downloads a checksum-pinned Three.js module once.

The preparation step reads the 15 named race circuits from the APK. Each course bundle includes its primary waypoint loop, buggy, wheels, supported scenery and global fog settings. The importer decodes single- and multi-shape meshes and samples original road collision triangles at five lateral positions roughly every four metres. The browser interpolates those heights for the kart and uses the original surface meshes where available. A generated surface fills uncovered sections. Across the 15 circuits, 8,545 of 8,807 centerline probes hit original collision geometry. Including all five lateral samples, coverage is 85.3%. The room locks the selected course when the host joins. Drivers download that course, and the server checks finishes against its measured loop length. Some scenery and material formats still use simplified rendering. Supported diffuse textures are converted from ETC1 during preparation. The browser samples the original racing line and maximum-speed calculation in WASM. The local physics step applies the WASM drag force using the original chassis coefficient and the current grounded or airborne state. The HUD shows the sampled collision material under the kart. The browser samples material and elevation at the four wheel anchors decoded from the buggy suspension skeleton. Tire slip uses the mean of the four original SurfaceDB friction coefficients, including 0.2 for ice, 0.3 for snow, and 0.8 for wood. Unmapped samples and water use sand handling until the fluid model is available. Browser code integrates chassis heading and tire slip against the course. The brake force, vehicle mass, sand friction, and spring and damping coefficients come from the original buggy and surface tables. The importer includes the wooden ramp decks. A client-side WASM adapter uses the buggy’s spring and damper coefficients for vertical support and applies gravity at 9.81 m/s² during flight. Airborne updates include clearance in metres for remote rendering. Both local and remote bodies pitch and roll with the sampled road. The original four-wheel suspension simulation, other combat items, alternate routes, other vehicle and environmental sound effects, and career progression remain unported.

Each player renders locally. Remote kart positions arrive up to ten times per second and are interpolated between updates. The live place display estimates order from these same updates. At the line the browser sends the course distance reliably, and the server checks it against the selected lap count and elapsed movement budget before awarding a finishing place. Rooms support one to three laps, a private invite or public listing, up to four drivers, ordered finishes and a rematch. Keyboard controls are WASD or arrows. Touch controls appear on coarse-pointer devices. The renderer limits the 3D canvas to 921,600 pixels, preserves the screen aspect ratio on resize, targets 30 fps, instances repeated scenery, and draws on demand while waiting in a room. The server keeps room and race state in memory. The existing streamed Windows game remains available at /create.

During a race, select **Engine** to enable the local buggy’s V6. The importer packages the original compressed idle, acceleration and coasting recordings from the APK for browser playback. Web Audio crossfades between them using speed, throttle and the authored gear count. This is a browser mix of seven original recordings. The full FMOD mix remains unported. Engine audio is optional and independent of music.

Select **Music** to stream the six-track playlist from the original game at its authored volume. Audio loads on demand and stops when you mute it, leave the room, or the race ends.

Hosts can enable pickups and optionally include oil slicks. The importer reads marker positions from the original race levels. The first driver through each marker can collect it once per lap. Gold markers give a three-second boost. In an oil-enabled room, alternating markers are purple and give an oil slick. Press E or tap the item button to use it. Oil appears behind the dropping kart and affects the first grounded rival to cross it. Its four-metre width, texture and five-second steering effect come from the APK. The room relays placement and hit events, and the affected browser applies the steering disturbance.

A 16-second Paradise Beach race with four Chromium clients measured 2.5% of one CPU core for the Gunicorn server processes after startup. All four drivers received peer positions throughout the sample. This measures one active room under the observed update rate. At 640 × 400, the Paradise Beach grid preview submitted 33 WebGL draw calls, down from 57, with identical screenshot pixels. Device frame rates depend on the browser and GPU.
