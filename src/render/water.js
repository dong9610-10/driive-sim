// 동탄 물: public/data/water-osm.json(OSM 원본, 영역은 닫힌 ring + 섬 holes, 물길은 line)과
// public/data/water-patches.json(지형 패치)을 그린다. 계약은 INTERFACES.md §5.
//
//   - 패치가 있는 영역: 수위(level)에 평평하게, level + 0.05에 그린다. 지면은 terrain.js가 같은 패치로
//     물가에서 level, 안쪽 3m에서 level - 0.5까지 내려가므로 물이 지면을 덮는다.
//   - 패치가 없는 영역(하천, 지형 검사에서 빠진 곳): 지금처럼 지형을 따라 덮는다(흐르는 물은 평평하지 않다).
//   - 물길 선: 종류별 폭의 띠로 지형을 따라 그린다. 물 영역 안을 지나는 구간은 영역이 이미 그리므로 뺀다.
// 섬(holes)은 그대로 비워 둔다. 영역마다 THREE.Shape에 hole을 넣어 삼각분할한다.
import * as THREE from 'three';
import {drapeGeometry} from './terrain-mesh.js';

const WATER_COLOR = 0x23495a;
const LINE_HALF = {river: 4, canal: 3, stream: 1.5, drain: 1, ditch: 0.75};

function insideRing(ring, x, y) {
  let r = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) r = !r;
  }
  return r;
}
const boxOf = ring => {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of ring) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
  return {minX, minY, maxX, maxY};
};

/** 패치 범위(링 + 전환대). 지면·도로 메시를 이 안에서 세분한다. terrain.js prepareWaterPatch와 같은 상자 + 1m. */
export function waterPatchRegions(patches) {
  return patches.map(p => {
    const b = boxOf(p.ring), m = p.band + 1;
    return {minX: b.minX - m, minY: b.minY - m, maxX: b.maxX + m, maxY: b.maxY + m};
  });
}

function shapeOf(ring, holes) {
  const shape = new THREE.Shape(ring.map(([x, y]) => new THREE.Vector2(x, y)));
  for (const h of holes) shape.holes.push(new THREE.Path(h.map(([x, y]) => new THREE.Vector2(x, y))));
  const g = new THREE.ShapeGeometry(shape);
  g.rotateX(-Math.PI / 2);   // ShapeGeometry XY → 바닥 XZ, 지도 +Y가 -Z가 된다
  g.deleteAttribute('uv');
  return g;
}

function ribbon(line, half) {
  const positions = [], indices = [];
  let previous = null;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i], dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
    if (!len) continue;
    const nx = -dy / len, ny = dx / len;
    // 꼭짓점마다 끊어 그린다(이음매는 다음 조각이 덮는다). 높이는 drape이 다시 정한다.
    const k = positions.length / 3;
    positions.push(a[0] - nx * half, 0, -(a[1] - ny * half), a[0] + nx * half, 0, -(a[1] + ny * half),
                   b[0] - nx * half, 0, -(b[1] - ny * half), b[0] + nx * half, 0, -(b[1] + ny * half));
    indices.push(k, k + 2, k + 1, k + 1, k + 2, k + 3);
    previous = k;
  }
  if (previous === null) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setIndex(indices);
  return g;
}

function merge(geoms) {
  let n = 0;
  for (const g of geoms) n += (g.index ? g.toNonIndexed() : g).attributes.position.count;
  const pos = new Float32Array(n * 3);
  let o = 0;
  for (const g0 of geoms) {
    const g = g0.index ? g0.toNonIndexed() : g0;
    pos.set(g.attributes.position.array, o); o += g.attributes.position.array.length;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.computeVertexNormals();
  out.computeBoundingSphere();
  return out;
}

export function buildWater(osm, patches) {
  const group = new THREE.Group();
  group.name = 'water';
  if (!osm?.features?.length) return {group, stats: {}};
  const byId = new Map(patches.map(p => [p.id, p]));
  const areas = osm.features.filter(f => f.ring?.length >= 4);
  const lines = osm.features.filter(f => f.line?.length >= 2);
  const flat = [], draped = [], ribbons = [];
  for (const f of areas) {
    const g = shapeOf(f.ring, f.holes ?? []);
    const patch = byId.get(f.id);
    if (patch) {
      const p = g.attributes.position;
      for (let i = 0; i < p.count; i++) p.setY(i, patch.level + 0.05);
      flat.push(g);
    } else {
      draped.push(drapeGeometry(g, 0.03));
    }
  }
  // 물 영역 안을 지나는 물길 구간은 뺀다(같은 물을 두 번 그리면 깜빡인다).
  const areaBoxes = areas.map(f => ({f, b: boxOf(f.ring)}));
  const inArea = (x, y) => areaBoxes.some(({f, b}) => x >= b.minX && x <= b.maxX && y >= b.minY && y <= b.maxY &&
    insideRing(f.ring, x, y) && !(f.holes ?? []).some(h => insideRing(h, x, y)));
  let segIn = 0, segOut = 0;
  for (const f of lines) {
    const half = LINE_HALF[f.tags?.waterway] ?? 1;
    let run = [];
    const flush = () => { if (run.length >= 2) { const g = ribbon(run, half); if (g) ribbons.push(drapeGeometry(g, 0.05)); } run = []; };
    for (let i = 0; i < f.line.length; i++) {
      const p = f.line[i];
      if (i > 0) {
        const q = f.line[i - 1];
        if (inArea((p[0] + q[0]) / 2, (p[1] + q[1]) / 2)) { segIn++; flush(); continue; }
        segOut++;
        if (!run.length) run.push(q);
      }
      run.push(p);
    }
    flush();
  }
  const mat = new THREE.MeshStandardMaterial({
    color: WATER_COLOR, roughness: 0.22, metalness: 0.25,
    // 물가에서 물면과 지면이 5cm 차이라 멀리서 깜빡이지 않게 앞으로 당긴다.
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
  const add = (geoms, name) => {
    if (!geoms.length) return;
    const m = new THREE.Mesh(merge(geoms), mat);
    m.name = name; m.receiveShadow = true;
    group.add(m);
  };
  add(flat, 'water-flat');
  add(draped, 'water-draped');
  add(ribbons, 'water-lines');
  const stats = {areas: areas.length, flat: flat.length, draped: draped.length, lines: lines.length, lineSegmentsInsideAreas: segIn, lineSegmentsDrawn: segOut};
  console.info(`water: ${stats.flat} flat patched areas, ${stats.draped} terrain-following areas, ${lines.length} lines (${segIn} segments inside areas skipped)`);
  window.__props = Object.assign(window.__props ?? {}, {water: stats});
  // 검증용: 패치된 영역 id와 그 수위.
  group.userData.flatLevels = patches.filter(p => areas.some(f => f.id === p.id)).map(p => ({id: p.id, level: p.level}));
  return {group, stats};
}
