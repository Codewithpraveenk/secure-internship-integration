import express from 'express';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const defaultDatabase = fileURLToPath(new URL('./data/internships.sqlite', import.meta.url));
const databasePath = resolve(process.env.DB_PATH || defaultDatabase);
mkdirSync(dirname(databasePath), { recursive: true });
const db = new DatabaseSync(databasePath);
db.exec('PRAGMA foreign_keys = ON');

const fields = {
  title: 120,
  employer: 120,
  domain: 80,
  mode: 20,
  location: 120,
  duration: 80,
  description: 2000,
};
const modes = ['Remote', 'Hybrid', 'On-site'];
const columns = Object.keys(fields);
const dbColumns = columns.join(', ');
const values = columns.map(() => '?').join(', ');
const insert = (() => {
  db.exec(`
    CREATE TABLE IF NOT EXISTS internships (
      id TEXT PRIMARY KEY DEFAULT ('INT-' || upper(hex(randomblob(8)))),
      title TEXT NOT NULL,
      employer TEXT NOT NULL,
      domain TEXT NOT NULL,
      mode TEXT NOT NULL CHECK (mode IN ('Remote', 'Hybrid', 'On-site')),
      location TEXT NOT NULL,
      duration TEXT NOT NULL,
      description TEXT NOT NULL,
      createdAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updatedAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) STRICT;

    CREATE TABLE IF NOT EXISTS applications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      internshipId TEXT NOT NULL REFERENCES internships(id) ON DELETE CASCADE,
      name TEXT NOT NULL CHECK (length(name) BETWEEN 2 AND 100),
      email TEXT NOT NULL CHECK (length(email) BETWEEN 3 AND 254),
      portfolioUrl TEXT,
      statement TEXT NOT NULL CHECK (length(statement) BETWEEN 20 AND 1000),
      createdAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (internshipId, email)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS migrations (name TEXT PRIMARY KEY) STRICT;
  `);
  return db.prepare(`INSERT INTO internships (${dbColumns}) VALUES (${values}) RETURNING *`);
})();

db.exec('BEGIN IMMEDIATE');
try {
  const seeded = db.prepare('SELECT name FROM migrations WHERE name = ?').get('initial-seed');
  if (!seeded) {
    const seed = JSON.parse(readFileSync(new URL('./internships.json', import.meta.url), 'utf8'));
    const seedRecord = db.prepare(`INSERT INTO internships (id, ${dbColumns}) VALUES (?, ${values})`);
    for (const role of seed.internships) {
      const { id, title, domain, mode, location, skills, openings } = role;
      const description = `Skills: ${skills.join(', ')}. ${openings} ${openings === 1 ? 'opening' : 'openings'}.`;
      seedRecord.run(id, title, 'Internship Board Demo', domain, mode, location, 'Duration varies', description);
    }
    db.prepare('INSERT INTO migrations VALUES (?)').run('initial-seed');
  }
  db.exec('COMMIT');
} catch (error) {
  db.exec('ROLLBACK');
  throw error;
}

const getRecord = db.prepare('SELECT * FROM internships WHERE id = ?');
const countRecords = db.prepare('SELECT COUNT(*) AS total FROM internships');
const listRecords = db.prepare('SELECT * FROM internships ORDER BY id LIMIT ? OFFSET ?');
const updateRecord = db.prepare(`
  UPDATE internships SET ${columns.map((field) => `${field} = ?`).join(', ')},
    updatedAt = CURRENT_TIMESTAMP
  WHERE id = ? RETURNING *
`);
const deleteRecord = db.prepare('DELETE FROM internships WHERE id = ?');

const app = express();
app.disable('x-powered-by');

app.use(helmet({
  contentSecurityPolicy: { directives: { upgradeInsecureRequests: null } },
  strictTransportSecurity: process.env.NODE_ENV === 'production',
}));
app.use('/api', rateLimit({
  windowMs: 60 * 1000,
  limit: 120,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  handler: (_req, res) => fail(res, 429, 'RATE_LIMIT', 'Too many requests. Try again later.'),
}));
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.get('Sec-Fetch-Site') === 'cross-site') {
    return fail(res, 403, 'CROSS_SITE_REQUEST', 'Use the application from its own origin.');
  }
  next();
});
app.use('/api', express.json({ limit: '32kb' }));

for (const [url, file] of [['/', 'index.html'], ['/app.js', 'app.js'], ['/styles.css', 'styles.css']]) {
  app.get(url, (_req, res) => res.sendFile(fileURLToPath(new URL(file, import.meta.url))));
}

function requireAdmin(req, res, next) {
  const secret = process.env.ADMIN_TOKEN;
  if (!secret) return fail(res, 403, 'ADMIN_DISABLED', 'Internship editing is disabled.');
  const expected = Buffer.from(`Bearer ${secret}`);
  const received = Buffer.from(req.get('Authorization') ?? '');
  if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
    res.set('WWW-Authenticate', 'Bearer');
    return fail(res, 401, 'UNAUTHORIZED', 'A valid administrator bearer token is required.');
  }
  next();
}


function fail(res, status, code, message, details) {
  return res.status(status).json({ status: 'error', error: { code, message, ...(details && { details }) } });
}

function positiveInt(value) {
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function validateRecord(body, partial) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { errors: { body: 'Provide a JSON object.' } };
  }
  const errors = Object.create(null);
  const record = {};
  for (const key of Object.keys(body)) {
    if (!Object.hasOwn(fields, key)) errors[key] = 'Unknown field.';
  }
  for (const field of columns) {
    if (partial && !Object.hasOwn(body, field)) continue;
    const value = typeof body[field] === 'string' ? body[field].trim() : '';
    if (!value || value.length > fields[field]) {
      errors[field] = `Use a string between 1 and ${fields[field]} characters.`;
    } else if (field === 'mode' && !modes.includes(value)) {
      errors[field] = `Choose one of ${modes.join(', ')}.`;
    } else {
      record[field] = value;
    }
  }
  if (partial && Object.keys(body).length === 0) errors.body = 'Provide at least one field.';
  return { record, errors };
}

function requireRecord(req, res, next) {
  const id = req.params.id;
    if (!/^INT-[A-Z0-9]{3,16}$/.test(id)) {
    return fail(res, 400, 'INVALID_ID', 'Use an internship ID such as INT-101.');
  }
  const record = getRecord.get(id);
  if (!record) return fail(res, 404, 'NOT_FOUND', 'Internship not found.');
  req.internship = record;
  next();
}

function writeRecord(req, res) {
  if (!req.is('application/json')) {
    return fail(res, 415, 'UNSUPPORTED_MEDIA_TYPE', 'Use Content-Type: application/json.');
  }
  const previous = req.internship;
  const { record, errors } = validateRecord(req.body, req.method === 'PATCH');
  if (Object.keys(errors).length) {
    return fail(res, 400, 'VALIDATION_ERROR', 'Check the supplied internship fields.', errors);
  }
  const changes = columns.map((field) => record[field] ?? previous?.[field]);
  if (previous) return res.json({ status: 'success', data: updateRecord.get(...changes, previous.id) });
  const data = insert.get(...changes);
  return res.location(`/api/internships/${data.id}`).status(201).json({ status: 'success', data });
}


const submitApplication = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  handler: (_req, res) => fail(res, 429, 'APPLICATION_RATE_LIMIT', 'Too many attempts. Try again later.'),
});

const insertApplication = db.prepare(`
  INSERT INTO applications (internshipId, name, email, statement, portfolioUrl) VALUES (?, ?, ?, ?, ?)
  ON CONFLICT (internshipId, email) DO NOTHING
`);
app.post('/api/internships/:id/applications', submitApplication, requireRecord, (req, res) => {
  if (!req.is('application/json')) {
    return fail(res, 415, 'UNSUPPORTED_MEDIA_TYPE', 'Use Content-Type: application/json.');
  }
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return fail(res, 400, 'VALIDATION_ERROR', 'Provide an application as a JSON object.');
  }
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const statement = typeof body.statement === 'string' ? body.statement.trim() : '';
  const portfolioUrl = body.portfolioUrl === undefined ? '' : body.portfolioUrl;
  const url = typeof portfolioUrl === 'string' && portfolioUrl.length <= 2048
    ? URL.parse(portfolioUrl)
    : null;
  const details = {};
  if (portfolioUrl !== '' && (!url || url.protocol !== 'https:' || url.username || url.password)) {
    details.portfolioUrl = 'Enter a complete HTTPS portfolio URL without credentials.';
  }
  if (name.length < 2 || name.length > 100) details.name = 'Enter a name between 2 and 100 characters.';
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) details.email = 'Enter a valid email address.';
  if (statement.length < 20 || statement.length > 1000) {
    details.statement = 'Enter a statement between 20 and 1,000 characters.';
  }
  if (Object.keys(body).some((field) => !['name', 'email', 'statement', 'portfolioUrl'].includes(field))) {
    details.body = 'Use only name, email, statement, and portfolioUrl.';
  }
  if (Object.keys(details).length) {
    return fail(res, 400, 'VALIDATION_ERROR', Object.values(details).join(' '), details);
  }
  const result = insertApplication.run(req.internship.id, name, email, statement, url?.href ?? null);
  if (!result.changes) return fail(res, 409, 'DUPLICATE_APPLICATION', 'This application has already been submitted.');

  return res.status(202).json({ status: 'success', data: { received: true } });
});

app.get('/api/internships', (req, res) => {
  const page = positiveInt(req.query.page ?? '1');
  const limit = positiveInt(req.query.limit ?? '10');
  if (!page || !limit || limit > 100 || !Number.isSafeInteger((page - 1) * limit)) {
    return fail(res, 400, 'INVALID_PAGINATION', 'Use a positive page and a limit between 1 and 100.');
  }
  const { total } = countRecords.get();
  res.json({ status: 'success', data: listRecords.all(limit, (page - 1) * limit), pagination: {
    page, limit, total, totalPages: Math.ceil(total / limit),
  } });
});
app.post('/api/internships', requireAdmin, writeRecord);
app.route('/api/internships/:id')
  .all(requireRecord)
  .get((req, res) => res.json({ status: 'success', data: req.internship }))
  .put(requireAdmin, writeRecord)
  .patch(requireAdmin, writeRecord)
  .delete(requireAdmin, (req, res) => {
    deleteRecord.run(req.internship.id);
    res.status(204).end();
  });

app.use((_req, res) => fail(res, 404, 'NOT_FOUND', 'Endpoint not found.'));
app.use((error, _req, res, next) => {
  if (res.headersSent) return next(error);
  if (error.type === 'entity.parse.failed') return fail(res, 400, 'INVALID_JSON', 'Send valid JSON.');
  if (error.type === 'entity.too.large') return fail(res, 413, 'BODY_TOO_LARGE', 'Use a body under 32 KB.');
  if (error.status === 415) return fail(res, 415, 'UNSUPPORTED_MEDIA_TYPE', 'Use supported JSON encoding.');
  if (error instanceof URIError) return fail(res, 400, 'INVALID_URL', 'Use a valid request URL.');
  console.error('Unexpected API request failure.');
  return fail(res, 500, 'INTERNAL_ERROR', 'The request could not be completed.');
});

const port = Number(process.env.PORT ?? 3000);
const server = app.listen(port, process.env.HOST || '127.0.0.1', () => {
  console.log(`Internship API listening on port ${server.address().port}`);
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => server.close(() => db.close()));
}
