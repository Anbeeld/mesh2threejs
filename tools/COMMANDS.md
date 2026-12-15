# Tool surface

Trusted reconstruction authority surface = broker. Development mutation surface = CLI.

The compiled `mesh2threejs` CLI initializes workspaces, reports status/next action, probes/onboards/repairs references, binds geometry hashes, runs gates, records artifacts, locks/reopens phases, records attempts, inspects drift, and finalizes from artifact files — but only on **unbound development workspaces**. A workspace whose state carries `mirrorOfRun` is bound to a trusted run: every mutating operation goes through the broker operation API instead, and raw CLI mutations are refused there.

Library APIs expose deterministic and actual-Three.js rendering, boards, turntables, review packets, workorder grouping, pose evaluation, and cache identities. Run `node dist/cli.js help` for exact CLI syntax.

## Capability partition

Low-level mutation commands (`bind-oracle`, `bind-candidate`, `bind-config`,
`record-evidence`, `attempt`, raw `gate`/`render`/`finalize` against bare state files) are
DEVELOPMENT-ONLY. They refuse any workspace bound to a trusted run
(`state.mirrorOfRun`), and they can never certify. Trusted finalization, human visual
approval, viewer start approval, and non-default policy creation are human/admin
operations executed by the trusted broker (`src/broker/server.ts`), which verifies
toolchain bytes and owns the canonical authority record outside the workspace.

### Trusted broker operations

For a certifiable run the admin calls `create-workspace-run` (`createWorkspaceRun` in the client) with `workspaceRoot`, `goal` and `oraclePath`. The goal determines the profile. Optional fields include `workspaceId`, `images` and `constructionMode`. Use these additional [geometry options](../docs/oracle-fidelity.md) at intake.

| Broker field | Unbound CLI `init` equivalent | Constraint |
| --- | --- | --- |
| `triangleBudget: 5600` | `--triangle-budget 5600` | Positive whole-model ceiling, subject to the style maximum |
| `fidelity: "source"` | `--fidelity source` | Rigid generic derived GLB only, mutually exclusive with a budget |
| `criticalSemantics: ["handle", "rim"]` | `--critical-semantics handle,rim` | Additional mapped generic derived anchors, one list of unique IDs |

Only development `init` accepts a full `--subject-contract PATH` in place of `--critical-semantics`. A builder-prepared `begin-run` cannot certify.

1. Use `status` and `next` to resume. For registration use `probe`, `onboard-oracle`, `register` and `lock`. Run `oracle-sanity` before locking tank registration. Use `repair-oracle` only for evidenced preparation errors.
2. In each derivable phase call `derive`. If it returns `seed-diagnostic-overbudget` or `seed-retained-failing`, inspect its workorders and use `render-quick` before repairing. Generic and explicitly budgeted tank builds require a passing seed for gating. Compile declarative repairs in `model/repairs/<phase>.json` against [the repair schema](../schemas/derived-repair.v1.json) by rerunning `derive`. Executable repairs are refused.
3. After `seed-passing`, run `gate` and inspect `render-quick`. Use `workorders` to diagnose failures. Only `lock` with current passing gate evidence. Use `reopen` with a reason before changing locked geometry. Never weaken a gate.
4. Use `review-ready` for full review evidence. Quick captures are diagnostic only. The human/admin channel controls `approve-review`, `approve-viewer-start`, `viewer-start` and `trusted-finalize`. The optional viewer requires explicit permission.
