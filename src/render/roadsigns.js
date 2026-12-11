// 한국식 도로 안내 표지판: 큰 교차로 진입로마다 머리 위 문형(ㄱ자) 지주에 파란 판.
// 판에는 그 교차로에서 갈 수 있는 길의 OSM 도로명이 ← 좌회전 / ↑ 직진 / 우회전 → 으로 적힌다.
//
// 성능: 글자는 캔버스 한 장(아틀라스)에 모두 그리고, 지주는 병합 메시 하나, 판은 병합 메시 하나다.
// 표지판 수와 상관없이 그리기 호출 2번.
import * as THREE from 'three'
import {groundHeight} from '../world/terrain.js'

const MAJOR = new Set(['primary', 'secondary', 'tertiary'])
const CELL_W = 512, CELL_H = 128, COLS = 4
const MAX_SIGNS = 48
const PANEL_H = 1.5, PANEL_BOTTOM = 5.4, POLE_R = 0.14

/** 교차로(3갈래 이상) 노드 중 가까운 것(25m 안)끼리 묶는다. 분리 도로 교차로는 노드가 2~4개다. */
function junctionClusters(world) {
  const nodes = world.nodes ?? []
  const deg = nodes.map(n => new Set(n.edges).size)
  const parent = nodes.map((_, i) => i)
  const find = i => (parent[i] === i ? i : (parent[i] = find(parent[i])))
  const big = nodes.map((n, i) => i).filter(i => deg[i] >= 3)
  for (let a = 0; a < big.length; a++) for (let b = a + 1; b < big.length; b++) {
    const A = nodes[big[a]], B = nodes[big[b]]
    if (Math.hypot(A.x - B.x, A.y - B.y) < 25) parent[find(big[a])] = find(big[b])
  }
  const groups = new Map()
  for (const i of big) { const r = find(i); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(i) }
  return [...groups.values()]
}

/** 간선의 한쪽 끝(노드 쪽)에서 거리 d만큼 들어간 점과 그 점의 진행 방향(노드 쪽을 향함). */
function pointFromEnd(e, atA, d) {
  const pts = atA ? e.pts : e.pts.slice().reverse()
  let acc = 0
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1], [bx, by] = pts[i], L = Math.hypot(bx - ax, by - ay) || 1e-9
    if (acc + L >= d || i === pts.length - 1) {
      const t = Math.min(1, (d - acc) / L)
      // pts는 노드에서 바깥으로: 노드를 향하는 방향은 반대
      return {x: ax + (bx - ax) * t, y: ay + (by - ay) * t, dx: -(bx - ax) / L, dy: -(by - ay) / L}
    }
    acc += L
  }
  return null
}

/** 노드에서 나가는 첫 방향(단위 벡터). */
function leaving(e, atA) {
  const p = atA ? e.pts : e.pts.slice().reverse()
  const q = p[Math.min(p.length - 1, 1)]
  // 교차로 원판 안의 짧은 꺾임에 휘둘리지 않게 15m 앞 점을 쓴다.
  const far = pointFromEnd(e, atA, Math.min(15, e.length * 0.9)) ?? {x: q[0], y: q[1]}
  const dx = far.x - p[0][0], dy = far.y - p[0][1], L = Math.hypot(dx, dy) || 1
  return [dx / L, dy / L]
}

function drawPanel(ctx, x0, y0, sign) {
  ctx.fillStyle = '#1d4f9c'
  ctx.fillRect(x0, y0, CELL_W, CELL_H)
  ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 5
  ctx.strokeRect(x0 + 6, y0 + 6, CELL_W - 12, CELL_H - 12)
  const cols = [sign.left, sign.straight, sign.right]
  const cw = (CELL_W - 24) / 3
  ctx.fillStyle = '#ffffff'; ctx.textBaseline = 'middle'; ctx.textAlign = 'center'
  cols.forEach((name, k) => {
    if (!name) return
    const cx = x0 + 12 + cw * k + cw / 2
    // 화살표
    ctx.save()
    ctx.translate(cx, y0 + 40)
    ctx.rotate([-Math.PI / 2, 0, Math.PI / 2][k])
    ctx.beginPath()
    ctx.moveTo(0, -22); ctx.lineTo(14, -6); ctx.lineTo(5, -6); ctx.lineTo(5, 18); ctx.lineTo(-5, 18); ctx.lineTo(-5, -6); ctx.lineTo(-14, -6)
    ctx.closePath(); ctx.fill()
    ctx.restore()
    // 도로명: 칸 폭에 맞춰 글자 크기를 줄인다.
    let size = 30
    ctx.font = `bold ${size}px "Malgun Gothic", "Apple SD Gothic Neo", "Noto Sans KR", sans-serif`
    while (size > 14 && ctx.measureText(name).width > cw - 10) {
      size -= 2
      ctx.font = `bold ${size}px "Malgun Gothic", "Apple SD Gothic Neo", "Noto Sans KR", sans-serif`
    }
    ctx.fillText(name, cx, y0 + 92)
  })
  // 칸 구분선
  ctx.fillRect(x0 + 12 + cw - 1, y0 + 18, 2, CELL_H - 36)
  ctx.fillRect(x0 + 12 + cw * 2 - 1, y0 + 18, 2, CELL_H - 36)
}

/**
 * 표지판을 만든다. marks는 roadMarkInfo(world) 결과(정지선 위치를 쓰려고). 반환 {group, props}.
 * props는 지주 기둥의 충돌 점(부서지지 않음).
 */
export function buildRoadSigns(world, marks) {
  const byId = new Map(world.edges.map(e => [e.id, e]))
  const signs = []
  for (const cluster of junctionClusters(world)) {
    const inCluster = new Set(cluster)
    // 교차로 밖으로 나가는 간선들: {e, node, atA}
    const arms = []
    for (const j of cluster) for (const id of new Set(world.nodes[j].edges)) {
      const e = byId.get(id)
      if (!e || e.bridge) continue
      const atA = e.a === j
      const other = atA ? e.b : e.a
      if (inCluster.has(other)) continue
      arms.push({e, j, atA})
    }
    const named = new Set(arms.filter(a => MAJOR.has(a.e.kind) && a.e.name).map(a => a.e.name))
    if (named.size < 2) continue
    for (const ap of arms) {
      const e = ap.e
      if (!MAJOR.has(e.kind) || !e.name || e.width < 6) continue
      // 교차로로 들어오는 방향이어야 한다(일방통행은 b가 교차로일 때만).
      if (e.oneway && ap.atA) continue
      if (e.length < 40) continue
      const info = marks?.info.get(e.id)
      const stop = info ? (ap.atA ? info.stopA : info.stopB) : 8
      const at = pointFromEnd(e, ap.atA, Math.min(e.length - 5, stop + 22))
      if (!at) continue
      const din = [at.dx, at.dy]
      const pick = {left: null, straight: null, right: null}
      for (const other of arms) {
        if (other === ap || !other.e.name) continue
        if (other.e.oneway && !other.atA) continue          // 교차로로 들어오기만 하는 일방통행으로는 못 간다
        const [ox, oy] = leaving(other.e, other.atA)
        const cross = din[0] * oy - din[1] * ox, dot = din[0] * ox + din[1] * oy
        const ang = Math.atan2(cross, dot)
        if (Math.abs(ang) > 2.6) continue                   // 되돌아가는 방향(유턴)
        const slot = ang > 0.6 ? 'left' : ang < -0.6 ? 'right' : 'straight'
        // 큰길 이름이 우선
        if (!pick[slot] || (MAJOR.has(other.e.kind) && !MAJOR.has(pick[slot].kind))) pick[slot] = {name: other.e.name, kind: other.e.kind}
      }
      const left = pick.left?.name ?? null, straight = pick.straight?.name ?? null, right = pick.right?.name ?? null
      if ([left, straight, right].filter(Boolean).length < 2) continue
      signs.push({e, at, left, straight, right, key: `${left}|${straight}|${right}`})
    }
  }
  // 너무 많으면 큰길 먼저
  const rank = {primary: 0, secondary: 1, tertiary: 2}
  signs.sort((a, b) => rank[a.e.kind] - rank[b.e.kind] || b.e.width - a.e.width)
  // 같은 진입로에 두 번 서지 않게(분리 도로 노드 묶음 때문에) 15m 안 중복 제거
  const chosen = []
  for (const s of signs) {
    if (chosen.length >= MAX_SIGNS) break
    if (chosen.some(c => Math.hypot(c.at.x - s.at.x, c.at.y - s.at.y) < 15)) continue
    chosen.push(s)
  }
  const group = new THREE.Group()
  const props = []
  if (!chosen.length) return {group, props, count: 0}

  // --- 아틀라스: 같은 글귀는 한 칸을 같이 쓴다. 마지막 칸은 판 뒷면(회색). ---
  const keys = [...new Set(chosen.map(s => s.key))]
  const cells = keys.length + 1
  const rows = Math.ceil(cells / COLS)
  const canvas = document.createElement('canvas')
  canvas.width = CELL_W * COLS; canvas.height = CELL_H * rows
  const ctx = canvas.getContext('2d')
  const cellOf = new Map()
  keys.forEach((k, i) => {
    const s = chosen.find(c => c.key === k)
    const x0 = (i % COLS) * CELL_W, y0 = Math.floor(i / COLS) * CELL_H
    drawPanel(ctx, x0, y0, s)
    cellOf.set(k, i)
  })
  const backCell = keys.length
  ctx.fillStyle = '#7d8388'
  ctx.fillRect((backCell % COLS) * CELL_W, Math.floor(backCell / COLS) * CELL_H, CELL_W, CELL_H)
  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.anisotropy = 4
  const uvRect = (i) => {
    const u0 = (i % COLS) * CELL_W / canvas.width, u1 = u0 + CELL_W / canvas.width
    // 캔버스는 위가 0, 텍스처 v는 아래가 0(flipY)
    const v1 = 1 - Math.floor(i / COLS) * CELL_H / canvas.height, v0 = v1 - CELL_H / canvas.height
    // 가장자리 번짐을 막으려고 반 픽셀 안쪽
    const pu = 0.5 / canvas.width, pv = 0.5 / canvas.height
    return [u0 + pu, v0 + pv, u1 - pu, v1 - pv]
  }

  // --- 판(앞면 + 뒷면) ---
  const ppos = [], puv = [], pidx = []
  const quad = (corners, rect) => {
    const v = ppos.length / 3
    for (const c of corners) ppos.push(...c)
    const [u0, v0, u1, v1] = rect
    puv.push(u0, v0, u1, v0, u0, v1, u1, v1)
    pidx.push(v, v + 1, v + 2, v + 1, v + 3, v + 2)
  }
  // --- 지주(병합) ---
  const poleGeoms = []
  for (const s of chosen) {
    const e = s.e, half = e.width / 2
    const [dx, dy] = [s.at.dx, s.at.dy]                 // 진행 방향(교차로 쪽)
    const rx = dy, ry = -dx                             // 진행 방향 오른쪽
    // 진입 차로 가운데 위에 판. 양방향은 오른쪽 절반, 일방통행은 전폭.
    const inW = e.oneway ? e.width : half
    const cOff = e.oneway ? 0 : half / 2
    const pw = Math.min(6.5, Math.max(3.2, inW * 0.85)), ph = PANEL_H
    const cx = s.at.x + rx * cOff, cy = s.at.y + ry * cOff
    const poleOff = half + 0.9
    const px = s.at.x + rx * poleOff, py = s.at.y + ry * poleOff
    const g0 = groundHeight(px, -py)
    const gC = Math.max(g0, groundHeight(cx, -cy))
    const top = gC + PANEL_BOTTOM + ph
    // 기둥
    const pole = new THREE.CylinderGeometry(POLE_R, POLE_R * 1.2, top + 0.3 - g0, 8)
    pole.translate(px, g0 + (top + 0.3 - g0) / 2, -py)
    poleGeoms.push(pole)
    // 가로 팔: 기둥에서 판 왼쪽 끝 너머까지
    const armLen = poleOff - cOff + pw / 2 + 0.3
    const arm = new THREE.BoxGeometry(armLen, 0.22, 0.22)
    arm.rotateY(Math.atan2(ry, rx))                     // 길이 축(x)을 오른쪽 방향(rx, ry)에 맞춘다(지도 y → -z)
    const ax = px - rx * armLen / 2, ay = py - ry * armLen / 2
    arm.translate(ax, top + 0.1, -ay)
    poleGeoms.push(arm)
    // 판: 다가오는 차를 보는 면(법선 = -진행 방향). 왼쪽 끝 → 오른쪽 끝(운전자 기준).
    const lx = cx - rx * pw / 2, ly = cy - ry * pw / 2, Rx = cx + rx * pw / 2, Ry = cy + ry * pw / 2
    const ofs = 0.06
    const f = (x, y, h) => [x - dx * ofs, h, -(y - dy * ofs)]
    const b = (x, y, h) => [x + dx * ofs, h, -(y + dy * ofs)]
    const yb = top - ph, yt = top
    quad([f(lx, ly, yb), f(Rx, Ry, yb), f(lx, ly, yt), f(Rx, Ry, yt)], uvRect(cellOf.get(s.key)))
    quad([b(Rx, Ry, yb), b(lx, ly, yb), b(Rx, Ry, yt), b(lx, ly, yt)], uvRect(backCell))
    props.push({x: px, y: py, kind: 'bollard', r: 0.2})
  }
  const pg = new THREE.BufferGeometry()
  pg.setAttribute('position', new THREE.Float32BufferAttribute(ppos, 3))
  pg.setAttribute('uv', new THREE.Float32BufferAttribute(puv, 2))
  pg.setIndex(pidx)
  pg.computeVertexNormals()
  const panels = new THREE.Mesh(pg, new THREE.MeshLambertMaterial({map: tex}))
  panels.name = 'guide-sign-panels'
  panels.userData.kind = 'Sign'
  // 기둥 병합
  const merged = mergeSimple(poleGeoms)
  const poles = new THREE.Mesh(merged, new THREE.MeshLambertMaterial({color: 0x8a9096}))
  poles.name = 'guide-sign-poles'
  poles.castShadow = true
  poles.userData.kind = 'Sign'
  group.add(panels, poles)
  return {group, props, count: chosen.length,
    signs: chosen.map(c => ({x: c.at.x, y: c.at.y, dx: c.at.dx, dy: c.at.dy, text: c.key}))}
}

/** position + normal만 이어 붙이는 간단 병합(인덱스 없는 삼각형). */
function mergeSimple(geoms) {
  const pos = [], nor = []
  for (const g0 of geoms) {
    const g = g0.index ? g0.toNonIndexed() : g0
    pos.push(...g.attributes.position.array)
    nor.push(...g.attributes.normal.array)
  }
  const out = new THREE.BufferGeometry()
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3))
  return out
}
