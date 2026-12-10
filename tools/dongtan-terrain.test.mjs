import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {buildWorld} from '../src/world/model.js';
import {setHeightfield, groundHeight} from '../src/world/terrain.js';

test('Dongtan terrain covers the road network and keeps major-road grades driveable', () => {
  const city = JSON.parse(readFileSync('public/data/city.json', 'utf8'));
  const field = JSON.parse(readFileSync('public/data/heightfield.json', 'utf8'));
  const world = buildWorld(city);
  setHeightfield(field);
  const b = world.bounds;
  assert.ok(field.minX <= b.minX - 1000 && field.maxX >= b.maxX + 1000 &&
    field.minY <= b.minY - 1000 && field.maxY >= b.maxY + 1000);
  assert.ok(Math.abs(groundHeight(0, 0)) < 0.02);
  assert.ok(Math.max(...field.heights) - Math.min(...field.heights) > 50);
  for (const edge of world.edges) {
    if (!['primary', 'secondary', 'tertiary'].includes(edge.kind)) continue;
    for (let i = 1; i < edge.pts.length; i++) {
      const a = edge.pts[i - 1], c = edge.pts[i], length = Math.hypot(c[0] - a[0], c[1] - a[1]);
      if (length < 10) continue;
      const grade = Math.abs(groundHeight(a[0], -a[1]) - groundHeight(c[0], -c[1])) / length;
      assert.ok(grade < 0.16, `${edge.name ?? edge.id}: grade ${grade}`);
    }
  }
});

test('road grade-separation tags survive world building without inventing a deck', () => {
  const city = {roads: [{kind: 'secondary', pts: [[0, 0], [100, 0]],
    bridge: 'yes', tunnel: 'no', layer: '1'}], buildings: [], trees: [], lamps: [], water: [], green: []};
  const edge = buildWorld(city).edges[0];
  assert.equal(edge.osmBridge, 'yes');
  assert.equal(edge.osmTunnel, 'no');
  assert.equal(edge.osmLayer, '1');
  assert.equal(edge.bridge, undefined);
});
