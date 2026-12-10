// Catalog access, server-side cart pricing and Square integration.
import bundled from '../catalog/products.json' with { type: 'json' };

export const TYPE_LABEL = { sticker: 'Sticker', sheet: 'Sticker sheet', hat: 'Leather-patch hat', keytag: 'Key tag', tshirt: 'T-shirt', sweatshirt: 'Sweatshirt' };

export const BUNDLED = bundled;

/**
 * Public catalog: the studio's published snapshot in KV. Before the first publish,
 * the bundled build — limited to approved items unless SHOW_UNAPPROVED=1 (local preview).
 */
export async function getCatalog(env) {
  const published = env.DATA ? await env.DATA.get('catalog:published', 'json') : null;
  if (published) return published;
  const all = env.SHOW_UNAPPROVED === '1';
  return { ...bundled, products: bundled.products.filter((p) => p.status === 'live' && (all || p.approved)) };
}

export const isLive = (p) => p.status === 'live';

/** Units sold per product (real paid orders only); drives "best sellers first". */
// Real sales and test (sandbox) sales are counted separately.
const salesKey = (env) => (env.SQUARE_ENV === 'production' ? 'stats:sales' : 'stats:sales-test');
export async function getSales(env) {
  return (env.DATA && (await env.DATA.get(salesKey(env), 'json'))) || {};
}
async function recordSale(env, rec) {
  if (!env.DATA) return;
  const key = salesKey(env);
  const s = (await env.DATA.get(key, 'json')) || {};
  for (const l of rec.lines || []) s[l.id] = (s[l.id] || 0) + l.qty;
  await env.DATA.put(key, JSON.stringify(s));
  if (env.SQUARE_ENV === 'production') await takeFromStock(env, rec.lines || []);
}

/** Real (paid, production) sales lower counted stock; at 0 the item shows Out of stock and Mike gets a "Make more" alert. */
export async function takeFromStock(env, lines) {
  const ranOut = [];
  for (const key of ['catalog:draft', 'catalog:published']) {
    const c = await env.DATA.get(key, 'json');
    if (!c || !Array.isArray(c.products)) continue;
    let changed = false;
    for (const l of lines) {
      const p = c.products.find((x) => x.id === l.id);
      if (!p) continue;
      if (l.option !== undefined && hasChoices(p)) {
        const v = p.choices.values.find((x) => x.name === l.option);
        if (!v || !Number.isInteger(v.stock)) continue;
        const before = v.stock;
        v.stock = Math.max(0, v.stock - l.qty);
        if (key === 'catalog:draft' && before > 0 && v.stock === 0) ranOut.push(`${p.title} — ${v.name}`);
        if (allChoicesGone(p)) p.soldOut = true;
        changed = true;
        continue;
      }
      if (!Number.isInteger(p.stock)) continue;
      const before = p.stock;
      p.stock = Math.max(0, p.stock - l.qty);
      if (key === 'catalog:draft' && before > 0 && p.stock === 0) ranOut.push(p.title);
      if (p.stock === 0) p.soldOut = true;
      changed = true;
    }
    if (changed) {
      if (key === 'catalog:draft') c.version = (c.version || 0) + 1;
      await env.DATA.put(key, JSON.stringify(c));
    }
  }
  for (const name of ranOut) await stockAlert(env, name);
  return ranOut;
}

/** "Make more" alert: a note in the Studio inbox, plus a phone push if a ntfy topic is saved (KV alert:ntfy). */
export async function stockAlert(env, name) {
  const message = `${name} just sold out on the site. Make more, then put the new count in Studio (Products → How many on hand?) and it goes back on sale.`;
  const id = `${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}`;
  await env.DATA.put(`inq:${id}`, JSON.stringify({ kind: 'Make more', design: name, name: 'Stock alert', email: '', message, created: new Date().toISOString(), status: 'new' }));
  const topic = await env.DATA.get('alert:ntfy');
  if (topic && /^[A-Za-z0-9_-]{8,64}$/.test(topic)) {
    try { await fetch(`https://ntfy.sh/${topic}`, { method: 'POST', body: message, headers: { Title: 'Out of stock: make more', Tags: 'hammer_and_wrench', Click: 'https://unclemikecandoit.com/studio' } }); } catch {}
  }
}

/** Web address name for a product, from its title ("Key Tag — GET UP (Natural)" → key-tag-get-up-natural). */
export const slugOf = (title) => String(title || '').toLowerCase().replace(/\*/g, '').replace(/[’']/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80);
/** A product's page address: its title-based name when no other live product shares it, else its id. */
export function productPath(catalog, p) {
  const s = slugOf(p.title);
  const clash = !s || catalog.products.some((x) => x !== p && isLive(x) && (slugOf(x.title) === s || x.id === s));
  return `/p/${clash ? p.id : s}/`;
}
/** Finds a live product by its id or its title-based name. */
export function findProduct(catalog, key) {
  const live = catalog.products.filter(isLive);
  return live.find((x) => x.id === key) || live.find((x) => slugOf(x.title) === key) || null;
}

/** Public view of a product: never exposes owner notes or source paths. */
export const publicProduct = ({ id, type, title, collection, description, price, images, featured, soldOut, choices, choices2 }) => ({ id, type, title, collection, description, price, images, ...(hasChoices2({ choices2 }) ? { choices2: { label: choices2.label, values: choices2.values.map((v) => ({ name: v.name })) } } : {}), ...(Number.isFinite(featured) ? { featured } : {}), ...(soldOut === true ? { soldOut: true } : {}), ...(hasChoices({ choices }) ? { choices: { label: choices.label, values: choices.values.map((v) => ({ name: v.name, ...(v.stock === 0 ? { soldOut: true } : {}) })) } } : {}) });

export class CartError extends Error {}

/**
 * Validates a browser cart and prices it from the catalog. Throws CartError
 * (whole cart rejected) on anything invalid — never silently drops items.
 */
export function priceCart(catalog, body) {
  const items = body && Array.isArray(body.items) ? body.items : null;
  if (!items || items.length === 0) throw new CartError('Your bag is empty.');
  if (items.length > 60) throw new CartError('Too many different items in one order (max 60).');
  const byId = new Map(catalog.products.filter(isLive).map((p) => [p.id, p]));
  const merged = new Map(); // "id" or "id\u0000choice" → qty
  for (const it of items) {
    if (!it || typeof it.id !== 'string' || it.id.length > 80) throw new CartError('Your bag contains an invalid item.');
    if (!Number.isInteger(it.qty) || it.qty < 1 || it.qty > 100) throw new CartError('Quantities must be whole numbers from 1 to 100.');
    const p = byId.get(it.id);
    if (!p) throw new CartError('One item in your bag is no longer available. Please remove it and try again.');
    if (p.soldOut === true) throw new CartError(`${p.title} is out of stock right now. Please remove it and try again.`);
    let key = p.id;
    let second = '';
    if (hasChoices2(p)) {
      const c2 = typeof it.option2 === 'string' ? p.choices2.values.find((v) => v.name === it.option2) : null;
      if (!c2) throw new CartError(`Please choose a ${p.choices2.label.toLowerCase()} for ${p.title}.`);
      second = '\u0000' + c2.name;
    } else if (it.option2 !== undefined && it.option2 !== null && it.option2 !== '') {
      throw new CartError('One item in your bag is no longer available. Please remove it and try again.');
    }
    if (hasChoices(p)) {
      const c = typeof it.option === 'string' ? p.choices.values.find((v) => v.name === it.option) : null;
      if (!c) throw new CartError(`Please choose a ${p.choices.label.toLowerCase()} for ${p.title}.`);
      if (c.stock === 0) throw new CartError(`${p.title} — ${c.name} is out of stock right now. Please remove it and try again.`);
      key = p.id + '\u0000' + c.name;
    } else if (second) {
      key = p.id + '\u0000';
    } else if (it.option !== undefined && it.option !== null && it.option !== '') {
      throw new CartError('One item in your bag is no longer available. Please remove it and try again.');
    }
    key += second;
    merged.set(key, (merged.get(key) || 0) + it.qty);
  }
  const lines = [];
  let subtotal = 0, count = 0;
  const perChoice = new Map(); // "id\0choice" → qty across lines (one color may come with several patches)
  for (const [key, qty] of merged) {
    if (qty > 100) throw new CartError('Quantities must be whole numbers from 1 to 100.');
    const [id, option = '', option2] = key.split('\u0000');
    const p = byId.get(id);
    if (!Number.isInteger(p.price) || p.price <= 0) throw new CartError(`${p.title} is not available for checkout.`);
    const parts = [p.title];
    const line = { id, title: '', type: p.type, qty, unit: p.price };
    if (hasChoices(p)) {
      const c = p.choices.values.find((v) => v.name === option);
      const k = id + '\u0000' + option;
      const total = (perChoice.get(k) || 0) + qty;
      perChoice.set(k, total);
      if (Number.isInteger(c.stock) && total > c.stock) throw new CartError(`We don't have that many of ${p.title} — ${c.name} right now. Please lower the quantity, or send a message about a bigger order.`);
      line.option = option; parts.push(c.name);
    } else if (Number.isInteger(p.stock)) {
      const total = (perChoice.get(id) || 0) + qty; perChoice.set(id, total);
      if (total > p.stock) throw new CartError(`We don't have that many of ${p.title} right now. Please lower the quantity, or send a message about a bigger order.`);
    }
    if (option2 !== undefined) { line.option2 = option2; parts.push(option2); }
    line.title = parts.join(' — ');
    lines.push(line);
    subtotal += p.price * qty; count += qty;
  }
  if (count > 500) throw new CartError('That is a big order! Please send an inquiry for 500+ items.');
  return { lines, subtotal, count, shipping: shippingFor(catalog.shipping, lines, subtotal) };
}

/** A product with choices (e.g. hat color), each with its own optional count on hand. */
/** A second, uncounted menu (e.g. patch design). */
export const hasChoices2 = (p) => !!(p && p.choices2 && Array.isArray(p.choices2.values) && p.choices2.values.length);
export const hasChoices = (p) => !!(p && p.choices && Array.isArray(p.choices.values) && p.choices.values.length);
/** True when every choice of a product is counted and at 0. */
export const allChoicesGone = (p) => hasChoices(p) && p.choices.values.every((v) => v.stock === 0);

export const PACKAGE_TYPES = new Set(['hat', 'tshirt', 'sweatshirt']);
/** Shipping rule: envelope rate for stickers/sheets only, package rate if a hat or garment is included. */
export function shippingFor(rules, lines, subtotal) {
  const r = rules || { envelope: 0, package: 0, freeOver: 0 };
  if (r.freeOver > 0 && subtotal >= r.freeOver) return 0;
  return lines.some((l) => PACKAGE_TYPES.has(l.type)) ? r.package : r.envelope;
}

const squareBase = (env) => env.SQUARE_BASE_URL || (env.SQUARE_ENV === 'production' ? 'https://connect.squareup.com' : 'https://connect.squareupsandbox.com');

async function square(env, method, path, body) {
  if (!env.SQUARE_ACCESS_TOKEN || !env.SQUARE_LOCATION_ID) throw new Error('Square is not configured');
  const res = await fetch(squareBase(env) + path, {
    method,
    headers: { Authorization: `Bearer ${env.SQUARE_ACCESS_TOKEN}`, 'Square-Version': '2026-01-22', 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error('Square error', method, path, res.status, JSON.stringify(data.errors || data));
    throw new Error('Square request failed');
  }
  return data;
}

/** Creates a Square-hosted checkout for a priced cart. Returns {url, ref}. */
export async function createCheckout(env, origin, priced) {
  const ref = crypto.randomUUID().replace(/-/g, '').slice(0, 20);
  const shipping = priced.shipping;
  const body = {
    idempotency_key: ref,
    order: {
      location_id: env.SQUARE_LOCATION_ID,
      reference_id: ref,
      line_items: priced.lines.map((l) => ({
        name: `${l.title} (${TYPE_LABEL[l.type] || l.type})`.slice(0, 500),
        quantity: String(l.qty),
        base_price_money: { amount: l.unit, currency: 'USD' },
      })),
      pricing_options: { auto_apply_taxes: true },
    },
    checkout_options: {
      redirect_url: `${origin}/thanks/?ref=${ref}`,
      ask_for_shipping_address: true,
      allow_tipping: false,
      ...(shipping > 0 ? { shipping_fee: { name: 'Shipping', charge: { amount: shipping, currency: 'USD' } } } : {}),
    },
  };
  const data = await square(env, 'POST', '/v2/online-checkout/payment-links', body);
  const link = data.payment_link;
  if (!link?.url || !link.order_id) throw new Error('Square did not return a checkout link');
  const record = { ref, squareEnv: env.SQUARE_ENV === 'production' ? 'production' : 'sandbox', orderId: link.order_id, linkId: link.id, lines: priced.lines, subtotal: priced.subtotal, shipping, status: 'pending', created: new Date().toISOString() };
  if (env.DATA) {
    const ttl = { expirationTtl: 60 * 60 * 24 * 365 };
    await env.DATA.put(`order:${ref}`, JSON.stringify(record), ttl);
    await env.DATA.put(`oid:${link.order_id}`, ref, ttl);
  }
  return { url: link.url, ref };
}

/** Shipping recipient for a Square order: from its shipment fulfillment, else from the payment. */
export async function shippingInfo(env, order) {
  const f = order?.fulfillments?.find((x) => x.shipment_details)?.shipment_details?.recipient;
  if (f?.address?.country) return { name: f.display_name, email: f.email_address, phone: f.phone_number, address: f.address };
  const pid = order?.tenders?.[0]?.payment_id || order?.tenders?.[0]?.id;
  if (!pid) return null;
  try {
    const { payment } = await square(env, 'GET', `/v2/payments/${encodeURIComponent(pid)}`);
    const a = payment?.shipping_address;
    if (!a) return null;
    return { name: [a.first_name, a.last_name].filter(Boolean).join(' ') || f?.display_name, email: payment.buyer_email_address || f?.email_address, phone: f?.phone_number, address: a };
  } catch { return null; }
}

/** True only when Square reports the order as fully paid. */
export const orderIsPaid = (o) => !!o && o.state !== 'CANCELED' && ((o.tenders?.length > 0 && o.net_amount_due_money?.amount === 0) || o.state === 'COMPLETED');

/** Looks up our order record and verifies payment with Square (server-to-server). */
export async function verifyOrder(env, ref) {
  if (!/^[a-f0-9]{20}$/.test(ref || '') || !env.DATA) return { found: false };
  const rec = await env.DATA.get(`order:${ref}`, 'json');
  if (!rec) return { found: false };
  const here = env.SQUARE_ENV === 'production' ? 'production' : 'sandbox';
  if ((rec.squareEnv || 'sandbox') !== here) return { found: false }; // test orders never mix with real ones
  if (rec.status === 'paid') return { found: true, paid: true, rec };
  const { order } = await square(env, 'GET', `/v2/orders/${encodeURIComponent(rec.orderId)}`);
  if (orderIsPaid(order)) {
    rec.status = 'paid';
    rec.paidAt = new Date().toISOString();
    rec.total = order.total_money?.amount;
    const ship = await shippingInfo(env, order);
    if (ship?.address?.country) rec.country = ship.address.country;
    await recordSale(env, rec);
    await env.DATA.put(`order:${ref}`, JSON.stringify(rec), { expirationTtl: 60 * 60 * 24 * 365 });
  }
  return { found: true, paid: rec.status === 'paid', rec };
}

/** Verifies a Square webhook signature (HMAC-SHA256 over notification URL + raw body). */
export async function verifySquareSignature(env, url, raw, signature) {
  if (!env.SQUARE_WEBHOOK_SIGNATURE_KEY || !signature) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.SQUARE_WEBHOOK_SIGNATURE_KEY), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(url + raw)));
  const expected = btoa(String.fromCharCode(...mac));
  if (expected.length !== signature.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
  return diff === 0;
}

/** Marks an order paid when Square's webhook reports a completed payment. */
export async function handleSquareEvent(env, event) {
  const payment = event?.data?.object?.payment;
  if (!payment || payment.status !== 'COMPLETED' || !payment.order_id || !env.DATA) return;
  const ref = await env.DATA.get(`oid:${payment.order_id}`);
  if (!ref) return;
  const rec = await env.DATA.get(`order:${ref}`, 'json');
  if (rec && rec.status !== 'paid') {
    Object.assign(rec, { status: 'paid', paidAt: new Date().toISOString(), paymentId: payment.id, total: payment.total_money?.amount });
    if (payment.shipping_address?.country) rec.country = payment.shipping_address.country;
    await recordSale(env, rec);
    await env.DATA.put(`order:${ref}`, JSON.stringify(rec), { expirationTtl: 60 * 60 * 24 * 365 });
  }
}
