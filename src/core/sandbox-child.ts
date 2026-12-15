import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import type * as THREE from "three";
import { serializeScene } from "./scene-serialization.js";

/**
 * Trusted sandbox child runner (development of §8). Executes ONLY the staged candidate
 * graph with a sanitized environment and writes a serialized scene per requested pose.
 * It never touches workspace state, oracle bytes, reports, or evidence.
 */

interface ChildRequest {
  entry: string;
  poses: Array<Record<string, number>>;
}

interface CandidateModuleLike {
  createCandidate: () => Promise<unknown> | unknown;
}

function isRuntime(value: unknown): value is { root: THREE.Object3D; setPose?: (pose: Record<string, number>) => void | Promise<void> } {
  if (!value || typeof value !== "object") return false;
  const candidate = value as { root?: unknown };
  if (candidate.root && (candidate.root as THREE.Object3D).isObject3D === true) return true;
  return false;
}

async function main(): Promise<void> {
  const [, , requestPath, outputPath] = process.argv;
  if (!requestPath || !outputPath) throw new Error("sandbox child requires request and output paths");
  const request = JSON.parse(await readFile(requestPath, "utf8")) as ChildRequest;
  const imported = (await import(pathToFileURL(request.entry).href)) as CandidateModuleLike;
  if (!imported || typeof imported.createCandidate !== "function") throw new Error("candidate module must export createCandidate()");
  const built = await imported.createCandidate();
  let root: THREE.Object3D;
  let setPose: (pose: Record<string, number>) => void | Promise<void>;
  if (isRuntime(built) && typeof (built as { setPose?: unknown }).setPose === "function") {
    root = built.root;
    setPose = built.setPose!;
  } else if ((built as THREE.Object3D)?.isObject3D === true) {
    root = built as THREE.Object3D;
    setPose = () => { throw new Error("candidate does not expose physical articulation controls"); };
  } else {
    throw new Error("createCandidate() must return a THREE.Object3D or candidate runtime");
  }
  const samples = [];
  for (const pose of request.poses) {
    if (Object.values(pose).some((value) => Math.abs(value) > 1e-12)) await setPose(pose);
    samples.push({ pose, serialization: serializeScene(root) });
  }
  await writeFile(outputPath, JSON.stringify({ samples }));
}

main().catch(async (error: unknown) => {
  process.stderr.write(error instanceof Error ? `${error.stack ?? error.message}\n` : String(error));
  process.exit(1);
});
