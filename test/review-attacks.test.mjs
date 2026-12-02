// Failing-case regression tests for every must-fix and should-fix attack from the independent review,
// plus checker-vs-page-loader 1 mm world-bounds parity across all accepted seeds.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as THREE from '../vendor/three.mjs';
import { parseGltfJsonToThreeGroup } from '../src/gltf-loader.js';
import { buildSyntheticGltf, inspectGltfGeometry } from '../tools/desk-check/lib/glb-geometry.mjs';
import { loadExistingPartsContext, verifyPartBundle } from '../tools/desk-check/street-part.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const OBSTACLES = JSON.parse(readFileSync(join(ROOT, 'desk/obstacles.json'), 'utf8')).obstacles;
const A004_SPEC = JSON.parse(readFileSync(join(ROOT, 'desk/items/a004.json'), 'utf8')).spec;

const VALID_META = JSON.stringify({
  title: 'Test Hydrant',
  note: 'A hydrant used to verify review attack fixes.',
  licence: 'CC0-1.0',
  tool: 'Blender',
  tool_version: '5.3.0',
});

function makeValidHydrantShapes(cx = 18.75, y0 = 0.07, cz = 2.55, { segs = 24, rings = 14 } = {}) {
  return [
    { kind: 'cylinder', center: [cx, y0 + 0.30, cz], radiusBottom: 0.18, radiusTop: 0.12, height: 0.60, segments: segs, rings, material: 0 },
    { kind: 'cylinder', center: [cx, y0 + 0.68, cz], radiusBottom: 0.14, radiusTop: 0.10, height: 0.16, segments: segs, rings: 6, material: 1 },
    { kind: 'sphere', center: [cx, y0 + 0.80, cz], radius: 0.11, uSegments: segs, vSegments: 12, material: 0 },
  ];
}

function checkA004(gltfText, { extraFiles = [], meta = VALID_META, obstacles = OBSTACLES } = {}) {
  const files = [
    { rel: 'part.gltf', text: gltfText, bytes: Buffer.byteLength(gltfText, 'utf8') },
    { rel: 'part.json', text: meta, bytes: Buffer.byteLength(meta, 'utf8') },
    ...extraFiles.map(([rel, text]) => ({ rel, text, bytes: Buffer.byteLength(text, 'utf8') })),
  ];
  return verifyPartBundle({
    itemId: 'a004',
    files,
    spec: A004_SPEC,
    obstacles,
    bundleSha256: 'test',
  });
}

describe('Must-fix 1: strict 2-file bundle allowlist & Pages publish allowlist', () => {
  it('rejects extra HTML, nested HTML, and SVG files in a bundle', () => {
    const valid = buildSyntheticGltf(makeValidHydrantShapes());
    for (const extra of [
      ['x.html', '<script>alert(document.domain)</script>'],
      ['sub/index.html', '<script>alert(1)</script>'],
      ['evil.svg', '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'],
    ]) {
      const res = checkA004(valid, { extraFiles: [extra] });
      assert.equal(res.accepted, false, `extra file ${extra[0]} must be rejected`);
      assert.match(res.reason, /maximum allowed is 2|only part\.gltf and part\.json/i);
    }
  });

  it('main.yml publishes only parts/index.json and part.gltf/part.json plus docs and CONTRIBUTING.md', () => {
    const wf = readFileSync(join(ROOT, '.github/workflows/main.yml'), 'utf8');
    assert.doesNotMatch(wf, /cp -R[^\n]*\bparts\b/);
    assert.match(wf, /cp parts\/index\.json _site\/parts\/index\.json/);
    assert.match(wf, /cp "\$dir\/part\.gltf" "\$dir\/part\.json"/);
    assert.match(wf, /CONTRIBUTING\.md/);
    assert.match(wf, /\bdocs\b/);
  });
});

describe('Must-fix 2: single scene graph & checker/loader agreement', () => {
  it('rejects missing scenes (parent 0.001 x child 1000) in both checker and page loader', () => {
    const d = JSON.parse(buildSyntheticGltf(makeValidHydrantShapes()));
    delete d.scene;
    delete d.scenes;
    d.nodes = [
      { children: [1], scale: [0.001, 0.001, 0.001] },
      { mesh: 0, scale: [1000, 1000, 1000] },
    ];
    const txt = JSON.stringify(d);
    const res = checkA004(txt);
    assert.equal(res.accepted, false);
    assert.match(res.reason, /found 0 scene\(s\).*exactly 1 scene/i);
    assert.throws(() => parseGltfJsonToThreeGroup(txt), /exactly 1 scene/i);
  });

  it('rejects multi-parent nodes and unreachable orphan nodes', () => {
    const dMulti = JSON.parse(buildSyntheticGltf(makeValidHydrantShapes()));
    dMulti.nodes = [{ children: [1] }, { mesh: 0 }];
    dMulti.scenes = [{ nodes: [0, 1] }];
    const rMulti = checkA004(JSON.stringify(dMulti));
    assert.equal(rMulti.accepted, false);
    assert.match(rMulti.reason, /more than one parent|cycle/i);

    const dOrphan = JSON.parse(buildSyntheticGltf(makeValidHydrantShapes()));
    dOrphan.nodes.push({});
    const rOrphan = checkA004(JSON.stringify(dOrphan));
    assert.equal(rOrphan.accepted, false);
    assert.match(rOrphan.reason, /unreachable from scene 0/i);
  });
});

describe('Must-fix 3: drop KHR_mesh_quantization & verify 1 mm checker-vs-page-loader parity', () => {
  it('rejects KHR_mesh_quantization normalized uint16 positions in both checker and page loader', () => {
    const d = JSON.parse(buildSyntheticGltf(makeValidHydrantShapes()));
    const raw = Buffer.from(d.buffers[0].uri.split(',')[1], 'base64');
    const lo = [18.36, 0.07, 2.26];
    const span = [0.78, 0.94, 0.50];
    let off = raw.length;
    const extra = [];
    for (const prim of d.meshes[0].primitives) {
      const acc = d.accessors[prim.attributes.POSITION];
      const view = d.bufferViews[acc.bufferView];
      const q = Buffer.alloc(acc.count * 8);
      const mn = [65535, 65535, 65535];
      const mx = [0, 0, 0];
      for (let i = 0; i < acc.count; i++) {
        for (let k = 0; k < 3; k++) {
          const v = raw.readFloatLE(view.byteOffset + i * 12 + k * 4);
          const u = Math.min(65535, Math.max(0, Math.round(((v - lo[k]) / span[k]) * 65535)));
          q.writeUInt16LE(u, i * 8 + k * 2);
          mn[k] = Math.min(mn[k], u);
          mx[k] = Math.max(mx[k], u);
        }
      }
      d.bufferViews.push({ buffer: 0, byteOffset: off, byteLength: q.length, byteStride: 8 });
      d.accessors.push({ bufferView: d.bufferViews.length - 1, componentType: 5123, normalized: true, count: acc.count, type: 'VEC3', min: mn, max: mx });
      prim.attributes.POSITION = d.accessors.length - 1;
      extra.push(q);
      off += q.length;
    }
    const all = Buffer.concat([raw, ...extra]);
    d.buffers[0] = { byteLength: all.length, uri: `data:application/octet-stream;base64,${all.toString('base64')}` };
    d.extensionsUsed = ['KHR_mesh_quantization'];
    d.extensionsRequired = ['KHR_mesh_quantization'];
    d.nodes[0].translation = lo;
    d.nodes[0].scale = span;

    const txt = JSON.stringify(d);
    const res = checkA004(txt);
    assert.equal(res.accepted, false);
    assert.match(res.reason, /KHR_mesh_quantization/);
    assert.throws(() => parseGltfJsonToThreeGroup(txt), /float32/i);
  });

  it('loads every accepted seed part with src/gltf-loader.js and matches checker bounds within 1 mm', () => {
    for (const id of ['a001', 'a002', 'a003', 'a026']) {
      const txt = readFileSync(join(ROOT, 'parts', id, 'part.gltf'), 'utf8');
      const geom = inspectGltfGeometry(txt);
      assert.equal(geom.ok, true, `${id}: ${geom.reason}`);

      const group = parseGltfJsonToThreeGroup(txt);
      group.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(group);
      const loaderMin = [box.min.x, box.min.y, box.min.z];
      const loaderMax = [box.max.x, box.max.y, box.max.z];
      for (let k = 0; k < 3; k++) {
        assert.ok(Math.abs(loaderMin[k] - geom.bounds.min[k]) <= 0.001, `${id} min[${k}] drift > 1 mm`);
        assert.ok(Math.abs(loaderMax[k] - geom.bounds.max[k]) <= 0.001, `${id} max[${k}] drift > 1 mm`);
      }
    }
  });
});

describe('Must-fix 4 & 7: sandbox-image workflow, honest placeholder digest, and accurate SECURITY.md', () => {
  it('includes sandbox-image.yml and a pinned non-zero sandbox image digest in desk/project.json', () => {
    assert.equal(existsSync(join(ROOT, '.github/workflows/sandbox-image.yml')), true);
    const project = JSON.parse(readFileSync(join(ROOT, 'desk/project.json'), 'utf8'));
    assert.match(project.sandbox.image, /^ghcr\.io\/loopfunder\/orchard-parts-sandbox:v1@sha256:[0-9a-f]{64}$/);
    assert.doesNotMatch(project.sandbox.image, /@sha256:0{64}$/);
    const dockerfile = readFileSync(join(ROOT, 'Dockerfile.sandbox'), 'utf8');
    const debianDigest = dockerfile.match(/@sha256:([0-9a-f]{64})/)?.[1];
    assert.notEqual(project.sandbox.image.split('@sha256:')[1], debianDigest);
  });

  it('SECURITY.md describes Rung 1 text bundles with no Blender in the pipeline', () => {
    const sec = readFileSync(join(ROOT, 'SECURITY.md'), 'utf8');
    assert.match(sec, /Rung 1 UTF-8 text bundles/i);
    assert.match(sec, /never executes, evaluates, or imports/i);
    assert.doesNotMatch(sec, /glb-only|Blender Cycles/i);
  });
});

describe('Must-fix 5: triangle floor padding (repeated triangles & duplicate mesh instancing)', () => {
  it('rejects repeating an index list to pad the triangle count', () => {
    const d = JSON.parse(buildSyntheticGltf(makeValidHydrantShapes(18.75, 0.07, 2.55, { segs: 10, rings: 2 })));
    const prim = d.meshes[0].primitives[0];
    const acc = d.accessors[prim.indices];
    const b = Buffer.from(d.buffers[0].uri.split(',')[1], 'base64');
    const view = d.bufferViews[acc.bufferView];
    const idx = b.subarray(view.byteOffset, view.byteOffset + view.byteLength);
    const reps = 20;
    const big = Buffer.concat(Array(reps).fill(idx));
    const nb = Buffer.concat([b, big]);
    d.bufferViews.push({ buffer: 0, byteOffset: b.length, byteLength: big.length });
    d.accessors.push({ bufferView: d.bufferViews.length - 1, componentType: 5125, count: acc.count * reps, type: 'SCALAR' });
    prim.indices = d.accessors.length - 1;
    d.buffers[0] = { byteLength: nb.length, uri: `data:application/octet-stream;base64,${nb.toString('base64')}` };

    const res = checkA004(JSON.stringify(d));
    assert.equal(res.accepted, false);
    assert.match(res.reason, /duplicate triangles/i);
  });

  it('rejects instancing the same mesh 30x at the same world transform', () => {
    const d = JSON.parse(buildSyntheticGltf(makeValidHydrantShapes(18.75, 0.07, 2.55, { segs: 10, rings: 2 })));
    d.nodes = Array.from({ length: 30 }, () => ({ mesh: 0 }));
    d.scenes[0].nodes = d.nodes.map((_, i) => i);
    const res = checkA004(JSON.stringify(d));
    assert.equal(res.accepted, false);
    assert.match(res.reason, /duplicate instance/i);
  });
});

describe('Must-fix 6: disjoint slot envelopes & placed-part obstacle defense', () => {
  it('all 30 slot envelopes are pairwise disjoint and every needs line is <= 120 characters', () => {
    const items = readdirSync(join(ROOT, 'desk/items'))
      .filter((f) => /^a\d{3}\.json$/.test(f))
      .sort()
      .map((f) => JSON.parse(readFileSync(join(ROOT, 'desk/items', f), 'utf8')));
    assert.equal(items.length, 30);

    for (const it of items) {
      for (const [idx, line] of it.detail.needs.entries()) {
        assert.ok(line.length <= 120, `${it.item_id} needs[${idx}] length ${line.length} > 120`);
      }
    }

    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const A = items[i].spec.envelope;
        const B = items[j].spec.envelope;
        let vol = 1;
        for (let k = 0; k < 3; k++) {
          vol *= Math.max(0, Math.min(A.max[k], B.max[k]) - Math.max(A.min[k], B.min[k]));
        }
        assert.equal(vol, 0, `slot boxes ${items[i].item_id} and ${items[j].item_id} overlap by ${vol.toFixed(4)} m^3`);
      }
    }
  });

  it('rejects a part that collides with an already-placed sibling part in parts/', () => {
    const { placedObstacles } = loadExistingPartsContext(join(ROOT, 'parts'), 'a004');
    assert.ok(placedObstacles.some((o) => o.name === 'placed-part-a001'));
    // Deliberately overlap placed-part-a001 at Z = 2.95 inside a widened test spec
    const overlapping = buildSyntheticGltf(makeValidHydrantShapes(18.55, 0.07, 2.95));
    const wideSpec = {
      ...A004_SPEC,
      anchor: { name: 'test', at: [18.55, 0.07, 2.95] },
      envelope: { min: [18.2, 0.068, 2.6], max: [19.2, 1.15, 3.25] },
    };
    const res = verifyPartBundle({
      itemId: 'a004',
      files: [
        { rel: 'part.gltf', text: overlapping, bytes: Buffer.byteLength(overlapping) },
        { rel: 'part.json', text: VALID_META, bytes: Buffer.byteLength(VALID_META) },
      ],
      spec: wideSpec,
      obstacles: [...OBSTACLES, ...placedObstacles],
    });
    assert.equal(res.accepted, false);
    assert.match(res.reason, /collides with obstacle 'placed-part-a001'/i);
  });
});

describe('Should-fix attacks: floating body, extras/URI, bidi, duplicate keys, empty arrays, texture indices, 60k nodes', () => {
  it('rejects floating body above a 2 cm grounded foot', () => {
    const floating = buildSyntheticGltf([
      { kind: 'box', min: [18.74, 0.07, 2.54], max: [18.76, 0.09, 2.56], material: 0 },
      { kind: 'cylinder', center: [18.75, 0.68, 2.55], radiusBottom: 0.18, radiusTop: 0.14, height: 0.40, segments: 32, rings: 16, material: 1 },
      { kind: 'sphere', center: [18.75, 0.88, 2.55], radius: 0.11, uSegments: 28, vSegments: 14, material: 0 },
    ]);
    const res = checkA004(floating);
    assert.equal(res.accepted, false);
    assert.match(res.reason, /floating\/disconnected triangle island/i);
  });

  it('rejects URIs in extras, non-standard keys, oversized extras, duplicate keys in part.gltf, and 60k empty nodes', () => {
    const base = () => JSON.parse(buildSyntheticGltf(makeValidHydrantShapes()));

    const d1 = base();
    d1.extras = { uri: 'https://tracker.invalid/p.gif' };
    assert.match(checkA004(JSON.stringify(d1)).reason, /disallowed URI/i);

    const d2 = base();
    d2.materials[0].images = [{ uri: 'https://x.invalid/a.png' }];
    assert.match(checkA004(JSON.stringify(d2)).reason, /disallowed URI/i);

    const d3 = base();
    d3.extras = { pad: 'x'.repeat(1_500_000) };
    assert.match(checkA004(JSON.stringify(d3)).reason, /extras.*maximum allowed is 4096/i);

    const dupBuf = JSON.stringify(base()).replace(
      '"buffers":[',
      '"buffers":[{"byteLength":4,"uri":"https://evil.invalid/a.bin"}],"buffers":[',
    );
    assert.match(checkA004(dupBuf).reason, /duplicate key/i);

    const d60k = base();
    d60k.nodes = [{ mesh: 0 }, ...Array.from({ length: 2050 }, () => ({}))];
    d60k.scenes[0].nodes = d60k.nodes.map((_, i) => i);
    assert.match(checkA004(JSON.stringify(d60k)).reason, /nodes.*maximum allowed is 2048/i);
  });

  it('rejects bidi and zero-width characters in part.json', () => {
    const valid = buildSyntheticGltf(makeValidHydrantShapes());
    const badMeta = JSON.stringify({
      title: 'Hydrant \u202eevil\u200b',
      note: 'A hydrant used to verify bidi rejection.',
      licence: 'CC0-1.0',
      tool: 'Blender',
      tool_version: '5.3.0',
    });
    const res = checkA004(valid, { meta: badMeta });
    assert.equal(res.accepted, false);
    assert.match(res.reason, /control, bidi, or zero-width/i);
  });

  it('validates texture source, sampler, and material texture index ranges', () => {
    const base = () => JSON.parse(buildSyntheticGltf(makeValidHydrantShapes()));

    const dSrc = base();
    dSrc.textures = [{ source: 5 }];
    assert.match(checkA004(JSON.stringify(dSrc)).reason, /out-of-range image source 5/i);

    const dSamp = base();
    dSamp.textures = [{ sampler: 3 }];
    assert.match(checkA004(JSON.stringify(dSamp)).reason, /out-of-range sampler 3/i);

    const dMatTex = base();
    dMatTex.materials[0].pbrMetallicRoughness.baseColorTexture = { index: 2 };
    assert.match(checkA004(JSON.stringify(dMatTex)).reason, /out-of-range texture index 2/i);
  });

  it('accepts empty cameras: [] and animations: [] emitted by standard exporters', () => {
    const d = JSON.parse(buildSyntheticGltf(makeValidHydrantShapes()));
    d.cameras = [];
    d.animations = [];
    d.skins = [];
    const res = checkA004(JSON.stringify(d));
    assert.equal(res.accepted, true, res.reason);
  });
});

// Helper matching the Round 2 review attack builder (run2.mjs) for direct raw-primitive regression tests.
function buildRawGltf(prims, { nodes = null, extra = {} } = {}) {
  const views = [];
  const accs = [];
  const bins = [];
  let off = 0;
  const push = (buf) => {
    const pad = (4 - (buf.length % 4)) % 4;
    views.push({ buffer: 0, byteOffset: off, byteLength: buf.length });
    bins.push(pad ? Buffer.concat([buf, Buffer.alloc(pad)]) : buf);
    off += buf.length + pad;
    return views.length - 1;
  };
  const primitives = prims.map(({ v, t, m = 0 }) => {
    const pb = Buffer.alloc(v.length * 12);
    const mn = [Infinity, Infinity, Infinity];
    const mx = [-Infinity, -Infinity, -Infinity];
    v.forEach((p, i) => p.forEach((c, k) => {
      pb.writeFloatLE(c, i * 12 + k * 4);
      const f = pb.readFloatLE(i * 12 + k * 4);
      mn[k] = Math.min(mn[k], f);
      mx[k] = Math.max(mx[k], f);
    }));
    const ib = Buffer.alloc(t.length * 4);
    t.forEach((x, i) => ib.writeUInt32LE(x, i * 4));
    accs.push({ bufferView: push(pb), componentType: 5126, count: v.length, type: 'VEC3', min: mn, max: mx });
    accs.push({ bufferView: push(ib), componentType: 5125, count: t.length, type: 'SCALAR' });
    return { attributes: { POSITION: accs.length - 2 }, indices: accs.length - 1, material: m, mode: 4 };
  });
  const bin = Buffer.concat(bins);
  return JSON.stringify({
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: (nodes ?? [{ mesh: 0 }]).map((_, i) => i) }],
    nodes: nodes ?? [{ mesh: 0 }],
    meshes: [{ primitives }],
    materials: [0, 1].map((i) => ({
      pbrMetallicRoughness: { baseColorFactor: [0.2 + i * 0.4, 0.2, 0.2, 1], metallicFactor: 0.5, roughnessFactor: 0.5 },
    })),
    accessors: accs,
    bufferViews: views,
    buffers: [{ byteLength: bin.length, uri: `data:application/octet-stream;base64,${bin.toString('base64')}` }],
    ...extra,
  });
}

function mergePrims(...ps) {
  const v = [];
  const t = [];
  for (const p of ps) {
    const o = v.length;
    v.push(...p.v);
    t.push(...p.t.map((x) => x + o));
  }
  return { v, t, m: ps[0].m ?? 0 };
}

function rawBox(min, max, { sub = 1, deg = 0, m = 0 } = {}) {
  const v = [];
  const t = [];
  const c = [(min[0] + max[0]) / 2, 0, (min[2] + max[2]) / 2];
  const rot = (p) => {
    const a = (deg * Math.PI) / 180;
    const x = p[0] - c[0];
    const z = p[2] - c[2];
    return [c[0] + x * Math.cos(a) - z * Math.sin(a), p[1], c[2] + x * Math.sin(a) + z * Math.cos(a)];
  };
  const face = (o, du, dv) => {
    const s = v.length;
    for (let j = 0; j <= sub; j++) {
      for (let i = 0; i <= sub; i++) {
        v.push(rot([0, 1, 2].map((k) => o[k] + (du[k] * i) / sub + (dv[k] * j) / sub)));
      }
    }
    for (let j = 0; j < sub; j++) {
      for (let i = 0; i < sub; i++) {
        const a = s + j * (sub + 1) + i;
        t.push(a, a + 1, a + sub + 2, a, a + sub + 2, a + sub + 1);
      }
    }
  };
  const [x0, y0, z0] = min;
  const [x1, y1, z1] = max;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const dz = z1 - z0;
  face([x0, y0, z1], [dx, 0, 0], [0, dy, 0]);
  face([x1, y0, z0], [-dx, 0, 0], [0, dy, 0]);
  face([x1, y0, z1], [0, 0, -dz], [0, dy, 0]);
  face([x0, y0, z0], [0, 0, dz], [0, dy, 0]);
  face([x0, y1, z1], [dx, 0, 0], [0, 0, -dz]);
  face([x0, y0, z0], [dx, 0, 0], [0, 0, dz]);
  return { v, t, m };
}

function rawSphere(c, r, u = 40, w = 20, m = 1) {
  const v = [];
  const t = [];
  for (let j = 0; j <= w; j++) {
    for (let i = 0; i <= u; i++) {
      const p = (j / w) * Math.PI;
      const q = (i / u) * 2 * Math.PI;
      v.push([c[0] + r * Math.sin(p) * Math.cos(q), c[1] + r * Math.cos(p), c[2] + r * Math.sin(p) * Math.sin(q)]);
    }
  }
  for (let j = 0; j < w; j++) {
    for (let i = 0; i < u; i++) {
      const a = j * (u + 1) + i;
      const b = a + 1;
      const cc = a + u + 2;
      const d = a + u + 1;
      if (j > 0) t.push(a, b, cc);
      if (j < w - 1) t.push(a, cc, d);
    }
  }
  return { v, t, m };
}

function rawCyl(c, r, y0, y1, seg = 48, rings = 12, m = 0) {
  const v = [];
  const t = [];
  for (let j = 0; j <= rings; j++) {
    for (let i = 0; i <= seg; i++) {
      const q = (i / seg) * 2 * Math.PI;
      v.push([c[0] + r * Math.cos(q), y0 + ((y1 - y0) * j) / rings, c[2] + r * Math.sin(q)]);
    }
  }
  for (let j = 0; j < rings; j++) {
    for (let i = 0; i < seg; i++) {
      const a = j * (seg + 1) + i;
      t.push(a, a + seg + 2, a + 1, a, a + seg + 1, a + seg + 2);
    }
  }
  const b = v.length;
  v.push([c[0], y0, c[2]], [c[0], y1, c[2]]);
  for (let i = 0; i < seg; i++) {
    t.push(b, i, i + 1);
    const k = rings * (seg + 1) + i;
    t.push(b + 1, k + 1, k);
  }
  return { v, t, m };
}

describe('Round 2 fixes: run2.mjs attacks, dome-in-frame acceptance, island connectivity, 1 mm padding, structural URI & unknown-key cap, seeds.mjs', () => {
  const C = [18.75, 0, 2.52];
  const plinth = rawBox([18.45, 0.07, 2.30], [19.05, 0.15, 2.74], { m: 0 });
  const barrel = rawCyl(C, 0.17, 0.15, 0.80, 48, 12, 0);
  const dome = rawSphere([18.75, 0.86, 2.52], 0.13, 44, 22, 1);

  it('accepts the honest baseline plinth + barrel + dome and valid glTF probes (empty arrays, byteStride 12, small extras)', () => {
    const baseText = buildRawGltf([plinth, barrel, dome]);
    const r0 = checkA004(baseText);
    assert.equal(r0.accepted, true, r0.reason);

    const dEmpty = JSON.parse(baseText);
    dEmpty.cameras = [];
    dEmpty.animations = [];
    assert.equal(checkA004(JSON.stringify(dEmpty)).accepted, true);

    const dStride = JSON.parse(baseText);
    dStride.bufferViews[0].byteStride = 12;
    assert.equal(checkA004(JSON.stringify(dStride)).accepted, true);

    const dSmall = JSON.parse(baseText);
    dSmall.extras = { note: 'small' };
    assert.equal(checkA004(JSON.stringify(dSmall)).accepted, true);
  });

  it('Round 2 (1): accepts an honest dome/urn visible inside an open frame (no AABB occlusion false reject)', () => {
    const bars = [
      rawBox([18.40, 0.07, 2.30], [19.10, 0.12, 2.74]),
      rawBox([18.40, 0.95, 2.30], [19.10, 1.00, 2.74]),
      rawBox([18.40, 0.07, 2.30], [18.45, 1.00, 2.35]),
      rawBox([19.05, 0.07, 2.69], [19.10, 1.00, 2.74]),
    ];
    const frame = mergePrims(...bars);
    const urn = rawSphere([18.75, 0.50, 2.52], 0.2, 44, 22, 1);
    const urnBase = rawCyl(C, 0.06, 0.12, 0.30, 48, 6, 1);
    const res = checkA004(buildRawGltf([frame, urn, urnBase]));
    assert.equal(res.accepted, true, `honest urn inside open frame must be accepted, got: ${res.reason}`);
  });

  it('Round 2 (1 & 5): leaves rotated boxes accepted and documents hidden/rotated-box gaming and owner removal in docs/QUALITY.md', () => {
    const bs = [8, 20, 32, 44, 56, 68].map((d, i) =>
      rawBox([18.48 + i * 0.10, 0.07, 2.40], [18.53 + i * 0.10, 0.98, 2.66], { deg: d, sub: 7, m: i % 2 }),
    );
    const res = checkA004(buildRawGltf(bs));
    assert.equal(res.accepted, true, res.reason);

    const qualityDoc = readFileSync(join(ROOT, 'docs/QUALITY.md'), 'utf8');
    assert.match(qualityDoc, /hidden geometry/i);
    assert.match(qualityDoc, /rotated/i);
    assert.match(qualityDoc, /owner may remove/i);
  });

  it('Round 2 (2): rejects same-primitive floating ball merged with a 2 cm foot and floating ball paired with a sliver-triangle bridge', () => {
    const foot = rawBox([18.74, 0.07, 2.54], [18.76, 0.09, 2.56]);
    const body = rawSphere([18.75, 0.80, 2.52], 0.20, 44, 22, 0);
    const mergedFloat = buildRawGltf([
      mergePrims(foot, body),
      rawBox([18.40, 0.07, 2.30], [18.46, 0.20, 2.36], { m: 1 }),
      rawBox([19.04, 0.07, 2.30], [19.10, 0.20, 2.36], { m: 1 }),
    ]);
    const rMerged = checkA004(mergedFloat);
    assert.equal(rMerged.accepted, false);
    assert.match(rMerged.reason, /floating\/disconnected triangle island/i);

    const strut = { v: [[18.42, 0.07, 2.32], [18.4205, 0.07, 2.32], [18.60, 0.63, 2.50]], t: [0, 1, 2], m: 0 };
    const sliverFloat = buildRawGltf([
      strut,
      body,
      rawBox([19.04, 0.07, 2.30], [19.10, 0.20, 2.36], { m: 1 }),
      rawBox([18.74, 0.07, 2.54], [18.76, 0.09, 2.56], { m: 1 }),
    ]);
    const rSliver = checkA004(sliverFloat);
    assert.equal(rSliver.accepted, false);
    assert.match(rSliver.reason, /floating\/disconnected triangle island/i);

    // Also catches an ungrounded hidden sphere merged into the same primitive as an outer slab.
    const slab = rawBox([18.40, 0.07, 2.30], [19.10, 1.00, 2.74], { m: 0 });
    const hidden = rawSphere([18.75, 0.55, 2.52], 0.215, 44, 22, 0);
    const p1 = rawBox([18.40, 0.07, 2.255], [18.50, 0.20, 2.30], { m: 1 });
    const p2 = rawBox([19.00, 0.07, 2.255], [19.10, 0.20, 2.30], { m: 1 });
    const rHiddenFloat = checkA004(buildRawGltf([mergePrims(slab, hidden), p1, p2]));
    assert.equal(rHiddenFloat.accepted, false);
    assert.match(rHiddenFloat.reason, /floating\/disconnected triangle island/i);
  });

  it('Round 2 (3): rejects 8 concentric shells 0.2 mm apart, 2 parallel shells 0.6 mm apart, and 30 instances nudged 0.2 mm apart', () => {
    const shells8 = Array.from({ length: 8 }, (_, k) => rawCyl(C, 0.17 + k * 0.0002, 0.15, 0.80, 16, 6, 0));
    const r8 = checkA004(buildRawGltf([plinth, mergePrims(...shells8), rawSphere([18.75, 0.86, 2.52], 0.13, 12, 6, 1)]));
    assert.equal(r8.accepted, false);
    assert.match(r8.reason, /duplicate triangles|parallel coincident surfaces closer than 1 mm/i);

    // Two concentric shells 0.6 mm apart straddle 1 mm grid boundaries, exercising the parallel coincident-surface check directly.
    const shells2 = [
      rawCyl(C, 0.1700, 0.15, 0.80, 36, 12, 0),
      rawCyl(C, 0.1706, 0.15, 0.80, 36, 12, 0),
    ];
    const r2 = checkA004(buildRawGltf([plinth, mergePrims(...shells2), dome]));
    assert.equal(r2.accepted, false);
    assert.match(r2.reason, /parallel coincident surfaces closer than 1 mm|duplicate triangles/i);

    const small = buildRawGltf([
      plinth,
      rawCyl(C, 0.17, 0.15, 0.80, 16, 2, 0),
      rawSphere([18.75, 0.86, 2.52], 0.13, 12, 6, 1),
    ]);
    const dInst = JSON.parse(small);
    dInst.nodes = Array.from({ length: 30 }, (_, i) => ({ mesh: 0, translation: [0, 0, i * 0.0002] }));
    dInst.scenes[0].nodes = dInst.nodes.map((_, i) => i);
    const rInst = checkA004(JSON.stringify(dInst));
    assert.equal(rInst.accepted, false);
    assert.match(rInst.reason, /duplicate instance of mesh/i);
  });

  it('Round 2 (4): rejects root key literally named "buffers[0]" carrying a URI and caps unknown top-level and node keys at 4 KB', () => {
    const baseText = buildRawGltf([plinth, barrel, dome]);

    const dSpoof = JSON.parse(baseText);
    dSpoof['buffers[0]'] = { uri: 'https://tracker.invalid/p.gif' };
    const rSpoof = checkA004(JSON.stringify(dSpoof));
    assert.equal(rSpoof.accepted, false);
    assert.match(rSpoof.reason, /disallowed URI/i);

    const dPad = JSON.parse(baseText);
    dPad.padding = 'x'.repeat(1_500_000);
    dPad.nodes[0].notes = { blob: 'y'.repeat(100_000) };
    const rPad = checkA004(JSON.stringify(dPad));
    assert.equal(rPad.accepted, false);
    assert.match(rPad.reason, /extras\/unknown keys.*maximum allowed is 4096/i);

    const dNodeOnly = JSON.parse(baseText);
    dNodeOnly.nodes[0].customBlob = 'z'.repeat(5000);
    const rNodeOnly = checkA004(JSON.stringify(dNodeOnly));
    assert.equal(rNodeOnly.accepted, false);
    assert.match(rNodeOnly.reason, /extras\/unknown keys.*maximum allowed is 4096/i);

    const dNums = JSON.parse(baseText);
    dNums.nums = Array.from({ length: 100_000 }, (_, i) => i * 1.5);
    const rNums = checkA004(JSON.stringify(dNums));
    assert.equal(rNums.accepted, false);
    assert.match(rNums.reason, /extras\/unknown keys.*maximum allowed is 4096/i);
  });

  it('Round 2 (seeds.mjs & placed obstacles): all four seeds retain 100% surface area, have 0 floating islands, and do not overlap any open slot envelope', () => {
    const { placedObstacles } = loadExistingPartsContext(join(ROOT, 'parts'), null);
    assert.ok(placedObstacles.length >= 4, `expected at least 4 placed parts, got ${placedObstacles.length}`);

    for (const id of ['a001', 'a002', 'a003', 'a026']) {
      const gltfText = readFileSync(join(ROOT, 'parts', id, 'part.gltf'), 'utf8');
      const metaText = readFileSync(join(ROOT, 'parts', id, 'part.json'), 'utf8');
      const item = JSON.parse(readFileSync(join(ROOT, 'desk/items', `${id}.json`), 'utf8'));
      const g = inspectGltfGeometry(gltfText, { maxTriangles: 70000, maxVertices: 150000 });
      assert.equal(g.ok, true, g.reason);
      assert.equal(g.visibleSurfaceArea, g.surfaceArea, `seed ${id} must retain 100% of surface area`);

      const res = verifyPartBundle({
        itemId: id,
        files: [
          { rel: 'part.gltf', text: gltfText, bytes: Buffer.byteLength(gltfText, 'utf8') },
          { rel: 'part.json', text: metaText, bytes: Buffer.byteLength(metaText, 'utf8') },
        ],
        spec: item.spec,
        obstacles: OBSTACLES,
      });
      assert.equal(res.accepted, true, `seed ${id} rejected: ${res.reason}`);
    }

    for (const f of readdirSync(join(ROOT, 'desk/items')).filter((x) => x.endsWith('.json')).sort()) {
      const it = JSON.parse(readFileSync(join(ROOT, 'desk/items', f), 'utf8'));
      const e = it.spec.envelope;
      for (const o of placedObstacles) {
        if (o.name.endsWith(it.item_id)) continue;
        let vol = 1;
        for (let k = 0; k < 3; k++) {
          vol *= Math.max(0, Math.min(e.max[k], o.max[k]) - Math.max(e.min[k], o.min[k]));
        }
        assert.equal(vol, 0, `placed obstacle ${o.name} overlaps envelope of ${it.item_id}`);
      }
    }
  });
});
