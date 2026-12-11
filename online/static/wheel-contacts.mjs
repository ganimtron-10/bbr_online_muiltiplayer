export function wheelContactSampler(anchors, sample, materialAt, defaultGrip) {
  const { Front_L, Front_R, Rear_L, Rear_R } = anchors;
  const wheels = [Front_L, Front_R, Rear_L, Rear_R];
  const axleDistance = (Front_L[1] + Front_R[1] - Rear_L[1] - Rear_R[1]) / 2;
  const axleWidth = (Front_R[0] + Rear_R[0] - Front_L[0] - Rear_L[0]) / 2;
  const centerY = (Front_L[1] + Front_R[1] + Rear_L[1] + Rear_R[1]) / 4;
  const heights = new Float64Array(4);

  return function contacts(distance, lateral, heading, state) {
    const cosine = Math.cos(heading), sine = Math.sin(heading);
    let grip = 0;
    for (let i = 0; i < wheels.length; i++) {
      const [right, forward] = wheels[i];
      const along = distance + forward * cosine + right * sine;
      const across = lateral + forward * sine - right * cosine;
      const road = sample(along, across);
      heights[i] = road.z;
      const surface = materialAt(along, across, road.width);
      grip += surface && surface.name !== "Water" ? surface.friction : defaultGrip;
    }
    const [fl, fr, rl, rr] = heights;
    const slope = (fl + fr - rl - rr) / (2 * axleDistance);
    state.height = (fl + fr + rl + rr) / 4 - slope * centerY;
    state.pitch = Math.atan(slope);
    state.roll = Math.atan((fl + rl - fr - rr) / (2 * axleWidth));
    state.friction = grip / 4;
    return state;
  };
}
