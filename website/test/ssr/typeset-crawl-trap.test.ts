/**
 * The typeset designer is not a crawl trap (#1709).
 *
 * /ui/typeset is a GET form, so every combination of its options is an address
 * of its own: about eleven million of them, each answering 200 and linking on
 * to more. Crawlers walked them until that one page and its preview frames
 * were 86,423 of the site's 92,526 requests in a day, and the server, which
 * is meant to sleep when nobody is asking, never did.
 *
 * Three things close it, and each has a test here: robots.txt asks every
 * crawler not to fetch an address with options set, such an address says
 * noindex and nofollow for a crawler that fetched it anyway, and the page
 * itself stays open, because it is a real page people look for.
 */
import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequestHandler } from '@webjsdev/server';
import Robots, { CRAWL_TRAPS } from '#app/robots.ts';
import Sitemap from '#app/sitemap.ts';
import { generateMetadata } from '#app/ui/(chrome)/typeset/page.ts';

const WEBSITE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
let handle: (path: string) => Promise<Response>;

before(async () => {
  const app = await createRequestHandler({ appDir: WEBSITE_ROOT, dev: false });
  await app.warmup?.();
  handle = async (path) => app.handle(new Request('http://localhost' + path));
});

/** The groups of a robots.txt, each as its lines. */
function groups(txt: string): string[][] {
  return txt.split(/\n\s*\n/).map((g) => g.split('\n').filter(Boolean)).filter((g) => g[0]?.startsWith('User-agent:'));
}

/**
 * Whether a robots group forbids a URL, by the rule every major crawler
 * follows: the longest matching path wins, and a path is a prefix over the
 * path and the query together.
 */
function forbids(group: string[], url: string): boolean {
  let best = { length: -1, allow: true };
  for (const line of group) {
    const m = /^(Allow|Disallow):\s*(\S+)/.exec(line);
    if (!m || !url.startsWith(m[2])) continue;
    if (m[2].length > best.length) best = { length: m[2].length, allow: m[1] === 'Allow' };
  }
  return !best.allow;
}

test('every crawler is asked to stay out of the option addresses and the preview frames', () => {
  const all = groups(Robots());
  assert.ok(all.length > 10, `expected the wildcard and a group per named crawler, found ${all.length}`);
  for (const group of all) {
    const agent = group[0];
    // In EVERY group. A crawler that has a group of its own never reads the
    // wildcard, and Amazonbot, a quarter of the traffic, has one.
    assert.ok(forbids(group, '/ui/typeset?item=chat'), `${agent} may not fetch a typeset address with options`);
    assert.ok(forbids(group, '/ui/typeset?body=lora&heading=figtree&scale=18'), `${agent} may not fetch a configured typeset address`);
    assert.ok(forbids(group, '/ui/preview/typeset/article'), `${agent} may not fetch a preview frame`);
  }
});

test('the typeset page itself, and the rest of the site, stay open to every crawler', async () => {
  for (const group of groups(Robots())) {
    const agent = group[0];
    for (const path of ['/ui/typeset', '/ui', '/ui/docs/components/button', '/docs/deployment', '/', '/blog']) {
      assert.ok(!forbids(group, path), `${agent} may fetch ${path}`);
    }
  }
  assert.deepEqual(CRAWL_TRAPS, ['/ui/typeset?', '/ui/preview/'], 'nothing else is closed');
  // And it is still a page the sitemap sends crawlers to, once.
  const listed = String(await Sitemap()).match(/<loc>[^<]*\/ui\/typeset<\/loc>/g) || [];
  assert.equal(listed.length, 1, 'the sitemap lists /ui/typeset once');
});

test('a typeset address with options set says noindex and nofollow, and the page does not', () => {
  assert.equal(generateMetadata({ url: 'https://webjs.dev/ui/typeset' }).robots, undefined, 'the page is indexable');
  for (const url of [
    'https://webjs.dev/ui/typeset?item=chat',
    'https://webjs.dev/ui/typeset?body=raleway&heading=lora&mono=jetbrains-mono&scale=18&flow=2em&leading=1.6&item=article',
    'https://webjs.pilotrun.app/ui/typeset?measure=70',
  ]) {
    assert.deepEqual(generateMetadata({ url }).robots, { index: false, follow: false }, `${url} is not for crawling`);
  }
});

test('the rendered pages carry it: no robots meta on the page, noindex and nofollow with options', async () => {
  const meta = (html: string) => /<meta\s[^>]*name="robots"[^>]*content="([^"]*)"/i.exec(html)?.[1] ?? null;
  const canonical = (html: string) => /<link\s[^>]*rel="canonical"[^>]*href="([^"]*)"/i.exec(html)?.[1] ?? null;

  const page = await (await handle('/ui/typeset')).text();
  assert.equal(meta(page), null, 'the page has no robots meta, so it is indexed');
  assert.equal(canonical(page), 'https://webjs.dev/ui/typeset');

  const configured = await (await handle('/ui/typeset?item=chat&scale=18')).text();
  assert.equal(meta(configured), 'noindex, nofollow', 'a configured address is neither indexed nor followed');
  // The canonical still names the one page, for a crawler that reads it first.
  assert.equal(canonical(configured), 'https://webjs.dev/ui/typeset');
});
