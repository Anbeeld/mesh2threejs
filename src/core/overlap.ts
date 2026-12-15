import type { CaptureCamera, CaptureFrame, RenderProfile } from "../types.js";

export interface ComparisonDepth {
  oracle: Float64Array;
  candidate: Float64Array;
  /** One vertical pixel in object units, constant or scaled by oracle camera depth. */
  tolerance: number | { perOracleDepth: number };
}

type OverlapClass = "missing" | "excess" | "shared" | "depth";

export interface OverlapMetrics {
  pixels: Record<OverlapClass | "background" | "intersection" | "union", number>;
  fractionOfUnion: Record<OverlapClass, number>;
  silhouetteIou: number;
  /** All three depth statistics use both shared and depth pixels, or null if there are none. */
  depthMismatchFractionOfIntersection: number | null;
  depthMaeObjectUnits: number | null;
  depthMaxObjectUnits: number | null;
  tolerance: ComparisonDepth["tolerance"];
}

export function createComparisonDepth(profile: RenderProfile, camera: CaptureCamera): ComparisonDepth {
  const { width, height } = profile.renderer;
  // Invert projectInto's vertical NDC scale at the reference surface on each ray.
  const tolerance = camera.projection === "perspective"
    ? { perOracleDepth: 2 * Math.tan(profile.camera.perspectiveFov * Math.PI / 360) / (height - 1) }
    : profile.camera.orthographicHeight / (height - 1);
  return { oracle: new Float64Array(width * height), candidate: new Float64Array(width * height), tolerance };
}

const colors = {
  background: [21, 27, 32, 255],
  label: [233, 238, 242, 255],
  missing: [65, 197, 255, 255],
  excess: [255, 128, 66, 255],
  shared: [170, 183, 192, 255],
  depth: [253, 220, 85, 255],
} as const;

// Bitmap lettering keeps the board self-contained and independent of installed fonts.
const letters: Record<string, number[]> = {
  A: [14,17,17,31,17,17,17], C: [14,17,16,16,16,17,14], D: [30,17,17,17,17,17,30],
  E: [31,16,16,30,16,16,31], G: [14,17,16,23,17,17,14], H: [17,17,17,31,17,17,17],
  I: [31,4,4,4,4,4,31], L: [16,16,16,16,16,16,31], M: [17,27,21,21,17,17,17],
  N: [17,25,25,21,19,19,17], O: [14,17,17,17,17,17,14], P: [30,17,17,30,16,16,16],
  R: [30,17,17,30,20,18,17], S: [15,16,16,14,1,1,30], T: [31,4,4,4,4,4,4],
  V: [17,17,17,17,17,10,4], X: [17,17,10,4,10,17,17],
};

/** Copy the two beauty images and classify every pixel on their shared camera rays. */
export function overlapBoard(oracle: CaptureFrame, candidate: CaptureFrame, depth: ComparisonDepth): CaptureFrame & { metrics: OverlapMetrics } {
  const { width: panel, height: rows } = oracle;
  const tolerance = depth.tolerance;
  const scaleFactor = typeof tolerance === "number" ? tolerance : tolerance.perOracleDepth;
  if (oracle.pass !== "beauty" || candidate.pass !== "beauty" || oracle.cameraId !== candidate.cameraId ||
    oracle.profileHash !== candidate.profileHash || panel !== candidate.width || rows !== candidate.height ||
    depth.oracle.length !== panel * rows || depth.candidate.length !== panel * rows ||
    !(scaleFactor >= 0 && Number.isFinite(scaleFactor))) throw new Error("incompatible overlap frames");
  const scale = Math.max(1, Math.min(3, Math.floor(panel / 96)));
  const band = 15 * scale;
  const width = panel * 3;
  const height = rows + 2 * band;
  const data = new Uint8Array(width * height * 4);
  const pixels = { missing: 0, excess: 0, shared: 0, depth: 0, background: 0 };
  let totalError = 0;
  let maxError = 0;
  for (let y = 0; y < rows; y++) {
    const from = y * panel;
    const to = (y + band) * width;
    data.set(oracle.data.subarray(from * 4, (from + panel) * 4), to * 4);
    data.set(candidate.data.subarray(from * 4, (from + panel) * 4), (to + panel) * 4);
    for (let x = 0; x < panel; x++) {
      const a = depth.oracle[from + x]!;
      const b = depth.candidate[from + x]!;
      let category: OverlapClass | "background";
      if (!Number.isFinite(a)) category = Number.isFinite(b) ? "excess" : "background";
      else if (!Number.isFinite(b)) category = "missing";
      else {
        const error = Math.abs(a - b);
        const limit = typeof tolerance === "number" ? tolerance : tolerance.perOracleDepth * a;
        category = error > limit ? "depth" : "shared";
        totalError += error;
        maxError = Math.max(maxError, error);
      }
      pixels[category]++;
      data.set(colors[category], (to + panel * 2 + x) * 4);
    }
  }
  function labels(items: readonly string[], top: number, legend: boolean): void {
    for (let i = top * width; i < (top + band) * width; i++) data.set(colors.background, i * 4);
    items.forEach((item, index) => {
      const color = legend ? colors[item.toLowerCase() as OverlapClass] : colors.label;
      const left = Math.round((index + 0.5) * width / items.length - (item.length * 6 - 1) * scale / 2);
      for (let x = 0; x < item.length * 6; x++) {
        const glyph = letters[item[Math.floor(x / 6)]!]!;
        for (let y = 0; y < 7; y++) {
          if (x % 6 === 5 || !(glyph[y]! & (16 >> (x % 6)))) continue;
          for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) {
            data.set(color, ((top + (y + 4) * scale + dy) * width + left + x * scale + dx) * 4);
          }
        }
      }
    });
  }
  labels(["ORACLE", "CANDIDATE", "OVERLAP"], 0, false);
  labels(["MISSING", "EXCESS", "SHARED", "DEPTH"], height - band, true);
  const intersection = pixels.shared + pixels.depth;
  const union = intersection + pixels.missing + pixels.excess;
  const metrics: OverlapMetrics = {
    pixels: { ...pixels, intersection, union },
    fractionOfUnion: {
      missing: union ? pixels.missing / union : 0,
      excess: union ? pixels.excess / union : 0,
      shared: union ? pixels.shared / union : 0,
      depth: union ? pixels.depth / union : 0,
    },
    silhouetteIou: union ? intersection / union : 1,
    depthMismatchFractionOfIntersection: intersection ? pixels.depth / intersection : null,
    depthMaeObjectUnits: intersection ? totalError / intersection : null,
    depthMaxObjectUnits: intersection ? maxError : null,
    tolerance,
  };
  return { ...oracle, width, height, data, cameraId: `${oracle.cameraId}-comparison`, metrics };
}
