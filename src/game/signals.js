// The simulation owns phases; the renderer reads the stable list and lights snapshot.
import {groupApproaches, intersectionClusters, planAdditionalSignals} from './signalplan.js';

const GREEN = 11, AMBER = 2.4, ALL_RED = 1.2;
const HALF = GREEN + AMBER + ALL_RED, CYCLE = HALF * 2;
export const STOP_LINE = 7;
export const GREEN_LIGHT = 'green', AMBER_LIGHT = 'amber', RED_LIGHT = 'red';
const code = {[RED_LIGHT]: 0, [AMBER_LIGHT]: 1, [GREEN_LIGHT]: 2};

export function createSignals(world, {extra = false} = {}) {
  const clusters = intersectionClusters(world);
  const byNode = new Map();
  for (const members of clusters) for (const id of members) byNode.set(id, members);
  const selected = new Map();
  const select = node => {
    if (!node || node.edges.length < 3) return;
    const members = byNode.get(node.id) ?? [node.id];
    selected.set(members[0], members);
  };
  if (world.signals?.length) {
    for (const [x, y] of world.signals) {
      let best = null;
      for (const node of world.nodes) {
        if (node.edges.length < 3) continue;
        const d = Math.hypot(node.x - x, node.y - y);
        if (d < 30 && (!best || d < best.d)) best = {node, d};
      }
      if (best) select(best.node);
    }
  } else {
    for (const node of world.nodes) select(node);
  }
  if (extra) for (const proposal of planAdditionalSignals(world)) select(world.nodes[proposal.nodeId]);

  const junctions = new Map(), list = [];
  for (const members of [...selected.values()].sort((a, b) => a[0] - b[0])) {
    const nodes = members.map(id => world.nodes[id]);
    const approaches = groupApproaches(world, members);
    if (approaches.length < 3) continue;
    const slot = list.length, id = members[0], offset = (id * 7.37) % CYCLE;
    list.push({id, x: nodes.reduce((s, n) => s + n.x, 0) / nodes.length,
      y: nodes.reduce((s, n) => s + n.y, 0) / nodes.length, approaches});
    for (const node of nodes) {
      const groupOf = new Map(approaches.filter(a => a.nodeId === node.id).map(a => [a.edgeId, a.group]));
      junctions.set(node.id, {id: node.id, x: node.x, y: node.y, groupOf, offset, slot});
    }
  }

  function lightFor(junction, group, t) {
    const within = (((t + junction.offset - (group === 0 ? 0 : HALF)) % CYCLE) + CYCLE) % CYCLE;
    if (within < GREEN) return GREEN_LIGHT;
    if (within < GREEN + AMBER) return AMBER_LIGHT;
    return RED_LIGHT;
  }
  const lights = new Uint8Array(list.length * 2);
  const tick = t => {
    for (let i = 0; i < list.length; i++) {
      const junction = junctions.get(list[i].id);
      lights[i * 2] = code[lightFor(junction, 0, t)];
      lights[i * 2 + 1] = code[lightFor(junction, 1, t)];
    }
  };
  tick(0);
  return {
    junctions, list, lights, tick, lightFor,
    mayEnter(nodeId, edgeId, t, committed = false) {
      const junction = junctions.get(nodeId), group = junction?.groupOf.get(edgeId);
      if (group === undefined) return true;
      const light = lightFor(junction, group, t);
      return light === GREEN_LIGHT || (light === AMBER_LIGHT && committed);
    },
    ahead(edge, dir, t, x, y) {
      const nodeId = dir > 0 ? edge.b : edge.a, junction = junctions.get(nodeId);
      const group = junction?.groupOf.get(edge.id);
      if (group === undefined) return null;
      const dist = Math.hypot(junction.x - x, junction.y - y);
      return dist > 45 ? null : {junction, dist, group, light: lightFor(junction, group, t)};
    },
  };
}
