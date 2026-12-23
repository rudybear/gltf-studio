// Points of the right size (RH-046). `WebGPURenderer` draws point primitives one
// DEVICE pixel wide on both of its backends (WebGPU has no point size, and the
// WebGL 2 shaders fix `gl_PointSize` at 1), so on a high-density screen a glTF
// POINTS primitive nearly vanishes. three's way to size points is
// PointsNodeMaterial on instanced quads, which scales `size` by the pixel ratio
// as `WebGLRenderer` did; it documents that for `Sprite`, but a Sprite is culled
// and measured as a unit square at its origin, so the quads are a Mesh here.
//
// The loaded THREE.Points stays in the scene as the node's object: picking,
// bounding boxes and pointer writes keep using it. Only its drawing moves to a
// child mesh, which follows its transform and visibility at no per-frame cost.
import * as THREE from "three";
import { attribute } from "three/tsl";
import { PointsNodeMaterial, type Node } from "three/webgpu";

const POINT_POSITION = "pointPosition";

/** `source` as a per-instance float attribute, one entry per drawn point. Shares the array when nothing needs converting. */
function perPoint(source: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, index: THREE.BufferAttribute | null): THREE.InstancedBufferAttribute {
  const { itemSize } = source;
  if (!index && source instanceof THREE.BufferAttribute && source.array instanceof Float32Array) {
    return new THREE.InstancedBufferAttribute(source.array, itemSize);
  }
  const count = index ? index.count : source.count;
  const values = new Float32Array(count * itemSize);
  for (let i = 0; i < count; i++) {
    for (let c = 0; c < itemSize; c++) {
      values[i * itemSize + c] = source.getComponent(index ? index.getX(i) : i, c);
    }
  }
  return new THREE.InstancedBufferAttribute(values, itemSize);
}

function quadGeometry(points: THREE.BufferGeometry): THREE.InstancedBufferGeometry {
  const { index } = points;
  const quad = new THREE.PlaneGeometry(1, 1);
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setIndex(quad.index);
  geometry.setAttribute("position", quad.getAttribute("position"));
  geometry.setAttribute("uv", points.hasAttribute("uv") ? perPoint(points.getAttribute("uv"), index) : quad.getAttribute("uv"));
  geometry.setAttribute(POINT_POSITION, perPoint(points.getAttribute("position"), index));
  if (points.hasAttribute("color")) {
    geometry.setAttribute("color", perPoint(points.getAttribute("color"), index));
  }
  geometry.instanceCount = index ? index.count : points.getAttribute("position").count;
  // Culling, sorting and Box3 must see the point cloud, not the unit quad.
  if (!points.boundingBox) points.computeBoundingBox();
  if (!points.boundingSphere) points.computeBoundingSphere();
  geometry.boundingBox = points.boundingBox;
  geometry.boundingSphere = points.boundingSphere;
  return geometry;
}

function quadMaterial(source: THREE.PointsMaterial): PointsNodeMaterial {
  const material = new PointsNodeMaterial();
  material.copy(source as unknown as PointsNodeMaterial);
  material.positionNode = attribute(POINT_POSITION, "vec3") as Node<"vec3">;
  // The quads always face the camera; DoubleSide would only draw transparent ones twice.
  material.side = THREE.FrontSide;
  return material;
}

/**
 * Gives every THREE.Points under `root` a child that draws it at its material's
 * size in CSS pixels. Points with morph targets are left alone: three morphs by
 * vertex index, which an instanced quad does not have.
 */
export function drawPointsAtSize(root: THREE.Object3D): void {
  const clouds: THREE.Points[] = [];
  root.traverse((object) => {
    const points = object as THREE.Points;
    if (points.isPoints && Object.keys(points.geometry.morphAttributes).length === 0) clouds.push(points);
  });
  // GLTFLoader shares geometries and materials between nodes and primitives; so do the quads.
  const geometries = new Map<THREE.BufferGeometry, THREE.InstancedBufferGeometry>();
  const materials = new Map<THREE.Material, PointsNodeMaterial>();
  for (const points of clouds) {
    const source = points.material as THREE.PointsMaterial;
    const geometry = geometries.get(points.geometry) ?? quadGeometry(points.geometry);
    const material = materials.get(source) ?? quadMaterial(source);
    geometries.set(points.geometry, geometry);
    materials.set(source, material);
    const quads = new THREE.Mesh(geometry, material);
    quads.matrixAutoUpdate = false;
    quads.renderOrder = points.renderOrder;
    quads.raycast = () => {}; // the THREE.Points itself is what picking hits.
    points.add(quads);
  }
  for (const source of materials.keys()) {
    source.visible = false; // `Points.visible` would hide the quads too.
  }
}
