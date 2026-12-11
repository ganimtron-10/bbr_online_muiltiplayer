export function raceStart(settings, goAt, held) {
  const begin = goAt - settings.go * 1000;
  const opens = begin + settings.boostable * 1000;
  const check = begin + settings.boostPoint * 1000;
  let armed = false, checked = false, pressed = held;
  return {
    input(now, down) {
      if (!pressed && down && now >= opens && now < goAt) armed = true;
      pressed = down;
    },
    launch(now) {
      if (checked || now < check) return false;
      checked = true;
      return armed && pressed && now - check <= 500;
    },
    label(now) {
      if (now >= goAt + 1000) return "";
      const elapsed = (now - begin) / 1000;
      for (let i = settings.phases.length - 1; i >= 0; i--) {
        if (elapsed >= settings.phases[i][0]) return settings.phases[i][1];
      }
      return "";
    },
  };
}
