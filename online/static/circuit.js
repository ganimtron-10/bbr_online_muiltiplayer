import { raceStart } from "./race-start.mjs";
import { raceGamepad } from "./race-gamepad.mjs";
import { decodeCourseGeometry } from "./course-geometry.mjs";
import { createLineMap } from "./line-map.mjs";
import { wheelContactSampler } from "./wheel-contacts.mjs";
import { engineAudio } from "./engine-audio.js";

const $ = (id) => document.getElementById(id);
const host = document.body.dataset.host === "1";
const roomCode = document.body.dataset.room;
const controls = new Map(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "LookBack"].map(key => [key, new Set()]));
const gamepad = raceGamepad(
  () => navigator.getGamepads?.() ?? [],
  activateItem,
  () => $("ghost").click(),
);
addEventListener("gamepadconnected", gamepad.discover);
addEventListener("gamepaddisconnected", gamepad.discover);
function pressed(key) {
  return controls.get(key).size > 0;
}
function throttleInput() {
  return pressed("ArrowUp") ? 1 : gamepad.state.throttle;
}
let startSequence, startSettings, launchUntil = 0;
function updateStartInput(now) {
  startSequence?.input(now, throttleInput() > 0.5);
}
function releaseControls() {
  advancePhysics(performance.now());
  for (const sources of controls.values()) sources.clear();
  gamepad.clear();
  updateStartInput(performance.now());
}
const motor = engineAudio($("engine-sound"), document.body.dataset.engineAudio, JSON.parse(document.body.dataset.engineClips || "{}"));
const soundtrack = $("soundtrack");
let trackIndex = 0;

function stopMusic() {
  soundtrack.pause();
  soundtrack.removeAttribute("src");
  soundtrack.load();
  $("music").setAttribute("aria-pressed", "false");
  $("music").textContent = "Music";
}

async function playTrack() {
  if (!racing || !game.playlist.length) return;
  const track = game.playlist[trackIndex];
  soundtrack.volume = track.volume;
  soundtrack.src = "/static/local-game/" + track.file;
  $("music").setAttribute("aria-pressed", "true");
  $("music").textContent = "Mute music";
  try {
    await soundtrack.play();
  } catch (error) {
    if (error.name !== "AbortError") {
      stopMusic();
      $("music").textContent = "Retry music";
    }
  }
}

soundtrack.onended = () => {
  if (!racing || $("music").getAttribute("aria-pressed") !== "true") return;
  trackIndex = (trackIndex + 1) % game.playlist.length;
  playTrack();
};
$("music").onclick = () => {
  if ($("music").getAttribute("aria-pressed") === "true") stopMusic();
  else playTrack();
};

const colors = [0xf05c3e, 0x42a9df, 0xfbd05a, 0x9dc868];
const remotes = new Map();
const results = new Set();
const racerNames = new Map();
let nextFinishReport = 0, lastMapUpdate = 0;
let ghostConfig, discoConfig, selectedDriver;
let discoUntil = 0;
let steeringFactor = 1, tractionFactor = 1;
let zorpNotice = "", zorpNoticeUntil = 0;
const ghostEnds = new Map();
let socket,
  game,
  invite,
  joined = false,
  racing = false,
  frame = 0;
let pickupMode = false,
  heldItem = null,
  oilMode = false,
  oilyUntil = 0,
  boostUntil = 0;
const collected = new Set();
const localContact = {};
let distance = 0,
  lateral = 0,
  speed = 0,
  direction = 0,
  travel = 0,
  groundType = null,
  normalAccel = 9.81,
  verticalSpeed = 0,
  height = 0,
  airborne = false,
  laps = 1,
  slot = 1;
let last = 0,
  accumulator = 0,
  lastSend = 0,
  lastPosition = null,
  lastBroadcast = 0,
  goAt = 0,
  lastDraw = 0,
  nextDraw = 0;

function status(text) {
  $("status").textContent = text;
}
function message(error) {
  $("panel").hidden = false;
  status(error.message || String(error));
}

async function loadGame() {
  const base = "/static/local-game/";
  const vehicleFile = document.body.dataset.vehicleFile;
  const [T, courseResponse, engineResponse, vehicle] = await Promise.all([
    import(base + "three.module.min.js"),
    fetch(base + document.body.dataset.courseFile),
    fetch(base + "engine.wasm"),
    vehicleFile ? fetch(base + vehicleFile).then(response => {
      if (!response.ok) throw Error("Could not load the room vehicle.");
      return response.json();
    }) : null,
  ]);
  if (!courseResponse.ok || !engineResponse.ok)
    throw Error("Prepare the game assets on the host first.");
  const course = await courseResponse.json();
  if (vehicle) {
    const {models, textures, ...settings} = vehicle;
    Object.assign(course.models, models);
    Object.assign(course.textures, textures);
    Object.assign(course, settings);
  }
  const textures = new Map();
  const loader = new T.TextureLoader();
  async function loadTexture(file) {
    const tex = await loader.loadAsync(base + file);
    tex.flipY = false;
    tex.colorSpace = T.SRGBColorSpace;
    tex.wrapS = tex.wrapT = T.RepeatWrapping;
    textures.set(file, tex);
  }
  const [{ instance }, models, geometryBytes] = await Promise.all([
    engineResponse.arrayBuffer().then(bytes => WebAssembly.instantiate(bytes)),
    Promise.all((course.modelFiles ?? []).map(async file => {
      const response = await fetch(base + file);
      if (!response.ok) throw Error("Could not load the circuit models. Reload to try again.");
      return response.json();
    })),
    course.geometryFile ? fetch(base + course.geometryFile).then(response => {
      if (!response.ok) throw Error("Could not load the course geometry. Reload to try again.");
      return response.arrayBuffer();
    }) : null,
    Promise.all([...new Set(Object.values(course.textures))].map(loadTexture)),
  ]);
  if (geometryBytes) decodeCourseGeometry(course.models, course.geometryLayout, geometryBytes);
  Object.assign(course.models, ...models);
  const engine = instance.exports;
  const mem = new DataView(engine.memory.buffer);
  const bits = new DataView(new ArrayBuffer(4));
  const renderer = new T.WebGLRenderer({
    canvas: $("view"),
    antialias: false,
    powerPreference: "low-power",
  });
  const scene = new T.Scene();
  let sceneChanged = true;
  const environment = course.environment ?? {};
  scene.background = new T.Color(environment["Fog Color"] ?? 0x9fd7da);
  scene.fog = new T.Fog(
    scene.background,
    environment["Fog Start"] ?? 50,
    environment["Fog End"] ?? 420,
  );
  const framing = course.camera ?? {
    verticalFov: 70, localOffset: [0, 0, 0.5], worldHeight: 1,
    pitch: -20, distance: 3, lagDistance: 2,
  };
  const camera = new T.PerspectiveCamera(framing.verticalFov, 1, 0.15, 420);
  camera.up.set(0, 0, 1);
  scene.add(new T.HemisphereLight(0xfff4dd, 0x829a89, 2.4));
  const sun = new T.DirectionalLight(0xffedc8, 2);
  sun.position.set(-50, -20, 90);
  scene.add(sun);
  const segments = [];
  let length = 0;
  course.route.forEach(([x, y, z, width], i) => {
    const next = course.route[(i + 1) % course.route.length];
    const dx = next[0] - x,
      dy = next[1] - y;
    const len = Math.hypot(dx, dy, next[2] - z);
    const ptr = 1024 + i * 192;
    [x, y, z].forEach((v, j) => mem.setFloat32(ptr + 128 + 4 * j, v, true));
    next
      .slice(0, 3)
      .forEach((v, j) => mem.setFloat32(ptr + 144 + 4 * j, v, true));
    segments.push({
      start: length,
      len,
      ptr,
      angle: Math.atan2(dy, dx),
      width,
    });
    length += len;
  });
  const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));
  for (let i = 0; i < segments.length; i++) {
    const current = segments[i];
    const prev = segments[(i + segments.length - 1) % segments.length];
    const next = segments[(i + 1) % segments.length];
    current.turnIn = 0.5 * wrapAngle(current.angle - prev.angle);
    current.turnOut = 0.5 * wrapAngle(next.angle - current.angle);
  }
  const roadHeights = course.roadHeights ?? segments.map(() => Array(5).fill(null));
  function surfaceHeight(pos, offset, width, fallback) {
    const along = pos * roadHeights.length / length;
    const row = Math.floor(along) % roadHeights.length;
    const across = Math.max(0, Math.min(4, 2 + 2 * offset / width));
    const col = Math.min(3, Math.floor(across));
    function lane(index) {
      const left = roadHeights[index][col] ?? fallback;
      const right = roadHeights[index][col + 1] ?? fallback;
      return left + (right - left) * (across - col);
    }
    const current = lane(row);
    return current + (lane((row + 1) % roadHeights.length) - current) * (along - Math.floor(along));
  }
  function groundAt(distance, lateral, width) {
    if (!course.roadMaterials) return null;
    const rows = course.roadMaterials;
    const index = Math.round(distance * rows.length / length);
    const row = ((index % rows.length) + rows.length) % rows.length;
    const lane = Math.max(0, Math.min(4, Math.round(2 + 2 * lateral / width)));
    const surface = course.surfaceTypes[rows[row][lane]];
    return surface?.name === "<none>" ? null : surface;
  }
  let lastSegment = 0;
  function sample(d, offset = 0) {
    const pos = ((d % length) + length) % length;
    // Wheel contacts and successive physics steps usually sample the same segment.
    let i = lastSegment;
    if (pos < segments[i].start || (i + 1 < segments.length && pos >= segments[i + 1].start)) {
      let end = segments.length - 1;
      i = 0;
      while (i < end) {
        const mid = (i + end) >>> 1;
        if (pos < segments[mid + 1].start) end = mid;
        else i = mid + 1;
      }
      lastSegment = i;
    }
    const a = segments[i],
      b = segments[(i + 1) % segments.length];
    const t = Math.max(0, Math.min(1, (pos - a.start) / a.len));
    bits.setFloat32(0, t, true);
    engine.pointAlongRacingLine(a.ptr, bits.getUint32(0, true), 0);
    const angle = a.angle + (t - 1) * a.turnIn + t * a.turnOut;
    const width = a.width + t * (b.width - a.width);
    return {
      x: mem.getFloat32(0, true) - Math.sin(angle) * offset,
      y: mem.getFloat32(4, true) + Math.cos(angle) * offset,
      z: surfaceHeight(pos, offset, width, mem.getFloat32(8, true)),
      angle,
      width,
    };
  }
  const anchors = course.wheelAnchors ?? {
    Front_L: [-0.88, 1.05, 0.34], Front_R: [0.88, 1.05, 0.34],
    Rear_L: [-0.88, -1, 0.34], Rear_R: [0.88, -1, 0.34],
  };
  const contacts = wheelContactSampler(anchors, sample, groundAt, course.handling.sandFriction);
  const verts = [], indices = [];
  for (let row = 0; row < roadHeights.length; row++) {
    const next = (row + 1) % roadHeights.length;
    const d = row * length / roadHeights.length;
    const width = sample(d).width;
    for (let col = 0; col < 5; col++) {
      const point = sample(d, (col / 2 - 1) * width);
      verts.push(point.x, point.y, point.z);
      if (col === 4) continue;
      if ([roadHeights[row][col], roadHeights[row][col + 1],
           roadHeights[next][col], roadHeights[next][col + 1]].every(Number.isFinite)) continue;
      const a = row * 5 + col, b = next * 5 + col;
      indices.push(a, a + 1, b, a + 1, b + 1, b);
    }
  }
  if (indices.length) {
    const geometry = new T.BufferGeometry();
    geometry.setAttribute("position", new T.Float32BufferAttribute(verts, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    scene.add(new T.Mesh(geometry, new T.MeshLambertMaterial({ color: 0xeac184, side: T.DoubleSide })));
  }
  const grid = sample(0),
    stripeCount = 16;
  const finish = new T.InstancedMesh(
    new T.PlaneGeometry(1, (2 * grid.width) / stripeCount),
    new T.MeshBasicMaterial(),
    stripeCount * 2,
  );
  finish.rotation.z = grid.angle;
  finish.position.set(grid.x, grid.y, grid.z + 0.09);
  const dark = new T.Color(0x253337), light = new T.Color(0xfff8d8);
  const tile = new T.Matrix4();
  for (let row = 0; row < 2; row++)
    for (let col = 0; col < stripeCount; col++) {
      const index = row * stripeCount + col;
      const across = ((col + 0.5) * 2 * grid.width) / stripeCount - grid.width;
      const along = row - 0.5;
      const halfTile = grid.width / stripeCount;
      const left = sample(along, across - halfTile).z;
      const right = sample(along, across + halfTile).z;
      const incline = sample(along + 0.5, across).z - sample(along - 0.5, across).z;
      tile.makeTranslation(along, across, (left + right) / 2 - grid.z);
      tile.elements[2] = incline;
      tile.elements[6] = (right - left) / (2 * halfTile);
      finish.setMatrixAt(index, tile);
      finish.setColorAt(index, (col + row) % 2 ? dark : light);
    }
  scene.add(finish);
  const sea = new T.Mesh(
    new T.PlaneGeometry(4000, 4000),
    new T.MeshBasicMaterial({
      color: environment["Water Ambient Color"] ?? 0x42a8b5,
    }),
  );
  sea.position.z = Math.min(...course.route.map((p) => p[2])) - 2;
  scene.add(sea);
  const geometry = new Map();
  function parts(model) {
    if (!geometry.has(model))
      geometry.set(
        model,
        course.models[model].map((part) => {
          const geo = new T.BufferGeometry();
          const packed = part.positions instanceof Float32Array;
          const Attribute = packed ? T.BufferAttribute : T.Float32BufferAttribute;
          geo.setAttribute("position", new Attribute(part.positions, 3));
          if (part.uv.length) geo.setAttribute("uv", new Attribute(part.uv, 2));
          if (packed) {
            // WebGL reserves the maximum index of each unsigned integer type.
            const indices = part.indices.includes(65535) ? new Uint32Array(part.indices) : part.indices;
            geo.setIndex(new T.BufferAttribute(indices, 1));
          } else {
            geo.setIndex(part.indices);
          }
          geo.computeVertexNormals();
          return { geo, name: part.material.toLowerCase() };
        }),
      );
    return geometry.get(model);
  }
  const driverModels = new Map();
  const driverOpacity = {};
  async function loadDriver(id) {
    const response = await fetch(base + "driver-" + encodeURIComponent(id) + ".json");
    if (!response.ok) throw Error("Driver model unavailable");
    const driver = await response.json();
    await Promise.all([...new Set(Object.values(driver.textures))].filter(f => !textures.has(f)).map(loadTexture));
    Object.assign(course.textures, driver.textures);
    Object.assign(driverOpacity, driver.opacity);
    course.models[driver.model] = driver.parts;
    return driver.model;
  }
  function material(color, name) {
    const map = textures.get(course.textures[name]);
    return new T.MeshLambertMaterial({
      color: map && name !== "car/body" ? 0xffffff : color,
      map: map || null,
      side: T.DoubleSide,
    });
  }
  function sceneryColor(name) {
    if (/leaf|palm|grass|foliage|plant/.test(name)) return 0x669b54;
    if (/rock|cliff|stone/.test(name)) return 0x948e79;
    if (/sand|shore/.test(name)) return 0xe4bf89;
    return 0xb5885a;
  }
  function worldMatrix(poses) {
    const matrix = new T.Matrix4();
    for (const [position, rotation, scale] of poses) {
      const obj = new T.Object3D();
      obj.position.fromArray(position);
      obj.scale.fromArray(scale);
      obj.rotation.set(...rotation.map(T.MathUtils.degToRad), "ZYX");
      obj.updateMatrix();
      matrix.multiply(obj.matrix);
    }
    return matrix;
  }
  const skyboxes = (environment.skies ?? []).map(sky => {
    const group = new T.Group();
    group.name = sky.model;
    worldMatrix(sky.chain).decompose(group.position, group.quaternion, group.scale);
    for (const { geo, name } of parts(sky.model)) {
      const material = new T.MeshBasicMaterial({
        map: textures.get(course.textures[name]), side: T.DoubleSide,
        depthWrite: false, depthTest: false, fog: false,
      });
      const dome = new T.Mesh(geo, material);
      dome.renderOrder = -1;
      group.add(dome);
    }
    scene.add(group);
    return { group, height: sky.height, boxes: (sky.zones ?? []).map(chain => worldMatrix(chain).invert()) };
  });
  const zonePoint = new T.Vector3();
  function positionSky() {
    if (!skyboxes.length) return;
    let active = skyboxes[0];
    for (let i = 1; i < skyboxes.length; i++) {
      if (skyboxes[i].boxes.some(inverse => {
        zonePoint.copy(camera.position).applyMatrix4(inverse);
        return Math.max(Math.abs(zonePoint.x), Math.abs(zonePoint.y), Math.abs(zonePoint.z)) < 1;
      })) active = skyboxes[i];
    }
    for (const sky of skyboxes) sky.group.visible = sky === active;
    active.group.position.copy(camera.position);
    active.group.position.z += active.height;
  }
  const placements = new Map();
  for (const [model, poses] of course.scenery) {
    const matrix = worldMatrix(poses);
    if (!placements.has(model)) placements.set(model, []);
    placements.get(model).push(matrix);
  }
  const sceneryBatches = [];
  for (const [model, matrices] of placements) {
    const meshes = [];
    const modelBounds = new T.Box3();
    const cullCopies = matrices.length >= 4;
    for (const { geo, name } of parts(model)) {
      const mesh = new T.InstancedMesh(geo, material(sceneryColor(name), name), matrices.length);
      if (cullCopies) {
        if (!geo.boundingBox) geo.computeBoundingBox();
        modelBounds.union(geo.boundingBox);
        mesh.frustumCulled = false;
        if (meshes.length) mesh.instanceMatrix = meshes[0].instanceMatrix;
        else mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);
      } else {
        matrices.forEach((matrix, i) => mesh.setMatrixAt(i, matrix));
      }
      meshes.push(mesh);
      scene.add(mesh);
    }
    if (cullCopies && meshes.length) {
      sceneryBatches.push({
        meshes, matrices, bounds: matrices.map(matrix => modelBounds.clone().applyMatrix4(matrix)),
        indices: new Int32Array(matrices.length).fill(-1),
      });
    }
  }
  const frustum = new T.Frustum();
  const viewProjection = new T.Matrix4();
  function cullScenery() {
    camera.updateMatrixWorld();
    frustum.setFromProjectionMatrix(viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    for (const { meshes, matrices, bounds, indices } of sceneryBatches) {
      let count = 0, changed = false;
      for (let i = 0; i < bounds.length; i++) {
        if (!frustum.intersectsBox(bounds[i])) continue;
        if (indices[count] !== i) {
          meshes[0].setMatrixAt(count, matrices[i]);
          indices[count] = i;
          changed = true;
        }
        count++;
      }
      if (changed) meshes[0].instanceMatrix.needsUpdate = true;
      for (const mesh of meshes) {
        mesh.count = count;
        mesh.visible = count > 0;
      }
    }
  }
  function ghostMaterial(mat, active) {
    const original = mat.userData.beforeGhost;
    if (active && !original) {
      mat.userData.beforeGhost = {
        color: mat.color.clone(), transparent: mat.transparent,
        opacity: mat.opacity, depthWrite: mat.depthWrite,
      };
      const [r, g, b] = ghostConfig.color;
      mat.color.setRGB(r / 255, g / 255, b / 255, T.SRGBColorSpace);
      mat.transparent = true;
      mat.opacity *= ghostConfig.alpha;
      mat.depthWrite = false;
    } else if (!active && original) {
      Object.assign(mat, original);
      delete mat.userData.beforeGhost;
    }
  }
  const motion = course.wheelMotion ?? {radius: 0.5, steerDegrees: 30, blurDegreesPerSecond: Infinity};
  const maxSteer = T.MathUtils.degToRad(motion.steerDegrees);
  const corners = Object.entries(anchors).map(([name, [x, y, z]]) => ({
    x, y, z, front: name.startsWith("Front"), mirrored: x < 0,
  }));
  const wheelMatrix = new T.Matrix4();
  const wheelRotation = new T.Euler(0, 0, 0, "ZYX");
  const axles = course.rearWheel ? [
    {model: course.wheel, motion, corners: corners.filter(corner => corner.front)},
    {model: course.rearWheel, motion: course.rearWheelMotion, corners: corners.filter(corner => !corner.front)},
  ] : [{model: course.wheel, motion, corners}];
  for (const axle of axles) {
    axle.blurSpeed = T.MathUtils.degToRad(axle.motion.blurDegreesPerSecond) * axle.motion.radius;
  }
  const requestedBlur = new Set();
  function animateWheels(group, along, steer, velocity) {
    const changed = Math.abs(group.userData.wheelDistance - along) >= 1e-7 || group.userData.wheelSteer !== steer;
    for (const {axle, meshes} of group.userData.wheels) {
      const file = velocity >= axle.blurSpeed && axle.motion.blurTexture;
      if (file && !requestedBlur.has(file)) {
        requestedBlur.add(file);
        loadTexture(file).catch(() => {});
      }
      const blur = file && textures.get(file);
      for (const wheels of meshes) {
        const map = blur || wheels.userData.sharpMap;
        if (wheels.material.map !== map) sceneChanged = true;
        wheels.material.map = map;
      }
      if (!changed) continue;
      const spin = -along / axle.motion.radius;
      for (let i = 0; i < axle.corners.length; i++) {
        const {x, y, z, front, mirrored} = axle.corners[i];
        wheelRotation.x = mirrored ? -spin : spin;
        wheelRotation.z = (mirrored ? Math.PI : 0) + (front ? steer * maxSteer : 0);
        wheelMatrix.makeRotationFromEuler(wheelRotation).setPosition(x, y, z);
        for (const wheels of meshes) wheels.setMatrixAt(i, wheelMatrix);
      }
      for (const wheels of meshes) wheels.instanceMatrix.needsUpdate = true;
    }
    if (changed) {
      sceneChanged = true;
      group.userData.wheelDistance = along;
      group.userData.wheelSteer = steer;
    }
  }
  const decalLoads = new Map();
  const decalTint = new T.Color(course.decalColor ?? 0xffffff);
  function applyDecal(group, body, file) {
    if (!decalLoads.has(file)) {
      decalLoads.set(file, loadTexture(file).catch(error => {
        decalLoads.delete(file);
        throw error;
      }));
    }
    decalLoads.get(file).then(() => {
      if (!group.parent) return;
      body.map = textures.get(file);
      body.onBeforeCompile = shader => {
        shader.uniforms.decalTint = { value: decalTint };
        shader.fragmentShader = "uniform vec3 decalTint;\n" + shader.fragmentShader.replace(
          "#include <map_fragment>",
          "vec4 decal = texture2D(map, vMapUv); diffuseColor.rgb = mix(diffuseColor.rgb, decal.rgb * decalTint, decal.a);"
        );
      };
      body.needsUpdate = true;
      sceneChanged = true;
      if (!racing) draw(1);
    }).catch(() => {
      if (group.parent && !racing) status("Decal could not load.");
    });
  }
  function kart(color, stage = 1, driverId = "Rad", decal = "None") {
    const group = new T.Group();
    group.userData.stage = stage;
    group.userData.driverId = driverId;
    group.userData.color = color;
    group.userData.decal = decal;
    const body = course.bodies?.[stage - 1] ?? course.body;
    for (const { geo, name } of parts(body)) {
      const tint = name.includes("window") ? 0x365266 : name.includes("body") ? color : 0xa79582;
      const bodyMaterial = material(tint, name);
      group.add(new T.Mesh(geo, bodyMaterial));
      if (name === "car/body" && course.decals?.[decal]) {
        applyDecal(group, bodyMaterial, course.decals[decal]);
      }
    }
    function seatDriver(model) {
      sceneChanged = true;
      for (const { geo, name } of parts(model)) {
        const driver = new T.Mesh(geo, material(0xffffff, name));
        if (name in driverOpacity) {
          driver.material.opacity = driverOpacity[name];
          driver.material.transparent = true;
          driver.material.depthWrite = false;
        }
        driver.position.fromArray(course.driver.offset);
        if (group.userData.ghost) ghostMaterial(driver.material, true);
        group.add(driver);
      }
    }
    if (course.driver && driverId === "Rad") seatDriver(course.driver.model);
    else if (course.driver) {
      if (!driverModels.has(driverId)) {
        driverModels.set(driverId, loadDriver(driverId).catch(error => {
          driverModels.delete(driverId);
          throw error;
        }));
      }
      driverModels.get(driverId).then(model => {
        if (!group.parent) return;
        seatDriver(model);
        if (!racing) draw(1);
      }).catch(() => {
        if (!group.parent) return;
        seatDriver(course.driver.model);
        if (!racing) draw(1);
        status("Driver could not load. Showing Rez.");
      });
    }
    group.userData.wheels = axles.map(axle => {
      const meshes = parts(axle.model).map(({ geo, name }) => {
        const wheels = new T.InstancedMesh(geo, material(0x333637, name), axle.corners.length);
        wheels.instanceMatrix.setUsage(T.DynamicDrawUsage);
        wheels.userData.sharpMap = wheels.material.map;
        group.add(wheels);
        return wheels;
      });
      return {axle, meshes};
    });
    animateWheels(group, 0, 0, 0);
    scene.add(group);
    return group;
  }
  const markerMesh = new T.InstancedMesh(
    new T.OctahedronGeometry(1.2),
    new T.MeshBasicMaterial(),
    (course.pickups ?? []).length,
  );
  scene.add(markerMesh);
  const boostColor = new T.Color(0xffc236), oilColor = new T.Color(0xb789ff);
  let markerLap = -1;
  function refreshMarkers(lap) {
    sceneChanged = true;
    let count = 0;
    for (const [index, [d, l]] of (course.pickups ?? []).entries()) {
      if (collected.has(lap + ":" + index)) continue;
      const p = sample(d, l);
      markerMesh.setColorAt(count, oilMode && index % 2 ? oilColor : boostColor);
      markerMesh.setMatrixAt(
        count++,
        new T.Matrix4().makeTranslation(p.x, p.y, p.z + 1.55),
      );
    }
    markerMesh.count = count;
    markerMesh.instanceMatrix.needsUpdate = true;
    if (markerMesh.instanceColor) markerMesh.instanceColor.needsUpdate = true;
    markerMesh.computeBoundingSphere();
    markerLap = lap;
  }
  const slicks = new Map();
  let slickMaterial;
  function addSlick(id, along, across) {
    if (!slickMaterial) slickMaterial = new T.MeshBasicMaterial({
      map: loader.load(base + "oil.webp", () => { sceneChanged = true; }), transparent: true, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -2, side: T.DoubleSide,
    });
    const points = [];
    for (const forward of [-0.5, 0.5]) {
      for (const side of [-0.5, 0.5]) {
        const p = sample(along + forward * course.oil.length, across + side * course.oil.width);
        points.push(p.x, p.y, p.z + 0.08);
      }
    }
    const geo = new T.BufferGeometry();
    geo.setAttribute("position", new T.Float32BufferAttribute(points, 3));
    geo.setAttribute("uv", new T.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 1, 1], 2));
    geo.setIndex([0, 2, 1, 1, 2, 3]);
    const decal = new T.Mesh(geo, slickMaterial);
    sceneChanged = true;
    scene.add(decal);
    slicks.set(id, decal);
  }
  function removeSlick(id) {
    const decal = slicks.get(id);
    if (!decal) return;
    sceneChanged = true;
    scene.remove(decal);
    decal.geometry.dispose();
    slicks.delete(id);
  }
  function clearSlicks() {
    for (const id of slicks.keys()) removeSlick(id);
  }
  const discoBalls = new Map();
  let discoGeometry;
  const discoMaterial = new T.MeshPhongMaterial({color: 0xc8abff, shininess: 95, flatShading: true});
  function launchDisco(id, origin) {
    const group = new T.Group();
    group.name = "CharacterAbility/Disco";
    const shot = { group, origin, start: performance.now() };
    discoBalls.set(id, shot);
    scene.add(group);
    discoGeometry ??= fetch(base + "disco-ball.json").then(async response => {
      if (!response.ok) throw Error("Disco ball unavailable");
      course.models["CharacterAbility/Disco"] = await response.json();
      return parts("CharacterAbility/Disco");
    }).catch(error => { discoGeometry = null; throw error; });
    discoGeometry.then(parts => {
      if (group.parent) for (const { geo } of parts) group.add(new T.Mesh(geo, discoMaterial));
    }).catch(() => {
      if (group.parent) status("Disco ball model could not load.");
    });
  }
  function updateDiscoBalls(now) {
    for (const [id, shot] of discoBalls) {
      const age = (now - shot.start) / 1000;
      if (age >= discoConfig.lifetime) {
        scene.remove(shot.group);
        discoBalls.delete(id);
      } else {
        const p = sample(shot.origin + age * discoConfig.speed);
        shot.group.position.set(p.x, p.y, p.z + discoConfig.height);
        shot.group.rotation.z = age * Math.PI;
      }
      sceneChanged = true;
    }
  }
  function clearDiscoBalls() {
    for (const { group } of discoBalls.values()) scene.remove(group);
    if (discoBalls.size) sceneChanged = true;
    discoBalls.clear();
  }
  function removeKart(group) {
    sceneChanged = true;
    scene.remove(group);
    for (const part of group.children) {
      if (part.isInstancedMesh) part.dispose();
      part.material.dispose();
    }
  }
  let local = kart(colors[0]);
  function pose(model, d, offset, yaw, contact, bodyHeight, dt) {
    const p = sample(d, offset);
    model.position.set(p.x, p.y, (bodyHeight ?? contact.height) + 0.12);
    p.angle += yaw;
    const blend = 1 - Math.exp(-12 * dt);
    model.rotation.set(
      model.rotation.x + blend * (contact.pitch - model.rotation.x),
      model.rotation.y + blend * (contact.roll - model.rotation.y),
      p.angle - Math.PI / 2, "ZXY",
    );
    return p;
  }
  function trackTransform(object) {
    object.updateMatrix();
    const previous = object.userData.renderedMatrix;
    // Interpolation can oscillate in the last few bits after a kart has settled.
    if (previous && object.matrix.elements.every((value, i) => Math.abs(value - previous.elements[i]) < 1e-7)) return;
    if (previous) previous.copy(object.matrix);
    else object.userData.renderedMatrix = object.matrix.clone();
    sceneChanged = true;
  }
  const target = new T.Vector3();
  const focus = new T.Vector3();
  const cameraLag = new T.Vector3();
  const pitch = T.MathUtils.degToRad(framing.pitch);
  let cameraDistance = framing.distance;
  function setCameraDistance(mode) {
    const distance = framing.distance * (mode === "wide" ? 2 : 1);
    if (cameraDistance === distance) return;
    cameraDistance = distance;
    cameraReady = false;
    draw(1);
  }
  let cameraReady = false, previousRearView = false;
  let renderedLastFrame = false;
  function draw(dt, frameInterval) {
    if (document.hidden) {
      sceneChanged = true;
      renderedLastFrame = false;
      return;
    }
    updateDiscoBalls(performance.now());
    markerMesh.visible = racing && pickupMode;
    const lap = Math.floor(distance / length);
    if (markerMesh.visible && markerLap !== lap) refreshMarkers(lap);
    if (!racing) contacts(distance, lateral, direction, localContact);
    const p = pose(
      local,
      distance,
      lateral,
      direction,
      localContact, racing ? height : undefined, dt,
    );
    animateWheels(local, distance, racing ? steerInput() : 0, racing ? speed : 0);
    for (const remote of remotes.values()) {
      const k = 1 - Math.exp(-15 * dt);
      remote.d += (remote.targetD - remote.d) * k;
      remote.l += (remote.targetL - remote.l) * k;
      remote.yaw += (remote.targetYaw - remote.yaw) * k;
      contacts(remote.d, remote.l, remote.yaw, remote.contact);
      remote.lift += (remote.targetLift - remote.lift) * k;
      animateWheels(remote.model, remote.d, racing ? remote.steer : 0, racing ? remote.reportedSpeed : 0);
      pose(remote.model, remote.d, remote.l, remote.yaw, remote.contact, remote.contact.height + remote.lift, dt);
    }
    focus.fromArray(framing.localOffset).applyQuaternion(local.quaternion).add(local.position);
    focus.z += framing.worldHeight;
    const rearView = racing && pressed("LookBack");
    const followDistance = cameraDistance * Math.cos(pitch) * (rearView ? -1 : 1);
    target.set(
      focus.x - followDistance * Math.cos(p.angle),
      focus.y - followDistance * Math.sin(p.angle),
      focus.z - cameraDistance * Math.sin(pitch),
    );
    if (cameraReady && previousRearView === rearView) {
      cameraLag.subVectors(camera.position, target).multiplyScalar(Math.exp(-12 * dt));
      camera.position.copy(target).add(cameraLag.clampLength(0, framing.lagDistance));
    } else {
      camera.position.copy(target);
    }
    cameraReady = true;
    previousRearView = rearView;
    camera.lookAt(focus);
    trackTransform(camera);
    trackTransform(local);
    for (const remote of remotes.values()) trackTransform(remote.model);
    if (!sceneChanged && racing) {
      renderedLastFrame = false;
      return;
    }
    if (renderedLastFrame && frameInterval !== undefined) adaptResolution(frameInterval);
    positionSky();
    cullScenery();
    renderer.render(scene, camera);
    renderedLastFrame = true;
    sceneChanged = false;
  }
  const renderScales = [1, 0.8, 0.65, 0.5];
  let quality = 0, sampleMs = 0, sampleFrames = 0, fastWindows = 0;
  function sizeBuffer() {
    sceneChanged = true;
    const ratio = Math.min(devicePixelRatio, 1.5, Math.sqrt(921600 / (innerWidth * innerHeight)));
    renderer.setDrawingBufferSize(innerWidth, innerHeight, ratio * renderScales[quality]);
  }
  function adaptResolution(interval) {
    if (document.hidden || interval >= 1000) {
      sampleMs = sampleFrames = fastWindows = 0;
      return;
    }
    sampleMs += interval;
    sampleFrames++;
    if (sampleMs < 2000) return;
    const mean = sampleMs / sampleFrames;
    sampleMs = sampleFrames = 0;
    fastWindows = mean < 35 ? fastWindows + 1 : 0;
    const previous = quality;
    if (mean > 42 && quality < renderScales.length - 1) quality++;
    else if (fastWindows >= 4 && quality > 0) {
      quality--;
      fastWindows = 0;
    }
    if (quality !== previous) sizeBuffer();
  }
  function resize() {
    sizeBuffer();
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    draw(1);
  }
  $("view").addEventListener("webglcontextrestored", resize);
  addEventListener("resize", resize);
  resize();
  mem.setUint32(512 + 0x128, 896, true);
  const { gears, headroomRpm } = course.handling;
  if (!engine.tireAcceleration || !course.handling.longFriction || !engine.steeringYawRate || !course.handling.steering || !course.handling.horsepower)
    throw Error("Rebuild the host’s course files and engine.wasm with course_assets.py.");
  const transmissionState = 48, ratios = 64;
  let maxSpeed, peakTorque, idleRpm, redline;
  function configureEngine(tune) {
    mem.setFloat32(900, tune.maxSpeedMph, true);
    bits.setInt32(0, engine.getMaxForwardSpeed(512), true);
    maxSpeed = bits.getFloat32(0, true);
    idleRpm = tune.idleRpm;
    redline = tune.redline;
    peakTorque = engine.configureForwardDrive(ratios, gears, maxSpeed, redline, tune.horsepower);
    mem.setUint32(transmissionState, 0, true);
    mem.setFloat32(transmissionState + 4, idleRpm, true);
  }
  configureEngine(course.handling);
  function selectKart(color, stage, driverId = "Rad", decal = "None") {
    if (local.userData.stage === stage && local.userData.color === color && local.userData.driverId === driverId && local.userData.decal === decal) return;
    removeKart(local);
    local = kart(color, stage, driverId, decal);
    if (!racing) draw(1);
  }
  const stiffness = 4 * course.handling.spring / course.handling.mass;
  const damping = 4 * course.handling.damping / course.handling.mass;
  return {
    draw, setCameraDistance, launchDisco, clearDiscoBalls,
    sample,
    kart,
    length,
    removeKart,
    selectKart,
    setGhost(id, active) {
      const model = id === socket.id ? local : remotes.get(id)?.model;
      if (!model) return;
      sceneChanged = true;
      model.userData.ghost = active;
      for (const part of model.children) ghostMaterial(part.material, active);
    },
    get maxSpeed() { return maxSpeed; },
    configureEngine,
    steeringYawRate(speed, side, airborne, oilSeconds, danceSeconds) {
      const tune = course.handling.steering;
      const oily = !airborne && oilSeconds > 0;
      const oil = course.oil;
      const phase = oily ? (oil.duration - oilSeconds) * 2 * Math.PI / oil.interval : 0;
      const dancing = !airborne && danceSeconds > 0;
      const factor = steeringFactor * (oily ? oil.steering : 1) * (dancing ? discoConfig.steering : 1);
      let error = oily ? oil.error * Math.sin(phase) : 0;
      if (dancing) error += discoConfig.error * Math.sin((discoConfig.duration - danceSeconds) * 2 * Math.PI / discoConfig.interval);
      return engine.steeringYawRate(speed, side, !airborne, tune.lowSpeed, tune.highSpeed,
        tune.lowRate, tune.highRate, tune.airRate, factor, error);
    },
    driveForce(speed, limit) {
      return engine.forwardDriveForce(transmissionState, ratios, gears, speed, idleRpm, redline, headroomRpm, peakTorque, limit);
    },
    engineRevs() {
      return mem.getFloat32(transmissionState + 4, true) / redline;
    },
    groundAt, contacts,
    tireAcceleration: engine.tireAcceleration,
    stepVertical(oldGround, ground, dt) {
      engine.stepGroundSupport(height, verticalSpeed, oldGround, ground, stiffness, damping, dt, 32);
      height = mem.getFloat32(32, true);
      verticalSpeed = mem.getFloat32(36, true);
      normalAccel = mem.getFloat32(40, true);
      airborne = height - ground > 9.81 / stiffness;
    },
    dragForce(speed) {
      mem.setFloat32(16, 0, true);
      mem.setFloat32(20, 0, true);
      mem.setFloat32(24, 0, true);
      engine.applyChassisDrag(speed, 0, 0, course.handling.dragCoefficient, airborne ? 0 : 4, 16);
      return mem.getFloat32(16, true);
    },
    boost: course.boost,
    oil: course.oil, addSlick, removeSlick, clearSlicks,
    refreshMarkers,
    lineMap: createLineMap($("line-map"), course.lineMap, base),
    handling: course.handling,
    abilitySounds: course.abilitySounds ?? {},
    playlist: course.playlist ?? [],
  };
}

function steerInput() {
  return (Number(pressed("ArrowLeft")) - Number(pressed("ArrowRight"))) || gamepad.state.steer;
}

function drive(dt, stepTime) {
  if (startSequence?.launch(stepTime)) {
    const impulse = game.maxSpeed * startSettings.amount;
    speed += impulse;
    verticalSpeed += impulse * Math.tan(startSettings.angle * Math.PI / 180);
    launchUntil = stepTime + startSettings.duration * 1000;
  }
  const side = steerInput();
  const remainingOil = (oilyUntil - stepTime) / 1000;
  const road = game.sample(distance);
  const config = game.handling;
  groundType = game.groundAt(distance, lateral, road.width);
  const friction = airborne ? 0 : localContact.friction * tractionFactor;
  const offRoad = Math.abs(lateral) > road.width * 0.9;
  const boosting = stepTime < boostUntil;
  const extra = boosting ? game.boost.Speed * 0.44704 : 0;
  const limit = (game.maxSpeed + extra) * (offRoad ? 0.65 : 1);
  const driveAcceleration = game.driveForce(speed, game.maxSpeed + extra) / config.mass;
  const throttle = throttleInput();
  const brake = pressed("ArrowDown") ? 1 : gamepad.state.brake;
  const driveDemand = boosting ? driveAcceleration * game.boost.Power : throttle * driveAcceleration;
  const brakeDemand = brake * config.brakeForce / config.mass;
  const coast = !boosting && !throttle && !brake ? 1.8 : 0;
  const tireAccel = game.tireAcceleration(driveDemand - brakeDemand - coast,
    airborne ? 0 : normalAccel, friction, config.longFriction);
  const gravityAlongRoad = airborne ? 0 : -9.81 * Math.sin(localContact.pitch);
  speed = Math.max(0, speed + (tireAccel + gravityAlongRoad + game.dragForce(speed) / config.mass) * dt);
  if (speed > limit) speed = Math.max(limit, speed - 12 * dt);

  direction += game.steeringYawRate(speed, side, airborne, remainingOil, (discoUntil - stepTime) / 1000) * dt;
  // Surface friction controls how quickly the tires follow the chassis heading.
  travel +=
    (direction - travel) *
    (1 - Math.exp(-friction * (offRoad ? 7 : 13) * dt));
  distance += speed * Math.cos(travel) * dt;
  lateral += speed * Math.sin(travel) * dt;
  const next = game.sample(distance, lateral);
  const curve = Math.atan2(
    Math.sin(next.angle - road.angle),
    Math.cos(next.angle - road.angle),
  );
  direction = Math.max(-1.3, Math.min(1.3, direction - curve));
  travel = Math.max(-1.3, Math.min(1.3, travel - curve));
  const edge = next.width + 1;
  if (Math.abs(lateral) >= edge && Math.sign(lateral) === Math.sign(travel)) {
    lateral = Math.sign(lateral) * edge;
    speed *= Math.exp(-1.6 * Math.abs(Math.sin(travel)) * dt);
    direction *= Math.exp(-5 * dt);
    travel *= Math.exp(-7 * dt);
  }
  const previousGround = localContact.height;
  game.contacts(distance, lateral, direction, localContact);
  game.stepVertical(previousGround, localContact.height, dt);
}
function showStanding(now) {
  let place = 1 + results.size;
  let field = place;
  for (const [id, rival] of remotes) {
    if (results.has(id)) continue;
    field++;
    const age = Math.max(0, Math.min(0.15, (now - rival.reportedAt) / 1000));
    const gap = rival.targetD + rival.reportedSpeed * age - distance;
    if (gap > 1 || (Math.abs(gap) <= 1 && rival.slot < slot)) place++;
  }
  const label = "Place " + place + "/" + field;
  if ($("standing").textContent !== label) $("standing").textContent = label;
}
function advancePhysics(now) {
  if (!racing || now <= last) return;
  const elapsed = Math.max(0, now - Math.max(last, goAt));
  last = now;
  if (document.hidden || distance >= laps * game.length) return;
  // Bound catch-up work after a stall while preserving fixed steps on slow devices.
  accumulator += Math.min(elapsed, 500) / 1000;
  const dt = 1 / 60;
  while (accumulator >= dt && distance < laps * game.length) {
    accumulator -= dt;
    drive(dt, now - accumulator * 1000);
  }
}
function tick(now) {
  if (!racing) return;
  for (const [id, end] of ghostEnds) {
    if (now >= end) {
      game.setGhost(id, false);
      ghostEnds.delete(id);
    }
  }
  if (!$("ghost").hidden && $("ghost").disabled && now >= goAt) $("ghost").disabled = false;
  advancePhysics(now);
  if (document.hasFocus()) gamepad.poll();
  if (startSequence) {
    updateStartInput(now);
    const light = $("start-light");
    const label = startSequence.label(now);
    if (label !== light.textContent) {
      light.textContent = label;
      light.hidden = !label;
    }
    if (now >= goAt + 1000) startSequence = null;
  }
  if (now >= goAt && distance < laps * game.length) {
    if (now - lastSend >= 100) {
      motor.update(speed, game.engineRevs(), pressed("ArrowUp") || gamepad.state.throttle > 0 || now < boostUntil);
      const position = [
        Math.round(distance * 100) / 100,
        Math.round(lateral * 100) / 100,
        Math.round(direction * 1000) / 1000,
      ];
      const steer = Math.round(steerInput() * 100) / 100;
      if (airborne || steer) position.push(airborne ? Math.round((height - localContact.height) * 100) / 100 : 0);
      if (steer) position.push(steer);
      const changed = !lastPosition || position.length !== lastPosition.length ||
        position.some((value, index) => value !== lastPosition[index]);
      if (changed || now - lastBroadcast >= 1000) {
        socket.volatile.emit("race:position", position);
        lastPosition = position;
        lastBroadcast = now;
      }
      lastSend = now;
    }
  }
  if (distance >= laps * game.length && !results.has(socket.id) && now >= nextFinishReport) {
    $("hud").textContent = "Crossed the finish line";
    socket.emit("race:finish", Math.round(laps * game.length * 100) / 100);
    nextFinishReport = now + 750;
  }
  if (distance < laps * game.length) {
    const hud = $("hud");
    const label =
      now < goAt
        ? (startSettings ? "Starting grid" : "Starting in " + Math.ceil((goAt - now) / 1000))
        : "Lap " +
          (1 + Math.floor(distance / game.length)) +
          "/" +
          laps +
          " · " +
          Math.round(speed * 3.6) +
          " km/h" +
          (airborne ? " · Airborne" : groundType ? " · " + groundType.name : "") +
          (now < launchUntil ? " · Boost start" : "") +
          (now < boostUntil ? " · Boost" : "") +
          (now < discoUntil ? " · Dance Fever" : "") +
          (now < oilyUntil ? " · Oily tires" : "") +
          (ghostEnds.has(socket.id) ? " · Ghost Ride" : "") +
          (now < zorpNoticeUntil ? " · " + zorpNotice : "");
    if (hud.textContent !== label) hud.textContent = label;
  }
  if (now - lastMapUpdate >= 100) {
    game.lineMap?.update(socket.id, distance, game.length, laps, remotes);
    lastMapUpdate = now;
  }
  if (now >= nextDraw - 0.5) {
    if (!results.has(socket.id)) showStanding(now);
    const interval = now - lastDraw;
    game.draw(Math.min(0.1, interval / 1000), interval);
    lastDraw = now;
    nextDraw += 1000 / 30;
    if (nextDraw <= now) nextDraw = now + 1000 / 30;
  }
  frame = requestAnimationFrame(tick);
}
function clearGhosts() {
  for (const id of ghostEnds.keys()) game.setGhost(id, false);
  ghostEnds.clear();
  $("ghost").hidden = true;
}
function stop() {
  startSequence = null;
  $("start-light").hidden = true;
  $("start-light").textContent = "";
  game.lineMap?.stop();
  clearGhosts();
  $("standing").hidden = true;
  $("boost").hidden = true;
  heldItem = null;
  boostUntil = 0;
  oilyUntil = 0;
  game.clearSlicks();
  game.clearDiscoBalls();
  discoUntil = 0;
  stopMusic();
  motor.stop();
  $("engine-sound").hidden = true;
  $("music").hidden = true;
  racing = false;
  cancelAnimationFrame(frame);
  releaseControls();
  $("touch").hidden = true;
}
function selectedPaint() {
  const value = $("paint")?.value;
  return value ? Number(value) : null;
}
function updateRoom(room) {
  const drivers = [
    { id: room.hostId, slot: 1, name: room.hostName, body: room.hostBody ?? 1, paint: room.hostPaint, decal: room.hostDecal, driver: room.hostDriver },
    ...room.players,
  ];
  for (const [id, r] of remotes)
    if (!drivers.some((p) => p.id === id)) {
      game.removeKart(r.model);
      remotes.delete(id);
      game.lineMap?.remove(id);
      racerNames.delete(id);
    }
  for (const p of drivers) {
    racerNames.set(p.id, p.name);
    if (p.id === socket.id) {
      slot = p.slot;
      selectedDriver = p.driver;
      if (!room.racing && !results.size) lateral = (slot - 2.5) * 1.9;
      game.selectKart(p.paint ?? colors[slot - 1], p.body ?? 1, p.driver, p.decal);
      continue;
    }
    if (!remotes.has(p.id))
      remotes.set(p.id, {
        contact: {},
        lift: 0, targetLift: 0,
        model: game.kart(p.paint ?? colors[p.slot - 1], p.body ?? 1, p.driver, p.decal),
        d: 0,
        l: (p.slot - 2.5) * 1.9,
        targetD: 0, reportedAt: 0, reportedSpeed: 0,
        targetL: (p.slot - 2.5) * 1.9,
        steer: 0, yaw: 0,
        targetYaw: 0,
        slot: p.slot,
      });
  }
  if (!room.racing && racing) {
    stop();
    $("panel").hidden = false;
  }
  if (!room.racing) {
    game.draw(1);
    const board = $("finish-times");
    board.hidden = !room.results?.length;
    if (!board.hidden) {
      const standings = room.results.map(({ name, elapsedMs }) => {
        const minutes = Math.floor(elapsedMs / 60000);
        const seconds = ((elapsedMs % 60000) / 1000).toFixed(3).padStart(6, "0");
        const row = document.createElement("li");
        row.textContent = name + " (" + minutes + ":" + seconds + ")";
        return row;
      });
      board.replaceChildren(...standings);
      $("start").textContent = "Race again";
    }
    status(drivers.map((p) => p.name).join(" · "));
  }
  $("start").hidden = !host || !joined || room.racing;
}
function connect() {
  $("join").disabled = true;
  socket = io({ reconnection: false });
  let joinedAt, clockOffset;
  socket.on("connect", () => {
    const data = {
      roomCode,
      course: document.body.dataset.course,
      vehicle: document.body.dataset.vehicle ?? "Buggy",
      browser: true,
      telezorp: true, danceFever: true, startLights: true,
      body: Number($("body").value),
      paint: selectedPaint(),
      decal: $("decal")?.value,
      driver: $("driver")?.value ?? "Rad",
      name: $("name").value.trim(),
    };
    if (host)
      Object.assign(data, {
        handlingStage: Number($("handling-stage")?.value ?? 0),
        engineStage: Number($("engine-stage")?.value ?? 0),
        boosts: $("boosts").checked,
        oil: $("oil").checked,
        remoteLimit: Number($("seats").value),
        listed: $("listed").checked,
        laps: Number($("laps").value),
      });
    joinedAt = performance.now();
    socket.emit(host ? "host:join" : "player:join", data);
  });
  function accepted(data) {
    if (!data.room) return;
    clockOffset = (joinedAt + performance.now()) / 2 - data.serverClock;
    joined = true;
    $("join").hidden = true;
    invite = new URL(data.invitePath || data.playUrl || location.pathname, location.origin).href;
    $("invite").hidden = false;
    document
      .querySelectorAll("#panel label")
      .forEach((el) => (el.hidden = true));
    updateRoom(data.room);
  }
  socket.on("host:joined", accepted);
  socket.on("player:joined", accepted);
  socket.on("room:state", updateRoom);
  socket.on("race:go", (data) => {
    results.clear();
    nextFinishReport = 0;
    $("standing").hidden = false;
    collected.clear();
    heldItem = null;
    boostUntil = 0;
    clearGhosts();
    ghostConfig = data.ghost;
    discoConfig = data.disco;
    discoUntil = 0;
    game.clearDiscoBalls();
    zorpNoticeUntil = 0;
    const canZorp = data.telezorp && selectedDriver === "Alien";
    const canDance = discoConfig && selectedDriver === "Disco";
    $("ghost").textContent = canDance ? discoConfig.name + " (Q)" : canZorp ? "TeleZorp (Q)" : "Ghost Ride (Q)";
    $("ghost").hidden = !canDance && !canZorp && !(ghostConfig && selectedDriver === "Skeleton");
    $("ghost").disabled = true;
    pickupMode = !!data.boosts;
    oilMode = !!data.oil;
    oilyUntil = 0;
    game.clearSlicks();
    $("boost").hidden = true;
    game.refreshMarkers(0);
    $("music").hidden = !game.playlist.length;
    $("engine-sound").hidden = !window.AudioContext;
    laps = data.laps;
    distance = 0;
    speed = 0;
    steeringFactor = data.handling?.steeringFactor ?? 1;
    tractionFactor = data.handling?.tractionFactor ?? 1;
    game.configureEngine(data.engine ?? game.handling);
    normalAccel = 9.81;
    direction = travel = verticalSpeed = 0;
    airborne = false;
    lateral = (slot - 2.5) * 1.9;
    height = game.contacts(0, lateral, 0, localContact).height;
    groundType = null;
    for (const r of remotes.values()) {
      r.steer = r.reportedAt = r.reportedSpeed = 0;
      r.d = r.targetD = r.yaw = r.targetYaw = r.lift = r.targetLift = 0;
      r.l = r.targetL = (r.slot - 2.5) * 1.9;
    }
    const marker = (id, driver, seat) => ({
      id, driver, local: id === socket.id, name: racerNames.get(id),
      color: "#" + colors[seat - 1].toString(16).padStart(6, "0"),
    });
    game.lineMap?.start([
      marker(socket.id, selectedDriver, slot),
      ...Array.from(remotes, ([id, rival]) => marker(id, rival.model.userData.driverId, rival.slot)),
    ]);
    lastMapUpdate = 0;
    $("panel").hidden = true;
    $("touch").hidden = !matchMedia("(pointer:coarse)").matches;
    last = performance.now();
    lastDraw = nextDraw = last;
    startSettings = data.startLights;
    goAt = last + (startSettings?.go ?? 2) * 1000;
    if (startSettings && Number.isFinite(clockOffset)) goAt = Math.min(goAt, data.goClock + clockOffset);
    launchUntil = 0;
    lastPosition = null;
    accumulator = 0;
    gamepad.clear();
    gamepad.discover();
    startSequence = startSettings ? raceStart(startSettings, goAt, throttleInput() > 0.5) : null;
    racing = true;
    if (!document.hidden) frame = requestAnimationFrame(tick);
  });
  socket.on("race:pickup", ([id, lap, index, item = "boost"]) => {
    collected.add(lap + ":" + index);
    game.refreshMarkers(Math.floor(distance / game.length));
    if (id === socket.id) {
      heldItem = item;
      $("boost").textContent = item === "oil" ? "Drop oil (E)" : "Boost (E)";
      $("boost").hidden = false;
    }
  });
  socket.on("race:boost", ([id, seconds]) => {
    if (id === socket.id) {
      heldItem = null;
      $("boost").hidden = true;
      advancePhysics(performance.now());
      boostUntil = performance.now() + seconds * 1000;
      speed += game.boost.Speed * 0.44704 * game.boost.InstantRatio;
    }
  });
  socket.on("race:oil-drop", ([owner, id, along, across]) => {
    game.addSlick(id, along, across);
    if (owner === socket.id) {
      heldItem = null;
      $("boost").hidden = true;
    }
  });
  function showZorp(text, seconds = 2) {
    zorpNotice = text;
    zorpNoticeUntil = performance.now() + seconds * 1000;
  }
  socket.on("race:disco", ([id, origin]) => {
    if (!racing || !discoConfig) return;
    game.launchDisco(id, origin);
    if (id === socket.id) $("ghost").hidden = true;
  });
  socket.on("race:disco-hit", id => {
    if (racing && discoConfig && id === socket.id) {
      const now = performance.now();
      advancePhysics(now);
      discoUntil = now + discoConfig.duration * 1000;
      motor.playEffect(game.abilitySounds.discoHit);
    }
  });
  socket.on("race:zorp-lock", ([source, target]) => {
    if (source === socket.id) {
      $("ghost").hidden = true;
      motor.playEffect(game.abilitySounds.zorpLock);
      showZorp("Locking onto " + racerNames.get(target));
    } else if (target === socket.id) showZorp("TeleZorp locked on");
  });
  socket.on("race:zorp-missed", () => {
    $("ghost").hidden = true;
    motor.playEffect(game.abilitySounds.zorpMiss);
    showZorp("TeleZorp missed");
  });
  socket.on("race:zorp-swap", ([token, moves]) => {
    if (!racing) return;
    for (const [id, along, lane, yaw] of moves) {
      if (id === socket.id) {
        last = performance.now();
        accumulator = 0;
        distance = along;
        lateral = lane;
        direction = travel = yaw;
        height = game.contacts(distance, lateral, direction, localContact).height;
        normalAccel = 9.81;
        verticalSpeed = 0;
        airborne = false;
        lastPosition = null;
        socket.emit("race:zorp-ready", token);
        motor.playEffect(game.abilitySounds.zorpSuccess);
        showZorp("TeleZorp");
      } else {
        const rival = remotes.get(id);
        if (!rival) continue;
        rival.d = rival.targetD = along;
        rival.l = rival.targetL = lane;
        rival.yaw = rival.targetYaw = yaw;
        rival.lift = rival.targetLift = rival.reportedSpeed = rival.reportedAt = 0;
      }
    }
  });
  socket.on("race:ghost", (id) => {
    if (!racing || !ghostConfig) return;
    ghostEnds.set(id, performance.now() + 1000 * ghostConfig.duration);
    game.setGhost(id, true);
    if (id === socket.id) {
      advancePhysics(performance.now());
      oilyUntil = 0;
      motor.playEffect(game.abilitySounds.ghost);
      $("ghost").hidden = true;
    }
  });
  socket.on("race:oil-hit", ([driver, id, seconds]) => {
    game.removeSlick(id);
    if (driver === socket.id) {
      advancePhysics(performance.now());
      oilyUntil = performance.now() + seconds * 1000;
    }
  });
  socket.on("race:position", ([id, d, l, yaw = 0, lift = 0, steer = 0]) => {
    const r = remotes.get(id);
    if (r) {
      const now = performance.now();
      const seconds = (now - r.reportedAt) / 1000;
      const topSpeed = game.maxSpeed + game.boost.Speed * 0.44704;
      r.reportedSpeed = r.reportedAt && seconds > 0 ? Math.max(0, Math.min(topSpeed, (d - r.targetD) / seconds)) : 0;
      r.reportedAt = now;
      r.targetD = d;
      r.targetL = l;
      r.steer = steer;
      r.targetYaw = yaw;
      r.targetLift = lift;
    }
  });
  socket.on("race:finish", ([id, place]) => {
    results.add(id);
    if (id === socket.id) $("ghost").hidden = true;
    const rival = remotes.get(id);
    if (rival) {
      rival.targetD = laps * game.length;
      rival.steer = rival.reportedSpeed = 0;
      rival.targetLift = 0;
    }
    if (id === socket.id) {
      $("boost").hidden = true;
      motor.stop();
      $("engine-sound").hidden = true;
      $("standing").hidden = true;
      $("hud").textContent = "Finished · place " + place;
    }
  });
  for (const ev of ["error:message", "join:rejected", "connect_error"])
    socket.on(ev, (e) => {
      socket.disconnect();
      message(e);
    });
  socket.on("host:left", () => {
    socket.disconnect();
    message("The host closed this room.");
  });
  socket.on("disconnect", () => {
    stop();
    joined = false;
    $("start").hidden = true;
    $("invite").hidden = true;
    $("invite-field").hidden = true;
    $("join").hidden = false;
    $("join").disabled = false;
    message("Disconnected. Rejoin to race.");
  });
}
if (host) $("boosts").onchange = () => { $("oil").disabled = !$("boosts").checked; };
for (const field of host ? [$("course"), $("vehicle")].filter(Boolean) : [])
  field.onchange = (event) => {
    const url = new URL(location.href);
    url.searchParams.set(field.id, event.target.value);
    location.assign(url);
  };
function activateItem() {
  if (racing && heldItem && distance < laps * game.length)
    socket.emit("race:use");
}
$("ghost").onclick = () => {
  if (racing && !$("ghost").hidden && performance.now() >= goAt && distance < laps * game.length)
    socket.emit({Alien: "race:zorp", Skeleton: "race:ghost", Disco: "race:disco"}[selectedDriver]);
};
$("boost").onclick = activateItem;
addEventListener("keydown", (e) => {
  if (!e.repeat && e.code === "KeyQ") $("ghost").click();
  if (racing && ["KeyE", "KeyZ", "Space"].includes(e.code)) {
    e.preventDefault();
    if (!e.repeat) activateItem();
  }
});
$("join").onclick = connect;
$("start").onclick = () => socket.emit("race:start");
$("invite").onclick = async () => {
  try {
    await navigator.clipboard.writeText(invite);
    status("Invite copied.");
  } catch {
    $("invite-field").hidden = false;
    const field = $("invite-url");
    field.value = invite;
    field.focus();
    field.select();
    status("Copy the selected link to invite a driver.");
  }
};
const aliases = {
  w: "ArrowUp",
  s: "ArrowDown",
  c: "LookBack",
  a: "ArrowLeft",
  d: "ArrowRight",
};
for (const ev of ["keydown", "keyup"])
  addEventListener(ev, (e) => {
    const k = aliases[e.key.toLowerCase()] || e.key;
    const sources = controls.get(k);
    if (racing && sources) {
      e.preventDefault();
      advancePhysics(performance.now());
      const source = e.code || e.key;
      if (ev === "keydown") sources.add(source);
      else sources.delete(source);
      updateStartInput(performance.now());
    }
  });
for (const button of document.querySelectorAll("[data-key]")) {
  const sources = controls.get(button.dataset.key);
  button.onpointerdown = (event) => {
    if (!racing) return;
    button.setPointerCapture(event.pointerId);
    advancePhysics(performance.now());
    sources.add(event.pointerId);
    updateStartInput(performance.now());
  };
  button.onlostpointercapture = (event) => {
    advancePhysics(performance.now());
    sources.delete(event.pointerId);
    updateStartInput(performance.now());
  };
}
addEventListener("blur", releaseControls);
document.addEventListener("visibilitychange", () => {
  cancelAnimationFrame(frame);
  if (document.hidden) {
    releaseControls();
  } else if (racing) {
    last = nextDraw = performance.now();
    frame = requestAnimationFrame(tick);
  } else {
    game?.draw(1);
  }
});
const garageFields = ["driver", "body", "paint", "decal", "camera-distance"].map($).filter(Boolean);
function previewGarage() {
  if (!game) return;
  game.setCameraDistance($("camera-distance")?.value);
  game.selectKart(selectedPaint() ?? colors[0], Number($("body").value), $("driver")?.value, $("decal")?.value);
}
for (const field of garageFields) {
  const key = "bbr.garage." + field.id;
  try {
    const value = localStorage.getItem(key);
    if (Array.from(field.options).some(option => option.value === value)) field.value = value;
  } catch {
    // Garage choices still work when the browser blocks local storage.
  }
  field.onchange = () => {
    try {
      localStorage.setItem(key, field.value);
    } catch {
      // A full or read-only store must not interrupt the preview.
    }
    previewGarage();
  };
}
loadGame()
  .then((g) => {
    game = g;
    previewGarage();
    $("join").disabled = false;
    $("hud").textContent = "Ready";
    status("Circuit ready.");
  })
  .catch(message);
