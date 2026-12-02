import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectGltfGeometry } from '../tools/desk-check/lib/glb-geometry.mjs';
import { verifyPartBundle } from '../tools/desk-check/street-part.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const seedA001 = readFileSync(join(ROOT, 'parts/a001/part.gltf'), 'utf8');
const seedA001Meta = readFileSync(join(ROOT, 'parts/a001/part.json'), 'utf8');
const specA001 = JSON.parse(readFileSync(join(ROOT, 'desk/items/a001.json'), 'utf8')).spec;

function cloneSeed() {
  return JSON.parse(seedA001);
}

describe('Round 3 independent security audit regressions', () => {
  it('rejects sheared cancelling node.matrix transforms that explode in Three.js decompose()', () => {
    const doc = cloneSeed();
    const origRoots = doc.scenes[0].nodes;
    const childIdx = doc.nodes.length;
    const parentIdx = childIdx + 1;
    doc.nodes.push({
      name: 'shear_inv',
      matrix: [1, 0, 0, 0, -20, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      children: origRoots,
    });
    doc.nodes.push({
      name: 'shear_pos',
      matrix: [1, 0, 0, 0, 20, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      children: [childIdx],
    });
    doc.scenes[0].nodes = [parentIdx];
    const res = inspectGltfGeometry(JSON.stringify(doc));
    assert.equal(res.ok, false);
  });

  it('rejects non-float32 NORMAL (5120) and NaN float32 NORMAL and SCALAR TEXCOORD_0', () => {
    // 1) BYTE NORMAL (5120)
    const d1 = cloneSeed();
    const normAccIdx = d1.meshes[0].primitives[0].attributes.NORMAL;
    const normAcc = d1.accessors[normAccIdx];
    d1.accessors.push({
      bufferView: normAcc.bufferView,
      byteOffset: normAcc.byteOffset,
      componentType: 5120,
      normalized: true,
      count: normAcc.count,
      type: 'VEC3',
    });
    d1.meshes[0].primitives[0].attributes.NORMAL = d1.accessors.length - 1;
    assert.equal(inspectGltfGeometry(JSON.stringify(d1)).ok, false);

    // 2) SCALAR TEXCOORD_0
    const d2 = cloneSeed();
    d2.accessors.push({
      bufferView: normAcc.bufferView,
      byteOffset: normAcc.byteOffset,
      componentType: 5126,
      count: normAcc.count,
      type: 'SCALAR',
    });
    d2.meshes[0].primitives[0].attributes.TEXCOORD_0 = d2.accessors.length - 1;
    assert.equal(inspectGltfGeometry(JSON.stringify(d2)).ok, false);
  });

  it('rejects invisible alpha=0, extreme emissiveStrength, and malformed emissiveFactor', () => {
    const dAlpha = cloneSeed();
    dAlpha.materials[0].alphaMode = 'BLEND';
    dAlpha.materials[0].pbrMetallicRoughness.baseColorFactor = [0.5, 0.5, 0.5, 0.0];
    assert.equal(inspectGltfGeometry(JSON.stringify(dAlpha)).ok, false);

    const dEm = cloneSeed();
    dEm.materials[0].emissiveFactor = [1, 1, 1];
    dEm.materials[0].extensions = { KHR_materials_emissive_strength: { emissiveStrength: 1e30 } };
    assert.equal(inspectGltfGeometry(JSON.stringify(dEm)).ok, false);

    const dBadEm = cloneSeed();
    dBadEm.materials[0].emissiveFactor = 123;
    assert.equal(inspectGltfGeometry(JSON.stringify(dBadEm)).ok, false);
  });

  it('caps unknown keys on non-root/non-node glTF objects (e.g. materials[0]) at 4 KiB', () => {
    const doc = cloneSeed();
    doc.materials[0].smuggledPayload = 'x'.repeat(20_000);
    const res = inspectGltfGeometry(JSON.stringify(doc));
    assert.equal(res.ok, false);
    assert.match(res.reason, /4096 bytes/);
  });

  it('supports fastContext mode for trusted already-accepted sibling parts', () => {
    const res = inspectGltfGeometry(seedA001, { maxTriangles: 120_000, maxVertices: 200_000, fastContext: true });
    assert.equal(res.ok, true);
    assert.ok(res.fingerprint);
    assert.ok(res.bounds);
    const full = verifyPartBundle({
      itemId: 'a001',
      files: [
        { rel: 'part.gltf', text: seedA001 },
        { rel: 'part.json', text: seedA001Meta },
      ],
      spec: specA001,
    });
    assert.equal(full.accepted, true);
  });
});
