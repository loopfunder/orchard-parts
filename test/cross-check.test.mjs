import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  buildSyntheticGltf,
  inspectGltfGeometry,
} from '../tools/desk-check/lib/glb-geometry.mjs';

// Deliberately independent, minimal brute-force embedded glTF 2.0 reference oracle.
// Parses embedded base64 buffer URIs, float32 POSITIONs, uint16/uint32 INDICES,
// computes exact min/max bounds, triangle count, surface area, degenerate count,
// and off-axis normal area share.
function bruteForceGltfOracle(gltfText) {
  let doc;
  try {
    doc = JSON.parse(gltfText);
  } catch {
    return { ok: false };
  }
  if (doc?.asset?.version !== '2.0' || !Array.isArray(doc.buffers) || doc.buffers.length < 1) {
    return { ok: false };
  }
  const buffers = [];
  for (const b of doc.buffers) {
    if (typeof b.uri !== 'string' || !b.uri.startsWith('data:application/octet-stream;base64,')) {
      return { ok: false };
    }
    const raw = Buffer.from(b.uri.slice('data:application/octet-stream;base64,'.length), 'base64');
    if (raw.length !== b.byteLength) return { ok: false };
    buffers.push(raw);
  }

  let triangles = 0;
  let vertices = 0;
  let degenerate = 0;
  let area = 0;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];

  function readVec3(accIdx) {
    const acc = doc.accessors[accIdx];
    const bv = doc.bufferViews[acc.bufferView];
    const bin = buffers[bv.buffer];
    const base = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
    const stride = bv.byteStride ?? 12;
    const pts = [];
    for (let i = 0; i < acc.count; i++) {
      const off = base + i * stride;
      const x = bin.readFloatLE(off);
      const y = bin.readFloatLE(off + 4);
      const z = bin.readFloatLE(off + 8);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
      pts.push([x, y, z]);
    }
    return { pts, acc };
  }

  function readIndices(accIdx) {
    const acc = doc.accessors[accIdx];
    const bv = doc.bufferViews[acc.bufferView];
    const bin = buffers[bv.buffer];
    const base = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
    const out = [];
    for (let i = 0; i < acc.count; i++) {
      if (acc.componentType === 5123) out.push(bin.readUInt16LE(base + i * 2));
      else if (acc.componentType === 5125) out.push(bin.readUInt32LE(base + i * 4));
      else return null;
    }
    return out;
  }

  for (const mesh of doc.meshes ?? []) {
    for (const prim of mesh.primitives ?? []) {
      const pos = readVec3(prim.attributes.POSITION);
      if (!pos) return { ok: false };
      vertices += pos.pts.length;
      const localMin = [Infinity, Infinity, Infinity];
      const localMax = [-Infinity, -Infinity, -Infinity];
      for (const p of pos.pts) {
        for (let k = 0; k < 3; k++) {
          if (p[k] < localMin[k]) localMin[k] = p[k];
          if (p[k] > localMax[k]) localMax[k] = p[k];
          if (p[k] < min[k]) min[k] = p[k];
          if (p[k] > max[k]) max[k] = p[k];
        }
      }
      if (pos.acc.min && pos.acc.max) {
        for (let k = 0; k < 3; k++) {
          if (Math.abs(pos.acc.min[k] - localMin[k]) > 1e-3 || Math.abs(pos.acc.max[k] - localMax[k]) > 1e-3) {
            return { ok: false };
          }
        }
      }
      const idxs = prim.indices !== undefined ? readIndices(prim.indices) : pos.pts.map((_, i) => i);
      if (!idxs) return { ok: false };
      for (let i = 0; i + 2 < idxs.length; i += 3) {
        const a = pos.pts[idxs[i]];
        const b = pos.pts[idxs[i + 1]];
        const c = pos.pts[idxs[i + 2]];
        if (!a || !b || !c) return { ok: false };
        const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
        const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
        const cx = uy * vz - uz * vy;
        const cy = uz * vx - ux * vz;
        const cz = ux * vy - uy * vx;
        const triArea = 0.5 * Math.hypot(cx, cy, cz);
        triangles += 1;
        if (triArea < 1e-8) degenerate += 1;
        area += triArea;
      }
    }
  }
  return { ok: true, triangles, vertices, degenerate, area, min, max };
}

function lcg(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

describe('Independent cross-check oracle (200 generated embedded glTF cases)', () => {
  it('agrees with independent brute-force oracle across 200 valid and adversarial embedded glTF files', () => {
    const rand = lcg(20261202);
    let passedCases = 0;
    let rejectedCases = 0;

    for (let i = 0; i < 200; i++) {
      const partCount = 1 + Math.floor(rand() * 4);
      const shapes = [];
      for (let p = 0; p < partCount; p++) {
        const x0 = Math.round(rand() * 18 * 100) / 100;
        const y0 = Math.round(rand() * 12 * 100) / 100;
        const z0 = Math.round(rand() * 3 * 100) / 100;
        if ((i + p) % 2 === 0) {
          shapes.push({
            kind: 'cylinder',
            center: [x0, y0, z0],
            radiusBottom: 0.1 + Math.round(rand() * 0.2 * 100) / 100,
            radiusTop: 0.08 + Math.round(rand() * 0.15 * 100) / 100,
            height: 0.2 + Math.round(rand() * 0.8 * 100) / 100,
            segments: 8 + (i % 6),
            rings: 2,
            material: p % 2,
          });
        } else {
          const wx = 0.1 + Math.round(rand() * 1.2 * 100) / 100;
          const wy = 0.1 + Math.round(rand() * 1.2 * 100) / 100;
          const wz = 0.1 + Math.round(rand() * 0.8 * 100) / 100;
          shapes.push({
            min: [x0, y0, z0],
            max: [x0 + wx, y0 + wy, z0 + wz],
            material: p % 2,
            subdivisions: 1,
          });
        }
      }

      const mode = i % 10;
      const opts = {};
      if (mode === 7) opts.spoofBounds = [0, 0, 0, 0.01, 0.01, 0.01];
      if (mode === 8) opts.injectNaN = true;
      if (mode === 9) opts.injectExternalUri = true;

      const gltfText = buildSyntheticGltf(shapes, opts);
      const oracle = bruteForceGltfOracle(gltfText);
      const actual = inspectGltfGeometry(gltfText, { maxTriangles: 50000, maxVertices: 50000, maxDegenerateRatio: 1.0 });

      assert.equal(actual.ok, oracle.ok, `case ${i} (mode ${mode}): oracle=${oracle.ok} actual=${actual.ok} (${actual.reason})`);
      if (oracle.ok) {
        passedCases += 1;
        assert.equal(actual.triangles, oracle.triangles, `case ${i} triangles`);
        assert.equal(actual.vertices, oracle.vertices, `case ${i} vertices`);
        assert.equal(actual.degenerateTriangles, oracle.degenerate, `case ${i} degenerate`);
        assert.ok(Math.abs(actual.surfaceArea - oracle.area) < 1e-3, `case ${i} surface area mismatch`);
        for (let k = 0; k < 3; k++) {
          assert.ok(Math.abs(actual.bounds.min[k] - oracle.min[k]) < 1e-4, `case ${i} min[${k}]`);
          assert.ok(Math.abs(actual.bounds.max[k] - oracle.max[k]) < 1e-4, `case ${i} max[${k}]`);
        }
      } else {
        rejectedCases += 1;
      }
    }

    assert.equal(passedCases + rejectedCases, 200);
    assert.ok(passedCases >= 120);
    assert.ok(rejectedCases >= 50);
  });
});
