// 반송동 경계: 지도 좌표(XY, +Y 북쪽) 폴리곤 하나와 그 둘레의 거리 계산.
//
// 순수 모듈이다(Three.js 없음). tools/fetch-city.mjs가 도로·건물을 자를 때, model.js가 경계 숲(충돌)을
// 심을 때, car.js가 차를 되돌릴 때, 렌더러가 바깥 배경을 칠할 때 모두 같은 함수를 쓴다. 경계를 두 군데서
// 따로 계산하면 그려진 숲과 막히는 선이 어긋난다(INTERFACES.md §3 boundary).
//
// 부호 거리(signed distance): 경계 안은 음수, 밖은 양수, 단위 m.

/** 더글러스-포이커 단순화. 닫힌 링(첫 점 = 끝 점)도 그대로 받는다. */
export function simplify(pts, tol) {
  if (pts.length < 3) return pts.slice()
  const keep = new Uint8Array(pts.length)
  keep[0] = keep[pts.length - 1] = 1
  const stack = [[0, pts.length - 1]]
  while (stack.length) {
    const [s, e] = stack.pop()
    const [ax, ay] = pts[s], [bx, by] = pts[e]
    const vx = bx - ax, vy = by - ay, L = Math.hypot(vx, vy)
    let best = -1, bi = -1
    for (let i = s + 1; i < e; i++) {
      const [px, py] = pts[i]
      const d = L > 1e-9 ? Math.abs(vx * (ay - py) - (ax - px) * vy) / L : Math.hypot(px - ax, py - ay)
      if (d > best) { best = d; bi = i }
    }
    if (best > tol) { keep[bi] = 1; stack.push([s, bi], [bi, e]) }
  }
  return pts.filter((_, i) => keep[i])
}

const CELL = 64          // 선분 격자 칸 크기(m)
const FAR = 2000         // 이보다 먼 거리는 정확히 재지 않는다(배경 칠하기에도 충분)

/**
 * 링 하나로 경계 객체를 만든다. ring은 [[x, y], ...], 닫혀 있지 않아도 된다.
 * 돌려주는 것: {ring, minX, minY, maxX, maxY, inside(x, y), distance(x, y), sdf(x, y), nearest(x, y)}
 */
export function makeBoundary(input) {
  const ring = input.slice()
  if (ring.length && (ring[0][0] !== ring.at(-1)[0] || ring[0][1] !== ring.at(-1)[1])) ring.push(ring[0])
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const [x, y] of ring) {
    if (x < minX) minX = x; if (x > maxX) maxX = x
    if (y < minY) minY = y; if (y > maxY) maxY = y
  }
  const segs = []
  for (let i = 1; i < ring.length; i++) {
    const [ax, ay] = ring[i - 1], [bx, by] = ring[i]
    if (ax === bx && ay === by) continue
    segs.push([ax, ay, bx, by])
  }
  // 거리용: 선분을 지나는 칸마다 등록한다.
  const cells = new Map()
  const key = (cx, cy) => cx * 100003 + cy
  for (const s of segs) {
    const cx0 = Math.floor(Math.min(s[0], s[2]) / CELL), cx1 = Math.floor(Math.max(s[0], s[2]) / CELL)
    const cy0 = Math.floor(Math.min(s[1], s[3]) / CELL), cy1 = Math.floor(Math.max(s[1], s[3]) / CELL)
    for (let cx = cx0; cx <= cx1; cx++) for (let cy = cy0; cy <= cy1; cy++) {
      const k = key(cx, cy), b = cells.get(k)
      if (b) b.push(s); else cells.set(k, [s])
    }
  }
  // 안팎 판정용: y 띠마다 그 띠를 지나는 선분만 모아 둔다(+x 방향 반직선 교차 수).
  const BAND = 16, bandY0 = Math.floor(minY / BAND)
  const bands = Array.from({length: Math.floor(maxY / BAND) - bandY0 + 1}, () => [])
  for (const s of segs) {
    const b0 = Math.floor(Math.min(s[1], s[3]) / BAND) - bandY0, b1 = Math.floor(Math.max(s[1], s[3]) / BAND) - bandY0
    for (let b = b0; b <= b1; b++) bands[b].push(s)
  }

  function inside(x, y) {
    if (x < minX || x > maxX || y < minY || y > maxY) return false
    const list = bands[Math.floor(y / BAND) - bandY0]
    if (!list) return false
    let c = false
    for (const [ax, ay, bx, by] of list) {
      if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) c = !c
    }
    return c
  }

  let nx = 0, ny = 0       // nearest()가 마지막으로 찾은 점
  const segDist2 = (s, x, y) => {
    const vx = s[2] - s[0], vy = s[3] - s[1]
    const t = Math.max(0, Math.min(1, ((x - s[0]) * vx + (y - s[1]) * vy) / (vx * vx + vy * vy)))
    const px = s[0] + vx * t, py = s[1] + vy * t
    return [(x - px) ** 2 + (y - py) ** 2, px, py]
  }
  /** 경계선까지의 거리(부호 없음). limit(기본 FAR)보다 멀면 limit. 가장 가까운 점은 nearest()로 읽는다. */
  function distance(x, y, limit = FAR) {
    const cx = Math.floor(x / CELL), cy = Math.floor(y / CELL)
    let best = Infinity
    const maxR = Math.ceil(limit / CELL)
    for (let r = 0; r <= maxR; r++) {
      for (let i = -r; i <= r; i++) for (let j = -r; j <= r; j++) {
        if (Math.max(Math.abs(i), Math.abs(j)) !== r) continue
        const b = cells.get(key(cx + i, cy + j))
        if (!b) continue
        for (const s of b) {
          const [d2, px, py] = segDist2(s, x, y)
          if (d2 < best) { best = d2; nx = px; ny = py }
        }
      }
      // r칸 고리까지 다 봤으면 (r * CELL)보다 가까운 선분은 더 없다.
      if (best <= (r * CELL) ** 2) break
    }
    return best === Infinity ? limit : Math.min(Math.sqrt(best), limit)
  }
  const sdf = (x, y, limit) => (inside(x, y) ? -1 : 1) * distance(x, y, limit)
  /** distance()/sdf()를 부른 직후, 경계선 위 가장 가까운 점. */
  const nearest = () => [nx, ny]

  return {ring, minX, minY, maxX, maxY, inside, distance, sdf, nearest}
}

/**
 * 부호 거리 래스터. 셀 중심이 아니라 격자점 표본: data[j * nx + i]는 (minX + i*cell, minY + j*cell).
 * sample(x, y)는 쌍선형 보간. 렌더러가 텍스처로 올리고, 등고선(contour)도 이걸로 뽑는다.
 */
export function sdfRaster(boundary, box, cell, limit = FAR) {
  const nx = Math.ceil((box.maxX - box.minX) / cell) + 1
  const ny = Math.ceil((box.maxY - box.minY) / cell) + 1
  const data = new Float32Array(nx * ny)
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    data[j * nx + i] = boundary.sdf(box.minX + i * cell, box.minY + j * cell, limit)
  }
  const sample = (x, y) => {
    const fx = Math.max(0, Math.min(nx - 1.001, (x - box.minX) / cell))
    const fy = Math.max(0, Math.min(ny - 1.001, (y - box.minY) / cell))
    const i = Math.floor(fx), j = Math.floor(fy), u = fx - i, v = fy - j
    const a = data[j * nx + i], b = data[j * nx + i + 1], c = data[(j + 1) * nx + i], d = data[(j + 1) * nx + i + 1]
    return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v
  }
  return {nx, ny, minX: box.minX, minY: box.minY, cell, data, sample}
}

/**
 * 래스터에서 level 등고선을 marching squares로 뽑아 가장 긴 닫힌 고리를 돌려준다.
 * 경계를 바깥으로 level m 민 선(오프셋 링)이 필요할 때 쓴다. 오목한 곳에서 꼭짓점을 법선으로 밀면
 * 선이 꼬이는데, 등고선은 그런 꼬임이 생기지 않는다.
 */
export function contour(raster, level) {
  const {nx, ny, data, cell, minX, minY} = raster
  const v = (i, j) => data[j * nx + i] - level
  // 칸 변 위의 교차점을 문자열 키로 이어 붙인다. 변 id: 가로변 h:i:j(아래쪽), 세로변 v:i:j(왼쪽)
  const pt = (id) => {
    const [t, si, sj] = id.split(':'), i = +si, j = +sj
    if (t === 'h') { const a = v(i, j), b = v(i + 1, j), u = a / (a - b); return [minX + (i + u) * cell, minY + j * cell] }
    const a = v(i, j), b = v(i, j + 1), u = a / (a - b); return [minX + i * cell, minY + (j + u) * cell]
  }
  const next = new Map()
  for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    const a = v(i, j) > 0, b = v(i + 1, j) > 0, c = v(i + 1, j + 1) > 0, d = v(i, j + 1) > 0
    const code = (a ? 1 : 0) | (b ? 2 : 0) | (c ? 4 : 0) | (d ? 8 : 0)
    if (code === 0 || code === 15) continue
    const S = `h:${i}:${j}`, E = `v:${i + 1}:${j}`, N = `h:${i}:${j + 1}`, W = `v:${i}:${j}`
    // 바깥(양수)을 오른쪽에 두는 방향으로 잇는다.
    // 안장점(5, 10)은 양수 모서리를 하나씩 따로 잘라 낸다(1+4, 2+8과 같다).
    const pairs = {1: [[W, S]], 2: [[S, E]], 3: [[W, E]], 4: [[E, N]], 5: [[W, S], [E, N]], 6: [[S, N]], 7: [[W, N]],
      8: [[N, W]], 9: [[N, S]], 10: [[S, E], [N, W]], 11: [[N, E]], 12: [[E, W]], 13: [[E, S]], 14: [[S, W]]}[code]
    for (const [p, q] of pairs) next.set(p, q)
  }
  let best = []
  const seen = new Set()
  for (const start of next.keys()) {
    if (seen.has(start)) continue
    const loop = []
    let k = start
    while (k && !seen.has(k)) { seen.add(k); loop.push(pt(k)); k = next.get(k) }
    if (k === start && loop.length > best.length) best = loop
  }
  if (best.length) best.push(best[0])
  return best
}

/** 링의 둘레(m). */
export function ringLength(ring) {
  let L = 0
  for (let i = 1; i < ring.length; i++) L += Math.hypot(ring[i][0] - ring[i - 1][0], ring[i][1] - ring[i - 1][1])
  return L
}
