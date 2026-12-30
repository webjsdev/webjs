/**
 * The deployment docs name Pilots as a deploy target (#1705). Boots the docs
 * app via createRequestHandler (prod) and asserts the /docs/deployment page
 * carries the section, the command a reader copies, and the links out. The
 * README and the scaffold Dockerfile are read as text for the same reason:
 * each is a place somebody looks for "how do I deploy this".
 *
 * The secret assertions are the ones that matter most. `pilot deploy` fills
 * the scaffold compose file's AUTH_SECRET from `--env` only, so a recipe that
 * drops the flag deploys the app with the scaffold's public placeholder.
 */
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequestHandler } from '@webjsdev/server';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..', '..');

/** @type {string} */
let html;

before(async () => {
  const app = await createRequestHandler({ appDir: resolve(ROOT, 'website'), dev: false });
  const res = await app.handle(new Request('http://localhost/docs/deployment'));
  assert.equal(res.status, 200);
  html = await res.text();
});

/** The Pilots section, from its heading to the next h2. */
function section() {
  const start = html.indexOf('id="deploy-to-pilots"');
  assert.ok(start !== -1, 'the page has a Deploy to Pilots section');
  const next = html.indexOf('<h2', start);
  return next === -1 ? html.slice(start) : html.slice(start, next);
}

test('the deployment page has a Deploy to Pilots section that links out', () => {
  const s = section();
  assert.ok(s.includes('href="https://pilots.run"'), 'links to pilots.run');
  assert.ok(s.includes('https://pilots.run/docs/quickstart'), 'links to the CLI quickstart');
  assert.ok(s.includes('/__webjs/ready'), 'names the readiness gate');
  assert.ok(s.includes('pilot domain add'), 'shows the custom-domain command');
});

test('the deploy recipe passes AUTH_SECRET as a stored secret', () => {
  const s = section();
  assert.ok(s.includes('pilot secret set --app my-app auth_secret'), 'stores the secret first');
  assert.match(
    s,
    /pilot deploy --app my-app --env AUTH_SECRET=secret:\/\/auth_secret/,
    'the deploy command hands the secret over as a reference',
  );
  assert.ok(/placeholder/.test(s), 'says what happens without it');
});

test('Pilots is named wherever the page lists hosts', () => {
  // The intro, the two HTTP/2 lists, the checklist, the secrets list and the
  // section itself.
  const mentions = html.match(/Pilots/g) || [];
  assert.ok(mentions.length >= 8, `expected Pilots across the page, found ${mentions.length}`);
  assert.ok(/a PaaS like Pilots/.test(html), 'the intro names it');
});

test('the README links to pilots.run and carries the same recipe', () => {
  const readme = readFileSync(resolve(ROOT, 'README.md'), 'utf8');
  assert.ok(readme.includes('](https://pilots.run)'), 'the README links to pilots.run');
  assert.ok(readme.includes('--env AUTH_SECRET=secret://auth_secret'), 'with the secret passed');
  assert.ok(readme.includes('https://webjs.dev/docs/deployment#deploy-to-pilots'), 'and points at the guide');
});

test('the scaffold Dockerfile says where Pilots takes the readiness gate from', () => {
  const dockerfile = readFileSync(resolve(ROOT, 'packages/cli/templates/Dockerfile'), 'utf8');
  assert.match(dockerfile, /Pilots[\s\S]{0,120}compose\.yaml/, 'names Pilots beside the other hosts');
});
