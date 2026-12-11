// Bake the Dongtan area from Mapzen Terrain Tiles' SRTM HGT tile into the game's
// local XY grid. The game reads only the resulting file; this script needs network.
// Source: https://registry.opendata.aws/terrain-tiles/ (USGS SRTM, via Mapzen).
import {readFileSync, writeFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {buildWorld} from '../src/world/model.js';
import {makeBoundary} from '../src/world/boundary.js';

const city = JSON.parse(readFileSync('public/data/city.json', 'utf8'));
const [lat0, lon0] = city.meta.origin;
const bounds = buildWorld(city).bounds;
const margin = 1000, spacing = 80;
const minX = bounds.minX - margin, maxX = bounds.maxX + margin;
const minY = bounds.minY - margin, maxY = bounds.maxY + margin;
const nx = Math.ceil((maxX - minX) / spacing) + 1;
const ny = Math.ceil((maxY - minY) / spacing) + 1;
const R = 6378137, rad = Math.PI / 180;
const toLat = y => lat0 + y / (R * rad);
const toLon = x => lon0 + x / (R * rad * Math.cos(lat0 * rad));
if (Math.floor(toLat(minY)) !== 37 || Math.floor(toLat(maxY)) !== 37 ||
    Math.floor(toLon(minX)) !== 127 || Math.floor(toLon(maxX)) !== 127) {
  throw new Error('World extends outside the N37E127 tile');
}

const url = 'https://s3.amazonaws.com/elevation-tiles-prod/skadi/N37/N37E127.hgt.gz';
const response = await fetch(url);
if (!response.ok) throw new Error(`Terrain download failed: ${response.status}`);
const data = gunzipSync(Buffer.from(await response.arrayBuffer()));
const side = Math.sqrt(data.length / 2);
if (!Number.isInteger(side) || side < 2) throw new Error('Invalid HGT tile');

function height(lat, lon) {
  const x = (lon - 127) * (side - 1), y = (38 - lat) * (side - 1);
  const i = Math.floor(x), j = Math.floor(y), fx = x - i, fy = y - j;
  const sample = (col, row) => {
    const v = data.readInt16BE((row * side + col) * 2);
    if (v === -32768) throw new Error(`Missing elevation at ${lat}, ${lon}`);
    return v;
  };
  const a = sample(i, j), b = sample(i + 1, j);
  const c = sample(i, j + 1), d = sample(i + 1, j + 1);
  return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
}

let heights = [];
for (let j = 0; j < ny; j++) {
  const y = minY + j * (maxY - minY) / (ny - 1);
  for (let i = 0; i < nx; i++) {
    const x = minX + i * (maxX - minX) / (nx - 1);
    heights.push(height(toLat(y), toLon(x)));
  }
}
// SRTM predates many Dongtan roads and includes surface/building artifacts. Soften the sampled
// field before driving on it; raw samples produced implausible 30%+ grades on major roads.
for (let pass = 0; pass < 12; pass++) {
  const next = heights.slice();
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const k = j * nx + i;
    const left = i ? k - 1 : k, right = i < nx - 1 ? k + 1 : k;
    const down = j ? k - nx : k, up = j < ny - 1 ? k + nx : k;
    next[k] = heights[k] * 0.5 + (heights[left] + heights[right] + heights[down] + heights[up]) * 0.125;
  }
  heights = next;
}
// 반송동 경계 밖: 낮은 언덕. 경계 밖은 차가 갈 수 없고(숲이 막는다) 도로는 경계 밖 65m에서 끝나므로,
// HILL_FROM(130m)부터 서서히 솟게 해도 도로·건물 높이는 그대로다. 세상의 끝처럼 평평하게 끝나지 않고
// 숲 너머로 구릉이 보이게 하려는 것이다. 실제 지형이 아니라 배경이다.
const HILL_FROM = 130, HILL_FULL = 520;
if (city.boundary) {
  const B = makeBoundary(city.boundary.ring);
  const hash = (i, j, s) => { const v = Math.sin(i * 127.1 + j * 311.7 + s * 74.7) * 43758.5453; return v - Math.floor(v); };
  const noise = (x, y, w, s) => {
    const gx = x / w, gy = y / w, i = Math.floor(gx), j = Math.floor(gy), u = gx - i, v = gy - j;
    const f = t => t * t * (3 - 2 * t), a = hash(i, j, s), b = hash(i + 1, j, s), c = hash(i, j + 1, s), d = hash(i + 1, j + 1, s);
    return (a * (1 - f(u)) + b * f(u)) * (1 - f(v)) + (c * (1 - f(u)) + d * f(u)) * f(v);
  };
  const smooth = (a, b, t) => { const k = Math.max(0, Math.min(1, (t - a) / (b - a))); return k * k * (3 - 2 * k); };
  let raised = 0;
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const x = minX + i * (maxX - minX) / (nx - 1), y = minY + j * (maxY - minY) / (ny - 1);
    const d = B.sdf(x, y, HILL_FULL + 100);
    if (d <= HILL_FROM) continue;
    const hill = 10 + 22 * noise(x, y, 640, 1) + 9 * noise(x, y, 260, 2);
    heights[j * nx + i] += smooth(HILL_FROM, HILL_FULL, d) * hill;
    raised++;
  }
  console.log(`hills: raised ${raised} samples outside ${city.boundary.name}`);
}
// Match the game's triangular interpolation at the local origin, making groundHeight(0, 0) zero.
const gx = -minX * (nx - 1) / (maxX - minX), gy = -minY * (ny - 1) / (maxY - minY);
const ix = Math.floor(gx), iy = Math.floor(gy), fx = gx - ix, fy = gy - iy;
const h00 = heights[iy * nx + ix], h10 = heights[iy * nx + ix + 1];
const h01 = heights[(iy + 1) * nx + ix], h11 = heights[(iy + 1) * nx + ix + 1];
const base = fx >= fy ? h00 + (h10 - h00) * fx + (h11 - h10) * fy : h00 + (h11 - h01) * fx + (h01 - h00) * fy;
heights = heights.map(h => Math.round((h - base) * 100) / 100);
const field = {nx, ny, minX, maxX, minY, maxY, heights, base: Math.round(base * 100) / 100,
  source: 'USGS SRTM via Mapzen Terrain Tiles' + (city.boundary ? ' (+ background hills outside the boundary)' : ''), sourceUrl: url};
writeFileSync('public/data/heightfield.json', JSON.stringify(field));
console.log(`terrain: ${nx}x${ny}, origin ${field.base}m, range ${Math.min(...heights)}..${Math.max(...heights)}m`);
