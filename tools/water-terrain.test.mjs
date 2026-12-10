import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {baseGroundHeight, groundHeight, setHeightfield, setWaterPatches} from '../src/world/terrain.js';
import {waterFeatures} from './osm-water.mjs';

test('OSM water assembly joins reversed relation ways, preserves islands and keeps lines open', () => {
  const coords = [[0,0],[10,0],[10,10],[0,10],[3,3],[7,3],[7,7],[3,7]];
  const nodes = coords.map(([lat,lon], i) => ({type:'node', id:i+1, lat, lon}));
  const ways = [[1,2,3],[1,4,3],[5,6,7,8,5],[1,6]].map((nodes, i) => ({type:'way', id:10+i, nodes}));
  ways[3].tags = {waterway:'stream'};
  const relation = {type:'relation', id:20, tags:{type:'multipolygon', natural:'water', water:'pond'},
    members:['outer','outer','inner'].map((role,i) => ({type:'way', ref:10+i, role}))};
  const [area, line] = waterFeatures([...nodes,...ways,relation], (x,y) => [x,y]);
  assert.equal(area.tags.water,'pond');
  assert.equal(area.ring.length,5);
  assert.equal(area.holes.length,1);
  assert.deepEqual(line.line,[[0,0],[7,3]]);
});

test('baked patches use the shared height sampler and preserve the background outside the band', () => {
  const read = name => JSON.parse(readFileSync(`public/data/${name}.json`, 'utf8'));
  const field = read('heightfield'), patches = read('water-patches');
  setHeightfield(field);
  assert.ok(patches.length > 0);
  setWaterPatches(patches);
  for (const patch of patches) {
    assert.ok(patch.band >= 10 && patch.band <= 55);
    for (const [x,y] of patch.ring) assert.ok(Math.abs(groundHeight(x,-y)-patch.level) < 1e-6);
  }
  assert.equal(groundHeight(field.minX,-field.minY),baseGroundHeight(field.minX,-field.minY));
  setHeightfield(null);
});
