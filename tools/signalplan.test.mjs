import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {buildWorld} from '../src/world/model.js';
import {planAdditionalSignals} from '../src/game/signalplan.js';

test('signal proposals are deterministic, separated and near mapped crossings', () => {
  const city = JSON.parse(readFileSync('public/data/city.json', 'utf8'));
  const world = buildWorld(city);
  const points = planAdditionalSignals(world);
  assert.ok(points.length > 0);
  assert.deepEqual(points, planAdditionalSignals(world));
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    assert.ok(p.major >= 2 && p.nearestCrossing <= 40);
    for (const id of p.nodes) {
      const n = world.nodes[id];
      for (const q of world.signals) assert.ok(Math.hypot(n.x - q[0], n.y - q[1]) >= 120);
      for (let j = 0; j < i; j++) for (const other of points[j].nodes) {
        const m = world.nodes[other];
        assert.ok(Math.hypot(n.x - m.x, n.y - m.y) >= 120);
      }
    }
  }
  assert.deepEqual(planAdditionalSignals({...world, crossings: []}), []);
});
