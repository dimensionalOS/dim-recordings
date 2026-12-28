// Recording inspector for dimos-spatial-preview-v2 (built by `dimos data upload`):
// LiDAR map + the scan at the current time, the robot moving along its odometry,
// and the camera frame from the same moment. console.js hands over v2 previews
// with a `dimos:inspect` event; v1 demo previews stay on its Canvas viewer.
// A page that carries its own preview (a clip saved as one file by the Recordings
// app) sends the same event with `preview.doc` instead of `preview.url`.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { Line2 } from "three/addons/lines/Line2.js";
import { LineGeometry } from "three/addons/lines/LineGeometry.js";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { toCreasedNormals } from "three/addons/utils/BufferGeometryUtils.js";

const $ = (s) => document.querySelector(s);
const pad = (n) => String(Math.floor(n)).padStart(2, "0");
const clock = (s) => `${pad(s / 60)}:${pad(s % 60)}`;
const MAX_BYTES = 6_000_000;

function unpack(b64, origin, scale) {
  const raw = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const q = new Int16Array(raw.buffer, 0, Math.floor(raw.byteLength / 2));
  const out = new Float32Array(q.length);
  for (let i = 0; i < q.length; i += 3) {
    out[i] = origin[0] + q[i] * scale;
    out[i + 1] = origin[1] + q[i + 1] * scale;
    out[i + 2] = origin[2] + q[i + 2] * scale;
  }
  return out;
}

// Height above the floor to colour: the recordings app's own ramp (dimos-react RAMPS.memworld: purple, blue, cyan,
// mint), so the floor, what stands on it and the walls differ at a glance. The floor's own thickness (FLOOR_BAND: a
// lidar's noise, a drifting pose) is all the first colour; from there the ramp runs to `top`, the height the map's
// points reach (a robot dog's lidar maps a metre up, a taller one a whole room). `lift` mixes white in: the scan of
// this moment glows. The colours go to the screen as written here (the cube shader does no colour-space conversion).
const HEIGHT_RAMP = [[0, "#6f15b3"], [1 / 3, "#1b54f8"], [2 / 3, "#1cd0f2"], [1, "#90f690"]];
const FLOOR_BAND = 0.12;
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);

function heightColors(pos, floor, top, lift = 0) {
  const stops = HEIGHT_RAMP.map(([at, hex]) => [at, rgb(hex)]);
  const c = new Float32Array(pos.length);
  for (let i = 0; i < pos.length; i += 3) {
    const t = Math.min(1, Math.max(0, (pos[i + 2] - floor - FLOOR_BAND) / (top - FLOOR_BAND)));
    let k = 1;
    while (k < stops.length - 1 && t > stops[k][0]) k++;
    const [a, low] = stops[k - 1], [b, high] = stops[k], f = (t - a) / (b - a);
    for (let j = 0; j < 3; j++) {
      const v = low[j] + (high[j] - low[j]) * f;
      c[i + j] = v + (1 - v) * lift;
    }
  }
  return c;
}

// "This moment" reaches a tenth of a second either way. Nothing is shown earlier than that before its own time: not
// a scan or a camera frame, and not the robot before its first pose.
const MOMENT = 0.1;

// The entry of a list sorted by `t` to show at `t`: the nearest in time, a later one only from MOMENT before its own
// time (null for an empty list, and until MOMENT before the first entry).
function nearest(list, t) {
  let lo = 0, hi = list.length - 1;
  if (hi < 0) return null;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (list[mid].t <= t) lo = mid; else hi = mid; }
  const [a, b] = [list[lo], list[hi]].map((e) => (e.t - t > MOMENT ? null : e));
  return a && b && Math.abs(b.t - t) < Math.abs(t - a.t) ? b : a || b;
}

async function fetchPreview(url) {
  const parsed = new URL(url, location.href);
  if (parsed.origin !== location.origin) throw new Error("Preview must be served from this console.");
  const res = await fetch(parsed, { signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error("Preview unavailable.");
  const text = await res.text();
  if (text.length > MAX_BYTES) throw new Error("Preview is too large to show.");
  const doc = JSON.parse(text);
  if (doc.format !== "dimos-spatial-preview-v2") throw new Error("Unsupported preview.");
  return doc;
}

// A miniature controller for one joystick sample: the browser's standard gamepad layout
// (4 axes, 17 buttons, as the gamepad cockpit records it); any other layout is a row of keys.
const PAD = { a: 0, b: 1, x: 2, y: 3, lb: 4, rb: 5, lt: 6, rt: 7, back: 8, start: 9, ls: 10, rs: 11, up: 12, down: 13, left: 14, right: 15, home: 16 };
function joyPad(axes, buttons) {
  const on = (i) => !!buttons[i], lit = "#ffd166", dim = "rgba(214,222,252,0.32)";
  const fill = (i) => (on(i) ? lit : "none"), stroke = (i) => (on(i) ? lit : dim);
  if (buttons.length !== 17 && axes.length < 4) {
    const keys = buttons.map((b, i) => `<circle cx="${8 + i * 14}" cy="8" r="5" fill="${b ? lit : "none"}" stroke="${b ? lit : dim}"/>`).join("");
    return `<svg width="${Math.max(16, buttons.length * 14 + 2)}" height="16" viewBox="0 0 ${Math.max(16, buttons.length * 14 + 2)} 16">${keys}</svg>`;
  }
  const stick = (cx, cy, ax, ay, click) => {
    const x = Math.max(-1, Math.min(1, ax || 0)), y = Math.max(-1, Math.min(1, ay || 0));
    return `<circle cx="${cx}" cy="${cy}" r="19" fill="rgba(10,14,28,0.5)" stroke="${stroke(click)}" stroke-width="${on(click) ? 2 : 1}"/>` +
      `<line x1="${cx}" y1="${cy}" x2="${cx + x * 14}" y2="${cy + y * 14}" stroke="${dim}"/>` +
      `<circle cx="${cx + x * 14}" cy="${cy + y * 14}" r="6" fill="${Math.hypot(x, y) > 0.05 ? lit : dim}"/>`;
  };
  const key = (i, x, y, w, h, r = 1.5) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill(i)}" stroke="${stroke(i)}"/>`;
  const dot = (i, x, y, label) => `<circle cx="${x}" cy="${y}" r="5.5" fill="${fill(i)}" stroke="${stroke(i)}"/>` +
    `<text x="${x}" y="${y + 2.6}" text-anchor="middle" font-size="7" fill="${on(i) ? "#0b0f1c" : dim}">${label}</text>`;
  return `<svg width="156" height="69" viewBox="0 0 208 92" font-family="ui-monospace,monospace">` +
    key(PAD.lt, 10, 2, 40, 6) + key(PAD.lb, 10, 11, 40, 6) + key(PAD.rt, 158, 2, 40, 6) + key(PAD.rb, 158, 11, 40, 6) +
    stick(30, 58, axes[0], axes[1], PAD.ls) + stick(178, 58, axes[2], axes[3], PAD.rs) +
    key(PAD.up, 68, 36, 8, 9) + key(PAD.down, 68, 55, 8, 9) + key(PAD.left, 58, 46, 9, 8) + key(PAD.right, 77, 46, 9, 8) +
    key(PAD.back, 92, 24, 10, 5, 2.5) + key(PAD.start, 106, 24, 10, 5, 2.5) + `<circle cx="104" cy="36" r="4" fill="${fill(PAD.home)}" stroke="${stroke(PAD.home)}"/>` +
    dot(PAD.y, 140, 38, "Y") + dot(PAD.x, 128, 50, "X") + dot(PAD.b, 152, 50, "B") + dot(PAD.a, 140, 62, "A") +
    `</svg>`;
}

// Optional producer metadata: reject malformed reports without affecting the viewer.
function timingRows(doc) {
  const timing = doc?.timing, kinds = ["camera", "lidar", "odom"];
  if (timing?.version !== 1 || timing.gap_threshold_s !== 1 || !timing.streams ||
      Array.isArray(timing.streams) || !Number.isFinite(doc.duration_s) || doc.duration_s < 0) return null;
  const entries = Object.entries(timing.streams);
  if (!entries.length || entries.length > kinds.length ||
      kinds.some((k) => doc.streams?.[k] && !timing.streams[k])) return null;
  for (const [kind, s] of entries) {
    const stream = doc.streams?.[kind];
    if (!kinds.includes(kind) || !stream || typeof stream.name !== "string" ||
        !Number.isSafeInteger(stream.count) || stream.count < 1 || !s ||
        ![s.first_s, s.last_s, s.span_s, s.max_gap_s].every(Number.isFinite) ||
        s.last_s < s.first_s || s.span_s < 0 || Math.abs(s.span_s - (s.last_s - s.first_s)) > 1e-6 ||
        s.max_gap_s < 0 || s.max_gap_s > s.span_s || !Array.isArray(s.gaps) || s.gaps.length > 64 ||
        !Number.isSafeInteger(s.gap_count) || s.gap_count < s.gaps.length || s.gap_count >= stream.count ||
        s.gaps.length !== Math.min(s.gap_count, 64) || s.truncated !== (s.gap_count > s.gaps.length) ||
        (s.gap_count === 0 && s.max_gap_s > timing.gap_threshold_s)) return null;
    if (!s.gaps.every((g, i) => Array.isArray(g) && g.length === 2 && g.every(Number.isFinite) &&
        g[0] >= s.first_s && g[1] <= s.last_s && g[1] - g[0] > timing.gap_threshold_s &&
        g[1] - g[0] <= s.max_gap_s && (!i || g[0] >= s.gaps[i - 1][1]))) return null;
  }
  return entries;
}

// Points as lit cubes: each GL point sprite ray-casts the cube of edge `size` around its grid cell
// (the recordings app's "voxel" style, dimos-react src/three/point_material.ts). pxPerMeter is shared
// with the Inspector, which keeps it at drawing-buffer height / (2 tan(fov / 2)).
const pxPerMeter = { value: 1 };

function cubeMaterial(size, opacity = 1) {
  const light = new THREE.Vector3(2, 4, 3).normalize();
  const material = new THREE.ShaderMaterial({
    vertexColors: true,
    transparent: opacity < 1,
    depthWrite: opacity >= 1,
    uniforms: {
      uSize: { value: size },
      uPxPerMeter: pxPerMeter,
      uOpacity: { value: opacity },
      uLight: { value: new THREE.Vector3() },
    },
    vertexShader: /* glsl */ `
      uniform float uSize;
      uniform float uPxPerMeter;
      varying vec3 vColor;
      varying vec3 vCenter;
      varying float vHalf;
      void main() {
        vec3 world = (modelMatrix * vec4(position, 1.0)).xyz;
        vec3 center = (floor(world / uSize) + 0.5) * uSize;
        vec4 mv = viewMatrix * vec4(center, 1.0);
        float depth = max(1e-3, -mv.z);
        gl_Position = projectionMatrix * mv;
        // a cube's silhouette reaches sqrt(3)/2 of its edge from the center
        gl_PointSize = clamp(uSize * uPxPerMeter / depth * 1.8, 1.5, 512.0);
        vColor = color;
        vCenter = center;
        vHalf = 0.5 * gl_PointSize / uPxPerMeter * depth;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uSize;
      uniform float uOpacity;
      uniform vec3 uLight;
      varying vec3 vColor;
      varying vec3 vCenter;
      varying float vHalf;
      void main() {
        vec2 p = gl_PointCoord * 2.0 - 1.0;
        p.y = -p.y;
        // this fragment's camera ray against the cube around vCenter
        vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
        vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
        vec3 dir = normalize(vCenter + (right * p.x + up * p.y) * vHalf - cameraPosition);
        vec3 h = vec3(0.5 * uSize);
        vec3 t0 = (vCenter - h - cameraPosition) / dir;
        vec3 t1 = (vCenter + h - cameraPosition) / dir;
        vec3 tMin = min(t0, t1), tMax = max(t0, t1);
        float tNear = max(max(tMin.x, tMin.y), tMin.z);
        float tFar = min(min(tMax.x, tMax.y), tMax.z);
        if (tNear > tFar || tFar < 0.0) discard;
        vec3 local = (cameraPosition + dir * tNear - vCenter) / h;
        vec3 a = abs(local);
        vec3 normal; vec2 face;
        if (a.x >= a.y && a.x >= a.z) { normal = vec3(sign(local.x), 0.0, 0.0); face = local.yz; }
        else if (a.y >= a.z) { normal = vec3(0.0, sign(local.y), 0.0); face = local.xz; }
        else { normal = vec3(0.0, 0.0, sign(local.z)); face = local.xy; }
        // soft wrap light: the face away from the light keeps most of its color; each face darkens a little toward
        // its edges (the recordings app's "beveled" cubes, gentler), so a wall reads as cubes and not as a sheet
        float rim = max(abs(face.x), abs(face.y));
        float light = (0.7 + 0.34 * (0.5 + 0.5 * dot(normal, uLight))) * (1.0 - 0.16 * smoothstep(0.5, 1.0, rim));
        gl_FragColor = vec4(vColor * light, uOpacity);
      }`,
  });
  material.onBeforeRender = (_renderer, _scene, camera) => {
    material.uniforms.uLight.value.copy(light).transformDirection(camera.matrixWorld);
  };
  return material;
}

// A path `width` pixels wide through `xyz` (GL's own lines are one device pixel, a hairline on a dense
// screen). Fewer than two points draw nothing. `over`: drawn over whatever is in front of it.
function pathLine(xyz, width, color, opacity = 1, over = false) {
  if (xyz.length < 6) return new THREE.Group();
  const material = new LineMaterial({ color, linewidth: width, transparent: over || opacity < 1, opacity, depthTest: !over, depthWrite: !over });
  return new Line2(new LineGeometry().setPositions(xyz), material);
}

// The robot at its pose, base_link at the origin and +x ahead. A preview that comes with a model of its robot (a clip
// of a Go2's recording carries a Go2: { scale, ground, parts: [{ color, positions, triangles }] }, base64 int16 points
// and uint16 corners) is drawn with it; any other robot is a pointer, an arrowhead lying flat, which says where it is
// and which way it faces from every side. Both are lit (Inspector.lights); `feet` is how far under base_link they end.
function robotShape(model) {
  const group = new THREE.Group();
  const lit = (color) => new THREE.MeshStandardMaterial({ color, roughness: 0.6, metalness: 0.15 });
  if (model?.parts?.length) {
    for (const part of model.parts) {
      const raw = Uint8Array.from(atob(part.triangles), (c) => c.charCodeAt(0));
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(unpack(part.positions, [0, 0, 0], model.scale), 3));
      g.setIndex(new THREE.BufferAttribute(new Uint16Array(raw.buffer, 0, raw.byteLength >> 1), 1));
      // smooth where the surface bends gently, an edge where it turns sharply
      group.add(new THREE.Mesh(toCreasedNormals(g, Math.PI / 5), lit(part.color)));
    }
    return { group, feet: model.ground || 0 };
  }
  // tip, left wing, notch, right wing; 12 cm thick
  const outline = [[0.44, 0], [-0.3, 0.3], [-0.14, 0], [-0.3, -0.3]], top = 0.14, bottom = 0.02;
  const at = (i, z) => [outline[i % 4][0], outline[i % 4][1], z];
  const faces = [at(0, top), at(1, top), at(2, top), at(0, top), at(2, top), at(3, top),
    at(0, bottom), at(2, bottom), at(1, bottom), at(0, bottom), at(3, bottom), at(2, bottom)];
  for (let i = 0; i < 4; i++) faces.push(at(i, bottom), at(i + 1, bottom), at(i + 1, top), at(i, bottom), at(i + 1, top), at(i, top));
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(faces.flat()), 3));
  g.computeVertexNormals();
  group.add(new THREE.Mesh(g, lit("#ffd166")));
  return { group, feet: 0 };
}

// how long the view takes to catch up with the robot it follows, seconds (a critically damped spring's lag)
const FOLLOW_SECONDS = 0.3;

class Inspector {
  constructor(stage) {
    this.stage = stage;
    this.canvas = document.createElement("canvas");
    this.canvas.className = "inspector-gl";
    // before anything is put on the stage: a browser with WebGL off or without it can't draw this, and the page is
    // told so in words (three's own are "Error creating WebGL context.")
    try {
      this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, alpha: true });
    } catch {
      throw new Error("This browser can't draw 3D: WebGL is off or missing.");
    }
    this.pad = document.createElement("div");
    this.pad.className = "inspector-joy";
    this.pad.hidden = true;
    stage.append(this.pad);
    stage.prepend(this.canvas);
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(50, 1, 0.05, 2000);
    this.camera.up.set(0, 0, 1);                          // dimos world is Z-up
    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.enableDamping = true;
    this.controls.addEventListener("change", () => this.render());
    // the view follows the robot until somebody takes hold of it (a drag, a pinch, the wheel)
    this.controls.addEventListener("start", () => this.follow(false));
    this.followed = new THREE.Vector3();
    this.followSpeed = new THREE.Vector3();
    // light for the robot's model (the points light themselves): the sky above, and a lamp where the viewer is
    this.lamp = new THREE.DirectionalLight("#ffffff", 2.2);
    this.lights = [new THREE.HemisphereLight("#ffffff", "#5d6880", 2.6), this.lamp];
    new ResizeObserver(() => this.held || this.resize()).observe(stage);
    this.t = 0; this.playing = false; this.last = 0;
  }

  clear() {
    $("#inspector-timing").hidden = true;
    $("#timing-rows").replaceChildren();
    $("#timing-limited").hidden = true;
    this.pad.hidden = true;
    this.scene.traverse((o) => { o.geometry?.dispose(); o.material?.dispose?.(); });
    this.scene.clear();
    this.doc = this.shot = null;
  }

  load(doc, model) {
    this.clear();
    this.doc = doc;
    this.showTiming();
    const { origin, scale } = doc;
    let [lo, hi] = doc.bounds;
    const zlo = lo[2];

    const mapPos = unpack(doc.map, origin, scale);
    // where the bulk of the map is, not its stray far returns: the q-th point along an axis
    const pct = (axis, q) => {
      const v = []; for (let i = axis; i < mapPos.length; i += 9) v.push(mapPos[i]);
      v.sort((a, b) => a - b); return v.length ? v[Math.floor(q * (v.length - 1))] : 0;
    };
    // the floor is where the lowest of the map's points are (a few lie under it: reflections, noise), and the colours
    // end where the highest are (a few lie above: 1 to 3 m, so neither a flat yard nor a stray return sets them)
    const floor = mapPos.length ? pct(2, 0.03) : zlo;
    const top = Math.min(3, Math.max(1, (mapPos.length ? pct(2, 0.995) : hi[2]) - floor));
    const mapGeo = new THREE.BufferGeometry();
    mapGeo.setAttribute("position", new THREE.BufferAttribute(mapPos, 3));
    mapGeo.setAttribute("color", new THREE.BufferAttribute(heightColors(mapPos, floor, top), 3));
    // a preview that says how big its voxels are (a clip from the Recordings app) has every point at the centre of
    // one: its cubes touch, so the map is drawn solid. What lies flat on the floor (the path, the robot's ring and
    // its view) is then drawn over the map instead of sinking into it, and the robot after that
    const solid = doc.voxel >= 0.02 && doc.voxel <= 1;
    const over = solid ? { depthTest: false, depthWrite: false } : {};
    const cube = solid ? doc.voxel : 0.12;
    this.map = new THREE.Points(mapGeo, cubeMaterial(cube, solid ? 1 : 0.55));

    const scanMaterial = cubeMaterial(cube);
    this.scans = doc.scans.map((s) => {
      const g = new THREE.BufferGeometry();
      const p = unpack(s.points, origin, scale);
      g.setAttribute("position", new THREE.BufferAttribute(p, 3));
      g.setAttribute("color", new THREE.BufferAttribute(heightColors(p, floor, top, 0.45), 3));
      const pts = new THREE.Points(g, scanMaterial);
      pts.visible = false;
      pts.renderOrder = 1;                                // after a solid map: the scan lights up the map's own cubes
      return { t: s.t, pts };
    });

    const traj = doc.trajectory;                          // [t, x, y, z, yaw]
    const line = new Float32Array(traj.length * 3);
    traj.forEach((p, i) => line.set([p[1], p[2], p[3] + 0.02], i * 3));
    this.path = pathLine(line, 2, "#5c79ff", mapPos.length ? 0.45 : 0.8, solid);
    this.trail = pathLine(line, 3.5, "#ffd166", 1, solid);

    const { group: body, feet } = robotShape(model);
    // drawn after a solid map's floor marks (below), which are drawn over the map
    body.traverse((o) => { o.renderOrder = 1; if (o.material) o.material.transparent = solid; });
    this.robot = new THREE.Group();
    const halo = new THREE.Mesh(new THREE.RingGeometry(0.55, 0.7, 40), new THREE.MeshBasicMaterial({ color: "#ffd166", transparent: true, opacity: 0.45, side: THREE.DoubleSide, ...over }));
    halo.position.z = 0.01 - feet;
    // the camera's view on the floor ahead: heading at a glance, with or without a map
    const fov = new THREE.Mesh(new THREE.CircleGeometry(2.2, 24, -0.6, 1.2), new THREE.MeshBasicMaterial({ color: "#ffd166", transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false, ...over }));
    fov.position.z = 0.015 - feet;
    this.robot.add(body, halo, fov);
    this.lamp.target = this.robot;

    // frame the bulk of the map
    if (mapPos.length) { lo = [pct(0, 0.02), pct(1, 0.02), lo[2]]; hi = [pct(0, 0.98), pct(1, 0.98), hi[2]]; }
    const size = Math.max(hi[0] - lo[0], hi[1] - lo[1], 4);
    const grid = new THREE.GridHelper(Math.ceil(size * 1.4), Math.ceil(size * 1.4), "#33405f", "#1f2638");
    grid.rotation.x = Math.PI / 2;
    grid.position.set((lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, zlo - 0.02);
    this.scene.add(grid, this.map, this.path, this.trail, this.robot, ...this.scans.map((s) => s.pts), ...this.lights);

    this.rate = Math.max(1, Math.round(doc.duration_s / 40));    // any recording plays in ~40 s
    this.center = new THREE.Vector3((lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, zlo);
    this.size = size;
    // a preview that plays in real time follows its robot; a longer one, sped up, shows the whole map
    this.canFollow = this.rate === 1 && traj.length > 1;
    // which way it goes on the whole (where it faces, if it hardly moves): the view starts behind that
    const first = traj[0], last = traj[traj.length - 1];
    this.heading = !first ? 0 : Math.hypot(last[1] - first[1], last[2] - first[2]) > 1
      ? Math.atan2(last[2] - first[2], last[1] - first[1]) : first[4];
    $("#show-points")?.closest("label")?.toggleAttribute("hidden", !mapPos.length);
    $("#show-trajectory")?.closest("label")?.toggleAttribute("hidden", traj.length < 2);
    $("#follow-robot")?.closest("label")?.toggleAttribute("hidden", !this.canFollow);
    this.seek(0);
    this.view(mapPos.length ? "orbit" : "top");                 // no map: the path reads best from above
  }

  showTiming() {
    const doc = this.doc, entries = timingRows(doc);
    const rows = $("#timing-rows");
    rows.replaceChildren();
    $("#inspector-timing").hidden = false;
    $("#timing-table").hidden = !entries;
    $("#timing-limited").hidden = true;
    $("#timing-status").textContent = "Timing unavailable for this preview (missing or unsupported report).";
    if (!entries) return;
    const anyGaps = entries.some(([, s]) => s.gap_count > 0);
    $("#timing-status").textContent = `${anyGaps ? "Stored timestamp intervals > 1 s." : "No intervals > 1 s in the selected streams."} Offsets are seconds from preview start.`;
    const limited = entries.filter(([, s]) => s.truncated);
    if (limited.length) {
      $("#timing-limited").hidden = false;
      $("#timing-limited").textContent = limited.map(([kind, s]) => `${kind}: showing first ${s.gaps.length} of ${s.gap_count} intervals.`).join(" ") + " Report capped; totals include all stored timestamps.";
    }
    const seconds = (n) => `${+n.toFixed(3)} s`;
    for (const [kind, stats] of entries) {
      const stream = doc.streams[kind], row = document.createElement("tr");
      for (const text of [stream.name, stream.count, ...[stats.first_s, stats.last_s, stats.span_s, stats.max_gap_s].map(seconds)]) {
        const cell = document.createElement("td");
        cell.textContent = text;
        row.append(cell);
      }
      const intervals = document.createElement("td");
      intervals.textContent = `${stats.gap_count} total `;
      for (const [start, end] of stats.gaps) {
        const interval = document.createElement("div");
        interval.textContent = `${seconds(start)} – ${seconds(end)}`;
        intervals.append(interval);
      }
      row.append(intervals);
      rows.append(row);
    }
  }

  // Whether the view goes along with the robot. Given back after somebody let go of it, the view keeps their angle
  // and distance and moves over to the robot.
  follow(on) {
    this.follows = on && this.canFollow;
    const box = $("#follow-robot");
    if (box) box.checked = this.follows;
    if (this.follows) { this.followed.copy(this.controls.target); this.followSpeed.set(0, 0, 0); this.render(); }
  }

  view(kind) {
    document.querySelectorAll("[data-view]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.view === kind)));
    // a page without a Follow switch (the console's dialog) has these two buttons for it: there, Top is the whole map
    this.follow(kind !== "top" || !!$("#follow-robot"));
    if (this.follows) {
      // around the robot: from behind and to its right, so it walks up and to the left, clear of the camera's
      // picture (top right); or from straight above it. A narrow stage stands further back to keep the robot's
      // surroundings in view.
      const at = this.followed.copy(this.robot.position), a = this.heading - 0.55;
      const back = (kind === "top" ? 11 : 3.6) / Math.min(1, Math.sqrt(this.camera.aspect));
      this.followSpeed.set(0, 0, 0);
      if (kind === "top") this.camera.position.set(at.x, at.y - 0.001, at.z + back);
      else this.camera.position.set(at.x - Math.cos(a) * back * 0.8, at.y - Math.sin(a) * back * 0.8, at.z + back * 0.6);
      this.controls.target.copy(at);
      this.controls.update();
      return this.render();
    }
    const c = this.center, d = this.size * 0.62;
    if (kind === "top") {                                   // shifted so the camera overlay (top right) covers no path
      this.camera.position.set(c.x + this.size * 0.22, c.y - 0.001, c.z + d * 2.1);
      this.controls.target.set(c.x + this.size * 0.22, c.y, c.z);
      this.controls.update();
      return this.render();
    }
    this.camera.position.set(c.x - d * 0.75, c.y - d * 0.95, c.z + d * 0.85);
    this.controls.target.copy(c);
    this.controls.update();
    this.render();
  }

  layers(points, path) {
    if (!this.doc) return;
    this.map.visible = points;
    this.pointsOn = points;
    this.path.visible = this.trail.visible = path;
    this.seek(this.t);
  }

  seek(t, fromVideo = false) {
    const doc = this.doc;
    if (!doc) return;
    this.t = Math.min(Math.max(t, 0), doc.duration_s);
    const traj = doc.trajectory;
    // no poses, or none yet (the odometry begins later): nothing says where the robot is, so none is drawn
    const posed = traj.length > 0 && this.t >= traj[0][0] - MOMENT;
    this.robot.visible = posed;
    let i = 0;
    while (i + 1 < traj.length && traj[i + 1][0] <= this.t) i++;
    if (traj.length) {
      // glide between path samples (poses arrive at the LiDAR rate, ~8 Hz): position
      // linearly, heading along the shorter turn
      const a = traj[i], b = traj[Math.min(i + 1, traj.length - 1)];
      const f = b[0] > a[0] ? Math.min(1, Math.max(0, (this.t - a[0]) / (b[0] - a[0]))) : 0;
      const turn = Math.atan2(Math.sin(b[4] - a[4]), Math.cos(b[4] - a[4]));
      const x = a[1] + (b[1] - a[1]) * f, y = a[2] + (b[2] - a[2]) * f, yaw = a[4] + turn * f;
      this.robot.position.set(x, y, a[3] + (b[3] - a[3]) * f);
      this.robot.rotation.z = yaw;
      this.stage.dataset.pose = `${x.toFixed(3)} ${y.toFixed(3)} ${yaw.toFixed(4)}`;
      if (this.trail.geometry) this.trail.geometry.instanceCount = i;   // segments up to the pose before this moment
      const prev = traj[Math.max(0, i - 5)];
      const dt = a[0] - prev[0];
      const speed = dt > 0 ? Math.hypot(a[1] - prev[1], a[2] - prev[2]) / dt : 0;
      this.odomLine = `x ${x.toFixed(2)}  y ${y.toFixed(2)}  yaw ${((yaw * 180) / Math.PI).toFixed(0)}°  ${speed.toFixed(2)} m/s`;
    }
    if (!posed) this.stage.dataset.pose = "";             // the view waits where the robot will first be seen
    // the joystick sample at this moment (previews from dimos with the joystick stream)
    const joy = doc.joy || [];
    this.pad.hidden = !joy.length;
    if (joy.length) {
      let lo = 0, hi = joy.length - 1;
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (joy[mid][0] <= this.t + 1e-6) lo = mid; else hi = mid - 1; }
      const [, axes, buttons] = joy[lo];
      this.pad.innerHTML = joyPad(axes, buttons);
      this.pad.title = `axes ${axes.map((a) => a.toFixed(2)).join(" ")}  buttons ${buttons.join("")}`;
    }
    $("#inspector-odom").textContent = posed ? this.odomLine : "";
    // the scan and the camera frame nearest this moment, not the last ones before it: half the lag
    const scan = nearest(this.scans, this.t);
    this.scans.forEach((s) => { s.pts.visible = this.pointsOn !== false && s === scan; });
    const img = $("#inspector-camera");
    let shot = null;
    if (this.video) {
      img.hidden = true;
      if (!fromVideo && Math.abs(this.video.currentTime * this.speed - this.t) > 0.15)
        this.video.currentTime = this.t / this.speed;
    } else {
      shot = nearest(doc.camera, this.t);
      if (shot && shot !== this.shot) img.src = `data:image/jpeg;base64,${shot.jpeg}`;
      img.hidden = !shot;
    }
    this.shot = shot;
    // what is on screen, in preview seconds, for the page and for anything that checks the sync;
    // `data-held` marks a frame from before this moment (the camera paused), which a dense preview's page can dim
    img.toggleAttribute("data-held", !!shot && Math.abs(shot.t - this.t) > MOMENT);
    Object.assign(this.stage.dataset, { t: this.t.toFixed(3), scan: scan ? scan.t : "", camera: shot ? shot.t : "" });
    $("#recording-time").value = this.t;
    $("#recording-time-label").textContent = doc.duration_s < 60 ? tenths(this.t) : clock(this.t);
    this.render();
  }

  play(on) {
    this.playing = on;
    $("#recording-play").textContent = on ? "Pause" : "Play";
    if (on && this.doc && this.t >= this.doc.duration_s - 0.05) this.seek(0);
    if (this.video) on ? this.video.play().catch(() => {}) : this.video.pause();
    this.last = performance.now();
    const tick = (now) => {
      if (!this.playing || !this.doc) return;
      if (this.video) this.seek(Math.min(this.video.currentTime * this.speed, this.doc.duration_s), true);
      else this.seek(this.t + ((now - this.last) / 1000) * this.rate);
      this.last = now;
      if (this.t >= this.doc.duration_s - 0.05 || this.video?.ended) return this.play(false);
      requestAnimationFrame(tick);
    };
    if (on) requestAnimationFrame(tick);
  }

  attachVideo(meta) {
    // the timelapse (if any) is the camera view and, while playing, the clock
    const v = $("#inspector-video");
    this.video = null;
    v.hidden = true;
    v.removeAttribute("src");
    if (!meta?.url) return;
    v.src = meta.url;
    this.video = v;
    this.speed = Math.max(1, meta.speed || 1);
    this.rate = this.speed;
    v.hidden = false;
    v.onerror = () => { if (this.video === v) { this.video = null; v.hidden = true; this.rate = Math.max(1, Math.round(this.doc.duration_s / 40)); this.seek(this.t); } };
  }

  // the stage's own size and the screen's density, or the ones given (a picture of another size than the stage)
  resize(w = this.stage.clientWidth, h = this.stage.clientHeight, ratio = Math.min(devicePixelRatio, 2)) {
    if (!w || !h) return;
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    pxPerMeter.value = h * ratio / (2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2));
    this.render();
  }

  // `held`: somebody else draws each frame for its own moment (draw(dt)), so nothing is drawn or resized in between
  render() {
    if (this.pending || this.held) return;
    this.pending = requestAnimationFrame((now) => {
      this.pending = 0;
      this.draw(Math.min(0.1, Math.max(0, (now - (this.drawn ?? now)) / 1000)));
      this.drawn = now;
    });
  }

  // One frame, `dt` seconds after the one before. While the view follows, it glides after the robot: a critically
  // damped spring (the recordings app's SmoothFollow), so the view neither jerks with the poses nor lags far behind;
  // a jump (a clip starting again) is a cut.
  draw(dt) {
    if (this.follows && this.doc) {
      const to = this.robot.position, at = this.followed, speed = this.followSpeed, before = at.clone();
      if (at.distanceTo(to) > 2 || dt > 1) { at.copy(to); speed.set(0, 0, 0); }
      else {
        const omega = 2 / FOLLOW_SECONDS, x = omega * dt, decay = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
        for (const axis of ["x", "y", "z"]) {
          const change = at[axis] - to[axis], pull = (speed[axis] + omega * change) * dt;
          speed[axis] = (speed[axis] - omega * pull) * decay;
          at[axis] = to[axis] + (change + pull) * decay;
        }
      }
      const moved = at.clone().sub(before);
      this.controls.target.add(moved);
      this.camera.position.add(moved);
      if (at.distanceTo(to) > 1e-3 || speed.length() > 1e-3) this.render();   // still catching up
    }
    this.controls.update();
    this.lamp.position.copy(this.camera.position).add(this.camera.up);
    this.renderer.render(this.scene, this.camera);
  }
}

let inspector = null, request = 0;
document.addEventListener("dimos:inspect", async (event) => {
  const data = event.detail, id = ++request;
  const stage = $("#recording-dialog .point-stage");
  $("#viewer-empty").hidden = false;
  $("#viewer-empty").textContent = "Loading spatial preview…";
  try {
    inspector = inspector || new Inspector(stage);        // throws where there is no WebGL
    inspector.play(false);
    inspector.clear();
    stage.classList.add("v2");
    const doc = data.preview.doc ?? await fetchPreview(data.preview.url);
    if (doc.format !== "dimos-spatial-preview-v2") throw new Error("Unsupported preview.");
    if (id !== request) return;
    // a preview of a camera alone leaves the 3D view empty: the stage says what is missing
    const flat = !doc.map && !doc.scans.length && !doc.trajectory.length;
    $("#viewer-empty").hidden = !flat;
    if (flat) $("#viewer-empty").textContent = "No lidar and no odometry here: only the camera.";
    inspector.resize();
    inspector.load(doc, data.preview.robot);
    inspector.attachVideo(data.preview.video);
    const slider = $("#recording-time");
    slider.min = 0; slider.max = doc.duration_s; slider.step = 0.05; slider.disabled = false;
    $("#recording-duration").textContent =
      `/ ${clock(doc.duration_s)}${inspector.rate > 1 ? ` · ×${+inspector.rate.toFixed(1)}` : ""} · ${doc.scans.length ? `${doc.scans.length} scans` : doc.trajectory.length ? "odometry" : "no lidar or odometry"} · ${inspector.video ? "timelapse video" : `${doc.camera.length} camera frames`}`;
    trimLoad(data, doc);
    inspector.play(true);
    // for a page that adds to what is drawn here (the recordings app's clip page makes a video of it)
    document.dispatchEvent(new CustomEvent("dimos:inspected", { detail: inspector }));
  } catch (error) {
    if (id !== request) return;
    // also for a preview that broke while its scene was built: that scene is gone, and the stage says why
    inspector?.clear();
    $("#viewer-empty").hidden = false;
    $("#viewer-empty").textContent = error.message;
    // for a page that has something else to show then (the recordings app's clip page: a picture of the clip)
    document.dispatchEvent(new CustomEvent("dimos:inspect-failed", { detail: error }));
  }
});

const dialog = $("#recording-dialog");
dialog?.addEventListener("close", () => {
  request++;
  inspector?.play(false);
  inspector?.attachVideo(null);
  $("#inspector-timing").hidden = true;
  $("#timing-rows").replaceChildren();
  $("#timing-limited").hidden = true;
  $("#recording-dialog .point-stage")?.classList.remove("v2");
  // the layer switches a preview hid are console.js's Canvas viewer's too: the next recording may be one of its own
  ["#show-points", "#show-trajectory"].forEach((s) => $(s)?.closest("label")?.removeAttribute("hidden"));
  if ($("#inspector-trim")) $("#inspector-trim").hidden = true;
  $("#trim-band").hidden = true;
});
$("#recording-time")?.addEventListener("input", (e) => {
  if (!inspector?.doc) return;
  inspector.play(false);
  inspector.seek(Number(e.target.value));
});
$("#recording-play")?.addEventListener("click", () => inspector?.doc && inspector.play(!inspector.playing));
$$v("[data-view]").forEach((b) => b.addEventListener("click", () => inspector?.doc && inspector.view(b.dataset.view)));
$("#follow-robot")?.addEventListener("change", (event) => inspector?.follow(event.target.checked));
["#show-points", "#show-trajectory"].forEach((s) =>
  $(s)?.addEventListener("change", () => inspector?.layers($("#show-points").checked, $("#show-trajectory").checked)),
);

// platform admins: trim marks in preview time; saved as the recording's own timestamps
// (doc.t0 + t), which dimos data pull cuts its copy to
const trim = { id: "", t0: null, lo: null, hi: null };
const tenths = (t) => `${clock(t)}.${Math.floor(t * 10) % 10}`;
function trimShow(msg) {
  const d = inspector?.doc?.duration_s || 0, ok = trim.t0 !== null, band = $("#trim-band");
  ["#trim-in", "#trim-out", "#trim-save", "#trim-clear"].forEach((s) => ($(s).disabled = !ok));
  $("#trim-in-at").textContent = trim.lo === null ? "—" : tenths(trim.lo);
  $("#trim-out-at").textContent = trim.hi === null ? "—" : tenths(trim.hi);
  const lo = trim.lo ?? 0, hi = trim.hi ?? d;
  band.hidden = !d || (trim.lo === null && trim.hi === null);
  band.style.left = `${(lo / d) * 100}%`;
  band.style.width = `${(Math.max(0, hi - lo) / d) * 100}%`;
  $("#trim-msg").textContent = msg ?? (ok ? "" : "This preview has no time origin. Re-upload with a current dimos to trim it.");
}
function trimLoad(data, doc) {
  if (!$("#inspector-trim")) return;
  const at = (v) => (trim.t0 === null || !Number.isFinite(v) ? null : Math.min(Math.max(v - trim.t0, 0), doc.duration_s));
  trim.id = data.id;
  trim.t0 = Number.isFinite(doc.t0) ? doc.t0 : null;
  trim.lo = at(data.crop?.start);
  trim.hi = at(data.crop?.end);
  $("#inspector-trim").hidden = false;
  trimShow(data.crop ? `Saved by ${data.crop.by || "an admin"}.` : undefined);
}
async function trimSave(body) {
  const id = trim.id;  // the inspector may move on to another recording before this returns
  try {
    const r = await fetch(`/console/data/${encodeURIComponent(id)}/crop`, {
      method: "POST", body: new URLSearchParams(body), headers: { Accept: "application/json" } });
    const out = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(out.detail || `Something went wrong (${r.status})`);
    const el = [...document.querySelectorAll('script[id^="record-"]')].find((s) => JSON.parse(s.textContent).id === id);
    if (el) el.textContent = JSON.stringify({ ...JSON.parse(el.textContent), crop: out.crop });
    if (id !== trim.id) return;
    trimShow(out.crop ? "Saved. dimos data pull keeps only this window." : "Cleared. dimos data pull keeps the whole recording.");
  } catch (e) {
    if (id === trim.id) trimShow(e.message);
  }
}
$("#trim-in")?.addEventListener("click", () => {
  trim.lo = inspector.t;
  if (trim.hi !== null && trim.hi <= trim.lo) trim.hi = null;
  trimShow("");
});
$("#trim-out")?.addEventListener("click", () => {
  trim.hi = inspector.t;
  if (trim.lo !== null && trim.lo >= trim.hi) trim.lo = null;
  trimShow("");
});
$("#trim-save")?.addEventListener("click", () => {
  const lo = trim.lo ?? 0, hi = trim.hi ?? inspector.doc.duration_s;
  if (trim.lo === null && trim.hi === null) return trimShow("Mark a start or an end first.");
  trimSave({ start: String(trim.t0 + lo), end: String(trim.t0 + hi) });  // unrounded: a mark at 0 keeps the first message
});
$("#trim-clear")?.addEventListener("click", () => {
  trim.lo = trim.hi = null;
  trimSave({ start: "", end: "" });
});
function $$v(s) { return [...document.querySelectorAll(s)]; }
