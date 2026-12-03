// Deterministic SVG thumbnail generator for Orchard Street Parts.
// Standard library only, zero network. Writes < 20 KiB SVGs:
//   - thumbs/<id>.svg for built parts (projected from real embedded glTF vertices + metrics)
//   - thumbs/slot-<id>.svg for open slots (showing exact 103 Orchard elevation position & tier)
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectGltfGeometry } from './desk-check/lib/glb-geometry.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

const TIER_COLORS = {
  starter: { fill: '#2c6e49', bg: '#e6f3ec', label: 'STARTER' },
  standard: { fill: '#1d4e89', bg: '#e6eef7', label: 'STANDARD' },
  showcase: { fill: '#9c3d1a', bg: '#f9ebe5', label: 'SHOWCASE' },
};

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function drawFacadeMiniMap(env, built) {
  const mapX = (x) => (12 + (Math.max(0, Math.min(20.34, x)) / 20.34) * 88).toFixed(1);
  const mapY = (y) => (108 - (Math.max(0, Math.min(16.78, y)) / 16.78) * 82).toFixed(1);

  const rx0 = Number(mapX(env.min[0]));
  const rx1 = Number(mapX(env.max[0]));
  const ry0 = Number(mapY(env.max[1]));
  const ry1 = Number(mapY(env.min[1]));
  const rw = Math.max(4, rx1 - rx0);
  const rh = Math.max(4, ry1 - ry0);

  let windows = '';
  for (let fl = 0; fl < 4; fl++) {
    const wy = 4.2 + fl * 3.1;
    for (let col = 0; col < 6; col++) {
      const wx = 1.8 + col * 3.15;
      windows += `<rect x="${mapX(wx)}" y="${mapY(wy + 1.8)}" width="7.5" height="9" rx="0.8" fill="#46372c" opacity="0.28"/>`;
    }
  }

  return `
  <g aria-label="103 Orchard elevation locator">
    <rect x="12" y="26" width="88" height="82" rx="2" fill="#d9c6b0" stroke="#7d644c" stroke-width="1"/>
    <rect x="10" y="23" width="92" height="4" rx="1" fill="#5c534a"/>
    <line x1="12" y1="88" x2="100" y2="88" stroke="#7d644c" stroke-width="0.9" opacity="0.65"/>
    ${windows}
    <rect x="8" y="108" width="96" height="5" fill="#9a9389"/>
    <rect x="${rx0.toFixed(1)}" y="${ry0.toFixed(1)}" width="${rw.toFixed(1)}" height="${rh.toFixed(1)}" rx="1.2"
      fill="${built ? '#b44820' : '#1d4e89'}" fill-opacity="${built ? '0.55' : '0.28'}"
      stroke="${built ? '#7a2b10' : '#1d4e89'}" stroke-width="1.4" ${built ? '' : 'stroke-dasharray="3 2"'}/>
  </g>`;
}

function drawBuiltSilhouette(geom) {
  const bx0 = geom.bounds.min[0], bx1 = geom.bounds.max[0];
  const by0 = geom.bounds.min[1], by1 = geom.bounds.max[1];
  const dx = Math.max(0.05, bx1 - bx0);
  const dy = Math.max(0.05, by1 - by0);
  const scale = Math.min(104 / dx, 80 / dy);
  const ox = 116 + (112 - dx * scale) / 2;
  const oy = 110 - (84 - dy * scale) / 2;

  const rects = geom.partBoxes.slice(0, 96).map((pb, idx) => {
    const x = ox + (pb.min[0] - bx0) * scale;
    const y = oy - (pb.max[1] - by0) * scale;
    const w = Math.max(1.4, (pb.max[0] - pb.min[0]) * scale);
    const h = Math.max(1.4, (pb.max[1] - pb.min[1]) * scale);
    const tone = idx % 3 === 0 ? '#2b2d30' : idx % 3 === 1 ? '#5c4637' : '#806652';
    return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" fill="${tone}" fill-opacity="0.88" stroke="#1b1b1b" stroke-width="0.4"/>`;
  }).join('');

  return `
  <g aria-label="Part elevation silhouette">
    <rect x="114" y="22" width="116" height="92" rx="4" fill="#efe9de" stroke="#c9bfb0" stroke-width="1"/>
    ${rects}
  </g>`;
}

function drawOpenGhost(family) {
  const shapes = {
    'fire-escape-balcony': '<rect x="128" y="64" width="88" height="30" fill="none" stroke="#475569" stroke-width="1.5" stroke-dasharray="4 2"/><line x1="128" y1="94" x2="146" y2="108" stroke="#475569" stroke-width="1.3"/><line x1="216" y1="94" x2="198" y2="108" stroke="#475569" stroke-width="1.3"/>',
    'fire-escape-flight': '<line x1="136" y1="104" x2="206" y2="34" stroke="#475569" stroke-width="2" stroke-dasharray="4 2"/><line x1="136" y1="90" x2="206" y2="26" stroke="#475569" stroke-width="1.2"/>',
    'window-bay': '<rect x="148" y="34" width="48" height="68" rx="2" fill="none" stroke="#6b4c3b" stroke-width="1.6" stroke-dasharray="4 2"/><path d="M144 36 Q172 22 200 36" fill="none" stroke="#6b4c3b" stroke-width="1.8"/>',
    'window-sill': '<rect x="134" y="64" width="76" height="14" rx="1.5" fill="none" stroke="#6b4c3b" stroke-width="1.6" stroke-dasharray="4 2"/><rect x="142" y="78" width="10" height="10" fill="none" stroke="#6b4c3b" stroke-width="1.2"/><rect x="192" y="78" width="10" height="10" fill="none" stroke="#6b4c3b" stroke-width="1.2"/>',
    'shop-awning': '<polygon points="126,52 218,52 224,84 120,84" fill="none" stroke="#9c3d1a" stroke-width="1.6" stroke-dasharray="4 2"/><line x1="120" y1="84" x2="120" y2="96" stroke="#9c3d1a" stroke-width="1.4"/><line x1="224" y1="84" x2="224" y2="96" stroke="#9c3d1a" stroke-width="1.4"/>',
    'street-lamp': '<line x1="172" y1="108" x2="172" y2="34" stroke="#2c4a3e" stroke-width="2" stroke-dasharray="4 2"/><path d="M172 34 Q194 24 196 44" fill="none" stroke="#2c4a3e" stroke-width="1.8"/><circle cx="196" cy="49" r="6" fill="none" stroke="#2c4a3e" stroke-width="1.4"/>',
    'corner-hydrant': '<rect x="160" y="46" width="24" height="58" rx="4" fill="none" stroke="#8a2c24" stroke-width="1.6" stroke-dasharray="4 2"/><rect x="148" y="60" width="48" height="10" rx="2" fill="none" stroke="#8a2c24" stroke-width="1.4"/>',
    'street-bench': '<rect x="132" y="62" width="80" height="14" rx="2" fill="none" stroke="#5c4637" stroke-width="1.6" stroke-dasharray="4 2"/><rect x="132" y="78" width="80" height="8" rx="1" fill="none" stroke="#5c4637" stroke-width="1.4"/><line x1="140" y1="86" x2="136" y2="104" stroke="#2b2d30" stroke-width="1.6"/><line x1="204" y1="86" x2="208" y2="104" stroke="#2b2d30" stroke-width="1.6"/>',
    'sign-bracket': '<line x1="130" y1="36" x2="130" y2="100" stroke="#2b2d30" stroke-width="2"/><line x1="130" y1="46" x2="206" y2="46" stroke="#2b2d30" stroke-width="1.8"/><rect x="150" y="54" width="52" height="32" rx="6" fill="none" stroke="#9c3d1a" stroke-width="1.6" stroke-dasharray="4 2"/>',
    'bicycle-rack': '<circle cx="152" cy="74" r="22" fill="none" stroke="#2b2d30" stroke-width="1.8" stroke-dasharray="4 2"/><circle cx="192" cy="74" r="22" fill="none" stroke="#2b2d30" stroke-width="1.8" stroke-dasharray="4 2"/>',
    'entry-stoop': '<path d="M132 104 L132 88 L150 88 L150 74 L168 74 L168 60 L186 60 L186 46 L212 46 L212 104 Z" fill="none" stroke="#6b4c3b" stroke-width="1.6" stroke-dasharray="4 2"/>',
    'roof-cornice': '<rect x="122" y="42" width="100" height="16" fill="none" stroke="#475569" stroke-width="1.6" stroke-dasharray="4 2"/><rect x="126" y="58" width="12" height="18" fill="none" stroke="#475569" stroke-width="1.2"/><rect x="166" y="58" width="12" height="18" fill="none" stroke="#475569" stroke-width="1.2"/><rect x="206" y="58" width="12" height="18" fill="none" stroke="#475569" stroke-width="1.2"/>',
    'cellar-hatch': '<polygon points="130,92 172,72 214,92 214,102 130,102" fill="none" stroke="#475569" stroke-width="1.6" stroke-dasharray="4 2"/>',
    'wall-standpipe': '<rect x="164" y="54" width="16" height="44" rx="3" fill="none" stroke="#8a2c24" stroke-width="1.6" stroke-dasharray="4 2"/><path d="M164 68 L142 54 M180 68 L202 54" stroke="#8a2c24" stroke-width="2.4"/><circle cx="140" cy="52" r="7" fill="none" stroke="#8a2c24" stroke-width="1.4"/><circle cx="204" cy="52" r="7" fill="none" stroke="#8a2c24" stroke-width="1.4"/>',
    'tree-pit-grate': '<rect x="132" y="34" width="80" height="68" rx="3" fill="none" stroke="#2c4a3e" stroke-width="1.5" stroke-dasharray="4 2"/><circle cx="172" cy="68" r="16" fill="none" stroke="#2c4a3e" stroke-width="1.4"/><line x1="132" y1="68" x2="156" y2="68" stroke="#2c4a3e" stroke-width="1.1"/><line x1="188" y1="68" x2="212" y2="68" stroke="#2c4a3e" stroke-width="1.1"/><line x1="172" y1="34" x2="172" y2="52" stroke="#2c4a3e" stroke-width="1.1"/><line x1="172" y1="84" x2="172" y2="102" stroke="#2c4a3e" stroke-width="1.1"/>',
    'street-mailbox': '<path d="M150 96 V52 A22 18 0 0 1 194 52 V96 Z" fill="none" stroke="#1d4e89" stroke-width="1.6" stroke-dasharray="4 2"/><rect x="156" y="54" width="32" height="10" rx="2" fill="none" stroke="#1d4e89" stroke-width="1.3"/><line x1="156" y1="96" x2="154" y2="108" stroke="#1d4e89" stroke-width="1.8"/><line x1="188" y1="96" x2="190" y2="108" stroke="#1d4e89" stroke-width="1.8"/>',
    'granite-kerb': '<polygon points="124,78 144,64 220,64 200,78" fill="none" stroke="#5c534a" stroke-width="1.5" stroke-dasharray="4 2"/><rect x="124" y="78" width="76" height="18" fill="none" stroke="#5c534a" stroke-width="1.5"/><line x1="162" y1="78" x2="162" y2="96" stroke="#5c534a" stroke-width="1.2"/>',
    'cornice-dentils': '<rect x="122" y="46" width="100" height="12" fill="none" stroke="#6b4c3b" stroke-width="1.5" stroke-dasharray="4 2"/><g fill="none" stroke="#6b4c3b" stroke-width="1.2"><rect x="128" y="58" width="10" height="14"/><rect x="146" y="58" width="10" height="14"/><rect x="164" y="58" width="10" height="14"/><rect x="182" y="58" width="10" height="14"/><rect x="200" y="58" width="10" height="14"/></g>',
    'shopfront-bay': '<rect x="128" y="34" width="88" height="72" rx="2" fill="none" stroke="#5c4637" stroke-width="1.6" stroke-dasharray="4 2"/><rect x="136" y="42" width="34" height="44" fill="none" stroke="#1d4e89" stroke-width="1.2"/><rect x="174" y="42" width="34" height="44" fill="none" stroke="#1d4e89" stroke-width="1.2"/><rect x="136" y="90" width="72" height="12" fill="none" stroke="#5c4637" stroke-width="1.2"/>',
    'shop-door': '<rect x="148" y="32" width="48" height="74" rx="2" fill="none" stroke="#5c4637" stroke-width="1.6" stroke-dasharray="4 2"/><rect x="155" y="40" width="34" height="32" fill="none" stroke="#1d4e89" stroke-width="1.2"/><rect x="155" y="78" width="34" height="20" fill="none" stroke="#5c4637" stroke-width="1.2"/><circle cx="188" cy="74" r="2.2" fill="#9c3d1a"/>',
    'shop-transom': '<path d="M132 82 A40 32 0 0 1 212 82 Z" fill="none" stroke="#6b4c3b" stroke-width="1.6" stroke-dasharray="4 2"/><line x1="172" y1="82" x2="172" y2="50" stroke="#6b4c3b" stroke-width="1.1"/><line x1="172" y1="82" x2="146" y2="60" stroke="#6b4c3b" stroke-width="1.1"/><line x1="172" y1="82" x2="198" y2="60" stroke="#6b4c3b" stroke-width="1.1"/>',
    'areaway-rail': '<line x1="126" y1="54" x2="218" y2="54" stroke="#2b2d30" stroke-width="1.8"/><line x1="126" y1="96" x2="218" y2="96" stroke="#2b2d30" stroke-width="1.8"/><g stroke="#2b2d30" stroke-width="1.2"><line x1="134" y1="54" x2="134" y2="96"/><line x1="150" y1="54" x2="150" y2="96"/><line x1="166" y1="54" x2="166" y2="96"/><line x1="182" y1="54" x2="182" y2="96"/><line x1="198" y1="54" x2="198" y2="96"/><line x1="210" y1="54" x2="210" y2="96"/></g>',
  };
  const inner = shapes[family] || '<rect x="138" y="38" width="68" height="62" rx="4" fill="none" stroke="#475569" stroke-width="1.6" stroke-dasharray="4 2"/><circle cx="172" cy="69" r="12" fill="none" stroke="#475569" stroke-width="1.2"/>';
  return `
  <g aria-label="Expected slot silhouette">
    <rect x="114" y="22" width="116" height="92" rx="4" fill="#f3efe7" stroke="#c9bfb0" stroke-width="1"/>
    ${inner}
  </g>`;
}

function buildThumbSvg(item, geom = null) {
  const tier = TIER_COLORS[item.detail.tier] || TIER_COLORS.starter;
  const built = Boolean(geom);
  const titleShort = item.title.length > 22 ? `${item.title.slice(0, 21)}…` : item.title;
  const headerText = `${item.item_id.toUpperCase()} · ${titleShort}`;
  const subtitle = built
    ? `${geom.triangles} tris · ${geom.materials} mats · placed`
    : `Open · ${item.detail.effort.minutes} min · ${item.detail.effort.label || `${item.detail.effort.model} effort`}`;

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 150" width="240" height="150" role="img" aria-label="${esc(item.title)}">
  <defs>
    <clipPath id="hdr"><rect x="10" y="3" width="160" height="16"/></clipPath>
  </defs>
  <rect width="240" height="150" rx="8" fill="#faf7f2" stroke="#d5ccc0" stroke-width="1.2"/>
  <text x="10" y="15.5" font-family="ui-sans-serif,system-ui,sans-serif" font-size="8.4" font-weight="700" fill="#2c2520" clip-path="url(#hdr)">${esc(headerText)}</text>
  <rect x="176" y="6" width="54" height="13" rx="6.5" fill="${tier.bg}" stroke="${tier.fill}" stroke-width="0.8"/>
  <text x="203" y="15.2" text-anchor="middle" font-family="ui-sans-serif,system-ui,sans-serif" font-size="7.3" font-weight="700" fill="${tier.fill}">${tier.label}</text>
  ${drawFacadeMiniMap(item.spec.envelope, built)}
  ${built ? drawBuiltSilhouette(geom) : drawOpenGhost(item.spec.family)}
  <text x="10" y="136" font-family="ui-monospace,SFMono-Regular,monospace" font-size="8.2" fill="#4f463d">${esc(subtitle)}</text>
</svg>\n`;
}

export function generateAllThumbs(root = ROOT) {
  const itemsDir = join(root, 'desk/items');
  const thumbsDir = join(root, 'thumbs');
  mkdirSync(thumbsDir, { recursive: true });
  const files = readdirSync(itemsDir).filter((f) => /^a\d{3}\.json$/.test(f)).sort();
  let count = 0;

  for (const file of files) {
    const item = JSON.parse(readFileSync(join(itemsDir, file), 'utf8'));
    const gltfPath = join(root, 'parts', item.item_id, 'part.gltf');
    let geom = null;
    if (existsSync(gltfPath)) {
      const inspected = inspectGltfGeometry(readFileSync(gltfPath));
      if (inspected.ok) geom = inspected;
    }
    const outPath = join(thumbsDir, geom ? `${item.item_id}.svg` : `slot-${item.item_id}.svg`);
    const svg = buildThumbSvg(item, geom);
    writeFileSync(outPath, svg, 'utf8');
    count += 1;
  }
  return count;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const n = generateAllThumbs();
  console.log(`Generated ${n} deterministic SVG thumbnails in thumbs/`);
}
