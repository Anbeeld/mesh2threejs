---
name: reconstruct
description: Route, initialize, and resume a live-oracle procedural Three.js reconstruction. Use for new requests, resumed workspaces, or when the active profile/route must be selected safely.
---

# Reconstruct

1. Read root `SKILL.md`, then hydrate the workspace `project.json` and `.mesh2threejs/state.json`.
2. Resolve mode first. A workspace whose state carries `mirrorOfRun` is bound to a trusted run. Every operation goes through the broker operation API. Raw CLI mutations are refused there. For a new workspace, first establish the request and profile below.
3. Choose `tank` only for explicit or unmistakable tanks/tracked armored vehicles. Use `generic` otherwise.
4. At intake, bind one [geometry request](../../docs/oracle-fidelity.md) if specified. Prefer trusted intake when the host can pin goal and oracle. Broker admin `create-workspace-run` accepts `fidelity: "source"` for mapped rigid generic derived geometry or `triangleBudget` for a positive whole-model ceiling. In development, route with `mesh2threejs route`, then use `init` with `--fidelity source` or `--triangle-budget N` as applicable. Check the effective ceiling. Report unsupported combinations before building. Never reinterpret an exact request as low-poly automatically.
5. For mapped rigid generic derived models, pin additional critical features with `criticalSemantics` at trusted intake. In development use one comma-separated `--critical-semantics handle,rim` option or a separate `--subject-contract` file. Verify their node mappings and the `primary` geometry during onboarding.
6. Follow `determineNextAction(state)` and load only the resulting role skill. After registration is locked, derive mapped rigid generic geometry once at `primary-mass` in derived mode. For specialized tank construction, build and lock the current phase before moving to the next.
7. Inspect the first complete phase candidate in front, side, plan and perspective. Compare overlap bands, local widths, slopes and attachment points against the registered oracle before numeric tuning.
8. Never build from memory or declare completion outside `finalize`.

Do not import the oracle into candidate source. Do not let repair wording authorize candidate edits or review wording authorize mutation.

Treat "show me the current model", "let me inspect it", or "give me progress renders" as user-review handoffs, not reconstruction mutations: refresh the full capture (`review-ready`), report its paths, and then ask before starting the viewer. "Open/start the viewer" is explicit authorization: on a trusted run deliver it as human/admin `approve-viewer-start` then `viewer-start`; on an unbound development workspace `mesh2threejs viewer start <workspace>` may run directly. Map viewer feedback to the owning phase and route it through the normal reopen/repair lifecycle; it never satisfies gates or visual review.

## Stylized-authored mode

If the workspace declares `constructionMode: "stylized-authored"`, the workflow is
different by design (see `docs/stylized-authored-mode.md`): author geometry from
scratch as declarative AuthorSpec JSON under `model/stylized/`, one file per
semantic. `derive` and all source-derived repair routes are refused
(`MODE_FORBIDS_DERIVATION`). Work like an artist using engineering measurement
tools:

1. LOOK: `reference-scene` + oracle sanity + style references; record the
   authority split (oracle = geometry truth, style pack = abstraction truth).
2. MEASURE: `author-measure` for bounds/origins/dimensions; record facts in
   `model/stylized/measurements.json` (scalars only, never contours).
3. AUTHOR: blockout the whole subject (hull/turret/gun/wheels/tracks) from
   measurements, then refine primary forms. Loft rings, polygons, and mesh
   positions are authored numbers - the oracle never supplies candidate vertices.
4. RENDER + COMPARE: `author-checkpoint` at blockout/primary-forms/final-draft
   captures the whole object and records your structured assessment (diagnostic,
   not approval). `author-check` returns advisory diagnostics incl. the copy audit.
5. FREEZE: `freeze-construction` requires a style binding
   (`style/references.json` + `style/brief.md`) and a final-draft checkpoint.
6. VALIDATE: `validate-frozen` is a deterministic guardrail, not a style
   optimizer; fix failures with the smallest art-preserving authored change -
   if a fix tempts you to copy source geometry, `reopen-authoring` and redesign
   the authored form instead.
7. REVIEW: human visual approval stays the final style authority; a builder can
   never self-approve.
