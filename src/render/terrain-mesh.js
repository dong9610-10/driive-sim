import * as THREE from 'three'
import {terrainField, groundHeight, groundNormal} from '../world/terrain.js'

// --- 물 패치 주변 세분 -------------------------------------------------------------------------
// 물 패치(terrain.js setWaterPatches)가 깔린 곳은 지면이 80m 격자 삼각형 안에서 평면이 아니다:
// 물가에서 수위로 꺾이고, 전환대에서 smoothstep으로 휜다. 그 범위(지도 좌표 상자)를 받아서 그 안에
// 걸친 삼각형만 오차 기준으로 쪼갠다. 계약(INTERFACES.md §5): 메시와 groundHeight의 차 0.10m 이하.
//   - 변이 REFINE_MAX_EDGE보다 길면 무조건 쪼갠다(좁은 물가 꺾임을 표본이 놓치지 않게).
//   - 아니면 세 변 중점과 무게중심에서 선형 보간과 groundHeight의 차가 REFINE_TOL을 넘으면 쪼갠다.
//   - 가장 긴 변의 중점으로 나눈다. 변이 REFINE_MIN_EDGE보다 짧아지면 멈춘다.
const REFINE_MAX_EDGE = 6, REFINE_MIN_EDGE = 0.25, REFINE_TOL = 0.03
let REFINE = []
export function setRefineRegions(boxes) { REFINE = boxes.slice() }
const touches = (x0, y0, x1, y1) => REFINE.some(b => x1 >= b.minX && x0 <= b.maxX && y1 >= b.minY && y0 <= b.maxY)
// 정점 배열마다 지면 높이를 한 번만 계산한다(물 패치 안에서는 groundHeight가 링 거리를 재서 비싸다).
const GH = new WeakMap()
const gh = v => { let h = GH.get(v); if (h === undefined) { h = groundHeight(v[0], -v[1]); GH.set(v, h) } return h }
const mid = (a, b) => a.map((value, k) => (value + b[k]) / 2)
// tri: 세 정점, 각 정점은 [mapX, mapY, ...나머지 보간 값]. emitTri(a, b, c)로 내보낸다.
function refineTriangle(tri, emitTri) {
  const xs = tri.map(v => v[0]), ys = tri.map(v => v[1])
  if (!REFINE.length || !touches(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys))) { emitTri(...tri); return }
  const stack = [tri]
  while (stack.length) {
    const [a, b, c] = stack.pop()
    // 쪼개다 보면 패치 범위를 벗어난 조각이 생긴다. 그런 조각은 원래 지형(80m 격자 평면) 위라 더 쪼갤 필요가 없다.
    if (!touches(Math.min(a[0], b[0], c[0]), Math.min(a[1], b[1], c[1]), Math.max(a[0], b[0], c[0]), Math.max(a[1], b[1], c[1]))) { emitTri(a, b, c); continue }
    const e = [[a, b], [b, c], [c, a]].map(([p, q]) => Math.hypot(q[0] - p[0], q[1] - p[1]))
    const k = e[0] >= e[1] && e[0] >= e[2] ? 0 : e[1] >= e[2] ? 1 : 2
    let split = e[k] > REFINE_MAX_EDGE
    // 쪼갤 때 쓸 중점은 검사에 쓴 것을 그대로 써서 높이 캐시를 살린다.
    const mab = mid(a, b), mbc = mid(b, c), mca = mid(c, a)
    if (!split && e[k] > REFINE_MIN_EDGE) {
      const ha = gh(a), hb = gh(b), hc = gh(c)
      split = Math.abs((ha + hb) / 2 - gh(mab)) > REFINE_TOL ||
        Math.abs((hb + hc) / 2 - gh(mbc)) > REFINE_TOL ||
        Math.abs((hc + ha) / 2 - gh(mca)) > REFINE_TOL ||
        Math.abs((ha + hb + hc) / 3 - gh([(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3])) > REFINE_TOL ||
        // 물가 꺾임이 변 중점과 무게중심 사이로 지나가면 놓친다(실측 0.127m). 꼭짓점 쪽 안쪽 표본 셋을 더 본다.
        [[a, b, c], [b, c, a], [c, a, b]].some(([p, q, t], i) => {
          const w = [0.7, 0.2, 0.1], h = [ha, hb, hc]
          const x = w[0] * p[0] + w[1] * q[0] + w[2] * t[0], y = w[0] * p[1] + w[1] * q[1] + w[2] * t[1]
          const lin = w[0] * h[i] + w[1] * h[(i + 1) % 3] + w[2] * h[(i + 2) % 3]
          return Math.abs(lin - groundHeight(x, -y)) > REFINE_TOL
        })
    }
    if (!split) { emitTri(a, b, c); continue }
    if (k === 0) stack.push([a, mab, c], [mab, b, c])
    else if (k === 1) stack.push([a, b, mbc], [a, mbc, c])
    else stack.push([a, b, mca], [mca, b, c])
  }
}

// Rendering and placement share the same SW-to-NE grid diagonal. Large road and
// park triangles are cut on those boundaries, so the earth cannot poke through.
export function groundGeometry() {
  const f = terrainField()
  if (!f) return new THREE.PlaneGeometry(10000, 10000).rotateX(-Math.PI / 2)
  const positions = [], indices = []
  for (let j = 0; j < f.ny; j++) for (let i = 0; i < f.nx; i++) {
    const x = f.minX + i * (f.maxX - f.minX) / (f.nx - 1)
    const y = f.minY + j * (f.maxY - f.minY) / (f.ny - 1)
    positions.push(x, groundHeight(x, -y) - 0.05, -y)
  }
  const sx = (f.maxX - f.minX) / (f.nx - 1), sy = (f.maxY - f.minY) / (f.ny - 1)
  const P = (i, j) => [f.minX + i * sx, f.minY + j * sy]
  for (let j = 0; j < f.ny - 1; j++) for (let i = 0; i < f.nx - 1; i++) {
    const a = j * f.nx + i, b = a + 1, d = a + f.nx, c = d + 1
    const [x0, y0] = P(i, j)
    if (!touches(x0, y0, x0 + sx, y0 + sy)) { indices.push(a, b, c, a, c, d); continue }
    // 물 패치에 걸친 칸: 같은 SW-NE 대각선의 두 삼각형을 세분해서 새 정점으로 붙인다.
    const emitTri = (...tri) => {
      for (const v of tri) { indices.push(positions.length / 3); positions.push(v[0], gh(v) - 0.05, -v[1]) }
    }
    refineTriangle([P(i, j), P(i + 1, j), P(i + 1, j + 1)], emitTri)
    refineTriangle([P(i, j), P(i + 1, j + 1), P(i, j + 1)], emitTri)
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  g.setIndex(indices)
  if (REFINE.length) {
    // 세분된 칸의 정점은 이웃과 공유되지 않으므로 computeVertexNormals로는 각진다. 지형 함수의
    // 법선을 직접 넣어 매끈하게 한다(물 패치가 없을 때는 예전과 똑같이 계산한다).
    const normals = new Float32Array(positions.length)
    for (let k = 0; k < positions.length; k += 3) {
      const n = groundNormal(positions[k], positions[k + 2])
      normals[k] = n.x; normals[k + 1] = n.y; normals[k + 2] = n.z
    }
    g.setAttribute('normal', new THREE.BufferAttribute(normals, 3))
  } else g.computeVertexNormals()
  return g
}

function clip(poly, distance) {
  const out = []
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length], da = distance(a), db = distance(b)
    if (da >= -1e-8) out.push(a)
    if ((da < -1e-8 && db > 1e-8) || (da > 1e-8 && db < -1e-8)) {
      const t = da / (da - db)
      out.push(a.map((v, k) => v + (b[k] - v) * t))
    }
  }
  return out
}

// offset=null preserves each input vertex's height above terrain (including kerbs).
export function drapeGeometry(geometry, offset = null) {
  const f = terrainField()
  if (!f) return geometry
  const p = geometry.attributes.position, index = geometry.index
  const attrs = Object.entries(geometry.attributes).filter(([name]) => name !== 'position' && name !== 'normal')
  const output = [], other = attrs.map(() => [])
  const sx = (f.maxX - f.minX) / (f.nx - 1), sy = (f.maxY - f.minY) / (f.ny - 1)
  const vertex = i => {
    const x = p.getX(i), y = -p.getZ(i)
    const values = [x, y, offset ?? p.getY(i) - groundHeight(x, -y)]
    for (const [, a] of attrs) for (let k = 0; k < a.itemSize; k++) values.push(a.array[i * a.itemSize + k])
    return values
  }
  const emitTri = (...tri) => {
    for (const v of tri) {
      output.push(v[0], gh(v) + v[2], -v[1])
      let k = 3
      attrs.forEach(([, a], n) => { for (let m = 0; m < a.itemSize; m++) other[n].push(v[k++]) })
    }
  }
  // 물 패치 범위에 걸친 조각은 refineTriangle이 지면을 따라 더 잘게 나눈다(그 밖은 그대로).
  const emit = poly => {
    for (let j = 1; j < poly.length - 1; j++) refineTriangle([poly[0], poly[j], poly[j + 1]], emitTri)
  }
  const count = index ? index.count : p.count
  for (let n = 0; n < count; n += 3) {
    const tri = [0, 1, 2].map(k => vertex(index ? index.getX(n + k) : n + k))
    const [a, b, c] = tri
    if (Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) < 1e-7) { emit(tri); continue }
    const x0 = Math.max(0, Math.floor((Math.min(...tri.map(v => v[0])) - f.minX) / sx))
    const x1 = Math.min(f.nx - 2, Math.floor((Math.max(...tri.map(v => v[0])) - f.minX) / sx))
    const y0 = Math.max(0, Math.floor((Math.min(...tri.map(v => v[1])) - f.minY) / sy))
    const y1 = Math.min(f.ny - 2, Math.floor((Math.max(...tri.map(v => v[1])) - f.minY) / sy))
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const left = f.minX + x * sx, bottom = f.minY + y * sy
      let poly = clip(tri, v => v[0] - left)
      poly = clip(poly, v => left + sx - v[0])
      poly = clip(poly, v => v[1] - bottom)
      poly = clip(poly, v => bottom + sy - v[1])
      if (poly.length < 3) continue
      const diagonal = v => (v[0] - left) / sx - (v[1] - bottom) / sy
      emit(clip(poly, diagonal))
      emit(clip(poly, v => -diagonal(v)))
    }
  }
  geometry.setIndex(null)
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(output, 3))
  attrs.forEach(([name, a], n) => geometry.setAttribute(name, new THREE.Float32BufferAttribute(other[n], a.itemSize)))
  geometry.deleteAttribute('normal')
  geometry.computeVertexNormals()
  geometry.computeBoundingBox()
  geometry.computeBoundingSphere()
  return geometry
}
