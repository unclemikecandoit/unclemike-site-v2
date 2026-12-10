// Server-rendered public pages. Everything is readable without JavaScript;
// shop.js adds the bag. All catalog text is HTML-escaped.
import { TYPE_LABEL, isLive, publicProduct, productPath, hasChoices, hasChoices2 } from './shop.js';
import { DEFAULT_CONTENT } from './content.js';
const words = (catalog) => ({ ...DEFAULT_CONTENT, ...(catalog && catalog.content) });

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const money = (c) => (c % 100 === 0 ? '$' + c / 100 : c < 100 ? c + '¢' : '$' + (c / 100).toFixed(2));
const ASSET_V = '15'; // bump when s/site.css or s/shop.js change
const small = (src) => src.replace(/\.jpg$/, '-sm.jpg');
const soldOut = (p) => p.soldOut === true;
// Price bar: one entry per kind of product actually in the shop, cheapest price shown.
const KIND = { hat: ['Leather-Patch Hats', 'leather-patch hats'], keytag: ['Key Tags', 'key tags'], sticker: ['stickers', 'stickers'], sheet: ['Sticker Sheets', 'sheets of ~10'], tshirt: ['', 'T-shirts'], sweatshirt: ['', 'sweatshirts'] };

// Shop sections, in order. Collections created later in the studio appear right after the hats.
const ORDER = ['Leather-Patch Hats', 'Key Tags', '*', 'Hard Hat Stickers', 'Autism Performance Brands', 'Sticker Sheets'];
const SHORT = { 'Hard Hat Stickers': 'Hard Hat', 'Autism Performance Brands': 'Autism Performance', 'Leather-Patch Hats': 'Hats', 'Key Tags': 'Key tags', 'Sticker Sheets': 'Sheets' };
const colRank = (c) => { const i = ORDER.indexOf(c); return i < 0 ? ORDER.indexOf('*') : i; };

/**
 * Shop order: grouped by collection (hats, Hard Hat Stickers, Autism Performance…);
 * within each group Mike's ★ picks first (in his order), then best sellers.
 */
export function bestFirst(products, sales = {}) {
  return [...products].sort((a, b) => {
    const ca = colRank(a.collection), cb = colRank(b.collection);
    if (ca !== cb) return ca - cb;
    if (a.collection !== b.collection) return a.collection.localeCompare(b.collection);
    const fa = Number.isFinite(a.featured) ? a.featured : Infinity, fb = Number.isFinite(b.featured) ? b.featured : Infinity;
    if (fa !== fb) return fa - fb;
    const sa = sales[a.id] || 0, sb = sales[b.id] || 0;
    return sb - sa;
  });
}
/** Cards with a section heading before each collection. */
function groupedCards(sorted, catalog) {
  let last = null;
  return sorted.map((p, i) => {
    const head = p.collection !== last ? `<h3 class="group-head" data-c="${esc(p.collection)}">${esc(p.collection)}</h3>` : '';
    last = p.collection;
    return head + card(p, i < 4, catalog);
  }).join('');
}
function filterChips(live) {
  const cols = [...new Set(live.map((p) => p.collection))].sort((a, b) => colRank(a) - colRank(b));
  const chips = [['all', 'Everything']];
  if (live.some((p) => p.type === 'sticker') && cols.length > 1) chips.push(['stickers', 'All stickers']);
  for (const c of cols) chips.push([c, SHORT[c] || c]);
  return chips;
}

function layout({ title, description, body, canonical, extraHead = '', content = DEFAULT_CONTENT }) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><meta name="description" content="${esc(description)}">
<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(description)}"><meta property="og:type" content="website">
${canonical ? `<link rel="canonical" href="${esc(canonical)}">` : ''}<meta name="theme-color" content="#16130f">
<link rel="stylesheet" href="/s/site.css?v=${ASSET_V}"><script src="/s/shop.js?v=${ASSET_V}" defer></script>${extraHead}</head>
<body><a class="skip" href="#main">Skip to products</a>
<header class="top"><a class="mark" href="/" aria-label="Uncle Mike Can Do It — home">UNCLE MIKE<span>CAN DO IT.</span></a>
<button class="bag-btn" type="button" data-open-bag aria-haspopup="dialog">Bag <b id="bag-count">0</b></button></header>
<main id="main">${body}</main>
<footer class="foot"><div><strong>Uncle Mike Can Do It.</strong> And you can too.<br>${esc(content.footer)}</div>
<nav aria-label="More"><a href="/#custom">Custom orders &amp; questions</a><a href="/make/">Projects &amp; stories</a><a href="/about/">About Mike</a></nav>
<p class="fine">$10 flat shipping per order to the lower 48 states. Orders ship within 48 hours. Alaska, Hawaii, U.S. territories or outside the U.S.? <a href="/#custom" data-kind="Shipping outside the lower 48">Contact Mike before you order</a> — if you order without checking first and the order has to be refunded, any payment-processing or service charges come out of the refund. Secure checkout by Square. Prices in USD; any sales tax is shown before you pay.</p></footer>
<dialog id="bag" aria-labelledby="bag-title"><form method="dialog" class="bag-head"><h2 id="bag-title">Your bag</h2><button aria-label="Close bag">✕</button></form>
<div id="bag-lines"><p class="empty">Your bag is empty. Go grab something funny.</p></div>
<div class="bag-foot"><p class="row">Subtotal <span id="bag-subtotal">$0</span></p><p class="row">Shipping <span id="bag-ship">—</span></p><p class="sub">Total <b id="bag-total">$0</b></p><p class="fine" id="bag-note">Any sales tax is added at secure Square checkout.</p><p class="fine">$10 flat shipping to the lower 48 states · ships within 48 hours. Anywhere else? <a href="/#custom" data-kind="Shipping outside the lower 48" data-close-bag>Contact Mike before you order</a>.</p>
<p id="bag-error" class="err" role="alert" hidden></p><button id="checkout" class="btn big" type="button" disabled>Checkout</button></div></dialog>
</body></html>`;
}

const fewLeft = (p) => !soldOut(p) && Number.isInteger(p.stock) && p.stock > 0 && p.stock <= 3 ? `Only ${p.stock} left` : '';
function card(p, eager, catalog) {
  const img = p.images[0];
  const href = catalog ? productPath(catalog, p) : `/p/${p.id}/`;
  return `<article class="card" data-c="${esc(p.collection)}" data-t="${esc(p.type)}" data-q="${esc((p.title + ' ' + p.description).toLowerCase())}">
<a class="pic" href="${esc(href)}"><img src="${esc(small(img))}" alt="${esc(p.title)}" width="420" height="420" ${eager ? 'fetchpriority="high"' : 'loading="lazy"'} decoding="async"></a>
<div class="meta"><h3><a href="${esc(href)}">${esc(p.title)}</a></h3><span class="price">${money(p.price)}</span></div>${fewLeft(p) ? `<p class="fine">${fewLeft(p)}</p>` : ''}
${soldOut(p) ? '<button class="add" type="button" disabled>Out of stock</button>' : hasChoices(p) || hasChoices2(p) ? `<a class="add" href="${esc(href)}">Choose options</a>` : `<button class="add" type="button" data-add="${esc(p.id)}" aria-label="Add ${esc(p.title)} to bag">Add to bag</button>`}</article>`;
}

function catalogData(catalog) {
  // Minimal data the bag needs; checkout re-prices everything on the server.
  const items = Object.fromEntries(catalog.products.filter((p) => isLive(p) && !soldOut(p)).map((p) => [p.id, { t: p.title, p: p.price, y: p.type, i: small(p.images[0]), ...(hasChoices(p) ? { o: p.choices.values.filter((v) => v.stock !== 0).map((v) => v.name) } : {}), ...(hasChoices2(p) ? { o2: p.choices2.values.map((v) => v.name) } : {}) }]));
  const data = { items, ship: catalog.shipping || { envelope: 0, package: 0, freeOver: 0 } };
  return `<script id="catalog-data" type="application/json">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`;
}

export function shipLine(s) {
  if (!s) return '';
  const parts = s.envelope === s.package ? [`Shipping ${money(s.envelope)} flat per order to the lower 48 states`, 'ships within 48 hours'] : [`Shipping: stickers & sheets ${money(s.envelope)}`, `orders with a hat or shirt ${money(s.package)}`];
  if (s.freeOver > 0) parts.push(`free over ${money(s.freeOver)}`);
  return parts.join(' · ') + '.';
}

function priceBar(live) {
  const out = [];
  for (const [type, [filter, label]] of Object.entries(KIND)) {
    const ps = live.filter((p) => p.type === type); if (!ps.length) continue;
    const from = Math.min(...ps.map((p) => p.price));
    const href = type === 'tshirt' || type === 'sweatshirt' ? '#shirts' : '#shop';
    out.push(`<li><a href="${href}"${filter ? ` data-filter-link="${esc(filter)}"` : ''}><b>${money(from)}</b>${esc(label)}</a></li>`);
  }
  return out.join('');
}

export function homePage(catalog, origin, sales = {}) {
  const live = catalog.products.filter(isLive);
  const sorted = bestFirst(live, sales);
  const prices = catalog.prices;
  const hats = live.filter((p) => p.type === 'hat');
  const hasShirts = live.some((p) => p.type === 'tshirt' || p.type === 'sweatshirt');
  const w = words(catalog);
  const body = `
<section class="hero"><div><p class="kicker">${esc(w.kicker)}</p><h1>${esc(w.headline)}<br><em>${esc(w.headline2)}</em></h1>
<p class="lede">${esc(w.lede)}</p></div>
<ul class="pricebar" aria-label="Prices">${priceBar(live)}</ul></section>
${hats.length ? `<section class="hats" aria-label="Leather-patch hats">${hats.map((h) => `<a class="hat" href="${esc(productPath(catalog, h))}"><img src="${esc(small(h.images[0]))}" alt="${esc(h.title)}" width="420" height="560" loading="eager"><span><b>${esc(h.title)}</b>Engraved leather patch · ${money(h.price)}</span></a>`).join('')}
<div class="hat-copy"><h2>${esc(w.hatsTitle)}</h2><p>${esc(w.hatsText)} Want your own design on a patch? <a href="#custom" data-kind="Hat">Ask Mike</a>.</p></div></section>` : ''}
<section id="shop" class="shop"><div class="shop-head"><h2>Pick your favorites</h2>
<label class="search"><span class="sr">Search designs</span><input id="q" type="search" placeholder="Search ${live.length} ${live.length === 1 ? 'product' : 'products'}…" autocomplete="off"></label></div>
<div class="chips" role="group" aria-label="Filter">${filterChips(live).map(([k, l], i) => `<button type="button" data-filter="${esc(k)}" aria-pressed="${i === 0}">${esc(l)}</button>`).join('')}</div>
<div class="grid" id="grid">${groupedCards(sorted, catalog)}</div><p class="none" id="none" hidden>Nothing matches that. Try another word — or <a href="#custom">ask for a custom one</a>.</p>
<p class="fine">${shipLine(catalog.shipping)}</p></section>
${hasShirts ? `<section id="shirts" class="band"><div><h2>Any design on a shirt.</h2><p>Pick a sticker you love and Mike will put it on a T-shirt (<b>${money(prices.tshirt)}</b>) or sweatshirt (<b>${money(prices.sweatshirt)}</b>). Tell us the design, size and color — Mike confirms and sends a secure payment link.</p></div>
<a class="btn" href="#custom" data-kind="T-shirt">Request a shirt</a></section>` : ''}
<section id="custom" class="custom"><div><h2>Custom work &amp; questions</h2><p>A one-off engraved patch, a custom key tag, something made just for you — or just a question. Attach a picture if you have one. Mike replies with a price before anything is made.</p></div>
<form id="inquiry" class="form" action="/api/inquiry" method="post" enctype="multipart/form-data">
<label>What do you want?<select name="kind" required><option>Custom order</option><option>Hat</option><option>Key tag</option><option>Shipping outside the lower 48</option><option>Question</option><option>Something else</option></select></label>
<label>Design (if any)<input name="design" maxlength="120" placeholder="e.g. engraved initials"></label>
<label>Your name<input name="name" required maxlength="80" autocomplete="name"></label>
<label>Email<input name="email" type="email" required maxlength="120" autocomplete="email"></label>
<label class="wide">Details<textarea name="message" required maxlength="3000" rows="4" placeholder="Quantities, colors, wording, deadline…"></textarea></label>
<label class="wide">Picture (optional)<input name="file" type="file" accept="image/*"></label>
<label class="hp" aria-hidden="true">Leave empty<input name="website" tabindex="-1" autocomplete="off"></label>
<button class="btn big wide" type="submit">Send to Mike</button><p class="wide fine" id="inq-status" role="status"></p></form></section>
${catalogData(catalog)}`;
  const kinds = [...new Set(live.map((p) => KIND[p.type]?.[1] || TYPE_LABEL[p.type] || p.type))];
  const what = kinds.length > 1 ? kinds.slice(0, -1).join(', ') + ' & ' + kinds.at(-1) : kinds[0] || 'handmade goods';
  return layout({ title: `Uncle Mike Can Do It — ${what}`, description: `Handmade by Uncle Mike: ${what}. Custom work on request.`, canonical: origin + '/', body, content: w });
}

export function productPage(catalog, p, origin, sales = {}) {
  const live = catalog.products.filter(isLive);
  const more = bestFirst(live.filter((x) => x.collection === p.collection && x.id !== p.id), sales).slice(0, 8);
  const ld = { '@context': 'https://schema.org', '@type': 'Product', name: p.title, description: p.description, image: p.images.map((i) => origin + i), offers: { '@type': 'Offer', price: (p.price / 100).toFixed(2), priceCurrency: 'USD', availability: soldOut(p) ? 'https://schema.org/OutOfStock' : 'https://schema.org/InStock' } };
  const shirt = p.type === 'sticker' && live.some((x) => x.type === 'tshirt' || x.type === 'sweatshirt') ? `<p class="also">Want this on a shirt? <a href="/#custom" data-kind="T-shirt" data-design="${esc(p.title)}">T-shirt ${money(catalog.prices.tshirt)} · sweatshirt ${money(catalog.prices.sweatshirt)}</a></p>` : '';
  const picker = hasChoices(p) && !soldOut(p) ? `<label class="pick">${esc(p.choices.label)}<select id="opt-${esc(p.id)}" required><option value="">Choose ${esc(p.choices.label.toLowerCase())}…</option>${p.choices.values.map((v) => `<option value="${esc(v.name)}"${v.stock === 0 ? ' disabled' : ''}>${esc(v.name)}${v.stock === 0 ? ' — sold out' : Number.isInteger(v.stock) && v.stock <= 3 ? ` — only ${v.stock} left` : ''}</option>`).join('')}</select></label>` : '';
  const picker2 = hasChoices2(p) && !soldOut(p) ? `<label class="pick">${esc(p.choices2.label)}<select id="opt2-${esc(p.id)}" required><option value="">Choose ${esc(p.choices2.label.toLowerCase())}…</option>${p.choices2.values.map((v) => `<option value="${esc(v.name)}">${esc(v.name)}</option>`).join('')}</select></label>` : '';
  const buy = soldOut(p) ? `<button class="btn big" type="button" disabled>Out of stock</button><p class="also">Want to know when it’s back? <a href="/#custom" data-kind="Question" data-design="${esc(p.title)}">Ask Mike</a>.</p>` : `<button class="btn big" type="button" data-add="${esc(p.id)}" data-open-after>Add to bag</button>`;
  const body = `<nav class="crumbs"><a href="/#shop">← All products</a></nav>
<section class="pdp"><div class="gallery">${p.images.map((i, n) => `<img src="${esc(i)}" alt="${esc(p.title)}${n ? ' — view ' + (n + 1) : ''}" width="900" height="900" ${n ? 'loading="lazy"' : 'fetchpriority="high"'}>`).join('')}</div>
<div class="buy"><p class="kicker">${esc(p.type === 'sticker' ? p.collection + ' · Sticker' : p.collection)}</p><h1>${esc(p.title)}</h1><p class="big-price">${money(p.price)}</p>${fewLeft(p) ? `<p class="also"><b>${fewLeft(p)}</b></p>` : ''}
<p>${esc(p.description)}</p>
${picker}${picker2}${buy}${shirt}<p class="fine">${shipLine(catalog.shipping)}</p></div></section>
${more.length ? `<section class="shop"><h2>More from ${esc(p.collection)}</h2><div class="grid">${more.map((x) => card(x, false, catalog)).join('')}</div></section>` : ''}
${catalogData(catalog)}`;
  return layout({ title: `${p.title} — ${money(p.price)} | Uncle Mike Can Do It`, description: `${p.title}. ${p.description}`.slice(0, 160), canonical: origin + productPath(catalog, p), body, content: words(catalog), extraHead: `<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>` });
}

// Short shareable pages for one section of the shop (e.g. for Instagram): /key-tags, /hats.
export const COLLECTION_PAGES = {
  '/key-tags': { title: 'Key Tags', match: (p) => p.type === 'keytag', blurb: 'Leather key tags, engraved and riveted by hand.' },
  '/hats': { title: 'Leather-Patch Hats', match: (p) => p.type === 'hat', blurb: 'Hats with a hand-engraved leather patch, riveted on.' },
};
export function collectionPage(catalog, key, origin, sales = {}) {
  const c = COLLECTION_PAGES[key];
  const items = bestFirst(catalog.products.filter((p) => isLive(p) && c.match(p)), sales);
  const others = Object.entries(COLLECTION_PAGES).filter(([k, o]) => k !== key && catalog.products.some((p) => isLive(p) && o.match(p)));
  const body = `<nav class="crumbs"><a href="/">← Everything</a>${others.map(([k, o]) => ` · <a href="${esc(k)}">${esc(o.title)}</a>`).join('')}</nav>
<section class="shop"><div class="shop-head"><h1>${esc(c.title)}</h1></div><p class="lede">${esc(c.blurb)}</p>
${items.length ? `<div class="grid">${items.map((p, i) => card(p, i < 4, catalog)).join('')}</div>` : '<p class="none">Nothing here right now — <a href="/#custom">ask Mike</a> about a custom one.</p>'}
<p class="fine">${shipLine(catalog.shipping)}</p></section>${catalogData(catalog)}`;
  const first = items[0]?.images?.[0];
  return layout({ title: `${c.title} | Uncle Mike Can Do It`, description: `${c.blurb} Handmade by Uncle Mike.`, canonical: origin + key, body, content: words(catalog), extraHead: first ? `<meta property="og:image" content="${esc(origin + first)}">` : '' });
}

export function thanksPage(catalog) {
  const body = `<section class="thanks" id="thanks" data-state="checking"><h1>Checking your payment…</h1>
<p class="lede" id="thanks-msg">One moment while we confirm your order with Square.</p><div id="thanks-lines"></div>
<p><a class="btn" href="/">Back to the shop</a></p></section>${catalogData(catalog)}`;
  return layout({ title: 'Your order | Uncle Mike Can Do It', description: 'Order confirmation', body });
}

export function notFoundPage() {
  return layout({ title: 'Not found | Uncle Mike Can Do It', description: 'Page not found', body: `<section class="thanks"><h1>That one wandered off.</h1><p class="lede">The page you wanted isn’t here.</p><p><a class="btn" href="/">Shop everything</a></p></section>` });
}

export const catalogJson = (catalog) => ({ prices: catalog.prices, products: catalog.products.filter(isLive).map(publicProduct) });
