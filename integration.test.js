import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'internship-integration-'));
  const database = join(directory, 'test.sqlite');
  const child = spawn(process.execPath, ['server.js'], {
    cwd: new URL('.', import.meta.url),
    env: { ...process.env, ADMIN_TOKEN: '', DB_PATH: database, PORT: '0', HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const exited = once(child, 'exit');
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
    await rm(directory, { recursive: true, force: true });
  });
  const port = await Promise.race([
    once(child.stdout, 'data', { signal: AbortSignal.timeout(5000) }).then(([message]) =>
      Number(String(message).match(/port (\d+)/)?.[1])),
    exited.then(([code]) => { throw new Error(`Server exited with code ${code}.`); }),
  ]);
  assert.ok(port);
  const base = `http://127.0.0.1:${port}`;
  const request = (path, options) => fetch(base + path, {
    ...options, signal: AbortSignal.timeout(5000),
  });
  return { database, request };
}

const sample = {
  name: 'Taylor Example',
  email: 'Taylor@example.test',
  statement: 'I want to learn how product teams build accessible interfaces.',
};
const applicationPath = '/api/internships/INT-101/applications';
const jsonPost = (body, headers = {}) => ({
  method: 'POST', headers: { 'Content-Type': 'application/json', ...headers },
  body: JSON.stringify(body),
});

test('frontend and listings are served from the same origin with secure headers', async (t) => {
  const { request } = await fixture(t);
  const page = await request('/');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /script-src 'self'/);
  assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
  const html = await page.text();
  assert.match(html, /Loading internships/);
  assert.match(html, /id="application-form"/);
  assert.match(html, /id="retry"/);
  assert.equal((await request('/styles.css')).status, 200);
  const script = await request('/app.js');
  assert.match(await script.text(), /fetch\('\/api\/internships/);

  const listings = await request('/api/internships?limit=2');
  assert.equal(listings.headers.get('cache-control'), 'no-store');
  const { data, pagination } = await listings.json();
  assert.deepEqual(data.map(({ id }) => id), ['INT-101', 'INT-102']);
  assert.equal(pagination.total, 5);
  const unsupported = await request(applicationPath, { method: 'POST', body: 'text' });
  assert.equal(unsupported.status, 415);
  assert.equal((await request('/server.js')).status, 404);
  assert.equal((await request('/internships.json')).status, 404);
  assert.equal((await request('/api/internships', jsonPost({}))).status, 403);
});

test('application endpoint validates and stores one private application per internship and email', async (t) => {
  const { request, database } = await fixture(t);
  const missing = await request('/api/internships/INT-999/applications', jsonPost(sample));
  assert.equal(missing.status, 404);
  const invalid = await request(applicationPath, jsonPost({ name: ' ', email: 'invalid', statement: 'short' }));
  assert.equal(invalid.status, 400);
  assert.deepEqual(Object.keys((await invalid.json()).error.details), ['name', 'email', 'statement']);
  const unsafeUrl = await request(applicationPath, jsonPost({ ...sample, portfolioUrl: 'http://example.test/' }));
  assert.equal(unsafeUrl.status, 400);
  assert.ok((await unsafeUrl.json()).error.details.portfolioUrl);

  const accepted = await request(applicationPath, jsonPost(sample));
  assert.equal(accepted.status, 202);
  const acknowledgment = await accepted.json();
  assert.deepEqual(acknowledgment, { status: 'success', data: { received: true } });
  const repeated = await request(applicationPath, jsonPost({ ...sample, email: 'taylor@example.test' }));
  assert.equal(repeated.status, 409);
  assert.equal((await repeated.json()).error.code, 'DUPLICATE_APPLICATION');

  const db = new DatabaseSync(database, { readOnly: true });
  try {
    const rows = db.prepare('SELECT internshipId, email FROM applications').all();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].internshipId, 'INT-101');
    assert.equal(rows[0].email, 'taylor@example.test');
  } finally {
    db.close();
  }
  assert.equal((await request(applicationPath)).status, 404);
});

test('write endpoints reject cross-site requests and throttle repeated applications', async (t) => {
  const { request } = await fixture(t);
  const crossSite = await request(applicationPath, jsonPost(sample, { 'Sec-Fetch-Site': 'cross-site' }));
  assert.equal(crossSite.status, 403);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const response = await request(applicationPath, jsonPost({ ...sample, email: `test${attempt}@example.test` }));
    assert.equal(response.status, 202);
    await response.json();
  }
  const throttled = await request(applicationPath, jsonPost(sample));
  assert.equal(throttled.status, 429);
  assert.ok(Number(throttled.headers.get('retry-after')) > 0);
  assert.equal((await throttled.json()).error.code, 'APPLICATION_RATE_LIMIT');
});
