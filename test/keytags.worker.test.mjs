// In-process tests for the shop reset: key tags, out-of-stock and photo-less listings.
// Runs the real site Worker with an in-memory store (no wrangler or network needed):
//   node --test test/keytags.worker.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../site/worker.js';
import { priceCart, CartError } from '../site/shop.js';

function memoryKV() {
  const m = new Map();
  return {
    async get(k, type) { if (!m.has(k)) return null; const v = m.get(k); return type === 'json' ? JSON.parse(v) : v; },
    async put(k, v) { m.set(k, typeof v === 'string' ? v : String(v)); },
    async delete(k) { m.delete(k); },
    async list({ prefix = '' } = {}) { return { keys: [...m.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }; },
  };
}
const env = { DATA: memoryKV(), OWNER_PASSWORD: 'test-pass', SESSION_SECRET: 's', SQUARE_ENV: 'sandbox', ASSETS: { fetch: async () => new Response('', { status: 404 }) } };
const ctx = { waitUntil() {}, passThroughOnException() {} };
const ORIGIN = 'http://local.test';
let jar = '';
async function call(path, { body, method } = {}) {
  const headers = { Cookie: jar, Origin: ORIGIN };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const r = await worker.fetch(new Request(ORIGIN + path, { method: method || (body !== undefined ? 'POST' : 'GET'), headers, body: body !== undefined ? JSON.stringify(body) : undefined }), env, ctx);
  const sc = r.headers.get('Set-Cookie'); if (sc) jar = sc.split(';')[0];
  const text = await r.text(); let json; try { json = JSON.parse(text); } catch {}
  return { status: r.status, text, json };
}
const state = async () => (await call('/api/studio/state')).json;
const ops = async (list) => { const s = await state(); return call('/api/studio/products', { body: { ops: list, baseVersion: s.draft.version } }); };

test('reset the shop: only the Bowtie hat and an out-of-stock key tag', async () => {
  assert.equal((await call('/api/studio/login', { body: { password: 'test-pass' } })).status, 200);
  const s = await state();
  const keep = 'bowtie-leather-patch-hat-gray';
  assert.ok(s.draft.products.some((p) => p.id === keep));

  // Hide everything except the Bowtie hat (stickers, sheet, Rabbit hat).
  let r = await ops(s.draft.products.filter((p) => p.id !== keep).map((p) => ({ op: 'update', id: p.id, fields: { status: 'hidden' } })));
  assert.equal(r.status, 200, r.text);

  // New key tag without photos, out of stock.
  r = await ops([{ op: 'create', fields: { title: 'Key Tag', type: 'keytag', price: 1000, collection: 'Key Tags', soldOut: true } }]);
  assert.equal(r.status, 200, r.text);
  const tag = r.json.draft.products.find((p) => p.type === 'keytag');
  assert.ok(tag, 'key tag created');
  assert.deepEqual(tag.images, ['/img/coming-soon.svg']);
  assert.equal(tag.soldOut, true);

  // A product needs a price.
  assert.equal((await ops([{ op: 'create', fields: { title: 'No price', type: 'keytag' } }])).status, 400);

  const d = (await state()).draft;
  const hat = d.products.find((p) => p.id === keep);
  r = await ops([{ op: 'approve', id: tag.id, rev: tag.rev }, ...(hat.approvedRev === hat.rev ? [] : [{ op: 'approve', id: hat.id, rev: hat.rev }])]);
  assert.equal(r.status, 200, r.text);
  r = await call('/api/studio/publish', { body: {} });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.count, 2);

  const pub = (await call('/api/catalog')).json;
  assert.deepEqual(pub.products.map((p) => p.id).sort(), [keep, tag.id].sort());
  assert.equal(pub.products.find((p) => p.id === tag.id).soldOut, true);

  // Home page: no stickers or shirts, key tag shown as out of stock, new shipping wording.
  jar = '';
  const home = (await call('/')).text;
  assert.doesNotMatch(home, /data-t="sticker"/);
  assert.doesNotMatch(home, /id="shirts"/);
  assert.doesNotMatch(home, /T-shirts/);
  assert.match(home, /Bowtie Leather-Patch Hat/);
  assert.match(home, /Key Tag/);
  assert.match(home, /disabled>Out of stock</);
  assert.match(home, /\$10<\/b>key tags/);
  assert.match(home, /\$30<\/b>leather-patch hats/);
  assert.match(home, /lower 48 states/);
  assert.match(home, /ships within 48 hours/);
  assert.match(home, /Contact Mike before you order/);
  assert.match(home, /service charges come out of the refund/);
  assert.doesNotMatch(home, /refund policy|returns/i);
  const data = JSON.parse(home.match(/<script id="catalog-data" type="application\/json">(.*?)<\/script>/s)[1]);
  assert.ok(!data.items[tag.id], 'out-of-stock items are not buyable in the bag');

  // Product page: out of stock, no Add to bag.
  const pdp = (await call(`/p/${tag.id}/`)).text;
  assert.match(pdp, /disabled>Out of stock</);
  assert.doesNotMatch(pdp, new RegExp(`data-add="${tag.id}"`));
  assert.match(pdp, /OutOfStock/);

  // Checkout refuses it (server side).
  const co = await call('/api/checkout', { body: { items: [{ id: tag.id, qty: 1 }] } });
  assert.equal(co.status, 400);
  assert.match(co.json.error, /out of stock/);

  // Back in stock needs no re-approval; it is buyable after Publish.
  jar = (await call('/api/studio/login', { body: { password: 'test-pass' } }), jar);
  r = await ops([{ op: 'update', id: tag.id, fields: { soldOut: false } }]);
  assert.equal(r.status, 200, r.text);
  const t2 = r.json.draft.products.find((p) => p.id === tag.id);
  assert.equal(t2.approvedRev, t2.rev, 'stock changes keep approval');
  await call('/api/studio/publish', { body: {} });
  jar = '';
  const home2 = (await call('/')).text;
  assert.match(home2, new RegExp(`data-add="${tag.id}"`));
});

test('cart pricing rejects out-of-stock items atomically', () => {
  const cat = { shipping: { envelope: 1000, package: 1000, freeOver: 0 }, products: [{ id: 'k', type: 'keytag', title: 'Key Tag', price: 1000, status: 'live', soldOut: true }, { id: 'h', type: 'hat', title: 'Hat', price: 3000, status: 'live' }] };
  assert.throws(() => priceCart(cat, { items: [{ id: 'h', qty: 1 }, { id: 'k', qty: 1 }] }), CartError);
  const ok = priceCart(cat, { items: [{ id: 'h', qty: 2 }] });
  assert.equal(ok.subtotal, 6000);
  assert.equal(ok.shipping, 1000);
});

test('clean product addresses and stock counts', async () => {
  jar = '';
  await call('/api/studio/login', { body: { password: 'test-pass' } });
  let s = await state();
  const tag = s.draft.products.find((p) => p.type === 'keytag');
  // Clean address: old id redirects to the title-based one, which serves the page.
  jar = '';
  // Rename so the id no longer matches the title, like photo uploads ("new-u…").
  await call('/api/studio/login', { body: { password: 'test-pass' } });
  let rr = await ops([{ op: 'update', id: tag.id, fields: { title: 'Key Tag — GET UP (Natural)' } }]);
  const tg = rr.json.draft.products.find((p) => p.id === tag.id);
  await ops([{ op: 'approve', id: tag.id, rev: tg.rev }]);
  await call('/api/studio/publish', { body: {} });
  jar = '';
  const old = await worker.fetch(new Request(`${ORIGIN}/p/${tag.id}/`), env, ctx);
  assert.equal(old.status, 301);
  assert.equal(new URL(old.headers.get('location')).pathname, '/p/key-tag-get-up-natural/');
  assert.match((await call('/p/key-tag-get-up-natural/')).text, /<h1>Key Tag — GET UP \(Natural\)<\/h1>/);
  assert.match((await call('/')).text, /href="\/p\/key-tag-get-up-natural\/"/);
  // Stock: 2 on hand, no re-approval, "Only 2 left", cart refuses 3.
  await call('/api/studio/login', { body: { password: 'test-pass' } });
  let r = await ops([{ op: 'update', id: tag.id, fields: { stock: 2 } }]);
  assert.equal(r.status, 200, r.text);
  const t2 = r.json.draft.products.find((p) => p.id === tag.id);
  assert.equal(t2.approvedRev, t2.rev);
  await call('/api/studio/publish', { body: {} });
  jar = '';
  assert.doesNotMatch((await call('/key-tags')).text, /left/i);
  const co = await call('/api/checkout', { body: { items: [{ id: tag.id, qty: 3 }] } });
  assert.equal(co.status, 400);
  assert.match(co.json.error, /that many/);
  // A real sale of 2 takes it to 0 → Out of stock.
  const { takeFromStock } = await import('../site/shop.js');
  await takeFromStock(env, [{ id: tag.id, qty: 2 }]);
  const pub = await env.DATA.get('catalog:published', 'json');
  const pt = pub.products.find((p) => p.id === tag.id);
  assert.equal(pt.stock, 0); assert.equal(pt.soldOut, true);
  assert.match((await call('/key-tags')).text, /disabled>Out of stock</);
  // Blank = stop counting.
  await call('/api/studio/login', { body: { password: 'test-pass' } });
  r = await ops([{ op: 'update', id: tag.id, fields: { stock: null, soldOut: false } }]);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.draft.products.find((p) => p.id === tag.id).stock, undefined);
});

test('pick-your-color hats: a choice per color, each with its own count', async () => {
  jar = '';
  await call('/api/studio/login', { body: { password: 'test-pass' } });
  const colors = ['Gray / white mesh', 'Camo / black mesh', 'All black'];
  let r = await ops([{ op: 'create', fields: { title: 'Custom Leather-Patch Hat — Pick Your Color', type: 'hat', price: 2999, collection: 'Leather-Patch Hats', images: ['/img/p/hat-gray-white.jpg'], choices: { label: 'Hat color', values: colors.map((name) => ({ name, stock: 3 })) } } }]);
  assert.equal(r.status, 200, r.text);
  const hat = r.json.draft.products.find((p) => p.title.startsWith('Custom Leather-Patch Hat'));
  assert.deepEqual(hat.images, ['/img/p/hat-gray-white.jpg']);
  await ops([{ op: 'approve', id: hat.id, rev: hat.rev }]);
  await call('/api/studio/publish', { body: {} });
  jar = '';
  const cat = (await call('/api/catalog')).json;
  assert.equal(cat.products.find((p) => p.id === hat.id).choices.values.length, 3);
  // Card links to the product page to choose; the page has the color picker.
  const hats = (await call('/hats')).text;
  assert.match(hats, />Choose options</);
  const page = (await call(`/p/custom-leather-patch-hat-pick-your-color/`)).text;
  assert.match(page, /<select id="opt-/);
  assert.doesNotMatch(page, /only \d+ left/i);
  // Checkout needs a valid color, and no more than that color has.
  const pc = await import('../site/shop.js');
  const c2 = await env.DATA.get('catalog:published', 'json');
  assert.throws(() => pc.priceCart(c2, { items: [{ id: hat.id, qty: 1 }] }), /choose a hat color/);
  assert.throws(() => pc.priceCart(c2, { items: [{ id: hat.id, option: 'Pink', qty: 1 }] }), /choose a hat color/);
  assert.throws(() => pc.priceCart(c2, { items: [{ id: hat.id, option: 'All black', qty: 2 }, { id: hat.id, option: 'All black', qty: 2 }] }), /that many/);
  const ok = pc.priceCart(c2, { items: [{ id: hat.id, option: 'All black', qty: 2 }, { id: hat.id, option: 'Camo / black mesh', qty: 1 }] });
  assert.deepEqual(ok.lines.map((l) => [l.title, l.qty]), [['Custom Leather-Patch Hat — Pick Your Color — All black', 2], ['Custom Leather-Patch Hat — Pick Your Color — Camo / black mesh', 1]]);
  assert.equal(ok.subtotal, 2999 * 3);
  // Sales count each color down; a color at 0 is sold out and can't be picked.
  await pc.takeFromStock(env, ok.lines);
  await pc.takeFromStock(env, [{ id: hat.id, option: 'All black', qty: 1 }]);
  const pub = await env.DATA.get('catalog:published', 'json');
  const ph = pub.products.find((p) => p.id === hat.id);
  assert.deepEqual(ph.choices.values.map((v) => v.stock), [3, 2, 0]);
  assert.notEqual(ph.soldOut, true);
  const page2 = (await call(`/p/custom-leather-patch-hat-pick-your-color/`)).text;
  assert.match(page2, /<option value="All black" disabled>All black — sold out/);
  assert.throws(() => pc.priceCart(pub, { items: [{ id: hat.id, option: 'All black', qty: 1 }] }), /out of stock/);
  const draft = await env.DATA.get('catalog:draft', 'json');
  assert.deepEqual(draft.products.find((p) => p.id === hat.id).choices.values.map((v) => v.stock), [3, 2, 0]);
  // Every color gone → the whole product shows Out of stock.
  await pc.takeFromStock(env, [{ id: hat.id, option: 'Gray / white mesh', qty: 3 }, { id: hat.id, option: 'Camo / black mesh', qty: 2 }]);
  const pub2 = await env.DATA.get('catalog:published', 'json');
  assert.equal(pub2.products.find((p) => p.id === hat.id).soldOut, true);
});

test('hat color (counted) + patch design (not counted)', async () => {
  const pc = await import('../site/shop.js');
  const cat = { shipping: { envelope: 1000, package: 1000, freeOver: 0 }, products: [{ id: 'h', type: 'hat', title: 'Hat', price: 2999, status: 'live',
    choices: { label: 'Hat color', values: [{ name: 'All black', stock: 3 }, { name: 'Camo / black mesh', stock: 1 }] },
    choices2: { label: 'Patch design', values: [{ name: 'Get Up' }, { name: 'Send Me' }] } }] };
  assert.throws(() => pc.priceCart(cat, { items: [{ id: 'h', option: 'All black', qty: 1 }] }), /choose a patch design/);
  assert.throws(() => pc.priceCart(cat, { items: [{ id: 'h', option: 'All black', option2: 'Nope', qty: 1 }] }), /choose a patch design/);
  const ok = pc.priceCart(cat, { items: [{ id: 'h', option: 'All black', option2: 'Get Up', qty: 2 }, { id: 'h', option: 'All black', option2: 'Send Me', qty: 1 }] });
  assert.deepEqual(ok.lines.map((l) => [l.title, l.option, l.option2, l.qty]), [['Hat — All black — Get Up', 'All black', 'Get Up', 2], ['Hat — All black — Send Me', 'All black', 'Send Me', 1]]);
  assert.equal(ok.shipping, 1000);
  // Same color across different patches counts against that color's stock (3).
  assert.throws(() => pc.priceCart(cat, { items: [{ id: 'h', option: 'All black', option2: 'Get Up', qty: 2 }, { id: 'h', option: 'All black', option2: 'Send Me', qty: 2 }] }), /that many/);
  assert.throws(() => pc.priceCart(cat, { items: [{ id: 'h', option: 'Camo / black mesh', option2: 'Get Up', qty: 2 }] }), /that many/);
  // Public view carries both menus, never counts.
  const pub = pc.publicProduct(cat.products[0]);
  assert.deepEqual(pub.choices2.values.map((v) => v.name), ['Get Up', 'Send Me']);
  assert.equal(pub.choices.values[0].stock, undefined);
});

test('selling out leaves a Make more alert (inbox + optional phone push)', async () => {
  const pc = await import('../site/shop.js');
  const store = new Map(); const pushes = [];
  const env = { DATA: { get: async (k, t) => { const v = store.get(k); return v === undefined ? null : t === 'json' ? JSON.parse(v) : v; }, put: async (k, v) => { store.set(k, v); } } };
  const cat = { version: 1, products: [
    { id: 'tag', title: 'Key Tag — Send Me', stock: 2 },
    { id: 'h', title: 'Hat', choices: { label: 'Hat color', values: [{ name: 'All black', stock: 1 }, { name: 'Camo', stock: 3 }] } }] };
  store.set('catalog:draft', JSON.stringify(cat)); store.set('catalog:published', JSON.stringify(cat)); store.set('alert:ntfy', 'umcdi-test-topic');
  const realFetch = globalThis.fetch; globalThis.fetch = async (u, o) => { pushes.push([u, o.body]); return new Response('ok'); };
  try {
    assert.deepEqual(await pc.takeFromStock(env, [{ id: 'tag', qty: 1 }]), []);
    assert.deepEqual(await pc.takeFromStock(env, [{ id: 'tag', qty: 1 }, { id: 'h', option: 'All black', qty: 1 }]), ['Key Tag — Send Me', 'Hat — All black']);
  } finally { globalThis.fetch = realFetch; }
  const notes = [...store.keys()].filter((k) => k.startsWith('inq:')).map((k) => JSON.parse(store.get(k)));
  assert.equal(notes.length, 2);
  assert.ok(notes.every((n) => n.kind === 'Make more' && n.status === 'new'));
  assert.equal(pushes.length, 2);
  assert.match(pushes[0][0], /ntfy\.sh\/umcdi-test-topic$/);
  const pub = JSON.parse(store.get('catalog:published'));
  assert.equal(pub.products[0].soldOut, true);
});
