# Beach Buggy Racing engine experiment

Compile two original Thumb-2 routines from the Android ARMv7 library into WebAssembly ahead of time. The module has one 64 KiB memory page, no imports, and no background loop. The build checks the engine hash before decoding the functions. Unsupported instructions stop the build.

From this directory, using Python 3.12 and Node 18 or newer:

    python3 -m venv .venv
    .venv/bin/pip install -r requirements.txt
    .venv/bin/python compile_engine.py /path/to/bbr-126.apk engine.wasm
    node verify.mjs engine.wasm

The inputs are from Beach Buggy Racing 1.2.22, build 126. The local APK and generated module stay outside version control. The exports preserve the original 32-bit calling convention. The verification script shows how to lay out a track sector, interpolate a racing-line position, and read the maximum-forward-speed calculation.

This module runs two engine calculations. A standalone race still needs vehicle dynamics, track and asset loading, rendering, audio, input and a game loop. The web room service in the sibling online directory currently works with the Windows Remix host.
