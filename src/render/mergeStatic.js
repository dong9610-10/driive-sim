// 움직이지 않는 하위 메시를 재질별로 하나씩 합친다.
//
// 절차적 차 리그(makeCar)는 부품이 메시 약 90개, 코나 glTF는 311개로 쪼개져 있었다. 경찰차 30대 +
// 플레이어 차만으로 메시 3,000개 가까이가 매 프레임 그려지고 그림자 패스에서 한 번 더 그려졌다.
// 같은 재질을 쓰는 정적 부품은 한 메시로 합쳐도 모양이 같다. 재질 객체를 그대로 공유하므로
// 경광등 색 바꾸기처럼 재질을 건드리는 동작도 그대로 작동한다.
//
// 합치지 않는 것: skip(obj)이 true인 객체와 그 아래(예: 회전하는 바퀴 피벗), 자식이 있는 메시,
// 인스턴스·스킨·모프 메시, 다중 재질 메시, 그리고 투명 재질 메시. 조명 같은 메시가 아닌 객체는
// 그대로 둔다.
//
// 투명 메시를 빼는 이유(코덱스 리뷰): Three.js는 투명 메시를 객체 단위로 카메라 거리순(뒤→앞)
// 정렬해 그린다. 여러 유리 부품을 한 메시로 합치면 그 안의 순서가 지오메트리 순서로 고정돼서,
// 카메라 각도에 따라 뒤쪽 유리가 앞쪽 유리 위에 그려진다. 투명 부품은 차 한 대에 몇 개뿐이라
// 따로 두어도 draw call 비용은 작다.
import * as THREE from 'three';
import {mergeGeometries} from 'three/examples/jsm/utils/BufferGeometryUtils.js';

const _inv = new THREE.Matrix4(), _m = new THREE.Matrix4();

/** root 아래 정적 메시를 재질별로 병합한다. 반환값: 병합으로 줄어든 메시 수. */
export function mergeStaticMeshes(root, skip = () => false) {
  root.updateMatrixWorld(true);
  _inv.copy(root.matrixWorld).invert();
  const buckets = new Map();
  const walk = (o) => {
    for (const c of o.children) {
      if (skip(c)) continue;
      const mergeable = c.isMesh && !c.isInstancedMesh && !c.isSkinnedMesh && c.children.length === 0 &&
        !Array.isArray(c.material) && !Object.keys(c.geometry.morphAttributes || {}).length &&
        !isSorted(c.material);
      if (mergeable) {
        const attrs = Object.keys(c.geometry.attributes).sort().join(',');
        const key = `${c.material.uuid}|${attrs}|${c.castShadow}|${c.receiveShadow}|${c.visible}|${c.renderOrder}`;
        let b = buckets.get(key);
        if (!b) buckets.set(key, b = []);
        b.push(c);
      } else if (c.children.length) {
        walk(c);
      }
    }
  };
  walk(root);

  let removed = 0;
  for (const list of buckets.values()) {
    if (list.length < 2) continue;
    const geos = list.map((mesh) => {
      _m.multiplyMatrices(_inv, mesh.matrixWorld);
      let g = mesh.geometry.clone();
      g.applyMatrix4(_m);
      if (g.index) g = g.toNonIndexed();
      // 거울상 변환(행렬식 < 0)은 삼각형 감김 방향을 뒤집는다. 단면 재질에서 면이 사라지지 않게 되돌린다.
      if (_m.determinant() < 0) flipWinding(g);
      return g;
    });
    const merged = mergeGeometries(geos, false);
    if (!merged) continue;   // 속성이 맞지 않으면 원래대로 둔다
    const first = list[0];
    const mesh = new THREE.Mesh(merged, first.material);
    mesh.castShadow = first.castShadow; mesh.receiveShadow = first.receiveShadow;
    mesh.visible = first.visible; mesh.renderOrder = first.renderOrder;
    for (const m of list) m.parent.remove(m);
    root.add(mesh);
    removed += list.length - 1;
  }
  return removed;
}

function flipWinding(g) {
  for (const attr of Object.values(g.attributes)) {
    const a = attr.array, k = attr.itemSize;
    for (let t = 0; t < attr.count; t += 3) {
      for (let j = 0; j < k; j++) {
        const i1 = (t + 1) * k + j, i2 = (t + 2) * k + j;
        const tmp = a[i1]; a[i1] = a[i2]; a[i2] = tmp;
      }
    }
  }
}

/** Three.js가 객체 단위로 거리 정렬하는 재질: 투명(transparent)과 투과(transmission > 0). */
function isSorted(material) {
  return material.transparent === true || (material.transmission ?? 0) > 0;
}
