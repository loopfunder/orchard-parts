import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { inspectImageHeader } from '../tools/desk-check/lib/glb-geometry.mjs';
import { activityState, claimUrl, PROJECT_SLUG, slotLabel } from '../src/activity.js';
import { makeReplay, replayFrame } from '../src/replay.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

const FORBIDDEN_AI_RE = /\b(?:openai|anthropic|claude|chatgpt|gpt-4|gpt-5|gemini|llama|sonnet|opus|haiku|deepseek|mistral|qwen|codex)\b/i;
const FORBIDDEN_TOKEN_RE = /\btokens?\b/i;
const FORBIDDEN_MONEY_RE = /\b(?:bounty|bounties|prize|prizes|payout|cash|usd|\$\d)\b/i;

describe('Thirty tickets contract (desk/items/a001..a030)', () => {
  const itemsDir = join(ROOT, 'desk/items');
  const files = readdirSync(itemsDir).filter((f) => /^a\d{3}\.json$/.test(f)).sort();

  it('contains exactly 30 tickets with Rung 1 bundle slot_kind, full detail contract, and concrete credit wording', () => {
    assert.equal(files.length, 30);

    const openTiers = { starter: 0, standard: 0, showcase: 0 };
    const kit = JSON.parse(readFileSync(join(ROOT, 'desk/kit.json'), 'utf8'));
    const seedSet = new Set(kit.seedIds);

    for (const file of files) {
      const item = JSON.parse(readFileSync(join(itemsDir, file), 'utf8'));
      assert.equal(item.slot_kind, 'bundle', `${file}: slot_kind must be bundle`);
      assert.equal(item.slot_path, `parts/${item.item_id}`);
      assert.equal(item.check_kind, 'auto');

      // Detail contract
      assert.ok(item.detail && typeof item.detail === 'object');
      assert.ok(typeof item.detail.summary === 'string' && item.detail.summary.length >= 60);
      assert.ok(['starter', 'standard', 'showcase'].includes(item.detail.tier));
      assert.ok(Number.isInteger(item.detail.effort?.minutes) && item.detail.effort.minutes > 0);
      assert.ok(['light', 'standard', 'heavy'].includes(item.detail.effort?.model));
      assert.ok(item.spec.envelope?.min?.length === 3 && item.spec.envelope?.max?.length === 3);
      assert.ok(typeof item.detail.preview === 'string' && item.detail.preview.length > 0);
      assert.ok(Array.isArray(item.detail.needs) && item.detail.needs.some((n) => /Blender 4 or newer/i.test(n)));

      // Concrete credit statement
      assert.match(item.brief, /handle appears on this part's plate in the street and in the street's credits list/i);

      // Tier triangle ranges match Spec 32
      const lim = item.spec.limits;
      if (item.detail.tier === 'starter') {
        assert.equal(lim.min_triangles, 1500);
        assert.equal(lim.max_triangles, 8000);
      } else if (item.detail.tier === 'standard') {
        assert.equal(lim.min_triangles, 6000);
        assert.equal(lim.max_triangles, 25000);
      } else {
        assert.equal(lim.min_triangles, 20000);
        assert.equal(lim.max_triangles, 60000);
      }

      if (!seedSet.has(item.item_id)) {
        openTiers[item.detail.tier] += 1;
      }
    }

    const openTotal = openTiers.starter + openTiers.standard + openTiers.showcase;
    assert.equal(openTotal, 26);
    assert.ok(openTiers.standard >= openTotal / 3, `standard ${openTiers.standard}/${openTotal} < 1/3`);
    assert.ok(openTiers.showcase >= openTotal / 6, `showcase ${openTiers.showcase}/${openTotal} < 1/6`);
  });
});

describe('Wording hard rules across site, docs, and tickets', () => {
  const checkedPaths = [
    'index.html',
    'README.md',
    'CONTRIBUTING.md',
    'docs/FORMAT.md',
    'docs/QUALITY.md',
    'desk/words.json',
    ...readdirSync(join(ROOT, 'desk/items')).filter((f) => f.endsWith('.json')).map((f) => `desk/items/${f}`),
  ];

  it('contains no AI vendor/model names, no word token, no money/prize wording, and no exclamation marks', () => {
    for (const rel of checkedPaths) {
      const text = readFileSync(join(ROOT, rel), 'utf8');
      assert.equal(FORBIDDEN_AI_RE.test(text), false, `${rel} mentions forbidden AI vendor/model name`);
      assert.equal(FORBIDDEN_TOKEN_RE.test(text), false, `${rel} contains forbidden word 'token'`);
      assert.equal(FORBIDDEN_MONEY_RE.test(text), false, `${rel} implies money or prizes`);
      // Allow <!doctype html> in index.html only
      const stripped = rel === 'index.html' ? text.replace(/^<!doctype html>/i, '') : text;
      assert.equal(stripped.includes('!'), false, `${rel} contains an exclamation mark`);
    }
  });
});

describe('Static site, vendored assets, live view, replay, and rendered shots', () => {
  it('index.html uses vendored Three.js, desk-kit.css, zero CDN scripts, and zero innerHTML in src/', () => {
    const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
    assert.match(html, /<link rel="stylesheet" href="\.\/src\/desk-kit\.css">/);
    assert.match(html, /<link rel="stylesheet" href="\.\/src\/style\.css">/);
    assert.doesNotMatch(html, /https?:\/\/[^"']*(?:cdn|unpkg|jsdelivr|googleapis|cdnjs)/i);
    assert.equal(existsSync(join(ROOT, 'vendor/three.mjs')), true);
    for (const file of readdirSync(join(ROOT, 'src')).filter((f) => f.endsWith('.js'))) {
      const code = readFileSync(join(ROOT, 'src', file), 'utf8');
      assert.equal(/\.innerHTML\b/.test(code), false, `src/${file} must not use innerHTML`);
    }
  });

  it('live activity and chronological replay modules work cleanly for orchard-parts', () => {
    assert.equal(PROJECT_SLUG, 'orchard-parts');
    assert.equal(claimUrl('a004'), 'https://loopfunder.com/help-build/orchard-parts?claim=a004');
    const st = activityState(null, {
      cursor: 'c1',
      live: [{ item_id: 'a004', state: 'claimed', handle: '~ada', since: '2026-12-02T06:00:00Z' }],
      events: [{ seq: 1, item_id: 'a001', kind: 'accepted', handle: '~orchard-seed', at: '2026-12-02T06:00:00Z' }],
    });
    assert.equal(slotLabel(st.live.get('a004')), 'Claimed by ~ada');

    const index = JSON.parse(readFileSync(join(ROOT, 'parts/index.json'), 'utf8'));
    assert.equal(index.counts.total, 30);
    assert.equal(index.counts.built, 4);
    const replay = makeReplay(index.items, []);
    assert.equal(replay.events.length, 4);
    const frame2 = replayFrame(replay, 2);
    assert.equal(frame2.ids.size, 2);
    const frameEnd = replayFrame(replay, 4);
    assert.equal(frameEnd.ids.size, 4);
  });

  it('published thumbnails are under 20 KiB and Blender shots exist with expected dimensions', () => {
    const thumbs = readdirSync(join(ROOT, 'thumbs')).filter((f) => f.endsWith('.svg'));
    assert.ok(thumbs.length >= 30, `expected at least 30 thumbs, got ${thumbs.length}`);
    for (const f of thumbs) {
      const size = statSync(join(ROOT, 'thumbs', f)).size;
      assert.ok(size > 200 && size <= 20 * 1024, `thumbs/${f} size ${size} outside 200..20480 B`);
    }

    const worldPath = join(ROOT, 'shots/world.jpg');
    assert.equal(existsSync(worldPath), true, 'missing shots/world.jpg');
    const worldHdr = inspectImageHeader(readFileSync(worldPath));
    assert.equal(worldHdr.ok, true);
    assert.equal(worldHdr.format, 'image/jpeg');
    assert.equal(worldHdr.width, 1600);

    for (const id of ['a001', 'a002', 'a003', 'a026']) {
      const p = join(ROOT, 'shots/parts', `${id}.jpg`);
      assert.equal(existsSync(p), true, `missing shots/parts/${id}.jpg`);
      const hdr = inspectImageHeader(readFileSync(p));
      assert.equal(hdr.ok, true);
      assert.equal(hdr.format, 'image/jpeg');
      assert.ok(hdr.width >= 640);
    }

    const clipPath = join(ROOT, 'shots/street.mp4');
    assert.equal(existsSync(clipPath), true, 'missing shots/street.mp4');
    assert.ok(statSync(clipPath).size > 50_000, 'shots/street.mp4 looks too small');
  });
});
