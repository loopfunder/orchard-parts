# Orchard Street Parts

Orchard Street Parts is a collaborative 3D street project for 103 Orchard Street where contributors model architectural and street elements in Blender and submit them as self-contained embedded glTF 2.0 text bundles (`parts/<id>/part.gltf` and `parts/<id>/part.json`).

Every accepted part is verified automatically by a deterministic pure-Node checker (zero network, under 20 seconds, never executing or importing contributed files) and placed into the interactive walkable street (`index.html`) with the maker's handle on its street plate and in the street's credits list.

## What is inside

- **`index.html` & `src/`**: Static, dependency-free 3D street viewer built on vendored Three.js (`vendor/three.mjs`). Walk the sidewalk or orbit the facade, click placed part plates, or click open slot outlines to open the corresponding desk ticket. Includes live desk activity and build replay.
- **`parts/<id>/`**: Placed Rung 1 text bundles (`part.gltf` and `part.json` only, 2 files, at most 2 MiB total). Ships with four headless Blender seed parts:
  - `a001` (starter, light effort): Corner Cast-Iron Kerb Bollards
  - `a002` (standard, standard effort): Level 1 Dressed Brownstone Window Bay
  - `a003` (showcase, heavy effort): Lower Fire-Escape Balcony Bay
  - `a026` (standard, standard effort): Brownstone Tenement Entry Stoop
- **`desk/items/a001.json` .. `a030.json`**: Thirty Orchard Street tickets covering stoop, cornices, fire escapes, awning, shopfront bays, entrance door, fanlight transom, window bays, hydrant, street lamp, bench, bike rack, tree pit grate, wall standpipe, sign bracket, cellar hatch, bollards, mailbox, granite kerb, and areaway rail.
- **`tools/blender/`**: Headless Blender export helper (`export_part.py`), four readable seed modelling scripts (`seeds/`), and headless Cycles shot renderer (`render_shots.py`).
- **`tools/desk-check/`**: Hardened Rung 1 bundle kit (`gate.mjs`, `sandbox.mjs`, `final.mjs`, `local.mjs`, `receipt.mjs`) and the pure-Node glTF geometry checker (`street-part.mjs`, `lib/glb-geometry.mjs`).
- **`shots/` & `thumbs/`**: Headless Blender renders of the full street (`shots/world.jpg`, `shots/street.mp4`), studio renders of each seed (`shots/parts/*.jpg`), and deterministic SVG blueprints for every slot (`thumbs/*.svg`).

## Local commands

```sh
# Run the full test suite (checker, witnesses, cross-check oracle, gate, sandbox, workflows)
npm test

# Verify a single part bundle locally
node tools/desk-check/local.mjs parts/a001

# Rebuild the published street index and SVG thumbnails
npm run registry

# Serve the static street locally
npm run serve
```

## Documentation

- [CONTRIBUTING.md](./CONTRIBUTING.md) — Blender export command, local checker command, and Rung 1 bundle submission format.
- [docs/FORMAT.md](./docs/FORMAT.md) — Exact embedded glTF 2.0 and `part.json` format rules.
- [docs/QUALITY.md](./docs/QUALITY.md) — Tier triangle budgets, the not-blocky normal floor, and calibration numbers.

## Licensing

Code is licensed under Apache-2.0 (`LICENSE`). Contributed 3D street parts are licensed under `CC0-1.0` or `CC-BY-4.0` as declared in each bundle's `part.json` (`LICENSE-ASSETS`). Vendored Three.js is MIT (`vendor/THREE-LICENSE`).
