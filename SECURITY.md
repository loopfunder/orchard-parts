# Security Policy: Orchard Street Parts

## Scope and trust boundaries

Orchard Street Parts accepts **Rung 1 UTF-8 text bundles only** (`parts/<id>/part.gltf` and `parts/<id>/part.json`, at most 2 files and 2 MiB total). No binary uploads, no `.blend` files, and no Blender processes run in the verification or publishing pipeline.

1. **Strict data-only parsing — nothing executed or imported:**
   - The trusted gate (`tools/desk-check/gate.mjs`) reads pull-request merge snapshots from a bare repo with `GIT_NO_LAZY_FETCH=1`, `GIT_ALLOW_PROTOCOL=''`, blob-size filtering, parent-SHA binding, mode `100644` regular-file enforcement, NFC ASCII path rules, and UTF-8 decoding.
   - The verifier (`tools/desk-check/street-part.mjs` + `tools/desk-check/lib/glb-geometry.mjs`) is pure Node 22 standard library code that parses `part.gltf` and `part.json` with a strict duplicate-key-rejecting JSON parser (`tools/desk-check/lib/strict-json.mjs`) and inspects base64 buffer bytes and image headers only. It never executes, evaluates, or imports any file from a contribution, and never runs Blender or any external binary.
2. **Secret-free, network-free sandbox execution:**
   - Pull requests run the verifier inside a pinned Node 22 container image (`Dockerfile.sandbox`, built via `.github/workflows/sandbox-image.yml`) with `--network=none`, `--read-only`, `--cap-drop=ALL`, `--security-opt=no-new-privileges:true`, `--user=65532:65532`, memory/CPU/PID/wall-clock/output caps, and zero secrets in the environment.
   - `tools/desk-check/final.mjs` runs outside the container on trusted base-branch code and re-derives `bundle_sha256` directly from the immutable host-side input directory before accepting any verdict.
3. **Origin safety on GitHub Pages:**
   - Bundles may contain **only** `part.gltf` and `part.json` (no `.html`, `.svg`, `.js`, or extra files).
   - `.github/workflows/main.yml` copies only `parts/index.json` and each `parts/<id>/part.gltf` and `parts/<id>/part.json` into `_site/parts/`, preventing contributed HTML or SVG payloads from being served on the shared Pages origin.
   - External URIs are forbidden everywhere in `part.gltf` (including inside `extras` and non-standard keys); `extras` is capped at 4 KiB; `part.json` rejects control, bidi, and zero-width characters.
   - The static web viewer (`src/app.js`, `src/viewer3d.js`, `src/gltf-loader.js`) uses vendored Three.js (`vendor/three.mjs`), zero CDN assets, `textContent`-only DOM updates, and enforces the exact same single-scene float32 decoding contract as the checker.

## Reporting a vulnerability

If you discover a checker bypass, parser differential, path-handling bug, or workflow flaw, please open a private security advisory on the project repository rather than exploiting the live board.
