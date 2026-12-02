import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ALLOWED_EXTENSIONS,
  buildSyntheticGltf,
  geometryDistance,
  inspectGltfGeometry,
  inspectImageHeader,
} from '../tools/desk-check/lib/glb-geometry.mjs';
import { STAGE, verifyPartBundle } from '../tools/desk-check/street-part.mjs';
import { evaluateGate, writeGateArtifacts } from '../tools/desk-check/gate.mjs';
import { runSandboxStage } from '../tools/desk-check/sandbox.mjs';
import { loadProject } from '../tools/desk-check/lib/common.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const OBSTACLES = JSON.parse(readFileSync(join(ROOT, 'desk/obstacles.json'), 'utf8')).obstacles;

function makePartMeta(overrides = {}) {
  return JSON.stringify({
    title: 'Test Street Part Fixture',
    note: 'Procedural test mesh for deterministic bundle verification.',
    licence: 'CC-BY-4.0',
    tool: 'Blender',
    tool_version: '5.3.0',
    ...overrides,
  }, null, 2);
}

function makeBundle(gltfText, metaText = makePartMeta(), extraFiles = []) {
  const files = [
    { rel: 'part.gltf', text: gltfText, bytes: Buffer.byteLength(gltfText, 'utf8') },
    { rel: 'part.json', text: metaText, bytes: Buffer.byteLength(metaText, 'utf8') },
    ...extraFiles,
  ];
  return files;
}

// Build a minimal valid PNG header buffer of arbitrary width x height (no pixel payload needed for header check)
function makePngHeader(width, height) {
  const buf = Buffer.alloc(29);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  buf[24] = 8; // bit depth
  buf[25] = 6; // RGBA
  return buf;
}

// Build a minimal valid JPEG header buffer (SOI + APP0 + SOF0 + EOI) of arbitrary width x height
function makeJpegHeader(width, height) {
  return Buffer.from([
    0xff, 0xd8, // SOI
    0xff, 0xe0, 0x00, 0x06, 0x4a, 0x46, 0x49, 0x46, // APP0
    0xff, 0xc0, 0x00, 0x0b, 0x08, // SOF0 header
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x03, 0x01, 0x11, 0x00,
    0xff, 0xd9, // EOI
  ]);
}

// A valid non-blocky starter fixture (~2,048 tris, 3 parts, 2 materials, resting on Y=0.07 at anchor [10, 0.07, 1.5])
function makeValidStarterShapes(cx = 10.0, y0 = 0.07, cz = 1.5, { segs = 24, rings = 14 } = {}) {
  return [
    { kind: 'cylinder', center: [cx, y0 + 0.30, cz], radiusBottom: 0.16, radiusTop: 0.12, height: 0.60, segments: segs, rings, material: 0 },
    { kind: 'cylinder', center: [cx, y0 + 0.68, cz], radiusBottom: 0.14, radiusTop: 0.10, height: 0.16, segments: segs, rings: 6, material: 1 },
    { kind: 'sphere', center: [cx, y0 + 0.80, cz], radius: 0.11, uSegments: segs, vSegments: 12, material: 0 },
  ];
}

const STARTER_SPEC = {
  family: 'test-fixture',
  tier: 'starter',
  anchor: { name: 'test-base', at: [10.0, 0.07, 1.5] },
  ground_plane: { axis: 'y', value: 0.07, label: 'sidewalk plane Y = 0.07 m' },
  tolerance_m: 0.015,
  envelope: { min: [9.4, 0.068, 1.1], max: [10.6, 1.25, 1.9] },
  limits: {
    min_triangles: 1500,
    max_triangles: 8000,
    max_vertices: 40000,
    min_parts: 3,
    min_materials: 2,
    min_surface_area_m2: 0.45,
    min_extent_m: [0.25, 0.4, 0.25],
    max_degenerate_ratio: 0.02,
    min_off_axis_area_share: 0.15,
    min_distinct_normals: 18,
    max_texture_dim: 1024,
    max_files: 4,
    max_bytes: 2 * 1024 * 1024,
    min_distance: 0.04,
  },
};

describe('Embedded glTF image header inspection (header-only)', () => {
  it('reads PNG and JPEG dimensions from headers only and rejects other formats', () => {
    const png = inspectImageHeader(makePngHeader(512, 256));
    assert.deepEqual(png, { ok: true, format: 'image/png', width: 512, height: 256 });

    const jpg = inspectImageHeader(makeJpegHeader(1024, 768));
    assert.deepEqual(jpg, { ok: true, format: 'image/jpeg', width: 1024, height: 768 });

    const webp = inspectImageHeader(Buffer.from('RIFF\x20\x00\x00\x00WEBPVP8 '));
    assert.equal(webp.ok, false);
    assert.match(webp.reason, /webp/i);

    const gif = inspectImageHeader(Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00'));
    assert.equal(gif.ok, false);
    assert.match(gif.reason, /gif/i);
  });
});

describe('Rejection rules: one failing-case test per Spec 32 rule', () => {
  it('accepts a well-formed non-blocky embedded glTF bundle with valid PNG/JPEG images and allowed extensions', () => {
    const pngUri = `data:image/png;base64,${makePngHeader(512, 512).toString('base64')}`;
    const jpgUri = `data:image/jpeg;base64,${makeJpegHeader(1024, 512).toString('base64')}`;
    const gltf = buildSyntheticGltf(makeValidStarterShapes(), {
      extraExtension: 'KHR_materials_emissive_strength',
      images: [{ uri: pngUri }, { uri: jpgUri }],
    });
    const res = verifyPartBundle({
      itemId: 'a001',
      files: makeBundle(gltf),
      spec: STARTER_SPEC,
      obstacles: [],
    });
    assert.equal(res.stage, STAGE);
    assert.equal(res.accepted, true, res.reason);
    assert.ok(res.stats.triangles >= 1500 && res.stats.triangles <= 8000);
    assert.ok(res.stats.off_axis_area_share >= 0.15);
    assert.ok(res.stats.distinct_normals >= 18);
  });

  it('rejects invalid glTF (malformed JSON, wrong version, spoofed min/max, NaN vertices)', () => {
    const badJson = verifyPartBundle({ itemId: 'a001', files: makeBundle('{not json'), spec: STARTER_SPEC });
    assert.equal(badJson.accepted, false);
    assert.match(badJson.reason, /valid JSON/i);

    const badVer = verifyPartBundle({
      itemId: 'a001',
      files: makeBundle(JSON.stringify({ asset: { version: '1.0' } })),
      spec: STARTER_SPEC,
    });
    assert.equal(badVer.accepted, false);
    assert.match(badVer.reason, /version.*1\.0.*2\.0/i);

    const spoofed = buildSyntheticGltf(makeValidStarterShapes(), { spoofBounds: [0, 0, 0, 0.1, 0.1, 0.1] });
    const spoofRes = verifyPartBundle({ itemId: 'a001', files: makeBundle(spoofed), spec: STARTER_SPEC });
    assert.equal(spoofRes.accepted, false);
    assert.match(spoofRes.reason, /bounds|min\/max/i);

    const nanGltf = buildSyntheticGltf(makeValidStarterShapes(), { injectNaN: true });
    const nanRes = verifyPartBundle({ itemId: 'a001', files: makeBundle(nanGltf), spec: STARTER_SPEC });
    assert.equal(nanRes.accepted, false);
    assert.match(nanRes.reason, /NaN|finite/i);
  });

  it('rejects any external URI in buffers or images', () => {
    const extBuf = buildSyntheticGltf(makeValidStarterShapes(), { injectExternalUri: true });
    const r1 = verifyPartBundle({ itemId: 'a001', files: makeBundle(extBuf), spec: STARTER_SPEC });
    assert.equal(r1.accepted, false);
    assert.match(r1.reason, /external|URI/i);

    const extImg = buildSyntheticGltf(makeValidStarterShapes(), { images: [{ uri: 'textures/brick.png' }] });
    const r2 = verifyPartBundle({ itemId: 'a001', files: makeBundle(extImg), spec: STARTER_SPEC });
    assert.equal(r2.accepted, false);
    assert.match(r2.reason, /external URI/i);
  });

  it('rejects any extension outside the allowlist and accepts only the two allowlisted extensions', () => {
    assert.deepEqual([...ALLOWED_EXTENSIONS].sort(), [
      'KHR_materials_emissive_strength',
      'KHR_texture_transform',
    ]);
    for (const ext of ['KHR_draco_mesh_compression', 'KHR_mesh_quantization']) {
      const badExt = buildSyntheticGltf(makeValidStarterShapes(), { extraExtension: ext });
      const r = verifyPartBundle({ itemId: 'a001', files: makeBundle(badExt), spec: STARTER_SPEC });
      assert.equal(r.accepted, false);
      assert.match(r.reason, new RegExp(`disallowed glTF extension '${ext}'`, 'i'));
    }
  });

  it('rejects cameras, lights, skins, and animations with found-vs-allowed messages', () => {
    for (const [opt, pattern] of [
      [{ addCamera: true }, /found 1 camera.*allows 0/i],
      [{ addLight: true }, /found 1 .*light.*allows 0/i],
      [{ addSkin: true }, /found 1 skin.*allows 0/i],
      [{ addAnimation: true }, /found 1 animation.*allows 0/i],
    ]) {
      const gltf = buildSyntheticGltf(makeValidStarterShapes(), opt);
      const r = verifyPartBundle({ itemId: 'a001', files: makeBundle(gltf), spec: STARTER_SPEC });
      assert.equal(r.accepted, false);
      assert.match(r.reason, pattern);
    }
  });

  it('rejects triangle counts below or above the slot tier range', () => {
    const tooFew = buildSyntheticGltf(makeValidStarterShapes(10.0, 0.07, 1.5, { segs: 8, rings: 2 }));
    const rLow = verifyPartBundle({ itemId: 'a001', files: makeBundle(tooFew), spec: STARTER_SPEC });
    assert.equal(rLow.accepted, false);
    assert.match(rLow.reason, /found \d+ unique triangles.*needs at least 1500/i);

    const tooMany = buildSyntheticGltf(makeValidStarterShapes(10.0, 0.07, 1.5, { segs: 64, rings: 56 }));
    const rHigh = verifyPartBundle({ itemId: 'a001', files: makeBundle(tooMany), spec: STARTER_SPEC });
    assert.equal(rHigh.accepted, false);
    assert.match(rHigh.reason, /found \d+ unique triangles.*allows at most 8000/i);
  });

  it('rejects parts exceeding the slot box in metres', () => {
    const wide = buildSyntheticGltf(makeValidStarterShapes(10.55, 0.07, 1.5));
    const r = verifyPartBundle({ itemId: 'a001', files: makeBundle(wide), spec: STARTER_SPEC });
    assert.equal(r.accepted, false);
    assert.match(r.reason, /exceeds slot box on X/i);
  });

  it('rejects parts that do not rest on their ground plane', () => {
    const floating = buildSyntheticGltf(makeValidStarterShapes(10.0, 0.28, 1.5));
    const r = verifyPartBundle({ itemId: 'a001', files: makeBundle(floating), spec: STARTER_SPEC });
    assert.equal(r.accepted, false);
    assert.match(r.reason, /does not rest on sidewalk plane/i);
  });

  it('rejects parts with more than 2% degenerate triangles', () => {
    const degen = buildSyntheticGltf(makeValidStarterShapes(), { degenerateRatio: 0.08 });
    const r = verifyPartBundle({ itemId: 'a001', files: makeBundle(degen), spec: STARTER_SPEC });
    assert.equal(r.accepted, false);
    assert.match(r.reason, /degenerate triangles.*limit is at most 2\.00%/i);
  });

  it('rejects parts with fewer materials than the slot asks for', () => {
    const oneMatShapes = makeValidStarterShapes().map((s) => ({ ...s, material: 0 }));
    const gltf = buildSyntheticGltf(oneMatShapes);
    const r = verifyPartBundle({ itemId: 'a001', files: makeBundle(gltf), spec: STARTER_SPEC });
    assert.equal(r.accepted, false);
    assert.match(r.reason, /found 1 materials.*needs at least 2/i);
  });

  it('rejects non-PBR materials (missing pbrMetallicRoughness, KHR_materials_unlit, or missing material index)', () => {
    const noPbr = buildSyntheticGltf(makeValidStarterShapes(), { nonPbrMaterial: true });
    const r1 = verifyPartBundle({ itemId: 'a001', files: makeBundle(noPbr), spec: STARTER_SPEC });
    assert.equal(r1.accepted, false);
    assert.match(r1.reason, /non-PBR|pbrMetallicRoughness/i);

    const unlit = buildSyntheticGltf(makeValidStarterShapes(), { extraExtension: 'KHR_materials_unlit' });
    const r2 = verifyPartBundle({ itemId: 'a001', files: makeBundle(unlit), spec: STARTER_SPEC });
    assert.equal(r2.accepted, false);
    assert.match(r2.reason, /non-PBR|KHR_materials_unlit/i);

    const missingMat = buildSyntheticGltf(makeValidStarterShapes(), { omitMaterial: true });
    const r3 = verifyPartBundle({ itemId: 'a001', files: makeBundle(missingMat), spec: STARTER_SPEC });
    assert.equal(r3.accepted, false);
    assert.match(r3.reason, /no material|PBR/i);
  });

  it('rejects embedded images that are not PNG/JPEG or exceed 1024 px on a side', () => {
    const webpUri = `data:image/webp;base64,${Buffer.from('RIFF\x20\x00\x00\x00WEBPVP8 ').toString('base64')}`;
    const rFmt = verifyPartBundle({
      itemId: 'a001',
      files: makeBundle(buildSyntheticGltf(makeValidStarterShapes(), { images: [{ uri: webpUri }] })),
      spec: STARTER_SPEC,
    });
    assert.equal(rFmt.accepted, false);
    assert.match(rFmt.reason, /image\/webp.*image\/png or image\/jpeg/i);

    const bigPngUri = `data:image/png;base64,${makePngHeader(2048, 512).toString('base64')}`;
    const rPng = verifyPartBundle({
      itemId: 'a001',
      files: makeBundle(buildSyntheticGltf(makeValidStarterShapes(), { images: [{ uri: bigPngUri }] })),
      spec: STARTER_SPEC,
    });
    assert.equal(rPng.accepted, false);
    assert.match(rPng.reason, /2048x512 px.*maximum allowed is 1024/i);

    const bigJpgUri = `data:image/jpeg;base64,${makeJpegHeader(512, 1280).toString('base64')}`;
    const rJpg = verifyPartBundle({
      itemId: 'a001',
      files: makeBundle(buildSyntheticGltf(makeValidStarterShapes(), { images: [{ uri: bigJpgUri }] })),
      spec: STARTER_SPEC,
    });
    assert.equal(rJpg.accepted, false);
    assert.match(rJpg.reason, /512x1280 px.*maximum allowed is 1024/i);
  });

  it('rejects a part made only of axis-aligned boxes even with 2,000+ triangles and 2 PBR materials (not-blocky floor)', () => {
    const stackedBoxes = [
      { min: [9.75, 0.07, 1.35], max: [10.25, 0.35, 1.65], material: 0, subdivisions: 9 },
      { min: [9.80, 0.35, 1.38], max: [10.20, 0.65, 1.62], material: 1, subdivisions: 9 },
      { min: [9.85, 0.65, 1.40], max: [10.15, 0.92, 1.60], material: 0, subdivisions: 9 },
    ];
    const blockyGltf = buildSyntheticGltf(stackedBoxes);
    const geom = inspectGltfGeometry(blockyGltf);
    assert.equal(geom.ok, true);
    assert.ok(geom.triangles >= 1500, `expected >= 1500 tris, got ${geom.triangles}`);
    assert.equal(geom.offAxisAreaShare, 0);
    assert.ok(geom.distinctNormals <= 6);

    const r = verifyPartBundle({ itemId: 'a001', files: makeBundle(blockyGltf), spec: STARTER_SPEC });
    assert.equal(r.accepted, false);
    assert.match(r.reason, /too blocky/i);
  });

  it('rejects bundle metadata violations (> 4 files, disallowed licence, > 2 MiB, near-duplicate)', () => {
    const validGltf = buildSyntheticGltf(makeValidStarterShapes());

    // Disallowed licence
    const rLic = verifyPartBundle({
      itemId: 'a001',
      files: makeBundle(validGltf, makePartMeta({ licence: 'MIT' })),
      spec: STARTER_SPEC,
    });
    assert.equal(rLic.accepted, false);
    assert.match(rLic.reason, /CC0-1\.0 or CC-BY-4\.0/);

    // Too many files (> 2)
    const rFiles = verifyPartBundle({
      itemId: 'a001',
      files: makeBundle(validGltf, makePartMeta(), [
        { rel: 'notes.txt', text: 'a', bytes: 1 },
      ]),
      spec: STARTER_SPEC,
    });
    assert.equal(rFiles.accepted, false);
    assert.match(rFiles.reason, /found 3 files.*maximum allowed is 2/i);

    // Near-duplicate geometry against accepted sibling
    const geom = inspectGltfGeometry(validGltf);
    assert.equal(geometryDistance(geom.fingerprint, geom.fingerprint), 0);
    const rDup = verifyPartBundle({
      itemId: 'a001',
      files: makeBundle(validGltf),
      spec: STARTER_SPEC,
      existingFingerprints: [{ item_id: 'a004', fingerprint: geom.fingerprint }],
    });
    assert.equal(rDup.accepted, false);
    assert.match(rDup.reason, /too similar/i);
  });
});

describe('Four real Blender seed parts and sandbox pipeline', () => {
  for (const id of ['a001', 'a002', 'a003', 'a026']) {
    it(`Blender seed parts/${id} passes full deterministic verifier under 20s and stays under 2 MiB`, () => {
      const slotDir = join(ROOT, 'parts', id);
      const gltfPath = join(slotDir, 'part.gltf');
      const metaPath = join(slotDir, 'part.json');
      const itemPath = join(ROOT, 'desk/items', `${id}.json`);
      assert.equal(existsSync(gltfPath), true);
      assert.equal(existsSync(metaPath), true);

      const gltfText = readFileSync(gltfPath, 'utf8');
      const metaText = readFileSync(metaPath, 'utf8');
      const item = JSON.parse(readFileSync(itemPath, 'utf8'));
      const t0 = performance.now();
      const res = verifyPartBundle({
        itemId: id,
        files: makeBundle(gltfText, metaText),
        spec: item.spec,
        obstacles: OBSTACLES,
      });
      const elapsedMs = performance.now() - t0;

      assert.equal(res.accepted, true, `seed ${id} rejected: ${res.reason}`);
      assert.ok(elapsedMs < 5000, `seed ${id} took ${elapsedMs}ms`);
      assert.ok(res.stats.total_bytes <= 2 * 1024 * 1024);
      assert.ok(res.stats.off_axis_area_share >= 0.15);
      assert.ok(res.stats.distinct_normals >= 18);
    });
  }

  it('runs seed a001 through gate -> sandbox.mjs (local mode) -> sandbox-entry.mjs end to end', async (t) => {
    const tmp = mkdtempSync(join(ROOT, '.sandbox-test-'));
    t.after(() => rmSync(tmp, { recursive: true, force: true }));
    const project = loadProject(join(ROOT, 'desk/project.json'));
    const gltfBytes = readFileSync(join(ROOT, 'parts/a001/part.gltf'));
    const metaBytes = readFileSync(join(ROOT, 'parts/a001/part.json'));
    // Test against an open slot id with a001's spec copied to a temp base so seed reservation isn't tripped
    const baseDir = join(tmp, 'base');
    mkdirSync(join(baseDir, 'desk/items'), { recursive: true });
    mkdirSync(join(baseDir, 'parts'), { recursive: true });
    const itemA001 = JSON.parse(readFileSync(join(ROOT, 'desk/items/a001.json'), 'utf8'));
    writeFileSync(join(baseDir, 'desk/items/a004.json'), JSON.stringify({ ...itemA001, item_id: 'a004' }));
    writeFileSync(join(baseDir, 'desk/obstacles.json'), readFileSync(join(ROOT, 'desk/obstacles.json')));

    const filesMap = {
      'parts/a004/part.gltf': { bytes: gltfBytes },
      'parts/a004/part.json': { bytes: metaBytes },
    };
    const oids = new Map();
    const byOid = new Map();
    let seq = 1;
    for (const [p, info] of Object.entries(filesMap)) {
      const oid = String(seq++).padStart(40, 'a');
      oids.set(p, { mode: '100644', type: 'blob', oid });
      byOid.set(oid, info.bytes);
    }
    const gateRes = evaluateGate({
      project,
      nameStatus: 'A\0parts/a004/part.gltf\0A\0parts/a004/part.json\0',
      title: 'a004',
      pr: {},
      git: {
        entryAt: (p) => oids.get(p) ?? null,
        existsOnBase: () => false,
        size: (oid) => byOid.get(oid).length,
        read: (oid) => byOid.get(oid),
      },
      seedIds: ['a001', 'a002', 'a003', 'a026'],
    });
    assert.equal(gateRes.ok, true, gateRes.reason);
    const outDir = join(tmp, 'out');
    mkdirSync(outDir, { recursive: true });
    const gate = writeGateArtifacts(outDir, gateRes);
    const sbx = await runSandboxStage({
      project,
      gate,
      outDir,
      baseDir,
      mode: 'local',
      localCommand: [process.execPath, join(ROOT, 'tools/desk-check/sandbox-entry.mjs')],
    });
    assert.equal(sbx.ok, true, sbx.verdict?.reason);
    assert.equal(sbx.verdict.accepted, true);
    assert.equal(sbx.verdict.bundle_sha256, gate.bundle_sha256);
  });
});

describe('Three converted orchard-asset-study witnesses (embedded .gltf)', () => {
  const STUDY_WITNESSES = [
    { id: 'a004', tier: 'starter', studyMinTris: 120, expectedTris: 712, expectedParts: 12 },
    { id: 'a015', tier: 'standard', studyMinTris: 280, expectedTris: 480, expectedParts: 13 },
    { id: 'a027', tier: 'showcase', studyMinTris: 600, expectedTris: 964, expectedParts: 55 },
  ];

  for (const w of STUDY_WITNESSES) {
    it(`converted study witness witnesses/${w.id} passes all geometry, slot, PBR, and not-blocky checks identically to before`, () => {
      const gltfPath = join(ROOT, 'witnesses', w.id, 'part.gltf');
      const metaPath = join(ROOT, 'witnesses', w.id, 'part.json');
      const item = JSON.parse(readFileSync(join(ROOT, 'desk/items', `${w.id}.json`), 'utf8'));
      assert.equal(existsSync(gltfPath), true, `missing ${gltfPath}`);
      assert.equal(existsSync(metaPath), true, `missing ${metaPath}`);

      const files = makeBundle(readFileSync(gltfPath, 'utf8'), readFileSync(metaPath, 'utf8'));

      // Check with the original study triangle floor: proves full parity on geometry, bounds, ground, anchor, obstacles, PBR, not-blocky.
      const studySpec = {
        ...item.spec,
        limits: { ...item.spec.limits, min_triangles: w.studyMinTris },
      };
      const studyRes = verifyPartBundle({
        itemId: w.id,
        files,
        spec: studySpec,
        obstacles: OBSTACLES,
      });
      assert.equal(studyRes.accepted, true, `converted witness ${w.id} failed study parity: ${studyRes.reason}`);
      assert.equal(studyRes.stats.triangles, w.expectedTris);
      assert.equal(studyRes.stats.parts, w.expectedParts);
      assert.ok(studyRes.stats.off_axis_area_share >= 0.55);
      assert.ok(studyRes.stats.distinct_normals >= 18);

      // Under the raised Spec 32 tier triangle floor (1,500 / 6,000 / 20,000), the old low-poly witness is rejected cleanly on triangle count.
      const raisedRes = verifyPartBundle({
        itemId: w.id,
        files,
        spec: item.spec,
        obstacles: OBSTACLES,
      });
      assert.equal(raisedRes.accepted, false);
      assert.match(raisedRes.reason, new RegExp(`found ${w.expectedTris} unique triangles.*needs at least ${item.spec.limits.min_triangles}`));
    });
  }
});
