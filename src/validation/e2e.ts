import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { analyticalGeneric, analyticalTank } from "../fixtures/analytical.js";
import { evaluateCandidateWithPoses } from "../core/orchestration.js";
import { awaitingVisualReview, createVisualReviewPacket } from "../core/review.js";
import { createComparisonDepth, overlapBoard } from "../core/overlap.js";
import { createTurntable, rasterizeCapture, standardRenderProfile, writeCapturePng } from "../core/render.js";
import { snapshotScene } from "../core/geometry.js";
import { auditCandidateModule, loadCandidateRuntime } from "../core/candidate.js";
import { sha256 } from "../core/hashing.js";
import type { CapturePass } from "../types.js";

async function main(): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "mesh2threejs-e2e-"));
  try {
    const cases = [
      { id: "tank", profile: "tank" as const, oracle: analyticalTank(), candidatePath: resolve("examples/tank/candidate.mjs") },
      { id: "generic", profile: "generic" as const, oracle: analyticalGeneric(), candidatePath: resolve("examples/generic/candidate.mjs") },
    ];
    const profile = standardRenderProfile({ width: 96, height: 96 });
    const passes: CapturePass[] = ["beauty", "alpha-silhouette", "semantic-id", "depth", "normal", "roughness-material-id"];
    for (const item of cases) {
      const audit = await auditCandidateModule(item.candidatePath);
      if (!audit.passed) throw new Error(`${item.id} candidate source audit failed: ${audit.findings.map((finding) => finding.code).join("; ")}`);
      const candidate = await loadCandidateRuntime(item.candidatePath);
      const evaluation = await evaluateCandidateWithPoses({ oracle: item.oracle, candidate, profile: item.profile });
      if (!evaluation.passed) throw new Error(`${item.id} deterministic/style evaluation failed: ${JSON.stringify(evaluation)}`);
      const camera = { id: "hero", projection: "perspective" as const, position: [8, 5, 8] as const, target: [0, 0.8, 0] as const };
      const oracleSnapshot = snapshotScene(item.oracle);
      const candidateSnapshot = snapshotScene(candidate.root);
      const capturePaths: Array<{ path: string; pass: CapturePass }> = [];
      let boardPath = "";
      for (const pass of passes) {
        const depth = pass === "beauty" ? createComparisonDepth(profile, camera) : undefined;
        const oracleFrame = rasterizeCapture(oracleSnapshot, profile, camera, pass, depth?.oracle);
        const candidateFrame = rasterizeCapture(candidateSnapshot, profile, camera, pass, depth?.candidate);
        const oraclePath = join(directory, item.id, `oracle-${pass}.png`);
        const candidatePath = join(directory, item.id, `candidate-${pass}.png`);
        await writeCapturePng(oraclePath, oracleFrame);
        await writeCapturePng(candidatePath, candidateFrame);
        capturePaths.push({ path: oraclePath, pass }, { path: candidatePath, pass });
        if (depth) {
          boardPath = join(directory, item.id, "board.png");
          const board = overlapBoard(oracleFrame, candidateFrame, depth);
          if (board.width !== 3 * oracleFrame.width || board.height <= oracleFrame.height || !board.metrics.pixels.intersection) {
            throw new Error(`${item.id} hero comparison requires three labeled panels with overlapping surfaces`);
          }
          await writeCapturePng(boardPath, board);
        }
      }
      const turntable = await createTurntable(join(directory, item.id, "turntable"), candidateSnapshot, profile, { frames: 8 });
      const captures = await Promise.all(capturePaths.map(async (capture) => ({ path: capture.path, sha256: sha256(await readFile(capture.path)), pass: capture.pass, cameraId: "hero" })));
      const boardHash = sha256(await readFile(boardPath));
      const turntableFiles = await Promise.all(turntable.map(async (path) => ({ path, sha256: sha256(await readFile(path)), role: "turntable" as const })));
      const metadataFiles = await Promise.all((["deterministic", "style", "articulation", "region"] as const).map(async (role) => {
        const path = join(directory, item.id, `${role}.json`);
        await writeFile(path, `${JSON.stringify({ role, evaluation })}\n`);
        return { path, sha256: sha256(await readFile(path)), role };
      }));
      const byRole = Object.fromEntries(metadataFiles.map((file) => [file.role, file]));
      const packet = createVisualReviewPacket({
        candidateHash: evaluation.candidateHash,
        oracleHash: evaluation.oracleHash,
        profile: item.profile,
        profileContractHash: sha256(item.profile),
        styleContractHash: sha256("low-poly-faithful"),
        evaluationIdentityHash: evaluation.candidateHash,
        styleHash: byRole.style!.sha256,
        deterministicArtifactHash: byRole.deterministic!.sha256,
        captures,
        comparisonBoardHashes: [boardHash],
        turntableHashes: turntableFiles.map((file) => file.sha256),
        articulationArtifactHash: byRole.articulation!.sha256,
        regionEvidence: { status: "available", semanticArtifactHash: byRole.region!.sha256 },
        files: [
          ...captures.map((capture) => ({ path: capture.path, sha256: capture.sha256, role: "capture" as const })),
          { path: boardPath, sha256: boardHash, role: "comparison-board" },
          ...turntableFiles,
          ...metadataFiles,
        ],
      });
      const review = awaitingVisualReview(packet);
      process.stdout.write(`${item.id}: deterministic=${evaluation.deterministic.score.toFixed(1)} style=${evaluation.style.score.toFixed(1)} articulation=${evaluation.articulation.score.toFixed(1)} review=${review.status} captures=${capturePaths.length} turntable=${turntable.length}\n`);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

await main();
