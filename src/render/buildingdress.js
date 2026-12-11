// 반송동 건물 꾸미기: 건물 종류 분류, 아파트 동 번호, 간판 글자, 옥탑, 단지 울타리.
// scene.js의 buildBuildings가 이 결과를 정점 속성으로 넘기고, 외관은 거기의 셰이더가 그린다.
//
// 상호(브랜드)는 쓰지 않는다. 간판 글자는 업종 이름뿐이고, 단지 이름(대개 건설사 브랜드)도 그리지 않는다.
import * as THREE from 'three'
import {groundHeight} from '../world/terrain.js'

// 건물 종류(aKind). 셰이더와 값이 같아야 한다.
export const BK = {LOW: 0, SLAB: 1, TOWER: 2, OFFICE: 3, LANDMARK: 4, HOUSE: 5, ROOFTOP: 6}
export const APT_MIN_H = 20
const LANDMARK_H = 150

// 업종별 간판 글자. OSM POI 분류(cat)에 맞춘다. 마지막 묶음은 POI가 없을 때 고르는 흔한 가게.
const WORDS_BY_CAT = {
  clinic: ['내과', '소아과', '정형외과', '피부과', '이비인후과', '한의원', '안과'],
  dentist: ['치과'],
  pharmacy: ['약국'],
  cafe: ['카페', '커피'],
  restaurant: ['식당', '분식', '치킨', '국밥', '고깃집', '김밥', '중화요리', '돈까스'],
  bar: ['호프', '포차'],
  school: ['학원', '수학학원', '영어학원', '태권도', '피아노'],
  bank: ['은행'],
  mart: ['마트', '편의점', '정육점', '과일'],
  beauty: ['미용실', '네일'],
  bakery: ['베이커리'],
  shop: ['안경', '부동산', '세탁소', '꽃집', '문구', '휴대폰'],
}
export const WORDS = [...new Set(Object.values(WORDS_BY_CAT).flat())]
export const WORD_COLS = 8, WORD_CELL_W = 256, WORD_CELL_H = 64
export const WORD_ROWS = Math.ceil(WORDS.length / WORD_COLS)

function polyArea(pts) {
  let a = 0
  for (let i = 0; i < pts.length - 1; i++) a += pts[i][0] * pts[i + 1][1] - pts[i + 1][0] * pts[i][1]
  return a / 2
}
function centroid(pts) {
  let x = 0, y = 0
  const n = pts.length - 1
  for (let i = 0; i < n; i++) { x += pts[i][0]; y += pts[i][1] }
  return [x / n, y / n]
}
function inPoly(x, y, poly) {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1]
    if (((yi > y) !== (yj > y)) && (x < ((xj - xi) * (y - yi)) / (yj - yi) + xi)) inside = !inside
  }
  return inside
}
/** 발자국의 주축(공분산): {ax, ay(긴 축 단위벡터), long, short(축 방향 길이), cx, cy} */
function principal(pts) {
  const [cx, cy] = centroid(pts)
  let sxx = 0, sxy = 0, syy = 0
  for (let i = 0; i < pts.length - 1; i++) {
    const dx = pts[i][0] - cx, dy = pts[i][1] - cy
    sxx += dx * dx; sxy += dx * dy; syy += dy * dy
  }
  const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy)
  const ax = Math.cos(ang), ay = Math.sin(ang)
  let l0 = Infinity, l1 = -Infinity, s0 = Infinity, s1 = -Infinity
  for (const [x, y] of pts) {
    const l = (x - cx) * ax + (y - cy) * ay, s = -(x - cx) * ay + (y - cy) * ax
    l0 = Math.min(l0, l); l1 = Math.max(l1, l); s0 = Math.min(s0, s); s1 = Math.max(s1, s)
  }
  return {ax, ay, long: l1 - l0, short: s1 - s0, cx: cx + ax * (l0 + l1) / 2 - ay * (s0 + s1) / 2, cy: cy + ay * (l0 + l1) / 2 + ax * (s0 + s1) / 2}
}

/**
 * 건물마다 꾸밈 정보. 반환: Map(building -> {kind, number, numWalls: Map(wallIndex -> {cx, cy, chW}), words: [a, b]})
 */
export function classifyBuildings(world) {
  const out = new Map()
  const complexes = world.complexes ?? []
  const pois = world.pois ?? []
  const wordIndex = new Map(WORDS.map((w, i) => [w, i]))
  const apts = []
  for (const b of world.buildings) {
    const pts = b.pts
    if (pts.length < 4) continue
    const kind = b.kind ?? ''
    const numMatch = /(\d{2,4})\s*동$/.exec(b.name ?? '')
    const residential = kind === 'apartments' || kind === 'residential' || !!numMatch
    let type
    if (b.h >= LANDMARK_H) type = BK.LANDMARK
    else if (b.h >= APT_MIN_H && residential) {
      const pr = principal(pts)
      type = pr.long / Math.max(1, pr.short) >= 2.2 ? BK.SLAB : BK.TOWER
    } else if (b.h >= APT_MIN_H) type = BK.OFFICE
    else if (kind === 'house' || kind === 'detached' || kind === 'residential' || kind === 'apartments') type = BK.HOUSE
    else type = BK.LOW
    const info = {kind: type, number: numMatch ? Number(numMatch[1]) : 0, numWalls: new Map(), words: [-1, -1]}
    out.set(b, info)
    if (type === BK.SLAB || type === BK.TOWER || (type === BK.LANDMARK && residential)) apts.push(b)
    // 간판 글자: 건물 안이나 30m 안의 POI 업종에서 두 개
    if (type === BK.LOW || type === BK.OFFICE) {
      const [cx, cy] = centroid(pts)
      const near = pois.filter(p => (p.p[0] - cx) ** 2 + (p.p[1] - cy) ** 2 < 30 * 30)
      const seed = Math.abs(Math.sin(cx * 12.9898 + cy * 78.233) * 43758.5453) % 1
      near.slice(0, 2).forEach((p, k) => {
        const list = WORDS_BY_CAT[p.cat] ?? WORDS_BY_CAT.shop
        info.words[k] = wordIndex.get(list[Math.floor(((seed * (k + 3.7)) % 1) * list.length)]) ?? -1
      })
    }
  }
  // 동 번호: OSM 이름이 있으면 그 번호. 없으면 같은 단지(이름 있는 단지 폴리곤) 안의 다음 번호를
  // 서→동, 북→남 순서로 이어 붙인다. 단지 밖이고 이름도 없으면 번호 없음.
  const byComplex = new Map()
  for (const b of apts) {
    const [cx, cy] = centroid(b.pts)
    const c = complexes.findIndex(cp => inPoly(cx, cy, cp.pts))
    if (c < 0) continue
    if (!byComplex.has(c)) byComplex.set(c, [])
    byComplex.get(c).push({b, cx, cy})
  }
  for (const list of byComplex.values()) {
    const named = list.map(e => out.get(e.b).number).filter(n => n > 0)
    let next = named.length ? Math.max(...named) + 1 : 101
    list.sort((p, q) => (Math.round(-p.cy / 40) - Math.round(-q.cy / 40)) || (p.cx - q.cx))
    for (const e of list) { const inf = out.get(e.b); if (!inf.number) inf.number = next++ }
  }
  // 번호를 쓸 벽: 판상형은 양 끝 박공벽(법선이 긴 축과 나란한 벽), 타워형은 가장 긴 벽과 그 반대쪽 벽.
  for (const b of apts) {
    const inf = out.get(b)
    if (!inf.number) continue
    const pts = b.pts, pr = principal(pts)
    const ccw = polyArea(pts) > 0
    const walls = []
    for (let i = 0; i < pts.length - 1; i++) {
      const [x1, y1] = pts[i], [x2, y2] = pts[i + 1]
      const len = Math.hypot(x2 - x1, y2 - y1)
      if (len < 6) continue
      const dx = (x2 - x1) / len, dy = (y2 - y1) / len
      const nx = ccw ? dy : -dy, ny = ccw ? -dx : dx                 // 바깥 법선
      walls.push({i, len, nx, ny, cx: (x1 + x2) / 2, cy: (y1 + y2) / 2})
    }
    if (!walls.length) continue
    const score = inf.kind === BK.SLAB
      ? w => Math.abs(w.nx * pr.ax + w.ny * pr.ay) * Math.min(w.len, 20)
      : w => w.len
    walls.sort((p, q) => score(q) - score(p))
    const first = walls[0]
    const second = walls.find(w => w !== first && w.nx * first.nx + w.ny * first.ny < -0.5)
    const digits = String(inf.number).length
    for (const w of [first, second].filter(Boolean)) {
      const chW = Math.min(2.2, (w.len - 1.5) / digits)
      if (chW < 0.9) continue
      inf.numWalls.set(w.i, {cx: w.cx, cy: w.cy, chW})
    }
  }
  return out
}

/** 동 번호 글자(0~9) 아틀라스: 가로 10칸, 흰 글자(알파). 셰이더는 r 채널을 쓴다. */
export function digitAtlas() {
  const W = 64, H = 96
  const c = document.createElement('canvas')
  c.width = W * 10; c.height = H
  const ctx = c.getContext('2d')
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, c.width, c.height)
  ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
  ctx.font = 'bold 88px "Malgun Gothic", "Apple SD Gothic Neo", "Noto Sans KR", sans-serif'
  for (let d = 0; d < 10; d++) ctx.fillText(String(d), W * d + W / 2, H / 2 + 4)
  const t = new THREE.CanvasTexture(c)
  t.generateMipmaps = true
  t.minFilter = THREE.LinearMipmapLinearFilter
  return t
}

/** 간판 글자 아틀라스: WORD_COLS × WORD_ROWS 칸, 흰 글자(알파 = r). */
export function wordAtlas() {
  const c = document.createElement('canvas')
  c.width = WORD_CELL_W * WORD_COLS; c.height = WORD_CELL_H * WORD_ROWS
  const ctx = c.getContext('2d')
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, c.width, c.height)
  ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
  WORDS.forEach((w, i) => {
    const x0 = (i % WORD_COLS) * WORD_CELL_W, y0 = Math.floor(i / WORD_COLS) * WORD_CELL_H
    let size = 46
    const font = () => `bold ${size}px "Malgun Gothic", "Apple SD Gothic Neo", "Noto Sans KR", sans-serif`
    ctx.font = font()
    while (size > 18 && ctx.measureText(w).width > WORD_CELL_W - 24) { size -= 2; ctx.font = font() }
    ctx.fillText(w, x0 + WORD_CELL_W / 2, y0 + WORD_CELL_H / 2 + 2)
  })
  const t = new THREE.CanvasTexture(c)
  t.generateMipmaps = true
  t.minFilter = THREE.LinearMipmapLinearFilter
  return t
}

/**
 * 옥탑(엘리베이터 기계실·계단실) 발자국. 판상형은 긴 축 1/4·3/4 지점에 둘, 타워형은 가운데 하나.
 * 반환: [{pts(닫힌 사각형), h}] — buildBuildings가 지붕 높이 위로 올린다.
 */
export function rooftopBoxes(b, type) {
  const pr = principal(b.pts)
  const boxes = []
  const make = (cx, cy, along, across, h) => {
    const ax = pr.ax, ay = pr.ay, bx = -ay, by = ax
    const p = [[-1, -1], [1, -1], [1, 1], [-1, 1], [-1, -1]].map(([s, t]) =>
      [cx + ax * s * along / 2 + bx * t * across / 2, cy + ay * s * along / 2 + by * t * across / 2])
    if (p.slice(0, 4).every(([x, y]) => inPoly(x, y, b.pts))) boxes.push({pts: polyArea(p) > 0 ? p : p.slice().reverse(), h})
  }
  if (type === BK.SLAB) {
    for (const f of [-0.25, 0.25]) make(pr.cx + pr.ax * pr.long * f, pr.cy + pr.ay * pr.long * f, Math.min(7, pr.long * 0.18), pr.short * 0.55, 3.4)
  } else if (type === BK.TOWER || type === BK.LANDMARK) {
    make(pr.cx, pr.cy, Math.min(8, pr.long * 0.35), Math.min(6, pr.short * 0.35), 4.2)
  }
  return boxes
}

/**
 * 아파트 단지 울타리: 단지 폴리곤을 따라 높이 1.4m 띠(아래 0.45m는 화강석 담, 위는 철제 살),
 * 차도와 만나는 곳은 비워 두고(단지 출입구) 그 양옆에 문주(돌기둥)를 세운다.
 * 울타리는 보기만 한다(충돌 없음): 차는 차도로 단지에 드나든다.
 */
export function buildComplexFences(world) {
  const group = new THREE.Group()
  const complexes = world.complexes ?? []
  if (!complexes.length) return {group, gates: 0}
  const pos = [], uv = [], idx = []
  const posts = []
  const STEP = 2.5, H = 1.4
  let along = 0
  const scratch = []
  const inBuilding = (x, y) => {
    for (const b of world.grid.near(x, y, 2, scratch)) {
      const a = b.aabb
      if (x > a.minX && x < a.maxX && y > a.minY && y < a.maxY && inPoly(x, y, b.pts)) return true
    }
    return false
  }
  for (const cp of complexes) {
    const ring = cp.pts
    const samples = []
    for (let i = 0; i < ring.length - 1; i++) {
      const [x1, y1] = ring[i], [x2, y2] = ring[i + 1]
      const len = Math.hypot(x2 - x1, y2 - y1)
      const n = Math.max(1, Math.ceil(len / STEP))
      for (let k = 0; k < n; k++) {
        const t = k / n
        const x = x1 + (x2 - x1) * t, y = y1 + (y2 - y1) * t
        const road = !!(world.onRoad && world.onRoad(x, y, 2.0))
        samples.push({x, y, road, ok: !road && !inBuilding(x, y)})
      }
    }
    samples.push(samples[0])
    for (let i = 0; i < samples.length - 1; i++) {
      const a = samples[i], b = samples[i + 1]
      const len = Math.hypot(b.x - a.x, b.y - a.y)
      if (a.ok && b.ok) {
        const ga = groundHeight(a.x, -a.y), gb = groundHeight(b.x, -b.y)
        const v = pos.length / 3
        pos.push(a.x, ga, -a.y, b.x, gb, -b.y, a.x, ga + H, -a.y, b.x, gb + H, -b.y)
        uv.push(along, 0, along + len, 0, along, 1, along + len, 1)
        idx.push(v, v + 1, v + 2, v + 1, v + 3, v + 2)
      }
      // 출입구: 울타리가 끊기는 곳 양옆에 문주
      if (a.ok !== b.ok && (a.road || b.road)) { const p = a.ok ? a : b; posts.push([p.x, p.y]) }
      along += len
    }
  }
  if (pos.length) {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
    g.setIndex(idx)
    g.computeVertexNormals()
    // 울타리 무늬: 아래 화강석 담, 위 철제 살(살 사이는 버린다). 분기 없이 마스크만.
    const mat = new THREE.MeshLambertMaterial({color: 0xffffff, side: THREE.DoubleSide})
    mat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vFence;')
        .replace('#include <uv_vertex>', '#include <uv_vertex>\nvFence = uv;')
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vFence;')
        .replace('#include <color_fragment>', `#include <color_fragment>
          {
            float y = vFence.y * ${H.toFixed(2)};
            float wallM = step(y, 0.45);
            float bar = step(fract(vFence.x / 0.14), 0.28);
            float rail = step(abs(y - 1.32), 0.05) + step(abs(y - 0.55), 0.04);
            float keep = max(wallM, max(bar, min(rail, 1.0)));
            if (keep < 0.5) discard;
            vec3 stone = vec3(0.62, 0.60, 0.56) * (0.92 + 0.08 * step(0.5, fract(vFence.x / 1.2)));
            vec3 iron = vec3(0.16, 0.18, 0.17);
            diffuseColor.rgb = mix(iron, stone, wallM);
          }`)
    }
    const fence = new THREE.Mesh(g, mat)
    fence.name = 'complex-fences'
    fence.userData.kind = 'Fence'
    group.add(fence)
  }
  if (posts.length) {
    const pg = new THREE.BoxGeometry(0.7, 2.4, 0.7); pg.translate(0, 1.2, 0)
    const cap = new THREE.BoxGeometry(0.85, 0.12, 0.85); cap.translate(0, 2.46, 0)
    const pm = new THREE.InstancedMesh(pg, new THREE.MeshLambertMaterial({color: 0x9a948a}), posts.length)
    const cm = new THREE.InstancedMesh(cap, new THREE.MeshLambertMaterial({color: 0x5d5a55}), posts.length)
    const m = new THREE.Matrix4()
    posts.forEach(([x, y], i) => { m.makeTranslation(x, groundHeight(x, -y), -y); pm.setMatrixAt(i, m); cm.setMatrixAt(i, m) })
    pm.castShadow = true
    pm.userData.kind = cm.userData.kind = 'Gate'
    group.add(pm, cm)
  }
  return {group, gates: posts.length}
}
