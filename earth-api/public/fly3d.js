// 3D models for Earth Flight, drawn with three.js inside the MapLibre map.
//
// Models (all CC BY 4.0, see CREDITS.md):
//   plane.glb  "plane a340" by mamont nikita
//   eiffel.glb "Eiffel Tower 3D" by moustafatarek27
//   trees.glb  "Low Poly Forest Tree Pack" by 99.Miles
//
// Also: realistic water over real seas, lakes and rivers, and live air traffic (real planes
// from /api/flights, moved smoothly between updates).
//
// fly.js calls EarthFlight3D.addTo(map, game) after every style load. Everything
// is placed in meters around the plane (x east, y north, z up), re-anchored each
// frame, so it stays precise anywhere on Earth.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";

const RAD = Math.PI / 180;
const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
const load = (url) => new Promise((resolve, reject) => loader.load(url, resolve, undefined, reject));

// ---------- shared scene (survives style changes) ----------
const scene = new THREE.Scene();
const sky = new THREE.HemisphereLight(0xdcecff, 0x55663f, 1.6);
sky.position.set(0, 0, 1); // our world is Z-up
scene.add(sky);
const sun = new THREE.DirectionalLight(0xfff4e0, 2.2);
sun.position.set(-0.5, -0.8, 1.4); // from the south-west, high up
scene.add(sun);

const planeYaw = new THREE.Group();
const planePitch = new THREE.Group();
const planeRoll = new THREE.Group();
planeYaw.add(planePitch); planePitch.add(planeRoll);
planeYaw.visible = false;
scene.add(planeYaw);

const treeGroup = new THREE.Group();
scene.add(treeGroup);

let game = null;
let planeLoaded = false;
let planeTemplate = null;

// ---------- the plane ----------
const PLANE_LENGTH = 60; // meters, about an A340
load("models/plane.glb").then((gltf) => {
  const model = gltf.scene;
  const box = new THREE.Box3().setFromObject(model);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  model.position.sub(center); // center it
  const fix = new THREE.Group(); // glTF is Y-up with the nose on +X; our world is Z-up
  fix.add(model);
  fix.rotation.x = Math.PI / 2;
  fix.scale.setScalar(PLANE_LENGTH / size.x);
  planeRoll.add(fix);
  planeTemplate = { model, scale: 1 / size.x }; // for traffic: clone and scale to each plane's length
  for (const a of traffic.values()) swapTrafficMesh(a);
  planeLoaded = true;
  game?.onPlaneReady?.();
}).catch((e) => console.warn("plane model:", e));

// ---------- landmarks ----------
const landmarks = [
  {
    name: "Eiffel Tower", url: "models/eiffel.glb", lon: 2.294481, lat: 48.858258, height: 330,
    bearing: 46.5, // faces line up with the Champ de Mars
    group: new THREE.Group(), ground: null,
    // Collision: four legs joined by open arches up to 57 m, then a tapering square tower.
    hit(u, v, h) {
      if (h < 0 || h > this.height) return false;
      const half = 62.5 * Math.pow(1 - h / this.height, 1.7) + 2;
      if (Math.abs(u) > half || Math.abs(v) > half) return false;
      if (h > 57) return true;
      const arch = 37 * (1 - h / 75); // half-width of the open arch at this height
      return Math.abs(u) > arch && Math.abs(v) > arch; // only the corner legs are solid
    },
  },
];
for (const lm of landmarks) {
  lm.group.visible = false;
  scene.add(lm.group);
  load(lm.url).then((gltf) => {
    const model = gltf.scene;
    const box = new THREE.Box3().setFromObject(model);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    model.position.set(-center.x, -box.min.y, -center.z); // stand on its base
    model.traverse((o) => {
      if (o.isMesh) {
        o.material = new THREE.MeshStandardMaterial({ color: 0x8a6a4a, roughness: 0.75, metalness: 0.35, side: THREE.DoubleSide });
      }
    });
    const fix = new THREE.Group();
    fix.add(model);
    fix.rotation.x = Math.PI / 2;
    fix.scale.setScalar(lm.height / size.y);
    const turn = new THREE.Group();
    turn.rotation.z = -lm.bearing * RAD;
    turn.add(fix);
    lm.group.add(turn);
    lm.loaded = true;
  }).catch((e) => console.warn(lm.name + " model:", e));
}

// ---------- trees ----------
const MAX_PER_VARIANT = 2500;
const variants = []; // [{ meshes: [InstancedMesh], count }]
load("models/trees.glb").then((gltf) => {
  const root = gltf.scene;
  root.updateMatrixWorld(true);
  // Group meshes into whole trees by where they stand in the pack.
  const parts = [];
  root.traverse((o) => {
    if (!o.isMesh || /Rocks/i.test(o.name)) return;
    const box = new THREE.Box3().setFromObject(o);
    parts.push({ mesh: o, box, cx: (box.min.x + box.max.x) / 2, cz: (box.min.z + box.max.z) / 2 });
  });
  const clusters = [];
  for (const p of parts) {
    const c = clusters.find((k) => Math.hypot(k.cx - p.cx, k.cz - p.cz) < 3);
    if (c) { c.parts.push(p); c.box.union(p.box); } else clusters.push({ cx: p.cx, cz: p.cz, parts: [p], box: p.box.clone() });
  }
  for (const c of clusters) {
    const h = c.box.max.y - c.box.min.y;
    if (h < 8) continue; // skip bushes
    const meshes = c.parts.map(({ mesh }) => {
      const geo = toFloat(mesh.geometry.clone());
      geo.applyMatrix4(mesh.matrixWorld);
      geo.translate(-c.cx, -c.box.min.y, -c.cz);
      geo.rotateX(Math.PI / 2); // Y-up to Z-up
      const mat = mesh.material.clone();
      mat.side = THREE.DoubleSide;
      if (mat.map) { mat.alphaTest = Math.max(mat.alphaTest || 0, 0.4); mat.transparent = false; }
      const inst = new THREE.InstancedMesh(geo, mat, MAX_PER_VARIANT);
      inst.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX_PER_VARIANT * 3).fill(1), 3);
      inst.count = 0;
      inst.frustumCulled = false;
      treeGroup.add(inst);
      return inst;
    });
    variants.push({ meshes, height: h, count: 0 });
  }
  game?.onTreesReady?.(variants.length);
}).catch((e) => console.warn("trees model:", e));

// Compressed models store positions as small normalized integers; turn them back into
// plain floats before moving the geometry, or the new values get clipped to -1..1.
function toFloat(geo) {
  for (const name of Object.keys(geo.attributes)) {
    const attr = geo.attributes[name];
    if (attr.isInterleavedBufferAttribute || attr.normalized || !(attr.array instanceof Float32Array)) {
      const out = new Float32Array(attr.count * attr.itemSize);
      for (let i = 0; i < attr.count; i++) for (let k = 0; k < attr.itemSize; k++) out[i * attr.itemSize + k] = attr.getComponent(i, k);
      geo.setAttribute(name, new THREE.BufferAttribute(out, attr.itemSize));
    }
  }
  return geo;
}

// Deterministic pseudo-random numbers from a grid cell, so each spot always gets the same tree.
function hash(x, y, k) {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(k, 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function inRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

const trees = new Map(); // cell key -> { lon, lat, z, variant, rot, scale }
let treeOrigin = null;   // mercator origin the instance matrices are relative to
const CELL_DEG = 0.00027; // ~30 m north-south
const TREE_RADIUS_M = 1800;

function plantTrees(map) {
  if (!variants.length || !game || !map.getSource("openmaptiles")) return;
  const p = game.plane();
  const agl = p.alt - game.ground(p.lon, p.lat);
  if (agl > 2500) return;
  let feats = [];
  try {
    feats = map.querySourceFeatures("openmaptiles", { sourceLayer: "landcover", filter: ["in", ["get", "class"], ["literal", ["wood", "grass"]]] })
      .concat(map.querySourceFeatures("openmaptiles", { sourceLayer: "park", filter: ["==", ["get", "class"], "park"] }));
  } catch { return; }
  const cosLat = Math.cos(p.lat * RAD);
  const rLat = TREE_RADIUS_M / 111320, rLon = rLat / cosLat;
  const cellLon = CELL_DEG / cosLat;
  let added = 0;
  for (const f of feats) {
    const cls = f.properties.class, sub = f.properties.subclass;
    // Grass is only treed when it is a park or garden; woods and forests are dense.
    if (cls === "grass" && !["park", "garden", "recreation_ground", "village_green"].includes(sub)) continue;
    const density = cls === "wood" ? 0.8 : 0.35;
    const polys = f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.type === "MultiPolygon" ? f.geometry.coordinates : [];
    for (const rings of polys) {
      const outer = rings[0];
      if (!outer || outer.length < 4) continue;
      let minX = 180, minY = 90, maxX = -180, maxY = -90;
      for (const [x, y] of outer) { if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; }
      minX = Math.max(minX, p.lon - rLon); maxX = Math.min(maxX, p.lon + rLon);
      minY = Math.max(minY, p.lat - rLat); maxY = Math.min(maxY, p.lat + rLat);
      if (minX > maxX || minY > maxY) continue;
      for (let gy = Math.floor(minY / CELL_DEG); gy <= Math.floor(maxY / CELL_DEG); gy++) {
        for (let gx = Math.floor(minX / cellLon); gx <= Math.floor(maxX / cellLon); gx++) {
          const key = gx + ":" + gy;
          if (trees.has(key) || hash(gx, gy, 1) > density) continue;
          const lon = (gx + hash(gx, gy, 2)) * cellLon, lat = (gy + hash(gx, gy, 3)) * CELL_DEG;
          if (!inRing(lon, lat, outer) || rings.slice(1).some((hole) => inRing(lon, lat, hole))) continue;
          trees.set(key, {
            lon, lat, z: game.ground(lon, lat),
            variant: Math.floor(hash(gx, gy, 4) * variants.length),
            rot: hash(gx, gy, 5) * Math.PI * 2, scale: 0.75 + hash(gx, gy, 6) * 0.6,
            height: 0, // filled in below
            tint: hash(gx, gy, 7),
          });
          if (++added > 3000) break;
        }
        if (added > 3000) break;
      }
    }
  }
  for (const t of trees.values()) {
    if (!t.height) t.height = variants[t.variant].height * t.scale;
    // Trees planted before the ground loaded sit at 0 m: look again until the terrain is there.
    if (t.z === 0) t.z = game.ground(t.lon, t.lat);
  }
  // Forget trees that are far behind.
  for (const [k, t] of trees) {
    if (Math.abs(t.lat - p.lat) > rLat * 1.6 || Math.abs(t.lon - p.lon) > rLon * 1.6) trees.delete(k);
  }
  rebuildTrees(p);
}

const tmpC = new THREE.Color();
const tmpM = new THREE.Matrix4(), tmpQ = new THREE.Quaternion(), tmpP = new THREE.Vector3(), tmpS = new THREE.Vector3(), zAxis = new THREE.Vector3(0, 0, 1);
function rebuildTrees(p) {
  treeOrigin = maplibregl.MercatorCoordinate.fromLngLat([p.lon, p.lat], 0);
  const s = treeOrigin.meterInMercatorCoordinateUnits();
  for (const v of variants) v.count = 0;
  for (const t of trees.values()) {
    const v = variants[t.variant];
    if (v.count >= MAX_PER_VARIANT) continue;
    const m = maplibregl.MercatorCoordinate.fromLngLat([t.lon, t.lat], 0);
    tmpP.set((m.x - treeOrigin.x) / s, -(m.y - treeOrigin.y) / s, t.z);
    tmpQ.setFromAxisAngle(zAxis, t.rot);
    tmpS.setScalar(t.scale);
    tmpM.compose(tmpP, tmpQ, tmpS);
    // Every tree gets a slightly different shade, so a forest doesn't look copy-pasted.
    tmpC.setRGB(0.82 + t.tint * 0.3, 0.88 + t.tint * 0.22, 0.8 + t.tint * 0.2);
    for (const inst of v.meshes) { inst.setMatrixAt(v.count, tmpM); inst.setColorAt(v.count, tmpC); }
    v.count++;
  }
  for (const v of variants) {
    for (const inst of v.meshes) { inst.count = v.count; inst.instanceMatrix.needsUpdate = true; if (inst.instanceColor) inst.instanceColor.needsUpdate = true; }
  }
}

// ---------- realistic water ----------
// Real water shapes near you are turned into a 3D surface with moving waves, sky reflections
// that grow stronger at low angles (Fresnel), sun glints, and haze in the distance.
const waterGroup = new THREE.Group();
scene.add(waterGroup);
const waterMat = new THREE.ShaderMaterial({
  uniforms: {
    uTime: { value: 0 }, uCam: { value: new THREE.Vector3() },
    uSun: { value: new THREE.Vector3(-0.35, -0.55, 0.76).normalize() },
    uDeep: { value: new THREE.Color(0x0d3b5c) }, uShallow: { value: new THREE.Color(0x1f6f86) },
    uSky: { value: new THREE.Color(0x5d9fe8) }, uHorizon: { value: new THREE.Color(0xd4e7f8) }, uFog: { value: new THREE.Color(0xe3f0ff) },
  },
  vertexShader: /* glsl */ `
    varying vec3 vWorld;
    void main() {
      vec4 w = modelMatrix * vec4(position, 1.0);
      vWorld = w.xyz;
      gl_Position = projectionMatrix * viewMatrix * w;
    }`,
  fragmentShader: /* glsl */ `
    uniform float uTime; uniform vec3 uCam, uSun, uDeep, uShallow, uSky, uHorizon, uFog;
    varying vec3 vWorld;
    // Slopes of a few travelling wave trains (long swell down to small chop).
    vec2 waves(vec2 p, float t) {
      vec2 s = vec2(0.0);
      const int N = 5;
      vec2 dir[5]; float len[5]; float amp[5];
      dir[0] = normalize(vec2(1.0, 0.35)); len[0] = 61.0; amp[0] = 0.055;
      dir[1] = normalize(vec2(0.6, 1.0));  len[1] = 23.0; amp[1] = 0.05;
      dir[2] = normalize(vec2(-0.8, 0.5)); len[2] = 9.3;  amp[2] = 0.045;
      dir[3] = normalize(vec2(0.2, -1.0)); len[3] = 3.7;  amp[3] = 0.035;
      dir[4] = normalize(vec2(-1.0, -0.4)); len[4] = 1.6; amp[4] = 0.03;
      for (int i = 0; i < N; i++) {
        float k = 6.2831 / len[i];
        float c = sqrt(9.81 / k); // deep-water wave speed
        s += dir[i] * amp[i] * cos(k * dot(dir[i], p) - k * c * t);
      }
      return s;
    }
    void main() {
      vec3 toCam = uCam - vWorld;
      float dist = length(toCam);
      vec3 V = toCam / max(dist, 0.001);
      vec2 slope = waves(vWorld.xy, uTime) / (1.0 + dist / 350.0); // calm far away, no shimmer
      vec3 n = normalize(vec3(-slope, 1.0));
      float fres = 0.02 + 0.98 * pow(1.0 - max(dot(n, V), 0.0), 5.0);
      vec3 R = reflect(-V, n);
      vec3 sky = mix(uHorizon, uSky, clamp(R.z * 2.2, 0.0, 1.0));
      vec3 body = mix(uShallow, uDeep, clamp(dist / 900.0, 0.0, 1.0));
      vec3 col = mix(body, sky, fres);
      float spec = pow(max(dot(R, uSun), 0.0), 350.0) * 5.0 + pow(max(dot(R, uSun), 0.0), 40.0) * 0.12;
      col += vec3(1.0, 0.96, 0.86) * spec;
      col = mix(col, uFog, smoothstep(2500.0, 22000.0, dist));
      gl_FragColor = vec4(col, 1.0);
      #include <colorspace_fragment>
    }`,
});
const WATER_RADIUS_M = 7000;
let waterOrigin = null, waterBuiltAt = null, waterPending = false;
let waterPolys = []; // lon/lat rings + bbox, for isWater()

function buildWater(map) {
  if (!game || !map.getSource("openmaptiles")) return;
  const p = game.plane();
  let feats;
  try { feats = map.querySourceFeatures("openmaptiles", { sourceLayer: "water", filter: ["has", "class"] }); } catch { return; }
  const cosLat = Math.cos(p.lat * RAD);
  const rLat = WATER_RADIUS_M / 111320, rLon = rLat / cosLat;
  waterOrigin = maplibregl.MercatorCoordinate.fromLngLat([p.lon, p.lat], 0);
  const s = waterOrigin.meterInMercatorCoordinateUnits();
  const toLocal = ([lon, lat]) => {
    const m = maplibregl.MercatorCoordinate.fromLngLat([lon, lat], 0);
    return new THREE.Vector2((m.x - waterOrigin.x) / s, -(m.y - waterOrigin.y) / s);
  };
  const seen = new Set(), positions = [], polys = [];
  waterPending = false;
  for (const f of feats) {
    const cls = f.properties.class;
    if (cls === "swimming_pool") continue;
    const list = f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.type === "MultiPolygon" ? f.geometry.coordinates : [];
    for (const rings of list) {
      const outer = rings[0];
      if (!outer || outer.length < 4) continue;
      let minX = 180, minY = 90, maxX = -180, maxY = -90;
      for (const [x, y] of outer) { if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; }
      if (maxX < p.lon - rLon || minX > p.lon + rLon || maxY < p.lat - rLat || minY > p.lat + rLat) continue;
      const key = `${minX.toFixed(5)},${minY.toFixed(5)},${maxX.toFixed(5)},${maxY.toFixed(5)},${outer.length}`;
      if (seen.has(key)) continue;
      seen.add(key);
      // Sea level for the ocean; lakes and rivers sit at the lowest ground along their shore.
      let level = 0;
      if (cls !== "ocean") {
        level = Infinity;
        const step = Math.max(1, Math.floor(outer.length / 12));
        for (let i = 0; i < outer.length; i += step) level = Math.min(level, game.ground(outer[i][0], outer[i][1]));
        if (!Number.isFinite(level)) level = 0;
        if (level === 0) waterPending = true; // terrain probably not loaded yet: rebuild soon
      }
      const contour = outer.slice(0, -1).map(toLocal);
      const holes = rings.slice(1).filter((h) => h.length >= 4).map((h) => h.slice(0, -1).map(toLocal));
      let tris;
      try { tris = THREE.ShapeUtils.triangulateShape(contour, holes); } catch { continue; }
      const pts = contour.concat(...holes);
      const z = level + 0.4;
      for (const [a, b, c] of tris) {
        positions.push(pts[a].x, pts[a].y, z, pts[b].x, pts[b].y, z, pts[c].x, pts[c].y, z);
      }
      polys.push({ rings, minX, minY, maxX, maxY });
    }
  }
  waterPolys = polys;
  for (const m of waterGroup.children) m.geometry.dispose();
  waterGroup.clear();
  if (positions.length) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    const mesh = new THREE.Mesh(geo, waterMat);
    mesh.frustumCulled = false;
    waterGroup.add(mesh);
  }
  waterBuiltAt = { lon: p.lon, lat: p.lat, t: performance.now() };
}

// ---------- live air traffic ----------
const trafficGroup = new THREE.Group();
scene.add(trafficGroup);
const traffic = new Map(); // id -> { info, base, vel, cur, heading, obj, label }
let trafficBusy = false, trafficAt = 0, trafficFailed = false;
const M_PER_DEG = 111320;

function lengthFor(f) {
  return { A1: 11, A2: 18, A3: 40, A4: 55, A5: 68, A6: 18, A7: 14 }[f.category] || 40;
}
// A simple plane shape for when the A340 model isn't available.
const simpleParts = (() => {
  const mat = new THREE.MeshStandardMaterial({ color: 0xf2f4f7, roughness: 0.5, metalness: 0.2 });
  const tailMat = new THREE.MeshStandardMaterial({ color: 0x2d6fd0, roughness: 0.5 });
  const body = new THREE.CylinderGeometry(0.05, 0.045, 1, 12); body.rotateZ(Math.PI / 2);
  const wing = new THREE.BoxGeometry(0.16, 0.95, 0.012); wing.translate(0.02, 0, -0.01);
  const stab = new THREE.BoxGeometry(0.08, 0.34, 0.01); stab.translate(-0.45, 0, 0.02);
  const fin = new THREE.BoxGeometry(0.12, 0.01, 0.16); fin.translate(-0.44, 0, 0.1);
  return { mat, tailMat, body, wing, stab, fin };
})();
function makePlaneObject(lengthM) {
  const g = new THREE.Group();
  if (planeTemplate) {
    const m = planeTemplate.model.clone();
    const fix = new THREE.Group(); fix.add(m); fix.rotation.x = Math.PI / 2;
    fix.scale.setScalar(lengthM * planeTemplate.scale);
    g.add(fix);
  } else {
    const k = new THREE.Group();
    k.add(new THREE.Mesh(simpleParts.body, simpleParts.mat), new THREE.Mesh(simpleParts.wing, simpleParts.mat),
      new THREE.Mesh(simpleParts.stab, simpleParts.mat), new THREE.Mesh(simpleParts.fin, simpleParts.tailMat));
    k.scale.setScalar(lengthM);
    g.add(k);
  }
  g.userData.lengthM = lengthM;
  return g;
}
function swapTrafficMesh(a) {
  trafficGroup.remove(a.obj);
  a.obj = makePlaneObject(a.obj.userData.lengthM);
  trafficGroup.add(a.obj);
}

async function refreshTraffic() {
  if (trafficBusy || !game) return;
  trafficBusy = true;
  try {
    const p = game.plane();
    const r = await game.api(`/api/flights?lat=${p.lat.toFixed(3)}&lon=${p.lon.toFixed(3)}&radius=80&limit=60`);
    const now = performance.now(), ids = new Set();
    for (const f of r.flights) {
      if (f.heading === null) continue;
      ids.add(f.id);
      const speed = (f.speedKmh || 0) / 3.6, h = f.heading * RAD, age = Math.min(f.secondsAgo || 0, 30);
      const vel = { north: speed * Math.cos(h), east: speed * Math.sin(h), up: f.onGround ? 0 : f.verticalRateMs || 0 };
      const cosLat = Math.cos(f.lat * RAD);
      const base = {
        lat: f.lat + (vel.north * age) / M_PER_DEG, lon: f.lon + (vel.east * age) / (M_PER_DEG * cosLat),
        alt: f.onGround ? null : f.altitudeM + vel.up * age, t: now,
      };
      let a = traffic.get(f.id);
      if (!a) {
        a = { obj: makePlaneObject(lengthFor(f)), cur: { lat: base.lat, lon: base.lon, alt: base.alt ?? 0 }, heading: f.heading };
        trafficGroup.add(a.obj);
        traffic.set(f.id, a);
      }
      Object.assign(a, { info: f, base, vel, targetHeading: f.heading });
    }
    for (const [id, a] of traffic) if (!ids.has(id)) { trafficGroup.remove(a.obj); a.label?.remove(); traffic.delete(id); }
    trafficFailed = false;
  } catch (e) { trafficFailed = true; console.warn("air traffic:", e.message); }
  finally { trafficBusy = false; trafficAt = performance.now(); }
}
function clearTraffic() {
  for (const a of traffic.values()) { trafficGroup.remove(a.obj); a.label?.remove(); }
  traffic.clear();
}
function moveTraffic(dt, now) {
  for (const a of traffic.values()) {
    const s = (now - a.base.t) / 1000;
    const cosLat = Math.cos(a.base.lat * RAD);
    const lat = a.base.lat + (a.vel.north * s) / M_PER_DEG;
    const lon = a.base.lon + (a.vel.east * s) / (M_PER_DEG * cosLat);
    const alt = a.base.alt === null ? game.ground(lon, lat) + 2 : a.base.alt + a.vel.up * s;
    const k = Math.min(1, dt * 1.5); // glide to the new estimate instead of jumping
    a.cur.lat += (lat - a.cur.lat) * k; a.cur.lon += (lon - a.cur.lon) * k; a.cur.alt += (alt - a.cur.alt) * k;
    const dh = ((a.targetHeading - a.heading + 540) % 360) - 180;
    a.heading = (a.heading + dh * Math.min(1, dt * 1.2) + 360) % 360;
    a.bank = Math.max(-25, Math.min(25, dh * 1.5));
  }
}
function updateLabels(view, toLocal, width, height) {
  const box = document.getElementById("labels");
  if (!box) return;
  const p = game.plane();
  const v = new THREE.Vector4();
  for (const a of traffic.values()) {
    const [x, y] = toLocal(a.cur.lon, a.cur.lat);
    const distKm = Math.hypot(x, y, a.cur.alt - p.alt) / 1000;
    let show = distKm < 30;
    if (show) {
      v.set(x, y, a.cur.alt + a.obj.userData.lengthM * 0.4, 1).applyMatrix4(view);
      show = v.w > 0 && Math.abs(v.x / v.w) < 1.1 && Math.abs(v.y / v.w) < 1.1;
    }
    if (!show) { if (a.label) a.label.hidden = true; continue; }
    if (!a.label) { a.label = document.createElement("div"); a.label.className = "plabel"; box.append(a.label); }
    a.label.hidden = false;
    a.label.style.left = ((v.x / v.w) * 0.5 + 0.5) * width + "px";
    a.label.style.top = (1 - ((v.y / v.w) * 0.5 + 0.5)) * height - 6 + "px";
    const f = a.info;
    const text = `${f.callsign || f.registration || f.type || "Aircraft"} <small>${f.type ? f.type + " · " : ""}${f.onGround ? "on ground" : Math.round(a.cur.alt).toLocaleString() + " m"} · ${distKm.toFixed(1)} km</small>`;
    if (a.label.innerHTML !== text) a.label.innerHTML = text;
  }
}

// ---------- the MapLibre custom layer ----------
function makeLayer() {
  let renderer = null;
  const camera = new THREE.Camera();
  let lastPlant = 0, lastGround = 0;
  return {
    id: "earthflight-3d",
    type: "custom",
    renderingMode: "3d",
    onAdd(map, gl) {
      this.map = map;
      renderer = new THREE.WebGLRenderer({ canvas: map.getCanvas(), context: gl, antialias: true });
      renderer.autoClear = false;
    },
    render(gl, options) {
      if (!game) return;
      const map = this.map;
      const p = game.plane();
      const origin = maplibregl.MercatorCoordinate.fromLngLat([p.lon, p.lat], 0);
      const s = origin.meterInMercatorCoordinateUnits();
      const toLocal = (lon, lat) => {
        const m = maplibregl.MercatorCoordinate.fromLngLat([lon, lat], 0);
        return [(m.x - origin.x) / s, -(m.y - origin.y) / s];
      };
      const now = performance.now();

      // plane
      planeYaw.visible = planeLoaded && game.showPlane();
      planeYaw.position.set(0, 0, p.alt);
      planeYaw.rotation.z = (90 - p.heading) * RAD;
      planePitch.rotation.y = -p.pitch * RAD;
      planeRoll.rotation.x = p.roll * RAD;

      // landmarks
      if (now - lastGround > 2000) {
        lastGround = now;
        for (const lm of landmarks) {
          const g = game.ground(lm.lon, lm.lat);
          if (g > 0 || lm.ground === null) lm.ground = g;
        }
      }
      for (const lm of landmarks) {
        const [x, y] = toLocal(lm.lon, lm.lat);
        lm.group.visible = !!lm.loaded && Math.hypot(x, y) < 40000;
        lm.group.position.set(x, y, lm.ground || 0);
      }

      // trees
      if (now - lastPlant > 1500 && game.flying()) { lastPlant = now; plantTrees(map); }
      if (treeOrigin) {
        treeGroup.position.set((treeOrigin.x - origin.x) / s, -(treeOrigin.y - origin.y) / s, 0);
        treeGroup.visible = true;
      } else treeGroup.visible = false;

      // water: rebuild when we have moved, or when lakes were waiting for the terrain
      if (game.active() && (!waterBuiltAt || (now - waterBuiltAt.t > 2500 &&
          (waterPending || Math.abs(p.lat - waterBuiltAt.lat) > 0.004 || Math.abs(p.lon - waterBuiltAt.lon) > 0.004 / Math.cos(p.lat * RAD))))) {
        buildWater(map);
      }
      if (waterOrigin) waterGroup.position.set((waterOrigin.x - origin.x) / s, -(waterOrigin.y - origin.y) / s, 0);
      waterMat.uniforms.uTime.value = now / 1000;
      const cam = game.camera();
      const [cx, cy] = toLocal(cam.lon, cam.lat);
      waterMat.uniforms.uCam.value.set(cx, cy, cam.alt);

      // live air traffic
      const dt = Math.min(0.1, (now - (this.lastNow || now)) / 1000);
      this.lastNow = now;
      if (game.traffic() && game.active()) {
        if (now - trafficAt > 10000) refreshTraffic();
        moveTraffic(dt, now);
        for (const a of traffic.values()) {
          const [x, y] = toLocal(a.cur.lon, a.cur.lat);
          a.obj.position.set(x, y, a.cur.alt);
          a.obj.rotation.set(0, 0, 0);
          a.obj.rotateZ((90 - a.heading) * RAD);
          const climb = Math.atan2(a.vel.up, Math.max(30, Math.hypot(a.vel.north, a.vel.east)));
          a.obj.rotateY(-climb);
          a.obj.rotateX((a.bank || 0) * RAD);
        }
        trafficGroup.visible = true;
      } else if (traffic.size) { clearTraffic(); trafficAt = 0; }

      // MapLibre's matrix works in mercator units; scale our meters into it around the plane.
      const local = new THREE.Matrix4().makeTranslation(origin.x, origin.y, 0).scale(new THREE.Vector3(s, -s, s));
      camera.projectionMatrix = new THREE.Matrix4().fromArray(options.defaultProjectionData?.mainMatrix || options.modelViewProjectionMatrix).multiply(local);
      if (traffic.size) { const c = map.getCanvas(); updateLabels(camera.projectionMatrix, toLocal, c.clientWidth, c.clientHeight); }
      renderer.resetState();
      renderer.render(scene, camera);
    },
  };
}

window.EarthFlight3D = {
  addTo(map, g) {
    game = g;
    if (planeLoaded) g.onPlaneReady?.();
    if (variants.length) g.onTreesReady?.(variants.length);
    if (!map.getLayer("earthflight-3d")) map.addLayer(makeLayer());
  },
  debug() {
    const t = trees.values().next().value;
    return { trees: trees.size, firstTree: t && { lon: t.lon, lat: t.lat, z: t.z, height: t.height }, variants: variants.map((v) => ({ h: +v.height.toFixed(1), count: v.count,
      meshes: v.meshes.map((m) => ({ tris: (m.geometry.index ? m.geometry.index.count : m.geometry.attributes.position.count) / 3, map: !!m.material.map, alphaTest: m.material.alphaTest, size: new THREE.Box3().setFromBufferAttribute(m.geometry.attributes.position).getSize(new THREE.Vector3()).toArray().map((x) => +x.toFixed(1)) })) })) };
  },
  resetTrees() { trees.clear(); treeOrigin = null; for (const v of variants) { v.count = 0; for (const i of v.meshes) i.count = 0; } },
  // True when the plane is inside a tree's crown (about 4 m around its trunk).
  hitTree(lon, lat, alt) {
    const kLon = 111320 * Math.cos(lat * RAD);
    for (const t of trees.values()) {
      const dy = (t.lat - lat) * 111320;
      if (dy > 5 || dy < -5) continue;
      const dx = (t.lon - lon) * kLon;
      if (dx > 5 || dx < -5) continue;
      if (dx * dx + dy * dy < 16 && alt < t.z + t.height * 0.95) return true;
    }
    return false;
  },
  // True when a point is on water (from the water shapes built around you).
  isWater(lon, lat) {
    for (const w of waterPolys) {
      if (lon < w.minX || lon > w.maxX || lat < w.minY || lat > w.maxY) continue;
      if (inRing(lon, lat, w.rings[0]) && !w.rings.slice(1).some((h) => inRing(lon, lat, h))) return true;
    }
    return false;
  },
  trafficCount: () => traffic.size,
  trafficChecked: () => trafficAt > 0,
  trafficFailed: () => trafficFailed,
  // Returns the callsign of a real plane you flew into, or null.
  hitTraffic(lon, lat, alt) {
    for (const a of traffic.values()) {
      const r = a.obj.userData.lengthM * 0.5;
      const dy = (a.cur.lat - lat) * M_PER_DEG, dx = (a.cur.lon - lon) * M_PER_DEG * Math.cos(lat * RAD);
      if (Math.abs(dx) < r && Math.abs(dy) < r && Math.hypot(dx, dy) < r && Math.abs(a.cur.alt - alt) < r * 0.25) {
        return a.info.callsign || a.info.type || "another plane";
      }
    }
    return null;
  },
  debugTraffic: () => [...traffic.values()].map((a) => ({ id: a.info.id, callsign: a.info.callsign, lat: +a.cur.lat.toFixed(5), lon: +a.cur.lon.toFixed(5), alt: Math.round(a.cur.alt), heading: Math.round(a.heading), label: a.label && !a.label.hidden })),
  debugWater: () => ({ polys: waterPolys.length, tris: waterGroup.children[0]?.geometry.attributes.position.count / 3 || 0 }),
  // Returns the landmark the plane is inside, or null.
  hitLandmark(lon, lat, alt) {
    for (const lm of landmarks) {
      if (!lm.loaded) continue;
      const dx = (lon - lm.lon) * 111320 * Math.cos(lat * RAD), dy = (lat - lm.lat) * 111320;
      if (Math.abs(dx) > 200 || Math.abs(dy) > 200) continue;
      const b = lm.bearing * RAD; // rotate into the tower's own axes
      const u = dx * Math.cos(b) - dy * Math.sin(b), v = dx * Math.sin(b) + dy * Math.cos(b);
      if (lm.hit(u, v, alt - (lm.ground || 0))) return lm.name;
    }
    return null;
  },
};
window.dispatchEvent(new Event("earthflight3d-ready"));
