import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PNG } from "pngjs";
import * as THREE from "three";
import { describe, expect, test } from "vitest";
import { deriveCanonicalFrame, evaluateCandidateFromSamples, evaluateTankProfile, measureBounds, rasterizeCapture, snapshotScene, standardRenderProfile } from "../src/index.js";
import { createGhostOverlayBoard } from "../src/core/author-compare.js";
import { createComparisonDepth, overlapBoard } from "../src/core/overlap.js";
import { createGenericFixture, createTankFixture, semanticMesh } from "./helpers/scenes.js";

const evaluate = (oracle: THREE.Group, root: THREE.Group, phase?: string) =>
  evaluateCandidateFromSamples({ oracle, candidateSamples: [{ pose: {}, root }], profile: "generic", ...(phase ? { phase } : {}) });

describe("critical visual geometry", () => {
  test("local overlap catches a same-bounds substitution hidden by all three whole-object silhouettes", async () => {
    const oracle = createGenericFixture();
    const candidate = createGenericFixture();
    const control = await evaluate(oracle, candidate);
    expect(control.passed).toBe(true);
    expect(control.deterministic.rows.find((row) => row.code === "critical-feature.identity-fitting")?.candidateValue).toBe(1);
    (candidate.getObjectByName("identity-fitting") as THREE.Mesh).geometry = new THREE.BoxGeometry(0.7, 1, 0.7);
    const report = await evaluate(oracle, candidate);
    expect(report.deterministic.rows.filter((row) => row.code.startsWith("silhouette.")).map((row) => row.score)).toEqual([100, 100, 100]);
    expect(report.passed).toBe(false);
    expect(report.contractGates.passed).toBe(false);
    const row = report.deterministic.rows.find((item) => item.code === "critical-feature.identity-fitting")!;
    expect(row).toMatchObject({ phase: "identity-features", passed: false, view: "plan", viewsEvaluated: ["side", "front", "plan"] });
    expect(row.candidateValue).toBeCloseTo(0.707, 1);
    expect(row.message).toMatch(/missing .*excess/);
    const early = await evaluate(oracle, candidate, "primary-mass");
    expect(early.passed).toBe(true);
    expect(early.deterministic.rows.some((item) => item.code.startsWith("critical-feature."))).toBe(false);
    const identity = await evaluate(oracle, candidate, "identity-features");
    expect(identity.phaseGates["identity-features"]?.passed).toBe(false);
    expect(identity.phaseGates["identity-features"]?.workorders[0]).toMatchObject({ component: "identity-fitting", view: "plan" });
  });

  test("a declared tiny anchor cannot be dropped, displaced, or removed from the phase hash by clearing tags", async () => {
    const oracle = createGenericFixture({ includeCritical: false });
    oracle.add(semanticMesh("pin", new THREE.BoxGeometry(0.005, 0.005, 0.005)));
    const candidate = oracle.clone(true);
    const run = () => evaluateCandidateFromSamples({
      oracle, candidateSamples: [{ pose: {}, root: candidate }], profile: "generic", phase: "identity-features",
      subjectContract: { criticalSemantics: ["pin"] },
    });
    const control = await run();
    expect(control.passed).toBe(true);
    const pin = candidate.getObjectByName("pin")!;
    pin.position.x += 0.003;
    const displaced = await run();
    expect(displaced.passed).toBe(false);
    expect(displaced.phaseGeometryHashes["identity-features"]).not.toBe(control.phaseGeometryHashes["identity-features"]);
    candidate.remove(pin);
    expect((await run()).passed).toBe(false);
    const empty = new THREE.Group();
    empty.userData.semanticId = "pin";
    candidate.add(empty);
    expect((await run()).passed).toBe(false);
  });

  test("phase gates keep raw landmark residuals while enforcing declared tolerances", async () => {
    const oracle = createGenericFixture();
    const candidate = createGenericFixture();
    const run = () => evaluateCandidateFromSamples({
      oracle, candidateSamples: [{ pose: {}, root: candidate }], profile: "generic", phase: "identity-features",
      subjectContract: { landmarks: [{ semanticId: "attachment", tolerance: 0.01 }] },
    });
    candidate.getObjectByName("attachment")!.position.x += 0.005;
    const within = await run();
    expect(within.phaseGates["identity-features"]?.passed).toBe(true);
    expect(within.deterministic.rows.find((row) => row.code === "landmark.attachment")?.score).toBeCloseTo(99.5);
    candidate.getObjectByName("attachment")!.position.x += 0.01;
    const outside = await run();
    expect(outside.phaseGates["identity-features"]?.passed).toBe(false);
    expect(outside.phaseGates["identity-features"]?.workorders[0]?.errorKind).toBe("landmark.attachment");
  });

  test("an offset along a flat anchor's normal cannot hide in empty edge-on views", async () => {
    const oracle = createGenericFixture();
    oracle.add(semanticMesh("decal", new THREE.PlaneGeometry(1, 1), [0, 0, 0], { critical: true }));
    const candidate = oracle.clone(true);
    expect((await evaluate(oracle, candidate, "identity-features")).passed).toBe(true);
    candidate.getObjectByName("decal")!.position.z += 0.03;
    const row = (await evaluate(oracle, candidate, "identity-features")).deterministic.rows.find((item) => item.component === "decal");
    expect(row).toMatchObject({ passed: false, candidateValue: 0.03 });
    expect(row?.message).toMatch(/center offset 3.00%/);
  });

  test("a subject's sections and repeated instances contribute to identity acceptance", async () => {
    const oracle = createGenericFixture();
    oracle.getObjectByName("attachment")!.userData.semanticRole = "roller";
    const candidate = oracle.clone(true);
    candidate.getObjectByName("attachment")!.scale.z = 0.6;
    candidate.getObjectByName("attachment")!.position.x += 0.01;
    const report = await evaluateCandidateFromSamples({
      oracle, candidateSamples: [{ pose: {}, root: candidate }], profile: "generic", phase: "identity-features",
      subjectContract: {
        repeats: [{ role: "roller", axis: "x", tolerance: 0.001 }],
        sections: [{ id: "attachment-center", axis: "y", fraction: 0.5, semanticIds: ["attachment"], tolerance: 0.01 }],
      },
    });
    expect(report.phaseGates["identity-features"]?.passed).toBe(false);
    expect(report.phaseGates["identity-features"]?.workorders.map((item) => item.errorKind)).toEqual(expect.arrayContaining(["section.attachment-center", "repeat.roller"]));
  });

  test("a plane cut compares in-plane extents independently of subdivision density", async () => {
    const box = (segments: number, width = 2) => {
      const root = new THREE.Group();
      root.add(semanticMesh("primary", new THREE.BoxGeometry(width, 2, 2, 1, segments, 1)));
      return root;
    };
    const section = async (width: number) => {
      const report = await evaluateCandidateFromSamples({
        oracle: box(201), candidateSamples: [{ pose: {}, root: box(1, width) }], profile: "generic", phase: "identity-features",
        subjectContract: { sections: [{ id: "center", axis: "y", fraction: 0.5, tolerance: 0.01 }] },
      });
      return report.deterministic.rows.find((row) => row.code === "section.center");
    };
    expect(await section(2)).toMatchObject({ passed: true, normalizedDeviation: 0 });
    expect(await section(1.9)).toMatchObject({ passed: false, normalizedDeviation: expect.closeTo(0.05) });
  });

  test("the global tank check also measures flagged fittings", () => {
    const candidate = createTankFixture();
    (candidate.getObjectByName("cupola") as THREE.Mesh).geometry = new THREE.BoxGeometry(0.8, 0.35, 0.8);
    const report = evaluateTankProfile(snapshotScene(createTankFixture()), snapshotScene(candidate), { certification: "oracle-relative" });
    expect(report.rows.find((item) => item.code === "critical-feature.cupola")).toMatchObject({ passed: false, view: "plan" });
  });
});

describe("same-camera overlap", () => {
  const cube = () => semanticMesh("primary", new THREE.BoxGeometry(1, 1, 1, 2, 2, 2), [0, 0, 0], { critical: true });
  const reference = snapshotScene(cube());
  const canonical = deriveCanonicalFrame(measureBounds(reference), 0.01);
  const canonicalProfile = standardRenderProfile({ width: canonical.width, height: canonical.height });
  canonicalProfile.camera.orthographicHeight = canonical.orthographicHeight;

  test("an interior recess retains perfect silhouette IoU but registers full-precision depth error", () => {
    const dent = cube();
    const positions = dent.geometry.getAttribute("position");
    for (let i = 0; i < positions.count; i++) {
      if (positions.getX(i) === 0 && positions.getY(i) === 0 && positions.getZ(i) === 0.5) positions.setZ(i, 0.35);
    }
    const camera = canonical.cameras.front;
    const depth = createComparisonDepth(canonicalProfile, camera);
    const oracle = rasterizeCapture(reference, canonicalProfile, camera, "beauty", depth.oracle);
    const candidate = rasterizeCapture(snapshotScene(dent), canonicalProfile, camera, "beauty", depth.candidate);
    const { metrics } = overlapBoard(oracle, candidate, depth);
    expect(metrics).toEqual({
      pixels: { missing: 0, excess: 0, shared: 12548, depth: 30301, background: 14751, intersection: 42849, union: 42849 },
      fractionOfUnion: { missing: 0, excess: 0, shared: 12548 / 42849, depth: 30301 / 42849 },
      silhouetteIou: 1,
      depthMismatchFractionOfIntersection: 30301 / 42849,
      depthMaeObjectUnits: expect.closeTo(0.0378007371983334, 12),
      depthMaxObjectUnits: expect.closeTo(0.15000000596046448, 12),
      tolerance: 1.15 / 239,
    });
  });

  test("perspective compares depth against a pixel projected at each oracle surface", () => {
    const shifted = cube();
    shifted.position.set(0.004, -0.002, 0.004);
    const camera = { id: "perspective", projection: "perspective" as const, position: [-3.5 * 0.7, 3.5 * 0.35, -3.5 * 0.7] as const, target: [0, 0, 0] as const };
    const depth = createComparisonDepth(canonicalProfile, camera);
    const oracle = rasterizeCapture(reference, canonicalProfile, camera, "beauty", depth.oracle);
    const candidate = rasterizeCapture(snapshotScene(shifted), canonicalProfile, camera, "beauty", depth.candidate);
    const board = overlapBoard(oracle, candidate, depth);
    expect(board.metrics.pixels).toEqual({ missing: 58, excess: 0, shared: 15346, depth: 2491, background: 39705, intersection: 17837, union: 17895 });
    expect(board.metrics.depthMismatchFractionOfIntersection).toBe(2491 / 17837);
    expect(board.metrics.fractionOfUnion.depth).toBe(2491 / 17895);
    const at = ((120 + (board.height - oracle.height) / 2) * board.width + 2 * oracle.width + 82) * 4;
    expect([...board.data.subarray(at, at + 4)]).toEqual([170, 183, 192, 255]);
    // The same gap is above one pixel on a near surface and below one pixel farther away.
    depth.oracle.set([2, 4]);
    depth.candidate.set([2.007, 4.007]);
    const probe = overlapBoard(oracle, candidate, depth);
    const start = ((probe.height - oracle.height) / 2 * probe.width + 2 * oracle.width) * 4;
    expect([...probe.data.subarray(start, start + 8)]).toEqual([253, 220, 85, 255, 170, 183, 192, 255]);
  });

  test.each(["perspective", "orthographic"] as const)("%s depth agrees on the same surface across tessellations", (projection) => {
    const box = (n: number) => snapshotScene(semanticMesh("primary", new THREE.BoxGeometry(2, 2, 2, n, n, n)));
    const coarse = box(1);
    const frame = deriveCanonicalFrame(measureBounds(coarse), 0.01);
    const profile = standardRenderProfile({ width: frame.width, height: frame.height });
    profile.camera.orthographicHeight = frame.orthographicHeight;
    const camera = { id: "oblique", projection, position: [-4.2, 2.1, -4.2] as const, target: [0, 0, 0] as const };
    const before = new Float64Array(frame.width * frame.height);
    const after = new Float64Array(before.length);
    rasterizeCapture(coarse, profile, camera, "beauty", before);
    rasterizeCapture(box(16), profile, camera, "beauty", after);
    let shared = 0;
    let maxError = 0;
    for (let i = 0; i < before.length; i++) {
      if (!Number.isFinite(before[i]) || !Number.isFinite(after[i])) continue;
      shared++;
      maxError = Math.max(maxError, Math.abs(before[i]! - after[i]!));
    }
    expect(shared).toBeGreaterThan(90000);
    expect(maxError).toBeLessThan(1e-9);
  });

  test("the beauty raster's unquantized depths distinguish missing, excess, shared and recessed geometry", () => {
    const scene = (offset: number, depth: number) => {
      const root = new THREE.Group();
      root.add(semanticMesh("base", new THREE.BoxGeometry(4, 3, 1), [offset, 0, 0]));
      root.add(semanticMesh("detail", new THREE.BoxGeometry(1, 1, 1), [0, 0, depth]));
      return snapshotScene(root);
    };
    const profile = standardRenderProfile({ width: 128, height: 128 });
    const camera = { id: "front", projection: "orthographic" as const, position: [0, 0, 10] as const, target: [0, 0, 0] as const };
    const depth = { oracle: new Float64Array(128 * 128), candidate: new Float64Array(128 * 128), tolerance: 10 / 127 };
    const oracle = rasterizeCapture(scene(-0.5, 0.3), profile, camera, "beauty", depth.oracle);
    const candidate = rasterizeCapture(scene(0.5, 0.2), profile, camera, "beauty", depth.candidate);
    const board = overlapBoard(oracle, candidate, depth);
    expect(board.width).toBe(384);
    const pixel = (x: number, panel = 2) => {
      const at = ((64 + (board.height - 128) / 2) * board.width + 128 * panel + x) * 4;
      return [...board.data.subarray(at, at + 4)];
    };
    expect(pixel(37)).toEqual([65, 197, 255, 255]);
    expect(pixel(89)).toEqual([255, 128, 66, 255]);
    expect(pixel(53)).toEqual([170, 183, 192, 255]);
    expect(pixel(64)).toEqual([253, 220, 85, 255]);
    expect(pixel(37, 0)).toEqual([...oracle.data.subarray((64 * 128 + 37) * 4, (64 * 128 + 38) * 4)]);
    expect(pixel(89, 1)).toEqual([...candidate.data.subarray((64 * 128 + 89) * 4, (64 * 128 + 90) * 4)]);
    expect(() => overlapBoard(oracle, { ...candidate, cameraId: "side" }, depth)).toThrow(/incompatible/);
  });

  test("a transparent candidate cannot erase oracle-only ghost pixels", async () => {
    const directory = await mkdtemp(join(tmpdir(), "mesh2threejs-ghost-"));
    const frame = { cameraId: "plan", profileHash: "test", width: 1, height: 1 };
    const { path } = await createGhostOverlayBoard(join(directory, "ghost.png"),
      { ...frame, pass: "alpha-silhouette", data: new Uint8Array([255, 255, 255, 255]) },
      { ...frame, pass: "beauty", data: new Uint8Array([0, 0, 0, 0]) });
    expect([...PNG.sync.read(await readFile(path)).data]).toEqual([255, 255, 255, 128]);
  });
});
