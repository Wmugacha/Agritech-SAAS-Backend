[![CI](https://github.com/Wmugacha/Agritech-SAAS-Backend/actions/workflows/ci.yml/badge.svg)](https://github.com/Wmugacha/Agritech-SAAS-Backend/actions/workflows/ci.yml)

# Agritech SaaS Backend API

A multi-tenant SaaS backend for agricultural cooperatives and agronomists. Organizations manage farms, fields, crop seasons and field activities, and submit soil spectra to get **Soil Organic Matter (SOM)** predictions from a machine-learning model that runs in background workers. Plans and billing run on Stripe, and each plan has a monthly prediction quota.

Built with Python 3.12, Django 4.2, Django REST Framework, Celery, Redis, PostgreSQL and scikit-learn. It runs in Docker behind Caddy with automatic HTTPS.

**Live API docs (Swagger UI):** [agritech.wilfredmugacha.com/api/docs](https://agritech.wilfredmugacha.com/api/docs/)

---

## Highlights

- **Multi-tenant by design.** Every query is scoped to the caller's organization. Foreign keys in request bodies are validated against that organization too. Another tenant's records return `404`, exactly like ids that don't exist.
- **Async ML inference.** Uploads are validated and resampled in the API, then a Celery worker runs the PLS regression model and stores the result.
- **Quota enforcement that holds under concurrency.** The monthly quota check locks the organization's subscription row (`SELECT ... FOR UPDATE`), so two simultaneous requests can't both take the last prediction.
- **Stripe billing with verified, idempotent webhooks.** Each Stripe event is processed once, in the same transaction as its effect.
- **Production basics.** `/healthz` checks the database and Redis, logs are structured JSON, and Sentry catches errors in both web and worker.
- **Tested.** 119 pytest tests (91% coverage) run in GitHub Actions against real Postgres 16 and Redis 7, together with ruff and a missing-migrations check.
- **Load tested.** k6 at 200 concurrent users against 200,000 prediction jobs on Google Cloud. Rewriting the dashboard as one query instead of four cut its p95 latency by 20% and raised throughput by 25%, with 0% errors. [Results](#performance-and-load-testing).

---

## Architecture

```text
                      Client (Swagger UI, scripts, frontend)
                                      │  HTTPS, Bearer JWT
                                      ▼
                     ┌────────────── GCP VPS ─────────────────┐
                     │  Caddy (TLS via Let's Encrypt)         │
                     │      │                                 │
                     │      ▼                                 │
                     │  Django + DRF (gunicorn)               │
                     │      │ validate, resample, quota check │
                     │      │ enqueue job id after commit     │
                     │      ▼                                 │
                     │  Redis (Celery broker)                 │
                     │      │                                 │
                     │      ▼                                 │
                     │  Celery worker: PLSR model → SOM       │
                     └──────┼─────────────────────────────────┘
                            ▼
                 PostgreSQL (Supabase, managed)
```

- The API saves the job and its standardized spectra in PostgreSQL. It queues only the job id, and only after the transaction commits, so a worker can never pick up a job that isn't saved yet.
- The worker loads the model once at startup, runs inference and writes the result back to the job.

---

## Features

### Organizations, roles and tenant isolation

- **Self-service onboarding.** `POST /api/accounts/register/` creates a user. `POST /api/organizations/create/` creates their organization, makes them `OWNER` and attaches a `FREE` subscription. Each user belongs to one organization.
- **Roles:** `OWNER`, `ORG_ADMIN`, `AGRONOMIST` and `VIEWER`.
  - Reads need any role.
  - Creates and updates need `AGRONOMIST` or above.
  - Deletes need an admin.
  - Viewers see only the farms they own.
- **Isolation:**
  - Every viewset filters by the caller's organization.
  - Every foreign key in a request body (farm, field, season, owner) is checked against that organization on create and update.
  - Tests in `farms/`, `predictions/` and `samples/` cover it.
  - JWT authentication runs inside DRF, after Django middleware, so the views resolve the organization themselves rather than relying on `OrganizationMiddleware`.

### Soil spectroscopy predictions

- **Input:**
  - A JSON array of absorbance values (one sample), or
  - A CSV upload with one row per sample. A wavelength header row and a `SOM` column are both optional; the `SOM` column is dropped.
- **Resampling.** Spectrometers output different numbers of wavelengths. The API resamples every sample to the **2,380 features** the model expects (3999.053 to 600.0723 cm⁻¹), using linear interpolation (`scipy.interpolate.interp1d`).
- **Batches:**
  - A CSV upload is one job.
  - The worker predicts all its rows in one vectorized model call.
  - It stores one SOM value per row, as a list.
- **Reliability:**
  - Database errors in the worker are retried 3 times with exponential backoff.
  - Tasks have soft and hard time limits.
  - A job that fails is marked `FAILED` with an error message and `is_billable=False`, so it doesn't count against the quota.
- **Model versioning:** every job records the `ML_MODEL_VERSION` that produced it.
- **Listing:** prediction history is paginated, and the large `spectra` column is deferred in list views.
- **Dashboard:** `GET /api/predict/analytics/dashboard/` returns total and this-month job counts, average SOM and job counts by status.

### Farms, fields and crop seasons

- Farms, then fields (with crop type, area and coordinates), then crop seasons (planting date, expected harvest, target and actual yield), then activities (fertilizer, soil tests, weeding, harvesting, with cost).
- Full CRUD on each level, with role checks and tenant isolation.

### Subscriptions and billing (Stripe)

- **Plans:** `FREE` allows 10 predictions per calendar month, `PRO` allows 1,000. Only billable jobs count, so failed jobs are refunded.
- **Checkout:** `POST /api/subscriptions/checkout-session/` returns a Stripe Checkout URL for the PRO plan.
- **Webhooks:**
  - `POST /api/subscriptions/webhook/` verifies Stripe's signature.
  - It handles `checkout.session.completed`, `customer.subscription.updated` and `customer.subscription.deleted`.
  - It stores each event id, so a retried event isn't applied twice.

### Observability

- **`/healthz`** checks PostgreSQL and Redis. It returns `200` with per-check results, or `503` if either check fails. Docker uses it as the container healthcheck.
- **Structured JSON logs** (`LOG_FORMAT=json`) from both web and worker.
- **Sentry** for web and worker errors, enabled when `SENTRY_DSN` is set and never during tests.

---

## API overview

Full, interactive reference: [`/api/docs/`](https://agritech.wilfredmugacha.com/api/docs/) (OpenAPI schema at `/api/schema/`).

| Area | Method | Endpoint | Description |
| :-- | :-- | :-- | :-- |
| **Auth** | `POST` | `/api/accounts/register/` | Register; returns the user and JWT tokens |
| | `POST` | `/api/auth/login/` | Get access and refresh tokens |
| | `POST` | `/api/auth/refresh/` | Refresh the access token |
| | `GET` | `/api/accounts/me/` | Current user |
| **Organizations** | `POST` | `/api/organizations/create/` | Create your organization (you become `OWNER`, plan `FREE`) |
| | `GET` | `/api/organizations/organization/` | Your organization |
| **Agronomy** | CRUD | `/api/agronomy/farms/` | Farms (with their fields nested) |
| | CRUD | `/api/agronomy/fields/` | Field plots |
| | CRUD | `/api/agronomy/seasons/` | Crop seasons |
| | CRUD | `/api/agronomy/activities/` | Farm activities and costs |
| **Soil samples** | CRUD | `/api/samples/soil-samples/` | pH, NPK and location of lab soil samples |
| **Predictions** | `POST` | `/api/predict/` | Submit JSON spectra or a CSV file; returns a `PENDING` job |
| | `GET` | `/api/predict/` | Paginated job history |
| | `GET` | `/api/predict/{id}/` | One job's status and results |
| | `GET` | `/api/predict/analytics/dashboard/` | Organization statistics |
| **Subscriptions** | `GET` | `/api/subscriptions/me/` | Current plan, status and limits |
| | `POST` | `/api/subscriptions/checkout-session/` | Start a Stripe Checkout for PRO |
| | `POST` | `/api/subscriptions/webhook/` | Stripe webhook receiver |
| **Ops** | `GET` | `/healthz` | Database and Redis health |

CRUD = `GET` (list and detail), `POST`, `PUT`/`PATCH` and `DELETE`, subject to the role rules above.

---

## Tech stack

- **API:** Python 3.12, Django 4.2, Django REST Framework, SimpleJWT, drf-spectacular (OpenAPI 3)
- **ML and data:** scikit-learn 1.3 (`PLSRegression`), NumPy, pandas, SciPy, joblib
- **Async:** Celery 5.5 with Redis 7
- **Database:** PostgreSQL 16 (Supabase in production, via `dj-database-url`)
- **Billing:** Stripe Checkout and webhooks
- **Ops:** Docker Compose, gunicorn, Caddy, WhiteNoise, Sentry, structured JSON logging
- **Quality:** pytest, pytest-django, model_bakery, coverage, ruff, GitHub Actions

---

## Testing and CI

```bash
cd backend/core_saas
pip install -r requirements.txt -r requirements-dev.txt
pytest --cov=. --cov-report=term-missing
```

The tests need PostgreSQL and Redis (set `DATABASE_URL` and `CELERY_BROKER_URL`). Celery calls and the ML model are mocked, so no worker or `soil_model.pkl` is needed.

What the suite covers:
- Authentication and JWT.
- Tenant isolation and the role rules.
- The farm, field, season and activity endpoints.
- Spectra validation, resampling and CSV parsing.
- The Celery task: success, batches, retries, time limits and refunds.
- The dashboard.
- Quota limits, including concurrent submissions at the limit.
- Stripe checkout, and signed webhooks. The tests sign payloads the way Stripe does, so the real signature check runs.
- Health checks and logging.

On every push and pull request, [GitHub Actions](.github/workflows/ci.yml) starts Postgres 16 and Redis 7 and runs:
1. `ruff check .`
2. `python manage.py makemigrations --check --dry-run`
3. `pytest --cov`

---

## Running locally (Docker)

**Prerequisites:** Docker with Compose, a PostgreSQL database (local or Supabase), and optionally a Stripe test account.

```bash
git clone https://github.com/Wmugacha/Agritech-SAAS-Backend.git
cd Agritech-SAAS-Backend
cp .env.example .env               # then fill it in, see below
docker network create portfolio-network   # once; the compose file expects it
docker compose up --build
```

Minimum `.env` for local development:

```env
DJANGO_SECRET_KEY=change-me
DJANGO_DEBUG=1
ALLOWED_HOSTS=localhost,127.0.0.1
DATABASE_URL=postgresql://postgres:password@host:5432/postgres

CELERY_BROKER_URL=redis://redis:6379/0
CELERY_RESULT_BACKEND=redis://redis:6379/0

LOG_FORMAT=text          # readable logs locally; json in production
SENTRY_DSN=              # empty = Sentry off

# Optional: billing
STRIPE_PUBLIC_KEY=pk_test_...
STRIPE_SECRET_KEY=sk_test_...
STRIPE_WEBHOOK_SECRET=whsec_...
STRIPE_PRO_PRICE_ID=price_...
```

Compose starts:
- **web** (gunicorn) at [http://localhost:8001/api/docs/](http://localhost:8001/api/docs/)
- **worker** (Celery)
- **redis**
- **stripe-cli**, which forwards Stripe test events to the webhook

Then:

```bash
docker compose exec web python backend/core_saas/manage.py migrate
docker compose exec web python backend/core_saas/manage.py createsuperuser
# optional: synthetic data (users, organizations, farms, fields, seasons, samples, jobs)
docker compose exec web python backend/core_saas/manage.py populate_db --users 500
# optional: send a test webhook through stripe-cli
docker compose exec stripe-cli stripe trigger checkout.session.completed
```

**The ML model isn't in the repository** (`soil_model.pkl` is gitignored). To run real predictions, train it with `train_model.py` (see below) and put it at `backend/core_saas/predictions/ml_models/soil_model.pkl`, or set `ML_MODEL_PATH`. Without it, the API still accepts jobs, but the worker marks them `FAILED` with "model not loaded", and they don't count toward the quota.

---

## ML model

- **`train_model.py`:**
  - Trains a 10-component PLS regression on a mid-infrared soil dataset (`soil_data.xlsx`, not included in the repository): the first column is lab-measured SOM and the rest are absorbance values.
  - It uses a 70/30 train/test split and saves `soil_model.pkl`.
  - Train with scikit-learn 1.3.2, the version the API pins, so the pickle loads in the containers.
- **`test_model.py`:**
  - Compares the API's predictions with the lab values.
  - Prints R² and RMSE and draws the chart below.

![Actual vs predicted SOM](accuracy_chart.png)

---

## Performance and load testing

I load-tested the API with [k6](loadtest/) on Google Cloud in December 2026. The raw summaries, query plans and Postgres statistics are in [`loadtest/results/`](loadtest/results/).

**Setup**
- **App VM:** e2-standard-4 (4 vCPU, 16 GB) running the whole stack in Docker Compose: gunicorn (4 workers × 2 threads), a Celery worker, Postgres 16 and Redis 7.
- **Load generator:** k6 on a separate e2-small in the same zone, over the internal network.
- **Data:** 10 PRO organizations with 20,000 prediction jobs each (200,000 jobs, about a year of history for a large cooperative), plus 2,000 background users.
- **Load:** each API scenario ramps from 10 to 200 virtual users over 3.5 minutes and holds 200 for a minute, with 0.5–1.5 s of think time between requests.

### Dashboard: one query instead of four

`pg_stat_statements` showed the dashboard was the biggest consumer of database time: **56%**, spread over four separate aggregate queries that each read all of the organization's jobs. I rewrote it as a single aggregate that fills every counter in one pass (`COUNT(*) FILTER (WHERE ...)`), with a test that pins the endpoint to one jobs query.

| Dashboard, 200 virtual users | Before | After | Change |
| --- | --- | --- | --- |
| p50 latency | 5,542 ms | 4,061 ms | −27% |
| p95 latency | 12,346 ms | 9,885 ms | −20% |
| Throughput | 14.2 req/s | 17.8 req/s | +25% |
| Errors | 0% | 0% | |
| Database time per request (`EXPLAIN ANALYZE`, 20,000 jobs) | ~44 ms, 4 queries | ~22 ms, 1 query | about half |

The prediction list and farm CRUD scenarios use code that didn't change, and they moved by 5–7% between the two runs (list p95 8.1 s → 8.6 s, CRUD p95 7.1 s → 7.6 s). That's the run-to-run noise, and the dashboard gain is well outside it.

### What limits the API at 200 users

With 20 virtual users the dashboard answers in **135 ms** (p50). At 200, every endpoint takes several seconds, yet the app VM is mostly idle: gunicorn used 40–65% and Postgres 25–70% of the 400% CPU available, memory stayed around 150 MB per container, and individual queries take 2–20 ms. Requests are waiting rather than computing: 200 users share 8 gunicorn request slots, and a slot is held much longer than its CPU and query time explain. Finding that wait is the next step (see below).

### Celery worker throughput

Jobs were queued directly, then timed until every one finished.

| Job type | 1 worker process | 4 worker processes |
| --- | --- | --- |
| Single sample | 1,025 jobs/min | 1,046 jobs/min |
| CSV batch, 100 samples per job | 61 jobs/min (≈6,100 samples/min) | 69 jobs/min (≈6,900 samples/min) |

A single-sample job finishes in about 50 ms. Batching is about 6× more efficient per sample, because the model scores all rows of a CSV in one vectorized call. Adding worker processes barely helps either job type, so more processes aren't the next lever.

On the API side, submitting a single sample takes **284 ms** (p50). Uploading a 100-sample CSV takes **3.8 s**, because the API parses and resamples the file before queueing it.

---

## Deployment

The live demo runs on a **GCP VPS**.

- **[`docker-compose.prod.yml`](docker-compose.prod.yml):**
  - 1 gunicorn worker with 2 threads, and Celery with `--concurrency=1`, to fit in memory.
  - Code baked into the image; `restart: unless-stopped`; log rotation; a healthcheck on `/healthz`.
  - The app port is bound to `127.0.0.1`, so the only way in from outside is through Caddy.
- **[Caddy](backend/infra/caddy/)** terminates TLS with automatic Let's Encrypt certificates for `agritech.wilfredmugacha.com` and redirects HTTP to HTTPS. Django trusts `X-Forwarded-Proto` only because the app port isn't public.
- **PostgreSQL** is Supabase, through the session pooler (IPv4).
- **The trained model** is copied to the server and mounted read-only, so it isn't in git or the image. Swapping models means replacing the file and bumping `ML_MODEL_VERSION`; no rebuild.
- **Webhooks:** Stripe sends them to a Dashboard webhook endpoint on the HTTPS domain.
- **Memory:** a 2 GB swap file gives headroom for startup spikes.

```bash
docker compose -f docker-compose.prod.yml up -d --build
```

A scheduled GitHub Action ([`keep_alive.yml`](.github/workflows/keep_alive.yml)) runs a query against the Supabase database every day, so the free-tier project isn't paused for inactivity.

---

## Known limitations and next steps

- **Dashboard average SOM covers single-sample jobs only.** Batch (CSV) jobs store a list of values per job and aren't included in the average yet.
- **The farm list has an N+1 query:** one query per farm for its nested fields. `prefetch_related("fields")` would fix it.
- **The prediction list sorts all of an organization's jobs to show one page.** A composite index on `(organization_id, created_at)` would make page 1 read only 20 rows.
- **Latency at 200 concurrent users is waiting, not CPU** (see [load testing](#performance-and-load-testing)). Next: profile one request under load, reuse database connections (`CONN_MAX_AGE`; Django currently opens one per request), and tune the gunicorn worker count.
- **CSV uploads are resampled inside the request** (about 3.8 s for 100 samples). Moving that step into the Celery task would let the upload return immediately.

---

## Author

**Wilfred Mugacha**, backend engineer. [GitHub](https://github.com/Wmugacha) · [LinkedIn](https://www.linkedin.com/in/wilfredmugacha)
