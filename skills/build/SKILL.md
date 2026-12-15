---
name: build
description: Author or repair native procedural Three.js from actionable oracle-relative workorders. Use after registration and whenever deterministic or style evidence fails.
---

# Build Procedural Candidate

Read the selected profile standard and StyleContract. Execute one coherent repair group: one component/relationship and its necessary dependent fixes.

Mode resolution first: a workspace whose state carries `mirrorOfRun` is bound to a trusted run — all operations go through the broker. Otherwise use the development CLI.

Check `project.fidelity` and `project.triangleBudget` before building. Follow [the oracle comparison guide](../../docs/oracle-fidelity.md). For generic rigid derivation the entire mapped assembly belongs to `primary-mass`. Gate and lock subsequent phases against this assembly. Reopen `primary-mass` with a reason before repairing its locked geometry. Source fidelity allows material repairs only and requires the ordered prepared triangles to survive. Use the effective assembly ceiling for a budgeted request. A retained failing or overbudget trial is diagnostic.

Check `state.authorshipMode`. In **derived** mode, work on the active phase only. Follow this sequence for each derivable phase.

1. Run broker `derive` from the prepared oracle. Inspect the status and tiers. For a staged budget, check `composedTriangles` plus `reservedTriangles` against the ceiling. Use the default trial ladder unless the request calls for a specific quality.
2. For `seed-diagnostic-overbudget` or `seed-retained-failing`, inspect the returned `reasonCode` and `workorders`, then use broker `render-quick`. The broker can recover current derive workorders with `workorders`. Generic and explicitly budgeted tank runs refuse to gate a diagnostic seed. Repair and derive again before gating. If the phase returns `not-supported`, check the profile's derivable phases.
3. For `seed-passing`, run broker `gate` for the candidate audit and active phase checks. Inspect `render-quick` and read broker `workorders` on failure. A passing trial alone cannot lock a phase. Use `lock` only with current passing gate evidence.
4. For a needed repair, write `model/repairs/<active-phase>.json` against `schemas/derived-repair.v1.json`. Use the applicable transform, simplification, keep, drop, hierarchy, replacement or material operation. Rerun broker `derive` after every repair change. Executable repairs are refused.

Before locking, inspect same-camera overlap in every quick view. Compare `metrics` by `cameraId` in `quick-manifest.json`, especially depth errors inside matching outlines. Verify local cross-sections, landmark offsets, repeated widths and spacing, contacts and applicable motion limits. Record the view and measurement that justify a repair. For a structural mismatch below 80, change the representation before tuning dimensions.

`component-keep` has exact semantics: on hull/turret mesh-simplify phases it prevents insignificant-island pruning of the targeted semantic; on the gun phase `component-keep` of `gun-pivot` preserves source geometry intrinsically owned by the pivot (the pivot stays a transform group). Keep never bypasses complexity or style gates, and an inapplicable or unknown keep target fails derive clearly — never use it as a no-op marker, and never add bridge/handle geometry to satisfy connectivity: auxiliary hull pieces may stay legitimately disconnected. Do not build the main hull/turret from scratch before trying derivation.

In **independent** mode, use native Three.js primitives, lofts, transforms, materials, semantic IDs, and explicit pivots. Tank canonical frame is +X right, +Y up, +Z forward, ground at min Y, neutral gun +Z. Tank candidates expose `setPose({turretYaw, gunElevation})`; fittings must live under the pivot that owns them. Never load oracle files at runtime. Hand-authored modules must never carry dense topology or opaque hex/base64 payloads; only pipeline-generated `model/.generated/` modules may, and only while their derivation manifests stay bound to the current preparation. Small explicit low-poly control cages (10-30 hull points, ~300-500 numeric values) are preferred over stacks of generic primitives when oracle has clear planar/contour structure. Preserve macro truth before detail. Keep every scratch artifact inside the workspace: temporary probe/variant scripts, diagnostic renders, and ad-hoc fixtures belong under `<workspace>/.mesh2threejs/tmp/`, never in the repository root or shared folders.

Use declarative repair data and normal reconstruction operations. Do not edit pipeline source, evaluator code, profile contracts, or gate thresholds.

Finish the smallest complete candidate for the active phase before running its audit and repair cycle. Inspect the quick boards after the first seed and any representation change when the host supports image inspection. Quick boards are builder diagnostics only and never satisfy visual review.

Candidate changes invalidate dependent evidence. If three equivalent attempts add no evidence and do not move a metric, route to diagnosis; failed gates are recorded automatically, so no manual attempt bookkeeping is needed.

Handoff to the user happens at final review by default: continue autonomously through builder phases; once all pre-review phases pass, run broker `review-ready`, report the fresh capture directory, comparison boards, and turntable, then ask whether to launch the interactive viewer and wait for the user's visual verification. Intermediate handoffs happen only when the user explicitly asks to see progress. Never start the viewer without explicit user approval.

## DEVELOPMENT MODE

On an unbound development workspace use `mesh2threejs derive WORKSPACE`, `mesh2threejs workorders WORKSPACE`, `mesh2threejs gate WORKSPACE`, `mesh2threejs render WORKSPACE --phase active --quick` and `mesh2threejs review-ready WORKSPACE`. A quick render needs a current gated candidate or a verified, retained diagnostic seed. These commands never certify.
