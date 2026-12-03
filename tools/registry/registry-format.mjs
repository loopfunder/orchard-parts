// Project-owned registry formatter for Orchard Street Parts.
// Builds parts/index.json covering all 30 Orchard Street slots (placed bundles + open slots)
// and refreshes deterministic SVG thumbnails in thumbs/.
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeBundleDigest, decodeUtf8, loadProject, readBaseJson } from '../desk-check/lib/common.mjs';
import { verifyPartBundle } from '../desk-check/street-part.mjs';
import { addedCredit, credit } from './history.mjs';
import { generateAllThumbs } from '../make-thumbs.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const PARTS_DIR = join(ROOT, 'parts');
const INDEX_PATH = join(PARTS_DIR, 'index.json');
const SEED_AUTHOR = '~orchard-seed';

const SEED_ARRIVALS = {
  a001: '2026-12-02T06:00:00Z',
  a002: '2026-12-02T06:10:00Z',
  a003: '2026-12-02T06:20:00Z',
  a026: '2026-12-02T06:30:00Z',
};

export { handleFrom, parseLog } from './history.mjs';

export function authorFrom(record) {
  return credit(record, loadProject(join(ROOT, 'desk/project.json')).desk_bot_id);
}

export function addedBy(relPath, cwd = ROOT) {
  return addedCredit(`parts/${relPath}`, cwd);
}

function collectBundleFiles(slotDir, prefix = '') {
  const out = [];
  for (const name of readdirSync(slotDir).sort()) {
    const abs = join(slotDir, name);
    const st = lstatSync(abs);
    if (st.isSymbolicLink() || name.startsWith('.')) continue;
    const rel = prefix ? `${prefix}/${name}` : name;
    if (st.isDirectory()) {
      out.push(...collectBundleFiles(abs, rel));
    } else if (st.isFile()) {
      const buf = readFileSync(abs);
      const decoded = decodeUtf8(buf);
      if (decoded.reason) throw new Error(`${rel}: ${decoded.reason}`);
      out.push({
        rel,
        bytes: buf.length,
        sha256: createHash('sha256').update(buf).digest('hex'),
        text: decoded.text,
      });
    }
  }
  out.sort((a, b) => Buffer.compare(Buffer.from(a.rel, 'utf8'), Buffer.from(b.rel, 'utf8')));
  return out;
}

export function buildIndexData(root = ROOT, { local = false } = {}) {
  const project = loadProject(join(root, 'desk/project.json'));
  const kit = readBaseJson(join(root, 'desk/kit.json'));
  const obstaclesDoc = readBaseJson(join(root, 'desk/obstacles.json'), { unsignedIntegers: false });
  const obstacles = obstaclesDoc.obstacles ?? [];
  const seedSet = new Set(kit.seedIds ?? []);
  const itemsDir = join(root, 'desk/items');
  const partsDir = join(root, 'parts');
  const itemFiles = readdirSync(itemsDir).filter((f) => /^a\d{3}\.json$/.test(f)).sort();

  const items = [];
  const fingerprints = [];

  for (const file of itemFiles) {
    const item = readBaseJson(join(itemsDir, file), { unsignedIntegers: false });
    const id = item.item_id;
    const slotDir = join(partsDir, id);
    const existsDir = existsSync(slotDir) && lstatSync(slotDir).isDirectory();

    let built = false;
    let builder = null;
    let arrivedAt = null;
    let part = null;
    let geometry = null;
    let shotUrl = null;

    if (existsDir) {
      const files = collectBundleFiles(slotDir);
      if (files.length > 0) {
        const bundleSha256 = computeBundleDigest(files);
        const verdict = verifyPartBundle({
          itemId: id,
          files,
          spec: item.spec,
          obstacles,
          existingFingerprints: fingerprints,
          bundleSha256,
        });
        if (!verdict.accepted) {
          throw new Error(`parts/${id}: ${verdict.reason}`);
        }
        built = true;
        fingerprints.push({ item_id: id, fingerprint: verdict.fingerprint });

        let author = seedSet.has(id) ? SEED_AUTHOR : 'contributor';
        if (!local && !seedSet.has(id)) {
          const rec = addedCredit(`parts/${id}/part.json`, root);
          const resolved = credit(rec, project.desk_bot_id);
          if (resolved) author = resolved;
        }
        builder = author;
        arrivedAt = SEED_ARRIVALS[id] ?? null;

        const photographs = [`shots/parts/${id}-${bundleSha256}.jpg`, `shots/parts/${id}.jpg`];
        shotUrl = photographs.find(path => existsSync(join(root, path))) ?? null;

        part = {
          gltfUrl: `parts/${id}/part.gltf`,
          metaUrl: `parts/${id}/part.json`,
          bundle_sha256: bundleSha256,
          total_bytes: verdict.stats.total_bytes,
          file_count: verdict.stats.file_count,
          seed: seedSet.has(id),
          ...verdict.meta,
        };
        geometry = verdict.stats;
      }
    }

    const preview = shotUrl || (built ? `thumbs/${id}.svg` : `thumbs/slot-${id}.svg`);
    items.push({
      item_id: id,
      title: item.title,
      points: item.points,
      slot_path: item.slot_path,
      slot_kind: item.slot_kind,
      built,
      builder,
      arrivedAt,
      shotUrl,
      detail: {
        ...item.detail,
        preview,
      },
      spec: {
        family: item.spec.family,
        tier: item.spec.tier,
        anchor: item.spec.anchor,
        ground_plane: item.spec.ground_plane,
        tolerance_m: item.spec.tolerance_m,
        envelope: item.spec.envelope,
        limits: item.spec.limits,
      },
      part,
      geometry,
    });
  }

  return {
    version: 1,
    slug: project.slug,
    capability_rung: project.capability_rung ?? 1,
    building: {
      name: '103 Orchard Street, Manhattan',
      frontage_m: 20.34,
      roof_height_m: 16.78,
      sidewalk_width_m: 3.4,
      sidewalk_top_y_m: 0.07,
    },
    worldShot: existsSync(join(root, 'shots/world.jpg')) ? 'shots/world.jpg' : null,
    streetClip: existsSync(join(root, 'shots/street.mp4')) ? 'shots/street.mp4' : null,
    counts: {
      total: items.length,
      built: items.filter((i) => i.built).length,
      open: items.filter((i) => !i.built).length,
    },
    items,
  };
}

export function main() {
  const local = process.argv.includes('--local');
  const thumbs = generateAllThumbs(ROOT);
  const data = buildIndexData(ROOT, { local });
  writeFileSync(INDEX_PATH, `${JSON.stringify(data, null, 2)}\n`);
  console.log(`Wrote parts/index.json (${data.counts.built} placed, ${data.counts.open} open, ${data.counts.total} total) and ${thumbs} thumbnails.`);
}
