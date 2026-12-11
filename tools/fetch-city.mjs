#!/usr/bin/env node
import {waterFeatures} from './osm-water.mjs';
import {readFileSync, writeFileSync, existsSync} from 'node:fs';
import {makeBoundary, simplify} from '../src/world/boundary.js';
// 게임에 쓸 동탄 반송동 OSM 데이터를 Overpass에서 한 번 받아 public/data/city.json으로 굽는다.
// 결과는 커밋된다: 게임은 실행 중에 네트워크를 쓰지 않는다.
//
// 범위: public/data/bansong-boundary.json(반송동 법정동 경계, tools/bansong-boundary.mjs)이 있으면
// 그 경계 bbox에 MARGIN m를 더한 범위를 받고, 경계 폴리곤으로 자른다.
//   - 건물: 중심이 경계 안에 있는 것만 남긴다.
//   - 도로·계단: 경계 밖 CLIP m 지점에서 정확히 자른다(원래 꼭짓점은 그대로, 잘린 끝점만 새로 생긴다).
//     그 바깥에는 게임이 경계 숲을 심는다(src/world/model.js).
//   - 점(나무, 가로등, 신호, 횡단보도 등)은 경계 밖 CLIP m 안쪽만 남긴다.
//   - 녹지·물 영역은 경계 밖 CLIP m 안쪽에 점이 하나라도 있는 것만 남긴다.
// BBOX=s,w,n,e를 주면 그 범위를 받고 자르지 않는다(예전 동탄 전체: 37.160,127.065,37.202,127.115).
const BOUNDARY_FILE = 'public/data/bansong-boundary.json';
const MARGIN = 120;      // 경계 bbox 바깥 여유(m)
const CLIP = 65;         // 경계 밖으로 도로를 남기는 거리(m). model.js의 BOUNDARY_FOREST_FROM보다 작아야 한다.
const boundarySrc = !process.env.BBOX && existsSync(BOUNDARY_FILE) ? JSON.parse(readFileSync(BOUNDARY_FILE, 'utf8')) : null;
const BBOX = process.env.BBOX ?? (() => {
  if (!boundarySrc) return "37.160,127.065,37.202,127.115";
  const {south, west, north, east} = boundarySrc.bounds;
  const dLat = MARGIN / 111320, dLon = MARGIN / (111320 * Math.cos((south + north) / 2 * Math.PI / 180));
  return [south - dLat, west - dLon, north + dLat, east + dLon].map(v => v.toFixed(6)).join(',');
})();
const UA = "dongtan-drive-build/0.1 (personal project)";

const waterOnly = process.argv.includes('--water-only');
const query = waterOnly ? `
[out:json][timeout:90];
(
  way["natural"="water"](${BBOX});
  way["waterway"~"^(river|riverbank|stream|canal|ditch|drain)$"](${BBOX});
  relation["type"="multipolygon"]["natural"="water"](${BBOX});
  relation["type"="multipolygon"]["waterway"="riverbank"](${BBOX});
); (._; >>;); out body;` : `
[out:json][timeout:90];
(
  way["highway"~"^(motorway|trunk|primary|secondary|tertiary|residential|unclassified|living_street|pedestrian|service)$"](${BBOX});
  way["building"](${BBOX});
  node["natural"="tree"](${BBOX});
  node["highway"="street_lamp"](${BBOX});
  node["highway"="traffic_signals"](${BBOX});
  node["highway"="crossing"](${BBOX});
  node["amenity"~"^(cafe|restaurant|bar)$"](${BBOX});
  node["amenity"="post_box"](${BBOX});
  node["historic"~"^(monument|memorial|statue)$"](${BBOX});
  node["amenity"="fountain"](${BBOX});
  way["amenity"="fountain"](${BBOX});
  way["highway"="steps"](${BBOX});
  way["natural"="water"](${BBOX});
  way["waterway"~"^(river|riverbank|stream|canal|ditch|drain)$"](${BBOX});
  relation["type"="multipolygon"]["natural"="water"](${BBOX});
  relation["type"="multipolygon"]["waterway"="riverbank"](${BBOX});
  way["leisure"~"^(park|garden)$"](${BBOX});
  way["place"="square"](${BBOX});
  way["highway"="pedestrian"]["area"="yes"](${BBOX});
  way["landuse"~"^(grass|forest)$"](${BBOX});
  node["highway"="bus_stop"](${BBOX});
  node["shop"](${BBOX});
  node["amenity"](${BBOX});
  way["landuse"="residential"](${BBOX});
);
(._; >>;); out body;`;

const endpoint = process.env.OVERPASS ?? "https://overpass-api.de/api/interpreter";
const res = await fetch(waterOnly ? `${endpoint}?data=${encodeURIComponent(query)}` : endpoint, waterOnly ? {
  headers: { "User-Agent": UA },
  signal: AbortSignal.timeout(100_000),
} : {
  method: "POST",
  headers: { "User-Agent": UA, "Content-Type": "application/x-www-form-urlencoded" },
  body: "data=" + encodeURIComponent(query),
});
if (!res.ok) { console.error("Overpass answered", res.status); process.exit(1); }
const raw = await res.json();
if (raw.remark) throw new Error(raw.remark);

// Index nodes, then denormalize ways into coordinate arrays. Local meters via an
// equirectangular projection centred on the slice — fine at city scale, and it keeps
// the game in a flat XY world with +Y = north.
const nodes = new Map();
for (const el of raw.elements) if (el.type === "node") nodes.set(el.id, el);
const [S, W, N, E] = BBOX.split(",").map(Number);
const lat0 = (S + N) / 2, lon0 = (W + E) / 2;
const R = 6378137, DEG = Math.PI / 180;
const toXY = (lat, lon) => [ (lon - lon0) * DEG * R * Math.cos(lat0 * DEG), (lat - lat0) * DEG * R ];
const water = waterFeatures(raw.elements, toXY);
if (waterOnly) {
  if (!water.length) throw new Error('No water features returned');
  const {writeFileSync} = await import('node:fs');
  writeFileSync('public/data/water-osm.json', JSON.stringify({origin: [lat0, lon0], features: water}));
  console.log(`${water.length} water features -> public/data/water-osm.json`);
  process.exit(0);
}

const out = { roads: [], buildings: [], trees: [], lamps: [], water: [], green: [], signals: [], crossings: [], cafes: [], postboxes: [], monuments: [], steps: [], fountains: [], squares: [],
  busStops: [], pois: [], complexes: [] };
// 간판에 쓸 업종. 이름(상호·브랜드)은 저장하지 않고 업종 분류만 남긴다.
const poiCategory = (t) => {
  const a = t.amenity ?? '', sh = t.shop ?? '';
  if (/^(clinic|hospital|doctors|dentist)$/.test(a)) return a === 'dentist' ? 'dentist' : 'clinic';
  if (a === 'pharmacy') return 'pharmacy';
  if (/^(cafe)$/.test(a)) return 'cafe';
  if (/^(restaurant|fast_food|food_court)$/.test(a)) return 'restaurant';
  if (a === 'bar' || a === 'pub') return 'bar';
  if (/^(school|college|university|kindergarten|childcare|language_school|music_school|driving_school|prep_school)$/.test(a)) return 'school';
  if (a === 'bank' || a === 'atm') return 'bank';
  if (sh === 'convenience' || sh === 'supermarket') return 'mart';
  if (/^(hairdresser|beauty|cosmetics)$/.test(sh)) return 'beauty';
  if (/^(bakery|pastry)$/.test(sh)) return 'bakery';
  if (sh) return 'shop';
  return null;
};

// Centroid of a closed ring, and its rough radius, so a square can host a fountain at its middle
// and we know how far its edge is for bush-lining. Simple average-of-vertices — good enough for
// the compact, roughly-convex plazas Luxembourg actually has.
const centroid = (pts) => {
  let x = 0, y = 0;
  for (const [px, py] of pts) { x += px; y += py; }
  return [x / pts.length, y / pts.length];
};
const radiusOf = (pts, c) => {
  let r = 0;
  for (const [px, py] of pts) r = Math.max(r, Math.hypot(px - c[0], py - c[1]));
  return r;
};
for (const el of raw.elements) {
  if (el.type === "node") {
    if (el.tags?.natural === "tree") out.trees.push(toXY(el.lat, el.lon));
    if (el.tags?.highway === "street_lamp") out.lamps.push(toXY(el.lat, el.lon));
    if (el.tags?.highway === "traffic_signals") out.signals.push(toXY(el.lat, el.lon));
    if (el.tags?.highway === "crossing") out.crossings.push(toXY(el.lat, el.lon));
    if (/^(cafe|restaurant|bar)$/.test(el.tags?.amenity ?? "")) out.cafes.push(toXY(el.lat, el.lon));
    if (el.tags?.amenity === "post_box") out.postboxes.push(toXY(el.lat, el.lon));
    if (/^(monument|memorial|statue)$/.test(el.tags?.historic ?? "")) out.monuments.push(toXY(el.lat, el.lon));
    if (el.tags?.amenity === "fountain") out.fountains.push(toXY(el.lat, el.lon));
    if (el.tags?.highway === "bus_stop") out.busStops.push(toXY(el.lat, el.lon));
    const cat = el.tags ? poiCategory(el.tags) : null;
    if (cat) out.pois.push({ p: toXY(el.lat, el.lon), cat });
    continue;
  }
  if (el.type !== "way" || !el.nodes) continue;
  const pts = el.nodes.map(id => nodes.get(id)).filter(Boolean).map(n => toXY(n.lat, n.lon));
  if (pts.length < 2) continue;
  const t = el.tags ?? {};
  if (t.highway === "steps") {
    out.steps.push(pts);
  } else if (t.amenity === "fountain") {
    out.fountains.push(centroid(pts));            // a mapped fountain footprint -> its middle
  } else if (t.place === "square" || (t.highway === "pedestrian" && t.area === "yes")) {
    const c = centroid(pts);
    out.squares.push({ c, r: radiusOf(pts, c), pts });
  } else if (t.highway) {
    out.roads.push({ pts, kind: t.highway, name: t.name ?? null, oneway: t.oneway === "yes",
      bridge: t.bridge ?? null, tunnel: t.tunnel ?? null, layer: t.layer ?? null,
      lanes: t.lanes ? parseInt(t.lanes, 10) || null : null });
  } else if (t.building) {
    // levels -> meters; OSM height wins where present. Default 3 levels.
    // 상한은 400m: 예전 120m 상한은 메타폴리스(66층) 같은 초고층을 120m로 잘랐다.
    const h = t.height ? parseFloat(t.height) : (parseInt(t["building:levels"] ?? "3", 10) || 3) * 3.2;
    out.buildings.push({ pts, h: Math.min(Math.max(h || 9.6, 4), 400), kind: t.building,
      name: t.name ?? null, levels: t["building:levels"] ? parseInt(t["building:levels"], 10) || null : null });
  } else if (t.landuse === "residential") {
    if (t.name) out.complexes.push({ name: t.name, pts });   // 아파트 단지 이름 -> 동 번호 묶음
  } else if (t.natural === "water" || t.waterway === "river") {
    out.water.push(pts);
  } else if (t.leisure === "park" || t.leisure === "garden" || t.landuse === "grass" || t.landuse === "forest") {
    out.green.push(pts);
  }
}
// --- 반송동 경계로 자르기 -----------------------------------------------------------------------
let boundary = null;
const clipStats = {};
if (boundarySrc) {
  const ring = simplify(boundarySrc.ring.map(([lat, lon]) => toXY(lat, lon)), 1.0)
    .map(([x, y]) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10]);
  const B = makeBoundary(ring);
  const near = ([x, y]) => B.sdf(x, y, CLIP + 50) <= CLIP;
  // 선을 경계 밖 CLIP m에서 자른다. 걸친 선분은 이분법으로 자르는 점을 찾는다.
  const clipLine = (pts) => {
    const runs = [];
    let run = [];
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i], inP = near(p);
      if (i > 0) {
        const q = pts[i - 1], inQ = near(q);
        if (inP !== inQ) {
          let a = inQ ? q : p, b = inQ ? p : q;      // a 안, b 밖
          for (let k = 0; k < 30; k++) {
            const m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
            if (near(m)) a = m; else b = m;
          }
          const cut = [Math.round(a[0] * 100) / 100, Math.round(a[1] * 100) / 100];
          if (inQ) { run.push(cut); runs.push(run); run = []; }
          else run = [cut];
        }
      }
      if (inP) run.push(p);
    }
    if (run.length) runs.push(run);
    return runs.filter(r => r.length >= 2 && r.some((v, i) => i && Math.hypot(v[0] - r[0][0], v[1] - r[0][1]) > 1));
  };
  const count = (name, before, after) => { clipStats[name] = `${before} -> ${after}`; };
  const roads = out.roads.flatMap(r => clipLine(r.pts).map(pts => ({...r, pts})));
  count('roads', out.roads.length, roads.length); out.roads = roads;
  const steps = out.steps.flatMap(clipLine);
  count('steps', out.steps.length, steps.length); out.steps = steps;
  const centroid = (pts) => pts.reduce((a, p) => [a[0] + p[0] / pts.length, a[1] + p[1] / pts.length], [0, 0]);
  const buildings = out.buildings.filter(b => B.inside(...centroid(b.pts)));
  count('buildings', out.buildings.length, buildings.length); out.buildings = buildings;
  for (const k of ['trees', 'lamps', 'signals', 'crossings', 'cafes', 'postboxes', 'monuments', 'fountains']) {
    const kept = out[k].filter(near); count(k, out[k].length, kept.length); out[k] = kept;
  }
  for (const k of ['water', 'green']) {
    const kept = out[k].filter(poly => poly.some(near)); count(k, out[k].length, kept.length); out[k] = kept;
  }
  const stops = out.busStops.filter(near); count('busStops', out.busStops.length, stops.length); out.busStops = stops;
  const pois = out.pois.filter(q => near(q.p)); count('pois', out.pois.length, pois.length); out.pois = pois;
  const cx = out.complexes.filter(c => c.pts.some(near)); count('complexes', out.complexes.length, cx.length); out.complexes = cx;
  const squares = out.squares.filter(s => near(s.c)); count('squares', out.squares.length, squares.length); out.squares = squares;
  const anyNear = (f) => (f.ring ?? f.line ?? []).some(near);
  const keptWater = water.filter(anyNear); count('waterFeatures', water.length, keptWater.length);
  water.length = 0; water.push(...keptWater);
  boundary = {name: boundarySrc.name, code: boundarySrc.code, source: boundarySrc.source, clip: CLIP, ring};
  console.log('clip', JSON.stringify(clipStats));
}

const meta = { bbox: BBOX, origin: [lat0, lon0], fetched: new Date().toISOString(),
  counts: Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.length])) };
writeFileSync("public/data/city.json", JSON.stringify({ meta, ...(boundary ? {boundary} : {}), ...out, waterFeatures: water }));
// 물 데이터도 같은 응답에서 같은 원점으로 쓴다(Overpass를 두 번 부르지 않게).
writeFileSync('public/data/water-osm.json', JSON.stringify({origin: [lat0, lon0], features: water}));
console.log(JSON.stringify(meta.counts), "->", "public/data/city.json", `+ ${water.length} water features -> public/data/water-osm.json`);
