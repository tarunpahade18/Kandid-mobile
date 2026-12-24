# worker-py — shared VM worker (Browser Use harness)

Production applying worker. One instance on a small VPS serves **all users**:
claims the next queued application from Neon (`FOR UPDATE SKIP LOCKED`,
super-likes first), tailors it, then applies with **Browser Use**
(browser-use.com) driving a real Chrome on the company's career page / ATS
(Greenhouse, Lever, Ashby) — no big job boards.

Why Python + local library (chosen over Node + Cloud SDK): the open-source
`browser-use` library is MIT/free, runs on the same shared VM we already pay
~€5.50/mo for, and lets us bring our own cheap model key. Cloud mode is still
one env flip away when queue volume outgrows one VM.

The worker also refreshes Kandid's shared job catalog at startup and every
24 hours (`JOB_INGEST_INTERVAL_HOURS` changes the interval). It reads all
published roles across departments from configured public Greenhouse and
Ashby employer boards. Jobs are upserted by stable source ID; roles no longer
on a successfully fetched board are marked inactive. A failed feed leaves its
last known listings available. Run a one-off sync with `python ingest_jobs.py`.
Add or remove target employers in `ingest_jobs.py`.

## Modes (`APPLY_MODE`)

- `simulate` (default): full queue/tailor/log flow, **submits nothing**, no keys needed.
- `live-local`: `browser-use` library + local Chromium on the VM + your LLM key
  (`LLM_PROVIDER=openai|anthropic|google`, matching `*_API_KEY`, `LLM_MODEL`).
- `live-cloud`: Browser Use Cloud agent/browser via `BROWSER_USE_API_KEY`
  (~$0.06/browser-hour, $1 signup credit at time of writing).

## Run

```sh
cd apps/worker-py
python3 -m venv .venv && source .venv/bin/activate   # Python 3.11+
pip install -r requirements.txt
cp .env.example .env   # fill DATABASE_URL etc. later
python main.py
```

Keep alive on the VPS with pm2/systemd. The Node worker in `apps/worker`
is the simulate-only dev twin — run **one** of them against a given queue,
not both (they'd race claims; SKIP LOCKED makes it safe but confusing).
