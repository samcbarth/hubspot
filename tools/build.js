#!/usr/bin/env node
/*
 * HubSpot Field Notes build. No dependencies. Run: node tools/build.js
 *
 * - Syncs partials/head|header|footer.html into every page between
 *   <!--#name--> and <!--/name--> markers (pages stay hand-written HTML).
 * - Writes static article cards into index.html for crawlers.
 * - Generates sitemap.xml, feed.xml, llms.txt from articles.js.
 * - Fails on broken article wiring (missing page, image, field, or slug mismatch).
 * - Old unpublished drafts live in drafts/<slug>/ (blocked in robots.txt) so Google only
 *   crawls published pages. New drafts under review can still sit in articles/<slug>/.
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SITE = 'https://hubspot.samcbarth.com';
const ARTICLES = require(path.join(ROOT, 'articles.js'));
const TOPICS = fs.existsSync(path.join(ROOT, 'topics.js')) ? require(path.join(ROOT, 'topics.js')) : [];
const published = ARTICLES.filter(a => !a.draft).sort((a, b) => b.published.localeCompare(a.published));
// Homepage order: guides first, then everything else newest first.
const fresh = a => String(a.validated || a.verified || a.published);
const byGuideFirst = (a, b) => (a.type === 'guide' ? 0 : 1) - (b.type === 'guide' ? 0 : 1) || (a.type === 'guide' ? fresh(b).localeCompare(fresh(a)) : b.published.localeCompare(a.published));
const CLUSTERS = fs.existsSync(path.join(ROOT, 'plans', 'clusters.json')) ? JSON.parse(fs.readFileSync(path.join(ROOT, 'plans', 'clusters.json'), 'utf8')) : [];
const errors = [];
const warnings = [];

const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
// Content hashes for cache busting: pages reference assets/site.css?v=HASH so a changed file is never served stale.
const ASSET_VER = Object.fromEntries(['assets/site.css', 'assets/site.js'].map(f => [f, require('crypto').createHash('sha1').update(fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n')).digest('hex').slice(0, 10)]));
const versionAssets = html => html.replace(/(assets\/site\.(?:css|js))(?:\?v=[a-f0-9]+)?"/g, (m, f) => `${f}?v=${ASSET_VER[f]}"`);
const write = (p, s) => fs.writeFileSync(path.join(ROOT, p), s);
// Where an article's page lives: drafts/<slug>/ for parked drafts, articles/<slug>/ otherwise.
const dirOf = a => (a.draft && !a.mergedInto && fs.existsSync(path.join(ROOT, 'drafts', a.slug, 'index.html'))) ? `drafts/${a.slug}` : `articles/${a.slug}`;
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ---------- validate articles.js ---------- */
const REQUIRED = ['slug', 'title', 'excerpt', 'type', 'problem', 'hubs', 'features', 'tier', 'permissions', 'verified', 'published', 'minutes', 'difficulty'];
const seen = new Set();
for (const a of ARTICLES) {
  for (const k of REQUIRED) if (a[k] == null || a[k] === '' || (Array.isArray(a[k]) && !a[k].length)) errors.push(`${a.slug || '?'}: missing ${k}`);
  if (seen.has(a.slug)) errors.push(`duplicate slug ${a.slug}`);
  seen.add(a.slug);
  if (!/^[a-z0-9-]+$/.test(a.slug || '')) errors.push(`${a.slug}: slug must be lowercase-dashes`);
  if (!['tip', 'guide'].includes(a.type)) errors.push(`${a.slug}: type must be tip or guide`);
  if (!['Fix it', 'How to', 'Hidden trick', 'Gotcha', 'Developer'].includes(a.problem)) errors.push(`${a.slug}: bad problem "${a.problem}"`);
  for (const d of ['verified', 'published']) if (!/^\d{4}-\d{2}-\d{2}$/.test(a[d] || '')) errors.push(`${a.slug}: ${d} must be YYYY-MM-DD`);
  if (a.validated != null && !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2} ET$/.test(a.validated)) errors.push(`${a.slug}: validated must be "YYYY-MM-DD HH:MM ET"`);
  if (a.updated != null && !/^\d{4}-\d{2}-\d{2}$/.test(a.updated)) errors.push(`${a.slug}: updated must be YYYY-MM-DD`);
  const page = `${dirOf(a)}/index.html`;
  if (!fs.existsSync(path.join(ROOT, page))) { errors.push(`${a.slug}: missing ${page}`); continue; }
  if (!a.draft && fs.existsSync(path.join(ROOT, 'drafts', a.slug))) errors.push(`${a.slug}: published but drafts/${a.slug}/ still exists (move it to articles/)`);
  const html = read(page);
  if (a.mergedInto) {
    // Merged into a topic guide: the page is a redirect stub to the host.
    if (!a.draft) errors.push(`${a.slug}: mergedInto pages must also be draft`);
    const host = ARTICLES.find(x => x.slug === a.mergedInto);
    if (!host || host.draft) errors.push(`${a.slug}: mergedInto "${a.mergedInto}" is not a published article`);
    if (!html.includes(`/articles/${a.mergedInto}/`)) errors.push(`${page}: stub does not point to ${a.mergedInto}`);
    continue;
  }
  if (!html.includes(`data-slug="${a.slug}"`)) errors.push(`${page}: body data-slug does not match`);
  if (!html.includes(`/articles/${a.slug}/"`)) errors.push(`${page}: canonical does not match slug`);
  if (/\b(TITLE|EXCERPT|SLUG|VERIFIED_ISO|ANSWER_FIRST_SUMMARY)\b/.test(html.replace(/<!--[\s\S]*?-->/g, ''))) errors.push(`${page}: template placeholders left in`);
  if (/[—]/.test(html)) errors.push(`${page}: contains an em dash`);
  const files = new Set([...html.matchAll(/(?:src|href)="([^"#?:]+\.(?:webp|png|jpe?g|gif|svg|csv|json|zip))"/g)].map(m => m[1]));
  for (const f of files) {
    if (!fs.existsSync(path.join(ROOT, dirOf(a), f))) (a.draft ? warnings : errors).push(`${page}: missing file ${f}`);
  }
  if (!a.draft && !fs.existsSync(path.join(ROOT, 'articles', a.slug, 'og.png'))) warnings.push(`${a.slug}: no og.png (run python tools/og.py)`);
  // Published pages must not link to unpublished ones (drafts are noindex or not served).
  if (!a.draft) for (const m of html.matchAll(/href="\.\.\/([a-z0-9-]+)\/"/g)) {
    const t = ARTICLES.find(x => x.slug === m[1]);
    if (t && t.draft && !t.mergedInto) errors.push(`${page}: links to unpublished draft ${m[1]}`);
  }
}

/* ---------- partials ---------- */
const partials = {
  head: versionAssets(read('partials/head.html')),
  header: read('partials/header.html'),
  footer: versionAssets(read('partials/footer.html')),
};

function pages() {
  const out = fs.readdirSync(ROOT).filter(f => f.endsWith('.html'));
  for (const d of ['articles', 'drafts']) {
    const dir = path.join(ROOT, d);
    if (fs.existsSync(dir)) for (const s of fs.readdirSync(dir)) {
      const p = `${d}/${s}/index.html`;
      if (fs.existsSync(path.join(ROOT, p))) out.push(p);
    }
  }
  return out;
}

const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
// An article counts as verified only once its checks are done (validated set). Without that, show
// the publish date and never claim the steps were walked through in a portal.
const isVerified = a => !!a.validated;
// The date a page last really changed: publish, a real verification, or a content update (updated).
const lastmodOf = a => [a.published, isVerified(a) ? a.verified : '', a.updated || ''].filter(Boolean).sort().pop();
function verifiedLabel(a) {
  const v = isVerified(a);
  const d = String(v ? a.validated : a.published).slice(0, 10).split('-');
  return `${v ? 'Verified' : 'Published'} ${MONTHS[+d[1] - 1]} ${+d[2]}, ${d[0]}`;
}
// Plan label only when it changes what the reader can do.
function gateLabel(a) {
  const m = String(a.tier || '').match(/^(Professional|Enterprise)\b/i);
  return m ? `<span class="gate">${m[1][0].toUpperCase() + m[1].slice(1).toLowerCase()}</span>` : '';
}

function cardHTML(a, base) {
  return `<a class="card${a.type === 'guide' ? ' card-guide' : ''}" href="${base}articles/${esc(a.slug)}/">` +
    `<h3>${esc(a.title)}</h3><p>${esc(a.excerpt)}</p>` +
    `<div class="card-meta"><span>${esc(a.minutes)} min</span><span>${esc(a.difficulty)}</span><span>${esc(verifiedLabel(a))}</span>${gateLabel(a)}</div></a>`;
}

function topicsHTML() {
  if (!TOPICS.length) return '';
  const bySlug = Object.fromEntries(ARTICLES.map(a => [a.slug, a]));
  const sections = [];
  for (const t of TOPICS) {
    const host = bySlug[t.host];
    if (!host || host.draft) { errors.push(`topics.js: "${t.title}" host ${t.host} is not published`); continue; }
    let s = sections.find(x => x.name === t.section);
    if (!s) sections.push(s = { name: t.section, items: [] });
    s.items.push(`<li><a href="articles/${esc(t.host)}/">${esc(t.title)}</a></li>`);
  }
  return `<section class="topics" aria-labelledby="topics-h">\n<h2 id="topics-h">Browse by topic</h2>\n<div class="topic-grid">\n` +
    sections.map(s => `<div class="topic-group"><h3><a href="topics/${sectionSlug(s.name)}/">${esc(s.name)}</a></h3><ul>${s.items.join('')}</ul></div>`).join('\n') +
    `\n</div>\n</section>`;
}

/* First screenshot in an article body (used by hub pages). */
function firstShot(slug) {
  const p = path.join(ROOT, 'articles', slug, 'index.html');
  if (!fs.existsSync(p)) return null;
  const body = fs.readFileSync(p, 'utf8').split('<article class="prose">')[1] || '';
  const m = body.match(/<img src="([^"]+\.(?:webp|png|jpe?g))" alt="([^"]*)" width="(\d+)" height="(\d+)"/);
  return m ? { src: m[1], w: +m[3], h: +m[4] } : null;
}
/* Slideshow image per guide: a screenshot that shows where in HubSpot the guide happens
   (nav or settings sidebar visible). Falls back to the article's first screenshot. */
const FEATURED_SHOTS = {
  'hubspot-api-rate-limits': 'usage-24h.webp',
  'resend-email-to-unengaged': 'editor.webp',
  'transactional-email-add-on': 'email-index.webp',
  'remove-email-opt-out': 'record-actions.webp',
  'never-log-list': 'rules.webp',
  'office-365-add-in-troubleshoot': 'email.webp',
  'hubspot-sales-extension': 'logsettings.webp',
  'property-history-api': 'history.webp',
};
function articleShot(slug, src) {
  const p = path.join(ROOT, 'articles', slug, 'index.html');
  if (!fs.existsSync(p)) return null;
  const body = fs.readFileSync(p, 'utf8').split('<article class="prose">')[1] || '';
  const re = /<img src="([^"]+\.(?:webp|png|jpe?g))" alt="([^"]*)" width="(\d+)" height="(\d+)"/g;
  let m, first = null;
  while ((m = re.exec(body))) {
    const shot = { src: m[1], w: +m[3], h: +m[4] };
    if (!first) first = shot;
    if (src && m[1] === src) return shot;
  }
  if (src) warnings.push(`featured shot ${slug}/${src} not found in article, using first screenshot`);
  return first;
}
function sliderHTML() {
  const bySlug = Object.fromEntries(ARTICLES.map(a => [a.slug, a]));
  const order = ['hubspot-api-rate-limits', ...CLUSTERS.map(c => c.host)];
  const seen = new Set();
  const picks = [];
  for (const slug of order) {
    const a = bySlug[slug];
    if (!a || a.draft || a.type !== 'guide' || seen.has(slug)) continue;
    seen.add(slug);
    const shot = articleShot(slug, FEATURED_SHOTS[slug]);
    if (!shot) continue;
    picks.push({ a, shot });
    if (picks.length >= 8) break;
  }
  if (picks.length < 2) return '';
  const slides = picks.map(({ a, shot }, i) => {
    const merged = ARTICLES.filter(x => x.mergedInto === a.slug).length;
    return `<article class="slide" role="group" aria-roledescription="slide" aria-label="${i + 1} of ${picks.length}">` +
      `<div class="slide-text"><div class="badges"><span class="badge badge-type">Guide</span><span class="badge badge-problem">${esc(a.problem)}</span></div>` +
      `<h3><a href="articles/${esc(a.slug)}/">${esc(a.title)}</a></h3><p>${esc(a.excerpt)}</p>` +
      `<div class="card-meta"><span>${esc(a.minutes)} min</span>${merged ? `<span>${merged + 1} notes in one guide</span>` : ''}<span>${esc(verifiedLabel(a))}</span></div>` +
      `<a class="btn btn-primary slide-cta" href="articles/${esc(a.slug)}/" tabindex="-1">Read the guide</a></div>` +
      `<a class="slide-shot" href="articles/${esc(a.slug)}/" tabindex="-1" aria-hidden="true"><img src="articles/${esc(a.slug)}/${esc(shot.src)}" alt="" width="${shot.w}" height="${shot.h}" loading="${i ? 'lazy' : 'eager'}"></a></article>`;
  }).join('\n');
  const dots = picks.map((_, i) => `<button type="button" class="slider-dot" aria-label="Show guide ${i + 1}"${i ? '' : ' aria-current="true"'}></button>`).join('');
  return `<section class="featured" aria-labelledby="featured-h" data-slider>
<div class="featured-head"><div><span class="eyebrow">Topic guides</span><h2 id="featured-h">Start with a full guide</h2></div>
<div class="slider-controls"><button type="button" class="slider-btn" data-prev aria-label="Previous guide">&#8249;</button><button type="button" class="slider-btn" data-pause aria-label="Pause slideshow">&#10074;&#10074;</button><button type="button" class="slider-btn" data-next aria-label="Next guide">&#8250;</button></div></div>
<div class="slider-track" tabindex="0" aria-label="Featured guides. Use the arrow keys to move.">
<div class="slider-row">
${slides}
</div>
</div>
<div class="slider-dots">${dots}</div>
</section>`;
}

/* Most-read list on the homepage: a fixed, static list (no slideshow).
   Order comes from real traffic: GA4 top pages plus Bing Webmaster AI Performance
   citations, November 2026. Update POPULAR by hand when the numbers change. */
const POPULAR = [
  'hubspot-api-rate-limits',
  'stage-calculated-properties-off-by-default',
  'nurture-agent-credits',
  'locked-out-two-factor-reset',
  'active-vs-static-segments',
  'find-hubspot-portal-id',
];
const POPULAR_AS_OF = 'November 2026';
function popularHTML() {
  const bySlug = Object.fromEntries(ARTICLES.map(a => [a.slug, a]));
  const picks = POPULAR.map(s => bySlug[s]).filter(a => a && !a.draft);
  if (picks.length < 2) return '';
  const items = picks.map(a =>
    `<li><a href="articles/${esc(a.slug)}/">${esc(a.title)}</a>` +
    `<span class="popular-meta">${esc(a.minutes)} min &middot; ${esc(verifiedLabel(a))}</span></li>`).join('\n');
  return `<section class="popular" aria-labelledby="popular-h">
<h2 id="popular-h">What people look up most</h2>
<p class="popular-note">Based on search traffic and AI assistant citations, ${POPULAR_AS_OF}.</p>
<ol class="popular-list">
${items}
</ol>
</section>`;
}


/* ---------- topic hubs, entity schema, meta descriptions ---------- */
const PERSON_ID = `${SITE}/#sam`;
const WEBSITE_ID = `${SITE}/#website`;
const sectionSlug = s => s.toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const SECTIONS = [];
for (const t of TOPICS) {
  let s = SECTIONS.find(x => x.name === t.section);
  if (!s) SECTIONS.push(s = { name: t.section, slug: sectionSlug(t.section), topics: [] });
  s.topics.push(t);
}
const sectionOfHost = {};
for (const s of SECTIONS) for (const t of s.topics) sectionOfHost[t.host] = s;

// Short meta descriptions get the article's tier and verified date appended (facts from articles.js, no new copy).
const META_MIN = 120;
function metaFor(a) {
  const base = String(a.excerpt).trim();
  if (base.length >= META_MIN) return null;
  const tier = /^check/i.test(String(a.tier)) ? '' : ` Plan: ${String(a.tier).replace(/\.$/, '')}.`;
  const when = isVerified(a) ? ` Steps verified in a live HubSpot portal on ${a.verified}.` : '';
  if (!tier && !when) return null;
  return `${base}${/[.!?]$/.test(base) ? '' : '.'}${tier}${when}`;
}

// Related field notes, rendered into the page so crawlers see them (site.js used to fill this in the
// browser only, and could pick drafts). Same scoring as before, published pages only. Any published
// article that nothing else links to is then added to its closest match, so every page gets a link in.
const RELATED = (() => {
  const score = (me, a) => {
    let s = 0;
    for (const f of a.features || []) if ((me.features || []).includes(f)) s += 3;
    for (const h of a.hubs || []) if ((me.hubs || []).includes(h)) s += 1;
    if ((me.related || []).includes(a.slug)) s += 10;
    if (sectionOfHost[me.slug] && sectionOfHost[me.slug] === sectionOfHost[a.slug]) s += 2;
    return s;
  };
  const rel = {};
  for (const me of published) {
    rel[me.slug] = published.filter(a => a.slug !== me.slug).map(a => ({ a, s: score(me, a) }))
      .filter(x => x.s > 0).sort((x, y) => y.s - x.s || x.a.slug.localeCompare(y.a.slug)).slice(0, 3).map(x => x.a.slug);
  }
  const inbound = {};
  for (const me of published) {
    const html = read(`articles/${me.slug}/index.html`);
    const body = (html.split('<article class="prose">')[1] || '').split('</article>')[0];
    for (const m of body.matchAll(/href="\.\.\/([a-z0-9-]+)\/"/g)) if (m[1] !== me.slug) inbound[m[1]] = 1;
    for (const t of rel[me.slug]) inbound[t] = 1;
  }
  for (const orphan of published.filter(a => !inbound[a.slug])) {
    const host = published.filter(a => a.slug !== orphan.slug && rel[a.slug].length < 5 && !rel[a.slug].includes(orphan.slug))
      .map(a => ({ a, s: score(a, orphan) })).sort((x, y) => y.s - x.s || x.a.slug.localeCompare(y.a.slug))[0];
    if (host) { rel[host.a.slug].push(orphan.slug); inbound[orphan.slug] = 1; }
  }
  return rel;
})();
function relatedHTML(a, base) {
  const bySlug = Object.fromEntries(published.map(x => [x.slug, x]));
  const items = (RELATED[a.slug] || []).map(s => bySlug[s]).filter(Boolean);
  if (!items.length) return '<section class="related" data-related></section>';
  return `<section class="related" data-related data-static="1"><h2>Related field notes</h2><div class="cards">${items.map(x => cardHTML(x, base)).join('')}</div></section>`;
}

function enrichArticle(html, a, base) {
  const meta = metaFor(a);
  if (meta) {
    const cur = (html.match(/<meta name="description" content="([^"]*)"/) || [])[1];
    // Only touch pages whose description is still the excerpt (or a previous build of it).
    if (cur != null && (cur === esc(a.excerpt) || cur === a.excerpt || cur.startsWith(esc(a.excerpt).replace(/\.$/, '')))) {
      const m = esc(meta);
      html = html.replace(/(<meta name="description" content=")[^"]*"/, `$1${m}"`)
        .replace(/(<meta property="og:description" content=")[^"]*"/, `$1${m}"`)
        .replace(/("@type": "TechArticle",[\s\S]*?"description": )"[^"]*"/, (x, p) => `${p}${JSON.stringify(meta)}`);
    }
  }
  // Dates: unverified articles show Published instead of Last verified, and dateModified is the real last change.
  if (!isVerified(a)) {
    const d = String(a.published).split('-');
    const human = `${['January','February','March','April','May','June','July','August','September','October','November','December'][+d[1] - 1]} ${+d[2]}, ${d[0]}`;
    html = html.replace(/<div class="fact"><dt>(?:Last verified|Validated)<\/dt><dd>[\s\S]*?<\/dd><\/div>/, `<div class="fact"><dt>Published</dt><dd><time datetime="${a.published}">${human}</time></dd></div>`);
    // Drop a verified claim an earlier build appended to the description.
    html = html.replace(/ Steps verified in a live HubSpot portal on \d{4}-\d{2}-\d{2}\./g, '');
  }
  html = html.replace(/("dateModified": )"[^"]*"/, `$1"${lastmodOf(a)}"`);
  // Author/publisher point at the one Person entity; article is part of the WebSite entity.
  html = html.replace(/"(author|publisher)": \{ "@type": "Person", (?:"@id": "[^"]*", )?"name": "Sam Barth"(, "url": "https:\/\/samcbarth\.com")? \}/g,
    (x, k) => `"${k}": { "@type": "Person", "@id": "${PERSON_ID}", "name": "Sam Barth", "url": "https://samcbarth.com" }`);
  if (!html.includes(`"isPartOf": { "@id": "${WEBSITE_ID}" }`)) {
    html = html.replace(/("mainEntityOfPage": "[^"]*",)/, `$1\n      "isPartOf": { "@id": "${WEBSITE_ID}" },`);
  }
  // Topic guides: breadcrumb goes Home > Section hub > Guide, visibly and in JSON-LD.
  const sec = sectionOfHost[a.slug];
  if (sec) {
    const url = `${SITE}/articles/${a.slug}/`;
    const crumbs = `{ "@type": "ListItem", "position": 1, "name": "HubSpot Field Notes", "item": "${SITE}/" },\n        { "@type": "ListItem", "position": 2, "name": ${JSON.stringify(sec.name)}, "item": "${SITE}/topics/${sec.slug}/" },\n        { "@type": "ListItem", "position": 3, "name": ${JSON.stringify(a.title)}, "item": "${url}" }`;
    html = html.replace(/("@type": "BreadcrumbList",\s*"itemListElement": \[\s*)[\s\S]*?(\s*\])/, `$1${crumbs.replace(/\$/g, '$$$$')}$2`);
    html = html.replace(/<nav class="crumbs" aria-label="Breadcrumb">[\s\S]*?<\/nav>/,
      `<nav class="crumbs" aria-label="Breadcrumb"><a href="${base}">All articles</a> / <a href="${base}topics/${sec.slug}/">${esc(sec.name)}</a></nav>`);
  }
  html = html.replace(/<section class="related" data-related[^>]*>[\s\S]*?<\/section>/, () => relatedHTML(a, base));
  return html;
}

function hubPage(sec) {
  const bySlug = Object.fromEntries(ARTICLES.map(a => [a.slug, a]));
  const base = '../../';
  const url = `${SITE}/topics/${sec.slug}/`;
  const items = sec.topics.map(t => bySlug[t.host]).filter(a => a && !a.draft);
  const desc = `HubSpot ${sec.name.toLowerCase()} guides by Sam Barth: ${items.slice(0, 4).map(a => a.title.split(':')[0]).join(', ')}${items.length > 4 ? ', and more' : ''}.`.slice(0, 300);
  const others = SECTIONS.filter(s => s !== sec).map(s => `<a href="${base}topics/${s.slug}/">${esc(s.name)}</a>`).join(' ');
  const ld = {
    '@context': 'https://schema.org',
    '@graph': [
      { '@type': 'CollectionPage', '@id': url, url, name: `HubSpot ${sec.name} guides`, description: desc, isPartOf: { '@id': WEBSITE_ID }, author: { '@id': PERSON_ID },
        mainEntity: { '@type': 'ItemList', itemListElement: items.map((a, i) => ({ '@type': 'ListItem', position: i + 1, url: `${SITE}/articles/${a.slug}/`, name: a.title })) } },
      { '@type': 'BreadcrumbList', itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'HubSpot Field Notes', item: `${SITE}/` },
        { '@type': 'ListItem', position: 2, name: sec.name, item: url }] },
    ],
  };
  const cards = items.map(a => cardHTML(a, base)).join('\n');
  return `<!DOCTYPE html>
<html lang="en" data-base="${base}">
<head>
<!--#head-->
<meta name="robots" content="index, follow, max-image-preview:large">
${partials.head.replace(/\{\{base\}\}/g, base).trim()}
<!--/head-->
<title>HubSpot ${esc(sec.name)} guides - HubSpot Field Notes</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${url}">
<meta property="og:type" content="website">
<meta property="og:url" content="${url}">
<meta property="og:title" content="HubSpot ${esc(sec.name)} guides">
<meta property="og:description" content="${esc(desc)}">
<script type="application/ld+json">${JSON.stringify(ld)}</script>
</head>
<body>
<!--#header-->
${partials.header.replace(/\{\{base\}\}/g, base).trim()}
<!--/header-->
<main id="main">
  <div class="wrap">
    <nav class="crumbs" aria-label="Breadcrumb"><a href="${base}">All articles</a> / <span>Topics</span></nav>
    <div class="page">
      <span class="eyebrow">Topic</span>
      <h1>HubSpot ${esc(sec.name)} guides</h1>
      <p class="lead">${items.length} guide${items.length === 1 ? "" : "s"} in ${esc(sec.name)}. Each lists the subscription tier and permissions you need and, where the steps have been walked through in a live portal, the date they were verified.</p>
    </div>
    <div class="cards">
${cards}
    </div>
    <nav class="hub-others" aria-label="Other topics"><h2>Other topics</h2><p>${others}</p></nav>
  </div>
</main>
<!--#footer-->
${partials.footer.replace(/\{\{base\}\}/g, base).trim()}
<!--/footer-->
<script src="${base}articles.js"></script>
<script src="${base}assets/site.js?v=${ASSET_VER['assets/site.js']}"></script>
</body>
</html>
`;
}

function replaceBlock(html, name, content, file) {
  const re = new RegExp(`(<!--#${name}-->)[\\s\\S]*?(<!--/${name}-->)`);
  if (!re.test(html)) return html;
  return html.replace(re, `$1\n${content.trim()}\n$2`);
}

for (const file of pages()) {
  const depth = file.split('/').length - 1;
  const base = file === '404.html' ? '/' : (depth ? '../'.repeat(depth) : './');
  let html = read(file);
  const slug = (html.match(/data-slug="([^"]+)"/) || [])[1];
  const art = slug && ARTICLES.find(a => a.slug === slug);
  const isDraft = file.startsWith('drafts/') || (file.startsWith('articles/') && (!art || art.draft));
  // Merge stubs carry a meta refresh + canonical to the host and no robots tag.
  if (art && art.mergedInto) { write(file, html); continue; }
  html = versionAssets(html);
  const robots = isDraft || file === 'article-template.html' ? '<meta name="robots" content="noindex">\n' : '<meta name="robots" content="index, follow, max-image-preview:large">\n';
  html = html.replace(/<html lang="en" data-base="[^"]*">/, `<html lang="en" data-base="${base}">`);
  html = replaceBlock(html, 'head', robots + partials.head.replace(/\{\{base\}\}/g, base), file);
  html = replaceBlock(html, 'header', partials.header.replace(/\{\{base\}\}/g, base), file);
  html = replaceBlock(html, 'footer', partials.footer.replace(/\{\{base\}\}/g, base), file);
  if (art && !art.draft) html = enrichArticle(html, art, base);
  if (file === 'index.html') {
    html = replaceBlock(html, 'topics', topicsHTML(), file);
    html = replaceBlock(html, 'featured', [sliderHTML(), popularHTML()].filter(Boolean).join(String.fromCharCode(10)), file);
    const cards = published.length ? [...published].sort(byGuideFirst).map(a => cardHTML(a, '')).join('\n') : '<p class="empty">The first field notes are publishing now.</p>';
    html = replaceBlock(html, 'cards', cards, file);
  }
  write(file, html);
}

/* ---------- topic hub pages ---------- */
for (const sec of SECTIONS) {
  fs.mkdirSync(path.join(ROOT, 'topics', sec.slug), { recursive: true });
  write(`topics/${sec.slug}/index.html`, hubPage(sec));
}

/* ---------- sitemap ---------- */
const today = new Date().toISOString().slice(0, 10);
// lastmod must only move when a page really changes. Bumping every page on every build tells
// Google the dates are meaningless, so it stops trusting them.
// Static pages: date of the last git commit that touched the file, else the date already in sitemap.xml.
const prevLastmod = {};
try {
  const prev = fs.readFileSync(path.join(ROOT, 'sitemap.xml'), 'utf8');
  for (const m of prev.matchAll(/<loc>([^<]+)<\/loc><lastmod>([^<]+)<\/lastmod>/g)) prevLastmod[m[1]] = m[2];
} catch (e) { console.warn(`sitemap: could not read previous sitemap.xml (${e.message}); static pages fall back to git dates or today.`); }
function staticLastmod(loc, file) {
  try {
    const d = require('child_process').execFileSync('git', ['log', '-1', '--format=%cs', '--', file], { cwd: ROOT, encoding: 'utf8' }).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(d)) return d;
  } catch (e) { console.warn(`sitemap: git log failed for ${file} (${e.message}); using previous lastmod.`); }
  return prevLastmod[loc] || today;
}
// Topic hubs: the newest verified date among the published articles they list.
function hubLastmod(sec) {
  const bySlug = Object.fromEntries(ARTICLES.map(a => [a.slug, a]));
  const dates = sec.topics.map(t => bySlug[t.host]).filter(a => a && !a.draft).map(lastmodOf).filter(Boolean).sort();
  return dates.pop() || prevLastmod[`${SITE}/topics/${sec.slug}/`] || today;
}
const urls = [
  { loc: `${SITE}/`, lastmod: published[0] ? published.map(lastmodOf).sort().pop() : today },
  ...['link-builder.html', 'request-a-fix.html', 'about.html', 'book.html'].map(f => ({ loc: `${SITE}/${f}`, lastmod: staticLastmod(`${SITE}/${f}`, f) })),
  ...SECTIONS.map(sec => ({ loc: `${SITE}/topics/${sec.slug}/`, lastmod: hubLastmod(sec) })),
  ...published.map(a => ({ loc: `${SITE}/articles/${a.slug}/`, lastmod: lastmodOf(a) })),
];
write('sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map(u => `  <url><loc>${u.loc}</loc><lastmod>${u.lastmod}</lastmod></url>`).join('\n')}\n</urlset>\n`);

/* ---------- RSS ---------- */
const rfc = d => new Date(d + 'T12:00:00Z').toUTCString();
write('feed.xml', `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
<channel>
  <title>HubSpot Field Notes</title>
  <link>${SITE}/</link>
  <atom:link href="${SITE}/feed.xml" rel="self" type="application/rss+xml"/>
  <description>HubSpot fixes, how-tos, and hidden tricks with real screenshots, by Sam Barth.</description>
  <language>en-us</language>
${published.map(a => `  <item>
    <title>${esc(a.title)}</title>
    <link>${SITE}/articles/${a.slug}/</link>
    <guid>${SITE}/articles/${a.slug}/</guid>
    <pubDate>${rfc(a.published)}</pubDate>
    <description>${esc(a.excerpt)}</description>
${(a.hubs || []).concat(a.features || []).map(c => `    <category>${esc(c)}</category>`).join('\n')}
  </item>`).join('\n')}
</channel>
</rss>
`);

/* ---------- llms.txt ---------- */
const byHub = {};
for (const a of published) for (const h of a.hubs) (byHub[h] = byHub[h] || []).push(a);
write('llms.txt', `# HubSpot Field Notes

> Step-by-step HubSpot fixes, how-tos, and gotchas by Sam Barth, a HubSpot-certified practitioner. Each article lists the subscription tier and permissions required and, where the steps have been walked through in a live HubSpot portal, the date they were verified. Independent resource, not an official HubSpot publication.

- Link builder for direct links into any HubSpot portal: ${SITE}/link-builder.html
- Request a fix: ${SITE}/request-a-fix.html
- Book a free 15 or 30 minute call with Sam: ${SITE}/book.html

## Topic hubs

${SECTIONS.map(sec => `- [HubSpot ${sec.name} guides](${SITE}/topics/${sec.slug}/)`).join('\n')}

Full text of every published article: ${SITE}/llms-full.txt

${Object.keys(byHub).sort().map(h => `## ${h}\n\n${byHub[h].map(a => `- [${a.title}](${SITE}/articles/${a.slug}/): ${a.excerpt} (Requires ${a.tier}${isVerified(a) ? `; verified ${a.verified}` : ''})`).join('\n')}`).join('\n\n')}
`);

/* ---------- llms-full.txt: plain-text body of every published article ---------- */
const ENT = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ' };
function proseText(slug) {
  const html = read(`articles/${slug}/index.html`);
  let body = (html.split('<article class="prose">')[1] || '').split('</article>')[0];
  body = body.replace(/<(script|style|figure|svg|button|form)\b[\s\S]*?<\/\1>/g, '')
    .replace(/<h([2-4])[^>]*>([\s\S]*?)<\/h\1>/g, (m, n, t) => `\n\n${'#'.repeat(+n)} ${t}\n\n`)
    .replace(/<li[^>]*>/g, '\n- ')
    .replace(/<\/(p|div|ul|ol|table|tr|pre|blockquote)>/g, '\n')
    .replace(/<br\s*\/?>/g, '\n')
    .replace(/<a [^>]*href="(https?:[^"]+)"[^>]*>([\s\S]*?)<\/a>/g, '[$2]($1)')
    .replace(/<[^>]+>/g, '')
    .replace(/&[a-z#0-9]+;/g, e => ENT[e] || e);
  return body.split('\n').map(l => l.replace(/[ \t]+/g, ' ').trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
write('llms-full.txt', `# HubSpot Field Notes: full text

> Every published article on ${SITE}/ by Sam Barth, HubSpot-certified practitioner. Each article lists the HubSpot subscription tier and permissions required and, where the steps have been walked through in a live portal, the date they were verified. Independent resource, not an official HubSpot publication. Index: ${SITE}/llms.txt

${[...published].sort(byGuideFirst).map(a => `---

# ${a.title}

URL: ${SITE}/articles/${a.slug}/
Requires: ${a.tier}. Permissions: ${a.permissions}. Verified: ${a.verified}.${sectionOfHost[a.slug] ? ` Topic: ${sectionOfHost[a.slug].name} (${SITE}/topics/${sectionOfHost[a.slug].slug}/).` : ''}

${a.excerpt}

${proseText(a.slug)}
`).join('\n')}`);

/* ---------- report ---------- */
for (const w of warnings) console.warn('warn:', w);
if (errors.length) {
  for (const e of errors) console.error('error:', e);
  console.error(`\nBuild failed with ${errors.length} error(s).`);
  process.exit(1);
}
console.log(`Built ${pages().length} pages, ${published.length} published article(s), ${ARTICLES.length - published.length} draft(s).`);
