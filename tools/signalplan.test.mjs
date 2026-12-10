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
    for (const q of world.signals) assert.ok(Math.hypot(p.x - q[0], p.y - q[1]) >= 50);
    for (let j = 0; j < i; j++) assert.ok(Math.hypot(p.x - points[j].x, p.y - points[j].y) >= 50);
  }
  assert.deepEqual(planAdditionalSignals({...world, crossings: []}), []);
});
