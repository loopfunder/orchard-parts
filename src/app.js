// Main UI controller for Orchard Street Parts.
// TextContent-only DOM updates, relative URLs, Walk/Orbit modes,
// 3D maker plates, street credits table, open-slot board links, live activity, and replay.
import { claimUrl, relativeTime, slotLabel, watchActivity } from './activity.js';
import { matchesPublishedMaker, workMaker, workTitle } from './part-identity.js';
import { createPresenceController } from './presence.js';
import { makeReplay, readTimeline, replayFrame } from './replay.js';
import { createOrchardViewer } from './viewer3d.js';

const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
const stackedLayout = window.matchMedia('(max-width: 960px)');

const els = {
  builtCount: document.getElementById('built-count'),
  openCount: document.getElementById('open-count'),
  triCount: document.getElementById('tri-count'),
  canvas: document.getElementById('scene-canvas'),
  cameraLabel: document.getElementById('camera-label'),
  viewerStatus: document.getElementById('viewer-status'),
  plateLayer: document.getElementById('plate-layer'),
  visitorLayer: document.getElementById('visitor-layer'),
  peopleCount: document.getElementById('people-count'),
  toggleVisitors: document.getElementById('toggle-visitors'),
  modeOrbit: document.getElementById('mode-orbit'),
  modeWalk: document.getElementById('mode-walk'),
  walkControls: document.getElementById('walk-controls'),
  replayLink: document.getElementById('replay-link'),
  partFileInput: document.getElementById('part-file-input'),
  previewBanner: document.getElementById('preview-banner'),
  previewBannerText: document.getElementById('preview-banner-text'),
  clearPreview: document.getElementById('clear-preview'),
  inspKicker: document.getElementById('insp-kicker'),
  inspTitle: document.getElementById('insp-title'),
  inspCommission: document.getElementById('insp-commission'),
  inspSummary: document.getElementById('insp-summary'),
  inspShotBox: document.getElementById('insp-shot-box'),
  inspShotImg: document.getElementById('insp-shot-img'),
  inspShotCaption: document.getElementById('insp-shot-caption'),
  inspFacts: document.getElementById('insp-facts'),
  inspNeedsWrap: document.getElementById('insp-needs-wrap'),
  inspNeeds: document.getElementById('insp-needs'),
  focusIn3d: document.getElementById('focus-in-3d'),
  claimSlotLink: document.getElementById('claim-slot-link'),
  copySlotLink: document.getElementById('copy-slot-link'),
  copyFeedback: document.getElementById('copy-feedback'),
  claimHow: document.getElementById('claim-how'),
  replayPanel: document.getElementById('replay-panel'),
  backToLive: document.getElementById('back-to-live'),
  replayDate: document.getElementById('replay-date'),
  replayTally: document.getElementById('replay-tally'),
  replayEvent: document.getElementById('replay-event'),
  replayScrubber: document.getElementById('replay-scrubber'),
  replayPlay: document.getElementById('replay-play'),
  replaySpeed: document.getElementById('replay-speed'),
  activityMode: document.getElementById('activity-mode'),
  happeningList: document.getElementById('happening-list'),
  liveAnnouncer: document.getElementById('live-announcer'),
  creditsList: document.getElementById('credits-list'),
  streetMedia: document.getElementById('street-media'),
  worldShotImg: document.getElementById('world-shot-img'),
  streetClipWrap: document.getElementById('street-clip-wrap'),
  streetClipVideo: document.getElementById('street-clip-video'),
  catalogueGrid: document.getElementById('catalogue-grid'),
};

let catalogue = null;
let selectedItem = null;
let activeFilter = 'all';
let latestActivity = null;
let viewer = null;
let replayData = null;
let replayTimer = null;
let replayStep = 0;
let replayRequest = 0;
const plateButtons = new Map();

function reveal(target) {
  target.focus({ preventScroll: true });
  target.scrollIntoView({ behavior: reducedMotion ? 'instant' : 'smooth', block: 'start' });
}

function addFact(dl, label, value) {
  const dt = document.createElement('dt');
  dt.textContent = label;
  const dd = document.createElement('dd');
  dd.textContent = value;
  dl.append(dt, dd);
}

function effortText(effort) {
  if (!effort) return 'standard effort';
  return effort.label || `${effort.model} effort`;
}

function renderInspector(item) {
  selectedItem = item;
  if (!item) return;

  const title = workTitle(item);
  els.inspKicker.textContent = `${item.item_id.toUpperCase()} · ${item.detail.tier.toUpperCase()} · ${item.built ? 'PLACED PART' : 'OPEN SLOT'}`;
  els.inspTitle.textContent = title;
  els.inspCommission.hidden = title === item.title;
  els.inspCommission.textContent = els.inspCommission.hidden ? '' : `Commission · ${item.title}`;
  els.inspSummary.textContent = item.detail.summary;

  els.inspFacts.replaceChildren();
  const env = item.spec.envelope;
  addFact(els.inspFacts, 'Slot box', `X ${env.min[0]}..${env.max[0]} m · Y ${env.min[1]}..${env.max[1]} m · Z ${env.min[2]}..${env.max[2]} m`);
  addFact(els.inspFacts, 'Support plane', item.spec.ground_plane?.label || 'sidewalk plane');
  addFact(els.inspFacts, 'Effort', `${item.detail.effort.minutes} min · ${effortText(item.detail.effort)} · ${item.points} pt`);
  addFact(els.inspFacts, 'Triangle range', `${item.spec.limits.min_triangles} to ${item.spec.limits.max_triangles} triangles`);

  if (item.built) addFact(els.inspFacts, 'Maker plate', workMaker(item));
  if (item.built && item.geometry && item.part) {
    addFact(els.inspFacts, 'Geometry', `${item.geometry.triangles} tris · ${item.geometry.parts} parts · ${item.geometry.materials} PBR mats`);
    addFact(els.inspFacts, 'Not-blocky', `${(item.geometry.off_axis_area_share * 100).toFixed(1)}% off-axis area · ${item.geometry.distinct_normals} face normals`);
    addFact(els.inspFacts, 'Bundle', `${(item.part.total_bytes / 1024).toFixed(1)} KiB · ${item.part.licence} · ${item.part.tool} ${item.part.tool_version}`);
    addFact(els.inspFacts, 'Note', item.part.note);
  } else if (!item.built) {
    addFact(els.inspFacts, 'Credit', 'Your handle on this part plate in the street and in the street credits list');
  }

  els.inspShotBox.hidden = false;
  els.inspShotImg.src = `./${item.detail.preview}`;
  const previewType = item.built ? (item.shotUrl ? 'studio render' : 'part preview') : 'slot blueprint';
  els.inspShotImg.alt = `${title} ${previewType}`;
  els.inspShotCaption.textContent = item.built
    ? `${item.item_id.toUpperCase()} · ${title} · ${item.builder ? `placed by ${workMaker(item)}` : workMaker(item)}`
    : `${item.item_id.toUpperCase()} · open ${item.detail.tier} slot on 103 Orchard Street`;

  els.inspNeeds.replaceChildren();
  for (const line of item.detail.needs) {
    const li = document.createElement('li');
    li.textContent = line;
    els.inspNeeds.append(li);
  }
  els.inspNeedsWrap.hidden = false;

  els.focusIn3d.hidden = !viewer;
  els.copySlotLink.hidden = false;
  els.claimSlotLink.hidden = item.built;
  els.claimHow.hidden = item.built;
  if (!item.built) {
    els.claimSlotLink.href = claimUrl(item.item_id);
  }

  for (const card of els.catalogueGrid.querySelectorAll('.card')) {
    card.classList.toggle('selected', card.dataset.itemId === item.item_id);
  }
}

function renderCredits() {
  if (!catalogue) return;
  els.creditsList.replaceChildren();
  const placed = catalogue.items.filter((i) => i.built);
  for (const item of placed) {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'credit-chip';
    btn.textContent = `${item.item_id.toUpperCase()} · ${workTitle(item)} — ${workMaker(item)} (${item.geometry?.triangles ?? 0} tris, ${item.part?.licence ?? 'CC-BY-4.0'})`;
    btn.addEventListener('click', () => {
      selectSlot(item.item_id);
      reveal(els.canvas);
    });
    li.append(btn);
    els.creditsList.append(li);
  }
}

function updateMakerPlates(projected) {
  const seen = new Set();
  for (const p of projected) {
    seen.add(p.itemId);
    let btn = plateButtons.get(p.itemId);
    if (!btn) {
      btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'maker-plate';
      btn.dataset.itemId = p.itemId;
      btn.textContent = `${p.itemId.toUpperCase()} · ${p.handle}`;
      btn.title = `${p.title} by ${p.handle}`;
      btn.addEventListener('click', () => selectSlot(p.itemId));
      plateButtons.set(p.itemId, btn);
      els.plateLayer.append(btn);
    }
    btn.hidden = false;
    btn.style.left = `${p.xPct.toFixed(1)}%`;
    btn.style.top = `${p.yPct.toFixed(1)}%`;
  }
  for (const [id, btn] of plateButtons) {
    if (!seen.has(id)) btn.hidden = true;
  }
}

function updateCatalogueLiveBadges() {
  for (const card of els.catalogueGrid.querySelectorAll('.card')) {
    const badge = card.querySelector('.badge-live');
    badge.textContent = slotLabel(latestActivity?.live?.get(card.dataset.itemId));
    badge.hidden = !badge.textContent;
  }
}

function renderCatalogue() {
  if (!catalogue) return;
  els.catalogueGrid.replaceChildren();
  const filtered = catalogue.items.filter((item) => {
    if (activeFilter === 'built') return item.built;
    if (activeFilter === 'open') return !item.built;
    if (['starter', 'standard', 'showcase'].includes(activeFilter)) return item.detail.tier === activeFilter;
    return true;
  });

  for (const item of filtered) {
    const title = workTitle(item);
    const card = document.createElement('article');
    card.className = 'card';
    card.dataset.itemId = item.item_id;
    if (selectedItem?.item_id === item.item_id) card.classList.add('selected');

    const mainBtn = document.createElement('button');
    mainBtn.type = 'button';
    mainBtn.className = 'card-trigger';

    const img = document.createElement('img');
    img.className = 'card-thumb';
    img.loading = 'lazy';
    img.width = 240;
    img.height = 150;
    img.src = `./${item.detail.preview}`;
    img.alt = title;

    const body = document.createElement('div');
    body.className = 'card-body';

    const badges = document.createElement('div');
    badges.className = 'card-badges';

    const bStatus = document.createElement('span');
    bStatus.className = `badge ${item.built ? 'badge-built' : 'badge-open'}`;
    bStatus.textContent = item.built ? 'Placed' : 'Open slot';
    badges.append(bStatus);

    const bTier = document.createElement('span');
    bTier.className = `badge badge-${item.detail.tier}`;
    bTier.textContent = item.detail.tier;
    badges.append(bTier);

    const bLive = document.createElement('span');
    bLive.className = 'badge badge-live';
    badges.append(bLive);

    const h3 = document.createElement('h3');
    h3.className = 'card-title';
    h3.textContent = `${item.item_id.toUpperCase()} · ${title}`;

    const desc = document.createElement('p');
    desc.className = 'card-desc';
    desc.textContent = item.built
      ? [workMaker(item), item.geometry && `${item.geometry.triangles} tris`, item.part && `${(item.part.total_bytes / 1024).toFixed(0)} KiB`].filter(Boolean).join(' · ')
      : `${item.detail.effort.minutes} min · ${effortText(item.detail.effort)} · ${item.points} pt`;

    body.append(badges, h3, desc);
    mainBtn.append(img, body);
    mainBtn.addEventListener('click', () => {
      selectSlot(item.item_id);
      if (stackedLayout.matches) reveal(els.inspTitle);
    });
    card.append(mainBtn);

    if (!item.built) {
      const foot = document.createElement('div');
      foot.className = 'card-foot';
      const ticketLink = document.createElement('a');
      ticketLink.className = 'card-ticket-link';
      ticketLink.href = claimUrl(item.item_id);
      ticketLink.textContent = `Open board ticket ${item.item_id.toUpperCase()}`;
      foot.append(ticketLink);
      card.append(foot);
    }

    els.catalogueGrid.append(card);
  }
  updateCatalogueLiveBadges();
}

function focusSlot(item) {
  if (!viewer) return;
  viewer.focusItem(item.item_id);
  els.cameraLabel.textContent = workTitle(item);
  for (const button of document.querySelectorAll('[data-view]')) {
    button.setAttribute('aria-pressed', 'false');
  }
}

function selectSlot(itemId) {
  const item = catalogue?.items.find((i) => i.item_id === itemId);
  if (!item) return;
  renderInspector(item);
  focusSlot(item);
  if (window.location.hash !== `#${itemId}`) {
    history.pushState(null, '', `#${itemId}`);
  }
}

function syncSelectionFromHash() {
  const id = window.location.hash.slice(1);
  const linked = catalogue.items.find((item) => item.item_id === id);
  renderInspector(linked ?? catalogue.items.find((item) => item.built) ?? catalogue.items[0]);
  if (linked) focusSlot(linked);
  else setCameraPreset('overview');
}

function renderHappening(state, offline = false) {
  els.happeningList.replaceChildren();
  els.activityMode.textContent = offline
    ? 'Offline fallback · showing local published catalogue'
    : 'Live desk activity active';

  const rows = [];
  if (state?.live) {
    for (const row of state.live.values()) {
      rows.push(`${row.item_id.toUpperCase()} · ${slotLabel(row)} (${relativeTime(row.since)})`);
    }
  }
  if (state?.recent?.length) {
    for (const ev of state.recent.slice(0, 6)) {
      const item = catalogue?.items.find((entry) => entry.item_id === ev.item_id);
      const published = state.accepted.get(ev.item_id) === ev && matchesPublishedMaker(item, ev.handle);
      const event = published ? `${workTitle(item)} accepted by ${workMaker(item)}` : `${ev.kind} by ${ev.handle || 'contributor'}`;
      rows.push(`${ev.item_id.toUpperCase()} · ${event} (${relativeTime(ev.at)})`);
    }
  }
  if (rows.length === 0 && catalogue) {
    for (const built of catalogue.items.filter((i) => i.built)) {
      rows.push(`${built.item_id.toUpperCase()} · ${workTitle(built)} placed by ${workMaker(built)}`);
    }
  }
  for (const text of rows) {
    const li = document.createElement('li');
    li.textContent = text;
    els.happeningList.append(li);
  }
  if (rows[0]) els.liveAnnouncer.textContent = rows[0];
}

function updateReplayUI(step) {
  if (!replayData) return;
  replayStep = step;
  els.replayScrubber.value = String(step);
  const frame = replayFrame(replayData, step);
  viewer?.applyReplayVisible(frame.ids);
  els.replayTally.textContent = `${frame.ids.size} placed`;
  els.replayDate.textContent = frame.event?.at ? new Date(frame.event.at).toISOString().slice(0, 16).replace('T', ' ') : 'Empty street';
  els.replayEvent.textContent = frame.event
    ? [frame.event.id.toUpperCase(), frame.event.title, frame.event.handle].filter(Boolean).join(' · ')
    : 'Start of build';
}

function stopReplayTimer() {
  if (replayTimer) {
    clearInterval(replayTimer);
    replayTimer = null;
  }
  els.replayPlay.textContent = 'Play';
}

async function enterReplayMode(showPanel = false) {
  if (!catalogue) return;
  const request = ++replayRequest;
  els.replayPanel.hidden = false;
  if (showPanel) reveal(els.replayPanel);
  const timeline = await readTimeline();
  if (request !== replayRequest) return;
  replayData = makeReplay(catalogue.items, timeline?.items ?? []);
  els.replayScrubber.max = String(replayData.events.length);
  updateReplayUI(0);
}

function setNavMode(mode) {
  if (!viewer) return;
  const actual = viewer.setMode(mode);
  const isWalk = actual === 'walk';
  els.modeOrbit.setAttribute('aria-pressed', String(!isWalk));
  els.modeWalk.setAttribute('aria-pressed', String(isWalk));
  els.walkControls.hidden = !isWalk;
  els.cameraLabel.textContent = isWalk ? 'Sidewalk walk (WASD or arrows)' : 'Street overview';
}

function setCameraPreset(name) {
  if (!viewer) return;
  els.modeOrbit.setAttribute('aria-pressed', 'true');
  els.modeWalk.setAttribute('aria-pressed', 'false');
  els.walkControls.hidden = true;
  els.cameraLabel.textContent = viewer.setPreset(name);
  for (const button of document.querySelectorAll('[data-view]')) {
    button.setAttribute('aria-pressed', String(button.dataset.view === name));
  }
}

async function boot() {
  try {
    const res = await fetch('./parts/index.json', { cache: 'no-store' });
    if (!res.ok) throw new Error(`Catalogue HTTP ${res.status}`);
    catalogue = await res.json();
  } catch (err) {
    els.viewerStatus.textContent = `Could not load street catalogue: ${err.message}`;
    return;
  }

  els.builtCount.textContent = String(catalogue.counts.built);
  els.openCount.textContent = String(catalogue.counts.open);
  const totalTris = catalogue.items.reduce((sum, i) => sum + (i.geometry?.triangles ?? 0), 0);
  els.triCount.textContent = totalTris.toLocaleString('en-US');

  if (catalogue.worldShot) {
    els.streetMedia.hidden = false;
    els.worldShotImg.src = `./${catalogue.worldShot}`;
  }
  if (catalogue.streetClip) {
    els.streetClipWrap.hidden = false;
    els.streetClipVideo.src = `./${catalogue.streetClip}`;
  }

  const presence = createPresenceController({
    onChange(peers, count) {
      els.visitorLayer.replaceChildren();
      els.peopleCount.textContent = count > 0 ? `${count} people here` : '';
      for (const peer of peers) {
        const dot = document.createElement('span');
        dot.className = 'visitor-dot';
        dot.style.left = `${Math.max(8, Math.min(92, (peer.x / 20.34) * 100))}%`;
        dot.style.top = `${Math.max(12, Math.min(88, 90 - (peer.y / 16.78) * 76))}%`;
        dot.textContent = peer.handle;
        els.visitorLayer.append(dot);
      }
    },
  });

  try {
    viewer = createOrchardViewer(els.canvas, {
      reducedMotion,
      onSelectSlot: selectSlot,
      onCameraMove: (pt) => presence.move(pt),
      onPlatesUpdate: updateMakerPlates,
    });
    const mounted = await viewer.loadCatalogue(catalogue.items);
    els.viewerStatus.textContent = `${mounted} parts placed on 103 Orchard Street`;
  } catch (err) {
    viewer?.dispose();
    viewer = null;
    els.viewerStatus.textContent = `3D canvas unavailable (${err.message}); rendered shots remain inspectable`;
  }

  renderCatalogue();
  renderCredits();
  renderHappening(null, true);

  syncSelectionFromHash();
  window.addEventListener('hashchange', syncSelectionFromHash);

  els.modeOrbit.disabled = !viewer;
  els.modeWalk.disabled = !viewer;
  els.modeOrbit.addEventListener('click', () => setNavMode('orbit'));
  els.modeWalk.addEventListener('click', () => setNavMode('walk'));

  for (const btn of document.querySelectorAll('[data-walk]')) {
    btn.addEventListener('click', () => {
      const [dx, dz] = btn.dataset.walk.split(',').map(Number);
      viewer?.walkStep(dx, dz);
    });
  }

  for (const btn of document.querySelectorAll('[data-view]')) {
    btn.disabled = !viewer;
    btn.addEventListener('click', () => setCameraPreset(btn.dataset.view));
  }
  for (const btn of document.querySelectorAll('[data-zoom]')) {
    btn.disabled = !viewer;
    btn.addEventListener('click', () => viewer?.zoom(Number(btn.dataset.zoom)));
  }
  els.partFileInput.disabled = !viewer;

  for (const btn of document.querySelectorAll('[data-filter]')) {
    btn.addEventListener('click', () => {
      activeFilter = btn.dataset.filter;
      for (const b of document.querySelectorAll('[data-filter]')) {
        b.setAttribute('aria-pressed', String(b === btn));
      }
      renderCatalogue();
    });
  }

  els.focusIn3d.addEventListener('click', () => {
    if (selectedItem && viewer) {
      focusSlot(selectedItem);
      if (stackedLayout.matches) reveal(els.canvas);
    }
  });

  els.copySlotLink.addEventListener('click', async () => {
    if (!selectedItem) return;
    const url = `${window.location.origin}${window.location.pathname}#${selectedItem.item_id}`;
    try {
      await navigator.clipboard.writeText(url);
      els.copyFeedback.textContent = 'Link copied';
    } catch {
      els.copyFeedback.textContent = url;
    }
  });

  els.partFileInput.addEventListener('change', async () => {
    const file = els.partFileInput.files?.[0];
    if (!file || !viewer) return;
    try {
      const payload = file.name.toLowerCase().endsWith('.glb') ? await file.arrayBuffer() : await file.text();
      const box = viewer.previewLocalPart(file.name, payload);
      els.previewBanner.hidden = false;
      els.previewBannerText.textContent = `Local preview: ${file.name} (${(file.size / 1024).toFixed(1)} KiB, bounds ${box.min.join(',')} to ${box.max.join(',')})`;
    } catch (err) {
      els.previewBanner.hidden = false;
      els.previewBannerText.textContent = `Preview failed: ${err.message}`;
    }
  });
  els.clearPreview.addEventListener('click', () => {
    viewer?.clearPreview();
    els.previewBanner.hidden = true;
    els.partFileInput.value = '';
  });

  els.toggleVisitors.addEventListener('click', () => {
    const next = els.toggleVisitors.getAttribute('aria-pressed') !== 'true';
    els.toggleVisitors.setAttribute('aria-pressed', String(next));
    els.toggleVisitors.textContent = next ? 'Hide visitors' : 'Show visitors';
    void presence.enable(next);
  });

  els.replayLink.addEventListener('click', (e) => {
    e.preventDefault();
    void enterReplayMode(true);
  });
  els.backToLive.addEventListener('click', () => {
    replayRequest++;
    replayData = null;
    stopReplayTimer();
    els.replayPanel.hidden = true;
    viewer?.applyReplayVisible(null);
    reveal(els.replayLink);
  });
  els.replayScrubber.addEventListener('input', () => {
    stopReplayTimer();
    updateReplayUI(Number(els.replayScrubber.value));
  });
  els.replayPlay.addEventListener('click', () => {
    if (!replayData) return;
    if (replayTimer) {
      stopReplayTimer();
      return;
    }
    if (replayStep >= replayData.events.length) updateReplayUI(0);
    els.replayPlay.textContent = 'Pause';
    const speed = Number(els.replaySpeed.value) || 1;
    const ms = Math.max(120, Math.round(700 / speed));
    replayTimer = setInterval(() => {
      if (replayStep >= replayData.events.length) {
        stopReplayTimer();
        return;
      }
      updateReplayUI(replayStep + 1);
    }, ms);
  });

  if (new URLSearchParams(window.location.search).get('replay') === '1') {
    await enterReplayMode();
  }

  const activity = watchActivity({
    onUpdate(state) {
      latestActivity = state;
      viewer?.applyLiveStates(state.live);
      renderHappening(state, false);
      updateCatalogueLiveBadges();
    },
    onOffline() {
      renderHappening(latestActivity, true);
    },
  });
  activity.setLive(!document.hidden);
  document.addEventListener('visibilitychange', () => activity.setLive(!document.hidden));
}

void boot();
