/**
 * The apps deploy to Pilots, and the webjs.dev CDN is purged, on Actions for
 * every push to main (#1652, #1706). #1594 had moved the purge to the merging
 * machine, where it skipped silently whenever that shell lacked a credential,
 * and the edge kept serving stale assets for hours with nothing red anywhere.
 * Each assertion pins one property whose loss would bring that back, or would
 * let a deploy quietly not happen.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const deploy = readFileSync(join(ROOT, '.github/workflows/deploy.yml'), 'utf8');
const compose = readFileSync(join(ROOT, 'compose.pilots.yaml'), 'utf8');
const ciMerge = readFileSync(join(ROOT, 'scripts/ci-merge.sh'), 'utf8');
const release = readFileSync(join(ROOT, 'scripts/release.sh'), 'utf8');
const purgeScript = readFileSync(join(ROOT, 'scripts/purge-cdn.sh'), 'utf8');

/** The text of a top-level YAML block (`on:`, `jobs:`) up to the next one. */
function block(src, key) {
  const start = src.search(new RegExp(`^${key}:`, 'm'));
  assert.ok(start !== -1, `deploy.yml has a top-level ${key}: block`);
  const rest = src.slice(start + key.length + 1);
  const next = rest.search(/^[A-Za-z_]+:/m);
  return next === -1 ? rest : rest.slice(0, next);
}

/** The body of the step whose `- name:` line matches `name`. */
function step(name) {
  const lines = deploy.split('\n');
  const i = lines.findIndex((l) => /^\s*- name:/.test(l) && l.includes(name));
  assert.ok(i !== -1, `deploy.yml has a step named "${name}"`);
  const indent = lines[i].search(/-/);
  let j = i + 1;
  while (j < lines.length && !(lines[j].search(/\S/) === indent && lines[j].trimStart().startsWith('- '))) j++;
  return lines.slice(i, j).join('\n');
}

/** Lines that are not YAML comments, so prose about the past cannot satisfy or trip a check. */
function code(src) {
  return src.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
}

test('deploy.yml runs on every push to main, and by hand', () => {
  const on = block(deploy, 'on');
  assert.match(on, /^\s+push:\s*\n\s+branches:\s*\[\s*main\s*\]/m, 'on.push.branches is [main]');
  assert.match(on, /^\s+workflow_dispatch:/m, 'a manual dispatch stays available');
  assert.match(on, /purge_only:/, 'a manual run can skip the deploy and only purge');
});

test('a push deploys all three services from the compose file', () => {
  const run = step('Deploy to Pilots');
  assert.match(run, /if:\s*github\.event_name == 'push' \|\| !inputs\.purge_only/, 'the deploy runs on push');
  assert.match(run, /pilot deploy --ci --json/, 'it reads the result as JSON');
  // No service list and no --file: the command deploys whatever the compose
  // file describes, so a fourth service cannot be left out of the deploy.
  assert.doesNotMatch(run, /pilot deploy[^\n]*\s(website|gallery|blog)\b/, 'no hand-kept service list');
  for (const name of ['website', 'gallery', 'blog']) {
    assert.match(compose, new RegExp(`^  ${name}:`, 'm'), `compose.pilots.yaml describes ${name}`);
  }
});

test('a service that did not deploy fails the run', () => {
  const run = step('Deploy to Pilots');
  assert.match(run, /select\(\.status != "deployed" and \.status != "unchanged"\)/, 'anything but deployed or unchanged counts');
  assert.match(run, /exit 1/, 'and the run goes red');
});

test('the purge runs only after a release went live, or on a purge-only dispatch', () => {
  const run = step('Deploy to Pilots');
  assert.match(run, /select\(\.status == "deployed"\)/, 'a purge is warranted only when a service deployed');
  assert.match(run, /should_purge=false/, 'an all-unchanged deploy does not purge');
  for (const name of ['Purge the Cloudflare cache', 'Confirm the edge now matches the origin']) {
    assert.match(
      step(name),
      /if:\s*always\(\) && \(inputs\.purge_only \|\| steps\.deploy\.outputs\.should_purge == 'true'\)/,
      `"${name}" is gated on the deploy result`,
    );
  }
  // The purge step follows the deploy step, which returns only once each
  // release passed its health gate. That ordering is the whole guarantee.
  assert.ok(
    deploy.indexOf('- name: Deploy to Pilots') < deploy.indexOf('- name: Purge the Cloudflare cache'),
    'the purge comes after the deploy',
  );
});

test('the workflow reads repository secrets, not an environment', () => {
  assert.doesNotMatch(deploy, /^\s+environment:/m, 'an environment would hide repository-scoped secrets');
  assert.match(deploy, /secrets\.CLOUDFLARE_API_TOKEN/);
  assert.match(deploy, /secrets\.PILOT_API_KEY/);
});

test('every secret the compose file references reaches the deploy step', () => {
  // A CI runner has no stored secrets, so `pilot deploy` reads each
  // secret://name from PILOT_SECRET_<NAME>. A reference added to the compose
  // file and not here stops the deploy at the first missing one.
  const refs = [...compose.matchAll(/secret:\/\/([a-z0-9_]+)/g)].map((m) => m[1]);
  assert.ok(refs.length > 0, 'the compose file references at least one secret');
  const run = step('Deploy to Pilots');
  for (const ref of new Set(refs)) {
    const env = `PILOT_SECRET_${ref.toUpperCase()}`;
    assert.match(run, new RegExp(`${env}:\\s*\\$\\{\\{\\s*secrets\\.${env}\\s*\\}\\}`), `${env} is passed to the deploy`);
  }
});

test('nothing waits on the previous host any more', () => {
  assert.ok(!existsSync(join(ROOT, '.github/workflows/purge-cdn.yml')), 'the Railway-polling workflow is gone');
  assert.doesNotMatch(code(deploy), /railway/i, 'deploy.yml does not call Railway');
  assert.doesNotMatch(code(purgeScript), /railway/i, 'purge-cdn.sh does not call Railway');
});

test('the edge is compared with the origin by GET', () => {
  // A HEAD gets the ETag of an empty body from the origin, so a HEAD-based
  // comparison warns on every run and teaches everyone to ignore it.
  for (const [name, src] of [['deploy.yml', step('Confirm the edge now matches the origin')], ['purge-cdn.sh', purgeScript]]) {
    const fn = src.slice(src.indexOf('etag_of()'));
    assert.match(fn, /curl -fsS -o \/dev\/null -D -/, `${name} reads the ETag from a GET`);
    assert.doesNotMatch(fn.split('\n').slice(0, 4).join('\n'), /curl[^\n]* -I\b/, `${name} does not use a HEAD`);
  }
});

test('ci-merge.sh no longer starts a local purge', () => {
  assert.doesNotMatch(code(ciMerge), /bash\s+\S*purge-cdn\.sh/, 'the local purge is the one that skipped silently');
});

test('release.sh purges only on request', () => {
  assert.match(release, /^purge=0 /m, 'the default is no local purge');
  assert.match(release, /--purge\) purge=1 ;;/);
});
