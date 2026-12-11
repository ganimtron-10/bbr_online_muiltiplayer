export function decodeCourseGeometry(models, layout, buffer) {
  const bytes = new Uint8Array(buffer);
  let offset = 0;

  function read(values, stride, scale) {
    const previous = new Array(stride).fill(0);
    for (let i = 0; i < values.length; i++) {
      let unsigned = 0;
      let factor = 1;
      let byte;
      do {
        if (offset === bytes.length || factor > 2 ** 49) throw Error("Invalid course geometry");
        byte = bytes[offset++];
        unsigned += (byte & 127) * factor;
        factor *= 128;
      } while (byte >= 128);
      const axis = i % stride;
      previous[axis] += unsigned % 2 ? -(unsigned + 1) / 2 : unsigned / 2;
      values[i] = previous[axis] / scale;
    }
    return values;
  }

  for (const [model, parts] of layout) {
    models[model] = parts.map(([material, positions, uv, indices]) => ({
      material,
      positions: read(new Float32Array(positions), 3, 10000),
      uv: read(new Float32Array(uv), 2, 100000),
      indices: read(new Uint16Array(indices), 1, 1),
    }));
  }
  if (offset !== bytes.length) throw Error("Unexpected trailing course geometry");
}
