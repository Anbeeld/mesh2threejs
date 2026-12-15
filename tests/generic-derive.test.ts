import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as THREE from "three";
import { expect, test } from "vitest";
import {
  buildSeedGroup, derivePhaseSeed, inspectCandidateIdentity, loadPreparedOracle, resolveSeedOutcome, type DeriveTierResult, type SeedNode,
  resumeWorkspace, runCli, snapshotScene, trustedGeneratedAuditOptions, verifyWorkspaceOraclePreparation,
} from "../src/index.js";
import { startBroker } from "../src/broker/server.js";
import { BrokerClient } from "../src/broker/client.js";
import { deserializeScene, serializeScene } from "../src/core/scene-serialization.js";
import { executeCandidate } from "../src/core/candidate-executor.js";
import { trustedDerivedBackend } from "../src/core/candidate-sandbox.js";
import { developmentInProcessBackend } from "../src/core/dev-sandbox.js";
import { countConnectedIslands } from "../src/core/measurement.js";
import { applyRepairSpec, validateRepairSpec } from "../src/core/repair-spec.js";
import { evaluateLowPolyStyle } from "../src/styles/low-poly.js";
import { sceneToGlb } from "./helpers/tank-fixtures.js";

async function run(...args: string[]) {
  const output: string[] = [];
  const code = await runCli(args, { stdout: (value) => output.push(value), stderr: (value) => output.push(value) });
  expect(code, output.join("\n")).toBe(0);
}

async function expectRefusal(args: string[], expected: RegExp) {
  const output: string[] = [];
  const code = await runCli(args, { stdout: (value) => output.push(value), stderr: (value) => output.push(value) });
  expect(code, output.join("\n")).not.toBe(0);
  expect(output.join("\n")).toMatch(expected);
}

function housing(density: number) {
  const scene = new THREE.Group();
  const material = new THREE.MeshStandardMaterial({ color: 0x285982 });
  const body = new THREE.Mesh(new THREE.BoxGeometry(4, 2, 3, density, density, density), material);
  body.name = "housing";
  body.position.y = 1;
  const knob = new THREE.Mesh(new THREE.CylinderGeometry(0.375, 0.375, 0.6, 32), material);
  knob.name = "knob";
  knob.position.set(0.123456789, 2.3, 0);
  const nub = new THREE.Mesh(new THREE.BoxGeometry(0.001, 0.001, 0.001), material);
  nub.name = "indicator";
  nub.position.set(0.000012345, 0.31, 0.01);
  knob.add(nub); // A tiny disconnected island sharing the parent's semantic.
  scene.add(body, knob);
  return sceneToGlb(scene);
}

function onboarding(mapAttachment: boolean) {
  return {
    id: "generic", sourcePath: "ignored.glb", preparedPath: "ignored.json", source: "fixture", author: "fixture", license: "MIT", redistribution: "allowed",
    coordinateFrame: "right-handed", upAxis: "+y", forwardAxis: "+z", grounding: "min-y=0", scale: 1,
    semanticMap: { "node:0": "primary", ...(mapAttachment ? { "node:1": "attachment" } : {}) },
    articulationMap: {}, normalization: { translation: [0, 0, 0], rotationEuler: [0, 0, 0], scale: 1 },
    authoritativeDimensions: null, dimensionSources: [],
  };
}

const registrationConfig = { forwardAxis: "+z", upAxis: "+y", expectedScale: 1, groundY: 0, requiredSemantics: ["primary"], requiredPivots: [], tolerance: 1e-6 };

async function prepare(request: string[], density = 24, mapAttachment = true, bytes = housing(density), semanticMap?: Record<string, string>, criticalSemantics?: string[]) {
  const root = join(await mkdtemp(join(tmpdir(), "mesh2threejs-generic-derive-")), "workspace");
  const scratch = join(root, ".mesh2threejs", "tmp");
  await mkdir(scratch, { recursive: true });
  const fixture = join(scratch, "source.glb");
  await writeFile(fixture, bytes);
  if (criticalSemantics) {
    const subject = join(scratch, "subject.json");
    await writeFile(subject, JSON.stringify({ criticalSemantics }));
    request = [...request, "--subject-contract", subject];
  }
  await run("init", root, "--id", "generic", "--profile", "generic", "--goal", "rigid housing", "--oracle", fixture, ...request);
  const onboard = join(scratch, "onboard.json");
  await writeFile(onboard, JSON.stringify({ ...onboarding(mapAttachment), ...(semanticMap ? { semanticMap } : {}) }));
  await run("onboard", root, "--config", onboard);
  const registration = join(scratch, "registration.json");
  await writeFile(registration, JSON.stringify(registrationConfig));
  await run("register", root, "--config", registration);
  await run("lock", root);
  return root;
}

async function snapshots(root: string) {
  const workspace = await resumeWorkspace(root);
  const trusted = await trustedGeneratedAuditOptions(workspace);
  const prepared = await verifyWorkspaceOraclePreparation(workspace);
  const oracle = snapshotScene(await loadPreparedOracle(prepared.manifest, root));
  const { runtime } = await inspectCandidateIdentity(join(root, workspace.project.model), {}, trusted);
  return { workspace, oracle, candidate: snapshotScene(runtime.root), runtime };
}

test("rigid source preserves ordered Float32 world triangles above the low-poly ceiling and locks all generic phases", async () => {
  const root = await prepare(["--fidelity", "source"], 80);
  await expect(derivePhaseSeed(root, { quality: "aggressive" })).rejects.toThrow(/source fidelity/);
  const result = await derivePhaseSeed(root);
  expect(result.status, JSON.stringify(result.tiers)).toBe("seed-passing");
  expect(result.selected).toMatchObject({ tier: "source-preserve", triangles: 76940 });
  const { workspace, oracle, candidate } = await snapshots(root);
  expect(Object.keys(candidate.components)).toEqual(["primary", "attachment"]);
  expect(Float32Array.from(candidate.triangleData.positions)).toEqual(Float32Array.from(oracle.triangleData.positions));
  expect(Object.keys(workspace.state.derivedBindings)).toEqual(["model/.generated/primary-mass.mjs"]);
  for (const phase of ["primary-mass", "attachments", "identity-features", "style-complexity"]) {
    expect((await resumeWorkspace(root)).state.activePhase).toBe(phase);
    await run("gate", root);
    await run("lock", root);
  }
  expect((await resumeWorkspace(root)).state.activePhase).toBe("visual-review");
  await run("gate", root, "--global");
}, 120_000);

test.each([480, 3600])("budget %i preserves the rigid assembly, allocating beyond the first cheap pass", async (budget) => {
  const root = await prepare(["--triangle-budget", String(budget)]);
  const result = await derivePhaseSeed(root);
  expect(result.status, JSON.stringify(result.tiers)).toBe("seed-passing");
  const { oracle, candidate } = await snapshots(root);
  expect(oracle.triangleCount).toBe(7052);
  expect(candidate.triangleCount).toBe(result.selected!.triangles);
  expect(result.selected!.semanticTriangles).toEqual(Object.values(candidate.components).map((component) => ({
    semanticId: component.id, triangles: component.triangleIndices.length,
  })));
  expect(candidate.triangleCount).toBeLessThanOrEqual(budget);
  expect(candidate.triangleCount).toBeGreaterThan(budget * 0.85);
  expect(candidate.components.attachment!.bounds.max[1]).toBeCloseTo(oracle.components.attachment!.bounds.max[1], 6);
  expect(JSON.parse(await readFile(join(root, result.manifest!), "utf8")).recipe.triangleBudget).toBe(budget);
  await run("gate", root, "--global");
}, 60_000);

test.each(["source", "simplified"])("%s preserves front faces across mixed reflections in one semantic", async (mode) => {
  const scene = new THREE.Group();
  const owner = new THREE.Group();
  owner.userData.semanticId = "primary";
  owner.position.y = 1;
  scene.add(owner);
  const material = new THREE.MeshStandardMaterial({ color: 0x285982 });
  const geometry = new THREE.BoxGeometry(2, 2, 2, 8, 8, 8);
  const regular = new THREE.Mesh(geometry, material);
  regular.position.x = 2;
  const mirror = new THREE.Group();
  mirror.scale.x = -1;
  const restored = new THREE.Mesh(geometry, material);
  restored.position.x = 2;
  restored.scale.x = -1;
  mirror.add(new THREE.Mesh(geometry, material), restored);
  owner.add(regular, mirror);

  const request = mode === "source" ? ["--fidelity", "source"] : ["--triangle-budget", "240"];
  const root = await prepare(request, 1, false, sceneToGlb(scene));
  const result = await derivePhaseSeed(root);
  expect(result.status, JSON.stringify(result.tiers)).toBe("seed-passing");
  const { oracle, candidate, runtime, workspace } = await snapshots(root);
  expect(Object.keys(candidate.components)).toEqual(["primary"]);
  // The source uses a shared indexed box. GLB preparation uses nonindexed triangles.
  expect(snapshotScene(scene).triangleData.positions).toEqual(oracle.triangleData.positions);
  for (const x of [2, -2, 0]) {
    const ray = new THREE.Raycaster(new THREE.Vector3(x + 0.3, 1, 4), new THREE.Vector3(0, 0, -1));
    expect(ray.intersectObject(scene)[0]?.distance).toBeCloseTo(3);
    expect(ray.intersectObject(runtime.root)[0]?.distance, `front-face hit at box x=${x}`).toBeCloseTo(3);
  }
  if (mode === "source") {
    expect(candidate.triangleData.positions).toEqual(oracle.triangleData.positions);
    const index = (runtime.root.getObjectByName("primary") as THREE.Mesh).geometry.index!;
    [index.array[1], index.array[2]] = [index.array[2]!, index.array[1]!];
    const reversed = evaluateLowPolyStyle(oracle, snapshotScene(runtime.root), workspace.styleContract);
    expect(reversed.rows.find(row => row.code === "style.source-geometry.primary")?.passed).toBe(false);
  } else {
    expect(candidate.triangleCount).toBeLessThanOrEqual(240);
    expect(candidate.triangleCount).toBeLessThan(oracle.triangleCount);
  }
}, 30_000);

test("rigid derivation rejects unmapped geometry and source geometry edits", async () => {
  const unmapped = await prepare([], 2, false);
  await expect(derivePhaseSeed(unmapped)).rejects.toThrow(/no semantic owner/);
  const root = await prepare(["--fidelity", "source"], 2);
  await mkdir(join(root, "model", "repairs"), { recursive: true });
  await writeFile(join(root, "model", "repairs", "primary-mass.json"), JSON.stringify({
    schemaVersion: 1, phase: "primary-mass", operations: [{ op: "component-drop", target: "attachment" }],
  }));
  await expect(derivePhaseSeed(root)).rejects.toThrow(/only material repairs/);
});

test("unsafe semantic keys cannot silently erase an enclosed component", async () => {
  const scene = new THREE.Group();
  const material = new THREE.MeshStandardMaterial();
  const shell = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), material);
  const core = new THREE.Mesh(new THREE.BoxGeometry(), material);
  shell.position.y = core.position.y = 1;
  scene.add(shell, core);
  const derive = async (id: string) => {
    const root = await prepare([], 1, false, sceneToGlb(scene), { "node:0": "primary", "node:1": id });
    return derivePhaseSeed(root);
  };
  expect((await derive("inner.part")).selected?.triangles).toBe(24);
  await expect(derive("__proto__")).rejects.toThrow(/reserved semantic.*__proto__/i);
  const stub = new THREE.Group();
  stub.userData.semanticId = "constructor";
  expect(() => snapshotScene(stub)).toThrow(/reserved semantic.*constructor/i);
}, 30_000);

test("the budget ladder tries distinct geometry past an error ceiling without waiving fidelity gates", async () => {
  const mesh = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 9), new THREE.MeshStandardMaterial({ color: 0x285982 }));
  mesh.position.y = 1;
  const root = await prepare(["--triangle-budget", "36"], 1, false, sceneToGlb(mesh));
  const result = await derivePhaseSeed(root);
  expect(result.tiers.find(trial => trial.errorLimit === 0.05)?.triangles).toBe(74);
  expect(result.tiers.find(trial => trial.errorLimit === 0.01)!.triangles).toBeGreaterThan(74);
  const relaxed = result.tiers.find(trial => trial.errorLimit! > 0.05 && trial.triangles <= 36)!;
  expect(relaxed.simplifierError).toBeGreaterThan(0.05);
  expect(relaxed.failingGates?.map(gate => gate.code)).toContain("critical-feature.primary");
  expect(result.status).toBe("seed-diagnostic-overbudget");
  expect(result.selected).toBeUndefined();
  await expectRefusal(["gate", root, "--global"], /diagnostic.*derive/i);
}, 30_000);

test("a relaxed trial can fit a small curved detail while preserving the primary envelope", async () => {
  const scene = new THREE.Group();
  const material = new THREE.MeshStandardMaterial({ color: 0x285982 });
  const base = new THREE.Mesh(new THREE.BoxGeometry(4, 2, 3), material);
  base.position.y = 1;
  const detail = new THREE.Mesh(new THREE.IcosahedronGeometry(0.15, 9), material);
  detail.position.y = 2.15;
  scene.add(base, detail);
  const root = await prepare(["--triangle-budget", "54"], 1, true, sceneToGlb(scene));
  const result = await derivePhaseSeed(root);
  expect(result.status, JSON.stringify(result.tiers)).toBe("seed-passing");
  expect(result.tiers.find(trial => trial.errorLimit === 0.05)!.triangles).toBeGreaterThan(54);
  expect(result.selected!.simplifierError).toBeGreaterThan(0.05);
  expect(result.selected!.triangles).toBeLessThanOrEqual(54);
  const { candidate, oracle } = await snapshots(root);
  expect(candidate.triangleCount).toBe(result.selected!.triangles);
  expect(candidate.components.attachment!.bounds.max).toEqual(oracle.components.attachment!.bounds.max.map(Math.fround));
  await run("gate", root, "--global");
}, 30_000);

test("an infeasible ceiling never returns a passing seed", async () => {
  const root = await prepare(["--triangle-budget", "1"], 2);
  const result = await derivePhaseSeed(root);
  expect(result.status, JSON.stringify(result.tiers)).toBe("seed-diagnostic-overbudget");
  expect(result.selected).toBeUndefined();
  expect(result.tiers.every((tier) => tier.withinComplexityBudget === false)).toBe(true);
  await expectRefusal(["gate", root], /diagnostic.*derive/i);
  await expectRefusal(["gate", root, "--global"], /diagnostic.*derive/i);
  await expectRefusal(["lock", root], /geometry|evidence/i);
  expect((await resumeWorkspace(root)).state.activePhase).toBe("primary-mass");
}, 30_000);

test("a multipart budget pays for each small island once and spends the residual on the dense shell", async () => {
  const scene = new THREE.Group();
  const material = new THREE.MeshStandardMaterial({ color: 0x285982 });
  const body = new THREE.Mesh(new THREE.BoxGeometry(4, 2, 3), material);
  body.name = "body";
  body.position.y = 1;
  const lid = new THREE.Mesh(new THREE.BoxGeometry(3, 0.4, 2, 20, 20, 20), material);
  lid.name = "lid";
  lid.position.y = 2.2;
  for (let i = 0; i < 6; i++) {
    const indicator = new THREE.Mesh(new THREE.BoxGeometry(0.01, 0.01, 0.01), material);
    indicator.name = `indicator-${i}`;
    indicator.position.set(i / 5, 0.25, 0);
    lid.add(indicator);
  }
  scene.add(body, lid);
  const root = await prepare(["--triangle-budget", "110"], 1, true, sceneToGlb(scene));
  const result = await derivePhaseSeed(root);
  expect(result.status, JSON.stringify(result.tiers)).toBe("seed-passing");
  const { oracle, candidate } = await snapshots(root);
  expect(oracle.triangleCount).toBe(4884);
  expect(candidate.triangleCount).toBeLessThanOrEqual(110);
  expect(countConnectedIslands(candidate, "attachment")).toBe(7);
  await run("gate", root, "--global");
}, 30_000);

test("a tight budget keeps 240 repeated islands and respects a lower simplification override", async () => {
  const scene = new THREE.Group();
  const material = new THREE.MeshStandardMaterial({ color: 0x285982 });
  const body = new THREE.Mesh(new THREE.BoxGeometry(16, 2, 16, 24, 24, 24), material);
  body.position.y = 1;
  const details = new THREE.Group();
  const box = new THREE.BoxGeometry(0.8, 0.4, 0.8, 5, 5, 5);
  for (let i = 0; i < 240; i++) {
    const part = new THREE.Mesh(box, material);
    part.position.set(i % 16 - 7.5, 2.2, Math.floor(i / 16) - 7);
    details.add(part);
  }
  scene.add(body, details);
  const root = await prepare(["--triangle-budget", "5600"], 1, true, sceneToGlb(scene));
  function islandBounds(scene: ReturnType<typeof snapshotScene>) {
    const bounds = new Map<number, THREE.Box3>();
    const point = new THREE.Vector3();
    const positions = Float32Array.from(scene.triangleData.positions);
    for (const index of scene.components.attachment!.triangleIndices) {
      for (let vertex = 0; vertex < 3; vertex++) {
        point.fromArray(positions, index * 9 + vertex * 3);
        const key = Math.round(point.z + 7) * 16 + Math.round(point.x + 7.5);
        if (!bounds.has(key)) bounds.set(key, new THREE.Box3());
        bounds.get(key)!.expandByPoint(point);
      }
    }
    return bounds;
  }
  for (const override of [false, true]) {
    if (override) {
      await mkdir(join(root, "model", "repairs"), { recursive: true });
      await writeFile(join(root, "model", "repairs", "primary-mass.json"), JSON.stringify({
        schemaVersion: 1, phase: "primary-mass", operations: [{ op: "simplify-override", target: "attachment", ratio: 0.04 }],
      }));
    }
    const result = await derivePhaseSeed(root);
    expect(result.status, JSON.stringify(result.tiers)).toBe("seed-passing");
    const { oracle, candidate } = await snapshots(root);
    expect(oracle.triangleCount).toBe(78912);
    expect(candidate.triangleCount).toBe(5600);
    expect(countConnectedIslands(candidate, "attachment")).toBe(240);
    expect(islandBounds(candidate)).toEqual(islandBounds(oracle));
    expect(candidate.components.attachment!.triangleIndices.length).toBe(override ? 2880 : 4552);
    expect(candidate.components.primary!.triangleIndices.length).toBe(override ? 2720 : 1048);
    await run("gate", root, "--global");
  }
}, 90_000);

test("tiny off-grid anchors retain Float32 precision through rigid transforms and replacement", async () => {
  const scene = new THREE.Group();
  const material = new THREE.MeshStandardMaterial({ color: 0x285982 });
  const body = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.02, 0.03, 24, 24, 24), material);
  body.position.y = 0.01;
  const size = [0.000104, 0.000104, 0.000104] as const;
  const anchor = new THREE.Mesh(new THREE.BoxGeometry(...size), material);
  anchor.position.set(0.005003, 0.020052, 0);
  scene.add(body, anchor);
  const root = await prepare(["--triangle-budget", "480"], 1, true, sceneToGlb(scene), undefined, ["attachment"]);
  expect((await derivePhaseSeed(root)).status).toBe("seed-passing");
  const { candidate: baseline, oracle } = await snapshots(root);
  const bounds = baseline.components.attachment!.bounds;
  expect(bounds.min).toEqual(oracle.components.attachment!.bounds.min.map(Math.fround));
  expect(bounds.max).toEqual(oracle.components.attachment!.bounds.max.map(Math.fround));
  await mkdir(join(root, "model", "repairs"), { recursive: true });
  const transform = { op: "component-transform", target: "attachment" };
  const repairs = [
    [{ ...transform, scale: [1, 1, 1] }],
    [{ ...transform, scale: [-1, 1, 1] }],
    [{ op: "primitive-replace", target: "attachment", primitive: { kind: "box", size } },
      { ...transform, translate: anchor.position.toArray() }],
  ];
  for (const [index, operations] of repairs.entries()) {
    await writeFile(join(root, "model", "repairs", "primary-mass.json"), JSON.stringify({
      schemaVersion: 1, phase: "primary-mass", operations,
    }));
    const result = await derivePhaseSeed(root);
    expect(result.status, JSON.stringify(result.tiers)).toBe("seed-passing");
    const { candidate } = await snapshots(root);
    expect(candidate.components.attachment!.bounds).toEqual(bounds);
    if (index === 0) expect(candidate.triangleData.positions).toEqual(baseline.triangleData.positions);
    await run("gate", root, "--global");
  }
}, 30_000);

test("a failed replacement cannot lock using earlier passing evidence even when geometry is unchanged", async () => {
  const root = await prepare([], 2);
  expect((await derivePhaseSeed(root)).status).toBe("seed-passing");
  await run("gate", root);
  await mkdir(join(root, "model", "repairs"), { recursive: true });
  const setShading = (flatShading: boolean) => writeFile(join(root, "model", "repairs", "primary-mass.json"), JSON.stringify({
    schemaVersion: 1, phase: "primary-mass", operations: [{ op: "material", target: "primary", flatShading }],
  }));
  await setShading(false);
  expect((await derivePhaseSeed(root)).status).toBe("seed-retained-failing");
  await expectRefusal(["lock", root], /geometry|evidence/i);
  await expectRefusal(["gate", root], /diagnostic.*derive/i);
  await setShading(true);
  expect((await derivePhaseSeed(root)).status).toBe("seed-passing");
  expect((await snapshots(root)).candidate.components.primary!.representation.colors).toEqual([0x285982]);
  await expectRefusal(["lock", root], /geometry|evidence/i);
  await run("gate", root);
  await run("lock", root);
  expect((await resumeWorkspace(root)).state.activePhase).toBe("attachments");
}, 30_000);

test("partial source material repairs compose on the emitted mesh without resetting its palette", async () => {
  const root = await prepare(["--fidelity", "source"], 2);
  const explicit = new THREE.Color(0x385982);
  await mkdir(join(root, "model", "repairs"), { recursive: true });
  await writeFile(join(root, "model", "repairs", "primary-mass.json"), JSON.stringify({
    schemaVersion: 1, phase: "primary-mass", operations: [
      { op: "material", target: "primary", roughness: 0.6 },
      { op: "material", target: "attachment", roughness: 0.3, metalness: 0.7, flatShading: false },
      { op: "material", target: "attachment", color: [explicit.r, explicit.g, explicit.b] },
      { op: "material", target: "attachment", roughness: 0, flatShading: true },
    ],
  }));
  expect((await derivePhaseSeed(root)).status).toBe("seed-passing");
  const { candidate, runtime } = await snapshots(root);
  expect(candidate.components.primary!.representation.colors).toEqual([0x285982]);
  expect(candidate.components.attachment!.representation.colors).toEqual([0x385982]);
  expect((runtime.root.getObjectByName("primary") as THREE.Mesh).material).toMatchObject({ roughness: 0.6 });
  expect((runtime.root.getObjectByName("attachment") as THREE.Mesh).material)
    .toMatchObject({ roughness: 0, metalness: 0.7, flatShading: true });
  await run("gate", root, "--global");
}, 30_000);

const ownedNodes: SeedNode[] = [
  { semanticId: "original", kind: "group", position: [0, 1, 0] },
  { semanticId: "newOwner", kind: "group", position: [1, 0, 0] },
  {
    semanticId: "feature", kind: "mesh", logicalOwner: "original",
    positions: Float32Array.from([2, 1, 0, 2, 2, 0, 2, 1, 1]), indices: Uint32Array.from([0, 1, 2]),
    material: { color: [0.2, 0.4, 0.6] },
  },
];

test.each([
  { name: "identity", scales: [[1, 1, 1]] },
  { name: "single reflection", scales: [[-1, 1, 1]] },
  { name: "two-axis reflection", scales: [[-1, 1, -1]] },
  { name: "three-axis reflection", scales: [[-1, -1, -1]] },
  { name: "repeated reflection", scales: [[-1, 1, 1], [-1, 1, 1]] },
])("baked repair preserves front faces and the input mesh for $name", ({ scales }) => {
  const box = new THREE.BoxGeometry(2, 2, 2);
  const oracle = new THREE.Mesh(box, new THREE.MeshStandardMaterial());
  const seed: SeedNode = {
    semanticId: "primary", kind: "mesh", positions: Float32Array.from(box.getAttribute("position").array),
    indices: Uint32Array.from(box.index!.array),
  };
  for (const scale of scales) oracle.scale.multiply(new THREE.Vector3().fromArray(scale));
  oracle.updateMatrixWorld(true);
  const ray = new THREE.Raycaster(new THREE.Vector3(0.25, 0, 4), new THREE.Vector3(0, 0, -1));
  expect(ray.intersectObject(oracle)[0]?.distance).toBeCloseTo(3);
  const operations = scales.map(scale => ({ op: "component-transform", target: "primary", scale }));
  const replace = (size: number[]) => ({ op: "primitive-replace", target: "primary", primitive: { kind: "box", size } });
  // Primitive replacements convert nonindexed positions to sequential indices.
  for (const repairs of [operations, [replace([2, 2, 2]), ...operations], [replace(oracle.scale.toArray().map(n => 2 * n))]]) {
    const spec = validateRepairSpec({ schemaVersion: 1, phase: "primary-mass", operations: repairs }, "primary-mass");
    const output = buildSeedGroup("primary-mass", applyRepairSpec([seed], spec));
    const runtime = deserializeScene(serializeScene(output));
    runtime.updateMatrixWorld(true);
    expect(ray.intersectObject(runtime)[0]?.distance, JSON.stringify(repairs)).toBeCloseTo(3);
    expect(seed.positions).toEqual(box.getAttribute("position").array);
    expect(seed.indices).toEqual(Uint32Array.from(box.index!.array));
  }
});

function repairRigid(operations: unknown[]) {
  const spec = validateRepairSpec({ schemaVersion: 1, phase: "primary-mass", operations }, "primary-mass");
  return applyRepairSpec(ownedNodes, spec);
}

test.each(["newOwner", null])("a rigid hierarchy repair to %s preserves world geometry through serialization", (parent) => {
  const nodes = repairRigid([{ op: "hierarchy-parent", target: "feature", parent }]);
  const candidate = snapshotScene(deserializeScene(serializeScene(buildSeedGroup("primary-mass", nodes))));
  expect(candidate.components.feature!.bounds.center).toEqual([2, 1.5, 0.5]);
  expect(candidate.components.feature!.parentSemanticId).toBe(parent ?? undefined);
  expect(Array.from(candidate.triangleData.positions)).toEqual(Array.from(ownedNodes[2]!.positions!));
});

test("rigid replacements keep the selected logical owner and cannot create dangling or cyclic links", () => {
  const reparent = { op: "hierarchy-parent", target: "feature", parent: "newOwner" };
  const replace = { op: "primitive-replace", target: "feature", primitive: { kind: "box", size: [1, 1, 1] } };
  const nodes = repairRigid([reparent, replace]);
  expect(nodes[2]).toMatchObject({ logicalOwner: "newOwner", material: ownedNodes[2]!.material });
  expect(() => repairRigid([reparent, { op: "component-drop", target: "newOwner" }])).toThrow(/logical owner/);
  expect(() => repairRigid([
    { op: "hierarchy-parent", target: "newOwner", parent: "original" },
    { op: "hierarchy-parent", target: "original", parent: "newOwner" },
  ])).toThrow(/cycle/);
});

test("the generated rigid module honors a new logical owner and detachment without moving the model", async () => {
  const scene = new THREE.Group();
  const original = new THREE.Group();
  original.name = "original";
  original.position.y = 1;
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 2, 1), new THREE.MeshStandardMaterial());
  mesh.name = "body";
  mesh.position.x = 2;
  original.add(mesh);
  const other = new THREE.Group();
  other.name = "newOwner";
  other.position.x = 1;
  scene.add(original, other);
  const root = await prepare([], 1, false, sceneToGlb(scene), { "node:0": "original", "node:1": "primary", "node:2": "newOwner" });
  await mkdir(join(root, "model", "repairs"), { recursive: true });
  for (const parent of ["newOwner", null]) {
    await writeFile(join(root, "model", "repairs", "primary-mass.json"), JSON.stringify({
      schemaVersion: 1, phase: "primary-mass", operations: [{ op: "hierarchy-parent", target: "primary", parent }],
    }));
    const result = await derivePhaseSeed(root);
    expect(result.status, JSON.stringify(result.tiers)).toBe("seed-passing");
    const { candidate, oracle } = await snapshots(root);
    expect(oracle.components.primary!.parentSemanticId).toBe("original");
    expect(candidate.components.primary!.parentSemanticId).toBe(parent ?? undefined);
    expect(candidate.triangleData.positions).toEqual(oracle.triangleData.positions);
  }
}, 30_000);

test("whole-model selection prefers measured fidelity and honors ceilings", () => {
  const tiers = [
    { tier: "componentwise-aggressive" as const, triangles: 200, score: 91, passed: true },
    { tier: "componentwise-budget" as const, triangles: 1200, score: 97, passed: true },
    { tier: "source-preserve" as const, triangles: 10000, score: 100, passed: true, withinComplexityBudget: false },
  ];
  expect(resolveSeedOutcome(tiers, "fidelity").chosen).toBe(tiers[1]);
  expect(resolveSeedOutcome(tiers).chosen).toBe(tiers[0]);
});

function fixtureBroker() {
  return startBroker({ toolchainOverride: {
    manifest: { schemaVersion: 2, dependencies: [], packageName: "mesh2threejs", packageVersion: "1.0.0", runtimeHash: "r", controlHash: "c", dependencyIdentity: "d", runtimeFiles: {}, controlFiles: {} },
    provenance: { nodeVersion: process.version, platform: process.platform, arch: process.arch, packageRoot: ".", threeRoot: null, threeVersion: null, meshoptimizerRoot: null, meshoptimizerVersion: null, installationRuntimeClosureHash: null },
    toolchainId: "tc-generic-derive", trustedToolchain: true,
  } });
}

test("scene serialization preserves actual material identity, including distinct equal-valued materials", () => {
  const scene = new THREE.Group();
  const material = new THREE.MeshStandardMaterial({ color: 0x285982 });
  const box = new THREE.BoxGeometry();
  scene.add(new THREE.Mesh(box, material), new THREE.Mesh(box, material), new THREE.Mesh(box, material.clone()));
  const serialized = JSON.parse(JSON.stringify(serializeScene(scene))) as ReturnType<typeof serializeScene>;
  expect(snapshotScene(deserializeScene(serialized)).materialCount).toBe(2);
  const legacy = structuredClone(serialized);
  for (const child of legacy.root.children) delete child.materials![0]!.ref;
  expect(snapshotScene(deserializeScene(legacy)).materialCount).toBe(3);
  legacy.root.children[1]!.materials![0]!.ref = -1;
  expect(() => deserializeScene(legacy)).toThrow(/invalid.*material/i);
  serialized.root.children[1]!.materials![0]!.color = 0xff3300;
  expect(() => deserializeScene(serialized)).toThrow(/conflicting.*material/i);
});

test("in-process and packaged child scenes preserve only straight unbeveled extrusion faceting", async () => {
  const stage = await mkdtemp(join(tmpdir(), "mesh2threejs-facets-"));
  const entryPath = join(stage, "candidate.mjs");
  await writeFile(entryPath, `
    import * as THREE from "three";
    export function createCandidate() {
      const group = new THREE.Group();
      for (const id of ["straight", "curved", "hole", "beveled", "segmented"]) {
        const shape = new THREE.Shape();
        shape.moveTo(0, 0);
        shape.lineTo(2, 0);
        if (id === "curved") shape.absarc(2, 1, 1, -Math.PI / 2, Math.PI / 2, false);
        else shape.lineTo(2, 2);
        shape.lineTo(0, 2);
        shape.closePath();
        if (id === "hole") {
          const hole = new THREE.Path();
          hole.absarc(1, 1, 0.4, 0, 2 * Math.PI, true);
          shape.holes.push(hole);
        }
        const options = { curveSegments: id === "segmented" ? 8 : 1, bevelEnabled: id === "beveled", extra: "irrelevant-options", linearExtrusion: true };
        const mesh = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, options), new THREE.MeshStandardMaterial());
        mesh.userData.semanticId = id;
        group.add(mesh);
      }
      return group;
    }
  `);
  for (const backend of [developmentInProcessBackend(), trustedDerivedBackend()]) {
    const result = await executeCandidate({ entryPath, poses: [{}] }, { backend });
    expect(result.deterministic).toBe(true);
    const data = result.samples[0]!.serialization;
    const components = snapshotScene(deserializeScene(data)).components;
    expect(components.straight!.representation.flatOrFaceted, backend.name).toBe(true);
    expect(components.segmented!.representation.segmentCounts).toEqual([8]);
    for (const id of ["curved", "hole", "beveled"]) {
      expect(components[id]!.representation.flatOrFaceted, id).toBe(false);
    }
    expect(JSON.stringify(data)).not.toContain("irrelevant-options");
  }
}, 30_000);

test("trusted source reuses a repeated material across 33 mapped parts without changing the material ceiling", async () => {
  const scene = new THREE.Group();
  const material = new THREE.MeshStandardMaterial({ color: 0x285982 });
  const box = new THREE.BoxGeometry();
  const semanticMap: Record<string, string> = {};
  for (let i = 0; i < 33; i++) {
    const part = new THREE.Mesh(box, material);
    part.name = `box-${i}`;
    part.position.set(i % 6, Math.floor(i / 6) + 0.5, 0);
    scene.add(part);
    semanticMap[`node:${i}`] = i === 0 ? "primary" : part.name;
  }
  const root = join(await mkdtemp(join(tmpdir(), "mesh2threejs-generic-derive-")), "workspace");
  const fixture = join(root, ".mesh2threejs", "tmp", "boxes.glb");
  await mkdir(join(root, ".mesh2threejs", "tmp"), { recursive: true });
  await writeFile(fixture, sceneToGlb(scene));
  const broker = await fixtureBroker();
  try {
    const admin = new BrokerClient({ url: broker.url, token: broker.adminToken });
    const builder = new BrokerClient({ url: broker.url, token: broker.builderToken });
    const { runId } = await admin.createWorkspaceRun({ workspaceRoot: root, goal: "Reconstruct rigid boxes", oraclePath: fixture, fidelity: "source" });
    await builder.onboardOracle(runId, { ...onboarding(false), semanticMap });
    expect((await builder.register(runId, registrationConfig)).passed).toBe(true);
    await builder.lock(runId);
    const result = await builder.derive(runId);
    expect(result.status, JSON.stringify(result.tiers)).toBe("seed-passing");
    expect(result.selected).toMatchObject({ triangles: 396 });
    for (const phase of ["primary-mass", "attachments", "identity-features"]) {
      expect((await builder.gate(runId)).passed).toBe(true);
      await builder.lock(runId, phase);
    }
    const gate = await builder.gate(runId);
    expect(gate.passed).toBe(true);
    expect(gate.evaluatorRows).toContainEqual(expect.objectContaining({ code: "style.complexity.materials", candidateValue: 1 }));
  } finally {
    await broker.close();
  }
}, 90_000);

test("trusted extra anchors affect allocation alongside the primary and diagnostic outputs cannot lock", async () => {
  const broker = await fixtureBroker();
  try {
    const admin = new BrokerClient({ url: broker.url, token: broker.adminToken });
    const builder = new BrokerClient({ url: broker.url, token: broker.builderToken });
    const derive = async (triangleBudget: number, criticalSemantics?: string[]) => {
      const root = join(await mkdtemp(join(tmpdir(), "mesh2threejs-generic-derive-")), "workspace");
      const fixture = join(root, ".mesh2threejs", "tmp", "housing.glb");
      await mkdir(join(root, ".mesh2threejs", "tmp"), { recursive: true });
      await writeFile(fixture, housing(24));
      const { runId } = await admin.createWorkspaceRun({
        workspaceRoot: root, goal: "Reconstruct a rigid housing", oraclePath: fixture, triangleBudget,
        ...(criticalSemantics ? { criticalSemantics } : {}),
      });
      await builder.onboardOracle(runId, onboarding(true));
      expect((await builder.register(runId, registrationConfig)).passed).toBe(true);
      await builder.lock(runId);
      return { runId, result: await builder.derive(runId) };
    };
    const ordinary = await derive(480);
    const anchored = await derive(480, ["attachment"]);
    const attachmentCount = (result: Record<string, unknown>) => {
      expect(result.status, JSON.stringify(result.tiers)).toBe("seed-passing");
      const selected = result.selected as { triangles: number; semanticTriangles: Array<{ semanticId: string; triangles: number }> };
      expect(selected.triangles).toBe(480);
      expect(selected.semanticTriangles.reduce((sum, part) => sum + part.triangles, 0)).toBe(selected.triangles);
      return selected.semanticTriangles.find((item) => item.semanticId === "attachment")!.triangles;
    };
    const before = attachmentCount(ordinary.result);
    const after = attachmentCount(anchored.result);
    // The primary already has priority through the profile. Declaring the attachment
    // gives it the same priority within the same 480-triangle envelope.
    const previous = (ordinary.result.tiers as DeriveTierResult[])
      .find(trial => trial.errorLimit === 0.05)!;
    expect(previous.semanticTriangles).toEqual([{ semanticId: "primary", triangles: 418 }, { semanticId: "attachment", triangles: 62 }]);
    expect((ordinary.result.selected as DeriveTierResult).simplifierError).toBeLessThan(previous.simplifierError!);
    expect({ before, after }).toEqual({ before: 74, after: 88 });
    expect(after).toBeGreaterThan(before);
    const infeasible = await derive(1);
    expect(infeasible.result.status).toBe("seed-diagnostic-overbudget");
    await expect(builder.gate(infeasible.runId)).rejects.toThrow(/diagnostic.*derive/i);
    await expect(builder.lock(infeasible.runId)).rejects.toThrow(/geometry|evidence/i);
  } finally {
    await broker.close();
  }
}, 90_000);

test("trusted rigid simplification keeps the extrema of a curved primary and invalidates the seed on reopen", async () => {
  const root = join(await mkdtemp(join(tmpdir(), "mesh2threejs-generic-derive-")), "workspace");
  const fixture = join(root, ".mesh2threejs", "tmp", "curved.glb");
  await mkdir(join(root, ".mesh2threejs", "tmp"), { recursive: true });
  const body = new THREE.Mesh(new THREE.SphereGeometry(1, 96, 48), new THREE.MeshStandardMaterial({ color: 0xc05020 }));
  body.name = "shell";
  body.position.y = 1;
  await writeFile(fixture, sceneToGlb(body));
  const broker = await fixtureBroker();
  try {
    const admin = new BrokerClient({ url: broker.url, token: broker.adminToken });
    const builder = new BrokerClient({ url: broker.url, token: broker.builderToken });
    const { runId } = await admin.createWorkspaceRun({ workspaceRoot: root, goal: "Reconstruct a rigid shell", oraclePath: fixture, triangleBudget: 480 });
    await builder.onboardOracle(runId, onboarding(false));
    const registration = await builder.register(runId, registrationConfig);
    expect(registration.passed).toBe(true);
    await builder.lock(runId);
    const result = await builder.derive(runId);
    expect(result.status, JSON.stringify(result.tiers)).toBe("seed-passing");
    expect((result.selected as { triangles: number }).triangles).toBeLessThanOrEqual(480);
    for (const phase of ["primary-mass", "attachments", "identity-features", "style-complexity"]) {
      expect((await builder.gate(runId)).passed).toBe(true);
      await builder.lock(runId, phase);
    }
    const state = (await builder.readRun(runId)).record.embedded.state;
    expect(Object.keys(state.derivedBindings)).toEqual(["model/.generated/primary-mass.mjs"]);
    await builder.reopen(runId, "primary-mass", "Revisit the rigid assembly");
    expect((await builder.readRun(runId)).record.embedded.state.derivedBindings).toEqual({});
  } finally {
    await broker.close();
  }
}, 90_000);
