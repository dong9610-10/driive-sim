import {readFileSync, writeFileSync} from 'node:fs';
import {buildWorld} from '../src/world/model.js';
import {baseGroundHeight, setHeightfield} from '../src/world/terrain.js';
import {inWaterArea, prepareWaterPatch, sampleWaterPatch} from '../src/world/water-terrain.js';

const read = name => JSON.parse(readFileSync(`public/data/${name}.json`, 'utf8'));
const city = read('city'), source = read('water-osm');
if (source.origin.some((value, i) => value !== city.meta.origin[i])) throw new Error('Water and city map origins differ');
const field = read('heightfield');
setHeightfield(field);
const world = buildWorld(city);
const base = (x, y) => baseGroundHeight(x, -y);

function* samples(pts, spacing, offset = 0) {
  for (let i = 1; i < pts.length; i++) {
    const [x, y] = pts[i - 1], [u, v] = pts[i];
    const dx = u - x, dy = v - y, len = Math.hypot(dx, dy);
    if (!len) continue;
    const n = Math.ceil(len / spacing);
    for (let j = 0; j <= n; j++) yield [x + j / n * dx - dy / len * offset, y + j / n * dy + dx / len * offset];
  }
}
const roads = world.edges.flatMap(e => [-e.width / 2, 0, e.width / 2].flatMap(offset =>
  [...samples(e.pts, 2, offset)]));
const protectedPoints = [...roads, ...world.buildings.flatMap(b => b.pts)]
  .map(([x, y]) => [x, y, base(x, y)]);
const major = new Set(['primary', 'secondary', 'tertiary']);
const gradeChecks = world.edges.filter(e => major.has(e.kind)).flatMap(e =>
  e.pts.slice(1).map((b, i) => [e.pts[i], b]).filter(([a, b]) => Math.hypot(b[0]-a[0], b[1]-a[1]) >= 10));
const accepted = [], skipped = [];
const overlaps = (a, b) => a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
const flowing = new Set(['river', 'riverbank', 'stream', 'canal', 'ditch', 'drain']);

for (const {id, ring, holes, tags} of source.features) {
  if (!ring || flowing.has(tags.water) || flowing.has(tags.waterway)) continue;
  let area = 0, perimeter = 0;
  for (let i = 1; i < ring.length; i++) {
    const [x, y] = ring[i-1], [u, v] = ring[i];
    area += x*v-y*u;
    perimeter += Math.hypot(u-x, v-y);
  }
  const xs = ring.map(p => p[0]), ys = ring.map(p => p[1]);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  if (!area || (4*Math.PI*Math.abs(area/2)/perimeter**2 < 0.12 && Math.max(maxX-minX, maxY-minY) >= 300)) continue;
  const shore = [ring, ...holes].flatMap(r => [...samples(r, 2)].map(([x,y]) => base(x,y))).sort((a,b) => a-b);
  const level = shore[Math.floor((shore.length-1)*0.2)];
  let high = shore.at(-1);
  for (let y = minY; y <= maxY; y += 4) for (let x = minX; x <= maxX; x += 4) {
    if (inWaterArea({ring, holes}, x, y)) high = Math.max(high, base(x,y));
  }
  const band = Math.max(10, (high-level)/0.25);
  const patch = {id, kind: tags.water ?? 'water', ring, holes, level, band};
  const prepared = prepareWaterPatch(patch);
  const b = prepared.bounds;
  const height = (x,y) => {
    const original = base(x,y);
    let h = sampleWaterPatch(prepared, x, y, original);
    if (h !== original) return h;
    for (const prior of accepted) {
      h = sampleWaterPatch(prior, x, y, original);
      if (h !== original) return h;
    }
    return original;
  };
  const reason = band > 55 ? 'band too wide' :
    b.minX < field.minX || b.maxX > field.maxX || b.minY < field.minY || b.maxY > field.maxY ? 'outside heightfield' :
    accepted.some(other => overlaps(other.bounds,b)) ? 'overlapping bounds' :
    protectedPoints.some(([x,y,h]) => Math.abs(sampleWaterPatch(prepared,x,y,h)-h) > 0.30) ? 'road or building elevation' :
    gradeChecks.some(([a,c]) => Math.abs(height(...a)-height(...c))/Math.hypot(c[0]-a[0],c[1]-a[1]) >= 0.16) ? 'major-road grade' : null;
  if (reason) skipped.push({id, reason});
  else accepted.push(prepared);
}
writeFileSync('public/data/water-patches.json', JSON.stringify(accepted.map(({bounds, ...patch}) => patch)));
console.log(JSON.stringify({accepted: accepted.length, skipped}, null, 2));
