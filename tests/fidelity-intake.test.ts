import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BoxGeometry, Group, type Mesh } from "three";
import { expect, test } from "vitest";
import { BrokerClient } from "../src/broker/client.js";
import { startBroker } from "../src/broker/server.js";
import { runCli } from "../src/cli.js";
import { snapshotScene } from "../src/core/geometry.js";
import { evaluateCandidate } from "../src/core/orchestration.js";
import { validateProjectManifest } from "../src/core/schema.js";
import { initializeWorkspace, resumeWorkspace } from "../src/core/workspace.js";
import { evaluateLowPolyStyle, lowPolyFaithful } from "../src/styles/low-poly.js";
import { createGenericFixture } from "./helpers/scenes.js";
import { sceneToGlb } from "./helpers/tank-fixtures.js";

const goal = "Reconstruct this rigid generic display model";
const base = { goal, id: "fixture", profile: "generic" } as const;

async function fixture() {
  const parent = await mkdtemp(join(tmpdir(), "mesh2threejs-intake-"));
  const root = join(parent, "workspace");
  const oracle = join(parent, "model.glb");
  await writeFile(oracle, sceneToGlb(createGenericFixture()));
  return { parent, root, oracle };
}

async function cli(...args: string[]) {
  const output: string[] = [];
  const code = await runCli(args, { stdout: (text) => output.push(text), stderr: (text) => output.push(text) });
  return { code, output: output.join("\n") };
}

function init(root: string, oracle: string, ...args: string[]) {
  return cli("init", root, "--profile", "generic", "--id", base.id, "--goal", goal, "--oracle", oracle, ...args);
}

const mappedFixture = {
  id: "fixture", source: "fixture", author: "fixture", license: "MIT", redistribution: "allowed",
  coordinateFrame: "right-handed", upAxis: "+y", forwardAxis: "+z", grounding: "min-y=-1", scale: 1,
  semanticMap: { "node:0": "primary", "node:1": "attachment", "node:2": "handle" }, articulationMap: {},
  normalization: { translation: [0, 0, 0], rotationEuler: [0, 0, 0], scale: 1 },
  authoritativeDimensions: null, dimensionSources: [],
};
const registration = { forwardAxis: "+z", upAxis: "+y", expectedScale: 1, groundY: -1, tolerance: 1e-6, requiredSemantics: [], requiredPivots: [] };

test("CLI can inspect an over-budget seed without granting gate evidence", async () => {
  const { root, oracle } = await fixture();
  expect((await init(root, oracle, "--triangle-budget", "1", "--critical-semantics", "handle,attachment")).code).toBe(0);
  const workspace = await resumeWorkspace(root);
  expect(workspace.subjectContract).toEqual({ criticalSemantics: ["handle", "attachment"] });
  expect(workspace.project.criticalSemantics).toEqual(workspace.subjectContract!.criticalSemantics);
  const scratch = join(root, ".mesh2threejs", "tmp");
  await mkdir(scratch, { recursive: true });
  const config = join(scratch, "fixture.json");
  await writeFile(config, JSON.stringify({ ...mappedFixture, semanticMap: { ...mappedFixture.semanticMap, "node:2": "other" } }));
  expect((await cli("onboard", root, "--config", config)).code).toBe(0);
  await writeFile(config, JSON.stringify(registration));
  const missing = await cli("register", root, "--config", config);
  expect(missing.code).toBe(4);
  expect(JSON.parse(missing.output).missingCriticalSemantics).toEqual(["handle"]);
  await writeFile(config, JSON.stringify({ semanticMap: mappedFixture.semanticMap, reason: "Map the handle" }));
  expect((await cli("repair-oracle", root, "--config", config)).code).toBe(0);
  await writeFile(config, JSON.stringify(registration));
  expect((await cli("register", root, "--config", config)).code).toBe(0);
  expect((await cli("lock", root)).code).toBe(0);
  const derived = await cli("derive", root);
  expect(derived.code, derived.output).toBe(4);
  const seed = JSON.parse(derived.output);
  expect(seed).toMatchObject({ status: "seed-diagnostic-overbudget", reasonCode: "derive.over-budget-fallback" });
  expect(seed.workorders[0]).toMatchObject({ phase: "primary-mass", errorKind: "derive.over-budget-fallback" });
  expect(JSON.parse((await cli("workorders", root)).output)).toMatchObject({ source: "derive", workorders: seed.workorders });
  const before = (await resumeWorkspace(root)).state;
  const quick = await cli("render", root, "--quick");
  expect(quick.code, quick.output).toBe(0);
  expect(JSON.parse(quick.output).boards).toHaveLength(4);
  expect(JSON.parse(quick.output).views).toEqual(["side", "front", "plan", "perspective"]);
  expect((await resumeWorkspace(root)).state).toEqual(before);
  expect((await cli("gate", root)).output).toMatch(/diagnostic/);
  expect((await cli("lock", root)).code).not.toBe(0);
  await writeFile(workspace.resolved.model, "// unauthorized replacement");
  expect((await cli("render", root, "--quick")).output).toMatch(/lineage violation/);
}, 30_000);

test("an independent build counts the complete assembly against the requested budget on resume", async () => {
  const { root, oracle } = await fixture();
  expect((await init(root, oracle, "--authorship", "independent", "--triangle-budget", "23")).code).toBe(0);
  const workspace = await resumeWorkspace(root);
  expect(workspace.project.triangleBudget).toBe(23);
  expect(workspace.styleContract.complexity).toMatchObject({ triangleMax: 23, triangleTarget: 23 });
  const scene = createGenericFixture({ includeCritical: false });
  const report = evaluateCandidate({ oracle: scene, candidate: scene, profile: "generic", style: workspace.styleContract });
  expect(report.style.rows.find(row => row.code === "style.complexity.triangles")).toMatchObject({ passed: false, candidateValue: 24 });
  expect(report.contractGates.rows.find(row => row.code === "style.complexity")?.passed).toBe(false);
  await writeFile(workspace.layout.project, JSON.stringify({ ...workspace.project, triangleBudget: 24 }));
  await expect(resumeWorkspace(root)).rejects.toThrow(/configuration differs/);
});

test("a request cannot relax the style ceiling and reports the effective maximum", async () => {
  const { root, oracle } = await fixture();
  const result = await init(root, oracle, "--triangle-budget", "100000");
  expect(result.code).toBe(0);
  expect(JSON.parse(result.output)).toMatchObject({ project: { triangleBudget: 100000 }, effectiveTriangleMax: 75000 });
  expect((await resumeWorkspace(root)).styleContract.complexity.triangleMax).toBe(75000);
});

test("invalid requests cannot silently fall back to automatic simplification", async () => {
  const { root, oracle } = await fixture();
  for (const args of [
    ["--triangle-budget", "0"], ["--triangle-budget", "-1"], ["--triangle-budget", "4.7"],
    ["--triangle-budget", "9007199254740992"], ["--triangle-budget", "32", "--triangle-budget", "42"],
    ["--fidelity", "rough"], ["--fidelity", "source", "--triangle-budget", "32"],
    ["--fidelity", "source", "--authorship", "independent"], ["--fidelity", "source", "--style", "low-poly-faithful"],
    ["--style", "source-faithful"],
    ["--critical-semantics", "handle,handle"], ["--critical-semantics", "handle,"],
    ["--critical-semantics", "handle", "--critical-semantics", "base"],
    ["--critical-semantics", "constructor"], ["--critical-semantics", "../handle"],
    ["--critical-semantics", "handle", "--authorship", "independent"],
    ["--critical-semantics", "handle", "--subject-contract", "contract.json"],
  ]) {
    expect((await init(root, oracle, ...args)).code, args.join(" ")).toBe(2);
  }
  await expect(initializeWorkspace(root, { ...base, fidelity: "source" })).rejects.toThrow(/oracle/);
  expect((await cli("derive", root, "--critical-semantics", "handle")).output).toMatch(/must be bound at init/);
  await expect(initializeWorkspace(root, { ...base, oracle, fidelity: "source", profile: "tank" })).rejects.toThrow(/generic/);
  await expect(initializeWorkspace(root, { ...base, oracle, fidelity: "source", constructionMode: "stylized-authored" })).rejects.toThrow(/derived/);
});

test("source fidelity preserves every ordered triangle per semantic even above the low-poly ceiling", async () => {
  const { root, oracle } = await fixture();
  expect((await init(root, oracle, "--fidelity", "source")).code).toBe(0);
  const workspace = await resumeWorkspace(root);
  expect(workspace.project).toMatchObject({ fidelity: "source", style: "source-faithful" });
  expect(validateProjectManifest(workspace.project).valid).toBe(true);
  for (const changes of [{ triangleBudget: 12 }, { profile: "tank" }, { authorshipMode: "independent" }, { style: "low-poly-faithful" }]) {
    expect(validateProjectManifest({ ...workspace.project, ...changes }).valid).toBe(false);
  }
  const scene = createGenericFixture({ includeCritical: false });
  (scene.getObjectByName("primary") as Mesh).geometry = new BoxGeometry(4, 2, 3, 80, 80, 80);
  const prepared = snapshotScene(scene);
  expect(prepared.triangleCount).toBe(76812);
  expect(evaluateLowPolyStyle(prepared, prepared, lowPolyFaithful).passed).toBe(false);
  scene.children.reverse();
  const candidate = snapshotScene(scene);
  expect(evaluateLowPolyStyle(prepared, candidate, workspace.styleContract).passed).toBe(true);
  // A changed coordinate keeps the same stored bounds, face count and semantics.
  candidate.triangleData.positions[0] = candidate.triangleData.positions[0]! + 0.00001;
  const changed = evaluateLowPolyStyle(prepared, candidate, workspace.styleContract);
  expect(changed.passed).toBe(false);
  expect(changed.rows.find(row => !row.passed)).toMatchObject({ component: "attachment", severity: "critical" });
  const simplified = evaluateLowPolyStyle(prepared, snapshotScene(createGenericFixture({ includeCritical: false })), workspace.styleContract);
  expect(simplified.passed).toBe(false);
  expect(simplified.rows.find(row => row.code === "style.complexity.triangles")).toMatchObject({ passed: false, oracleValue: 76812, candidateValue: 24 });
});

function intakeBroker() {
  return startBroker({ toolchainOverride: {
    manifest: { schemaVersion: 2, dependencies: [], packageName: "mesh2threejs", packageVersion: "1.0.0", runtimeHash: "r", controlHash: "c", dependencyIdentity: "d", runtimeFiles: {}, controlFiles: {} },
    provenance: { nodeVersion: process.version, platform: process.platform, arch: process.arch, packageRoot: ".", threeRoot: null, threeVersion: null, meshoptimizerRoot: null, meshoptimizerVersion: null, installationRuntimeClosureHash: null },
    toolchainId: "tc-intake", trustedToolchain: true,
  } });
}

test("trusted intake binds the user's request and refuses malformed limits and drift", async () => {
  const { root, oracle, parent } = await fixture();
  const broker = await intakeBroker();
  try {
    const admin = new BrokerClient({ url: broker.url, token: broker.adminToken });
    const input = { workspaceRoot: root, oraclePath: oracle, goal };
    await expect(admin.createWorkspaceRun({ ...input, triangleBudget: 0 })).rejects.toThrow(/triangleBudget/);
    await expect(admin.createWorkspaceRun({ ...input, triangleBudget: 24, fidelity: "source" })).rejects.toThrow(/mutually exclusive/);
    await expect(admin.createWorkspaceRun({ ...input, goal: "synthetic tank", fidelity: "source" })).rejects.toThrow(/generic/);
    const { runId, effectiveTriangleMax } = await admin.createWorkspaceRun({ ...input, triangleBudget: 5600 });
    expect(effectiveTriangleMax).toBe(5600);
    const { record } = await admin.readRun(runId);
    expect(record.policy.triangleBudget).toBe(5600);
    expect(record.policyDecisions).toContainEqual(expect.objectContaining({ field: "triangleBudget", source: "user-policy", value: 5600 }));
    const workspace = await resumeWorkspace(root);
    await writeFile(workspace.layout.project, JSON.stringify({ ...workspace.project, triangleBudget: 5700 }));
    await expect(admin.gate(runId)).rejects.toThrow(/configuration differs|POLICY_INPUT_DRIFT/);
    const source = await admin.createWorkspaceRun({ ...input, workspaceRoot: join(parent, "full"), fidelity: "source" });
    const full = (await admin.readRun(source.runId)).record;
    expect(full.policy).toMatchObject({ profile: "generic", fidelity: "source", style: "source-faithful" });
    expect(full.policyDecisions).toContainEqual(expect.objectContaining({ field: "fidelity", source: "user-policy", value: "source" }));
    const builder = new BrokerClient({ url: broker.url, token: broker.builderToken });
    const draft = await initializeWorkspace(join(parent, "draft"), { ...base, oracle, fidelity: "source" });
    await expect(builder.beginRun(draft.root)).rejects.toThrow(/non-default policy/);
  } finally {
    await broker.close();
  }
});

test("trusted generic anchors require safe distinct IDs and a compatible mode", async () => {
  const { root, oracle } = await fixture();
  const broker = await intakeBroker();
  try {
    const admin = new BrokerClient({ url: broker.url, token: broker.adminToken });
    const input = { workspaceRoot: root, oraclePath: oracle, goal, criticalSemantics: ["handle"] };
    for (const criticalSemantics of [[], ["handle", "handle"], ["../handle"], ["constructor"], ["__proto__"], [""]]) {
      await expect(admin.createWorkspaceRun({ ...input, criticalSemantics })).rejects.toThrow(/criticalSemantics/);
    }
    await expect(admin.createWorkspaceRun({ ...input, goal: "synthetic tank" })).rejects.toThrow(/generic/);
    await expect(admin.createWorkspaceRun({ ...input, constructionMode: "stylized-authored" })).rejects.toThrow(/derived/);
  } finally {
    await broker.close();
  }
});

test("registration checks the nearest mapped owner, never a colliding mesh display name", async () => {
  const { root, oracle } = await fixture();
  const scene = createGenericFixture({ includeCritical: false });
  const part = scene.getObjectByName("attachment")!;
  part.name = "handle";
  const group = new Group();
  group.add(part);
  const empty = new Group();
  empty.position.x = 100;
  scene.add(group, empty);
  await writeFile(oracle, sceneToGlb(scene));
  const broker = await intakeBroker();
  try {
    const admin = new BrokerClient({ url: broker.url, token: broker.adminToken });
    const builder = new BrokerClient({ url: broker.url, token: broker.builderToken });
    const { runId } = await admin.createWorkspaceRun({ workspaceRoot: root, oraclePath: oracle, goal, criticalSemantics: ["handle"] });
    await builder.onboardOracle(runId, {
      id: "fixture", source: "fixture", author: "fixture", license: "MIT", redistribution: "allowed",
      coordinateFrame: "right-handed", upAxis: "+y", forwardAxis: "+z", grounding: "min-y=-1", scale: 1,
      semanticMap: { "node:0": "primary", "node:3": "handle" }, articulationMap: {},
      normalization: { translation: [0, 0, 0], rotationEuler: [0, 0, 0], scale: 1 },
      authoritativeDimensions: null, dimensionSources: [],
    });
    const expectation = { forwardAxis: "+z", upAxis: "+y", expectedScale: 1, groundY: -1, tolerance: 1e-6, requiredSemantics: [], requiredPivots: [] };
    const missing = { passed: false, missingCriticalSemantics: ["handle"] };
    expect(await builder.register(runId, expectation)).toMatchObject(missing);
    const mappedGroup = { "node:0": "primary", "node:1": "handle" };
    await builder.repairOracle(runId, { semanticMap: { ...mappedGroup, "node:2": "other" }, reason: "Map the mesh separately" });
    expect(await builder.register(runId, expectation)).toMatchObject(missing);
    await builder.repairOracle(runId, { semanticMap: mappedGroup, reason: "The group owns the mesh" });
    expect((await builder.register(runId, expectation)).passed).toBe(true);
  } finally {
    await broker.close();
  }
});

test("broker retains useful budget diagnostics separately from gate evidence", async () => {
  const { root, oracle } = await fixture();
  const broker = await intakeBroker();
  try {
    const admin = new BrokerClient({ url: broker.url, token: broker.adminToken });
    const builder = new BrokerClient({ url: broker.url, token: broker.builderToken });
    const { runId } = await admin.createWorkspaceRun({ workspaceRoot: root, oraclePath: oracle, goal, criticalSemantics: ["handle"], triangleBudget: 1 });
    await builder.onboardOracle(runId, mappedFixture);
    expect((await builder.register(runId, registration)).passed).toBe(true);
    await builder.lock(runId);
    const derived = await builder.derive(runId);
    expect(derived).toMatchObject({ status: "seed-diagnostic-overbudget", reasonCode: "derive.over-budget-fallback" });
    expect(derived.workorders).toContainEqual(expect.objectContaining({ phase: "primary-mass", errorKind: "derive.over-budget-fallback" }));
    expect((await builder.renderQuick(runId)).boards).toHaveLength(4);
    await expect(builder.gate(runId)).rejects.toThrow(/diagnostic/);
    expect(await builder.workorders(runId)).toMatchObject({ source: "derive", workorders: derived.workorders, latestGate: null });
    await expect(builder.lock(runId)).rejects.toThrow(/geometry|evidence/);
    expect((await cli("render", root, "--quick")).output).toMatch(/bound to trusted run/);
    const state = (await builder.readRun(runId)).record.embedded.state;
    expect(Object.values(state.evidence).map((item) => item.kind)).toEqual(["registration"]);
  } finally {
    await broker.close();
  }
}, 30_000);

test("trusted anchor mapping is additive, bound and checked by the actual gate", async () => {
  const { root, oracle } = await fixture();
  const broker = await intakeBroker();
  try {
    const admin = new BrokerClient({ url: broker.url, token: broker.adminToken });
    const builder = new BrokerClient({ url: broker.url, token: broker.builderToken });
    const { runId } = await admin.createWorkspaceRun({ workspaceRoot: root, oraclePath: oracle, goal, criticalSemantics: ["handle"], triangleBudget: 56 });
    const { record } = await builder.readRun(runId);
    expect(record.policy.criticalSemantics).toEqual(["handle"]);
    expect(record.policyDecisions).toContainEqual(expect.objectContaining({ field: "criticalSemantics", source: "user-policy", value: ["handle"] }));
    const workspace = await resumeWorkspace(root);
    expect(workspace.subjectContract).toEqual({ criticalSemantics: ["handle"] });
    expect(workspace.state.subjectContractHash).toMatch(/^[0-9a-f]{64}$/);
    expect(record.policy.subjectContractHash).toBe(workspace.state.subjectContractHash);
    const onboard = { ...mappedFixture, semanticMap: { ...mappedFixture.semanticMap, "node:2": "other" } };
    await builder.onboardOracle(runId, onboard);
    expect(await builder.register(runId, registration)).toMatchObject({ passed: false, missingCriticalSemantics: ["handle"] });
    const mapped = { ...onboard, semanticMap: { ...onboard.semanticMap, "node:2": "handle" } };
    await expect(builder.onboardOracle(runId, { ...mapped, assemblyExclusions: [{ nodeId: "node:2", kind: "microdetail", reason: "omission attempt" }] })).rejects.toThrow(/required semantic/);
    await builder.repairOracle(runId, { semanticMap: mapped.semanticMap, reason: "Node 2 owns the requested handle" });
    expect((await builder.register(runId, registration)).passed).toBe(true);
    await builder.lock(runId);
    expect((await builder.derive(runId)).status).toBe("seed-passing");
    const passing = await builder.gate(runId);
    expect(passing.passed).toBe(true);
    expect(await builder.workorders(runId)).toMatchObject({ source: "gate", latestGate: { passed: true, score: passing.score } });
    const measured = (await builder.readRun(runId)).record;
    expect(measured.candidateHash).toMatch(/^[0-9a-f]{64}$/);
    expect(measured.review.candidateHash).toBe(measured.candidateHash);
    expect((await builder.derive(runId)).status).toBe("seed-passing");
    expect((await builder.readRun(runId)).record.candidateHash).toBe(measured.candidateHash);
    const repairs = join(root, "model", "repairs");
    await mkdir(repairs, { recursive: true });
    const moveHandle = (x: number) => writeFile(join(repairs, "primary-mass.json"), JSON.stringify({
      schemaVersion: 1, phase: "primary-mass", operations: [{ op: "component-transform", target: "handle", translate: [x, 0, 0] }],
    }));
    await moveHandle(0.035);
    const shifted = await builder.derive(runId);
    expect(shifted.status).not.toBe("seed-passing");
    expect(shifted.workorders).toContainEqual(expect.objectContaining({ phase: "primary-mass", errorKind: "critical-feature.handle" }));
    expect(await builder.workorders(runId)).toMatchObject({ source: "derive", workorders: shifted.workorders, latestGate: null });
    const invalid = (await builder.readRun(runId)).record;
    expect(invalid).toMatchObject({
      candidateHash: null, candidateExecution: null, review: { candidateHash: null }, finalReplay: null,
      embedded: { state: { candidateHash: null, evaluationIdentity: null, evaluationIdentityHash: null } },
    });
    expect(invalid.embedded.state.locks).toEqual(measured.embedded.state.locks);
    for (const evidence of Object.values(measured.embedded.state.evidence)) {
      expect(invalid.embedded.state.evidence[evidence.id]).toEqual(evidence.kind === "registration" ? evidence : { ...evidence, valid: false });
    }
    expect((await resumeWorkspace(root)).state.candidateHash).toBeNull();
    await expect(builder.gate(runId)).rejects.toThrow(/diagnostic/);
    await expect(builder.lock(runId)).rejects.toThrow(/geometry|evidence/);
    expect(shifted.tiers).toEqual(expect.arrayContaining([expect.objectContaining({
      failingGates: expect.arrayContaining([expect.objectContaining({ code: "critical-feature.handle" })]),
    })]));
    await moveHandle(0);
    await expect(builder.workorders(runId)).rejects.toThrow(/stale/);
    expect((await builder.derive(runId)).status).toBe("seed-passing");
    expect(await builder.workorders(runId)).toMatchObject({ workorders: [], latestGate: null });
    for (const phase of ["primary-mass", "attachments"]) {
      expect((await builder.gate(runId)).passed).toBe(true);
      await builder.lock(runId, phase);
    }
    const identity = await builder.gate(runId);
    expect(identity.evaluatorRows).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "critical-feature.primary", passed: true }),
      expect.objectContaining({ code: "critical-feature.handle", passed: true }),
    ]));
    await builder.lock(runId, "identity-features");
    expect((await builder.gate(runId)).passed).toBe(true);
    await builder.lock(runId, "style-complexity");
    await builder.reviewReady(runId);
    const reviewed = (await builder.readRun(runId)).record;
    expect(reviewed.review.packetHash).toBeTruthy();
    expect(reviewed.review.scene).toBeTruthy();
    expect(reviewed.review.captures.length).toBeGreaterThan(0);
    expect(reviewed.review.replayHash).toBe(reviewed.finalReplay!.replayHash);
    await builder.reopen(runId, "primary-mass", "Adjust the mapped handle");
    const cleared = {
      status: "active", finalReplay: null,
      review: { packetHash: null, packetFile: null, scene: null, captures: [], replayHash: null, humanApproval: null, evaluationIdentityHash: null },
    };
    const reopened = (await builder.readRun(runId)).record;
    expect(reopened).toMatchObject(cleared);
    expect(reopened).toMatchObject({ candidateHash: null, review: { candidateHash: null }, embedded: { state: { candidateHash: null } } });
    await moveHandle(0.001);
    expect((await builder.derive(runId)).status).toBe("seed-passing");
    expect((await builder.readRun(runId)).record).toMatchObject(cleared);
    const repaired = await builder.gate(runId);
    expect(repaired.passed).toBe(true);
    expect(repaired.candidateHash).not.toBe(reviewed.candidateHash);
    const gated = (await builder.readRun(runId)).record;
    expect(gated).toMatchObject(cleared);
    expect(gated.candidateHash).toBe(repaired.candidateHash);
    expect(gated.review.candidateHash).toBe(gated.embedded.state.candidateHash);
    await writeFile(workspace.layout.project, JSON.stringify({ ...workspace.project, criticalSemantics: ["other"] }));
    await expect(builder.gate(runId)).rejects.toThrow(/configuration differs|contract differs|POLICY_INPUT_DRIFT/);
  } finally {
    await broker.close();
  }
}, 60_000);
