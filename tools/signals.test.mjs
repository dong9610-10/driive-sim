import test from 'node:test';
import assert from 'node:assert/strict';
import {createSignals} from '../src/game/signals.js';
import {intersectionClusters, planAdditionalSignals} from '../src/game/signalplan.js';

// Two sides of a divided junction, joined by a short one-way segment. Each has
// three public-road arms, including approaches pointing in perpendicular directions.
function divided() {
  const nodes = [[0,0],[20,0],[-60,0],[0,-60],[80,0],[20,60]]
    .map(([x,y], id) => ({id,x,y,edges:[]}));
  const edges = [];
  const add = (a,b,kind='secondary',oneway=false,extra={}) => {
    const id=edges.length, p=nodes[a], q=nodes[b];
    edges.push({id,a,b,kind,oneway,pts:[[p.x,p.y],[q.x,q.y]],length:Math.hypot(q.x-p.x,q.y-p.y),...extra});
    p.edges.push(id); q.edges.push(id);
  };
  add(0,1,'secondary',true); add(2,0,'secondary',true); add(3,0,'secondary',true);
  add(1,4,'secondary',true); add(5,1,'secondary',true);
  return {nodes,edges,signals:[[0,0],[20,0]],crossings:[[10,2]]};
}

test('divided junction shares phase; only real inbound approaches get a head', () => {
  const w=divided(), s=createSignals(w);
  assert.equal(s.list.length,1);
  assert.equal(s.junctions.size,2);
  assert.equal(s.list[0].approaches.length,4);
  assert.ok(s.list[0].approaches.every(a => a.edgeId !== 0));
  assert.equal(s.list[0].approaches.find(a => a.edgeId === 3).inbound,false);
  assert.equal(s.list[0].approaches.find(a => a.edgeId === 1).inbound,true);
  assert.equal(s.ahead(w.edges[0],1,0,10,0),null);
  const codes={red:0,amber:1,green:2};
  for (const t of [0,11.5,13.5,15,28]) {
    s.tick(t);
    for(const a of s.list[0].approaches) {
      const j=s.junctions.get(a.nodeId), light=s.lightFor(j,a.group,t);
      assert.equal(s.lights[a.group],codes[light]);
      assert.equal(s.mayEnter(a.nodeId,a.edgeId,t),light === 'green');
    }
    assert.ok(!(s.lights[0] === 2 && s.lights[1] === 2));
  }
});

test('extra signals are opt-in and exclude service-only and known elevated junctions', () => {
  const w=divided(); w.signals=[[500,500]];
  assert.equal(createSignals(w).list.length,0);
  assert.equal(planAdditionalSignals(w).length,1);
  assert.equal(createSignals(w,{extra:true}).list.length,1);
  w.edges[2].kind='service'; w.edges[4].kind='service';
  assert.equal(planAdditionalSignals(w).length,0);
  const elevated=divided(); elevated.edges[2].osmBridge='yes';
  assert.ok(!intersectionClusters(elevated).some(c=>c.includes(0)));
});
