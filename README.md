# Secure Internship Application Integration

The responsive Internship Board loads listings from the Express API and submits applications from the same origin. SQLite stores listings and applications. A fresh database starts with five fictional internship listings with the original EdVyro integration fixture IDs.

## Run locally

Requires Node.js 24 or newer.

```sh
npm ci
npm start
npm test
```

Open [the local internship board](http://127.0.0.1:3000/). Use fictional details when trying the form. The site shows loading, retry, empty, validation, submission, and confirmation states. Search, domain, and work-mode filters work across the loaded listings.

## API

| Request | Purpose |
| --- | --- |
| `GET /api/internships?page=1&limit=10` | List internships and pagination metadata |
| `GET /api/internships/:id` | Get an internship |
| `POST /api/internships/:id/applications` | Submit an application as JSON |
| `POST /api/internships` | Create an internship with administrator authorization |
| `PUT /api/internships/:id` | Replace an internship with administrator authorization |
| `PATCH /api/internships/:id` | Update an internship with administrator authorization |
| `DELETE /api/internships/:id` | Delete an internship and its applications with administrator authorization |

The application body contains `name` (2–100 characters), `email` (a valid email address, up to 254 characters), and `statement` (20–1,000 characters). An optional `portfolioUrl` must be an HTTPS URL without credentials. The server trims input and normalizes email to lowercase. A valid submission returns HTTP 202 with `{"status":"success","data":{"received":true}}`. Repeat submissions for the same internship and email return HTTP 409 and keep a single record.

```json
{
  "name": "Taylor Example",
  "email": "taylor@example.test",
  "statement": "I want to learn how product teams build accessible interfaces."
}
```

Errors use `{"status":"error","error":{"code":"…","message":"…","details":{}}}`, with field details when validation fails. Common statuses include 400 for invalid input, 403 for rejected writes, 404 for missing internships, 415 for unsupported content types, and 429 for rate limits.

## Security and configuration

- The browser and server validate submissions. Bound SQL parameters keep field values separate from SQL statements.
- Helmet sets a same-origin content security policy and related security headers. The server rejects cross-site browser writes and serves only the three frontend assets.
- Rate limits allow 120 API requests per minute and five application attempts per 15 minutes per IP. Counters live in the running process.
- Applications have no public read endpoint, and acknowledgments contain no applicant data.
- Internship editing is disabled unless `ADMIN_TOKEN` is set. Enabled editing requires `Authorization: Bearer <token>`.
- The default address is `127.0.0.1:3000`. Set `HOST` and `PORT` to change it. Set `DB_PATH` to use a specific SQLite file. The default is `data/internships.sqlite`.

The integration tests start real HTTP servers with temporary SQLite databases and check same-origin asset delivery, pagination, validation, persisted records, duplicate submissions, protected writes, and rate limits.


## Two-minute walkthrough

1. Run `npm ci` and `npm start` to initialize the schema and import the supplied records. To use a fresh database in PowerShell, set `$env:DB_PATH = "data/walkthrough.sqlite"` before starting.
2. Open the board and search for **SQL**. Filter by **Hybrid**, then clear the filters to view all five records.
3. Use Tab to reach an **Apply** button and press Enter. Try a blank submission, then enter a fictional name, an email ending in `@example.test`, and a short statement of at least 20 characters. Leave the optional URL blank or use `https://example.test`.
4. Submit to see the confirmation. Repeat the same application to see the duplicate rejection. Use Escape to close the dialog and return focus to the original Apply button.
5. Run `npm test` to verify the acceptance, rejection, and rate-limit cases.

The seed fixture comes from the [EdVyro integration test records](https://edvyro.in/datasets/source-materials/internship-records-sample.json). The repository contains the runnable Node.js service and frontend.

## Verification

All three HTTP integration tests passed under Node.js 24. A separate Edge browser check at 360 px verified the loading and failure states, retry, search, work-mode filtering, no horizontal scrolling, keyboard dialog opening and focus restoration, client-side validation, and successful submission to SQLite.

<img src="mobile-application.png" width="360" alt="Application dialog on a 360-pixel screen with labeled name, email, statement, and portfolio inputs">
