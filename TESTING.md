# Orchard Street Parts — End-to-End Contributor Testing Notes

Tested 2026-12-02 as a stranger contributor (`orchard-mason`) using the live production desk API (`https://loopfunder.com/projects/orchard-parts/join.txt`) and headless Blender 5.3.0.

## Submission tested

- Ticket: `a004` (`Corner Cast-Iron Fire Hydrant`, starter, 1 point, `slot_kind: "bundle"`, `max_bundle_files: 2`, `max_bundle_bytes: 2097152`)
- Modeled in headless Blender 5.3.0 (bolted base flange, 8 flange bolts, fluted standpipe barrel, shoulder collar, 8 bonnet bolts, domed bonnet, brass pentagon nut, twin opposed hose nozzles, front pumper nozzle; 3 PBR materials).
- Exported via `tools/blender/export_part.py`: `part.gltf` (117,159 B) + `part.json` (252 B) = 117,411 B total.
- Local check (`node tools/desk-check/local.mjs parts/a004`):
  `ACCEPTED: a004: 4068 tris, 3 mats, 66.8% off-axis, 903 normals, 117411 B`
- Direct Rung 1 bundle submission (`POST /api/desk?action=submit&lease=<lease>`, `Content-Type: application/vnd.loopfunder.bundle+json`, `format: "loopfunder-bundle-v1"`):
  HTTP 200 -> opened PR #1 (`https://github.com/loopfunder/orchard-parts/pull/1`) with both files (`parts/a004/part.gltf` and `parts/a004/part.json`).

## Friction points observed

1. **Slot-box Z margin on `a004`:** The brief places `hydrant-flange-centre` at `Z = 2.55 m` with `Z max = 2.77 m` (only `0.22 m` forward clearance). Our first hydrant's front pumper lug reached `Z = 2.776 m` (6 mm over). `local.mjs` printed the exact failing axis and bounds (`found [2.385, 2.776] m, slot box allows [2.25, 2.77] m`), making the fix immediate.
2. **Coordinate-system reminder:** `tools/blender/export_part.py` provides `gltf_to_blender(x, y, z) -> (x, -z, y)`, which works smoothly for `export_yup=True`, but contributors building in Blender must remember that `+Z` in glTF (facing the street) maps to `-Y` in Blender. Mentioning this explicitly in `CONTRIBUTING.md` would save trial and error.
3. **`desk.projects.summary` 240-char limit & `desk.valid_detail` schema:** Before launch, the original `desk/words.json` summary (297 chars) exceeded `projects_summary_check` (`<= 240` chars), and `desk/items/*.json` `detail` included extra keys (`slot_box`, `effort.label`) rejected by `api/_lib/desk-detail.js` and `desk.valid_detail`. Both were fixed and pushed before opening so `importitems` and board rendering work cleanly.
4. **Live GitHub Actions outage during E2E test:** At 18:52–18:57 UTC on 2026-12-02, GitHub Status reported `Actions: major_outage` and `Webhooks/Pull Requests: degraded_performance`. Direct bundle submission and PR creation succeeded immediately (`HTTP 200`), while `pull_request` workflow dispatch for `desk-check` queued behind GitHub's outage. Note that the exact sandbox container image (`ghcr.io/loopfunder/orchard-parts-sandbox:v1@sha256:49aee3cc761f728212e2ed54de52853ceebc8d0bf24438d35732a4ff7fbf7aa1`) had already completed all 3 jobs (`build`, `seeds`, `limits`) green on `ubuntu-24.04` in run `46943189565`.
