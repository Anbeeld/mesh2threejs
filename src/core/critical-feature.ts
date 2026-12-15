import type { GateRow, SceneComponent, SceneSnapshot } from "../types.js";
import { compareMasks } from "./measurement.js";
import { deriveCanonicalFrame, rasterizeCapture, standardRenderProfile } from "./render.js";

// The rasterizer consumes only the selection and packed triangle data. Reuse the
// component's index buffer instead of copying dense geometry or remapping every face.
function isolated(snapshot: SceneSnapshot, component: SceneComponent): SceneSnapshot {
  const selected = snapshot.triangleSelection;
  const triangleSelection = selected ? component.triangleIndices.map((index) => selected[index]!) : component.triangleIndices;
  return { ...snapshot, triangleSelection, triangleCount: triangleSelection.length };
}

/** Critical geometry must match in its own oracle frame even when hidden in full views. */
export function criticalFeatureRow(oracle: SceneSnapshot, candidate: SceneSnapshot, id: string, phase: string): GateRow {
  const base = { code: `critical-feature.${id}`, phase, component: id, severity: "critical" as const };
  const expected = oracle.components[id];
  const actual = candidate.components[id];
  if (!expected || !actual || (expected.triangleIndices.length && !actual.triangleIndices.length)) {
    return { ...base, passed: false, score: 0, message: !expected ? `map critical feature ${id} on the oracle` : `restore critical feature ${id} and its geometry`, oracleValue: "present", candidateValue: !actual ? "missing" : "unmeasurable" };
  }
  if (!expected.triangleIndices.length) {
    // Transform-only pivots have no silhouette. Compare their world origins directly.
    const origin = actual.origin ?? actual.bounds.center;
    const error = Math.hypot(...expected.bounds.center.map((value, axis) => value - origin[axis]!));
    const passed = error <= 1e-6;
    return { ...base, passed, score: passed ? 100 : 0, message: `${id} origin error ${error} (maximum 0.000001)`, oracleValue: 0, candidateValue: error, deviation: error, physicalUnit: "object-unit" };
  }
  const reference = isolated(oracle, expected);
  const result = isolated(candidate, actual);
  const span = Math.max(...expected.bounds.size);
  if (!(span > 0)) return { ...base, passed: false, score: 0, message: `critical feature ${id} has degenerate oracle bounds` };
  const frame = deriveCanonicalFrame(expected.bounds, span / 80);
  const profile = standardRenderProfile({ width: 192, height: 192 });
  profile.camera.orthographicHeight = frame.orthographicHeight;
  profile.camera.far = Math.max(profile.camera.far, frame.orthographicHeight * 4);
  const views = [frame.cameras.side, frame.cameras.front, frame.cameras.plan];
  const comparisons = views.map((view) => ({
    view: view.id,
    ...compareMasks(rasterizeCapture(reference, profile, view, "alpha-silhouette"), rasterizeCapture(result, profile, view, "alpha-silhouette")),
  }));
  const worst = comparisons.reduce((a, b) => a.iou <= b.iou ? a : b);
  if (!comparisons.some((item) => item.union)) return { ...base, passed: false, score: 0, message: `no measurable projection for critical feature ${id}` };
  // This gate is a Boolean requirement. Preserve the measured IoU separately.
  // A sheet seen edge-on has empty masks. Sliding it along its normal can leave
  // all three projections unchanged, so constrain the physical center as well.
  const centerError = Math.max(...expected.bounds.center.map((value, axis) => Math.abs(value - actual.bounds.center[axis]!))) / span;
  const passed = worst.iou >= 0.90 && centerError <= 0.01;
  const percent = (fraction: number) => `${(100 * fraction).toFixed(2)}%`;
  return {
    ...base, passed, score: passed ? 100 : Math.min(worst.iou, Math.max(0, 1 - centerError)) * 100, view: worst.view, viewsEvaluated: views.map((view) => view.id),
    message: `${id} isolated ${worst.view} IoU ${percent(worst.iou)} (minimum 90%), missing ${percent(worst.missingRatio)}, excess ${percent(worst.excessRatio)} of union. Maximum center offset ${percent(centerError)} of feature span (limit 1%). Compare shape and placement in the oracle frame.`,
    ...(centerError > 0.01 && worst.iou >= 0.90
      ? { oracleValue: 0, candidateValue: centerError, deviation: centerError, normalizedDeviation: centerError, physicalUnit: "fraction-of-feature-span" }
      : { oracleValue: 1, candidateValue: worst.iou, deviation: worst.iou - 1, normalizedDeviation: 1 - worst.iou, physicalUnit: "mask-iou" }),
  };
}
