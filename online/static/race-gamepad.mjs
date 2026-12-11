export function raceGamepad(getPads, useItem, useAbility) {
  let index = -1;
  let itemDown = true, abilityDown = true;
  const state = { steer: 0, throttle: 0, brake: 0 };

  function clear() {
    state.steer = state.throttle = state.brake = 0;
    itemDown = abilityDown = true;
  }
  function readPads() {
    try {
      return getPads();
    } catch {
      // Embedded pages can have gamepad access disabled by permissions policy.
      return [];
    }
  }
  function discover() {
    const pads = readPads();
    if (pads[index]?.connected) return;
    clear();
    index = pads.find(pad => pad?.connected && pad.mapping === "standard")?.index ?? -1;
  }
  function poll() {
    if (index < 0) return;
    const pad = readPads()[index];
    if (!pad?.connected) {
      index = -1;
      discover();
      return;
    }
    const axis = pad.axes[0] || 0;
    const magnitude = Math.abs(axis);
    const dpad = Number(!!pad.buttons[14]?.pressed) - Number(!!pad.buttons[15]?.pressed);
    state.steer = dpad || (magnitude > 0.12 ? -Math.sign(axis) * (magnitude - 0.12) / 0.88 : 0);
    state.throttle = pad.buttons[7]?.value ?? 0;
    state.brake = Math.max(pad.buttons[6]?.value ?? 0, pad.buttons[1]?.value ?? 0);
    const item = !!pad.buttons[0]?.pressed;
    const ability = !!pad.buttons[3]?.pressed;
    if (item && !itemDown) useItem();
    if (ability && !abilityDown) useAbility();
    itemDown = item;
    abilityDown = ability;
  }
  return { state, clear, discover, poll };
}
