// 반송동 경계 바깥: 경계 숲, 언덕 위 숲 무리, 논밭.
//
// 맵이 반송동에서 끝나도 세상의 끝처럼 보이지 않게 한다. 세 가지 모두 싸게 만든다.
//   1) 숲 띠: world.boundary.forestRing(경계 밖 72m 선)을 따라 나무 머리가 울퉁불퉁한 띠 메시 하나.
//      충돌은 model.js의 경계 숲(같은 72m 선)이 맡는다. 그려진 숲 = 막히는 숲.
//   2) 언덕 숲: 경계 밖 구릉(tools/fetch-dongtan-terrain.mjs가 올린 땅) 위에 원뿔 나무 InstancedMesh 하나.
//   3) 땅: 지면 재질 셰이더에서 경계 거리 텍스처를 읽어, 숲 바닥과 논밭 무늬를 칠한다(지오메트리 추가 없음).
// 좌표 규칙: 지도 (x, y) -> three (x, h, -y).
import * as THREE from 'three'
import {groundHeight} from '../world/terrain.js'

const hash = (i, j, s = 0) => { const v = Math.sin(i * 127.1 + j * 311.7 + s * 74.7) * 43758.5453; return v - Math.floor(v) }
function noise(x, y, w, s) {
  const gx = x / w, gy = y / w, i = Math.floor(gx), j = Math.floor(gy), u = gx - i, v = gy - j
  const f = t => t * t * (3 - 2 * t)
  const a = hash(i, j, s), b = hash(i + 1, j, s), c = hash(i, j + 1, s), d = hash(i + 1, j + 1, s)
  return (a * (1 - f(u)) + b * f(u)) * (1 - f(v)) + (c * (1 - f(u)) + d * f(u)) * f(v)
}

/** 링을 step m 간격으로 다시 찍는다. */
function resample(ring, step) {
  const out = []
  let carry = 0
  for (let i = 1; i < ring.length; i++) {
    const [ax, ay] = ring[i - 1], [bx, by] = ring[i]
    const L = Math.hypot(bx - ax, by - ay)
    let t = carry
    while (t < L) { out.push([ax + (bx - ax) * t / L, ay + (by - ay) * t / L]); t += step }
    carry = t - L
  }
  return out
}

// 숲 띠 단면: 경계 숲 선에서 바깥으로 [거리 m, 기본 높이 m, 울퉁불퉁 폭 m]. 앞면은 거의 수직이라
// 차에서 보면 숲 가장자리, 위에서 보면 나무 머리로 덮인 띠다.
const BAND = [[0, -1.5, 0], [1.2, 5.5, 2], [3, 10.5, 4.5], [10, 13, 5.5], [20, 14, 6], [34, 13, 6], [50, 12, 5], [64, 8, 3], [72, -2, 0]]
const TRUNK = new THREE.Color(0x2a3221), CROWN_LO = new THREE.Color(0x2c4a29), CROWN_HI = new THREE.Color(0x46703a)

function buildForestBand(ring) {
  const pts = resample(ring, 4)
  const n = pts.length
  if (n < 8) return null
  const rows = BAND.length
  const pos = new Float32Array(n * rows * 3), col = new Float32Array(n * rows * 3)
  const c = new THREE.Color()
  let s = 0
  for (let i = 0; i < n; i++) {
    const p = pts[(i - 1 + n) % n], q = pts[(i + 1) % n]
    const tx = q[0] - p[0], ty = q[1] - p[1], tl = Math.hypot(tx, ty) || 1
    // contour()는 바깥(양수)을 진행 방향 오른쪽에 두고 잇는다. 오른쪽 법선 = (ty, -tx).
    const ox = ty / tl, oy = -tx / tl
    s += i ? Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]) : 0
    for (let r = 0; r < rows; r++) {
      const [off, h, lump] = BAND[r]
      const x = pts[i][0] + ox * off, y = pts[i][1] + oy * off
      // 나무 머리: 따라가는 거리 s와 줄 r로 만든 잡음. 6~9m 간격 혹이 나무 한 그루씩처럼 보인다.
      // 나무 한 그루 폭(약 6m)마다 둥근 머리, 그 위에 큰 굴곡.
      const crowns = Math.abs(Math.sin(s / 3.1 + r * 1.7 + noise(s, r, 17, 9) * 3))
      const bump = lump ? lump * (crowns * 0.65 + noise(s, r * 5.1, 23, 4) * 0.6 - 0.6) : 0
      const k = (i * rows + r) * 3
      pos[k] = x; pos[k + 1] = groundHeight(x, -y) + h + bump; pos[k + 2] = -y
      const lit = r <= 1 ? 0 : Math.min(1, 0.35 + noise(s, r * 9.3, 11, 5) * 0.8)
      c.copy(r === 0 ? TRUNK : CROWN_LO).lerp(CROWN_HI, lit)
      col[k] = c.r; col[k + 1] = c.g; col[k + 2] = c.b
    }
  }
  const idx = []
  for (let i = 0; i < n; i++) {
    const a = i * rows, b = ((i + 1) % n) * rows
    for (let r = 0; r < rows - 1; r++) idx.push(a + r, b + r, a + r + 1, b + r, b + r + 1, a + r + 1)
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  g.setAttribute('color', new THREE.BufferAttribute(col, 3))
  g.setIndex(idx)
  g.computeVertexNormals()
  const m = new THREE.Mesh(g, new THREE.MeshLambertMaterial({vertexColors: true, side: THREE.DoubleSide}))
  m.name = 'boundary-forest'
  m.receiveShadow = true
  return m
}

// 언덕 숲: 경계 밖 FAR_FROM m 너머, 잡음이 높은 곳에만 무리 지어 심는다.
const HILL_STEP = 16, HILL_REACH = 900, MAX_HILL_TREES = 3200
function buildHillTrees(boundary) {
  const {raster} = boundary
  const spots = []
  for (let x = boundary.minX - HILL_REACH; x <= boundary.maxX + HILL_REACH; x += HILL_STEP) {
    for (let y = boundary.minY - HILL_REACH; y <= boundary.maxY + HILL_REACH; y += HILL_STEP) {
      const px = x + (hash(x, y, 1) - 0.5) * HILL_STEP, py = y + (hash(x, y, 2) - 0.5) * HILL_STEP
      // 래스터는 경계 밖 120m에서 값이 멈춘다. 그 값(먼 곳)인 곳만 본다.
      if (raster.sample(px, py) < 118) continue
      const wood = noise(px, py, 420, 7) * 0.7 + noise(px, py, 140, 8) * 0.3
      if (wood < 0.56) continue
      if (hash(px, py, 3) > (wood - 0.5) * 3) continue
      spots.push([px, py, wood])
    }
  }
  spots.sort((a, b) => hash(a[0], a[1], 4) - hash(b[0], b[1], 4))
  spots.length = Math.min(spots.length, MAX_HILL_TREES)
  const geo = new THREE.ConeGeometry(3.2, 10, 7, 1).translate(0, 5, 0)
  const mat = new THREE.MeshLambertMaterial({color: 0xffffff})
  const mesh = new THREE.InstancedMesh(geo, mat, spots.length)
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), p = new THREE.Vector3()
  const c = new THREE.Color()
  spots.forEach(([x, y], i) => {
    const k = 0.75 + hash(x, y, 5) * 0.7
    p.set(x, groundHeight(x, -y) - 0.5, -y); sc.set(k, k * (0.85 + hash(x, y, 6) * 0.4), k)
    m.compose(p, q, sc); mesh.setMatrixAt(i, m)
    mesh.setColorAt(i, c.setHSL(0.27 + hash(x, y, 7) * 0.06, 0.38, 0.18 + hash(x, y, 8) * 0.08))
  })
  mesh.name = 'hill-trees'
  return mesh
}

/** 지면 재질에 경계 밖 칠하기를 넣는다. material은 MeshLambertMaterial. */
export function shadeOutskirtsGround(material, boundary) {
  const {raster} = boundary
  // 부호 거리를 [-120, 120] -> [0, 255]로 담는다(1m 단위 근사, 선형 보간으로 부드럽게).
  const bytes = new Uint8Array(raster.nx * raster.ny * 4)
  for (let k = 0; k < raster.nx * raster.ny; k++) {
    const v = Math.max(0, Math.min(255, Math.round((raster.data[k] + 120) / 240 * 255)))
    bytes[k * 4] = v; bytes[k * 4 + 3] = 255
  }
  const tex = new THREE.DataTexture(bytes, raster.nx, raster.ny, THREE.RGBAFormat, THREE.UnsignedByteType)
  tex.magFilter = THREE.LinearFilter; tex.minFilter = THREE.LinearFilter
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping
  tex.needsUpdate = true
  const uniforms = {
    uSdf: {value: tex},
    // 텍스처 (0,0) 텍셀 중심이 래스터 (minX, minY) 격자점이다.
    uSdfMin: {value: new THREE.Vector2(raster.minX - raster.cell / 2, raster.minY - raster.cell / 2)},
    uSdfSize: {value: new THREE.Vector2(raster.nx * raster.cell, raster.ny * raster.cell)},
    uForestFrom: {value: boundary.forestFrom},
  }
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vOskWorld;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvOskWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;')
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vOskWorld;
        uniform sampler2D uSdf; uniform vec2 uSdfMin; uniform vec2 uSdfSize; uniform float uForestFrom;
        float oskHash(vec2 p){ p = fract(p * vec2(0.1031, 0.1030)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x); }
        float oskNoise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(oskHash(i), oskHash(i + vec2(1,0)), f.x), mix(oskHash(i + vec2(0,1)), oskHash(i + vec2(1,1)), f.x), f.y); }`)
      .replace('vec4 diffuseColor = vec4( diffuse, opacity );', `vec4 diffuseColor = vec4( diffuse, opacity );
        {
          vec2 mp = vec2(vOskWorld.x, -vOskWorld.z);                       // 지도 좌표
          float d = texture2D(uSdf, (mp - uSdfMin) / uSdfSize).r * 240.0 - 120.0;
          if (d > uForestFrom - 6.0) {
            // 숲 바닥(숲 띠 밑과 바로 바깥)
            vec3 floorCol = mix(vec3(0.13, 0.19, 0.11), vec3(0.18, 0.24, 0.13), oskNoise(mp / 9.0));
            // 논밭: 큰 구역마다 방향이 다른 필지 격자(45 x 90m), 논두렁은 어둡게.
            float ang = floor(oskNoise(mp / 700.0) * 4.0) * 0.4 + 0.25;
            mat2 rot = mat2(cos(ang), -sin(ang), sin(ang), cos(ang));
            vec2 fp = rot * mp / vec2(45.0, 90.0);
            vec2 cellId = floor(fp), cellUv = fract(fp);
            float pick = oskHash(cellId + 17.0);
            vec3 field = pick < 0.38 ? vec3(0.33, 0.45, 0.20)              // 벼가 자란 논
                       : pick < 0.62 ? vec3(0.43, 0.52, 0.25)              // 어린 벼
                       : pick < 0.80 ? vec3(0.60, 0.54, 0.31)              // 누런 논
                       : pick < 0.95 ? vec3(0.45, 0.37, 0.25)              // 갈아 놓은 밭
                       : vec3(0.78, 0.80, 0.77);                           // 비닐하우스
            field *= 0.86 + 0.22 * oskNoise(mp / 6.0);
            float bund = step(cellUv.x, 0.035) + step(cellUv.y, 0.02);
            field = mix(field, vec3(0.30, 0.31, 0.20), clamp(bund, 0.0, 1.0) * 0.8);
            // 언덕 숲 무리 밑(언덕 나무를 심는 잡음과 비슷한 곳)은 숲 바닥
            float wood = oskNoise(mp / 420.0) * 0.7 + oskNoise(mp / 140.0) * 0.3;
            field = mix(field, floorCol, smoothstep(0.50, 0.58, wood));
            float far = smoothstep(uForestFrom + 30.0, 118.0, d);
            diffuseColor.rgb = mix(floorCol, field, far);
          }
        }`)
  }
  material.customProgramCacheKey = () => 'outskirts-ground'
  material.needsUpdate = true
}

/**
 * 숲 가장자리에 세울 나무 위치(지도 좌표). scene.js가 도시 나무와 같은 나무 시스템(LOD, 충돌 등록)에 넣는다.
 * 숲 띠 앞(경계 밖 69m)에 촘촘히 한 줄, 띠 앞면(73.5m)에 성기게 한 줄.
 */
export function forestEdgeTrees(boundary) {
  const ring = boundary?.forestRing
  if (!ring?.length) return []
  const out = []
  for (const [off, step, seed] of [[-3, 6.5, 11], [1.5, 11, 12]]) {
    const pts = resample(ring, step)
    const n = pts.length
    for (let i = 0; i < n; i++) {
      const p = pts[(i - 1 + n) % n], q = pts[(i + 1) % n]
      const tx = q[0] - p[0], ty = q[1] - p[1], tl = Math.hypot(tx, ty) || 1
      const jitter = (hash(i, seed, 1) - 0.5) * 2.2, along = (hash(i, seed, 2) - 0.5) * step * 0.5
      const o = off + jitter
      out.push([pts[i][0] + ty / tl * o + tx / tl * along, pts[i][1] - tx / tl * o + ty / tl * along])
    }
  }
  return out
}

/** 경계 숲 띠 + 언덕 숲. world.boundary가 없으면 null. */
export function buildOutskirts(world) {
  const b = world.boundary
  if (!b?.forestRing?.length) return null
  const group = new THREE.Group()
  group.name = 'outskirts'
  const band = buildForestBand(b.forestRing)
  if (band) group.add(band)
  const hills = buildHillTrees(b)
  group.add(hills)
  console.info(`outskirts: forest band ${band ? band.geometry.index.count / 3 : 0} tris along ${b.forestRing.length} contour points, ${hills.count} hill trees`)
  return group
}
