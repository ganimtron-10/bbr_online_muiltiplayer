export function engineAudio(button) {
  let active, voice, clips;

  function stop() {
    if (active) {
      active.abort.abort();
      active.context.close();
    }
    active = voice = clips = null;
    button.setAttribute("aria-pressed", "false");
    button.textContent = "Engine";
  }

  function update(speed, maxSpeed, throttle, gearCount) {
    if (!clips) return;
    const gearPosition = Math.min(gearCount - 0.001, speed / maxSpeed * gearCount);
    const revs = gearPosition < 1 ? gearPosition : 0.4 + 0.6 * (gearPosition % 1);
    const band = revs < 0.4 ? "low" : revs < 0.75 ? "mid" : "high";
    const name = speed < 0.8 ? "idle" : (throttle ? "on" : "off") + band;
    const context = active.context;
    const now = context.currentTime;
    if (voice?.name !== name) {
      if (voice) {
        voice.gain.gain.cancelScheduledValues(now);
        voice.gain.gain.setTargetAtTime(0, now, 0.018);
        voice.source.stop(now + 0.1);
      }
      const source = context.createBufferSource();
      const gain = context.createGain();
      source.buffer = clips[name];
      source.loop = true;
      gain.gain.value = 0;
      gain.gain.setTargetAtTime(0.2, now, 0.018);
      source.connect(gain).connect(context.destination);
      source.onended = () => { source.disconnect(); gain.disconnect(); };
      source.start();
      voice = { name, gain, source };
    }
    const rate = name === "idle" ? 1 : 0.85 + revs * 0.35;
    voice.source.playbackRate.setTargetAtTime(rate, now, 0.07);
  }

  button.onclick = async () => {
    if (active) return stop();
    const session = { context: new AudioContext(), abort: new AbortController() };
    active = session;
    button.textContent = "Loading engine…";
    button.setAttribute("aria-pressed", "true");
    try {
      await session.context.resume();
      const names = ["idle", "onlow", "onmid", "onhigh", "offlow", "offmid", "offhigh"];
      const buffers = await Promise.all(names.map(async (name) => {
        const response = await fetch("/static/local-game/v6_" + name + ".ogg", { signal: session.abort.signal });
        if (!response.ok) throw Error("Engine recording unavailable");
        return [name, await session.context.decodeAudioData(await response.arrayBuffer())];
      }));
      if (active !== session) return;
      clips = Object.fromEntries(buffers);
      button.textContent = "Mute engine";
      update(0, 1, false, 1);
    } catch {
      if (active === session) {
        stop();
        button.textContent = "Retry engine";
      }
    }
  };
  return { stop, update };
}
