// Swaps the procedural player car's body for a real glTF model (the black Kona).
// The procedural car stays as the "rig": its lights, wheel pivots and userData contract are kept,
// only its meshes are hidden, so the simulation and the renderer keep working unchanged.
import * as THREE from 'three';
import {GLTFLoader} from 'three/examples/jsm/loaders/GLTFLoader.js';
import {mergeStaticMeshes} from './mergeStatic.js';

export async function dressWithModel(car, url, {yaw = 0} = {}) {
  const gltf = await new GLTFLoader().loadAsync(url);
  const model = gltf.scene;
  model.rotation.y = yaw;
  model.updateMatrixWorld(true);

  // Centre it on the rig: wheels on y = 0, middle of the footprint at the origin.
  const box = new THREE.Box3().setFromObject(model);
  const c = box.getCenter(new THREE.Vector3());
  model.position.set(-c.x, -box.min.y, -c.z);

  model.traverse(o => {
    if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; }
  });
  // 모델이 메시 311개로 쪼개져 있어 재질별로 합친다(그림자 패스까지 draw call 약 600개 → 수십 개).
  // 지금 모델은 바퀴가 차체와 한 덩어리라 전부 정적이다. 바퀴를 분리하면 바퀴 노드는 skip에 넣는다.
  mergeStaticMeshes(model);

  car.traverse(o => { if (o.isMesh) o.visible = false; });
  car.add(model);
  car.userData.model = model;
  return model;
}
