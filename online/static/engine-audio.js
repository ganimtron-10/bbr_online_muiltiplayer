export function engineAudio(button, prefix = "v6", recordings = {}) {
  let active, voice, clips;

  function stop() {
    if (active) {
      active.abort.abort();
      active.context.close();
    }
    active = voice = clips = null;
    button.setAttribute("aria-pressed", "false");
    button.textContent = "Race sound";
  }

  async function loadClip(session, file) {
    const response = await fetch("/static/local-game/" + file, { signal: session.abort.signal });
    if (!response.ok) throw Error("Race recording unavailable");
    return session.context.decodeAudioData(await response.arrayBuffer());
  }

  async function playEffect(file) {
    const session = active;
    if (!session || !file) return;
    const sequence = ++session.effectSequence;
    session.effect?.stop();
    session.effect = null;
    try {
      if (!session.effects.has(file)) session.effects.set(file, loadClip(session, file));
      const buffer = await session.effects.get(file);
      if (session !== active || sequence !== session.effectSequence) return;
      const source = session.context.createBufferSource();
      const gain = session.context.createGain();
      source.buffer = buffer;
      gain.gain.value = 0.32;
      source.connect(gain).connect(session.context.destination);
      session.effect = source;
      source.onended = () => {
        if (session.effect === source) session.effect = null;
        source.disconnect();
        gain.disconnect();
      };
      source.start();
    } catch {
      session.effects.delete(file);
    }
  }

  function update(speed, revs, throttle) {
    if (!clips) return;
    const band = revs < 0.4 ? "low" : revs < 0.75 ? "mid" : "high";
    const bandName = speed < 0.8 ? "idle" : (throttle ? "on" : "off") + band;
    const name = recordings[bandName] ?? prefix + "_" + bandName;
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
    const rate = bandName === "idle" ? 1 : 0.85 + revs * 0.35;
    voice.source.playbackRate.setTargetAtTime(rate, now, 0.07);
  }

  button.onclick = async () => {
    if (active) return stop();
    const session = { context: new AudioContext(), abort: new AbortController(), effects: new Map(), effectSequence: 0 };
    active = session;
    button.textContent = "Loading sound…";
    button.setAttribute("aria-pressed", "true");
    try {
      await session.context.resume();
      const names = ["idle", "onlow", "onmid", "onhigh", "offlow", "offmid", "offhigh"];
      const files = new Set(names.map(name => recordings[name] ?? prefix + "_" + name));
      const buffers = await Promise.all(Array.from(files, async name =>
        [name, await loadClip(session, name + ".ogg")]
      ));
      if (active !== session) return;
      clips = Object.fromEntries(buffers);
      button.textContent = "Mute race sound";
      update(0, 0, false);
    } catch {
      if (active === session) {
        stop();
        button.textContent = "Retry sound";
      }
    }
  };
  return { stop, update, playEffect };
}
