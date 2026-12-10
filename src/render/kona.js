// Swaps the procedural player car's body for a real glTF model (the black Kona).
// The procedural car stays as the "rig": its lights, wheel pivots and userData contract are kept,
// only its meshes are hidden, so the simulation and the renderer keep working unchanged.
import * as THREE from 'three';
import {GLTFLoader} from 'three/examples/jsm/loaders/GLTFLoader.js';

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

  car.traverse(o => { if (o.isMesh) o.visible = false; });
  car.add(model);
  car.userData.model = model;
  return model;
}
