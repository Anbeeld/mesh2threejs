import * as THREE from "three";
import { isLinearExtrusion, serializedLinearExtrusion } from "./geometry.js";
import { canonicalJson, sha256 } from "./hashing.js";

/**
 * Trusted scene serialization. The CandidateExecutor produces this artifact for the exact
 * evaluated candidate; authoritative consumers (gates, renders, viewer) reconstruct the
 * scene from it instead of touching untrusted runtime objects or candidate source.
 */

interface SerializedMaterial {
  /** Scene-local identity assigned from actual material references. Absent in legacy scenes. */
  ref?: number;
  /** Preserves PBR class: evaluator style gates distinguish standard vs basic materials. */
  kind: "standard" | "basic";
  color: number;
  roughness: number;
  metalness: number;
  vertexColors: boolean;
  flatShading: boolean;
}

interface SerializedGeometry {
  /** Original three geometry type (Box/Plane/...) so evaluator representation checks survive. */
  geometryType: string;
  index: number[] | null;
  attributes: { position: number[]; normal: number[] | null };
  groups: Array<{ start: number; count: number; materialIndex: number }>;
  /** Constructor segment parameters the snapshot pipeline reads for facet evidence. */
  parameters?: Record<string, unknown>;
  /** All outline and hole edges were lines with beveling explicitly disabled. */
  linearExtrusion?: true;
}

export interface SerializedNode {
  name: string;
  type: "group" | "mesh" | "object";
  semanticId?: string;
  semanticRole?: string;
  articulationPivot?: string;
  logicalOwner?: string;
  visible: boolean;
  position: [number, number, number];
  quaternion: [number, number, number, number];
  scale: [number, number, number];
  geometry?: SerializedGeometry;
  materials?: SerializedMaterial[];
  children: SerializedNode[];
}

export interface SerializedScene {
  schemaVersion: 1;
  root: SerializedNode;
}

function serializeVector(vector: THREE.Vector3): [number, number, number] {
  return [vector.x, vector.y, vector.z];
}

function serializeMaterial(material: THREE.Material, refs: Map<THREE.Material, number>): SerializedMaterial {
  const standard = material as THREE.MeshStandardMaterial;
  if (!refs.has(material)) refs.set(material, refs.size);
  return {
    ref: refs.get(material)!,
    kind: Boolean((material as THREE.MeshStandardMaterial).isMeshStandardMaterial || (material as THREE.MeshPhysicalMaterial).isMeshPhysicalMaterial) ? "standard" : "basic",
    color: standard.color ? standard.color.getHex() : 0xffffff,
    roughness: typeof standard.roughness === "number" ? standard.roughness : 1,
    metalness: typeof standard.metalness === "number" ? standard.metalness : 0,
    vertexColors: Boolean(standard.vertexColors),
    flatShading: Boolean(standard.flatShading),
  };
}

function serializeGeometry(geometry: THREE.BufferGeometry): SerializedGeometry {
  const position = geometry.getAttribute("position");
  if (!position) throw new Error("serialized mesh geometry lacks positions");
  const normal = geometry.getAttribute("normal");
  const index = geometry.index;
  const parameters = (geometry as THREE.BufferGeometry & { parameters?: Record<string, unknown> & { options?: { curveSegments?: number } } }).parameters;
  // Preserve scalar constructor parameters without retaining live option
  // objects, shape graphs, or candidate-controlled serialization hooks.
  const serializedParameters = Object.fromEntries(Object.entries(parameters ?? {}).filter(([, value]) => Number.isFinite(value)));
  const curveSegments = parameters?.options?.curveSegments;
  if (Number.isFinite(curveSegments)) serializedParameters.options = { curveSegments };
  return {
    geometryType: geometry.type,
    index: index ? Array.from(index.array) : null,
    attributes: {
      position: Array.from(position.array as Float32Array),
      normal: normal ? Array.from(normal.array as Float32Array) : null,
    },
    groups: geometry.groups.map((group) => ({ start: group.start, count: group.count, materialIndex: group.materialIndex ?? 0 })),
    ...(Object.keys(serializedParameters).length ? { parameters: serializedParameters } : {}),
    ...(isLinearExtrusion(geometry) ? { linearExtrusion: true } : {}),
  };
}

function serializeNode(node: THREE.Object3D, refs: Map<THREE.Material, number>): SerializedNode {
  const serialized: SerializedNode = {
    name: node.name,
    type: node instanceof THREE.Mesh ? "mesh" : node instanceof THREE.Group ? "group" : "object",
    visible: node.visible,
    position: serializeVector(node.position),
    quaternion: [node.quaternion.x, node.quaternion.y, node.quaternion.z, node.quaternion.w],
    scale: serializeVector(node.scale),
    children: node.children.map((child) => serializeNode(child, refs)),
  };
  const semantic = node.userData as { semanticId?: unknown; semanticRole?: unknown; articulationPivot?: unknown; logicalOwner?: unknown };
  if (typeof semantic.semanticId === "string") serialized.semanticId = semantic.semanticId;
  if (typeof semantic.semanticRole === "string") serialized.semanticRole = semantic.semanticRole;
  if (typeof semantic.articulationPivot === "string") serialized.articulationPivot = semantic.articulationPivot;
  if (typeof semantic.logicalOwner === "string") serialized.logicalOwner = semantic.logicalOwner;
  if (node instanceof THREE.Mesh) {
    serialized.geometry = serializeGeometry(node.geometry);
    const materials = Array.isArray(node.material) ? node.material : [node.material];
    serialized.materials = materials.map((material) => serializeMaterial(material, refs));
  }
  return serialized;
}

export function serializeScene(root: THREE.Object3D): SerializedScene {
  root.updateMatrixWorld(true);
  return { schemaVersion: 1, root: serializeNode(root, new Map()) };
}

function applySemanticUserData(node: THREE.Object3D, serialized: SerializedNode): void {
  if (serialized.semanticId) node.userData.semanticId = serialized.semanticId;
  if (serialized.semanticRole) node.userData.semanticRole = serialized.semanticRole;
  if (serialized.articulationPivot) node.userData.articulationPivot = serialized.articulationPivot;
  if (serialized.logicalOwner) node.userData.logicalOwner = serialized.logicalOwner;
}

type MaterialRefs = Map<number, { data: SerializedMaterial; instance: THREE.Material }>;

function deserializeMaterial(data: SerializedMaterial, refs: MaterialRefs): THREE.Material {
  const { ref, kind, color, roughness, metalness, vertexColors, flatShading } = data;
  if (ref !== undefined) {
    if (!Number.isSafeInteger(ref) || ref < 0) throw new Error("invalid serialized material reference");
    const known = refs.get(ref);
    if (known) {
      const prior = known.data;
      if (prior.kind !== kind || prior.color !== color || prior.roughness !== roughness || prior.metalness !== metalness
        || prior.vertexColors !== vertexColors || prior.flatShading !== flatShading) throw new Error("conflicting serialized material reference");
      return known.instance;
    }
  }
  const instance = kind === "basic"
    ? new THREE.MeshBasicMaterial({ color, vertexColors })
    : new THREE.MeshStandardMaterial({ color, roughness, metalness, vertexColors });
  (instance as THREE.Material & { flatShading: boolean }).flatShading = flatShading;
  if (ref !== undefined) refs.set(ref, { data, instance });
  return instance;
}

function deserializeNode(serialized: SerializedNode, refs: MaterialRefs): THREE.Object3D {
  const node = serialized.type === "mesh"
    ? (() => {
        if (!serialized.geometry || !serialized.materials?.length) throw new Error(`serialized mesh ${serialized.name} lacks geometry/materials`);
        const geometry = new THREE.BufferGeometry();
        if (serialized.geometry.geometryType && serialized.geometry.geometryType !== "BufferGeometry") {
          Object.defineProperty(geometry, "type", { value: serialized.geometry.geometryType, configurable: true });
        }
        if (serialized.geometry.parameters) {
          (geometry as THREE.BufferGeometry & { parameters?: Record<string, unknown> }).parameters = serialized.geometry.parameters;
        }
        if (serialized.geometry.linearExtrusion === true && geometry.type === "ExtrudeGeometry") {
          Object.defineProperty(geometry, serializedLinearExtrusion, { value: true });
        }
        geometry.setAttribute("position", new THREE.Float32BufferAttribute(serialized.geometry.attributes.position, 3));
        if (serialized.geometry.attributes.normal) geometry.setAttribute("normal", new THREE.Float32BufferAttribute(serialized.geometry.attributes.normal, 3));
        else geometry.computeVertexNormals();
        if (serialized.geometry.index) geometry.setIndex(serialized.geometry.index);
        for (const group of serialized.geometry.groups) geometry.addGroup(group.start, group.count, group.materialIndex);
        const materials = serialized.materials.map((material) => deserializeMaterial(material, refs));
        return new THREE.Mesh(geometry, materials.length === 1 ? materials[0]! : materials);
      })()
    : new THREE.Group();
  node.name = serialized.name;
  node.visible = serialized.visible;
  node.position.fromArray(serialized.position);
  node.quaternion.fromArray(serialized.quaternion);
  node.scale.fromArray(serialized.scale);
  applySemanticUserData(node, serialized);
  for (const child of serialized.children) node.add(deserializeNode(child, refs));
  return node;
}

export function deserializeScene(serialized: SerializedScene): THREE.Object3D {
  if (serialized.schemaVersion !== 1) throw new Error("serialized scene schema is unsupported");
  return deserializeNode(serialized.root, new Map());
}

export function serializedSceneHash(serialized: SerializedScene): string {
  return sha256(canonicalJson(serialized));
}
