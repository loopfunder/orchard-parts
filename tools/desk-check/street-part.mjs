// Pure-Node deterministic verifier for Orchard Street Parts (Rung 1 embedded glTF 2.0 bundles).
// Never executes or imports anything from a submission; zero network; runs in well under 20 seconds.
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { countFloatingIslands, geometryDistance, inspectGltfGeometry, MAX_GLTF_BYTES } from './lib/glb-geometry.mjs';
import { parseStrictJson } from './lib/strict-json.mjs';

export const STAGE = 'street-part';
export const MAX_BUNDLE_FILES = 2;
export const MAX_BUNDLE_BYTES = 2 * 1024 * 1024; // 2 MiB
export const ALLOWED_BUNDLE_FILES = new Set(['part.gltf', 'part.json']);
export const ALLOWED_LICENCES = new Set(['CC0-1.0', 'CC-BY-4.0']);

export const TIER_TRIANGLE_RANGES = {
  starter: { min: 1500, max: 8000 },
  standard: { min: 6000, max: 25000 },
  showcase: { min: 20000, max: 60000 },
};

const PART_META_KEYS = new Set(['title', 'note', 'licence', 'tool', 'tool_version']);
// Reject C0/C1 controls, bidi overrides/isolates, and zero-width invisible characters.
const DISALLOWED_TEXT_RE = /[\x00-\x1f\x7f-\x9f\u061c\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/;

function checkCleanTextField(name, value, minLen, maxLen) {
  if (typeof value !== 'string') {
    throw new Error(`part.json ${name} is missing (needs ${minLen} to ${maxLen} characters)`);
  }
  if (DISALLOWED_TEXT_RE.test(value)) {
    throw new Error(`part.json ${name} contains disallowed control, bidi, or zero-width characters`);
  }
  const trimmed = value.trim();
  if (trimmed.length < minLen || trimmed.length > maxLen) {
    throw new Error(`part.json ${name} length ${trimmed.length}, needs ${minLen} to ${maxLen} single-line characters`);
  }
  return trimmed;
}

export function parsePartMetadata(rawText) {
  if (typeof rawText !== 'string' || !rawText.length || Buffer.byteLength(rawText, 'utf8') > 8192) {
    throw new Error('part.json is empty or exceeds 8192 bytes');
  }
  let doc;
  try {
    doc = parseStrictJson(rawText, { maxDepth: 4, unsignedIntegers: false });
  } catch (err) {
    throw new Error(`part.json is not valid JSON (${err.message})`);
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    throw new Error('part.json must be a JSON object');
  }
  for (const key of Object.keys(doc)) {
    if (!PART_META_KEYS.has(key)) {
      throw new Error(`part.json has unknown key '${key}' (allowed: title, note, licence, tool, tool_version)`);
    }
  }
  const title = checkCleanTextField('title', doc.title, 3, 100);
  const note = checkCleanTextField('note', doc.note, 10, 240);
  if (typeof doc.licence !== 'string' || !ALLOWED_LICENCES.has(doc.licence)) {
    throw new Error(`part.json licence '${doc.licence ?? 'missing'}' is not allowed (needed CC0-1.0 or CC-BY-4.0)`);
  }
  const tool = checkCleanTextField('tool', doc.tool, 2, 60);
  const tool_version = checkCleanTextField('tool_version', doc.tool_version, 1, 40);
  return { title, note, licence: doc.licence, tool, tool_version };
}

function pointToBoxDistance(pt, box) {
  let sq = 0;
  for (let k = 0; k < 3; k++) {
    const v = pt[k];
    if (v < box.min[k]) sq += (box.min[k] - v) ** 2;
    else if (v > box.max[k]) sq += (v - box.max[k]) ** 2;
  }
  return Math.sqrt(sq);
}

function boxesOverlapStrict(a, b, eps = 0.003) {
  for (let k = 0; k < 3; k++) {
    if (a.max[k] <= b.min[k] + eps || a.min[k] >= b.max[k] - eps) return false;
  }
  return true;
}

export function loadExistingPartsContext(partsDir, excludeItemId = null) {
  const fingerprints = [];
  const placedObstacles = [];
  if (!existsSync(partsDir) || !lstatSync(partsDir).isDirectory()) {
    return { fingerprints, placedObstacles };
  }
  for (const name of readdirSync(partsDir).sort()) {
    if (name === excludeItemId || name.startsWith('.') || name === 'index.json') continue;
    const slotDir = join(partsDir, name);
    if (!lstatSync(slotDir).isDirectory()) continue;
    const gltfPath = join(slotDir, 'part.gltf');
    if (!existsSync(gltfPath) || !lstatSync(gltfPath).isFile()) continue;
    try {
      const geom = inspectGltfGeometry(readFileSync(gltfPath), { maxTriangles: 120_000, maxVertices: 200_000, fastContext: true });
      if (geom.ok && geom.fingerprint) {
        fingerprints.push({ item_id: name, fingerprint: geom.fingerprint });
        placedObstacles.push({ name: `placed-part-${name}`, min: geom.bounds.min, max: geom.bounds.max });
      }
    } catch {
      // Skip unreadable sibling entries; registry check catches corrupted entries independently.
    }
  }
  return { fingerprints, placedObstacles };
}

export function loadExistingFingerprints(partsDir, excludeItemId = null) {
  return loadExistingPartsContext(partsDir, excludeItemId).fingerprints;
}

export function verifyPartBundle({
  itemId,
  files,
  spec,
  obstacles = [],
  existingFingerprints = [],
  bundleSha256 = '',
}) {
  const fail = (reason) => ({
    stage: STAGE,
    item_id: itemId,
    bundle_sha256: bundleSha256,
    accepted: false,
    reason,
  });

  if (!Array.isArray(files) || files.length === 0) {
    return fail('found 0 files in bundle, need exactly 2 files: part.gltf and part.json');
  }
  const maxFiles = Math.min(spec?.limits?.max_files ?? MAX_BUNDLE_FILES, MAX_BUNDLE_FILES);
  if (files.length > maxFiles) {
    return fail(`found ${files.length} files in bundle, maximum allowed is ${maxFiles} (only part.gltf and part.json)`);
  }

  const maxBytes = spec?.limits?.max_bytes ?? MAX_BUNDLE_BYTES;
  let totalBytes = 0;
  const byRel = new Map();
  for (const f of files) {
    // Must-fix 1: accept ONLY part.gltf and part.json so no HTML/SVG/script file can ever reach GitHub Pages.
    if (!ALLOWED_BUNDLE_FILES.has(f.rel)) {
      return fail(`disallowed bundle file '${f.rel}'; only part.gltf and part.json are allowed`);
    }
    const byteLen = Number.isSafeInteger(f.bytes) ? f.bytes : Buffer.byteLength(f.text ?? '', 'utf8');
    totalBytes += byteLen;
    byRel.set(f.rel, f);
  }
  if (totalBytes > maxBytes) {
    return fail(`bundle total size is ${totalBytes} bytes, maximum allowed is ${maxBytes} bytes`);
  }

  const metaFile = byRel.get('part.json');
  const gltfFile = byRel.get('part.gltf');
  if (!metaFile) return fail('missing required bundle file part.json');
  if (!gltfFile) return fail('missing required bundle file part.gltf');

  let meta;
  try {
    meta = parsePartMetadata(metaFile.text);
  } catch (err) {
    return fail(err.message);
  }

  const limits = spec?.limits ?? {};
  const tier = spec?.tier ?? 'starter';
  const tierDefaults = TIER_TRIANGLE_RANGES[tier] ?? TIER_TRIANGLE_RANGES.starter;
  const minTriangles = limits.min_triangles ?? tierDefaults.min;
  const maxTriangles = limits.max_triangles ?? tierDefaults.max;
  const maxVertices = limits.max_vertices ?? Math.max(80_000, maxTriangles * 3);
  const maxDegenerateRatio = limits.max_degenerate_ratio ?? 0.02;
  const maxTextureDim = limits.max_texture_dim ?? 1024;
  const maxTextures = limits.max_textures ?? 8;

  const gltfBytes = Buffer.byteLength(gltfFile.text, 'utf8');
  if (gltfBytes > MAX_GLTF_BYTES) {
    return fail(`part.gltf is ${gltfBytes} bytes, maximum allowed is ${MAX_GLTF_BYTES} bytes`);
  }

  const parseTriCeiling = Math.max(maxTriangles + 10_000, 65_000);
  const geom = inspectGltfGeometry(gltfFile.text, {
    maxTriangles: parseTriCeiling,
    maxVertices,
    maxTextures,
    maxTextureDim,
    maxDegenerateRatio,
    requireMaterial: true,
  });
  if (!geom.ok) {
    return fail(geom.reason);
  }

  // Unique triangle count within slot tier range
  if (geom.triangles < minTriangles) {
    return fail(`found ${geom.triangles} unique triangles, this ${tier} slot needs at least ${minTriangles} (allowed range ${minTriangles} to ${maxTriangles})`);
  }
  if (geom.triangles > maxTriangles) {
    return fail(`found ${geom.triangles} unique triangles, this ${tier} slot allows at most ${maxTriangles} (allowed range ${minTriangles} to ${maxTriangles})`);
  }

  // Slot box containment in metres
  const env = spec?.envelope;
  const envEps = 0.002;
  if (env) {
    const eb = geom.accessorBounds;
    for (let k = 0; k < 3; k++) {
      const axis = ['X', 'Y', 'Z'][k];
      if (eb.min[k] < env.min[k] - envEps || eb.max[k] > env.max[k] + envEps) {
        return fail(
          `part exceeds slot box on ${axis}: found [${eb.min[k].toFixed(3)}, ${eb.max[k].toFixed(3)}] m, slot box allows [${env.min[k]}, ${env.max[k]}] m`,
        );
      }
    }
  }

  // Ground / support plane contact + sub-part connectivity (blocks floating bodies above a tiny foot)
  const tol = spec?.tolerance_m ?? 0.015;
  if (spec?.ground_plane) {
    const gp = spec.ground_plane;
    const axisIdx = gp.axis === 'x' ? 0 : gp.axis === 'z' ? 2 : 1;
    const axisName = ['X', 'Y', 'Z'][axisIdx];
    const actualMin = geom.bounds.min[axisIdx];
    const gap = Math.abs(actualMin - gp.value);
    if (gap > tol) {
      return fail(
        `part does not rest on ${gp.label ?? `ground plane ${axisName} = ${gp.value} m`}: found min ${axisName} = ${actualMin.toFixed(4)} m (gap ${gap.toFixed(4)} m), needed ${gp.value.toFixed(4)} m within ${tol.toFixed(3)} m`,
      );
    }
    const floating = countFloatingIslands(geom.islands, gp, { connectTol: 0.002, partMinOnAxis: actualMin });
    if (floating > 0) {
      return fail(
        `found ${floating} floating/disconnected triangle island(s) not contacting ${gp.label ?? 'the support plane'} or a grounded island within 2 mm; all islands must connect`,
      );
    }
  }

  // Mount anchor contact
  let anchorGap = 0;
  if (spec?.anchor?.at) {
    anchorGap = Infinity;
    for (const pb of geom.partBoxes) {
      const d = pointToBoxDistance(spec.anchor.at, pb);
      if (d < anchorGap) anchorGap = d;
    }
    if (anchorGap > tol) {
      return fail(
        `part misses mount anchor ${spec.anchor.name ?? 'primary'} by ${anchorGap.toFixed(4)} m, needed within ${tol.toFixed(3)} m`,
      );
    }
  }

  // Retained street / facade / placed-sibling obstacle clearance
  for (const obs of obstacles) {
    if (spec?.ignore_obstacles?.includes(obs.name)) continue;
    for (const pb of geom.partBoxes) {
      if (boxesOverlapStrict(pb, obs, 0.003)) {
        return fail(`part collides with obstacle '${obs.name}'`);
      }
    }
  }

  // Craft & richness checks
  if (limits.min_parts !== undefined && geom.parts < limits.min_parts) {
    return fail(`found ${geom.parts} mesh parts, this slot needs at least ${limits.min_parts}`);
  }
  if (limits.min_materials !== undefined && geom.materials < limits.min_materials) {
    return fail(`found ${geom.materials} materials, this slot needs at least ${limits.min_materials}`);
  }
  if (limits.min_surface_area_m2 !== undefined && geom.surfaceArea < limits.min_surface_area_m2) {
    return fail(`found surface area ${geom.surfaceArea.toFixed(3)} m^2, this slot needs at least ${limits.min_surface_area_m2} m^2`);
  }
  if (Array.isArray(limits.min_extent_m) && limits.min_extent_m.length === 3) {
    for (let k = 0; k < 3; k++) {
      const axis = ['X', 'Y', 'Z'][k];
      if (geom.bounds.extent[k] < limits.min_extent_m[k]) {
        return fail(
          `found extent ${geom.bounds.extent[k].toFixed(3)} m on ${axis}, this slot needs at least ${limits.min_extent_m[k]} m`,
        );
      }
    }
  }

  // "Not blocky" floor (measured across all unique valid triangles)
  const minOffAxis = limits.min_off_axis_area_share ?? 0.15;
  const minNormals = limits.min_distinct_normals ?? 18;
  if (geom.offAxisAreaShare < minOffAxis) {
    return fail(
      `part is too blocky: ${(geom.offAxisAreaShare * 100).toFixed(1)}% of surface area has normals off-axis (> 5 deg from X/Y/Z), this slot needs at least ${(minOffAxis * 100).toFixed(1)}%`,
    );
  }
  if (geom.distinctNormals < minNormals) {
    return fail(
      `part is too blocky: found ${geom.distinctNormals} distinct face normal directions, this slot needs at least ${minNormals} (axis-aligned boxes have at most 6)`,
    );
  }

  // Distinctness against existing accepted parts
  const minDist = limits.min_distance ?? 0.04;
  for (const prev of existingFingerprints) {
    if (prev.item_id === itemId) continue;
    const dist = geometryDistance(geom.fingerprint, prev.fingerprint);
    if (dist < minDist) {
      return fail(
        `part geometry is too similar to accepted part ${prev.item_id} (distance ${dist.toFixed(4)}, needs at least ${minDist})`,
      );
    }
  }

  return {
    stage: STAGE,
    item_id: itemId,
    bundle_sha256: bundleSha256,
    accepted: true,
    summary: `${itemId}: ${geom.triangles} tris, ${geom.materials} mats, ${(geom.offAxisAreaShare * 100).toFixed(1)}% off-axis, ${geom.distinctNormals} normals, ${totalBytes} B`,
    meta,
    stats: {
      triangles: geom.triangles,
      vertices: geom.vertices,
      parts: geom.parts,
      materials: geom.materials,
      textures: geom.textures,
      surface_area_m2: Math.round(geom.surfaceArea * 10000) / 10000,
      degenerate_triangles: geom.degenerateTriangles,
      degenerate_ratio: geom.degenerateRatio,
      off_axis_area_share: geom.offAxisAreaShare,
      distinct_normals: geom.distinctNormals,
      anchor_gap_m: Math.round(anchorGap * 100000) / 100000,
      total_bytes: totalBytes,
      file_count: files.length,
      bounds: geom.bounds,
      fingerprint_hash: geom.fingerprint.hash,
    },
    fingerprint: geom.fingerprint,
  };
}
