# Kandid — Tinder for Jobs 🃏💼

Swipe right on a job → it joins a **shared VM queue** (not everyone gets a VM; all users share the worker) → the VM **tailors** your application to that job and submits it on the company's own career page / ATS. We skip the big job boards (no LinkedIn/Indeed automation — that gets accounts banned) and apply via Greenhouse / Lever / Ashby / company sites, where applications actually get read.

## Stack (exactly as specified)

- **apps/mobile** — React Native + Expo. Tabs: **Discover** (swipe deck) · **Agent** (shared VM status, your queued/tailored applications with logs, anonymised agent activity) · **Matches** · **Profile** (LinkedIn-style page, below)
- **apps/api** — Express + TypeScript (REST + Better Auth handler)
- **apps/worker-py** — the shared VM worker (Python): claims queued applications with `FOR UPDATE SKIP LOCKED`, tailors, applies with **Browser Use** (browser-use.com) driving real Chrome
- **apps/worker** — Node/TypeScript simulate-only dev twin of the worker (same queue semantics; run one or the other, not both)
- **packages/db** — Neon Postgres + Drizzle ORM schema/client
- **packages/shared** — shared types + zod schemas
- **Better Auth** — email/password, `@better-auth/expo` plugin + bearer, session cookie in SecureStore

## Setup (you add env later)

1. **Neon**: create a project at neon.tech → copy the pooled connection string.
2. **Env**: copy each `.env.example` to `.env` and fill in:
   - `apps/api/.env` and `apps/worker/.env` and `packages/db/.env`: `DATABASE_URL` (Neon), `BETTER_AUTH_SECRET` (`openssl rand -base64 32`), `BETTER_AUTH_URL=http://localhost:4000`
   - `apps/mobile/.env`: `EXPO_PUBLIC_API_URL=http://<your-LAN-IP>:4000` (real phone) or `http://localhost:4000` (simulator)
3. **Install + DB**:
   ```sh
   npm install
   npm run db:push    # creates tables in Neon (auth + jobs/swipes/applications/…)
   npm run db:seed    # 18 seed jobs
   ```
4. **Run** (three terminals):
   ```sh
   npm run dev:api      # Express on :4000 — /health works even before env is set
   npm run dev:mobile   # Expo — scan QR with Expo Go
   # shared VM worker (Browser Use harness, simulate by default):
   cd apps/worker-py && python3 -m venv .venv && source .venv/bin/activate
   pip install -r requirements.txt && python main.py
   ```
   No backend yet? The app has a **demo deck** ("Just look around") so you can feel the swipe UX first.

## How the shared queue works

1. Right-swipe / super-like → `POST /swipes` inserts an `applications` row (`queued`; super = priority 1).
2. The worker (one small VPS, e.g. Contabo 8GB ~€5.50/mo or Hetzner CX23 — skip the big clouds) polls Neon, claims the next row across **all users** atomically, heartbeats into `worker_heartbeats` (worker liveness).
3. **Tailoring** (`apps/worker/src/tailor.ts`, mirrored in worker-py): keyword match vs your profile skills, tailored cover note that cites your most relevant project / current role from the Profile page, match score. The Browser Use task also receives your experience/projects/education/certifications so form answers stay truthful. Heuristic for now, no AI key needed — swap in an LLM call later, same return shape.
4. **Applying** (`apps/worker-py/main.py`): **Browser Use** agent with a guardrailed task prompt (truthful fields only, stop on unanswerable screening questions, submit once, report confirmation/blocker). Modes: `APPLY_MODE=simulate` (default — submits nothing, no keys), `live-local` (open-source `browser-use==1.0.4` library, MIT, local Chromium on the shared VM, your own LLM key: `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` / `GOOGLE_API_KEY`), `live-cloud` (Browser Use Cloud via `BROWSER_USE_API_KEY`, ~$0.06/browser-hour). Chosen: Python library on our own VM — free harness, bring-your-own cheap model, cloud is one env flip when volume grows. Before live: rate limits + human review for a user's first applications, explicit consent, respect each site's ToS.
5. Submitted → a Match appears in the app. Queue position is global ("You're #7 in the shared queue") — premium = priority/skip later.

## Deploying the worker on a small VPS

```sh
# On Contabo/Hetzner Ubuntu:
git clone <your-repo> && cd kandid && npm install
cp apps/worker/.env.example apps/worker/.env   # fill DATABASE_URL
npm run build --workspace=@swipe-jobs/worker  # or run with tsx via npm run start -w @swipe-jobs/worker
# keep it alive: pm2 start "npm run start -w @swipe-jobs/worker" --name kandid-worker
```

## Profile page + resume / LinkedIn import

**New account onboarding:** accounts without saved resume text must upload a PDF, DOCX, or TXT resume (up to 6 MB) before continuing. `POST /profile/onboard-resume` extracts text, sends it to OpenRouter for JSON extraction, validates it with `profileBody`, and saves it to the authenticated profile. Set `OPENROUTER_API_KEY` on the API server; `OPENROUTER_RESUME_MODEL` optionally overrides `openrouter/free`. The Resume tab lets users review and edit the saved fields. The hosted Cloudflare `kandid-api` Worker must implement this route before uploads work with the current mobile API URL.

The Profile tab is a LinkedIn-style page the user owns: headline, summary, location, skills, **Projects, Experience, Education, Certifications** (add / edit / delete each entry in-app), links (GitHub / LinkedIn / portfolio / resume), and job preferences. Sections are JSONB columns on `profiles` (`summary`, `location`, `projects`, `experience`, `education`, `certifications` — added after first release, so re-run `npm run db:push` once after pulling; existing rows default to empty). Saved via `GET/PUT /profile` when signed in; demo mode keeps a sample profile in local state.

**Scan resume** — upload a PDF / DOCX / TXT (≤6 MB, `expo-document-picker`; API extracts text with `pdf-parse` / `mammoth`) or paste resume text. `POST /profile/import-resume` (text) and `POST /profile/import-resume-file` (base64 file) run a heuristic section parser (`packages/shared/src/resume-parser.ts`, no AI key needed, LLM-pluggable later) and return structured sections. Nothing is saved by the scan itself: the app shows a review preview, then **Merge** (dedupe by title/role/school/name) or **Replace sections**, and the user can edit anything the scan got wrong. The same parser runs on-device as the demo/offline fallback. Scanned-image PDFs with no text layer return a clear error asking for pasted text.

**LinkedIn import — honest limitation:** we do **not** scrape LinkedIn. Their ToS prohibits it, they actively block it, and we never ask for LinkedIn credentials. `POST /profile/import-linkedin` validates + stores the profile URL and returns instructions. The supported import path uses data the user exports themselves: LinkedIn → profile → **More → Save to PDF**, then upload that PDF (or paste its text) into Scan resume — the parser understands LinkedIn's export format (Summary / Experience / Education / Licenses & Certifications / Skills / Projects), so the profile fills in the same way.


## Docker + BullMQ + optional Gmail OTP (Composio)

**Architecture:** swipe → API writes the `applications` row (Postgres = source of truth) → enqueues a **BullMQ** job (`REDIS_URL`, local Redis or Upstash `rediss://`) and mirrors it to a Redis sorted set the Python worker pops (BullMQ's own format is Node/Lua-only, so the mirror is the honest cross-language bridge; payload JSON is identical, super-likes jump the queue, `PER_USER_CONCURRENCY=2` caps how many applications one user can have in flight so scaling workers stays fair). No `REDIS_URL` → worker DB-polls, everything still works. Queue position/counts come from BullMQ when available, DB otherwise.

**Gmail OTP is OPTIONAL — opt-in only, never a signup gate.** Profile tab → "Connect Gmail for OTPs" (Composio hosted OAuth, `COMPOSIO_API_KEY` on the server) lets the worker fetch email OTPs itself during applications. Without it, when a site asks for a code the application pauses (`awaiting_otp`), the Agent tab prompts the user to type it, and the worker continues. Codes are never logged or stored in Postgres; manual codes transit Redis with a 2-minute TTL and are deleted on read. Setup: create a Composio project + Gmail auth config at app.composio.dev, put the key in `.env`. (Gmail read is a sensitive Google scope — Composio's managed OAuth covers early stage; own OAuth app + verification before scale.)

**Run it all with Docker** (API + worker + Redis; Neon stays hosted):
```sh
cp .env.example .env        # fill DATABASE_URL, BETTER_AUTH_SECRET, …
npm run db:push             # once, creates/updates tables (new: awaiting_otp, Gmail fields)
docker compose up --build   # worker simulate mode by default — no keys, submits nothing
docker compose up --scale worker=3   # more applying workers as users grow
```

**Cloudflare daily scraper:** `deploy/cloudflare/` runs a scheduled Worker that syncs public Greenhouse and Ashby feeds daily into Neon. Set the `DATABASE_URL` Worker secret to enable writes. The Python worker above remains the application processor for queued applications; Cloudflare's daily Worker handles job ingestion.

## Daily job ingestion

Both the Python worker and Cloudflare's scheduled Worker sync all published roles from a starter set of product and
service companies. The Python worker syncs at startup and every 24 hours. The Cloudflare Worker runs daily at 03:17 UTC. The sources use public
Greenhouse and Ashby feeds; they include engineering and non-engineering roles.
New postings are upserted into `jobs`, and postings removed from a successfully
read board are marked inactive. A feed outage leaves that board's previous
listings intact. Static seed rows are hidden after the first successful live
feed. Add or remove boards in `apps/worker-py/ingest_jobs.py`, or
change the interval with `JOB_INGEST_INTERVAL_HOURS` (default 24). Run a
one-off sync with `python apps/worker-py/ingest_jobs.py` after configuring
`DATABASE_URL`.

## Verified / not verified

- Typechecked: shared, db, api, worker, mobile (`npm run typecheck`). Expo export bundles iOS + Android. Resume parser checked against sample resume + LinkedIn-export text; PDF text extraction checked with a generated resume PDF.
- API boots without env (health + clear 503s) — add env to go live.
- Docker/BullMQ/Composio: typecheck + Expo export pass; worker unit tests (`apps/worker-py/test_otp_queue.py`, fakeredis) cover OTP extraction, super-like priority, manual-OTP read-and-delete; API boots without env. No Docker daemon in the build env, so images are statically validated only — first `docker compose up --build` is the real test. Composio calls not yet exercised against a live account (no key in dev); parsing is tolerant of response variants.
- Not yet run against a real Neon DB or on a device — that's your first run after adding env. Send any red errors back.
