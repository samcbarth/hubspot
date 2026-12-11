# HubSpot Field Notes - working rules

Public site: https://hubspot.samcbarth.com (GitHub Pages from `main`, root folder, custom domain via `CNAME`).

## Voice
- Sam Barth's direct, practical voice. Answer first, then the steps.
- No em dashes. No emojis. No hype, filler, or generic AI phrasing.
- Never invent client stories, opinions, quotes, or experience. Sam supplies those.
- Every factual claim about HubSpot behavior links to the HubSpot Knowledge Base or developer docs in the Sources section.

## Article checklist
1. Copy `article-template.html` to `articles/<slug>/index.html`; fill every ALL_CAPS token.
2. Add the entry to `articles.js` with `draft: true`.
3. Every section that references something in HubSpot gets its own screenshot of that screen, not just the first how-to section. Capture screenshots in a real portal (20693956, a test account, or another portal with blurring). Raw PNGs go in `shots/<slug>/` (gitignored). Describe crops, blur, boxes, arrows, and step badges in `shots/<slug>/annotations.json`, then run `python tools/annotate.py <slug>`. Blur every email, name, portal ID, and customer record that is not Sam's own.
4. HubSpot app links use `class="hs-link" data-hs="/path/{portalId}/..."` with the generic `https://app.hubspot.com/l/...` href. Verify each one opens the right screen.
5. Fill `verified` with the date the steps were walked through. Set `validated` in `articles.js` to `YYYY-MM-DD HH:MM ET` when the article's checks are done (text, KB links, screenshots). The home card and the article's "Validated" row show `validated` when it is set.
6. `python tools/og.py <slug>` then `node tools/build.js`.
7. Show Sam the draft. Only after Sam's OK: set `draft: false`, rebuild, commit, push `main`, verify the live URL.

## Structure
- `articles.js` is the index (home cards, search, filters, related, sitemap, feed, llms.txt).
- `drafts/<slug>/` holds old unpublished drafts, kept out of the live crawl (`Disallow: /drafts/` in robots.txt, noindex). To publish one: `git mv drafts/<slug> articles/<slug>`, set `draft: false`, rebuild. The build fails if a published page links to an unpublished draft.
- Related field notes cards are rendered by the build from `articles.js` (published only), so crawlers see them.
- `partials/` holds head, header, footer. `node tools/build.js` syncs them into every page between `<!--#name-->` markers. Never edit inside those markers by hand.
- `assets/site.js` CONFIG holds the HubSpot portal, form IDs, meetings link, GA4 slot, and vote endpoint.
- `assets/hubspot-links.js` is the link builder library.
- Portal IDs typed by readers stay in the page. Never store or send them.

## Safety
- Never commit tokens, raw screenshots, or unblurred customer data.

## Search and agents
- `node tools/build.js` also writes `topics/<section>/` hub pages (from `topics.js` sections), `llms-full.txt` (plain text of every published article), and adds the site-wide WebSite/Person schema ids to articles. Short meta descriptions get the plan and verified date appended from `articles.js`.
- After every push that changes published pages, wait for the deploy, then run `node tools/indexnow.js hubspot --changed` to notify Bing (feeds Copilot and ChatGPT search).
- Agent citations: Bing Webmaster Tools > AI Performance. Google: Search Console domain property samcbarth.com, filtered to hubspot.samcbarth.com.
