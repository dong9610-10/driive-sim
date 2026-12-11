#!/usr/bin/env node
// 반송동(화성시 동탄구, 법정동 코드 41590127) 경계를 법정동 경계 SHP에서 뽑아
// public/data/bansong-boundary.json(위도·경도 링)으로 저장한다.
//
// OSM에는 반송동 경계가 없다. 한국 OSM의 boundary=administrative는 행정동(동탄1동~9동)까지만 있고,
// 법정동 반송동은 동탄1·2·3동에 걸쳐 있어서 행정동으로는 만들 수 없다(2026-12-11 Overpass 확인).
// 그래서 국토교통부 법정구역(읍면동) 경계를 쓴다. gisdeveloper.co.kr이 전국 파일을 SHP로 나눠 준다.
//
//   1) http://www.gisdeveloper.co.kr/download/admin_shp/emd_20230729.zip 을 받아 빈 폴더에 푼다
//      (emd.shp / emd.shx / emd.dbf, 좌표계 EPSG:5179 UTM-K, 속성 인코딩 EUC-KR)
//   2) node tools/bansong-boundary.mjs <압축 푼 폴더>
//
// 좌표 변환(UTM-K -> WGS84)은 GRS80 횡메르카토르 역변환을 직접 한다(라이브러리 없음).
import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

const CODE = process.env.EMD_CODE ?? '41590127';
const dir = process.argv[2];
if (!dir) { console.error('usage: node tools/bansong-boundary.mjs <emd shapefile folder>'); process.exit(1); }

const dbf = readFileSync(join(dir, 'emd.dbf'));
const nrec = dbf.readUInt32LE(4), hlen = dbf.readUInt16LE(8), rlen = dbf.readUInt16LE(10);
const fields = [];
for (let o = 32; dbf[o] !== 0x0d; o += 32) {
  fields.push({name: dbf.toString('latin1', o, o + 11).replace(/\0.*$/, ''), len: dbf[o + 16]});
}
const dec = new TextDecoder('euc-kr');
let index = -1, record = null;
for (let i = 0; i < nrec && index < 0; i++) {
  let o = hlen + i * rlen + 1; const r = {};
  for (const f of fields) { r[f.name] = dec.decode(dbf.subarray(o, o + f.len)).trim(); o += f.len; }
  if (r.EMD_CD === CODE) { index = i; record = r; }
}
if (index < 0) throw new Error(`EMD_CD ${CODE} not found`);

// EPSG:5179: GRS80, 원점 위도 38, 중앙 경선 127.5, 축척 0.9996, 가산 (1,000,000, 2,000,000)
const a = 6378137, f = 1 / 298.257222101, e2 = f * (2 - f), k0 = 0.9996;
const lon0 = 127.5 * Math.PI / 180, lat0 = 38 * Math.PI / 180, ep2 = e2 / (1 - e2);
const meridian = (p) => a * ((1 - e2 / 4 - 3 * e2 * e2 / 64 - 5 * e2 ** 3 / 256) * p
  - (3 * e2 / 8 + 3 * e2 * e2 / 32 + 45 * e2 ** 3 / 1024) * Math.sin(2 * p)
  + (15 * e2 * e2 / 256 + 45 * e2 ** 3 / 1024) * Math.sin(4 * p) - (35 * e2 ** 3 / 3072) * Math.sin(6 * p));
const M0 = meridian(lat0);
function toLatLon(x, y) {
  const mu = (M0 + (y - 2e6) / k0) / (a * (1 - e2 / 4 - 3 * e2 * e2 / 64 - 5 * e2 ** 3 / 256));
  const e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));
  const p1 = mu + (3 * e1 / 2 - 27 * e1 ** 3 / 32) * Math.sin(2 * mu) + (21 * e1 * e1 / 16 - 55 * e1 ** 4 / 32) * Math.sin(4 * mu)
    + (151 * e1 ** 3 / 96) * Math.sin(6 * mu) + (1097 * e1 ** 4 / 512) * Math.sin(8 * mu);
  const C1 = ep2 * Math.cos(p1) ** 2, T1 = Math.tan(p1) ** 2, N1 = a / Math.sqrt(1 - e2 * Math.sin(p1) ** 2);
  const R1 = a * (1 - e2) / (1 - e2 * Math.sin(p1) ** 2) ** 1.5, D = (x - 1e6) / (N1 * k0);
  const lat = p1 - (N1 * Math.tan(p1) / R1) * (D * D / 2 - (5 + 3 * T1 + 10 * C1 - 4 * C1 * C1 - 9 * ep2) * D ** 4 / 24
    + (61 + 90 * T1 + 298 * C1 + 45 * T1 * T1 - 252 * ep2 - 3 * C1 * C1) * D ** 6 / 720);
  const lon = lon0 + (D - (1 + 2 * T1 + C1) * D ** 3 / 6
    + (5 - 2 * C1 + 28 * T1 - 3 * C1 * C1 + 8 * ep2 + 24 * T1 * T1) * D ** 5 / 120) / Math.cos(p1);
  return [lat * 180 / Math.PI, lon * 180 / Math.PI];
}

const shp = readFileSync(join(dir, 'emd.shp')), shx = readFileSync(join(dir, 'emd.shx'));
const c = shx.readUInt32BE(100 + index * 8) * 2 + 8;
if (shp.readInt32LE(c) !== 5) throw new Error('expected a polygon record');
const nParts = shp.readInt32LE(c + 36), nPoints = shp.readInt32LE(c + 40);
if (nParts !== 1) throw new Error(`expected one ring, got ${nParts}`);
const base = c + 44 + 4 * nParts;
const ring = [];
for (let q = 0; q < nPoints; q++) {
  const [lat, lon] = toLatLon(shp.readDoubleLE(base + q * 16), shp.readDoubleLE(base + q * 16 + 8));
  ring.push([+lat.toFixed(7), +lon.toFixed(7)]);
}
const lats = ring.map(p => p[0]), lons = ring.map(p => p[1]);
const out = {
  name: record.EMD_KOR_NM, nameEn: record.EMD_ENG_NM, code: record.EMD_CD,
  source: '국토교통부 법정구역(읍면동) 경계, gisdeveloper.co.kr 배포본 emd_20230729',
  sourceUrl: 'http://www.gisdeveloper.co.kr/download/admin_shp/emd_20230729.zip',
  bounds: {south: Math.min(...lats), west: Math.min(...lons), north: Math.max(...lats), east: Math.max(...lons)},
  ring,
};
writeFileSync('public/data/bansong-boundary.json', JSON.stringify(out));
console.log(`${out.name} (${out.code}): ${ring.length} points, bounds ${JSON.stringify(out.bounds)}`);
