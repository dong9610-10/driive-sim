// 한국식 노면 표시: 차선·중앙선·정지선·화살표는 도로 셰이더 안에서 그린다(도로 메시를 쪼개지 않는다).
//
// buildRoads가 리본 정점마다 두 속성을 넣는다.
//   aMarkA = (횡위치 L m, 진행거리 s m, 간선 길이 len m, 반폭 half m)   L은 a->b 진행 방향 왼쪽이 +
//   aMarkB = (차로 수, 표시 코드, 정지선 s(a쪽), 정지선까지 남은 거리(b쪽))
// 교차로 원판(junction disc)은 half = 0이라 아무 표시도 없다.
//
// 규칙(도로교통법 노면표시를 단순화):
//   - 양방향 도로: 노란 중앙선(4차로 이상 복선, 그 밖은 단선), 흰 점선 차선(3m 칠 5m 빈칸),
//     교차로 앞 30m는 흰 실선(진로변경 제한선), 큰길은 바깥 가장자리 흰 실선.
//   - 분리 도로(상하행이 따로 그려진 일방통행 큰길): 분리대 쪽 노란 복선, 바깥 흰 실선, 흰 점선 차선.
//   - 정지선: 교차로(3갈래 이상) 진입 차로에 흰 실선 0.45m. OSM 횡단보도가 있으면 그 뒤 1m.
//   - 화살표: 정지선 6~11m 앞, 진입 차로가 2개 이상이면 맨 왼쪽은 좌회전, 나머지는 직진.
// 버스전용차로(파란 실선)는 반송동 OSM에 태그가 없어 그리지 않는다.
import {laneCount} from '../world/model.js'

const MAJOR = new Set(['primary', 'secondary', 'tertiary'])
const MARKED = new Set(['primary', 'secondary', 'tertiary', 'residential', 'unclassified'])

export const MARK = {ONEWAY: 1, STOP_A: 2, STOP_B: 4, ARROW_A: 8, ARROW_B: 16, CENTER_SINGLE: 32,
  CENTER_DOUBLE: 64, MEDIAN_LEFT: 128, EDGE_WHITE: 256, ON: 512}

/** 점에서 폴리라인까지: {d, s(시작점에서 진행 거리), side(+왼쪽)} */
function project(pts, x, y) {
  let best = null, acc = 0
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1], [bx, by] = pts[i]
    const vx = bx - ax, vy = by - ay, L = Math.hypot(vx, vy) || 1e-9
    const t = Math.max(0, Math.min(1, ((x - ax) * vx + (y - ay) * vy) / (L * L)))
    const px = ax + vx * t, py = ay + vy * t, d = Math.hypot(x - px, y - py)
    if (!best || d < best.d) best = {d, s: acc + t * L, px, py, ux: vx / L, uy: vy / L}
    acc += L
  }
  return best
}

/**
 * 간선마다 노면 표시 정보, 그리고 횡단보도 목록.
 * 반환: {info: Map(edgeId -> {lanes, code, stopA, stopB}), crosswalks: [{x, y, ux, uy, half, edge}], medianLeft: Set(edgeId)}
 */
export function roadMarkInfo(world) {
  const edges = world.edges
  const nodes = world.nodes ?? []
  const byId = new Map(edges.map(e => [e.id, e]))
  // 교차로 반경: 그 노드에 모이는 가장 넓은 도로의 반폭(도로 원판과 같은 값).
  const radius = nodes.map(n => Math.max(0, ...n.edges.map(id => (byId.get(id)?.width ?? 0) / 2)))
  const degree = nodes.map(n => new Set(n.edges).size)
  // 신호 교차로 진입로
  const signalled = new Set()
  for (const s of world.signalState?.list ?? []) for (const ap of s.approaches ?? []) signalled.add(`${ap.edgeId}:${ap.nodeId}`)

  // 분리 도로: 일방통행 큰길 왼쪽 6~40m 안에 반대 방향으로 나란한 일방통행이 있으면 왼쪽이 분리대다.
  const medianLeft = new Set()
  const oneways = edges.filter(e => e.oneway && MAJOR.has(e.kind))
  for (const e of oneways) {
    const m = e.pts[Math.floor(e.pts.length / 2)], m0 = e.pts[Math.max(0, Math.floor(e.pts.length / 2) - 1)]
    const p = m === m0 ? e.pts[1] : m
    const q = m === m0 ? e.pts[0] : m0
    const ux = (p[0] - q[0]) / (Math.hypot(p[0] - q[0], p[1] - q[1]) || 1), uy = (p[1] - q[1]) / (Math.hypot(p[0] - q[0], p[1] - q[1]) || 1)
    const cx = (p[0] + q[0]) / 2, cy = (p[1] + q[1]) / 2
    for (const o of oneways) {
      if (o === e) continue
      const r = project(o.pts, cx, cy)
      if (!r || r.d > 40 || r.d < 4) continue
      // 반대 방향이고, 진행 방향 왼쪽에 있어야 한다.
      if (r.ux * ux + r.uy * uy > -0.8) continue
      if (-uy * (r.px - cx) + ux * (r.py - cy) > 0) { medianLeft.add(e.id); break }
    }
  }

  // 횡단보도: OSM crossing 점을 가장 가까운 차도(폭 5.5m 이상)에 붙인다.
  const crosswalks = []
  const crossOn = new Map()        // edgeId -> [s ...]
  for (const c of world.crossings ?? []) {
    let best = null
    for (const e of edges) {
      if (e.width < 5.5 || e.pedestrianZone) continue
      const bx0 = Math.min(...e.pts.map(p => p[0])) - 20, bx1 = Math.max(...e.pts.map(p => p[0])) + 20
      if (c[0] < bx0 || c[0] > bx1) continue
      const r = project(e.pts, c[0], c[1])
      if (r.d <= e.width / 2 + 1.5 && (!best || r.d < best.r.d)) best = {e, r}
    }
    if (!best) continue
    const {e, r} = best
    crosswalks.push({x: e.pts[0][0], y: e.pts[0][1], s: r.s, edge: e, ux: r.ux, uy: r.uy, half: e.width / 2})
    if (!crossOn.has(e.id)) crossOn.set(e.id, [])
    crossOn.get(e.id).push(r.s)
  }
  // 횡단보도 중심점(간선 위로 투영한 점)
  for (const cw of crosswalks) {
    const e = cw.edge
    let acc = 0
    for (let i = 1; i < e.pts.length; i++) {
      const [ax, ay] = e.pts[i - 1], [bx, by] = e.pts[i], L = Math.hypot(bx - ax, by - ay)
      if (acc + L >= cw.s || i === e.pts.length - 1) {
        const t = L ? Math.min(1, Math.max(0, (cw.s - acc) / L)) : 0
        cw.x = ax + (bx - ax) * t; cw.y = ay + (by - ay) * t
        break
      }
      acc += L
    }
  }

  // 정지선: 교차로(3갈래 이상)마다 들어오는 진입로를 거꾸로 따라간다. OSM은 교차로 바로 앞에서 도로를
  // 끊어 두는 일이 많아서(2갈래 노드), 교차로에 닿은 간선이 10m짜리 토막일 수 있다. 그래서 2갈래 노드를
  // 지나 30m까지 이어 보고, 횡단보도가 있으면 그 뒤 1m, 없으면 교차로 원판 끝 1.5m 뒤에 정지선을 둔다.
  // 정지선보다 교차로 쪽 토막은 통째로 "교차로 안"이라 아무 표시도 그리지 않는다.
  const CROSS_HALF = 2.0           // 횡단보도 진행 방향 반폭(4m)
  const ends = new Map()           // edgeId -> {A: {stop, flag}, B: {stop, flag}}
  const setEnd = (e, atA, stop, flag) => {
    if (!ends.has(e.id)) ends.set(e.id, {A: {stop: 0, flag: false}, B: {stop: 0, flag: false}})
    const slot = ends.get(e.id)[atA ? 'A' : 'B']
    if (stop > slot.stop) { slot.stop = stop; slot.flag = flag }
  }
  const isMarked = e => MARKED.has(e.kind) && e.width >= 5.5 && !e.pedestrianZone
  nodes.forEach((J, j) => {
    if ((degree[j] ?? 0) < 3) return
    for (const id of new Set(J.edges)) {
      const e0 = byId.get(id)
      if (!e0 || e0.a === e0.b) continue
      // 교차로에서 바깥으로 간선을 따라간다: chain = [{e, atA(교차로 쪽 끝이 a인지), dist(교차로에서 그 끝까지)}]
      const chain = []
      let e = e0, near = j, dist = 0, crossD = Infinity
      for (let hop = 0; hop < 4 && e; hop++) {
        const atA = e.a === near
        chain.push({e, atA, dist})
        for (const cs of crossOn.get(e.id) ?? []) {
          const d = dist + (atA ? cs : e.length - cs)
          if (d < 30 && d < crossD) crossD = d
        }
        if (dist + e.length >= 30) break
        const far = atA ? e.b : e.a
        if ((degree[far] ?? 0) !== 2) break
        const nextId = [...new Set(nodes[far].edges)].find(x => x !== e.id)
        dist += e.length; near = far; e = byId.get(nextId)
      }
      const D = crossD < Infinity ? crossD + CROSS_HALF + 1.0 : (radius[j] ?? 0) + 1.5
      const flag = isMarked(e0) && (MAJOR.has(e0.kind) || signalled.has(`${e0.id}:${j}`))
      for (let k = 0; k < chain.length; k++) {
        const c = chain[k], local = D - c.dist
        if (local < c.e.length * 0.6 || k === chain.length - 1) {
          setEnd(c.e, c.atA, Math.min(local, c.e.length * 0.6), flag && local < c.e.length * 0.6)
          break
        }
        // 정지선이 더 바깥에 있다: 이 토막은 통째로 교차로 안이다.
        setEnd(c.e, c.atA, c.e.length + 1, false)
      }
    }
  })

  const info = new Map()
  for (const e of edges) {
    const lanes = laneCount(e)
    let code = 0
    const marked = isMarked(e)
    if (marked) code |= MARK.ON
    if (e.oneway) code |= MARK.ONEWAY
    if (marked && !e.oneway) code |= (lanes >= 4 ? MARK.CENTER_DOUBLE : MARK.CENTER_SINGLE)
    if (marked && e.oneway && medianLeft.has(e.id)) code |= MARK.MEDIAN_LEFT
    if (marked && MAJOR.has(e.kind)) code |= MARK.EDGE_WHITE
    const {A, B} = ends.get(e.id) ?? {A: {stop: 0, flag: false}, B: {stop: 0, flag: false}}
    // 일방통행은 b 쪽으로만 들어간다.
    if (A.flag && !e.oneway) code |= MARK.STOP_A
    if (B.flag) code |= MARK.STOP_B
    // 화살표는 진입 차로가 둘 이상이고 정지선 앞 12m가 이 간선 안에 있을 때만.
    const inbound = e.oneway ? lanes : Math.max(1, Math.floor(lanes / 2))
    if ((code & MARK.STOP_A) && inbound >= 2 && A.stop + 12 < e.length) code |= MARK.ARROW_A
    if ((code & MARK.STOP_B) && inbound >= 2 && B.stop + 12 < e.length) code |= MARK.ARROW_B
    info.set(e.id, {lanes, code, stopA: A.stop, stopB: B.stop})
  }
  return {info, crosswalks, medianLeft}
}

// --- 셰이더 조각 ---------------------------------------------------------------------------
// 윈도우 크롬은 ANGLE이 GLSL을 HLSL로 바꿔 D3D 컴파일러(fxc)로 굽는다. fxc는 분기(if·삼항·bool)가 많은
// 큰 셰이더에서 몇 초씩 걸리다 실패하고 GL 컨텍스트까지 망가뜨린다(실측). 그래서
//   - 간선마다 같은 값(비트 플래그, 방향별 차로 수, 차로 폭)은 정점 셰이더에서 풀어 varying으로 넘기고
//   - 프래그먼트는 분기 없이 마스크를 곱하는 직선 계산만 한다.
export const MARK_VERTEX_HEAD = `
  attribute vec4 aMarkA; attribute vec4 aMarkB;
  varying vec4 vMarkA; varying vec4 vMarkB; varying vec4 vFlagA; varying vec4 vFlagB; varying vec4 vFlagC;
  float vbit(float c, float k) { return mod(floor(c / k + 0.001), 2.0); }
`
export const MARK_VERTEX_BODY = `
  vMarkA = aMarkA; vMarkB = aMarkB;
  {
    float c = floor(aMarkB.y + 0.5), lanes = floor(aMarkB.x + 0.5);
    float ow = vbit(c, 1.0);
    // 켜짐, 일방통행, 중앙 복선, 중앙 단선
    vFlagA = vec4(vbit(c, 512.0), ow, vbit(c, 64.0), vbit(c, 32.0));
    // 분리대(왼쪽), 바깥 흰 실선, 정지선 b, 정지선 a
    vFlagB = vec4(vbit(c, 128.0), vbit(c, 256.0), vbit(c, 4.0), vbit(c, 2.0));
    // 방향별 차로 수와 차로 폭: 일방통행은 전폭을, 양방향은 반폭을 나눈다.
    float nDir = mix(max(1.0, floor(lanes * 0.5 + 0.001)), max(1.0, lanes), ow);
    float laneW = aMarkA.w * (1.0 + ow) / nDir;
    // 화살표 b, 화살표 a, 차로 수, 차로 폭
    vFlagC = vec4(vbit(c, 16.0), vbit(c, 8.0), nDir, laneW);
  }
`
export const MARK_FRAGMENT_HEAD = `
  varying vec4 vMarkA; varying vec4 vMarkB; varying vec4 vFlagA; varying vec4 vFlagB; varying vec4 vFlagC;
  // 폭 w 띠, 중심 c, 좌표 x (안티앨리어싱 폭 aa)
  float mband(float x, float c, float w, float aa) { return 1.0 - smoothstep(w * 0.5 - aa, w * 0.5 + aa, abs(x - c)); }
  // 직진 화살표(국지 좌표: x 오른쪽 +, y 진행 방향 0..5, 촉은 y=5 쪽)
  float arrowStraight(vec2 p) {
    float shaft = step(abs(p.x), 0.15) * step(0.0, p.y) * step(p.y, 3.4);
    float head = step(3.4, p.y) * step(p.y, 5.0) * step(abs(p.x), (5.0 - p.y) * 0.38);
    return max(shaft, head);
  }
  // 좌회전 화살표: 세로 기둥 끝에서 왼쪽(-x)으로 꺾인다.
  float arrowLeft(vec2 p) {
    float shaft = step(abs(p.x), 0.15) * step(0.0, p.y) * step(p.y, 3.3);
    float arm = step(abs(p.y - 3.15), 0.15) * step(-0.75, p.x) * step(p.x, 0.15);
    float head = step(-1.45, p.x) * step(p.x, -0.75) * step(abs(p.y - 3.15), (p.x + 1.45) * 0.62);
    return max(max(shaft, arm), head);
  }
`
// diffuseColor를 바꾼다. 앞에서 아스팔트 질감이 이미 칠해져 있다. 분기 없음.
export const MARK_FRAGMENT_BODY = `
  {
    float hw = vMarkA.w, L = vMarkA.x, s = vMarkA.y, len = vMarkA.z;
    float aa = max(fwidth(L), 0.004) * 0.8;
    float aas = max(fwidth(s), 0.004) * 0.8;
    float has = step(0.001, hw);
    float stopA = vMarkB.z, stopB = len - vMarkB.w;
    float hasA = step(0.01, vMarkB.z), hasB = step(0.01, vMarkB.w);
    float on = vFlagA.x, ow = vFlagA.y;
    // 교차로 안(정지선 너머)은 표시도 바퀴 자국도 없다.
    float junction = max(hasA * step(s, stopA - 0.25), hasB * step(stopB + 0.25, s));
    float live = has * (1.0 - junction);
    float nDir = vFlagC.z, laneW = max(vFlagC.w, 0.5);
    // v: 기준선(일방통행은 왼쪽 가장자리, 양방향은 중앙선)에서 잰 가로 거리
    float v = mix(abs(L), hw - L, ow);
    float lx = mod(v, laneW) - laneW * 0.5;
    // 바퀴 자국: 차로 중심 양옆 0.85m 띠가 살짝 어둡다.
    float tq = (abs(lx) - 0.85) / 0.32;
    diffuseColor.rgb *= 1.0 - 0.075 * exp(-tq * tq) * live;
    // 이 점의 차로가 b 쪽으로 가는지(일방통행 전부, 양방향은 오른쪽 = L<0)
    float sideB = max(ow, step(L, 0.0));
    float toStop = mix(mix(1e4, s - stopA, hasA), mix(1e4, stopB - s, hasB), sideB);
    float dash = max(step(mod(s, 8.0), 3.0), step(toStop, 30.0) * step(0.0, toStop));
    // 차선(흰 점선, 교차로 앞 30m는 실선)
    float pw = 0.0;
    for (int k = 1; k < 6; k++) {
      float fk = float(k);
      pw = max(pw, mband(v, fk * laneW, 0.15, aa) * step(fk + 0.5, nDir));
    }
    pw *= dash;
    // 중앙선(노랑): 양방향 복선·단선, 분리 도로는 분리대 쪽 복선
    float two = 1.0 - ow;
    float py = vFlagA.z * two * max(mband(L, 0.18, 0.15, aa), mband(L, -0.18, 0.15, aa));
    py = max(py, vFlagA.w * two * mband(L, 0.0, 0.15, aa));
    py = max(py, vFlagB.x * ow * max(mband(v, 0.35, 0.15, aa), mband(v, 0.71, 0.15, aa)));
    // 바깥 가장자리 흰 실선
    float edgeD = mix(hw - abs(L), 2.0 * hw - v, ow);
    pw = max(pw, vFlagB.y * mband(edgeD, 0.35, 0.15, aa));
    pw *= on * live;
    py *= on * live;
    // 정지선(진입 차로만)
    float stopL = max(vFlagB.z * sideB * mband(s, stopB, 0.45, aas), vFlagB.w * (1.0 - sideB) * mband(s, stopA, 0.45, aas));
    pw = max(pw, stopL * on * has);
    // 화살표: 정지선 6~11m 앞, 차로 중심. 맨 왼쪽 차로는 좌회전, 나머지는 직진.
    float lane = floor(v / laneW);
    float lc = (lane + 0.5) * laneW;
    // b로 가는 차로: 진행 방향 오른쪽 = -L. a로 가는 차로: 오른쪽 = +L.
    vec2 pB = vec2(mix(-lc, hw - lc, ow) - L, s - (stopB - 11.0));
    vec2 pA = vec2(L - lc, (stopA + 11.0) - s);
    vec2 pp = mix(pA, pB, sideB);
    float arrowOn = mix(vFlagC.y, vFlagC.x, sideB) * on * has;
    float isLeft = 1.0 - step(0.5, lane);
    pw = max(pw, mix(arrowStraight(pp), arrowLeft(pp), isLeft) * arrowOn);
    // 칠은 조금씩 닳았다.
    float wear = 0.82 + 0.18 * rnoise(vec2(s * 0.9, L * 3.0));
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.90, 0.90, 0.86), clamp(pw, 0.0, 1.0) * wear);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.93, 0.70, 0.16), clamp(py, 0.0, 1.0) * wear);
  }
`
