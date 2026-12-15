# Preserving shape under a triangle budget

Start with the registered reference, called the **prepared oracle**. Use its frame for every comparison. A small triangle budget changes which details can survive. It leaves the location, proportions and identity of important parts as constraints.

## Choose the request at intake

For a trusted run, the host uses the admin broker operation `create-workspace-run`. The following example assumes an authorized broker client and paths supplied by the host.

```ts
const result = await admin.createWorkspaceRun({
  workspaceRoot,
  goal: "Reconstruct this rigid equipment housing",
  oraclePath,
  triangleBudget: 5600,
  criticalSemantics: ["attachment"]
})
```

For a 1:1 geometry request, replace `triangleBudget: 5600` with `fidelity: "source"`. The optional `criticalSemantics` list names extra parts to protect on a generic rigid derived model. Map each named part to real geometry at onboarding. Once bound, use [broker operations](../tools/COMMANDS.md) throughout. Changing the request requires administrative action. Never change the goal to bypass the selected profile.

For unbound development after `npm run build`, these are alternative starts for different workspaces.

```sh
node dist/cli.js init workspaces/housing-source --id housing-source --goal "Preserve a rigid housing" --profile generic --oracle C:/references/housing.glb --fidelity source
node dist/cli.js init workspaces/housing-mid --id housing-mid --goal "Simplify a rigid housing" --profile generic --oracle C:/references/housing.glb --triangle-budget 18000 --critical-semantics attachment
```

- **Source geometry** requires derived authorship and a mapped rigid generic GLB. The `source-faithful` style checks triangle count, order, winding and Float32 world-space coordinates per semantic owner against the prepared oracle. No simplification quality option applies. Only material repairs are allowed. This does not reproduce texture maps, the original node graph or animation. The generated geometry still has to pass profile, material, mesh and execution limits, including 500 meshes and 32 materials.
- **Budgeted geometry** takes a positive safe integer in triangles. Read `effectiveTriangleMax` from intake. For example, a request for 100,000 under `low-poly-faithful` still caps the assembly at 75,000. A lower count is fine if the shape passes. Without a request, this style targets 25,000 and allows up to 75,000.
- **Measured procedural reconstruction** is useful for explicit procedural controls, clean editable planes or a requirement to avoid source topology. An unbound project can select `--authorship independent` and a triangle budget. Measure the oracle and author the surfaces yourself. Generic derived construction supports rigid subjects only. The specialized tank profile uses its own staged construction with measured and regenerated parts, so it cannot promise source equality.

## Make the first comparison useful

1. **Register the frame.** Confirm orientation with an asymmetric landmark and check scale, ground and handedness. A mirrored assembly can have the right dimensions. Resolve ambiguous ownership before deriving. A fused mesh does not create distinct semantic parts simply because a description names them.
2. **Map anchors.** Use the probe's stable node IDs. For example, `"semanticMap": {"node:0":"primary","node:1":"attachment"}` is appropriate only if those nodes own the body and fitting. Every triangle needs a mapped owner, directly or via an ancestor. Give different parts distinct IDs. Map physical geometry to `primary`, which is critical by default and normally expected to form a single connected island.
3. **Specify measurable constraints.** Mark features whose shape must survive, even if hidden by another part in a full silhouette. Record a center and width for each repeated part, a cut on both sides of each major change of slope and the allowable gap at contacts. Derive tolerances from the request and the reference's scale.

For the same generic derived anchor list as trusted intake, pass `--critical-semantics` once with comma-separated unique IDs. Registration checks for mapped geometry. To specify more constraints in development, replace that option with `--subject-contract C:/references/housing.json` at `init`. These illustrative values assume the map above.

```json
{
  "criticalSemantics": ["attachment"],
  "landmarks": [{"semanticId": "attachment", "tolerance": 0.005}],
  "sections": [{"id": "shoulder", "axis": "y", "fraction": 0.6, "semanticIds": ["primary"], "tolerance": 0.02}],
  "attachments": [{"child": "attachment", "parent": "primary", "maxGap": 0.002}]
}
```

The cut is 60% up the whole object's Y range and measures the primary part's in-plane spans with 2% relative tolerance. Landmark center error and attachment gap use object units. Where semantic roles exist, `repeats` can check counts and ordered positions. Check widths separately. The full subject contract is a development input.

## Fit the representation to the shape

| Visual evidence | Construction choice | Check before locking |
| --- | --- | --- |
| Flat planes and sharp breaks | Fit measured planes and their intersections for an authored rebuild. In a derived run, use a supported declarative replacement when simplification introduces facets. | Plane slopes, adjacent edges and the outline in two perpendicular views |
| Rounded, asymmetric profile | Prefer the prepared geometry or a simplified trial. For an authored loft, add rings where local errors peak. | Compare cross-sections along multiple axes, especially near corners and transitions |
| Economical, distinctive detail | Retain its geometry in a derived model and reduce less visible surfaces first. | Isolated outline, location and contact with its support |
| Repeated forms | Spend fewer triangles per instance before reducing visible structure. | Count, spacing, width, ground contact and gaps at the ends |

## Derive within the allowance

**Generic rigid build.** Lock registration and derive the entire mapped assembly in `primary-mass`. Allocation favors critical parts and protects island extrema. Compare `inputTriangles`, `outputTriangles` and `recipe` in `.mesh2threejs/derived/primary-mass.json`. A tier named `source-preserve` alone does not establish a source-fidelity request.

**Staged tank build.** With an explicit triangle budget, each stage accounts for verified locked geometry and reserves the cost of later fixed geometry, including applicable repairs. The two mesh stages split the remaining capacity in proportion to the square root of their prepared triangle counts, capped by available geometry. Inspect `recipe.phaseBudget` in the phase manifest and check each trial's `composedTriangles` plus `reservedTriangles` against the effective maximum. Reopen an earlier phase with a reason if later geometry needs more room. Without an explicit budget the staged profile retains its first admissible passing tier.

**Picking a trial.** For generic meshes and explicitly budgeted staged meshes that need reduction, the default ladder tries simplifier error limits of 0.01, 0.05 and 0.15 at the target density. It then tries 90%, 65% and 35% of that density at limits of 0.15, 0.20 and 0.30 respectively. Each trial starts from the prepared geometry. Compare `errorLimit` with measured `simplifierError` where available. Higher simplifier limits allow more edge collapses while all geometry gates stay in force. The pipeline ranks passing trials by measured score, then lower simplifier error, then higher triangle count. Omit `--quality` to use this adaptive search.

**Act on the result.**

1. On `seed-diagnostic-overbudget` or `seed-retained-failing`, read the `derive` response's `reasonCode` and `workorders`. The CLI returns exit code 4. Use `workorders` to retrieve current diagnostics from the bound seed and inspect the quick boards. The broker reports `source: "derive"` and `latestGate: null` for these diagnostics. Generic and explicitly budgeted tank builds refuse to gate a retained diagnostic seed.
2. For repairs, use [declarative data](../schemas/derived-repair.v1.json) in `model/repairs/<phase>.json`. Generic derived repairs belong to `primary-mass`. Reopen that phase with a reason if locked. Derive again after changing a repair. Replacing the seed clears the prior candidate identity and invalidates review and replay. Report an infeasible ceiling and the failing constraints if no faithful trial fits.
3. After `seed-passing`, run `gate`, inspect the quick comparison and resolve failures before locking. Only current passing gate evidence permits a lock. For the generic assembly, gate and lock `primary-mass`, `attachments`, `identity-features` and `style-complexity` in order.

## Read every overlap

The broker operation is `render-quick`. The unbound equivalent is `node dist/cli.js render workspaces/housing-mid --phase active --quick`. The CLI accepts a current gated candidate or a verified retained diagnostic seed. Quick boards are diagnostics only.

The left panel is the oracle, the middle is the candidate and the right compares the same camera rays. **Blue** is missing geometry. **Orange** is excess. **Gray** indicates shared coverage within the depth tolerance. **Yellow** indicates shared coverage with a surface depth difference greater than one projected vertical pixel. Orthographic views use a fixed tolerance in object units. In quick perspective the tolerance is `metrics.tolerance.perOracleDepth` multiplied by the oracle camera depth at each pixel.

Match each entry by `cameraId` in `render-manifest.json` → `comparisonBoards` (side, front, plan) or `quick-manifest.json` → `boards` (also perspective). Its `metrics` describe the same pixels as the overlap panel.

- `pixels` and `fractionOfUnion` quantify missing, excess, shared and depth-difference areas. `silhouetteIou` includes both gray and yellow pixels in the intersection.
- `depthMismatchFractionOfIntersection` gives the yellow fraction of the intersection. `depthMaeObjectUnits` and `depthMaxObjectUnits` give mean absolute and maximum depth error across the entire intersection. All three are `null` if there is no intersection.
- These measurements guide inspection without an automatic pass threshold. Opposing blue and orange bands suggest displacement. A yellow patch inside a matching outline suggests a recess, slope or thickness difference. Check the perpendicular view before deciding.

For each important discrepancy, identify the semantic part and view, measure the worst location, change one coherent group and compare again in the same frame. Never align the candidate independently to hide the displacement. The isolated critical mesh check requires at least 90% intersection over union in side, front and plan, and bounds-center offsets of at most 1% of the feature's largest span on each axis. Also inspect lower edges, joins and, where applicable, poses at both limits. A good silhouette can conceal contact and winding errors.

Before user inspection, refresh `review-ready`, report the full capture paths and inspect the hashed side, front and plan boards alongside region diagnostics and the turntable. Only a human can approve the trusted review. Start the optional viewer only after explicit approval.

## What the Panzer revisions showed

The [issue history](https://github.com/kraghhh/panzer/issues) was screened through #435, covering 79 open and 356 closed issues plus 7,296 comments. The investigation used text screening and targeted thread inspection. It did not inspect every attachment. The [model playbook](https://github.com/kraghhh/panzer/blob/0f9a72c2c573cd0ad102480a4a4b73a3c578d401/docs/model-playbook.md#L51-L139), model sources at that revision and earlier commits supplied the version comparisons. Links require repository access. Numbers below are historical reports or saved diagnostics. The Panzer meshes were not rerun here.

| Feedback and revision | Lesson for a new build |
| --- | --- |
| [#9](https://github.com/kraghhh/panzer/issues/9#issuecomment-5938315483) describes a measured hand rebuild. [#77's early feedback](https://github.com/kraghhh/panzer/issues/77#issuecomment-5956168043) was positive, yet [later sections](https://github.com/kraghhh/panzer/issues/77#issuecomment-5964426978) showed a local half-width of 0.77 versus 0.66 m despite similar overall dimensions. | Measure local stations before calling a recognizable first pass faithful. The history does not establish a first-pass success rate. |
| [#213 first version](https://github.com/kraghhh/panzer/commit/c0efa62594045c4d49560b4869ea56656ea552da) rebuilt a 610k-triangle input in 5,522 triangles. A [roof correction](https://github.com/kraghhh/panzer/commit/7411ce55f8d97159b737598600f1565a8b9bbdbe) and [later profile measurements](https://github.com/kraghhh/panzer/commit/ee027bc3754a7b7af6c3187af2d0678b6b2026e9) changed the shape within the same budget. | Check height and slope against the oracle before interpreting a profile from style cues. |
| [#77](https://github.com/kraghhh/panzer/commit/f4ccb86877485792e44bb2271992ab50352e9cc9) simplified one difficult region directly. Elsewhere, [fitting planes](https://github.com/kraghhh/panzer/commit/3288f2844ca37c0a39951aba13760c7d498c26b6) cut a subassembly from 424 to 272 triangles and reduced near-coplanar facet noise. [#286](https://github.com/kraghhh/panzer/issues/286#issuecomment-6590575058) also favored measured planes. | Choose per part. Neither approach calls for modeling every detail manually and then stripping the entire asset. |
| [#297](https://github.com/kraghhh/panzer/commit/6fb8ebfbb9d251f03adc3b1621c5aab379f66f69) increased sampling from five to nine rings after 17–20 cm corner errors. The [retained model notes](https://github.com/kraghhh/panzer/blob/0f9a72c2c573cd0ad102480a4a4b73a3c578d401/client/src/t34-model.ts#L464-L478) describe the station checks. [Whole-scene overlap](https://github.com/kraghhh/panzer/issues/297#issuecomment-6783225598) also exposed 46 versus 59 cm wheel widths despite centers matching within 1 cm. | Reserve geometry for high-curvature regions. On a tank model, compare wheel widths as well as centers. |
| [#333 saved comparison](https://github.com/kraghhh/panzer/blob/0f9a72c2c573cd0ad102480a4a4b73a3c578d401/renders/t34-s54-333/oracle-r3.json) showed isolated side IoU of 0.9305 and top IoU of 0.9816. [#227](https://github.com/kraghhh/panzer/issues/227#issuecomment-6293351498) used a surface check for a misplaced attachment. | Inspect the weakest projection and verify actual contact. |

The following issue groups include adjacent modeling context.

- Initial assets and planning — #9, #26, #77, #160, #161 (planning), #213, #239, #286.
- Shape corrections — #175, #176, #214, #216, #227, #244, #272, #292, #297, #325, #341, #345, #347.
- Variants and shared geometry — #20, #162, #171, #173, #174, #333, #337, #346.
- Attachments, articulation, appearance, ground contact and performance — #83, #120, #217, #255, #302, #327, #328, #342, #361, #396, #404, #426.
