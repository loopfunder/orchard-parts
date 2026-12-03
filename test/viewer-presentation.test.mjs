import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import { makeReplay } from '../src/replay.js';

const registry = JSON.parse(readFileSync(new URL('../parts/index.json', import.meta.url)));
const slot = registry.items.find((item) => item.item_id === 'a024');
const seed = registry.items.find((item) => item.item_id === 'a001');
const open = registry.items.find((item) => item.item_id === 'a030');
const work = {
  ...slot,
  built: true,
  builder: '~sol-seed-d',
  part: { ...seed.part, title: 'Juniper Fanlight', seed: false },
  geometry: seed.geometry,
};
const uncredited = { ...work, item_id: 'a022', builder: null, part: { ...work.part, title: '' } };
const items = [seed, work, uncredited, open];

class Element extends EventTarget {
  children = [];
  dataset = {};
  className = '';
  text = '';
  attributes = new Map();
  classList = {
    add: (name) => this.classList.toggle(name, true),
    toggle: (name, visible) => {
      const classes = new Set(this.className.split(' ').filter(Boolean));
      if (visible) classes.add(name);
      else classes.delete(name);
      this.className = [...classes].join(' ');
    },
  };

  get textContent() { return this.text + this.children.map((child) => child.textContent).join(''); }
  set textContent(value) { this.text = value; this.children = []; }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  setAttribute(name, value) { this.attributes.set(name, value); }
  getAttribute(name) { return this.attributes.get(name); }
  querySelectorAll(selector) {
    return this.children.flatMap((child) => [
      ...(child.className.split(' ').includes(selector.slice(1)) ? [child] : []),
      ...child.querySelectorAll(selector),
    ]);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  getContext() { return null; }
}

const timelineRow = {
  item_id: work.item_id,
  title: slot.title,
  handle: work.builder,
  accepted_at: '2026-12-03T10:30:00Z',
};

test('replay credits the current work while preserving previous installations and removals', () => {
  const historical = {
    ...timelineRow,
    title: 'Earlier installation',
    handle: '~earlier-maker',
    accepted_at: '2026-12-03T08:00:00Z',
    removed_at: '2026-12-03T09:00:00Z',
  };
  const history = makeReplay(items, [historical, timelineRow]).events.filter((event) => event.id === slot.item_id);
  assert.deepEqual(history.map(({ title, handle, remove }) => [title, handle, remove]), [
    [historical.title, historical.handle, false],
    [historical.title, historical.handle, true],
    [work.part.title, work.builder, false],
  ]);
  const otherAccount = { ...timelineRow, handle: '@sol-seed-d' };
  const otherEvent = makeReplay(items, [otherAccount]).events.find(e => e.handle === otherAccount.handle);
  assert.equal(otherEvent?.title, slot.title);
  const mismatched = makeReplay(items, [{ ...timelineRow, handle: historical.handle }]).events;
  assert.equal(mismatched.find((event) => event.handle === historical.handle).title, slot.title);
});

test('the offline replay uses the published work title and registry credit', () => {
  const fallback = makeReplay(items, []).events.find((event) => event.id === slot.item_id);
  assert.equal(fallback.title, work.part.title);
  assert.equal(fallback.handle, work.builder);
});

test('the gallery renders catalogue identity and navigation in its static fallback', async (t) => {
  const elements = new Map();
  const element = (id) => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  const document = Object.assign(new EventTarget(), {
    hidden: false,
    getElementById: element,
    querySelectorAll: () => [],
    createElement: () => new Element(),
  });
  const initial = 'https://gallery.example/orchard/?replay=1#a024';
  const window = Object.assign(new EventTarget(), {
    location: new URL(initial),
    matchMedia: () => ({ matches: false }),
  });
  const stack = [initial];
  let position = 0;
  const navigate = (next) => { window.location = new URL(next, window.location); };
  function traverse(offset) {
    const next = position + offset;
    if (!(next in stack)) return;
    position = next;
    navigate(stack[position]);
    window.dispatchEvent(new Event('hashchange'));
  }
  function push(_state, _title, next) {
    navigate(next);
    stack.splice(++position, stack.length, window.location.href);
  }
  function replace(_state, _title, next) {
    navigate(next);
    stack[position] = window.location.href;
  }

  const activity = Promise.withResolvers();
  const catalogue = { ...registry, items };
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url === './parts/index.json') return { ok: true, json: async () => catalogue };
    if (url.searchParams.get('action') === 'timeline') return { ok: true, json: async () => ({ project: 'orchard-parts', items: [] }) };
    if (url.searchParams.get('action') === 'activity') return activity.promise;
    assert.fail('Unexpected fetch');
  });
  Object.assign(globalThis, { document, window, history: { pushState: push, replaceState: replace } });
  t.after(() => {
    document.hidden = true;
    document.dispatchEvent(new Event('visibilitychange'));
    delete globalThis.document;
    delete globalThis.window;
    delete globalThis.history;
  });

  await import('../src/app.js');
  await setImmediate();
  const cardFor = (id) => element('catalogue-grid').children.find((card) => card.dataset.itemId === id);
  const buttonFor = (id) => cardFor(id).children[0];

  await t.test('a direct part link renders the submitted title, commission and registry maker throughout', () => {
    assert.equal(window.location.href, initial);
    assert.equal(element('insp-title').textContent, work.part.title);
    assert.match(element('insp-shot-caption').textContent, /Juniper Fanlight · placed by ~sol-seed-d/);
    assert.equal(element('insp-commission').textContent, `Commission · ${slot.title}`);
    assert.match(cardFor(work.item_id).textContent, /Juniper Fanlight.*~sol-seed-d/);
    assert.match(element('credits-list').textContent, /Juniper Fanlight.*~sol-seed-d/);
    assert.match(element('happening-list').textContent, /Juniper Fanlight placed by ~sol-seed-d/);
  });

  await t.test('card selections create one entry per part and Back and Forward restore selection', () => {
    buttonFor(open.item_id).dispatchEvent(new Event('click'));
    assert.equal(window.location.hash, '#a030');
    assert.equal(element('insp-title').textContent, open.title);
    assert.equal(element('claim-slot-link').hidden, false);
    assert.match(element('claim-slot-link').href, /\?claim=a030$/);
    assert.equal(element('insp-commission').hidden, true);
    buttonFor(open.item_id).dispatchEvent(new Event('click'));
    traverse(-1);
    assert.equal(window.location.hash, '#a024');
    assert.equal(element('insp-title').textContent, work.part.title);
    assert.equal(element('claim-slot-link').hidden, true);
    traverse(1);
    assert.equal(window.location.hash, '#a030');
    assert.equal(element('insp-title').textContent, open.title);
  });

  await t.test('a live update preserves the selected card and uses the current work only for acceptance', async () => {
    const currentCard = cardFor(open.item_id);
    const currentButton = buttonFor(open.item_id);
    let focusCalls = 0;
    let scrollCalls = 0;
    for (const id of ['scene-canvas', 'insp-title']) {
      element(id).focus = () => focusCalls++;
      element(id).scrollIntoView = () => scrollCalls++;
    }
    activity.resolve({
      ok: true,
      json: async () => ({
        cursor: '1',
        live: [{ item_id: open.item_id, state: 'claimed', handle: '~waiting' }],
        events: [
          { seq: 1, item_id: work.item_id, kind: 'submitted', title: slot.title, handle: '~earlier-maker' },
          { seq: 2, item_id: work.item_id, kind: 'accepted', title: slot.title, handle: work.builder },
        ],
      }),
    });
    await setImmediate();
    assert.ok(cardFor(open.item_id) === currentCard, 'the refresh must preserve the card node');
    assert.ok(buttonFor(open.item_id) === currentButton, 'the refresh must preserve the focused button node');
    assert.equal(element('insp-title').textContent, open.title);
    assert.equal(window.location.hash, '#a030');
    assert.equal(focusCalls, 0);
    assert.equal(scrollCalls, 0);
    assert.match(currentCard.textContent, /Claimed by ~waiting/);
    const [accepted, submitted] = element('happening-list').children.slice(1);
    assert.match(accepted.textContent, /Juniper Fanlight accepted by ~sol-seed-d/);
    assert.match(submitted.textContent, /submitted by ~earlier-maker/);
    assert.doesNotMatch(submitted.textContent, /Juniper Fanlight/);
  });

  await t.test('legacy placed entries fall back to the commission without inventing a maker', () => {
    buttonFor(uncredited.item_id).dispatchEvent(new Event('click'));
    assert.equal(element('insp-title').textContent, uncredited.title);
    assert.equal(element('insp-commission').hidden, true);
    assert.match(element('insp-shot-caption').textContent, /Maker unlisted/);
    assert.doesNotMatch(cardFor(uncredited.item_id).textContent, /orchard-seed|null|undefined/);
  });
});
