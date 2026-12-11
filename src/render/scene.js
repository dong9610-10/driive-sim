// The world, rendered. Consumes the derived model (INTERFACES.md §3) and returns the scene
// handshake (§5, as amended in the telegraph): {scene, camera, renderer, update(dt, gameHours),
// follow(target), makeCar(tint)}. Pedestrians are wholly the simulation's (one InstancedMesh).
//
// The whole city draws in under twenty calls on purpose — buildings are ONE merged geometry with
// procedural facades in the shader, roads one, trees one instanced mesh, lamps a pole instance
// plus one Points for the glows. "Extraordinary" here is art direction, not asset weight: the
// night frame with six thousand individually lit windows is the shot, and it costs one material.
import * as THREE from 'three';
import {ROAD_KINDS, PROP_KINDS} from '../world/model.js';
import {buildWater, waterPatchRegions} from './water.js';
import {setRefineRegions} from './terrain-mesh.js';
import {buildBridges} from './bridges.js';
import {groundGeometry, drapeGeometry} from './terrain-mesh.js';
import {buildOutskirts, shadeOutskirtsGround, forestEdgeTrees} from './outskirts.js';
import {buildRoadSigns} from './roadsigns.js';
import {classifyBuildings, rooftopBoxes, digitAtlas, wordAtlas, buildComplexFences, BK, APT_MIN_H, WORDS, WORD_COLS, WORD_ROWS} from './buildingdress.js';
import {roadMarkInfo, MARK_VERTEX_HEAD, MARK_VERTEX_BODY, MARK_FRAGMENT_HEAD, MARK_FRAGMENT_BODY} from './roadmarks.js';
import {makeCar, makeCarFleet} from './car.js';
import {buildDecorations, buildSignals} from './decor.js';
import {propSpot, shoveClear, inFootprint, PROP_CLEAR} from './clearance.js';
import {createSiting} from './siting.js';
import {makeBollards, makeBins, makeBenches, makeShelters, makeKoreanShelters, makeBikeRacks, makeSignPosts, makePlanters, makeHydrants} from './streetprops.js';
import {createDestruction} from './debris.js';
import {buildTownhouseRow} from './townhouse.js';
import {buildFindel} from './airport.js';
import {buildParks} from './parks.js';
import {setHeightfield, setWaterPatches, groundHeight, minGroundUnder, seatGroundUnder, hasTerrain, surfaceHeight} from '../world/terrain.js';
import {makeDog, makePigeonFleet} from './critters.js';
import {EffectComposer} from 'three/examples/jsm/postprocessing/EffectComposer.js';
import {RenderPass} from 'three/examples/jsm/postprocessing/RenderPass.js';
import {UnrealBloomPass} from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import {OutputPass} from 'three/examples/jsm/postprocessing/OutputPass.js';
export {makeCar, makeCarFleet};
// Re-export the terrain seam so the physics half (main.js / game/*) can import ground height from
// one place without reaching into world/terrain.js directly.
export {groundHeight, groundNormal, hasTerrain} from '../world/terrain.js';

// Load the baked heightfield at MODULE scope, before createScene runs. main.js awaits city.json at
// top level and imports this module first, so an ES top-level await here resolves before the scene
// is built — meaning the ground, roads and buildings can all be seated on real terrain from frame 1.
// If the file is missing the game simply stays flat (groundHeight returns 0).
try {
  const hf = await fetch('/data/heightfield.json').then(r => r.ok ? r.json() : null);
  if (hf) setHeightfield(hf);
} catch { /* flat world */ }
// 물: OSM 원본과 지형 패치(INTERFACES.md §5). 패치는 setHeightfield 직후, 지형 설정·장면 생성 전에
// 설치해야 물리(groundHeight)와 화면이 처음부터 같은 땅을 본다. 패치 범위는 지면·도로 메시를 세분할
// 곳으로 terrain-mesh에도 알린다. 둘은 항상 같이 켜진다.
let WATER_OSM = null, WATER_PATCHES = [];
try {
  const [osm, patches] = await Promise.all(['/data/water-osm.json', '/data/water-patches.json']
    .map(u => fetch(u).then(r => r.ok ? r.json() : null)));
  WATER_OSM = osm;
  if (hasTerrain() && Array.isArray(patches) && patches.length) {
    WATER_PATCHES = patches;
    setWaterPatches(patches);
    setRefineRegions(waterPatchRegions(patches));
  }
} catch { /* no water data: nothing is drawn and the terrain stays unpatched */ }

// ---------------------------------------------------------------------------
// Palette — one place, so dawn/dusk ramps stay coherent instead of per-feature.
const SKY = {
  night: {top: 0x0b1026, bottom: 0x1a2342, sun: 0xbfd4ff, ambient: 0x27304d, fog: 0x121a33},
  dawn:  {top: 0x2a3c6e, bottom: 0xd98a5a, sun: 0xffc9a3, ambient: 0x6a6a8a, fog: 0x8a7a8a},
  day:   {top: 0x77aee8, bottom: 0xcfe6f5, sun: 0xfff4d6, ambient: 0x9fb4cf, fog: 0xcfdcea},
  dusk:  {top: 0x352a63, bottom: 0xd4581f, sun: 0xff8f4d, ambient: 0x6d5570, fog: 0x8a5f52},
};
const LERP = (a, b, t) => a + (b - a) * t;
const mixColor = (out, a, b, t) => out.setRGB(
  LERP(((a >> 16) & 255) / 255, ((b >> 16) & 255) / 255, t),
  LERP(((a >> 8) & 255) / 255, ((b >> 8) & 255) / 255, t),
  LERP((a & 255) / 255, (b & 255) / 255, t),
);

// Piecewise day phases: hour -> [phaseA, phaseB, t]. Blue hour lives at 5-7 and 18-20.
function skyPhase(h) {
  if (h < 5) return ['night', 'night', 0];
  if (h < 7) return ['night', 'dawn', (h - 5) / 2];
  if (h < 9) return ['dawn', 'day', (h - 7) / 2];
  if (h < 17) return ['day', 'day', 0];
  if (h < 19) return ['day', 'dusk', (h - 17) / 2];
  if (h < 21) return ['dusk', 'night', (h - 19) / 2];
  return ['night', 'night', 0];
}

// ---------------------------------------------------------------------------
export function createScene(world) {
  // Draw distance is a knob: the merged city meshes cannot be per-triangle culled, so the lever
  // that actually moves fill+vertex cost is how far we draw at all. Fog hides the cut edge, the
  // far plane refuses to draw past it — the cull the merged geometry cannot do for itself.
  const DRAW = 1100;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x77aee8);
  // Exponential fog reads more atmospheric than linear and hides the low-poly horizon; density
  // is nudged up at night and further in rain from update(). Sky-bottom colour so they meet.
  scene.fog = new THREE.FogExp2(0x121a33, 0.0016);

  const camera = new THREE.PerspectiveCamera(62, 1, 0.5, DRAW + 400);
  camera.position.set(0, 60, 80);

  const renderer = new THREE.WebGLRenderer({antialias: true, powerPreference: 'high-performance'});
  // Cap below devicePixelRatio (2 on this MacBook): ~2.3x fewer shaded pixels, invisible at 16".
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;

  // --- sky dome: gradient in a shader, driven per frame by uniforms -------------------------
  const skyUniforms = {
    topColor: {value: new THREE.Color(SKY.night.top)},
    bottomColor: {value: new THREE.Color(SKY.night.bottom)},
    sunDir: {value: new THREE.Vector3(0, 1, 0)},
    sunColor: {value: new THREE.Color(SKY.night.sun)},
    // Angular size of the sun, as (1 - cos r). 0.02 put the disc at an 11.5° RADIUS — 23° across,
    // forty times the real sun — which read as a white dome parked on the horizon rather than as a
    // sun at all. 0.0008 is about 4.6° across: still generous so it survives the bloom pass, but
    // unmistakably a sun.
    sunSize: {value: 0.0008},
    uTime: {value: 0},
    cloudTint: {value: new THREE.Color(0xffffff)},
    cloudAmount: {value: 0.5},
  };
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(DRAW + 300, 24, 12),
    new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, fog: false,
      uniforms: skyUniforms,
      vertexShader: `varying vec3 vPos; void main(){ vPos = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
      fragmentShader: `
        uniform vec3 topColor, bottomColor, sunColor, sunDir, cloudTint;
        uniform float sunSize, uTime, cloudAmount; varying vec3 vPos;
        float chash(vec2 p){ p = fract(p * vec2(0.1031, 0.1030)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x); }
        float vnoise(vec2 p){
          vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(chash(i), chash(i + vec2(1,0)), f.x), mix(chash(i + vec2(0,1)), chash(i + vec2(1,1)), f.x), f.y);
        }
        float fbm(vec2 p){ return 0.6 * vnoise(p) + 0.3 * vnoise(p * 2.13 + 7.7) + 0.12 * vnoise(p * 4.7 + 19.1); }
        void main(){
          vec3 d = normalize(vPos);
          float h = clamp(d.y * 0.5 + 0.5, 0.0, 1.0);
          vec3 col = mix(bottomColor, topColor, pow(h, 0.8));
          // cloud layer: sample fbm on the dome projected to a plane, drift with time
          if (d.y > 0.02) {
            vec2 cp = d.xz / (d.y + 0.22);
            float cl = fbm(cp * 1.6 + vec2(uTime * 0.011, uTime * 0.004));
            float cover = smoothstep(0.52, 0.78, cl) * cloudAmount;
            float horizonFade = smoothstep(0.02, 0.18, d.y);
            col = mix(col, cloudTint, cover * horizonFade * 0.85);
          }
          float s = max(dot(d, normalize(sunDir)), 0.0);
          col += sunColor * smoothstep(1.0 - sunSize, 1.0 - sunSize * 0.35, s);       // disc
          // Two-part glow. pow(s, 6.0) alone was still a quarter-bright forty-odd degrees away, so
          // the "halo" whitewashed a third of the sky into the dome. A tight corona does the work
          // of reading as glare; a very faint wide term keeps the air near the sun warm.
          col += sunColor * 0.55 * pow(s, 280.0);                                     // corona
          col += sunColor * 0.06 * pow(s, 8.0);                                       // sky scatter
          gl_FragColor = vec4(col, 1.0);
        }`,
    })
  );
  sky.name = 'sky';
  scene.add(sky);

  // --- lights ------------------------------------------------------------------------------
  const ambient = new THREE.AmbientLight(0x27304d, 0.9);
  const hemi = new THREE.HemisphereLight(0x3a4a7a, 0x14161d, 0.5);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xffffff, 0.0);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.near = 10; sun.shadow.camera.far = 900;
  const D = 220; // tight frustum, re-anchored by follow()
  Object.assign(sun.shadow.camera, {left: -D, right: D, top: D, bottom: -D});
  sun.shadow.bias = -0.0004;
  scene.add(ambient, sun, sun.target);

  const ground = new THREE.Mesh(groundGeometry(), new THREE.MeshLambertMaterial({color: 0x49505b}));
  ground.name = 'terrain';
  ground.receiveShadow = true;
  // 반송동 경계 밖은 숲 바닥과 논밭으로 칠한다(src/render/outskirts.js).
  if (world.boundary) shadeOutskirtsGround(ground.material, world.boundary);
  scene.add(ground);

  // World axes: model is XY with +Y north; Three ground is XZ. Mapping used EVERYWHERE:
  // three.x = model.x, three.z = -model.y, so north points into -Z and the map reads like a map.
  const toV3 = (p, y = 0) => new THREE.Vector3(p[0], y, -p[1]);

  // --- roads: one geometry of triangulated ribbons -----------------------------------------
  // --- parcels: the land, under everything. Built FIRST so the tarmac paints over it.
  const parcels = buildParcels(world);
  scene.add(parcels.group);
  scene.userData.parcels = parcels;
  // --- roads: one geometry of triangulated ribbons -----------------------------------------
  const landRoads = {...world, edges: world.edges.filter(e => !e.bridge)};
  // 한국식 노면 표시 정보(차로 수, 중앙선, 정지선, 화살표, 횡단보도). 도로 셰이더와 횡단보도 데칼이 같이 쓴다.
  const marks = roadMarkInfo(landRoads);
  const roads = buildRoads(landRoads, marks);
  // 오프셋을 넘기지 않는다: 리본(+0.02)과 원판(+0.015)이 각자 높이를 지켜야 리본 위 차선이 안 깜빡인다.
  drapeGeometry(roads.geometry);
  roads.name = 'roads';
  scene.add(roads);
  // --- sidewalks: raised kerb + pavement strip on both sides of every drivable road. Purely
  // visual (Padawan's car collides only with footprints + point obstacles, never the ground, so a
  // 0.15m lip is invisible to physics). His pedestrians already stand at half-width+1.4 — dead
  // centre of this strip — so they land on it with no re-routing. -----------------------------
  const sidewalks = buildSidewalks(landRoads, marks);
  drapeGeometry(sidewalks.geometry);
  sidewalks.name = 'sidewalks';
  scene.add(sidewalks);
  // --- road markings: centre dashes + zebra crossings, one mesh floating on the tarmac ------
  const markings = buildMarkings(landRoads, marks);
  drapeGeometry(markings.geometry, 0.05);
  markings.name = 'markings';
  scene.add(markings);
  // --- 큰 교차로의 파란 도로 안내 표지판(OSM 도로명). 지주 기둥은 아래에서 충돌 소품으로 등록한다.
  const roadSigns = buildRoadSigns(landRoads, marks);
  scene.add(roadSigns.group);
  console.info(`guide signs: ${roadSigns.count}`);
  window.__props = Object.assign(window.__props ?? {}, {guideSigns: roadSigns.signs});
  scene.add(buildBridges(world));
  // --- city dressing + signal heads --------------------------------------------------------
  const decor = buildDecorations(world);
  scene.add(decor.group);
  const neon = decor.group.userData.neon;
  // --- fountain jets: one Points cloud over all real fountains, arcing water stepped in update()
  const fountainJets = buildFountainJets(world.fountains ?? []);
  if (fountainJets) scene.add(fountainJets.points);
  // --- buildings: ONE merged geometry, procedural facade shader ----------------------------
  const buildings = buildBuildings(world);
  scene.add(buildings.mesh);
  // --- 아파트 단지 울타리와 출입구 문주(이름 있는 단지 폴리곤을 따라, 보기 전용) ---------------
  const fences = buildComplexFences(world);
  scene.add(fences.group);
  console.info(`complex fences: ${world.complexes?.length ?? 0} complexes, ${fences.gates} gate posts`);
  // --- green + water, flat tinted fills ----------------------------------------------------
  scene.add(buildPolys(world.green, 0x2e4a33, 0));
  // --- water: OSM 영역(섬 포함)과 물길(public/data/water-osm.json). 패치된 고인 물은 수위에 평평하게,
  // 하천과 패치에서 빠진 영역은 지형을 따라, 물길 선은 종류별 폭의 띠로(src/render/water.js).
  // 예전에는 city.json의 water 점열을 넓이로 걸러 다각형으로 칠했는데, 닫히지 않은 선까지 면으로 채워
  // 삼각형 조각이 튀어나왔다. world.water는 siting.js(소품 배치 회피)가 계속 쓴다.
  const water = buildWater(WATER_OSM, WATER_PATCHES);
  scene.add(water.group);
  // --- dress big bare plazas: real squares of open asphalt look unnaturally empty. Scatter grass
  // patches + planters in each big square's outer ring, skipping anything near a building or off the
  // road grid, so the middle stays drivable but the emptiness is broken up. -----------------------
  const dressing = buildOpenSpaceDressing(world);
  dressing.name = 'openSpaceDressing';
  scene.add(dressing);
  // 룩셈부르크 이스터에그(스파이더맨·헐크·공룡·스톰트루퍼)와 랜드마크(성당·황금 여신상·붉은 다리)는
  // 룩셈부르크 좌표에 박혀 있어 반송동에서는 엉뚱한 곳에 생겼다. 빼 두었다(eastereggs.js는 남김).
  const eggs = null;
  // --- trees: instanced broadleaf, real crowns + bark; the 2,467 mapped city trees ----------
  // Clear any tree that would grow ON TOP of a landmark — a broadleaf crown planted at the
  // cathedral or the Gëlle Fra hides the very thing it stands next to. These are the two anchored
  // monument positions (true projected coords); keep everything else exactly as surveyed.
  const LANDMARKS = [];   // [x, y, clear-radius] — 반송동에는 나무를 비울 기념물이 없다
  // Drop any OSM tree that stands ON a carriageway — ~15% of them fall within a road's width from
  // mapping imprecision, and a tree growing out of the road you're driving on is the worst artifact.
  // Test against the drivable edges' half-width (+0.5m margin) using the world's broad phase.
  const onRoad = (tx, ty) => {
    for (const e of world.edges) {
      if (!e.width) continue;
      const hw = e.width / 2 + 0.5;
      for (let i = 0; i < e.pts.length - 1; i++) {
        const [ax, ay] = e.pts[i], [bx, by] = e.pts[i + 1];
        const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1;
        let t = ((tx - ax) * dx + (ty - ay) * dy) / l2; t = t < 0 ? 0 : t > 1 ? 1 : t;
        const cx = ax + t * dx, cy = ay + t * dy;
        if ((tx - cx) ** 2 + (ty - cy) ** 2 < hw * hw) return true;
      }
    }
    return false;
  };
  // --- the two passes that have to run BEFORE the trees -------------------------------------
  // Trees are the last layer to be scattered and the only one that scatters blind: the street-tree
  // rhythm comes off road centrelines and the park fill comes off a 12 m grid inside a green
  // polygon, so neither knows what is already standing there. It planted trees in the amphitheatre
  // rings, along the pond bank and inside bus shelters. `siting` is the one test that answers "is
  // this square metre taken", and it can only answer it if the things that take it exist first —
  // hence the furniture and the parks are built here and merely ADDED to the scene further down.
  const furniture = buildStreetFurniture(world);
  const parksGroup = buildParks(world.green ?? [], world.onRoad);
  const siting = createSiting(world, {
    keepClear: parksGroup.userData.keepClear ?? [],
    furniture: furniture.props,
  });

  // A mapped tree in a lane gets MOVED to the nearest kerb, not deleted: the tree is surveyed and
  // the width that swallowed it is ours. Only the handful that cannot be freed at all are dropped.
  const treeStats = {kept: 0, moved: 0, dropped: 0, landmark: 0, inWater: 0};
  const cityTrees = [];
  for (const [tx, ty] of world.trees) {
    if (LANDMARKS.some(([lx, ly, r]) => (tx - lx) ** 2 + (ty - ly) ** 2 < r * r)) { treeStats.landmark++; continue; }
    // Only the WATER test applies to a surveyed tree. The rest of the exclusion list is our own
    // dressing, and a mapped tree standing where we invented a bus shelter is the shelter's fault:
    // deleting the real thing to protect the invented one would be the wrong way round. A tree in
    // the middle of the Alzette is wrong however it got into the data.
    if (siting.inWater(tx, ty)) { treeStats.inWater++; continue; }
    if (!onRoad(tx, ty)) { treeStats.kept++; cityTrees.push([tx, ty]); continue; }
    const spot = shoveClear(world, tx, ty);
    if (spot && !siting.inWater(spot[0], spot[1])) { treeStats.moved++; cityTrees.push(spot); }
    else treeStats.dropped++;
  }
  console.info(`mapped trees: ${treeStats.kept} clear, ${treeStats.moved} moved off a carriageway, ` +
               `${treeStats.dropped} unfreeable, ${treeStats.landmark} cleared from landmarks, ` +
               `${treeStats.inWater} standing in water`);
  window.__props = Object.assign(window.__props ?? {}, {trees: treeStats});
  // The 2,467 mapped trees are sparse (~366/km²); a leafy city reads far denser. Augment with street
  // trees along frontages and fill trees inside parks — never on a carriageway, a building, in the
  // river or on top of something that is already there.
  const treeSet = cityTrees.concat(augmentTrees(world, onRoad, siting, marks), deadEndHorseshoes(world, siting),
    forestEdgeTrees(world.boundary));   // 반송동 경계 숲 가장자리 나무(없으면 빈 배열)
  console.info(`tree siting: ${siting.counts.water} rejected in water or on a bank, ` +
               `${siting.counts.park} in a park's own keep-clear discs, ${siting.counts.decor} on a ` +
               `cafe/fountain/monument/postbox, ${siting.counts.furniture} on street furniture ` +
               `(${siting.discCount} discs, ${siting.counts.waterBodies} water bodies and ` +
               `${siting.counts.waterLines} river lines)`);
  window.__props = Object.assign(window.__props ?? {}, {siting: {...siting.counts}});
  const trees = buildTrees(treeSet);
  scene.add(trees.group);
  // --- the green wall that closes the world: a continuous tall hedge-wall ringing the city
  // bounds. Cheaper and cleaner than a forest of instances, and it says "edge of the map" as a
  // place rather than a rule. Padawan's world.forest remains the collision wall; this is the face
  // the player sees. ---------------------------------------------------------------------------
  // 반송동 경계가 있으면 경계를 따라가는 숲 띠와 바깥 언덕 숲(src/render/outskirts.js)으로 바꾼다.
  const outskirts = world.boundary ? buildOutskirts(world) : null;
  scene.add(outskirts ?? buildGreenWall(world.bounds));
  // --- parks: flowerbeds, path networks, allées, topiary, planters, benches inside the big park
  // polygons — the lush interior layer over the plain grass. Built above, with the furniture. -----
  scene.add(parksGroup);
  // --- Findel airport: real runway, terminal, tower, hangars, open gate, parked airliner, anchored
  // east of the city. findel.json isn't threaded through the world model, so fetch it here and add
  // the group when it resolves — the scene is already live, adding a group later is fine. ---------
  // main.js already loaded the airport (the world bounds depend on it), so build it straight from
  // the world instead of racing a second fetch — it is then present from the very first frame.
  Promise.resolve(world.findel ?? fetch('/data/findel.json').then(r => r.json())).then(findel => {
    if (!findel) return;
    const airport = buildFindel(findel);
    // Seat the whole airport at ONE terrain height (its anchor) — a runway/apron must stay FLAT, not
    // drape the hills, so we lift the entire group rather than each surface.
    const anchor = findel.anchor || [1550, 300];
    airport.position.y = groundHeight(anchor[0], -anchor[1]);
    scene.add(airport);
    scene.userData.airport = airport;   // gate/airplane positions live on airport.userData for later road wiring
  }).catch(() => { /* no airport data -> city runs without it */ });
  // --- townhouses: 동탄에서는 끈다. -----------------------------------------------------------
  // 원본은 룩셈부르크 골목의 빈 도로변을 유럽식 3~6층 타운하우스로 채웠다. 동탄은 아파트 단지
  // 사이 도로변이 대부분 비어 있어서 OSM 건물 2,000개 위에 가짜 집이 1만 채 넘게 생겼고, 창문마다
  // BoxGeometry 15개 이상을 만드느라 헤드리스 기준 부팅이 6분 넘게 걸렸다(프레임당 삼각형 약
  // 1,500만 개). 동탄 풍경에도 맞지 않는다. 다시 켜려면 아래 플래그만 true로 바꾸면 된다.
  const TOWNHOUSE_FILL = false;
  if (TOWNHOUSE_FILL) scene.add(buildTownhouseFrontages(world));
  // --- street furniture: bollards, bins, benches, shelters, bike racks, signs, planters, hydrants,
  // laid along pavement edges of the busier streets so the city is dressed, not bare. Placed above,
  // before the trees, because the tree siting test has to know where it all ended up. ------------
  furniture.meshes.forEach(m => scene.add(m));
  // --- lamps: instanced poles + one Points cloud of glows, plus N REAL lights near the car --
  const lamps = buildLamps(augmentLamps(world));
  scene.add(lamps.poles, lamps.glows, lamps.pools);
  const carLights = [0, 1, 2].map(() => {
    const l = new THREE.PointLight(0xffb46b, 0, 42, 1.6);
    scene.add(l); return l;
  });

  // --- hand the drawn world back to the physics ---------------------------------------------
  // Placement is decided HERE, so this is where the collision has to come from. The model deliberately
  // no longer derives tree and lamp obstacles from the raw OSM points (see the note over
  // `inCarriageway` in src/world/model.js): it filtered out every point that fell in one of our
  // invented carriageways, while this file moves those same points to the kerb and draws them there —
  // 540 trees and 51 lamps of them, all of them visible and all of them drive-through. And the ~10,000
  // augmented trees, ~4,900 synthetic lamps and 1,328 pieces of furniture below were never in any
  // collision structure at all. One registration of the FINAL positions fixes both, the same way
  // `registerBuildings` already hands back the synthetic townhouses.
  // 신호 기둥은 나무·가로등·소품이 다 놓인 뒤에 세운다: 기둥이 그것들의 충돌 원을 피해야 한다.
  const signals = buildSignals(world, [...trees.props, ...lamps.props, ...furniture.props]);
  scene.add(signals.group);
  if (world.registerProps) {
    const registered = world.registerProps([...trees.props, ...lamps.props, ...furniture.props, ...signals.props, ...roadSigns.props]);
    console.info(`obstacles: ${trees.props.length} trees + ${lamps.props.length} lamps + ` +
                 `${furniture.props.length} furniture + ${signals.props.length} signal masts registered as collidable; ${registered} point ` +
                 `obstacles in the world (the rest is the boundary forest)`);
    window.__props = Object.assign(window.__props ?? {}, {obstacles: {
      trees: trees.props.length, lamps: lamps.props.length, furniture: furniture.props.length, signals: signals.props.length,
      total: registered,
    }});
  }

  // --- destruction: what a broken prop looks like. The physics marks props broken in the point
  // grid and queues the events; this drains the queue each frame and topples the instance. -------
  const destruction = createDestruction(groundHeight);
  scene.add(destruction.group);
  // Reachable from window.game.scene, so a probe can count what has been flattened without a
  // screenshot — the same reason parcels and the airport hang here.
  scene.userData.destruction = destruction;
  exposeDestruction(world, destruction);

  // --- bloom: the night glow. Threshold keeps daylight clean; strength rides the clock ----
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.0, 0.45, 0.72);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());

  // --- rain: daily 16:00-17:00, ~20 sim-minutes of ramp at each edge ------------------------
  const RAIN_N = 1400;
  const rainPos = new Float32Array(RAIN_N * 3);
  for (let i = 0; i < RAIN_N; i++) {
    rainPos[i * 3] = (Math.random() - 0.5) * 90;
    rainPos[i * 3 + 1] = Math.random() * 40;
    rainPos[i * 3 + 2] = (Math.random() - 0.5) * 90;
  }
  const rainG = new THREE.BufferGeometry();
  rainG.setAttribute('position', new THREE.BufferAttribute(rainPos, 3));
  const rainMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: {uOpacity: {value: 0}},
    vertexShader: `void main(){
      vec4 mv = modelViewMatrix * vec4(position, 1.0);
      gl_PointSize = clamp(420.0 / -mv.z, 3.0, 18.0);
      gl_Position = projectionMatrix * mv;
    }`,
    fragmentShader: `uniform float uOpacity;
      void main(){
        vec2 q = gl_PointCoord - 0.5;
        float a = (1.0 - smoothstep(0.015, 0.09, abs(q.x + q.y * 0.13))) * (1.0 - abs(q.y) * 1.6);
        gl_FragColor = vec4(0.78, 0.85, 0.94, max(a, 0.0) * uOpacity);
      }`,
  });
  const rain = new THREE.Points(rainG, rainMat);
  rain.name = 'rain';
  rain.frustumCulled = false;
  scene.add(rain);
  const rainFactor = (h) => {
    const up = THREE.MathUtils.smoothstep(h, 15.7, 16.05);
    const down = 1 - THREE.MathUtils.smoothstep(h, 16.95, 17.3);
    return Math.min(up, down);
  };

  // ----------------------------------------------------------------------------------------
  let followTarget = null;
  const follow = (obj) => { followTarget = obj; };

  const _c = new THREE.Color();
  let skyTime = 0;
  function update(dt, gameHours) {
    sky.position.copy(camera.position);
    trees.updateLod(camera.position.x, camera.position.z);
    signals.update();   // 시뮬레이션이 이번 프레임에 tick한 lights를 신호등 색으로
    skyTime += dt;
    skyUniforms.uTime.value = skyTime;
    if (fountainJets) fountainJets.step(dt);   // arc the fountain droplets
    if (eggs) eggs.update(dt, gameHours);      // animate Spidey/Hulk/dinos/troopers
    // Anything the car knocked down since the last frame. The physics only records THAT a prop broke
    // and which way the blow went; turning that into a falling lamp post is this half's business, and
    // the split is what keeps src/game/car.js free of Three.js.
    const broken = world.obstacles?.takeEvents?.();
    if (broken) {
      for (const ev of broken) {
        // Map coordinates to Three: the blow direction's north component flips sign, as everywhere.
        const dirX = ev.dirX, dirZ = -ev.dirY;
        if (!ev.felled) { destruction.scarred(ev.item.ref, ev.item.kind, dirX, dirZ, ev.energy); continue; }
        destruction.felled(ev.item.ref, ev.item.kind, dirX, dirZ, ev.energy);
        // A downed lamp also comes off the roster of columns that may carry one of the three real
        // PointLights — see `downed` in buildLamps.
        if (ev.item.kind === 'lamp') lamps.downed.add(ev.item.ref.i);
      }
    }
    destruction.update(dt);
    const [pa, pb, t] = skyPhase(gameHours);
    const A = SKY[pa], B = SKY[pb];
    mixColor(skyUniforms.topColor.value, A.top, B.top, t);
    mixColor(skyUniforms.bottomColor.value, A.bottom, B.bottom, t);
    mixColor(skyUniforms.sunColor.value, A.sun, B.sun, t);
    mixColor(scene.fog.color, A.fog, B.fog, t);
    scene.background.copy(skyUniforms.bottomColor.value);
    mixColor(ambient.color, A.ambient, B.ambient, t);
    // clouds: bright by day, barely-there slate at night — and they CATCH FIRE whenever the
    // sun sits low, which is what makes 18:00 a late-autumn sunset rather than a dimmer switch.
    mixColor(skyUniforms.cloudTint.value, A.bottom, 0xffffff, 0.55);
    skyUniforms.cloudTint.value.lerp(_c.set(0xfff1df), 0.2);

    // Sun rides a great arc: noon overhead, midnight under the world (moonlight stand-in).
    const ang = ((gameHours - 6) / 24) * Math.PI * 2; // sunrise ~6 at the horizon
    const sunDir = new THREE.Vector3(Math.cos(ang), Math.sin(ang), 0.35).normalize();
    skyUniforms.sunDir.value.copy(sunDir);
    const dayness = THREE.MathUtils.smoothstep(sunDir.y, -0.02, 0.35);
    // low-sun glow: peaks when the sun skims the horizon, zero when high or deep under
    const lowSun = Math.pow(Math.max(0, 1 - Math.abs(sunDir.y) * 3.5), 2) * (sunDir.y > -0.15 ? 1 : 0);
    skyUniforms.cloudTint.value.lerp(skyUniforms.sunColor.value, lowSun * 0.75);
    skyUniforms.bottomColor.value.lerp(skyUniforms.sunColor.value, lowSun * 0.35);
    sun.intensity = 0.15 + dayness * 1.75;
    sun.color.set(dayness > 0.4 ? 0xfff2dd : 0xaac4ff); // warm sun, cool moon
    // Night keeps a real light floor: a lived-in city is never pitch black — street lamps, spill
    // from windows and shopfronts, and the general urban skyglow bounce enough that surfaces read.
    // The floor is warmed toward sodium as night deepens so the darkness looks INHABITED, not dead.
    const night = 1 - dayness;
    ambient.intensity = 0.85 + dayness * 0.35;
    ambient.color.lerp(_c.set(0x3a3550), night * 0.5);          // warm-violet urban night, not navy void

    // Night switches the facade windows on and the lamp glows up.
    // Published so the simulation can light things the renderer does not own — the police cars'
    // headlights, for one, which only the police module knows how to find.
    scene.userData.night = night;
    buildings.uniforms.uNight.value = night;
    lamps.glows.material.uniforms.uOpacity.value = night * 0.95;
    hemi.intensity = 0.45 + night * 0.55;
    // set (not lerp) from a base each frame so the warm-night tint never accumulates
    hemi.color.set(0x3a4a7a).lerp(_c.set(0x4a4666), night * 0.5); // sky term warms toward city skyglow
    // Surfaces join the cycle: honest mid-grey asphalt in sunshine (~0.3 albedo), dark and
    // pool-lit at night. A black road at midday was the last thing floating the city on void.
    mixColor(roads.material.color, 0x3c3f45, 0x6d6f73, dayness);
    mixColor(ground.material.color, 0x222823, 0x303b2c, dayness);

    // Rain hour: gloomy and blueish, deliberately UNDERSTATED — the brief said natural. The
    // sun cools and softens rather than dying, clouds close over, fog breathes in, the road
    // goes wet-dark. Everything keys off the same factor so it arrives like weather, not a
    // light switch.
    const rainF = rainFactor(gameHours);
    if (rainF > 0) {
      sun.intensity *= 1 - rainF * 0.55;
      sun.color.lerp(_c.set(0x9fb2c8), rainF * 0.6);
      ambient.color.lerp(_c.set(0x6e7c92), rainF * 0.45);
      skyUniforms.cloudAmount.value = 0.5 + rainF * 0.45;
      skyUniforms.cloudTint.value.lerp(_c.set(0x8e99a8), rainF * 0.7);
      // the sky itself greys over — a blue horizon under a rain deck read as a hole in the weather
      skyUniforms.topColor.value.lerp(_c.set(0x5a6474), rainF * 0.5);
      skyUniforms.bottomColor.value.lerp(_c.set(0x8b939e), rainF * 0.5);
      scene.fog.color.lerp(_c.set(0x77828f), rainF * 0.5);
      roads.material.color.lerp(_c.set(0x22262e), rainF * 0.55);
      ground.material.color.lerp(_c.set(0x3a4149), rainF * 0.5);
    } else {
      skyUniforms.cloudAmount.value = 0.5;
    }
    rainMat.uniforms.uOpacity.value = rainF * 0.75;
    roads.material.userData.wet.value = Math.min(1, night * 0.4 + rainF);
    // fog breathes: thin by day, denser at night, thickest in the rain
    scene.fog.density = 0.0013 + night * 0.0007 + rainF * 0.0016;
    if (rainF > 0) {
      const rp = rainG.attributes.position;
      // Local particles follow the camera at every altitude, including bridges and valleys.
      rain.position.set(camera.position.x, camera.position.y - 12, camera.position.z);
      for (let i = 0; i < RAIN_N; i++) {
        let y = rp.array[i * 3 + 1] - dt * 34;
        if (y < 0) {
          y = 30 + Math.random() * 10;
          rp.array[i * 3] = (Math.random() - 0.5) * 90;
          rp.array[i * 3 + 2] = (Math.random() - 0.5) * 90;
        }
        rp.array[i * 3 + 1] = y;
      }
      rp.needsUpdate = true;
    }
    lamps.pools.material.uniforms.uNight.value = night;
    bloom.strength = night * 0.85;
    // 낮에는 강도가 0인데도 UnrealBloomPass가 밉맵 블러를 전부 돌았다. 0이면 패스를 건너뛴다.
    bloom.enabled = bloom.strength > 0.01;
    if (neon) { neon.signs.material.opacity = 0.25 + night * 0.75; neon.glows.material.opacity = night * 0.4; } // day: zero, dusk ramps in, full halo at night
    renderer.toneMappingExposure = 1.05 + night * 0.25;

    if (followTarget) {
      const p = followTarget.position;
      // The followed car's headlights are the renderer's to switch: night falls, they come on.
      // The simulation never needs to know the lamp exists.
      const hl = followTarget.userData.headlight;
      if (hl) hl.intensity = night * 55; // candela — physical falloff eats small numbers
      const tg = followTarget.userData.tailGlow;
      if (tg) tg.intensity = 2.2 + night * 3.5; // brake/'on' glow pooling on the road behind
      sun.position.set(p.x + sunDir.x * 400, p.y + Math.max(sunDir.y, 0.06) * 400, p.z + sunDir.z * 400);
      sun.target.position.copy(p);
      // The 3 nearest real lamp lights follow the car; everything else is emissive fake.
      lamps.nearest(p, 3).forEach((lp, i) => {
        carLights[i].position.set(lp[0], surfaceHeight(lp[0], -lp[1]) + 7.5, -lp[1]);
        carLights[i].intensity = night * 40;
      });
    }
  }

  function resize(w, h) {
    camera.aspect = w / h; camera.updateProjectionMatrix(); renderer.setSize(w, h);
    composer.setSize(w, h);
  }

  // The frame loop should call THIS rather than renderer.render — it is the same draw plus
  // the bloom chain. renderer stays exported so a fallback loop still shows a picture.
  function render() { composer.render(); }

  // What the editor's pointer is allowed to touch. Everything the city BAKES — ground, roads,
  // pavements, the building shells, the terraces, the trees — is one merged mesh per tile holding
  // thousands of unrelated things, so "the object under the cursor" is not a thing that exists
  // there. The dressing is different: lamps, signals, benches, bins, the easter eggs are each their
  // own instance and can be picked, moved and deleted one at a time. Marking the baked side is the
  // shorter list to maintain, and anything added to the scene LATER (cars, people, police) is
  // pickable by default, which is the behaviour you want.
  {
    const pickable = new Set([decor.group, signals.group, lamps.poles, parcels.group, ...furniture.meshes]);
    if (eggs) pickable.add(eggs.group);
    for (const o of scene.children) if (!pickable.has(o)) o.userData.baked = true;
  }

  // --- the delivery beacon. A column of light standing on the point the player is driving to.
  //
  // It is tall and thin and unlit rather than pretty, and the height is the whole specification:
  // it has to clear the buildings from a street away, because a player who has never seen this
  // game has no other way of knowing where to go. The street name tells somebody who knows
  // Luxembourg; the beacon tells everybody else.
  // depthTest OFF, and this is the whole point of it rather than a rendering preference. A beacon
  // that is occluded by the city is a beacon you can only see once you no longer need it: tested
  // by standing 70m from a drop with a building between, where it disappeared completely. It draws
  // through geometry like a waypoint, because a player who has never seen this game has nothing
  // else telling them where to go.
  // One altitude for every pickup, above the tallest building in this city.
  const beaconTop = world.buildings.reduce((top, b) => Math.max(top, seatGroundUnder(b.pts) + b.h + 60), 180);
  const beaconMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, depthTest: false,
    uniforms: {color: {value: new THREE.Color(0xffc21f)}},
    vertexShader: `varying float beamHeight;
      void main(){ beamHeight = uv.y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
    fragmentShader: `uniform vec3 color; varying float beamHeight;
      void main(){ float fade = 1.0 - smoothstep(0.6, 1.0, beamHeight);
        gl_FragColor = vec4(color, 0.38 * fade); }`,
  });
  const beacon = new THREE.Mesh(new THREE.CylinderGeometry(1.1, 1.6, 1, 10, 1, true), beaconMat);
  beacon.userData.topAltitude = beaconTop;
  beacon.renderOrder = 999;          // after the city, so 'no depth test' means 'over it'
  beacon.name = 'deliveryBeacon';   // named so a test can find THIS cylinder, not any of the hundreds in the city
  beacon.frustumCulled = false;
  beacon.visible = false;
  scene.add(beacon);

  /** Map coordinates, or null to hide it. The coordinate law: three.z is -map.y. */
  function setBeacon(p) {
    beacon.visible = !!p;
    if (p) {
      const bottom = surfaceHeight(p.x, -p.y);
      beacon.scale.y = Math.max(1, beaconTop - bottom);
      beacon.position.set(p.x, bottom + beacon.scale.y / 2, -p.y);
    }
  }

  return {scene, camera, renderer, render, update, follow, resize, makeCar, makeDog, makePigeonFleet, toV3, setBeacon};
}

// =============================================================================
// Canvas-baked tiles — richer than a flat colour, zero download, generated once at startup.
function asphaltTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const x = c.getContext('2d');
  x.fillStyle = '#3a3d43'; x.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 9000; i++) {
    const g = 40 + Math.random() * 70;
    x.fillStyle = `rgba(${g},${g},${g+4},${0.05 + Math.random() * 0.12})`;
    x.fillRect(Math.random() * 256, Math.random() * 256, 1.5, 1.5);
  }
  // faint patch seams
  x.strokeStyle = 'rgba(20,20,24,0.35)'; x.lineWidth = 2;
  for (let i = 0; i < 5; i++) { x.beginPath(); x.moveTo(Math.random()*256,0); x.lineTo(Math.random()*256,256); x.stroke(); }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  return tex;
}

// PAVEMENTS. A pavement is a property of its road, not a thing in its own right, and every rule
// below follows from that one sentence: it exists only where a road exists, it takes the road's
// spine, it takes the road's round joints, and its width is a fraction of the road's width. A
// boulevard gets a broad footway and a back lane a narrow one, which is the proportion that makes a
// street read as a street instead of as scattered strips.
//
// Two edges, deliberately unalike. The CARRIAGEWAY edge is pronounced — a vertical kerb face, the
// hard line a driver and a walker both navigate by. The far edge is not: it simply ends, and is
// free to run under a building, because in the real city that is exactly what a pavement does.
//
// The theory of laying pavements UNDERNEATH the tarmac and letting the road paint over them is
// right about the intent and wrong about the mechanism: draw order cannot hide a slab that stands
// 15cm proud, and from inside a car it is the height, not the depth sorting, that betrays it. So
// the tarmac wins by GEOMETRY instead. The ribbon is clipped every few metres against the road
// network, so it stops dead at each junction mouth; and the corner that clipping opens up is then
// paved by a ring around the junction node, interrupted by each road arriving at it. That ring is
// the piece that was missing — without it every corner in the city had a notch bitten out of it,
// and a kerb line that disappears at each corner is precisely what "sporadic" looks like.
const SIDEWALK_H = 0.15;      // kerb height
const SIDEWALK_STEP = 2.5;    // metres; the resolution at which the ribbon is clipped to the tarmac
const SIDEWALK_MIN_RUN = 5;   // metres; shorter surviving runs are debris, not pavements

/** A pavement's width, derived from its road's. The whole proportion rule, in one line. */
function walkWidth(roadWidth) { return Math.max(1.2, Math.min(3.6, roadWidth * 0.30)); }
/** Does this road carry a pavement at all? Pedestrian zones are paved edge to edge already. */
function hasWalk(e) { return !e.pedestrianZone && e.width >= 3; }

// 보도 표면 종류(aWalk.z). 셰이더가 이 값으로 무늬를 고른다.
const WALK_PAVE = 0, WALK_KERB = 1, WALK_MEDIAN = 2, WALK_TACTILE = 3;

function buildSidewalks(world, marks = null) {
  const pos = [], idx = [], uv = [];
  // 보도 무늬 좌표: (연석에서 잰 가로 거리 m, 진행 거리 m, 표면 종류, 띠 폭 m)
  const walkAttr = [];
  let v = 0;
  // `flip` reverses the winding. The two sides of a street are MIRROR IMAGES, so emitting their
  // corners in the same order sends one side's face normal into the ground — and a front-facing
  // material simply does not draw it. That is why every street in the city had a pavement on
  // exactly one side: the other one was built, and culled. The geometry was never the problem.
  const quad = (ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz, u, flip, wa) => {
    pos.push(ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz);
    uv.push(0, 0, 1, 0, 0, u, 1, u);
    for (const w of wa) walkAttr.push(w[0], w[1], w[2], w[3]);
    if (flip) idx.push(v, v + 2, v + 1, v + 1, v + 2, v + 3);
    else idx.push(v, v + 1, v + 2, v + 1, v + 3, v + 2);
    v += 4;
  };
  /** A paved disc at kerb-top height: the pavement's round joint, mirroring the road's. */
  const walkDisc = (cx, cy, r, along, type, width) => {
    const SEG = 8;
    const centre = v;
    pos.push(cx, groundHeight(cx, -cy) + SIDEWALK_H, -cy);
    uv.push(0.5, 0.5);
    walkAttr.push(width / 2, along, type, width);
    for (let k = 0; k <= SEG; k++) {
      const a = (k / SEG) * Math.PI * 2;
      const px = cx + Math.cos(a) * r, py = cy + Math.sin(a) * r;
      pos.push(px, groundHeight(px, -py) + SIDEWALK_H, -py);
      uv.push(0.5 + Math.cos(a) * 0.5, 0.5 + Math.sin(a) * 0.5);
      walkAttr.push(width / 2, along, type, width);
    }
    for (let k = 0; k < SEG; k++) idx.push(centre, centre + 1 + k, centre + 2 + k);
    v += 2 + SEG;
  };

  /** One length of ribbon: the kerb face standing on the carriageway edge, and the slab behind it. */
  const ribbon = (a, b, flip, type) => {
    const len = Math.hypot(b.ix - a.ix, b.iy - a.iy);
    if (len < 1e-3) return;                       // the duplicated cross-section at a bend
    const u = len / 3;
    const gia = groundHeight(a.ix, -a.iy), gib = groundHeight(b.ix, -b.iy);
    const goa = groundHeight(a.ox, -a.oy), gob = groundHeight(b.ox, -b.oy);
    // 연석 앞면: 화강석
    quad(a.ix, gia + 0.02, -a.iy, b.ix, gib + 0.02, -b.iy,
         a.ix, gia + SIDEWALK_H, -a.iy, b.ix, gib + SIDEWALK_H, -b.iy, u, flip,
         [[0, a.al, WALK_KERB, 0], [0, b.al, WALK_KERB, 0], [0.13, a.al, WALK_KERB, 0], [0.13, b.al, WALK_KERB, 0]]);
    // 윗면
    quad(a.ix, gia + SIDEWALK_H, -a.iy, a.ox, goa + SIDEWALK_H, -a.oy,
         b.ix, gib + SIDEWALK_H, -b.iy, b.ox, gob + SIDEWALK_H, -b.oy, u, flip,
         [[0, a.al, type, a.w], [a.w, a.al, type, a.w], [0, b.al, type, b.w], [b.w, b.al, type, b.w]]);
  };

  const medianLeft = marks?.medianLeft ?? new Set();
  for (const e of world.edges) {
    if (!hasWalk(e)) continue;
    const half = e.width / 2;
    const walk = walkWidth(e.width);
    for (const side of [1, -1]) {
      // 분리 도로의 분리대 쪽(진행 방향 왼쪽 = side 1)은 보도가 아니라 중앙분리대다. 맞은편 차도까지의
      // 틈을 재서 그 절반을 이쪽이 채운다(나머지 절반은 맞은편 차도가 자기 왼쪽으로 채운다).
      const isMedian = side === 1 && medianLeft.has(e.id) && world.onRoad;
      // Sample the street at a fixed pace rather than one cross-section per polyline segment. A
      // segment can be fifty metres long, and judging fifty metres of kerb by whether its MIDPOINT
      // happened to land on another road is what produced both symptoms at once: slabs marooned in
      // the middle of a carriageway, and kerb lines that vanished for half a block. At this pace the
      // ribbon stops within a couple of metres of the tarmac it must not cross.
      const samples = [];
      let al = 0;
      for (let i = 0; i < e.pts.length - 1; i++) {
        const [x1, y1] = e.pts[i], [x2, y2] = e.pts[i + 1];
        const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy) || 1;
        const ux = dx / len, uy = dy / len;
        const nx = -uy * side, ny = ux * side;
        const n = Math.max(1, Math.ceil(len / SIDEWALK_STEP));
        for (let k = 0; k <= n; k++) {
          const t = (k / n) * len;
          const px = x1 + ux * t, py = y1 + uy * t;
          const on = (t) => world.onRoad(px + nx * t, py + ny * t, 0);
          let w = walk, type = WALK_PAVE;
          if (isMedian) {
            let gap = null;
            for (let g = 0.25; g <= 30; g += 0.5) if (on(half + g)) { gap = g - 0.25; break; }
            if (gap !== null) { w = gap / 2 + 0.03; type = WALK_MEDIAN; }
          }
          // the pavement's own spine: where the round joins are centred
          const sx = px + nx * (half + w / 2), sy = py + ny * (half + w / 2);
          // A pavement is the OUTLINE of the road fill: paved exactly where a point is off every
          // carriageway yet within a footway's width of one. So the test runs ACROSS the strip —
          // just outside the kerb, at the spine, and just inside the far edge — and all three must
          // be clear. Judging the whole strip by its centre line let a ribbon whose inner half lay
          // on a neighbouring street survive, which is the pale bar with no kerb lying in the road.
          const clear = type === WALK_MEDIAN ? w >= 0.3
            : (!world.onRoad || (!on(half + 0.15) && !on(half + walk / 2) && !on(half + walk - 0.15)));
          samples.push({
            ix: px + nx * half, iy: py + ny * half,
            ox: px + nx * (half + w), oy: py + ny * (half + w),
            sx, sy, w, type, al: al + t,
            // Anything hit here is a DIFFERENT road, because this strip lies outside its own by
            // construction — and the right answer is to stop, since that gap is the mouth of a
            // junction and the ring below paves around it.
            keep: clear,
            // true on the second of the two cross-sections a bend produces, where the round join goes
            bend: i > 0 && k === 0,
          });
        }
        al += len;
      }
      // Emit in RUNS of consecutive surviving samples, and only runs long enough to read as a
      // pavement — a two-metre slab of kerb standing alone is debris, and better absent.
      // 보도와 분리대가 섞이면 끊어서 따로 낸다.
      let run = [], runLen = 0;
      const flush = () => {
        if (runLen >= SIDEWALK_MIN_RUN) {
          for (let i = 0; i < run.length - 1; i++) ribbon(run[i], run[i + 1], side > 0, run[i].type);
          // The SAME round join the carriageway uses, on the pavement's own spine with the
          // pavement's own radius. Roads and footways built by one rule is why they now agree.
          for (const s of run) if (s.bend) walkDisc(s.sx, s.sy, s.w / 2, s.al, s.type, s.w);
        }
        run = []; runLen = 0;
      };
      for (const s of samples) {
        if (!s.keep || (run.length && run[run.length - 1].type !== s.type)) flush();
        if (!s.keep) continue;
        if (run.length) runLen += Math.hypot(s.ix - run[run.length - 1].ix, s.iy - run[run.length - 1].iy);
        run.push(s);
      }
      flush();
    }
  }

  // THE CORNERS. Clipping the ribbons at each junction mouth is correct and leaves a hole: the
  // pavement of the street you are on ends, the pavement of the street you turn into begins, and
  // between them is the corner itself — unpaved, in every corner of the city. A real corner is a
  // continuous kerb that wraps around and is interrupted only where a road arrives.
  //
  // So pave the node. A ring from the junction's tarmac edge outward, the width of the widest
  // footway arriving; each incident road blanks the angular sector its own mouth occupies. One rule
  // covers everything from a simple crossroads to a five-way, and a dead end comes out right for
  // free — one blocked sector, and the pavement wraps the other five-sixths of the turning head.
  const edgeById = new Map(world.edges.map(e => [e.id, e]));
  const wrap = (a) => { let d = a % (Math.PI * 2); if (d > Math.PI) d -= Math.PI * 2; if (d < -Math.PI) d += Math.PI * 2; return d; };
  for (const n of (world.nodes ?? [])) {
    const inc = (n.edges ?? []).map(id => edgeById.get(id)).filter(Boolean);
    if (!inc.length) continue;
    let r0 = 0, band = 0;
    for (const e of inc) {
      if (e.width / 2 > r0) r0 = e.width / 2;                 // matches the road's own junction disc
      if (hasWalk(e) && walkWidth(e.width) > band) band = walkWidth(e.width);
    }
    if (band <= 0 || r0 <= 0) continue;
    const r1 = r0 + band;
    // Each approach blanks the sector its carriageway subtends at the ring.
    const blocked = [];
    for (const e of inc) {
      const first = e.pts[0], last = e.pts[e.pts.length - 1];
      const atStart = (first[0] - n.x) ** 2 + (first[1] - n.y) ** 2 <= (last[0] - n.x) ** 2 + (last[1] - n.y) ** 2;
      const p = atStart ? (e.pts[1] ?? last) : (e.pts[e.pts.length - 2] ?? first);
      blocked.push({c: Math.atan2(p[1] - n.y, p[0] - n.x), hw: Math.atan2(e.width / 2, Math.max(0.5, r0))});
    }
    // A road that simply ENDS gets no ring. There is no corner to wrap at a dead end — the kerb
    // reaches the end of the street and stops — and wrapping it drew a horseshoe of pavement round
    // the road's mouth, `half + walk` in radius, which on a 7m street is an eleven-metre loop lying
    // across the end of it. Most of these are not even cul-de-sacs: they are streets that end where
    // a pedestrian zone or a square begins, and the model sees no second edge at the node.
    if (blocked.length < 2) continue;

    // A ring belongs at a CORNER, and only at one. OSM splits a single street into several ways
    // wherever a tag changes, so a straight road carries a degree-2 node every twenty or thirty
    // metres where nothing turns — and a ring was being stamped at every one of them. Since the arc
    // at 60° off the road's axis stands 0.87·(r0+band) from the centreline, each stamped a circle
    // bulging more than a metre INTO the carriageway. That is the scalloped kerb running down every
    // straight in the city: not a join, just a circle where nothing was turning.
    if (blocked.length === 2 && Math.abs(wrap(blocked[0].c - blocked[1].c)) > Math.PI - 0.5) continue;

    const steps = Math.max(8, Math.min(32, Math.round((Math.PI * 2 * r1) / 1.5)));
    for (let k = 0; k < steps; k++) {
      const a0 = (k / steps) * Math.PI * 2, a1 = ((k + 1) / steps) * Math.PI * 2;
      const mid = (a0 + a1) / 2;
      if (blocked.some(b => Math.abs(wrap(mid - b.c)) <= b.hw)) continue;
      // And the ring obeys the same rule the ribbons do: pavement is what lies OFF every
      // carriageway. Blanking the sector a road subtends only approximates that — a road leaving at
      // a shallow angle still runs beneath the arc beside it — so test the arc itself.
      if (world.onRoad) {
        const cm = Math.cos(mid), sm = Math.sin(mid);
        const onArc = (r) => world.onRoad(n.x + cm * r, n.y + sm * r, 0);
        if (onArc(r0 + 0.15) || onArc((r0 + r1) / 2) || onArc(r1 - 0.15)) continue;
      }
      const c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1);
      const ax = n.x + c0 * r0, ay = n.y + s0 * r0, bx = n.x + c1 * r0, by = n.y + s1 * r0;
      const cx = n.x + c0 * r1, cy = n.y + s0 * r1, dx2 = n.x + c1 * r1, dy2 = n.y + s1 * r1;
      const ga = groundHeight(ax, -ay), gb = groundHeight(bx, -by);
      const gc = groundHeight(cx, -cy), gd = groundHeight(dx2, -dy2);
      const l0 = a0 * r0, l1 = a1 * r0;
      // the kerb face, on the tarmac edge, exactly as along a straight
      quad(ax, ga + 0.02, -ay, bx, gb + 0.02, -by,
           ax, ga + SIDEWALK_H, -ay, bx, gb + SIDEWALK_H, -by, 0.6, false,
           [[0, l0, WALK_KERB, 0], [0, l1, WALK_KERB, 0], [0.13, l0, WALK_KERB, 0], [0.13, l1, WALK_KERB, 0]]);
      quad(ax, ga + SIDEWALK_H, -ay, cx, gc + SIDEWALK_H, -cy,
           bx, gb + SIDEWALK_H, -by, dx2, gd + SIDEWALK_H, -dy2, 0.6, false,
           [[0, l0, WALK_PAVE, band], [band, l0, WALK_PAVE, band], [0, l1, WALK_PAVE, band], [band, l1, WALK_PAVE, band]]);
    }
  }

  // 점자블록: 횡단보도 양 끝, 연석 화강석 띠 바로 뒤에 노란 경고형 블록(깊이 0.6m, 횡단보도 폭 4m).
  // 보도 윗면보다 5mm 높게 같은 메시에 넣는다(그리기 호출이 늘지 않는다).
  for (const cw of (marks?.crosswalks ?? [])) {
    if (!hasWalk(cw.edge)) continue;
    const nx = -cw.uy, ny = cw.ux;
    for (const sd of [1, -1]) {
      const c0 = cw.half + 0.3, c1 = cw.half + 0.9;
      const mx = cw.x + nx * sd * (c0 + c1) / 2, my = cw.y + ny * sd * (c0 + c1) / 2;
      if (world.onRoad && world.onRoad(mx, my, 0)) continue;
      const P = (across, along) => {
        const x = cw.x + nx * sd * across + cw.ux * along, y = cw.y + ny * sd * across + cw.uy * along;
        return [x, groundHeight(x, -y) + SIDEWALK_H + 0.006, -y];
      };
      const A = P(c0, -2), B = P(c1, -2), C = P(c0, 2), D = P(c1, 2);
      quad(...A, ...B, ...C, ...D, 1, sd > 0,
           [[0, -2, WALK_TACTILE, 0.6], [0.6, -2, WALK_TACTILE, 0.6], [0, 2, WALK_TACTILE, 0.6], [0.6, 2, WALK_TACTILE, 0.6]]);
    }
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('aWalk', new THREE.Float32BufferAttribute(walkAttr, 4));
  g.setIndex(idx);
  g.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({color: 0xffffff, roughness: 0.9, metalness: 0.0});
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 aWalk; varying vec4 vWalk;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWalk = aWalk;');
    // 분기 없이 마스크로 섞는다(roadmarks.js의 D3D 컴파일러 주의 참고).
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec4 vWalk;
        float whash(vec2 p){ p = fract(p * vec2(0.1031, 0.1030)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x); }
        float wnoise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
          return mix(mix(whash(i), whash(i+vec2(1,0)), f.x), mix(whash(i+vec2(0,1)), whash(i+vec2(1,1)), f.x), f.y); }
        // 줄눈: 칸 크기 size(m)인 격자에서 줄눈까지의 거리 → 0(줄눈)..1, 멀면 흐려진다.
        float wjoint(vec2 q, vec2 size, vec2 aa, float w) {
          vec2 f = fract(q / size) * size; vec2 d = min(f, size - f);
          vec2 j = smoothstep(vec2(w) - aa, vec2(w) + aa, d);
          return min(j.x, j.y);
        }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        {
          float across = vWalk.x, along = vWalk.y, type = floor(vWalk.z + 0.5), width = vWalk.w;
          vec2 aa = max(fwidth(vec2(along, across)), vec2(0.002)) * 0.7;
          float far = clamp(max(aa.x, aa.y) * 8.0, 0.0, 1.0);      // 멀어 줄눈이 픽셀보다 가늘면 흐림
          float isKerb = step(0.5, type) * step(type, 1.5);
          float isMed = step(1.5, type) * step(type, 2.5);
          float isTac = step(2.5, type);
          float isPave = step(type, 0.5);
          // 보도블록: 40x20cm 어긋난 쌓기. 블록마다 회색 톤이 조금씩 다르다.
          float row = floor(across / 0.2);
          vec2 q = vec2(along + mod(row, 2.0) * 0.2, across);
          vec2 cell = floor(q / vec2(0.4, 0.2));
          float h = whash(cell + 17.0);
          vec3 grey = mix(vec3(0.58, 0.58, 0.56), vec3(0.69, 0.68, 0.65), h);
          vec3 brick = mix(vec3(0.50, 0.30, 0.25), vec3(0.60, 0.38, 0.30), h);
          // 넓은 보도(3m 이상)는 바깥쪽 1.3m가 적갈색 띠(자전거길)
          float band = step(3.0, width) * step(width - 1.3, across);
          vec3 pave = mix(grey, brick, band);
          float pj = mix(wjoint(q, vec2(0.4, 0.2), aa, 0.008), 1.0, far);
          pave *= 0.82 + 0.18 * pj;
          // 연석 윗면 띠(25cm)와 앞면: 밝은 화강석, 1m마다 이음.
          float graniteN = whash(floor(vec2(along, across) * 40.0)) * 0.06;
          vec3 granite = vec3(0.74, 0.73, 0.70) + graniteN;
          float gj = mix(wjoint(vec2(along, 0.5), vec2(1.0, 1.0), aa, 0.006), 1.0, far);
          granite *= 0.85 + 0.15 * gj;
          float kerbTop = isPave * step(across, 0.25);
          vec3 paveCol = mix(pave, granite, kerbTop);
          // 중앙분리대: 폭 1m 넘으면(틈 2m 이상) 낮은 관목, 그보다 좁으면 콘크리트.
          float shrubN = wnoise(vec2(along, across) * 1.7) * 0.6 + wnoise(vec2(along, across) * 5.3) * 0.4;
          vec3 shrub = mix(vec3(0.20, 0.32, 0.14), vec3(0.34, 0.47, 0.20), shrubN);
          vec3 concrete = vec3(0.66, 0.65, 0.62) * (0.92 + 0.08 * wnoise(vec2(along, across) * 3.0));
          float planted = step(1.0, width) * step(0.3, across);
          vec3 medCol = mix(concrete, mix(granite, shrub, planted), step(1.0, width));
          // 점자블록(경고형): 노랑 + 점 돌기
          vec2 dq = fract(vec2(along, across) / 0.075) - 0.5;
          float dots = mix(1.0 - smoothstep(0.18, 0.3, length(dq)), 0.0, far);
          vec3 tac = vec3(0.86, 0.68, 0.12) * (0.9 + 0.15 * dots);
          // 연석 앞면은 옆을 봐서 반구광의 초록 바닥색을 많이 받는다: 조금 밝혀 화강석으로 보이게.
          vec3 col = paveCol * isPave + granite * 1.2 * isKerb + medCol * isMed + tac * isTac;
          diffuseColor.rgb = col;
        }`);
  };
  const mesh = new THREE.Mesh(g, mat);
  mesh.receiveShadow = true;
  return mesh;
}

// Break up big empty plazas. For each large mapped square, lay low grass discs and occasional
// planters around its OUTER ring (0.55..0.9 of the radius) — never the centre, which stays drivable —
// skipping any spot that hits a real building. Deterministic (position-hashed), seated on terrain.
function buildOpenSpaceDressing(world) {
  const group = new THREE.Group();
  const squares = (world.squares ?? []).filter(s => s.r >= 28);
  if (!squares.length) return group;
  const scratch = [];
  const nearBuilding = (x, y) => {
    const near = world.grid.near(x, y, 6, scratch);
    for (const b of near) { const a = b.aabb; if (x > a.minX - 2 && x < a.maxX + 2 && y > a.minY - 2 && y < a.maxY + 2) return true; }
    return false;
  };
  const grassPts = [], planterPts = [];
  for (const sq of squares) {
    const ring = Math.floor(sq.r * 0.7);
    for (let k = 0; k < ring; k++) {
      const a = (k / ring) * Math.PI * 2 + pseudo(sq.c[0] + k) * 0.5;
      const rr = sq.r * (0.55 + pseudo(k * 3.1 + sq.c[1]) * 0.35);
      const x = sq.c[0] + Math.cos(a) * rr, y = sq.c[1] + Math.sin(a) * rr;
      // Buildings AND roads: a mapped square is often half carriageway, so testing only footprints
      // left grass discs and planters sitting in the middle of the street.
      if (nearBuilding(x, y)) continue;
      if (world.onRoad && world.onRoad(x, y, 1.0)) continue;
      (pseudo(x * 0.3 + y * 0.7) > 0.82 ? planterPts : grassPts).push([x, y]);
    }
  }
  if (grassPts.length) {
    const g = new THREE.CircleGeometry(2.2, 10).rotateX(-Math.PI / 2);
    const inst = new THREE.InstancedMesh(g, new THREE.MeshLambertMaterial({color: 0x3a6b3b}), grassPts.length);
    const m = new THREE.Matrix4();
    grassPts.forEach((p, i) => { m.makeTranslation(p[0], groundHeight(p[0], -p[1]) + 0.03, -p[1]); inst.setMatrixAt(i, m); });
    inst.receiveShadow = true; group.add(inst);
  }
  if (planterPts.length) {
    const tub = new THREE.CylinderGeometry(0.5, 0.4, 0.7, 8); tub.translate(0, 0.35, 0);
    const mound = new THREE.IcosahedronGeometry(0.55, 0); mound.translate(0, 0.85, 0);
    const tubs = new THREE.InstancedMesh(tub, new THREE.MeshLambertMaterial({color: 0x9a938a}), planterPts.length);
    const mounds = new THREE.InstancedMesh(mound, new THREE.MeshLambertMaterial({color: 0x3d6b39}), planterPts.length);
    const m = new THREE.Matrix4();
    planterPts.forEach((p, i) => { m.makeTranslation(p[0], groundHeight(p[0], -p[1]), -p[1]); tubs.setMatrixAt(i, m); mounds.setMatrixAt(i, m); });
    tubs.castShadow = true; group.add(tubs, mounds);
  }
  return group;
}

function buildRoads(world, marks = null) {
  const pos = [], idx = [], uv = [];
  // 노면 표시 속성(roadmarks.js): 리본 정점마다 (L, s, len, half)와 (차로, 코드, 정지선 a, 정지선 b)
  const markA = [], markB = [];
  let v = 0;

  /**
   * A paved disc on the tarmac — the round join. Every road segment is its own rectangle, so where
   * two of them meet at an angle the OUTSIDE of the corner is an empty wedge; a circle of the
   * road's own radius fills that wedge whatever the angle, with no mitre maths and no special case
   * for the sharp ones. Used at the bends inside a street and, crucially, at the junctions between
   * streets. This is exactly what SVG means by stroke-linejoin="round".
   */
  const disc = (cx, cy, r) => {
    const SEG = 10;
    const centre = v;
    // 원판은 리본보다 5mm 낮다: 겹치는 곳에서 차선이 그려진 리본이 이긴다.
    pos.push(cx, groundHeight(cx, -cy) + 0.015, -cy);
    uv.push(0.5, 0.5);
    for (let k = 0; k <= SEG; k++) {
      const a = (k / SEG) * Math.PI * 2;
      const px = cx + Math.cos(a) * r, py = cy + Math.sin(a) * r;
      pos.push(px, groundHeight(px, -py) + 0.015, -py);
      uv.push(0.5 + Math.cos(a) * 0.5, 0.5 + Math.sin(a) * 0.5);
    }
    for (let k = 0; k < SEG + 2; k++) { markA.push(0, 0, 0, 0); markB.push(0, 0, 0, 0); }
    for (let k = 0; k < SEG; k++) idx.push(centre, centre + 1 + k, centre + 2 + k);
    v += 2 + SEG;
  };
  for (const e of world.edges) {
    const half = e.width / 2;
    const mi = marks?.info.get(e.id);
    let acc = 0;
    for (let i = 0; i < e.pts.length - 1; i++) {
      const [x1, y1] = e.pts[i], [x2, y2] = e.pts[i + 1];
      const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy) || 1;
      const nx = -dy / len * half, ny = dx / len * half;
      // 정점 순서(왼쪽 시작, 오른쪽 시작, 왼쪽 끝, 오른쪽 끝)는 아래 pos.push와 같다. 왼쪽이 +L.
      const s0 = acc, s1 = acc + len;
      acc = s1;
      for (const [L, sv] of [[half, s0], [-half, s0], [half, s1], [-half, s1]]) {
        markA.push(L, sv, e.length ?? 0, mi ? half : 0);
        markB.push(mi?.lanes ?? 0, mi?.code ?? 0, mi?.stopA ?? 0, mi?.stopB ?? 0);
      }
      // Two triangles per segment, each corner LIFTED onto the terrain (+0.02 so tarmac sits just
      // above the ground mesh rather than z-fighting it). Roads now drape over the hills.
      const gLL = groundHeight(x1 + nx, -(y1 + ny)) + 0.02, gLR = groundHeight(x1 - nx, -(y1 - ny)) + 0.02;
      const gRL = groundHeight(x2 + nx, -(y2 + ny)) + 0.02, gRR = groundHeight(x2 - nx, -(y2 - ny)) + 0.02;
      pos.push(x1 + nx, gLL, -(y1 + ny), x1 - nx, gLR, -(y1 - ny),
               x2 + nx, gRL, -(y2 + ny), x2 - nx, gRR, -(y2 - ny));
      // UV: along-length in metres/4 x across-width, so the asphalt tile keeps a constant scale
      const uL = 0; const uR = Math.hypot(x2 - x1, y2 - y1) / 4;
      uv.push(0, 0, 1, 0, 0, uR, 1, uR);
      idx.push(v, v + 1, v + 2, v + 1, v + 3, v + 2);
      v += 4;

      // ROUND JOIN, the same thing SVG's stroke-linejoin="round" does. Every segment is its own
      // rectangle, so at a bend the OUTSIDE of the corner is left as an empty wedge between the two
      // quads — the sharper the turn, the bigger the bite out of the tarmac. A disc of the road's
      // own radius dropped on the shared vertex fills that wedge at any angle, without having to
      // work out mitres. Only INTERIOR vertices get one: the two ends of a street are caps, not
      // joins, and rounding those would bulge the tarmac out into the junction.
      if (i > 0) disc(x1, y1, half);
    }
  }

  // JUNCTIONS. Rounding the interior vertices of each polyline fixed the bends WITHIN a street, but
  // a junction is where two SEPARATE ways meet end-to-end, and an end was deliberately left square
  // as a cap — so the wedge simply reappeared at every corner where one road joins another. This is
  // not a curve-resolution problem and more points along the polyline would not touch it.
  //
  // The model already welds those ends into shared nodes and records which edges meet at each, so
  // the fix is to pave the node itself: one disc sized to the WIDEST road arriving there, which
  // covers the full mouth of every approach. Degree-1 nodes are true dead ends and stay square.
  const edgeById = new Map(world.edges.map(e => [e.id, e]));
  for (const n of (world.nodes ?? [])) {
    if (!n.edges || n.edges.length < 2) continue;
    let r = 0;
    for (const id of n.edges) {
      const e = edgeById.get(id);
      if (e && e.width / 2 > r) r = e.width / 2;
    }
    if (r > 0) disc(n.x, n.y, r);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  // World-space asphalt UVs agree wherever road ribbons overlap at a junction.
  for (let i = 0; i < pos.length / 3; i++) { uv[i * 2] = pos[i * 3] / 4; uv[i * 2 + 1] = -pos[i * 3 + 2] / 4; }
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('aMarkA', new THREE.Float32BufferAttribute(markA, 4));
  g.setAttribute('aMarkB', new THREE.Float32BufferAttribute(markB, 4));
  g.setIndex(idx);
  g.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({color: 0xffffff, roughness: 0.55, metalness: 0.0, map: asphaltTexture()});
  mat.userData.wet = {value: 0}; // driven by rain + night in update()
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uWet = mat.userData.wet;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWorldR;\n' + MARK_VERTEX_HEAD)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWorldR = (modelMatrix * vec4(position, 1.0)).xyz;\n' + MARK_VERTEX_BODY);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vWorldR;
        float rhash(vec2 p){ p = fract(p * vec2(0.1031, 0.1030)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x); }
        float rnoise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
          return mix(mix(rhash(i), rhash(i+vec2(1,0)), f.x), mix(rhash(i+vec2(0,1)), rhash(i+vec2(1,1)), f.x), f.y); }
        ${MARK_FRAGMENT_HEAD}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        // 아스팔트: 골재 두 크기(7cm, 2cm) + 얼룩 두 겹(타일 반복이 안 보이게) + 이음 균열.
        float agg = rhash(floor(vWorldR.xz * 14.0)) * 0.6 + rhash(floor(vWorldR.xz * 48.0)) * 0.4;
        float blotch = rnoise(vWorldR.xz * 0.11) * 0.6 + rnoise(vWorldR.xz * 0.031) * 0.4;
        float seam = smoothstep(0.985, 1.0, rnoise(vWorldR.xz * 0.45));
        diffuseColor.rgb *= (0.94 + agg * 0.13) * (0.95 + blotch * 0.11);
        diffuseColor.rgb *= 1.0 - seam * 0.12;
        ${MARK_FRAGMENT_BODY}`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, 0.16, uWet);`)
      .replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>
        metalnessFactor = mix(metalnessFactor, 0.5, uWet);`);
    shader.fragmentShader = 'uniform float uWet;\n' + shader.fragmentShader;
  };
  const m = new THREE.Mesh(g, mat);
  m.receiveShadow = true;
  return m;
}

// The Grand Duchess Charlotte bridge is red, and everyone in Luxembourg calls it by that
// colour. Its OSM segments get side girders and posts so the crossing reads as THE bridge
// rather than as tarmac over nothing. Purely additive: the deck stays a normal road.
function buildMarkings(world, marks = null) {
  const pos = [], idx = [];
  let v = 0;
  const quad = (cx, cz, hx, hz, ax, az) => {
    // a rectangle centred at (cx,cz), half-extents along axis (ax,az)=length dir and its normal.
    // Each corner rides the terrain (+0.05 above the road) so markings drape the hills with the road.
    const nx = -az, nz = ax;
    const cxA = cx + ax*hx + nx*hz, czA = cz + az*hx + nz*hz;
    const cxB = cx - ax*hx + nx*hz, czB = cz - az*hx + nz*hz;
    const cxC = cx + ax*hx - nx*hz, czC = cz + az*hx - nz*hz;
    const cxD = cx - ax*hx - nx*hz, czD = cz - az*hx - nz*hz;
    pos.push(cxA, groundHeight(cxA, -czA) + 0.05, -czA,
             cxB, groundHeight(cxB, -czB) + 0.05, -czB,
             cxC, groundHeight(cxC, -czC) + 0.05, -czC,
             cxD, groundHeight(cxD, -czD) + 0.05, -czD);
    // 위에서 봤을 때 반시계(법선 +y). 예전 순서(v, v+2, v+1)는 법선이 아래를 향해 뒷면 컬링으로 전부 안 보였다.
    idx.push(v, v+1, v+2, v+1, v+3, v+2); v += 4;
  };
  // 차선·중앙선·정지선·화살표는 도로 셰이더(roadmarks.js)가 그린다. 여기는 횡단보도만.
  // 한국식 횡단보도: 진행 방향으로 긴 흰 막대(폭 45cm, 길이 4m)가 도로 폭 전체에 0.9m 간격으로 놓인다.
  if (marks) {
    for (const cw of marks.crosswalks) {
      const nx = -cw.uy, ny = cw.ux;
      for (let s = -cw.half + 0.55; s <= cw.half - 0.3; s += 0.9) {
        quad(cw.x + nx * s, cw.y + ny * s, 2.0, 0.225, cw.ux, cw.uy);
      }
    }
  }
  // (예전 방식) 노면 표시 정보가 없을 때만: 가장 가까운 넓은 도로를 가로지르는 막대
  for (const p of (marks ? [] : (world.crossings ?? []))) {
    // find nearest drivable edge point for orientation
    let best = null, bd = 1e9;
    for (const e of world.edges) {
      if (e.width < 7) continue;
      for (let i = 0; i < e.pts.length - 1; i++) {
        const mx = (e.pts[i][0]+e.pts[i+1][0])/2, my = (e.pts[i][1]+e.pts[i+1][1])/2;
        const dd = (mx-p[0])**2 + (my-p[1])**2;
        if (dd < bd) { bd = dd; best = {e, i}; }
      }
    }
    if (!best || bd > 25*25) continue;
    const e = best.e, [x1,y1] = e.pts[best.i], [x2,y2] = e.pts[best.i+1];
    const len = Math.hypot(x2-x1, y2-y1) || 1, ax = (x2-x1)/len, az = (y2-y1)/len;
    const half = e.width/2;
    for (let s = -half + 0.5; s < half; s += 1.0) {
      const cx = p[0] + (-az)*s, cz = p[1] + ax*s;
      quad(cx, cz, 0.35, half*0.6, ax, az); // bar across, aligned with travel
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx); g.computeVertexNormals();
  // 조명을 받는 재질: 밤에 횡단보도만 빛나 보이지 않게.
  const m = new THREE.Mesh(g, new THREE.MeshLambertMaterial({color: 0xe4e2da}));
  m.renderOrder = 1;
  return m;
}

function buildPontRouge(world) {
  const group = new THREE.Group();
  const red = new THREE.MeshLambertMaterial({color: 0xb02a20});
  const girder = [], posts = [];
  for (const e of world.edges) {
    if (!/pont grande-duchesse charlotte/i.test(e.name ?? '')) continue;
    for (let i = 0; i < e.pts.length - 1; i++) {
      const [x1, y1] = e.pts[i], [x2, y2] = e.pts[i + 1];
      const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy) || 1;
      const nx = -dy / len, ny = dx / len, half = e.width / 2 + 0.6;
      for (const s of [1, -1]) {
        // side girder: a long thin box per segment per side
        const gx = (x1 + x2) / 2 + nx * half * s, gy = (y1 + y2) / 2 + ny * half * s;
        const beam = new THREE.Mesh(new THREE.BoxGeometry(len, 2.6, 0.5), red);
        beam.position.set(gx, (e.deckHeights[i] + e.deckHeights[i + 1]) / 2 + 1.3, -gy);
        beam.rotation.set(0, Math.atan2(dy, dx), Math.atan2(e.deckHeights[i + 1] - e.deckHeights[i], len), 'YXZ');
        girder.push(beam);
        // posts every ~10m
        for (let d = 5; d < len; d += 10) {
          const px = x1 + dx / len * d + nx * half * s, py = y1 + dy / len * d + ny * half * s;
          const post = new THREE.Mesh(new THREE.BoxGeometry(0.4, 4.2, 0.4), red);
          post.position.set(px, e.deckHeights[i] + (e.deckHeights[i + 1] - e.deckHeights[i]) * d / len + 2.1, -py);
          posts.push(post);
        }
      }
    }
  }
  for (const m of [...girder, ...posts]) { m.castShadow = true; group.add(m); }
  return group;
}

// One merged extrusion for every building; the facade lives in the fragment shader.
// Per-fragment facade from world position: zero textures, crisp at any distance.
//
// 동탄 외관. OSM 건물 종류·이름·높이로 나눈다(src/render/buildingdress.js의 classifyBuildings):
//   - 판상형(SLAB)·타워형(TOWER) 아파트: 미색 벽, 세대 벽기둥, 층마다 발코니 띠와 확장형 통창, 1층 화강석
//     저층부와 공동현관, 꼭대기 색 띠. 판상형 박공벽과 타워형 큰 벽에는 단지 로고와 "1203" 같은 동 번호.
//     밤에는 세대 단위로 따뜻한/차가운 불이 켜진다. 지붕 위에 옥탑(기계실)이 선다.
//   - 업무·상업 고층(OFFICE): 유리 커튼월, 층마다 스팬드럴 띠, 1층 로비와 간판.
//   - 초고층(LANDMARK, 150m 이상): 커튼월 + 세로 핀 + 밤에 빛나는 꼭대기. OSM 높이를 그대로 쓴다.
//   - 저층 상가(LOW): 타일 벽, 1층 상가 유리, 업종 이름 간판(근처 OSM POI 업종 우선, 상호 없음).
//   - 단독·저층 주거(HOUSE): 간판 없는 벽과 창.
// 건물마다 벽색과 강조색을 위치에서 결정적으로 뽑아 정점 속성으로 넘긴다(새로고침해도 같다).
const APT_WALLS = [0xe2ded6, 0xdcd8ce, 0xe6e0d2, 0xd4d4d0, 0xe0dacb, 0xd6cebf, 0xdfe0dc];
const APT_ACCENTS = [0x2d4766, 0x6e3434, 0x3c6150, 0x5a4a3c, 0x4a5058, 0x8a7448, 0x2f5f7a, 0x7a5a3a];
const LOW_WALLS = [0xb8b2a8, 0x9a948c, 0xc9c1b2, 0x8c5c4a, 0xa86e56, 0xd4d0c8, 0x7f8790, 0xbfae96];
const OFFICE_FRAMES = [0x8a929a, 0x6f7780, 0xb0b4b8, 0x4c5560, 0x9a9488];
function buildBuildings(world) {
  const pos = [], norm = [], rnd = [], idx = [], bas = [], hgt = [], wall = [], acc = [], segs = [], gnd = [];
  const kindA = [], signA = [], shopA = [];
  const cW = new THREE.Color(), cA = new THREE.Color();
  const dress = classifyBuildings(world);
  const counts = {};
  let v = 0;
  const pushFlat = (pts, base, top, h, seed, kind, shop) => {
    // 평지붕 — ear-clipped. Fan triangulation was tried first and produced a black pyramid over a
    // concave footprint. ShapeUtils handles concavity and costs nothing at build time.
    const roofStart = v;
    const flat = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const [x, y] = pts[i];
      pos.push(x, top, -y); norm.push(0, 1, 0); bas.push(base); segs.push(0, 0, 0); gnd.push(0);
      rnd.push(seed); hgt.push(h); wall.push(cW.r, cW.g, cW.b); acc.push(cA.r, cA.g, cA.b);
      kindA.push(kind); signA.push(0, 0, 0, 0); shopA.push(shop[0], shop[1]);
      flat.push(new THREE.Vector2(x, y));
      v++;
    }
    for (const tri of THREE.ShapeUtils.triangulateShape(flat, [])) {
      idx.push(roofStart + tri[0], roofStart + tri[2], roofStart + tri[1]);
    }
  };
  const pushWalls = (pts, base, foundation, top, h, seed, kind, shop, numWalls = null, number = 0) => {
    const n = pts.length;
    for (let i = 0; i < n - 1; i++) {
      const [x1, y1] = pts[i], [x2, y2] = pts[i + 1];
      const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy) || 1;
      const nx = dy / len, nz = dx / len;
      // ~2cm outward nudge per building, seeded: OSM building:part outlines share planes with
      // their parent building, and two coplanar facades with different window seeds z-fight
      // into a dithered static patch. The nudge is invisible and breaks every such tie.
      const ox = nx * (0.015 + seed * 0.025), oy = -nz * (0.015 + seed * 0.025);
      // 동 번호 벽: (번호, 자릿수 + 글자폭/10, 벽 가운데 월드 x, 월드 z)
      const nw = numWalls?.get(i);
      const sg = nw ? [number, String(number).length + nw.chW / 10, nw.cx, -nw.cy] : [0, 0, 0, 0];
      // 경사지 기단: 바닥은 무게중심 지면에 앉히므로 오르막 쪽 벽은 땅이 기단·현관을 덮고, 내리막 쪽은
      // 현관이 길 위로 뜬다. 정점마다 "이 자리 지면 - 바닥 지면"(aGnd)을 넘겨 셰이더가 저층부·현관·상가
      // 유리를 그 자리의 실제 지면선에 맞춘다(위층 창 줄은 바닥 기준 그대로). 긴 벽은 지면을 따라가도록
      // 16m 이하 조각으로 나눈다. aSeg의 벽 좌표는 조각을 지나도 이어진다.
      const pieces = Math.max(1, Math.ceil(len / 16));
      for (let p = 0; p < pieces; p++) {
        const f0 = p / pieces, f1 = (p + 1) / pieces;
        const ax = x1 + dx * f0 + ox, ay = y1 + dy * f0 + oy, bx = x1 + dx * f1 + ox, by = y1 + dy * f1 + oy;
        pos.push(ax, foundation, -ay, bx, foundation, -by, ax, top, -ay, bx, top, -by);
        const ga = groundHeight(ax, -ay) - (base + 0.3), gb = groundHeight(bx, -by) - (base + 0.3);
        gnd.push(ga, gb, ga, gb);
        for (let k = 0; k < 4; k++) {
          norm.push(nx, 0, nz); bas.push(base);
          rnd.push(seed); hgt.push(h); wall.push(cW.r, cW.g, cW.b); acc.push(cA.r, cA.g, cA.b);
          kindA.push(kind); signA.push(...sg); shopA.push(shop[0], shop[1]);
        }
        // 벽 자체 좌표: 시작점 0 → 끝점 len, 벽 길이, 벽 번호. 공동현관을 이 좌표로 놓아야
        // 벽 끝·모서리에서 잘리지 않는다.
        const u0 = len * f0, u1 = len * f1;
        segs.push(u0, len, i, u1, len, i, u0, len, i, u1, len, i);
        idx.push(v, v + 2, v + 1, v + 1, v + 2, v + 3);
        v += 4;
      }
    }
  };
  for (const bl of world.buildings) {
    const pts = bl.pts, n = pts.length, h = bl.h;
    // Drop degenerate footprints: OSM building:part and barrier=wall outlines can be a sliver
    // (2 points, or a near-zero-area strip) and extrude into a 2D wall standing on edge — the
    // "thin wall" artifact. A real building encloses area; require it.
    let area2 = 0;
    for (let i = 0; i < n - 1; i++) area2 += pts[i][0] * pts[i + 1][1] - pts[i + 1][0] * pts[i][1];
    if (n < 4 || Math.abs(area2) < 12) continue;
    // Deterministic per-building seed from the footprint, so colours survive a reload.
    const seed = pseudo(pts[0][0] * 0.137 + pts[0][1] * 0.271 + n * 1.7);
    const info = dress.get(bl) ?? {kind: h >= APT_MIN_H ? BK.SLAB : BK.LOW, number: 0, numWalls: new Map(), words: [-1, -1]};
    const kind = info.kind;
    counts[kind] = (counts[kind] ?? 0) + 1;
    const apt = kind === BK.SLAB || kind === BK.TOWER;
    const pickOf = (list, salt) => list[Math.floor(pseudo(seed * 91.7 + salt) * list.length) % list.length];
    cW.setHex(pickOf(apt ? APT_WALLS : (kind === BK.OFFICE || kind === BK.LANDMARK) ? OFFICE_FRAMES : LOW_WALLS, 1.3));
    cA.setHex(pickOf(APT_ACCENTS, 7.9));
    // Seat the building at its footprint CENTROID's ground — where it meets the street — minus a
    // small 0.3m bury. Seating at the lowest corner sank street-facing storefronts below the road on
    // sloped footprints; the centroid keeps the visible face at street level. Top is floor + height.
    const base = seatGroundUnder(pts) - 0.3;
    const top = base + h;
    const foundation = Math.min(base, minGroundUnder(pts) - 0.5);
    pushWalls(pts, base, foundation, top, h, seed, kind, info.words, apt ? info.numWalls : null, info.number);
    pushFlat(pts, base, top, h, seed, kind, info.words);
    // 옥탑: 지붕 위 기계실·계단실(같은 벽색, 위에 강조색 띠)
    if (apt || kind === BK.LANDMARK) {
      for (const box of rooftopBoxes(bl, kind)) {
        pushWalls(box.pts, top, top, top + box.h, box.h, seed, BK.ROOFTOP, [-1, -1]);
        pushFlat(box.pts, top, top + box.h, box.h, seed, BK.ROOFTOP, [-1, -1]);
        counts.rooftop = (counts.rooftop ?? 0) + 1;
      }
    }
  }
  window.__props = Object.assign(window.__props ?? {}, {dongNumbers: [...dress.entries()]
    .filter(([, i]) => i.numWalls.size).slice(0, 40)
    .map(([b, i]) => ({id: b.id, number: i.number, kind: i.kind, h: b.h, walls: [...i.numWalls.values()].map(w => [w.cx, w.cy])}))});
  console.info(`building facades: ${Object.entries(counts).map(([k, c]) => `${Object.keys(BK).find(n => BK[n] === Number(k))?.toLowerCase() ?? k} ${c}`).join(', ')}`);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aBase', new THREE.Float32BufferAttribute(bas, 1));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  g.setAttribute('aRnd', new THREE.Float32BufferAttribute(rnd, 1));
  g.setAttribute('aH', new THREE.Float32BufferAttribute(hgt, 1));
  g.setAttribute('aWall', new THREE.Float32BufferAttribute(wall, 3));
  g.setAttribute('aAcc', new THREE.Float32BufferAttribute(acc, 3));
  g.setAttribute('aSeg', new THREE.Float32BufferAttribute(segs, 3));
  g.setAttribute('aGnd', new THREE.Float32BufferAttribute(gnd, 1));
  g.setAttribute('aKind', new THREE.Float32BufferAttribute(kindA, 1));
  g.setAttribute('aSign', new THREE.Float32BufferAttribute(signA, 4));
  g.setAttribute('aShop', new THREE.Float32BufferAttribute(shopA, 2));
  g.setIndex(idx);

  const uniforms = {
    uNight: {value: 0},
    uRoof: {value: new THREE.Color(0x77756f)},     // 평지붕 콘크리트
  };
  const NW = WORDS.length.toFixed(1), WC = WORD_COLS.toFixed(1), WR = WORD_ROWS.toFixed(1);
  const mat = new THREE.ShaderMaterial({
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.lights, THREE.UniformsLib.fog, uniforms]),
    lights: true, fog: true,
    // Double-sided so no building is ever HOLLOW: walls render from inside as well as outside, which
    // (a) stops the see-through/empty-shell look when the camera clips into a facade, and (b) rescues
    // any OSM footprint wound the "wrong" way whose outward normals would otherwise face inward and
    // cull its street-facing walls to invisible. The lambert term below flips the normal to face the
    // camera so interior faces light correctly rather than going flat-black.
    side: THREE.DoubleSide,
    vertexShader: `
      #include <common>
      #include <fog_pars_vertex>
      #include <shadowmap_pars_vertex>
      attribute float aRnd; attribute float aBase; attribute float aH; attribute vec3 aWall; attribute vec3 aAcc; attribute vec3 aSeg; attribute float aGnd;
      attribute float aKind; attribute vec4 aSign; attribute vec2 aShop;
      varying float vGnd; varying float vKind; varying vec4 vSign; varying vec2 vShop;
      varying float vRnd; varying float vLocalY; varying float vH; varying vec3 vWall; varying vec3 vAcc; varying vec3 vSeg;
      varying vec3 vWorld; varying vec3 vNormalW;
      void main(){
        vRnd = aRnd; vH = aH; vWall = aWall; vAcc = aAcc; vSeg = aSeg; vGnd = aGnd;
        vKind = aKind; vSign = aSign; vShop = aShop;
        vLocalY = position.y - aBase;   // height above THIS building's own floor, terrain-independent
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorld = wp.xyz;
        vNormalW = normalize(mat3(modelMatrix) * normal);
        vec4 mvPosition = viewMatrix * wp;
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
        #if NUM_DIR_LIGHT_SHADOWS > 0
          vec4 shadowWorldPosition = wp + vec4(vNormalW * 0.05, 0.0);
          vDirectionalShadowCoord[0] = directionalShadowMatrix[0] * shadowWorldPosition;
        #endif
      }`,
    fragmentShader: `
      #include <common>
      #include <packing>
      #include <fog_pars_fragment>
      #include <bsdfs>
      #include <lights_pars_begin>
      #include <shadowmap_pars_fragment>
      #include <shadowmask_pars_fragment>
      uniform float uNight; uniform vec3 uRoof;
      uniform sampler2D uDigits; uniform sampler2D uWords;
      varying float vGnd; varying float vKind; varying vec4 vSign; varying vec2 vShop;
      varying float vRnd; varying float vLocalY; varying float vH; varying vec3 vWall; varying vec3 vAcc; varying vec3 vSeg;
      varying vec3 vWorld; varying vec3 vNormalW;
      // cheap hash — per-window randomness
      // Inputs wrapped small before sin(): on Apple GPUs sin() of large arguments loses all
      // precision and the hash collapses to a constant — which rendered every window unlit.
      float hash(vec2 p){ p = fract(p * vec2(0.1031, 0.1030)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x); }
      // 한국 간판: 채도 높은 원색 몇 가지 중 하나
      vec3 signColor(vec2 s){
        float k = hash(s * 1.37);
        if (k < 0.2) return vec3(0.85, 0.12, 0.10);
        if (k < 0.4) return vec3(0.10, 0.30, 0.80);
        if (k < 0.55) return vec3(0.95, 0.75, 0.10);
        if (k < 0.7) return vec3(0.10, 0.55, 0.30);
        if (k < 0.85) return vec3(0.95, 0.95, 0.92);
        return vec3(0.55, 0.15, 0.55);
      }
      // 밤 세대 조명: 차가운 LED 백색과 따뜻한 전구색이 섞인다
      vec3 homeLight(vec2 c){
        return mix(vec3(0.92, 0.96, 1.0), vec3(1.0, 0.80, 0.55), step(0.55, hash(c * 3.1))) * (1.15 + 0.4 * hash(c * 5.3));
      }
      // 간판 글자: 아틀라스의 word번째 칸, 칸 안 좌표 t(0..1). 흰 글자 알파를 돌려준다.
      float wordAlpha(float word, vec2 t, float lod){
        float inside = step(0.0, t.x) * step(t.x, 1.0) * step(0.0, t.y) * step(t.y, 1.0);
        vec2 uv = vec2((mod(word, ${WC}) + clamp(t.x, 0.0, 1.0)) / ${WC}, 1.0 - (floor(word / ${WC}) + 1.0 - clamp(t.y, 0.0, 1.0)) / ${WR});
        return textureLod(uWords, uv, lod).r * inside;
      }
      // 간판 한 칸: 바탕색 s 위에 업종 글자. 흰 바탕이면 빨간 글자.
      vec3 signFace(vec2 cell, vec2 t, float lod){
        vec3 s = signColor(cell);
        float hw = hash(cell * 3.1 + 0.7);
        float word = floor(hash(cell * 5.7 + 1.3) * ${NW});
        word = (hw < 0.7 && vShop.y >= 0.0) ? vShop.y : word;
        word = (hw < 0.45 && vShop.x >= 0.0) ? vShop.x : word;
        float a = wordAlpha(word, t, lod);
        vec3 ink = s.r + s.g + s.b > 2.6 ? vec3(0.75, 0.08, 0.08) : vec3(1.0);
        return mix(s, ink, a);
      }
      void main(){
        bool roof = vNormalW.y > 0.7;
        // 카메라 쪽을 보는 법선. gl_FrontFacing으로 뒤집으면 발자국 감김 방향(OSM은 정해져 있지 않다)에
        // 따라 바깥에서 본 벽이 안쪽 법선을 갖게 되어 조명과 글자 방향이 틀어졌다. 카메라 위치로 정한다.
        vec3 N = dot(vNormalW, cameraPosition - vWorld) >= 0.0 ? vNormalW : -vNormalW;
        vec3 nl = vec3(0.0);
        #if NUM_DIR_LIGHTS > 0
          nl += directionalLights[0].color * max(dot(N, directionalLights[0].direction), 0.0) * getShadowMask();
        #endif
        nl += ambientLightColor;
        vec3 selfLit = vec3(0.035, 0.04, 0.055);    // night walls silhouette instead of vanishing
        // 벽 좌표: 벽을 바깥에서 본 사람 기준 오른쪽(+) 방향 거리 x 높이. 카메라를 향한 법선(N)으로
        // 잡아야 발자국 감김 방향과 상관없이 글자가 뒤집히지 않는다.
        vec2 tN = vec2(N.z, -N.x);
        vec2 fc = vec2(dot(vWorld.xz, tN), vLocalY);
        // 글자 텍스처 LOD: 픽셀 하나가 덮는 미터(분기 밖에서 미분). 분기 안에서는 textureLod만 쓴다
        // (D3D 셰이더 컴파일러는 분기 안의 미분·암묵적 미분 샘플링을 싫어한다).
        float mpp = max(max(abs(dFdx(fc.x)), abs(dFdy(fc.x))), max(abs(dFdx(vLocalY)), abs(dFdy(vLocalY))));
        float lodWords = log2(max(mpp * 70.0, 1e-3));
        float lodDigits = log2(max(mpp * 32.0, 1e-3));
        // 이 자리 지면선 기준 높이. 저층부·현관·상가 유리는 이것으로, 층 줄은 vLocalY로 그린다.
        float gy = vLocalY - clamp(vGnd, -8.0, 8.0);
        float kind = floor(vKind + 0.5);
        vec3 col;

        if (roof) {
          // 평지붕 콘크리트: 방수 도장 얼룩과 신축 줄눈
          vec3 base = uRoof * (0.9 + 0.2 * hash(vec2(vRnd, 4.0)));
          float seam = min(fract(vWorld.x / 6.0), fract(vWorld.z / 6.0));
          base *= mix(0.88, 1.0, smoothstep(0.0, 0.015, seam));
          base *= 0.95 + 0.1 * hash(floor(vWorld.xz * 0.7));
          col = base * (nl + selfLit);

        } else if (kind > 5.5) {
          // ---------------- 옥탑(기계실·계단실) ----------------
          vec3 wallC = vWall * 0.97;
          col = wallC * (nl + selfLit);
          if (vLocalY > vH - 0.6) col = vAcc * (nl + selfLit);
          if (fract(fc.x / 9.0) < 0.11 && vLocalY < 2.2) col = vec3(0.25, 0.26, 0.28) * (nl + selfLit);   // 철문

        } else if (kind > 0.5 && kind < 2.5) {
          // ---------------- 아파트 ----------------
          bool tower = kind > 1.5;
          float S = 2.9;                                   // 층고
          float UNIT = tower ? 5.6 : 7.5;                  // 세대 폭(타워형은 좁고 세로 강조가 많다)
          float storey = floor(vLocalY / S), sy = fract(vLocalY / S);
          float unitId = floor(fc.x / UNIT), ux = fract(fc.x / UNIT);
          vec2 cellId = vec2(unitId, storey);
          float topY = vH;
          bool podium = gy < S * 1.2;                 // 1층 화강석 저층부
          bool parapet = vLocalY > topY - 1.1;             // 옥상 난간벽
          bool crown = vLocalY > topY - S * (tower ? 3.2 : 2.2);   // 꼭대기 색 띠
          bool pier = ux < 0.14;                           // 세대 사이 벽기둥
          bool accentPier = tower && pier && mod(unitId, 3.0) < 0.5;   // 타워형: 세 세대마다 색 기둥
          vec3 wallC = vWall * (0.985 + 0.03 * hash(floor(fc * 1.5)));   // 도장 얼룩
          col = wallC * (nl + selfLit);
          // 동 번호 벽: 판상형 박공벽은 창 없는 민벽, 타워형은 번호 둘레만 민벽.
          bool numWall = vSign.x > 0.5;
          float digits = floor(vSign.y + 0.001), chW = fract(vSign.y) * 10.0, chH = chW * 1.45;
          float xr = fc.x - dot(vSign.zw, tN);
          float y0 = topY - 3.4 - chH;
          bool numPanel = numWall && (!tower || (abs(xr) < digits * chW * 0.5 + 1.2 && vLocalY > y0 - 1.0 && vLocalY < y0 + chH + 3.6));

          if (podium) {
            // 1층은 막힌 화강석 저층부로 그린다. 처음엔 필로티(기둥 사이가 빈 어두운 공간)로
            // 그렸는데, 벽 지오메트리와 충돌 footprint는 그대로라 차가 들어가려다 보이지 않는
            // 벽에 부딪힌다(코덱스 리뷰). 그래서 판석 줄눈이 보이는 단단한 벽으로 읽히게 하고,
            // 개구부는 문 크기의 공동현관만 둔다. 문틀·캐노피가 있어 빈 통로로 오해되지 않는다.
            vec3 stone = mix(vec3(0.42, 0.41, 0.40), vec3(0.55, 0.53, 0.50), hash(vec2(vRnd, 9.0)));
            stone *= 0.95 + 0.1 * hash(floor(vec2(fc.x / 1.2, vLocalY / 0.6)) + vRnd * 3.0);
            float sj = min(fract(fc.x / 1.2), fract(vLocalY / 0.6));
            stone *= mix(0.72, 1.0, smoothstep(0.0, 0.03, sj));               // 판석 줄눈
            col = stone * (nl + selfLit);
            // 공동현관: 폭 2.4m 높이 2.4m 유리문 + 문틀 + 캐노피(반폭 2.2m).
            // 벽 자체 좌표(vSeg.x = 시작점부터 거리, vSeg.y = 벽 길이)로 놓는다: 벽을 약 30m 칸으로
            // 균등 분할하고 칸 가운데에만 둔다. 10m 미만 벽에는 두지 않는다.
            float wallLen = vSeg.y;
            float nSeg = max(1.0, floor(wallLen / 30.0 + 0.5));
            float segLen = wallLen / nSeg;
            float k = min(floor(vSeg.x / segLen), nSeg - 1.0);
            float ddx = abs(vSeg.x - (k + 0.5) * segLen);
            bool hasDoor = wallLen >= 10.0 && hash(vec2(k + vSeg.z * 7.0, vRnd * 17.0)) < 0.5;
            if (hasDoor && ddx < 1.45 && gy < 2.75) {
              if (ddx > 1.2 || gy > 2.5) {
                col = vec3(0.12, 0.12, 0.13) * (nl + selfLit);               // 짙은 금속 문틀
              } else {
                vec3 dayG = vec3(0.16, 0.2, 0.23) * (nl * 0.5 + 0.35);
                col = mix(dayG, vec3(1.0, 0.9, 0.72) * 1.2, uNight);          // 밤엔 현관 로비 조명
                if (ddx < 0.03) col *= 0.3;                                      // 양여닫이 문 가운데선
              }
            } else if (hasDoor && ddx < 2.2 && gy > 2.75 && gy < 3.05) {
              col = wallC * 1.02 * (nl + selfLit);                           // 현관 캐노피
            }
          } else if (parapet) {
            col = mix(vAcc, wallC, step(0.55, fract((vLocalY - topY + 1.1) / 1.1 * 1.0))) * (nl + selfLit);
          } else if (numPanel) {
            // 민벽: 위쪽 색 띠만 이어지고 세로로 얕은 줄눈
            col = (crown && !numWall ? vAcc : wallC) * (nl + selfLit);
            col *= 0.97 + 0.03 * step(0.5, fract(fc.x / 3.0));
          } else if (pier) {
            col = (crown || accentPier ? vAcc : wallC * 0.93) * (nl + selfLit);
          } else if (sy < 0.42) {
            // 발코니 난간 띠(밝은 판) + 슬래브 끝의 얇은 그림자선
            vec3 band = crown ? vAcc : wallC * 1.04;
            col = band * (nl + selfLit);
            if (sy > 0.39) col *= 0.62;
          } else if (sy > 0.9) {
            col = wallC * 0.9 * (nl + selfLit);            // 창 위 인방
          } else {
            // 확장형 통창: 하늘이 비친 청록 유리, 세 칸 창살, 일부 세대는 커튼
            float gx = (ux - 0.14) / 0.86;
            bool mullion = fract(gx * 3.0) < 0.025 || fract(gx * 3.0) > 0.985;
            float h1 = hash(cellId + vRnd * 37.0);
            vec3 sky = mix(vec3(0.16, 0.22, 0.26), vec3(0.38, 0.46, 0.52), hash(cellId * 1.7));
            sky = mix(sky, vec3(0.70, 0.66, 0.58), step(0.72, h1) * 0.45);   // 커튼
            // 위쪽이 조금 더 밝게 하늘을 비춘다
            sky *= 0.85 + 0.3 * smoothstep(0.42, 0.9, sy);
            float lum = dot(nl, vec3(0.333));
            vec3 dayGlass = sky * (0.45 + 0.55 * clamp(lum, 0.0, 1.2));
            float lit = step(h1, 0.62) * uNight;
            col = mix(dayGlass, homeLight(cellId), lit);
            if (mullion) col = wallC * 0.95 * (nl + selfLit) + vec3(0.02) * uNight;
          }
          // 동 번호 "1203"과 그 위 단지 로고(강조색 마름모). 상호·단지 이름은 쓰지 않는다.
          if (numWall && !podium) {
            float lx = xr + digits * chW * 0.5, ly = vLocalY - y0;
            if (lx > 0.0 && lx < digits * chW && ly > 0.0 && ly < chH) {
              float kk = floor(lx / chW);
              float dg = mod(floor(vSign.x / pow(10.0, digits - 1.0 - kk) + 0.0001), 10.0);
              vec2 guv = vec2((dg + clamp(fract(lx / chW) * 1.12 - 0.06, 0.0, 1.0)) / 10.0, ly / chH);
              float a = textureLod(uDigits, guv, lodDigits).r;
              col = mix(col, vAcc * 0.6 * (nl + selfLit) + vAcc * 0.25 * uNight, a);
            }
            vec2 lp = vec2(xr, vLocalY - (y0 + chH + 1.5));
            float logo = step(abs(lp.x) + abs(lp.y) * 1.2, chW * 0.55);
            float logoIn = step(abs(lp.x) + abs(lp.y) * 1.2, chW * 0.3);
            col = mix(col, vAcc * 1.05 * (nl + selfLit), logo * (1.0 - logoIn * 0.6));
          }

        } else if (kind > 2.5 && kind < 4.5) {
          // ---------------- 업무·상업 고층 / 초고층: 유리 커튼월 ----------------
          bool landmark = kind > 3.5;
          float S = landmark ? 3.3 : 3.8;
          float storey = floor(vLocalY / S), sy = fract(vLocalY / S);
          float px = fract(fc.x / 1.5);
          vec2 cell = vec2(floor(fc.x / 6.0), storey);
          float lum = dot(nl, vec3(0.333));
          float hgt01 = clamp(vLocalY / max(vH, 1.0), 0.0, 1.0);
          vec3 glass = mix(vec3(0.17, 0.24, 0.30), vec3(0.42, 0.52, 0.60), hgt01 * 0.55 + 0.45 * hash(floor(vec2(fc.x / 1.5, storey)) + vRnd));
          glass *= 0.5 + 0.5 * clamp(lum, 0.0, 1.3);
          float spandrel = step(sy, 0.18);
          float mull = max(step(px, 0.035), step(0.965, px));
          float lit = step(hash(cell + vRnd * 7.0), 0.5) * uNight * (1.0 - spandrel);
          col = mix(glass, vec3(0.85, 0.92, 1.0) * 1.05, lit);
          col = mix(col, vWall * 0.5 * (nl + selfLit), spandrel);
          col = mix(col, vWall * (nl + selfLit), mull);
          if (landmark) {
            float fin = step(fract(fc.x / 3.0), 0.07);
            col = mix(col, vWall * 1.1 * (nl + selfLit), fin);
            float band = step(fract(storey / 10.0), 0.09);
            col = mix(col, vWall * 0.95 * (nl + selfLit), band);
            col += vAcc * 1.6 * uNight * step(vH - 14.0, vLocalY);           // 밤에 빛나는 꼭대기
          }
          if (gy < 4.6) {
            // 1층 로비 유리 + 간판 띠
            vec3 lobby = mix(vec3(0.20, 0.24, 0.27) * (nl * 0.5 + 0.4), vec3(1.0, 0.93, 0.8) * 1.1, uNight);
            col = gy < 0.4 ? vWall * 0.5 * (nl + selfLit) : lobby;
            if (fract(fc.x / 3.0) < 0.03) col = vWall * 0.6 * (nl + selfLit);
            if (gy > 3.7 && gy < 4.4) {
              vec2 sc = vec2(floor(fc.x / 5.0), 0.0) + vRnd * 9.0;
              vec3 s = signFace(sc, vec2((fract(fc.x / 5.0) * 5.0 - 1.1) / 2.8, (gy - 3.7) / 0.7), lodWords);
              col = s * (nl * 0.6 + 0.25) + s * 0.9 * uNight;
            }
          }
          if (vLocalY > vH - 1.0) col = vWall * 0.8 * (nl + selfLit);              // 옥상 난간

        } else if (kind > 4.5) {
          // ---------------- 단독·저층 주거 ----------------
          float S = 3.0;
          float storey = floor(vLocalY / S), sy = fract(vLocalY / S);
          vec2 cell = vec2(floor(fc.x / 3.6), storey);
          float cx = fract(fc.x / 3.6);
          vec3 wallC = vWall * (0.975 + 0.05 * hash(floor(fc * 4.0)));
          col = wallC * (nl + selfLit);
          bool win = cx > 0.22 && cx < 0.78 && sy > 0.32 && sy < 0.8 && vLocalY < vH - 0.8 && gy > 0.6;
          if (win) {
            float h1 = hash(cell + vRnd * 23.0);
            vec3 dayGlass = mix(vec3(0.18, 0.22, 0.27), vec3(0.42, 0.5, 0.56), hash(cell * 1.3));
            col = mix(dayGlass * (nl * 0.6 + 0.25), homeLight(cell), step(h1, 0.55) * uNight);
            if (abs(cx - 0.5) < 0.012) col = wallC * 0.9 * (nl + selfLit);
          }
          if (vLocalY > vH - 0.5) col = wallC * 0.8 * (nl + selfLit);

        } else {
          // ---------------- 상가·저층 ----------------
          float S = 3.4;
          float storey = floor(vLocalY / S), sy = fract(vLocalY / S);
          vec2 cell = vec2(floor(fc.x / 3.0), storey);
          float cx = fract(fc.x / 3.0);
          bool ground = gy < 3.4 && gy > 0.35;
          vec3 wallC = vWall * (0.975 + 0.05 * hash(floor(fc * 5.0)));
          // 타일 줄눈
          float joint = min(fract(fc.x / 0.6), fract(fc.y / 0.3));
          wallC *= mix(0.9, 1.0, smoothstep(0.0, 0.06, joint));
          // 바닥 쪽 때: 바닥에서 12% 어둡고 2.5m에서 0으로. smoothstep은 edge0 < edge1이어야 한다.
          wallC *= 1.0 - (1.0 - smoothstep(0.0, 2.5, gy)) * 0.12;
          col = wallC * (nl + selfLit);
          if (ground) {
            if (gy < 0.7) col *= 0.6;                            // 하부 걸레받이
            vec2 shopCell = floor(fc / vec2(4.2, 3.4));
            vec2 shopIn = fract(fc / vec2(4.2, 3.4));
            bool shopGlass = gy > 0.7 && gy < 2.75 && shopIn.x > 0.06 && shopIn.x < 0.94 && fract(shopIn.x * 2.0) > 0.03;
            if (shopGlass) {
              float open = step(hash(shopCell * 2.3), 0.8);
              vec3 dayShop = mix(vec3(0.14, 0.17, 0.2), vec3(0.4, 0.47, 0.52), hash(shopCell * 1.9));
              vec3 nightShop = mix(vec3(0.95, 0.95, 0.9), vec3(1.0, 0.82, 0.55), hash(shopCell * 7.7)) * 1.1;
              col = mix(dayShop * (nl * 0.5 + 0.4), mix(dayShop * 0.3, nightShop, uNight), open);
            }
            // 1층 간판: 유리 위 전체 폭, 업종 이름
            if (gy > 2.75 && gy < 3.3) {
              vec3 s = signFace(shopCell + vRnd * 13.0, vec2((shopIn.x * 4.2 - 1.0) / 2.2, (gy - 2.75) / 0.55), lodWords);
              col = s * (nl * 0.6 + 0.25) + s * 0.9 * uNight;
            }
          } else if (vLocalY < vH - 0.8) {
            // 위층: 가로로 긴 창, 일부 칸에 간판(학원·의원 같은 위층 업종)
            bool win = cx > 0.08 && cx < 0.92 && sy > 0.36 && sy < 0.86;
            bool sign = sy > 0.1 && sy < 0.3 && hash(cell * 1.9 + vRnd) < 0.45;
            if (win) {
              float h1 = hash(cell + vRnd * 51.0);
              vec3 dayGlass = mix(vec3(0.18, 0.22, 0.27), vec3(0.45, 0.53, 0.6), hash(cell * 1.7));
              float lit = step(h1, 0.6) * uNight;
              col = mix(dayGlass * (nl * 0.6 + 0.25), homeLight(cell), lit);
            } else if (sign) {
              vec2 sc = vec2(floor(fc.x / 6.0), storey) + vRnd * 7.0;
              vec3 s = signFace(sc, vec2((fract(fc.x / 6.0) * 6.0 - 1.64) / 2.72, (sy - 0.1) / 0.2), lodWords);
              col = s * (nl * 0.6 + 0.25) + s * 0.8 * uNight;
            }
          } else {
            col = wallC * 0.85 * (nl + selfLit);                      // 옥상 난간
          }
        }
        gl_FragColor = vec4(col, 1.0);
        #include <fog_fragment>
      }`,
  });
  // 텍스처는 merge 뒤에 넣는다(UniformsUtils.merge가 텍스처를 복제하면 업로드 표시가 사라진다).
  mat.uniforms.uDigits = {value: digitAtlas()};
  mat.uniforms.uWords = {value: wordAtlas()};
  const mesh = new THREE.Mesh(g, mat);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  // UniformsUtils.merge CLONES its inputs, so the local `uniforms` object is not what the
  // material reads — updating it moved nothing on screen. Hand back the material's own.
  return {mesh, uniforms: mat.uniforms};
}

function buildPolys(polys, color, y) {
  const shapes = [];
  for (const pts of polys) {
    if (pts.length < 3) continue;
    const s = new THREE.Shape();
    s.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) s.lineTo(pts[i][0], pts[i][1]);
    shapes.push(s);
  }
  const g = new THREE.ShapeGeometry(shapes);
  g.rotateX(-Math.PI / 2); // ShapeGeometry XY -> ground XZ; model +Y becomes -Z, matching toV3
  const m = new THREE.Mesh(g, new THREE.MeshLambertMaterial({color}));
  drapeGeometry(g, y);
  m.receiveShadow = true;
  return m;
}

// A broadleaf, not a fir: a tapered trunk splitting into a few thick boughs, crowned by four
// overlapping deformed spheres so the canopy reads as bushy foliage from any angle — never the
// two-cone christmas tree it used to be. One merged geometry, instanced across every mapped tree,
// with per-instance scale, yaw and a green tint drawn from a small palette so a street of them
// does not look stamped from one mould.
function treeGeometry() {
  const parts = [];
  // trunk: a short tapered bole
  const trunk = new THREE.CylinderGeometry(0.16, 0.32, 2.4, 6); trunk.translate(0, 1.2, 0);
  parts.push(trunk);
  // three boughs angling up and out from the crotch — thin cylinders, just enough to read
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2 + 0.4;
    const bough = new THREE.CylinderGeometry(0.06, 0.13, 1.8, 4);
    // lean the bough outward: translate up its own length, then tilt and swing into place
    bough.translate(0, 0.9, 0);
    bough.rotateZ(0.5);
    bough.rotateY(a);
    bough.translate(0, 2.2, 0);
    parts.push(bough);
  }
  const g = mergeGeoms(parts);            // all bark, one material slot
  g.userData.trunkCount = parts.length;
  return g;
}
function crownGeometry() {
  // four low-poly spheres, each squashed and jittered, clustered into a lumpy canopy. Detail=1
  // icospheres are ~80 tris apiece; four of them per tree stays cheap enough to instance thousands.
  const blobs = [
    [0, 4.3, 0, 2.3], [1.5, 3.9, 0.4, 1.7], [-1.2, 4.0, -0.6, 1.6], [0.3, 5.2, 0.2, 1.5],
  ];
  const parts = [];
  for (const [x, y, z, r] of blobs) {
    const s = new THREE.IcosahedronGeometry(r, 1);
    // squash vertically and roughen each vertex so no blob is a clean ball
    const pos = s.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const vx = pos.getX(i), vy = pos.getY(i), vz = pos.getZ(i);
      const j = 0.82 + 0.36 * pseudo(vx * 3.1 + vy * 1.7 + vz * 2.3 + x);
      pos.setXYZ(i, vx * j, vy * 0.82 * j, vz * j);
    }
    s.computeVertexNormals();
    s.translate(x, y, z);
    parts.push(s);
  }
  return mergeGeoms(parts);
}
// small deterministic hash so the canopy is lumpy the same way every load (no per-frame Math.random)
function pseudo(n) { const s = Math.sin(n) * 43758.5453; return s - Math.floor(s); }

// Synthetic trees to green a sparse city. Street trees: every ~20m along the busier roads, set back
// on the pavement (off the carriageway), alternating sides. Fill trees: scattered inside the larger
// green polygons. Deterministic by position.
//
// Both kinds go through the SAME test, and the test is `siting.plantable` (src/render/siting.js) on
// top of the road and building checks. The street trees need it as badly as the park fill does —
// they are the ones that land on a cafe terrace or inside a bus shelter, because that is exactly
// where the pavement rhythm puts them.
function augmentTrees(world, onRoad, siting, marks = null) {
  const out = [];
  const scratch = [];
  const inBuilding = (x, y) => {
    const near = world.grid.near(x, y, 4, scratch);
    for (const b of near) { const a = b.aabb; if (x > a.minX && x < a.maxX && y > a.minY && y < a.maxY) return true; }
    return false;
  };
  const ok = (x, y) => !onRoad(x, y) && !inBuilding(x, y) && siting.plantable(x, y);
  // 가로수. 한국 신도시 큰길은 양쪽 보도에 8~10m 간격으로 한 수종을 줄지어 심는다(은행나무 아니면
  // 느티나무). 도로마다 이름(없으면 id)으로 수종을 하나 정한다. 이면도로는 한쪽씩 번갈아 16m.
  // 점 형식: [x, y, 수종] — 1 은행나무, 2 느티나무. buildTrees가 수종으로 색과 모양을 정한다.
  const LINED = new Set(['primary', 'secondary', 'tertiary', 'residential', 'living_street']);
  const MAJOR_ROAD = new Set(['primary', 'secondary', 'tertiary']);
  const medianLeft = marks?.medianLeft ?? new Set();
  const nameHash = (str) => { let h = 2166136261; for (const ch of String(str)) h = Math.imul(h ^ ch.codePointAt(0), 16777619); return (h >>> 0) / 4294967296; };
  let streetCount = 0, medianCount = 0;
  const medianSeen = new Set();
  for (const e of world.edges) {
    if (!LINED.has(e.kind)) continue;
    const major = MAJOR_ROAD.has(e.kind);
    const species = nameHash(e.name ?? `edge${e.id}`) < 0.55 ? 1 : 2;
    const spacing = major ? 9 : 16;
    const walk = walkWidth(e.width);
    const off0 = e.width / 2 + Math.max(0.9, Math.min(2.6, walk - 0.9));   // 보도 안쪽, 바깥 가장자리 근처
    let acc = 0, alt = 1;
    for (let i = 0; i < e.pts.length - 1; i++) {
      const [x1, y1] = e.pts[i], [x2, y2] = e.pts[i + 1];
      const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy) || 1;
      let d = spacing - acc;
      while (d < len) {
        const px = x1 + dx / len * d, py = y1 + dy / len * d;
        const sides = major ? [1, -1] : [alt];
        for (const side of sides) {
          // 분리 도로의 왼쪽(side 1)은 보도가 아니라 중앙분리대: 아래에서 따로 심는다.
          if (side === 1 && medianLeft.has(e.id)) continue;
          const off = off0 * side;
          const tx = px - dy / len * off, ty = py + dx / len * off;
          if (ok(tx, ty)) { out.push([tx, ty, species]); streetCount++; }
        }
        alt = -alt;
        d += spacing;
      }
      acc = (acc + len) % spacing;
    }
    // 중앙분리대 나무: 틈이 4m 넘는 곳에만 가운데 12m 간격. 상하행 두 간선이 같은 분리대를 공유하니
    // 6m 격자로 중복을 거른다.
    if (medianLeft.has(e.id)) {
      const half = e.width / 2;
      let acc2 = 0;
      for (let i = 0; i < e.pts.length - 1; i++) {
        const [x1, y1] = e.pts[i], [x2, y2] = e.pts[i + 1];
        const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy) || 1;
        const nx = -dy / len, ny = dx / len;
        for (let d = 12 - acc2; d < len; d += 12) {
          const px = x1 + dx / len * d, py = y1 + dy / len * d;
          let gap = null;
          for (let g = 0.25; g <= 30; g += 0.5) if (onRoad(px + nx * (half + g), py + ny * (half + g))) { gap = g - 0.25; break; }
          if (gap === null || gap < 4) continue;
          const tx = px + nx * (half + gap / 2), ty = py + ny * (half + gap / 2);
          const key = `${Math.round(tx / 6)}:${Math.round(ty / 6)}`;
          if (medianSeen.has(key)) continue;
          medianSeen.add(key);
          if (ok(tx, ty)) { out.push([tx, ty, 2]); medianCount++; }
        }
        acc2 = (acc2 + len) % 12;
      }
    }
  }
  console.info(`street trees: ${streetCount} along kerbs, ${medianCount} in medians`);
  // fill trees inside the bigger green polygons (grid scatter, point-in-poly)
  const inPoly = (x, y, poly) => {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1];
      if (((yi > y) !== (yj > y)) && (x < ((xj - xi) * (y - yi)) / (yj - yi) + xi)) inside = !inside;
    }
    return inside;
  };
  for (const poly of (world.green ?? [])) {
    let minx = 1e9, maxx = -1e9, miny = 1e9, maxy = -1e9;
    for (const [x, y] of poly) { if (x < minx) minx = x; if (x > maxx) maxx = x; if (y < miny) miny = y; if (y > maxy) maxy = y; }
    if ((maxx - minx) * (maxy - miny) < 400) continue;         // skip tiny verges
    for (let x = minx; x < maxx; x += 12) {
      for (let y = miny; y < maxy; y += 12) {
        const jx = x + pseudo(x * 0.7 + y) * 8, jy = y + pseudo(y * 0.3 - x) * 8;
        if (inPoly(jx, jy, poly) && ok(jx, jy)) out.push([jx, jy]);
      }
    }
  }
  return out;
}

const CROWN_TINTS = [0x3f6b3a, 0x4a7a41, 0x35603a, 0x567f3e, 0x2f5533, 0x6a8a3c];
// 은행나무: 밝은 황록, 느티나무: 짙은 녹색
const GINKGO_TINTS = [0x6f8f2e, 0x7a9933, 0x678a2b];
const ZELKOVA_TINTS = [0x3e6534, 0x46703a, 0x38592f];
/**
 * How many energetic hits a trunk of this scale takes before it comes down.
 *
 * The one place in the game where mass is graded, and it is graded off the scale the tree was already
 * DRAWN at, so the thing that looks thick is the thing that resists — a sapling and a mature plane
 * tree that go down alike is the version of this feature nobody would believe. `buildTrees` picks
 * that scale from a position hash, so this is stable across reloads for free.
 */
function trunkToughness(scale) { return scale < 1.0 ? 1 : scale < 1.36 ? 2 : 3; }

// 나무 LOD. 동탄은 나무가 약 2만 2천 그루라, 전부 상세 모델(그루당 392삼각형)로 그리고 그림자까지
//드리우면 나무만 프레임당 870만 삼각형이었다(전체의 약 70%, 렉의 주원인). 카메라에서 TREE_LOD_NEAR
// 안쪽 타일만 상세 모델 + 그림자, 그 밖은 저폴리 한 덩어리(약 28삼각형, 그림자 없음)로 그린다.
// 250m는 안개가 15%쯤 낀 거리라 교체가 잘 티 나지 않는다.
const TREE_LOD_NEAR = 250;
function treeLowGeometry() {
  // 수관 하나(디테일 0 이십면체, 20삼각형) + 사각 줄기(8삼각형). 정점색: 수관 흰색(인스턴스 색으로
  // 물듦), 줄기 갈색. 상세 모델과 같은 원점·크기라 쓰러짐 행렬을 그대로 공유한다.
  const crown = new THREE.IcosahedronGeometry(2.6, 0);
  crown.scale(1.15, 0.85, 1.15); crown.translate(0.1, 4.4, 0);
  const trunk = new THREE.CylinderGeometry(0.2, 0.3, 3.2, 4, 1, true); trunk.translate(0, 1.6, 0);
  // mergeGeoms는 정점색을 버리므로 위치와 색만 직접 이어 붙인다(노멀은 아래에서 면 단위로 계산).
  const parts = [[crown, 0xffffff], [trunk, 0x7a6a55]].map(([geo, hex]) => [geo.index ? geo.toNonIndexed() : geo, new THREE.Color(hex)]);
  const total = parts.reduce((n, [geo]) => n + geo.attributes.position.count, 0);
  const pos = new Float32Array(total * 3), col = new Float32Array(total * 3);
  let o = 0;
  for (const [geo, c] of parts) {
    const n = geo.attributes.position.count;
    pos.set(geo.attributes.position.array, o * 3);
    for (let i = 0; i < n; i++) { col[(o + i) * 3] = c.r; col[(o + i) * 3 + 1] = c.g; col[(o + i) * 3 + 2] = c.b; }
    o += n;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.computeVertexNormals();
  return g;
}
function buildTrees(trees) {
  const barkG = treeGeometry();
  const crownG = crownGeometry();
  const lowG = treeLowGeometry();
  const lowMat = new THREE.MeshLambertMaterial({color: 0xffffff, vertexColors: true});
  const lod = [];
  const barkMat = new THREE.MeshLambertMaterial({color: 0x554033});
  const crownMat = new THREE.MeshLambertMaterial({color: 0xffffff});   // tinted per instance
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), e = new THREE.Euler();
  const pos = new THREE.Vector3(), c = new THREE.Color();
  const group = new THREE.Group();

  // TILED, for the same reason the terraces are. An InstancedMesh is culled as ONE object, so a
  // single mesh holding 12,757 trees submitted all 12,757 of them every frame — five million
  // triangles, most of them behind the camera. Split by tile and the frustum test throws away the
  // ones you are not looking at.
  const tiles = new Map();
  for (const p of trees) {
    const key = `${Math.floor(p[0] / TILE)}:${Math.floor(p[1] / TILE)}`;
    const bucket = tiles.get(key);
    if (bucket) bucket.push(p); else tiles.set(key, [p]);
  }

  // Every drawn tree also becomes a physics prop, registered by the caller. The handle carries the
  // two meshes that hold it and its index in them, which is all the destruction driver needs to tip
  // that one instance over without touching the other twelve thousand in the tile.
  const props = [];

  for (const bucket of tiles.values()) {
    const bark = new THREE.InstancedMesh(barkG, barkMat, bucket.length);
    const crown = new THREE.InstancedMesh(crownG, crownMat, bucket.length);
    const low = new THREE.InstancedMesh(lowG, lowMat, bucket.length);
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    bucket.forEach((p, i) => {
      // deterministic per-tree variation keyed on position — stable across reloads
      const h = pseudo(p[0] * 0.13 + p[1] * 0.29);
      const species = p[2] ?? 0;
      // 가로수는 같은 해에 심어 크기가 고르다. 은행나무는 좁고 높게, 느티나무는 넓게 퍼진다.
      const sc = species ? 0.78 + h * 0.2 : 0.78 + h * 0.9;
      const shape = species === 1 ? [0.62, 1.2, 0.62] : species === 2 ? [0.95, 0.95, 0.95] : null;
      const rotY = pseudo(p[0] * 0.7 - p[1] * 0.3) * Math.PI * 2;
      const gy = groundHeight(p[0], -p[1]);
      e.set(0, rotY, 0); q.setFromEuler(e);
      if (shape) s.set(sc * shape[0], sc * shape[1], sc * shape[2]); else s.setScalar(sc);
      pos.set(p[0], gy, -p[1]);   // plant the trunk on the terrain
      m.compose(pos, q, s);
      bark.setMatrixAt(i, m); crown.setMatrixAt(i, m); low.setMatrixAt(i, m);
      const tints = species === 1 ? GINKGO_TINTS : species === 2 ? ZELKOVA_TINTS : CROWN_TINTS;
      c.set(tints[Math.floor(h * tints.length) % tints.length]);
      crown.setColorAt(i, c); low.setColorAt(i, c);
      if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0];
      if (-p[1] < minZ) minZ = -p[1]; if (-p[1] > maxZ) maxZ = -p[1];
      props.push({
        x: p[0], y: p[1], kind: 'tree',
        r: 0.42 * sc,                       // the trunk the player can see, not a nominal one
        hp: trunkToughness(sc),
        ref: {topple: [bark, crown, low], hide: [], glow: null,
              i, x: p[0], y: gy, z: -p[1], rotY, scale: sc,
              scaleV: shape ? [sc * shape[0], sc * shape[1], sc * shape[2]] : null},
      });
    });
    bark.castShadow = true; crown.castShadow = true;
    low.castShadow = false;
    bark.userData.kind = 'Tree'; crown.userData.kind = 'Tree'; low.userData.kind = 'Tree';
    if (crown.instanceColor) crown.instanceColor.needsUpdate = true;
    if (low.instanceColor) low.instanceColor.needsUpdate = true;
    low.computeBoundingSphere();
    // 처음엔 전부 저폴리. 첫 프레임의 updateLod가 카메라 근처만 상세로 바꾼다.
    bark.visible = false; crown.visible = false;
    lod.push({minX, maxX, minZ, maxZ, hi: [bark, crown], low, near: false});
    group.add(low);
    // The bounding sphere has to span the INSTANCES, not the single tree the geometry describes, or
    // the tile is culled by the wrong volume and trees blink out while still on screen.
    bark.computeBoundingSphere(); crown.computeBoundingSphere();
    group.add(bark, crown);
  }
  // 카메라(월드 x, z)에서 각 타일 AABB까지의 최단 거리로 상세/저폴리를 고른다. 타일 수백 개를
  // 도는 단순 루프라 프레임당 비용은 무시할 만하다.
  const near2 = TREE_LOD_NEAR * TREE_LOD_NEAR;
  function updateLod(x, z) {
    for (const t of lod) {
      const dx = x < t.minX ? t.minX - x : x > t.maxX ? x - t.maxX : 0;
      const dz = z < t.minZ ? t.minZ - z : z > t.maxZ ? z - t.maxZ : 0;
      const near = dx * dx + dz * dz < near2;
      if (near === t.near) continue;
      t.near = near;
      t.hi[0].visible = near; t.hi[1].visible = near; t.low.visible = !near;
    }
  }
  return {group, props, updateLod};
}

// The green wall that closes the world. One extruded ribbon following the map's boundary rectangle,
// its top edge jittered into a lumpy hedge crest and its face given a little in/out wobble so it
// reads as a deep clipped hedge rather than a flat billboard. A handful of hundred triangles for the
// whole ring — the cheapest possible "edge of the map is a place, not a rule".
function buildGreenWall(bounds) {
  const {minX, minY, maxX, maxY} = bounds;
  const M = 40;                          // sit the wall just outside the drivable bounds
  const H = 11;                          // hedge height
  const x0 = minX - M, x1 = maxX + M, y0 = minY - M, y1 = maxY + M;
  // walk the rectangle perimeter as a dense polyline so the crest can undulate
  const ring = [];
  const step = 6;
  const edge = (ax, ay, bx, by) => {
    const len = Math.hypot(bx - ax, by - ay), n = Math.max(1, Math.round(len / step));
    for (let i = 0; i < n; i++) ring.push([ax + (bx - ax) * i / n, ay + (by - ay) * i / n]);
  };
  edge(x0, y0, x1, y0); edge(x1, y0, x1, y1); edge(x1, y1, x0, y1); edge(x0, y1, x0, y0);
  ring.push(ring[0]);

  const pos = [], idx = [];
  let v = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const [ax, ay] = ring[i], [bx, by] = ring[i + 1];
    const baseA = groundHeight(ax, -ay), baseB = groundHeight(bx, -by);
    const topA = baseA + H + 2.4 * pseudo(ax * 0.3 + ay * 0.2);   // jittered crest so it reads as a hedge, not a fence
    const topB = baseB + H + 2.4 * pseudo(bx * 0.3 + by * 0.2);
    pos.push(ax, baseA - 2, -ay,  bx, baseB - 2, -by,  ax, topA, -ay,  bx, topB, -by);   // world Z = -y
    idx.push(v, v + 1, v + 2,  v + 1, v + 3, v + 2);
    v += 4;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  const mat = new THREE.MeshLambertMaterial({color: 0x2f5233, side: THREE.DoubleSide});
  const wall = new THREE.Mesh(g, mat);
  wall.name = 'boundary-forest';
  wall.castShadow = false;
  return wall;
}

// Fountain water as a real particle system: one THREE.Points cloud spanning every mapped fountain,
// each spouting ~50 droplets that launch upward-and-out from the basin centre, arc under gravity,
// and respawn when they fall back to basin level. One draw call, ~1.3k points for 26 fountains,
// stepped each frame in update(). Reuses the proven rain-Points pattern; here the motion is a
// ballistic fountain jet rather than falling rain.
const FOUNTAIN_JET_N = 50;          // droplets per fountain
const FOUNTAIN_BASIN_Y = 0.6;       // water surface height (matches the basin disc in decor.js)
function buildFountainJets(fountains) {
  if (!fountains.length) return null;
  const per = FOUNTAIN_JET_N, total = fountains.length * per;
  const pos = new Float32Array(total * 3);
  // per-particle ballistic state, kept parallel to the position buffer
  const base = new Float32Array(total * 2);   // basin centre (x,z) per particle
  const basinY = new Float32Array(total);     // water-surface Y per particle (terrain + basin height)
  const vel = new Float32Array(total * 3);    // current velocity
  const life = new Float32Array(total);       // seconds since launch, staggered so the jet is continuous
  const launch = (i, stagger) => {
    const ang = pseudo(i * 12.9) * Math.PI * 2;
    const out = 0.25 + pseudo(i * 7.3) * 0.7;         // gentler outward -> a plume, not a dome
    const up = 4.2 + pseudo(i * 3.1) * 1.8;           // taller thinner arc (~1.5-2.5m)
    vel[i * 3] = Math.cos(ang) * out;
    vel[i * 3 + 1] = up;
    vel[i * 3 + 2] = Math.sin(ang) * out;
    life[i] = stagger;
  };
  fountains.forEach((f, fi) => {
    const fg = groundHeight(f[0], -f[1]);              // terrain under this fountain
    for (let k = 0; k < per; k++) {
      const i = fi * per + k;
      base[i * 2] = f[0]; base[i * 2 + 1] = -f[1];     // world Z = -y
      basinY[i] = fg + FOUNTAIN_BASIN_Y;               // water surface rides the terrain
      pos[i * 3] = f[0]; pos[i * 3 + 1] = basinY[i]; pos[i * 3 + 2] = -f[1];
      launch(i, pseudo(i * 1.7) * 0.9);                // spread initial ages so it's a steady spray
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.NormalBlending,
    uniforms: {uSize: {value: 1.5}},
    vertexShader: `uniform float uSize; varying float vY;
      void main(){ vY = position.y; vec4 mv = modelViewMatrix * vec4(position,1.0);
        gl_PointSize = uSize * (300.0 / -mv.z); gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `varying float vY;
      void main(){ vec2 c = gl_PointCoord - 0.5; float d2 = dot(c,c); if (d2 > 0.25) discard;
        // soft round droplet; whiter at the top of the arc (spray), bluer low (water)
        float a = (1.0 - d2 * 4.0) * 0.6;
        vec3 col = mix(vec3(0.6,0.78,0.96), vec3(0.96,0.99,1.0), clamp(vY*0.35,0.0,1.0));
        gl_FragColor = vec4(col, a); }`,
  });
  const points = new THREE.Points(g, mat);
  points.frustumCulled = false;
  const G = 9.0;   // gravity for the arc
  const step = (dt) => {
    const p = g.attributes.position.array;
    for (let i = 0; i < total; i++) {
      life[i] += dt;
      vel[i * 3 + 1] -= G * dt;
      p[i * 3] += vel[i * 3] * dt;
      p[i * 3 + 1] += vel[i * 3 + 1] * dt;
      p[i * 3 + 2] += vel[i * 3 + 2] * dt;
      if (p[i * 3 + 1] <= basinY[i]) {                  // fell back into the basin -> relaunch
        p[i * 3] = base[i * 2]; p[i * 3 + 1] = basinY[i]; p[i * 3 + 2] = base[i * 2 + 1];
        launch(i, 0);
      }
    }
    g.attributes.position.needsUpdate = true;
  };
  return {points, step};
}

// Fill empty residential frontages with terraces. Walk each residential edge, step along it in
// ~7m house-widths, and set a house back from the carriageway on each side facing the road — but
// ONLY where that house's footprint centre hits no existing OSM building (grid.near test) and no
// other townhouse already claimed the spot. Additive: the real city is untouched; only the bare
// stretches between real buildings get a terrace. One merged row = 2 draw calls for the whole city.
const _thScratch = [];
function buildTownhouseFrontages(world) {
  const houses = [];
  const claimed = [];                       // [x, y] of placed house centres, to avoid double-placing
  const HOUSE_W = 7.0;                       // stride along the frontage
  const SETBACK = 5.5;                       // house origin distance from carriageway centreline edge
  const clear = (x, y, r) => {
    // reject if within r of any real building
    const near = world.grid.near(x, y, r + 8, _thScratch);
    for (const b of near) {
      // building.aabb quick reject then centre distance
      const a = b.aabb;
      if (x > a.minX - r && x < a.maxX + r && y > a.minY - r && y < a.maxY + r) return false;
    }
    for (const c of claimed) if ((c[0] - x) ** 2 + (c[1] - y) ** 2 < (HOUSE_W * 0.9) ** 2) return false;
    return true;
  };
  for (const e of world.edges) {
    if (e.kind !== 'residential' && e.kind !== 'living_street' && e.kind !== 'unclassified') continue;
    for (let seg = 0; seg < e.pts.length - 1; seg++) {
      const [x1, y1] = e.pts[seg], [x2, y2] = e.pts[seg + 1];
      const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy) || 1;
      if (len < HOUSE_W) continue;
      const nx = -dy / len, ny = dx / len;                   // unit normal
      const n = Math.floor(len / HOUSE_W);
      for (let side = -1; side <= 1; side += 2) {
        const off = e.width / 2 + SETBACK;
        for (let k = 0; k < n; k++) {
          const t = (k + 0.5) * HOUSE_W;
          const px = x1 + dx / len * t, py = y1 + dy / len * t;
          const hx = px + nx * off * side, hy = py + ny * off * side;
          if (!clear(hx, hy, HOUSE_W * 0.6)) continue;
          claimed.push([hx, hy]);
          // The facade is local +Z, and a yaw of rotY sends +Z to (sin rotY, cos rotY) in Three's
          // x/z. The house must face back down its own normal, which is map -(nx,ny)·side; map
          // (mx,my) is Three (mx,-my), so the target is (-nx·side, +ny·side) — hence this atan2.
          // The second argument was negated, which reflects every house about the map's y-axis:
          // on an east-west street that turns the facade to face directly AWAY from the road, and
          // on a diagonal it lands at a mirrored angle. That is the terrace of houses standing at
          // arbitrary angles to the street they belong to.
          const rotY = Math.atan2(-nx * side, ny * side);
          // Depth is chosen HERE rather than left to the model's own seed, because the physics
          // footprint below has to be the same rectangle the renderer draws.
          const depth = 7 + pseudo(hx * 0.9 - hy * 0.4) * 4;
          houses.push({seed: (Math.floor(hx * 7.3 + hy * 3.1) & 0x7fffffff), x: hx, y: groundHeight(hx, -hy) - 0.4, z: -hy, rotY,
            storeys: 3 + (Math.floor(pseudo(hx * 0.2 + hy * 0.5) * 4)), width: HOUSE_W, depth});
        }
      }
    }
  }
  // Hand the footprints to the physics. A townhouse's origin is its FRONT-CENTRE with the facade
  // facing +Z and the body running back to -depth (townhouse.js documents this), so the rectangle in
  // local space is x in [-w/2, w/2], z in [-depth, 0]. Rotate it by the house's yaw, translate, and
  // convert back to map coordinates (mapY = -worldZ) — the space every other footprint lives in.
  const footprintOf = (h) => {
    const c = Math.cos(h.rotY), s = Math.sin(h.rotY), hw = h.width / 2;
    const local = [[-hw, 0], [hw, 0], [hw, -h.depth], [-hw, -h.depth]];
    return local.map(([lx, lz]) => {
      const wx = h.x + lx * c + lz * s;
      const wz = h.z - lx * s + lz * c;
      return [wx, -wz];
    });
  };
  // Reject any house whose FOOTPRINT lies on a carriageway. The placement test above only ever
  // checked the house's centre point against BUILDINGS — never against roads — so a terrace laid
  // along one street happily put its flank across the crossing street at the end of it. That was
  // invisible while townhouses were scenery; the moment they became solid it turned into a wall
  // across the road, which is what the reports were.
  const onCarriageway = (h) => {
    if (!world.onRoad) return false;
    const pts = footprintOf(h);
    if (world.onRoad(h.x, -h.z, 0.5)) return true;
    for (const [px, py] of pts) if (world.onRoad(px, py, 0.5)) return true;
    // also the midpoint of each side, so a long flank cannot straddle a narrow lane between corners
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      if (world.onRoad((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, 0.5)) return true;
    }
    return false;
  };
  const kept = houses.filter(h => !onCarriageway(h));
  houses.length = 0;
  houses.push(...kept);

  // Hand the footprints to the physics.
  if (houses.length && world.registerBuildings) {
    world.registerBuildings(houses.map(h => {
      const pts = footprintOf(h);
      pts.push([pts[0][0], pts[0][1]]);        // closed ring, like the OSM footprints
      return {pts, h: 12};
    }));
  }
  // TILE the terraces instead of merging the whole city into one mesh. Merging was right for draw
  // calls and catastrophic for culling: 12 MILLION triangles in a single object, and an object is
  // culled whole or not at all, so every house in Luxembourg was submitted every frame no matter
  // where the camera looked. One merged mesh per TILE keeps the draw calls low (only the handful of
  // tiles on screen are drawn) and finally lets the frustum test do its job.
  const group = new THREE.Group();
  if (houses.length) {
    const tiles = new Map();
    for (const h of houses) {
      const key = `${Math.floor(h.x / TILE)}:${Math.floor(h.z / TILE)}`;
      const bucket = tiles.get(key);
      if (bucket) bucket.push(h); else tiles.set(key, [h]);
    }
    for (const bucket of tiles.values()) group.add(buildTownhouseRow(bucket));
  }
  return group;
}

/** Side of a culling tile, metres. Small enough that most of the city is off screen, large enough
 *  that the draw-call count stays sane. */
const TILE = 260;

// Dress the pavements. Walk the busier streets and, every ~40m, drop a prop just past the
// carriageway edge facing the street. The TYPE is chosen by a stable per-site hash so the mix is
// varied but identical across reloads; shelters and benches are rarer than bollards and bins. Each
// factory is an instanced mesh, so this is a handful of draw calls for the whole city's furniture.
// ------------------------------------------------------------------------------------------------
// Dead-end horseshoes
//
// A street that simply stops is the least finished thing in the city: the tarmac ends on a straight
// edge with nothing behind it, and from the air 411 of them read as unfinished roadworks rather than
// as places. Real dead ends are planted — a turning head with a stand of trees wrapped round the end
// of it, which is what tells a driver the road is over before the kerb does.
//
// Only the ones with room get it. Of the 411 degree-1 nodes, 43 have at least 30 m of empty radius
// (measured to the nearest building corner and the nearest other carriageway); the other 368 end in
// a wall, a junction or a river bank, and a horseshoe there would be trees growing out of masonry.
// Thirty metres is the figure that was asked for, and it turns out to be a natural cut in the distribution: the
// next bucket down, 20 to 30 m, holds only 15 more.
//
// Variegation comes free and is worth knowing about rather than re-implementing: buildTrees already
// keys scale (0.78 to 1.68) and crown tint off the tree's own position, deterministically, so an arc
// of points comes out as a mixed stand rather than a row of clones.
const HORSESHOE_MIN_CLEAR = 30;    // metres of empty radius demanded before a dead end is planted
const HORSESHOE_SPACING = 4.5;     // along the arc; a stand, not a hedge
const HORSESHOE_SPAN = 2.3;        // radians of arc, ~130 degrees each side of the outbound bearing

/** The empty radius around a point: distance to the nearest building corner or other carriageway. */
function clearRadius(world, x, y, skipEdgeIds, cap = 80) {
  let clear = cap;
  for (const b of world.grid.near(x, y, cap)) {
    for (const [bx, by] of b.pts) {
      const d = Math.hypot(bx - x, by - y);
      if (d < clear) clear = d;
    }
  }
  for (const e of world.edges) {
    if (skipEdgeIds.includes(e.id)) continue;
    for (const [px, py] of e.pts) {
      const d = Math.hypot(px - x, py - y) - e.width / 2;
      if (d < clear) clear = d;
    }
  }
  return clear;
}

function deadEndHorseshoes(world, siting) {
  const byId = new Map(world.edges.map(e => [e.id, e]));
  const out = [];
  let planted = 0, skippedTight = 0;
  for (const n of world.nodes) {
    if (!n.edges || n.edges.length !== 1) continue;         // degree 1 is a true dead end
    const e = byId.get(n.edges[0]);
    if (!e) continue;
    const clear = clearRadius(world, n.x, n.y, n.edges);
    if (clear < HORSESHOE_MIN_CLEAR) { skippedTight++; continue; }

    // Outbound bearing: away from the road, along the last segment of the edge that touches this node.
    const atStart = Math.hypot(e.pts[0][0] - n.x, e.pts[0][1] - n.y) <
                    Math.hypot(e.pts[e.pts.length - 1][0] - n.x, e.pts[e.pts.length - 1][1] - n.y);
    const tip = atStart ? e.pts[0] : e.pts[e.pts.length - 1];
    const back = atStart ? e.pts[1] : e.pts[e.pts.length - 2];
    const bearing = Math.atan2(tip[1] - back[1], tip[0] - back[0]);

    // Radius: clear of the turning head, and never wider than the room actually measured.
    const r = Math.min(clear - 3, Math.max(9, e.width / 2 + 6));
    const step = HORSESHOE_SPACING / r;                      // radians per tree at this radius
    for (let a = -HORSESHOE_SPAN; a <= HORSESHOE_SPAN + 1e-6; a += step) {
      const tx = n.x + Math.cos(bearing + a) * r, ty = n.y + Math.sin(bearing + a) * r;
      if (world.onRoad(tx, ty, 1.0)) continue;               // never in the lane it is closing off
      if (inFootprint(world, tx, ty)) continue;
      if (siting && !siting.plantable(tx, ty)) continue;     // nor in the river, nor on a bus shelter
      out.push([tx, ty]);
    }
    planted++;
  }
  console.info(`dead ends: ${planted} planted with a horseshoe, ${skippedTight} too tight ` +
               `(under ${HORSESHOE_MIN_CLEAR}m clear), ${out.length} trees added`);
  window.__props = Object.assign(window.__props ?? {}, {horseshoes: planted, horseshoeTrees: out.length});
  return out;
}

function buildStreetFurniture(world) {
  // Hydrants join the roster on the same footing as the other kinds rather than getting a placement
  // pass of their own: a hydrant stands exactly where a bollard or a bin stands, a metre or so onto
  // the pavement off a street with frontage, and one shared walk to a clear spot (`propSpot`) is the
  // only thing in this file that knows how to find one.
  // 승차대는 지어내지 않는다: OSM 버스 정류장 자리에만 세운다(아래). 그 몫은 벤치로.
  const KINDS = ['bollard', 'bollard', 'bin', 'bench', 'planter', 'bike', 'sign', 'bench', 'hydrant'];
  const LIT = new Set(['primary', 'secondary', 'tertiary', 'residential', 'pedestrian']);
  const sites = {bollard: [], bin: [], bench: [], planter: [], bike: [], sign: [], shelter: [], hydrant: []};
  let dropped = 0, nudged = 0;
  for (const e of world.edges) {
    if (!LIT.has(e.kind)) continue;
    let acc = 0, side = 1;
    for (let i = 0; i < e.pts.length - 1; i++) {
      const [x1, y1] = e.pts[i], [x2, y2] = e.pts[i + 1];
      const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy) || 1;
      let d = 40 - acc;
      while (d < len) {
        const px = x1 + dx / len * d, py = y1 + dy / len * d;
        const base = e.width / 2 + 1.4;                         // just onto the pavement
        const nx = -dy / len, ny = dx / len;
        const spot = propSpot(world, e, px, py, nx, ny, side, base);
        if (!spot) { dropped++; side = -side; d += 40; continue; }
        const [sx, sy, s] = spot;
        if (s !== side || Math.hypot(sx - (px + nx * base * side), sy - (py + ny * base * side)) > 0.01) nudged++;
        const kind = KINDS[Math.floor(pseudo(sx * 0.5 + sy * 0.3) * KINDS.length) % KINDS.length];
        // shelters and benches want a bit of clearance; only on wider streets
        if ((kind === 'shelter' || kind === 'bench') && e.width < 8) { d += 40; side = -side; continue; }
        // yaw so the prop's +Z front faces the street (toward the carriageway centre)
        sites[kind].push([sx, sy, Math.atan2(-dx * s, dy * s)]);
        side = -side;
        d += 40;
      }
      acc = (acc + len) % 40;
    }
  }
  // 버스 승차대: OSM 정류장 점마다 가장 가까운 차도(폭 5.5m 이상, 25m 안) 옆 보도에, 차도를 보고 선다.
  const koreanShelters = [];
  for (const [bx, by] of (world.busStops ?? [])) {
    let best = null;
    for (const e of world.edges) {
      if (e.width < 5.5 || e.pedestrianZone || e.bridge) continue;
      for (let i = 0; i < e.pts.length - 1; i++) {
        const [x1, y1] = e.pts[i], [x2, y2] = e.pts[i + 1];
        const dx = x2 - x1, dy = y2 - y1, L2 = dx * dx + dy * dy || 1;
        const t = Math.max(0, Math.min(1, ((bx - x1) * dx + (by - y1) * dy) / L2));
        const px = x1 + dx * t, py = y1 + dy * t, d = Math.hypot(bx - px, by - py);
        if (d < 25 && (!best || d < best.d)) best = {d, e, px, py, dx, dy};
      }
    }
    if (!best) continue;
    const {e, px, py} = best, len = Math.hypot(best.dx, best.dy) || 1;
    const ux = best.dx / len, uy = best.dy / len, nx = -uy, ny = ux;
    const s = ((bx - px) * nx + (by - py) * ny) >= 0 ? 1 : -1;
    const off = e.width / 2 + Math.max(1.1, walkWidth(e.width) * 0.62);
    const sx = px + nx * off * s, sy = py + ny * off * s;
    if (world.onRoad && world.onRoad(sx, sy, 0)) continue;
    if (koreanShelters.some(([qx, qy]) => Math.hypot(qx - sx, qy - sy) < 6)) continue;
    koreanShelters.push([sx, sy, Math.atan2(-best.dx * s, best.dy * s)]);
  }
  sites.shelter = koreanShelters;
  const placed = Object.values(sites).reduce((n, a) => n + a.length, 0);
  const byKind = Object.fromEntries(Object.entries(sites).map(([k, a]) => [k, a.length]));
  console.info(`street furniture: ${placed} placed, ${nudged} moved clear of a carriageway, ` +
               `${dropped} dropped as hemmed in — ` +
               Object.entries(byKind).map(([k, n]) => `${n} ${k}`).join(', '));
  window.__props = Object.assign(window.__props ?? {}, {furniture: {placed, nudged, dropped, byKind}});
  const out = [];
  const props = [];
  // The kind travels WITH the geometry. The editor has to be able to say "Bench 12" rather than
  // "instance 12 of an unnamed mesh", and only this function knows which pile of matrices is benches.
  //
  // `shatters` names the parts that do NOT survive the prop being knocked over — the shelter's glass —
  // by their index in the factory's part list. They get a zero-scale matrix while the frame topples,
  // which is what a shelter losing its panes looks like for the price of one matrix write.
  const wire = (arr, factory, kind, propKind = null, shatters = []) => {
    if (!arr.length) return;
    const built = factory(arr.length);
    arr.forEach(([sx, sy, rot], i) => built.setAt(i, sx, -sy, rot, groundHeight(sx, -sy)));   // world Z = -y; seat on terrain
    built.mesh.traverse((o) => { o.userData.kind = kind; });
    out.push(built.mesh);
    if (!propKind) return;
    const parts = built.mesh.isInstancedMesh ? [built.mesh]
      : built.mesh.children.filter(o => o.isInstancedMesh);
    const glass = shatters.map(n => parts[n]).filter(Boolean);
    const frame = parts.filter(p => !glass.includes(p));
    arr.forEach(([sx, sy, rot], i) => props.push({
      x: sx, y: sy, kind: propKind,
      ref: {topple: frame, hide: glass, glow: null,
            i, x: sx, y: groundHeight(sx, -sy), z: -sy, rotY: rot, scale: 1},
    }));
  };
  // The propKind column is the whole destructibility policy for the furniture layer, and the two
  // blanks are deliberate. A bollard and a planter are street ARMOUR — stopping a vehicle without
  // moving is the entire reason a city installs them — so they collide and they hold. Everything else
  // here is sheet metal, wood or glass on a thin post, and a car that hits one properly takes it with
  // it. `PROP_KINDS` in src/world/model.js sets what "properly" means in energy for each.
  wire(sites.bollard, makeBollards, 'Bollard', 'bollard');
  wire(sites.bin, makeBins, 'Bin', 'bin');
  wire(sites.bench, makeBenches, 'Bench', 'bench');
  wire(sites.planter, makePlanters, 'Planter', 'planter');
  wire(sites.bike, makeBikeRacks, 'Bike rack', 'bike');
  wire(sites.sign, makeSignPosts, 'Sign', 'sign');
  wire(sites.shelter, makeKoreanShelters, 'Shelter', 'shelter', [4]);   // part 4 is the glazing
  wire(sites.hydrant, makeHydrants, 'Hydrant', 'hydrant');
  return {meshes: out, props};
}

/**
 * The outside handle on destructibility, hung on `window.game.destruction`.
 *
 * Destruction is the one feature in this project that cannot be checked by looking at a still: a
 * screenshot of a street shows trees, not whether those trees have health, and a screenshot of a
 * stump does not say how hard you had to hit it. So the whole thing is queryable and drivable from
 * outside — `census()` counts what is standing, `find()` picks a target by kind and toughness, and
 * `hit()` applies a blow of a stated energy through exactly the path a car takes. That is what
 * tools/probe.mjs talks to, and it is also how the frame-by-frame shooter aims.
 *
 * Nothing here is used by the game itself. It is deliberately a thin skin over the point grid rather
 * than a second copy of any of its logic: a test that measures its own private arithmetic measures
 * nothing.
 */
function exposeDestruction(world, destruction) {
  const grid = world.obstacles;
  const api = {
    /** The policy table: radius, health and break energy per kind. */
    kinds: PROP_KINDS,
    /** Cumulative, from the renderer's side: {felled, scarred, chunksSpawned}. */
    stats: destruction.stats,
    /** Every registered prop by kind — totals, how many are still up, the hp range within the kind. */
    census: () => grid.census(),
    total: () => grid.items.length,
    standing: () => grid.standing(),
    /** Something to drive at. Map coordinates; see `PointGrid.nearest` for the options. */
    find: (x, y, opts) => grid.nearest(x, y, opts),
    /** A prop as plain data — its `ref` holds Three objects and will not cross a CDP boundary. */
    plain: (p) => p && {x: p.x, y: p.y, kind: p.kind, r: p.r, hp: p.hp,
                        breakEnergy: p.breakEnergy, broken: p.broken},
    /**
     * Hit a prop without a car, at a stated energy (m/s squared — the square of the closing speed).
     * The same entry point `resolveObstacles` uses, so the health arithmetic, the event queue and the
     * topple are the real ones and only the collision detection is skipped. Returns whether this blow
     * felled it.
     */
    hit(p, energy, dirX = 1, dirY = 0) {
      const len = Math.hypot(dirX, dirY) || 1;
      return grid.hit(p, energy, dirX / len, dirY / len);
    },
  };
  window.__destruction = api;
  // window.game is assembled at the END of main.js, long after createScene has returned, so there is
  // nothing to hang this on yet. A macrotask lands after the whole module body however main.js is
  // laid out, which a microtask would stop doing the day somebody puts an await between the two.
  setTimeout(() => { if (window.game) window.game.destruction = api; }, 0);
}

// The 226 mapped lamps are real but sparse — mostly the bridge and the boulevards. A night
// city needs rhythm on every street the player drives, so major unlit roads get synthetic
// lamps every ~32m, alternating sides. Real positions are kept exactly; synthesis only fills
// where the survey is silent.
function augmentLamps(world) {
  // The 226 mapped lamps get the same treatment as the mapped trees: a real lamp standing in our
  // invented carriageway is moved to the kerb rather than deleted. This one matters more than a
  // tree, because lamps are in the obstacle grid and the car stops dead against them.
  const lampStats = {kept: 0, moved: 0, dropped: 0};
  const out = [];
  for (const [lx0, ly0] of world.lamps) {
    if (!world.onRoad(lx0, ly0, PROP_CLEAR)) { lampStats.kept++; out.push([lx0, ly0]); continue; }
    const spot = shoveClear(world, lx0, ly0);
    if (spot) { lampStats.moved++; out.push(spot); } else lampStats.dropped++;
  }
  // service and unclassified were missing, which left whole yards, lanes and back streets unlit —
  // they are streets, and a street with no lamp on it is a hole in the city at night.
  const LIT_KINDS = new Set(['primary', 'secondary', 'tertiary', 'residential', 'living_street',
                             'pedestrian', 'service', 'unclassified']);
  const near = (x, y, r2) => out.some(l => (l[0] - x) ** 2 + (l[1] - y) ** 2 < r2);
  // Denser than before (22m rather than 32m) and alternating sides so a driven street gets an
  // unbroken chain of pools rather than dark gaps between them — the roads were reading as black.
  for (const e of world.edges) {
    if (!LIT_KINDS.has(e.kind)) continue;
    let acc = 0, side = 1;
    for (let i = 0; i < e.pts.length - 1; i++) {
      const [x1, y1] = e.pts[i], [x2, y2] = e.pts[i + 1];
      const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy) || 1;
      let d = 22 - acc;
      while (d < len) {
        const px = x1 + dx / len * d, py = y1 + dy / len * d;
        // A lamp post is the worst thing on this list to leave in a lane: it is in the obstacle grid,
        // so the car does not drive through it, it stops dead against a column standing on the
        // tarmac. Same clearance walk as the furniture.
        const spot = propSpot(world, e, px, py, -dy / len, dx / len, side, e.width / 2 + 0.6);
        if (spot && !near(spot[0], spot[1], 13 * 13)) { out.push([spot[0], spot[1]]); side = -side; }
        d += 22;
      }
      acc = (acc + len) % 22;
    }
  }
  // Light the STAIRCASES. Luxembourg's montées and the river-valley steps are where the street
  // network simply stops, so lamp augmentation that only follows roads leaves the Grund and the
  // Alzette valley pitch dark — reported from in-game four times along one stretch of it. These are
  // real mapped stairways, and a real one is lit.
  for (const pts of (world.steps ?? [])) {
    let acc = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const [x1, y1] = pts[i], [x2, y2] = pts[i + 1];
      const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy) || 1;
      let d = 16 - acc;
      while (d < len) {
        const px = x1 + dx / len * d, py = y1 + dy / len * d;
        // A flight of steps can run beside, under or across a street, so the 1.8 m offset lands in a
        // lane often enough to matter. Shove it clear rather than skipping the lamp: the Grund going
        // dark again is the fault this loop exists to fix.
        const cand = shoveClear(world, px - dy / len * 1.8, py + dx / len * 1.8);
        if (cand && !near(cand[0], cand[1], 12 * 12)) out.push(cand);
        d += 16;
      }
      acc = (acc + len) % 16;
    }
  }

  // Light the RIVER BANKS. The Alzette valley — the Grund and Clausen — has no road network down in
  // it, so road-following lamps leave the whole valley floor black; four reports came from one
  // stretch of it. The real quays down there are lit, and the river geometry is the only thing that
  // follows the valley, so the bank line is exactly the right place to hang the lamps. Clipped to
  // the world bounds, since the river runs far past the slice.
  const b2 = world.bounds;
  for (const poly of (world.water ?? [])) {
    let acc = 0;
    for (let i = 0; i < poly.length - 1; i++) {
      const [x1, y1] = poly[i], [x2, y2] = poly[i + 1];
      const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy) || 1;
      if (len > 400) continue;                       // a ring that jumps the map is not a bank
      let d = 26 - acc;
      while (d < len) {
        const cand = shoveClear(world, x1 + dx / len * d, y1 + dy / len * d);
        if (cand) {
          const [lx, ly] = cand;
          if (lx > b2.minX && lx < b2.maxX && ly > b2.minY && ly < b2.maxY && !near(lx, ly, 20 * 20)) {
            out.push([lx, ly]);
          }
        }
        d += 26;
      }
      acc = (acc + len) % 26;
    }
  }

  // Light the RESPAWN area properly. The player always respawns on the big street nearest the slice
  // centre (main.js spawnPoint picks it by midpoint distance from the origin), and arriving there at
  // night into near-darkness is a bad first frame. Rather than duplicate that selection logic, light
  // every street within reach of the origin at double density — wherever the spawn lands inside that
  // circle, it lands lit.
  const SPAWN_R = 150, SPAWN_SPACING = 11;
  for (const e of world.edges) {
    if (!LIT_KINDS.has(e.kind)) continue;
    let acc = 0, side = 1;
    for (let i = 0; i < e.pts.length - 1; i++) {
      const [x1, y1] = e.pts[i], [x2, y2] = e.pts[i + 1];
      if (Math.hypot(x1, y1) > SPAWN_R && Math.hypot(x2, y2) > SPAWN_R) continue;
      const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy) || 1;
      let d = SPAWN_SPACING - acc;
      while (d < len) {
        const px = x1 + dx / len * d, py = y1 + dy / len * d;
        const spot = propSpot(world, e, px, py, -dy / len, dx / len, side, e.width / 2 + 0.6);
        if (spot && Math.hypot(spot[0], spot[1]) < SPAWN_R && !near(spot[0], spot[1], 6 * 6)) {
          out.push([spot[0], spot[1]]); side = -side;
        }
        d += SPAWN_SPACING;
      }
      acc = (acc + len) % SPAWN_SPACING;
    }
  }
  console.info(`mapped lamps: ${lampStats.kept} clear, ${lampStats.moved} moved off a carriageway, ` +
               `${lampStats.dropped} unfreeable; ${out.length} lamps in total after synthesis`);
  window.__props = Object.assign(window.__props ?? {}, {lamps: lampStats, lampTotal: out.length});
  return out;
}

function buildLamps(lamps) {
  const pole = new THREE.CylinderGeometry(0.07, 0.1, 7.5, 5); pole.translate(0, 3.75, 0);
  const inst = new THREE.InstancedMesh(pole, new THREE.MeshLambertMaterial({color: 0x2b2f36}), lamps.length);
  const m = new THREE.Matrix4();
  lamps.forEach((p, i) => { m.makeTranslation(p[0], surfaceHeight(p[0], -p[1]), -p[1]); inst.setMatrixAt(i, m); });

  const pos = new Float32Array(lamps.length * 3);
  lamps.forEach((p, i) => { pos[i * 3] = p[0]; pos[i * 3 + 1] = surfaceHeight(p[0], -p[1]) + 7.6; pos[i * 3 + 2] = -p[1]; });
  const pg = new THREE.BufferGeometry();
  pg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  // Round soft sprites via shader — PointsMaterial without a map draws SQUARES, which at
  // close range became huge white billboards. Size in pixels, clamped, radial falloff.
  const glowMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: {uOpacity: {value: 0}},
    vertexShader: `void main(){
      vec4 mv = modelViewMatrix * vec4(position, 1.0);
      gl_PointSize = clamp(900.0 / -mv.z, 2.0, 26.0);
      gl_Position = projectionMatrix * mv;
    }`,
    fragmentShader: `uniform float uOpacity;
      void main(){
        float d = length(gl_PointCoord - 0.5) * 2.0;
        float a = pow(max(1.0 - d, 0.0), 2.2) * uOpacity;
        gl_FragColor = vec4(1.0, 0.76, 0.45, a);
      }`,
  });
  const glows = new THREE.Points(pg, glowMat);

  // Warm pools on the tarmac: one instanced disc per lamp, radial gradient, additive.
  // This is what makes night streets read as LIT — zero real lights involved.
  const disc = new THREE.CircleGeometry(9.5, 20); disc.rotateX(-Math.PI / 2);
  const poolMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: {uNight: {value: 0}},
    vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position,1.0); }`,
    fragmentShader: `uniform float uNight; varying vec2 vUv;
      void main(){
        float d = length(vUv - 0.5) * 2.0;
        // brighter core, wider spill (falloff 1.4 not 1.8) so pools overlap into a continuous
        // lit ribbon down the street rather than isolated bright spots on black tar.
        float a = pow(max(1.0 - d, 0.0), 1.4) * 0.62 * uNight;
        gl_FragColor = vec4(1.0, 0.74, 0.42, a);
      }`,
  });
  inst.userData.kind = 'Lamp';
  const pools = new THREE.InstancedMesh(disc, poolMat, lamps.length);
  // Pool sits a bit higher above the tarmac now that roads DRAPE terrain: a flat horizontal disc on
  // a sloped road z-fights/hides at 6cm; 0.25m clears the incline and, being additively blended, still
  // reads as a warm glow pooled on the road rather than a floating disc.
  lamps.forEach((p, i) => { m.makeTranslation(p[0], surfaceHeight(p[0], -p[1]) + 0.25, -p[1]); pools.setMatrixAt(i, m); });

  // Lamps that have been knocked down. Only three of these columns ever carry a real PointLight, and
  // the three are chosen by proximity to the car — so a flattened lamp is exactly the one the player
  // is standing next to, and it would go on casting the only true light on the street from the spot
  // its head used to occupy.
  const downed = new Set();

  // nearest-N, 매 프레임 호출된다. 원래는 map → filter → 전체 sort였는데, 동탄은 가로등이 1만 개가
  // 넘어서 프레임마다 배열 세 개를 새로 만들고 1만 개를 정렬했다(CPU 프로파일의 약 10%). 한 번
  // 훑으면서 가장 가까운 n개만 삽입 정렬로 유지한다. 할당은 결과 배열 하나뿐이다.
  const bestD = [], bestI = [];
  const nearest = (p, n) => {
    bestD.length = 0; bestI.length = 0;
    for (let i = 0; i < lamps.length; i++) {
      const lp = lamps[i];
      const d = (lp[0] - p.x) ** 2 + (-lp[1] - p.z) ** 2;
      if (bestD.length === n && d >= bestD[n - 1]) continue;
      if (downed.has(i)) continue;
      let k = bestD.length < n ? bestD.length : n - 1;
      while (k > 0 && bestD[k - 1] > d) { bestD[k] = bestD[k - 1]; bestI[k] = bestI[k - 1]; k--; }
      bestD[k] = d; bestI[k] = i;
    }
    return bestI.map(i => lamps[i]);
  };

  // Physics props, one per drawn lamp. The column TOPPLES (its geometry is based at the pavement, so
  // a rotation about the instance origin swings it into the gutter), while everything that is not the
  // column goes out: the light pool on the tarmac is zero-scaled, the glow sprite eight metres up is
  // sunk out of the world, and the real light is taken off the roster above. A lamp lying flat that
  // is still lighting the street from where its head used to be would give the whole trick away.
  const props = lamps.map((p, i) => ({
    x: p[0], y: p[1], kind: 'lamp',
    ref: {topple: [inst], hide: [pools], glow: {attr: pg.attributes.position, i},
          i, x: p[0], y: surfaceHeight(p[0], -p[1]), z: -p[1], rotY: 0, scale: 1},
  }));
  return {poles: inst, glows, pools, nearest, props, downed};
}

function mergeGeoms(geoms) {
  // minimal non-indexed merge — three's example module not imported to keep deps at zero
  const nonIndexed = geoms.map(g => g.toNonIndexed());
  const total = nonIndexed.reduce((s, g) => s + g.attributes.position.count, 0);
  const pos = new Float32Array(total * 3), norm = new Float32Array(total * 3);
  let o = 0;
  for (const g of nonIndexed) {
    pos.set(g.attributes.position.array, o * 3);
    norm.set(g.attributes.normal.array, o * 3);
    o += g.attributes.position.count;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  return out;
}

// =============================================================================================
// PARCELS. The land itself, cut from the road centrelines by tools/parcels.mjs and baked into
// city.json. They tile the map with no gaps, so every square metre belongs to exactly one, and they
// sit just BELOW the tarmac — the road, its pavements and everything else paint over them. That is
// the whole trick: a parcel runs to the middle of the street that bounds it, like a real cadastre,
// and the covering hides the half that is road.
//
// Every parcel is always in the scene even when its terrain is None, because an invisible parcel
// still has to be clickable: raycasting ignores alpha, so a fully transparent face is picked exactly
// like a painted one. That is why terrain lives in the vertex COLOUR (rgba) rather than in
// visibility — turning a parcel off must not remove it from the ray's path.
//
// Tiled for the same reason everything else is: one merged mesh per 260m square, so the frustum test
// can throw away the ones you are not looking at.
const PARCEL_Y = 0.015;        // under the tarmac's 0.02, over the ground's -0.05
const TERRAIN = {
  none: [0, 0, 0, 0],
  grass: [0.29, 0.48, 0.25, 1],
  concrete: [0.60, 0.59, 0.56, 1],
};

function buildParcels(world) {
  const group = new THREE.Group();
  group.name = 'parcels';
  const list = world.parcels ?? [];
  const reg = new Map();        // id -> {mesh, vStart, vCount, terrain, bevel}
  if (!list.length) return {group, reg, setTerrain: () => {}, bevel: () => {}, info: () => null};

  const tiles = new Map();
  for (const p of list) {
    const k = `${Math.floor(p.c[0] / TILE)}:${Math.floor(p.c[1] / TILE)}`;
    const bucket = tiles.get(k);
    if (bucket) bucket.push(p); else tiles.set(k, [p]);
  }

  for (const bucket of tiles.values()) {
    const pos = [], col = [], idx = [];
    const faceParcel = [];      // triangle index -> parcel id, which is how a click resolves
    let v = 0;
    for (const p of bucket) {
      // ShapeUtils wants a simple contour; a parcel is exactly that, concave or not.
      const contour = p.pts.map(([x, y]) => new THREE.Vector2(x, y));
      let tris;
      try { tris = THREE.ShapeUtils.triangulateShape(contour, []); } catch { tris = []; }
      if (!tris.length) continue;
      const vStart = v;
      const c = TERRAIN.none;
      for (const q of contour) {
        pos.push(q.x, groundHeight(q.x, -q.y) + PARCEL_Y, -q.y);
        col.push(c[0], c[1], c[2], c[3]);
        v++;
      }
      for (const [a, b, cc] of tris) {
        idx.push(vStart + a, vStart + b, vStart + cc);
        faceParcel.push(p.id);
      }
      reg.set(p.id, {vStart, vCount: contour.length, terrain: 'none', bevel: 0, parcel: p});
    }
    if (!idx.length) continue;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 4));
    g.setIndex(idx);
    g.computeVertexNormals();
    g.computeBoundingSphere();
    const mesh = new THREE.Mesh(g, new THREE.MeshLambertMaterial({
      vertexColors: true, transparent: true, side: THREE.DoubleSide, depthWrite: false,
    }));
    mesh.userData.faceParcel = faceParcel;
    mesh.userData.isParcelLayer = true;
    mesh.userData.painted = 0;
    mesh.receiveShadow = true;
    // A tile with nothing painted on it is not DRAWN. Transparent, double-sided, depth-write-off
    // geometry covering every square metre of the map costs a lot of blending for pixels that are
    // fully see-through: keeping it drawn took the frame from 61fps to 34. Raycasting does not care
    // about visibility — the picker looks past the flag for this layer specifically — so an unpainted
    // tile stays perfectly clickable while costing nothing at all.
    mesh.visible = false;
    group.add(mesh);
    for (const p of bucket) { const e = reg.get(p.id); if (e) e.mesh = mesh; }
  }

  /** Paint a parcel. Rewrites its own vertices' colour and nothing else's. */
  function setTerrain(id, kind) {
    const e = reg.get(id);
    if (!e || !e.mesh) return false;
    const c = TERRAIN[kind] ?? TERRAIN.none;
    const attr = e.mesh.geometry.attributes.color;
    for (let i = 0; i < e.vCount; i++) attr.setXYZW(e.vStart + i, c[0], c[1], c[2], c[3]);
    attr.needsUpdate = true;
    const was = e.terrain !== 'none', now = kind !== 'none';
    if (was !== now) e.mesh.userData.painted += now ? 1 : -1;
    e.mesh.visible = e.mesh.userData.painted > 0;
    e.terrain = kind;
    return true;
  }

  /** Raise or lower a parcel. Lifting it above the tarmac is how a raised lawn reads. */
  function bevel(id, delta) {
    const e = reg.get(id);
    if (!e || !e.mesh) return false;
    const attr = e.mesh.geometry.attributes.position;
    for (let i = 0; i < e.vCount; i++) attr.setY(e.vStart + i, attr.getY(e.vStart + i) + delta);
    attr.needsUpdate = true;
    e.mesh.geometry.computeBoundingSphere();
    e.bevel = +(e.bevel + delta).toFixed(3);
    return true;
  }

  const info = (id) => {
    const e = reg.get(id);
    return e ? {id, terrain: e.terrain, bevel: e.bevel, area: e.parcel.area, thin: e.parcel.thin, pts: e.parcel.pts} : null;
  };
  return {group, reg, setTerrain, bevel, info};
}
