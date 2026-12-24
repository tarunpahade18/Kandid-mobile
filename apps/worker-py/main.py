"""
Kandid shared VM worker — Browser Use harness.

One instance serves ALL users: claims the next queued application from Neon
(FOR UPDATE SKIP LOCKED, super-likes first), tailors it, then applies via
Browser Use (browser-use.com) on the company's career page / ATS.

APPLY_MODE:
  simulate   (default) full flow, submits nothing, no keys needed
  live-local browser-use library + local Chromium on this VM + own LLM key
  live-cloud Browser Use Cloud agent/browser via BROWSER_USE_API_KEY

Queue: API enqueues BullMQ jobs + mirrors them to a Redis sorted set
(kandid:apply-queue) this worker pops when REDIS_URL is set; without Redis
it DB-polls. Postgres is the source of truth either way (atomic claim).
Per-user concurrency cap (PER_USER_CONCURRENCY, default 2) stops one user
hogging every worker as we scale containers.

OTP: Gmail via Composio is OPTIONAL (opt-in in Profile). If a site asks for
an email OTP and Gmail isn't connected, the application pauses as
awaiting_otp and the user enters the code in the Agent tab. Codes are held
in memory only — never logged, never stored in Postgres.
"""

import json
import os
import sys
import time
import uuid

import psycopg
from dotenv import load_dotenv
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

load_dotenv()

WORKER_ID = os.getenv("WORKER_ID", "vm-worker-01")
APPLY_MODE = os.getenv("APPLY_MODE", "simulate")
POLL_SECONDS = int(os.getenv("POLL_MS", "3000")) / 1000
PER_USER_CONCURRENCY = int(os.getenv("PER_USER_CONCURRENCY", "2"))
MIRROR_KEY = "kandid:apply-queue"
JOB_INGEST_INTERVAL_SECONDS = max(3600, int(os.getenv("JOB_INGEST_INTERVAL_HOURS", "24")) * 3600)


def redis_client():
    """Redis for BullMQ mirror + manual-OTP transit; None → DB polling."""
    url = os.getenv("REDIS_URL")
    if not url:
        return None
    import redis as redis_lib

    return redis_lib.Redis.from_url(url, socket_timeout=10)


def mirror_score(priority: int, enqueued_at_ms: float) -> float:
    """Must match apps/api/src/queue.ts mirrorScore(). Lower pops first."""
    return enqueued_at_ms - priority * 86_400_000


def connect() -> psycopg.Connection:
    url = os.getenv("DATABASE_URL")
    if not url or "placeholder" in url:
        sys.exit(
            "DATABASE_URL is not set. Copy apps/worker-py/.env.example to .env, "
            "add your Neon connection string, run npm run db:push from the repo root, then restart."
        )
    return psycopg.connect(url, row_factory=dict_row, autocommit=True)


def heartbeat(conn, status: str, current_id: str | None, processed_delta: int = 0) -> None:
    conn.execute(
        """
        INSERT INTO worker_heartbeats (worker_id, status, current_application_id, processed_total, last_seen_at)
        VALUES (%s, %s, %s, %s, now())
        ON CONFLICT (worker_id) DO UPDATE SET
          status = EXCLUDED.status,
          current_application_id = EXCLUDED.current_application_id,
          processed_total = worker_heartbeats.processed_total + EXCLUDED.processed_total,
          last_seen_at = now()
        """,
        (WORKER_ID, status, current_id, processed_delta),
    )


def append_logs(conn, application_id: str, lines: list[str]) -> None:
    row = conn.execute("SELECT log_lines FROM applications WHERE id = %s", (application_id,)).fetchone()
    logs = (row["log_lines"] if row else []) + lines
    conn.execute(
        "UPDATE applications SET log_lines = %s, updated_at = now() WHERE id = %s",
        (Jsonb(logs), application_id),
    )


_CAP_GUARD = """
  AND (SELECT count(*) FROM applications a2
       WHERE a2.user_id = applications.user_id
         AND a2.status IN ('tailoring', 'applying', 'awaiting_otp')) < %s
"""


def claim_next(conn) -> dict | None:
    """DB-polling claim (no Redis), honouring the per-user concurrency cap."""
    return conn.execute(
        f"""
        UPDATE applications
        SET status = 'tailoring', worker_id = %s, updated_at = now()
        WHERE id = (
          SELECT id FROM applications
          WHERE status = 'queued' {_CAP_GUARD}
          ORDER BY priority DESC, created_at ASC
          FOR UPDATE SKIP LOCKED
          LIMIT 1
        )
        RETURNING *
        """,
        (WORKER_ID, PER_USER_CONCURRENCY),
    ).fetchone()


def claim_by_id(conn, application_id: str) -> dict | None:
    """Claim a specific application popped from Redis. None if already taken
    or the user is at their concurrency cap (caller requeues with delay)."""
    return conn.execute(
        f"""
        UPDATE applications
        SET status = 'tailoring', worker_id = %s, updated_at = now()
        WHERE id = %s AND status = 'queued' {_CAP_GUARD}
        RETURNING *
        """,
        (WORKER_ID, application_id, PER_USER_CONCURRENCY),
    ).fetchone()


def pop_from_redis(r) -> dict | None:
    """BZPOPMIN the BullMQ mirror set. Payload JSON matches queue.ts."""
    popped = r.bzpopmin(MIRROR_KEY, timeout=5)
    if not popped:
        return None
    _key, member, _score = popped
    try:
        return json.loads(member)
    except (ValueError, TypeError):
        return None


def tailor(user_name: str, headline: str, skills: list[str], job: dict, profile: dict | None = None) -> dict:
    """Heuristic tailoring, no AI key required. Swap for an LLM call later."""
    mine = {s.lower() for s in skills}
    matched = [s for s in job["skills"] if s.lower() in mine]
    score = round(35 + (len(matched) / len(job["skills"])) * 65) if job["skills"] else 60
    top = ", ".join(matched or skills[:3]) or "shipping product fast"
    pitch = (job["pitch"] or "the work genuinely excites me").rstrip(".")
    pitch = pitch[0].lower() + pitch[1:]
    cover = (
        f"Hi {job['company']} team — I'm {user_name}"
        + (f", {headline}" if headline else "")
        + f". I'm applying for the {job['role']} role because {pitch}. "
        f"My strongest relevant skills are {top}, and I'd love to bring that to {job['company']}. "
        "Happy to share work samples and jump on a call."
    )
    # Cite the most relevant real project (tech overlap) or current role.
    profile = profile or {}
    job_skills = {s.lower() for s in job["skills"]}
    projects = profile.get("projects") or []
    relevant = max(
        projects,
        key=lambda pr: len([t for t in (pr.get("tech") or []) if t.lower() in job_skills]),
        default=None,
    )
    if relevant:
        desc = (relevant.get("description") or "").rstrip(".")
        cover += f" Relevant work: {relevant.get('title', '')}" + (f" — {desc}." if desc else ".")
    elif profile.get("experience"):
        exp = profile["experience"][0]
        cover += f" Currently {exp.get('role', '')}" + (f" at {exp['company']}." if exp.get("company") else ".")
    return {"cover_note": cover, "matched": matched, "score": score}


def build_task(applicant: dict, profile: dict, job: dict, cover_note: str, otp_code: str | None = None) -> str:
    """The instruction handed to the Browser Use agent. Guardrails included."""
    # Code goes into the task in memory only — never logged or persisted.
    otp_line = f"7. The email verification code is: {otp_code} — enter it when asked." if otp_code else ""
    return f"""Apply for this job on behalf of the candidate. The candidate has explicitly consented.

Job: {job['role']} at {job['company']}
Application page: {job['apply_url']}

Candidate details (use exactly these, invent nothing):
- Name: {applicant['name']}
- Email: {applicant['email']}
- Headline: {profile.get('headline') or '-'}
- Skills: {', '.join(profile.get('skills') or []) or '-'}
- Resume URL: {profile.get('resume_url') or '(none — if a resume upload is mandatory and no file is available, STOP and report that)'}
- LinkedIn: {profile.get('linkedin_url') or '-'}
- GitHub: {profile.get('github_url') or '-'}
- Portfolio: {profile.get('portfolio_url') or '-'}
- Summary: {profile.get('summary') or '-'}
- Experience: {"; ".join(f"{e.get('role','')} at {e.get('company','')} ({e.get('startDate','')} - {e.get('endDate','')})" for e in (profile.get('experience') or [])[:4]) or '-'}
- Projects: {"; ".join(f"{pr.get('title','')} [{', '.join(pr.get('tech') or [])}] {pr.get('link','')}" for pr in (profile.get('projects') or [])[:5]) or '-'}
- Education: {"; ".join(f"{e.get('degree','')} {e.get('field','')}, {e.get('school','')}" for e in (profile.get('education') or [])[:3]) or '-'}
- Certifications: {"; ".join(f"{c.get('name','')} ({c.get('issuer','')})" for c in (profile.get('certifications') or [])[:5]) or '-'}

Cover note to paste where a cover letter / "why us" field exists:
{cover_note}

Rules:
1. Only apply on this company's own career page / ATS. Never LinkedIn or Indeed.
2. Fill every required field truthfully from the details above. For screening
   questions you cannot answer from these details, choose the most honest
   neutral option or STOP and report the question.
3. Never invent experience, salary expectations beyond a range the candidate
   gave, or work-authorisation answers.
4. Before the final submit click, re-read the form for errors.
5. Submit once. Then report: confirmation text/number if shown, or exactly
   what blocked submission (CAPTCHA, login wall, missing resume, etc.).
6. If the site asks for an email OTP / verification code and no code is
   provided below, STOP immediately and report exactly:
   OTP_REQUIRED: <sender domain shown on the page, or "unknown">
   Do not guess a code.
{otp_line}
"""


def apply_with_browser_use(applicant: dict, profile: dict, job: dict, cover_note: str, otp_code: str | None = None) -> tuple[bool, list[str], str | None]:
    """Returns (ok, logs, otp_sender_hint). otp_sender_hint set → site wants
    an email OTP; caller resolves it (Gmail/manual) and retries with code."""
    task = build_task(applicant, profile, job, cover_note, otp_code)

    if APPLY_MODE == "simulate":
        logs = [
            f"[browser-use:simulate] Would open {job['apply_url']}",
            f"[browser-use:simulate] Task prepared ({len(task)} chars): fill form, paste tailored cover note, submit once.",
        ]
        if os.getenv("SIMULATE_OTP") == "1" and not otp_code:
            logs.append("[browser-use:simulate] Site asked for an email OTP (SIMULATE_OTP=1).")
            return False, logs, "simulate.example"
        if otp_code:
            logs.append("[browser-use:simulate] OTP entered ✓ (mock).")
        logs.append("[browser-use:simulate] Nothing submitted — set APPLY_MODE=live-local or live-cloud with keys to go live.")
        return True, logs, None

    # Imported lazily so simulate mode works without the heavy dependency tree loaded.
    from browser_use import Agent

    if APPLY_MODE == "live-cloud":
        if not os.getenv("BROWSER_USE_API_KEY"):
            return False, ["BROWSER_USE_API_KEY missing for live-cloud mode. Get one at cloud.browser-use.com."], None
        # Defaults: bu-fast model on Browser Use gateway + Cloud browser.
        result = Agent(task).run_sync()
        return _otp_check(True, [f"[browser-use:cloud] {result.final_result()}"])

    if APPLY_MODE == "live-local":
        from browser_use import Browser, ChatAnthropic, ChatGoogle, ChatOpenAI

        provider = os.getenv("LLM_PROVIDER", "openai").lower()
        model = os.getenv("LLM_MODEL", "gpt-5-mini")
        key_env = {"openai": "OPENAI_API_KEY", "anthropic": "ANTHROPIC_API_KEY", "google": "GOOGLE_API_KEY"}.get(provider)
        if not key_env or not os.getenv(key_env):
            return False, [f"{key_env or 'LLM key'} missing for live-local mode (LLM_PROVIDER={provider})."], None
        llm = {"openai": ChatOpenAI, "anthropic": ChatAnthropic, "google": ChatGoogle}[provider](model)
        agent = Agent(task, llm=llm, browser=Browser("chromium"))
        result = agent.run_sync()
        return _otp_check(True, [f"[browser-use:local] {result.final_result()}"])

    return False, [f"Unknown APPLY_MODE={APPLY_MODE!r}. Use simulate | live-local | live-cloud."], None


def _otp_check(ok: bool, logs: list[str]) -> tuple[bool, list[str], str | None]:
    joined = " ".join(logs)
    marker = "OTP_REQUIRED:"
    if marker in joined:
        hint = joined.split(marker, 1)[1].strip().split()[0].strip(".,") if joined.split(marker, 1)[1].strip() else "unknown"
        return False, logs, hint or "unknown"
    return ok, logs, None


def resolve_otp(conn, r, app_id: str, applicant: dict, profile: dict, sender_hint: str) -> str | None:
    """Gmail (opt-in) first; otherwise pause + manual entry in Agent tab."""
    from otp import poll_gmail_code, wait_manual_code

    connection_id = profile.get("composio_connection_id")
    if connection_id and os.getenv("COMPOSIO_API_KEY"):
        conn.execute(
            "UPDATE applications SET status='awaiting_otp', otp_requested_at=now(), otp_channel='gmail', updated_at=now() WHERE id=%s",
            (app_id,),
        )
        append_logs(conn, app_id, ["Site asked for an email OTP — fetching it from your connected Gmail…"])
        code = poll_gmail_code(applicant["id"], connection_id, sender_hint)
        if code:
            append_logs(conn, app_id, ["OTP handled ✓ (from Gmail)"])
            return code
        append_logs(conn, app_id, ["Couldn't find the OTP in Gmail — enter it manually in the Agent tab."])
    else:
        append_logs(conn, app_id, ["Site asked for an email OTP. Gmail isn't connected (optional) — enter the code in the Agent tab and we'll continue."])
    conn.execute(
        "UPDATE applications SET status='awaiting_otp', otp_requested_at=now(), otp_channel='manual', updated_at=now() WHERE id=%s",
        (app_id,),
    )
    if APPLY_MODE == "simulate":
        append_logs(conn, app_id, ["[simulate] Mock OTP accepted ✓"])
        return "000000"
    code = wait_manual_code(r, app_id)
    if code:
        append_logs(conn, app_id, ["OTP handled ✓ (entered manually)"])
    return code


def process_one(conn, r=None, claimed: dict | None = None) -> bool:
    if claimed is None:
        claimed = claim_next(conn)
    if not claimed:
        return False
    app_id = claimed["id"]
    heartbeat(conn, "processing", app_id)
    print(f"[{WORKER_ID}] Claimed application {app_id}", flush=True)

    try:
        job = conn.execute("SELECT * FROM jobs WHERE id = %s", (claimed["job_id"],)).fetchone()
        applicant = conn.execute('SELECT * FROM "user" WHERE id = %s', (claimed["user_id"],)).fetchone()
        profile = conn.execute("SELECT * FROM profiles WHERE user_id = %s", (claimed["user_id"],)).fetchone() or {}
        if not job or not applicant:
            raise RuntimeError("Job or user missing")

        tailored = tailor(applicant["name"], profile.get("headline", ""), profile.get("skills") or [], job, profile)
        conn.execute(
            """
            UPDATE applications
            SET tailored_cover_note = %s, matched_keywords = %s, match_score = %s,
                status = 'applying', updated_at = now()
            WHERE id = %s
            """,
            (tailored["cover_note"], Jsonb(tailored["matched"]), tailored["score"], app_id),
        )
        append_logs(conn, app_id, [
            f"Tailored for {job['company']} — {tailored['score']}% keyword match "
            f"({', '.join(tailored['matched']) or 'no direct skill overlap'})."
        ])

        ok, logs, otp_hint = apply_with_browser_use(applicant, profile, job, tailored["cover_note"])
        append_logs(conn, app_id, logs)
        if otp_hint:
            code = resolve_otp(conn, r, app_id, applicant, profile, otp_hint)
            if not code:
                raise RuntimeError("OTP not received in time — application paused too long. Swipe again to retry.")
            conn.execute("UPDATE applications SET status='applying', updated_at=now() WHERE id=%s", (app_id,))
            ok, logs, otp_hint = apply_with_browser_use(applicant, profile, job, tailored["cover_note"], otp_code=code)
            append_logs(conn, app_id, logs)
        if not ok:
            raise RuntimeError(logs[-1] if logs else "Apply failed")

        conn.execute(
            "UPDATE applications SET status = 'submitted', submitted_at = now(), updated_at = now() WHERE id = %s",
            (app_id,),
        )
        append_logs(conn, app_id, [f"Submitted ✓ ({APPLY_MODE} mode)"])
        conn.execute(
            """
            INSERT INTO matches (id, user_id, job_id, message)
            VALUES (%s, %s, %s, %s)
            ON CONFLICT (user_id, job_id) DO NOTHING
            """,
            (
                str(uuid.uuid4()),
                claimed["user_id"],
                claimed["job_id"],
                f"Your tailored application to {job['company']} ({job['role']}) is in. We'll ping you when they respond.",
            ),
        )
        print(f"[{WORKER_ID}] Submitted {applicant['name']} -> {job['company']} {job['role']}", flush=True)
    except Exception as exc:  # noqa: BLE001 - record and keep the queue moving
        conn.execute(
            "UPDATE applications SET status = 'failed', error = %s, updated_at = now() WHERE id = %s",
            (str(exc), app_id),
        )
        append_logs(conn, app_id, [f"Failed: {exc}"])
        print(f"[{WORKER_ID}] Failed {app_id}: {exc}", flush=True)

    heartbeat(conn, "idle", None, processed_delta=1)
    return True


def _health_server() -> None:
    """Tiny /health for Docker/Cloudflare Containers when PORT is set."""
    port = os.getenv("PORT")
    if not port:
        return
    import threading
    from http.server import BaseHTTPRequestHandler, HTTPServer

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):  # noqa: N802
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b'{"ok":true}')

        def log_message(self, *args):  # keep logs clean
            pass

    threading.Thread(target=HTTPServer(("0.0.0.0", int(port)), Handler).serve_forever, daemon=True).start()


def main() -> None:
    _health_server()
    while not os.getenv("DATABASE_URL"):
        print(f"[{WORKER_ID}] DATABASE_URL is not configured; worker is waiting for secrets.", flush=True)
        time.sleep(30)
    conn = connect()
    r = redis_client()
    mode = "BullMQ/Redis queue" if r else "DB polling (REDIS_URL unset)"
    print(f"[{WORKER_ID}] Shared worker (Browser Use) online. APPLY_MODE={APPLY_MODE}. Queue: {mode}.", flush=True)
    heartbeat(conn, "idle", None)
    ingest_on_start = os.getenv("JOB_INGEST_ON_START", "1") == "1"
    next_job_ingest = 0.0 if ingest_on_start else time.monotonic() + JOB_INGEST_INTERVAL_SECONDS
    while True:
        try:
            if time.monotonic() >= next_job_ingest:
                from ingest_jobs import sync_all

                total, successful, errors = sync_all(conn)
                print(
                    f"[{WORKER_ID}] Daily job sync: {total} roles from {successful} boards; "
                    f"{len(errors)} feed errors.",
                    flush=True,
                )
                retry_delay = JOB_INGEST_INTERVAL_SECONDS if successful else min(3600, JOB_INGEST_INTERVAL_SECONDS)
                next_job_ingest = time.monotonic() + retry_delay

            claimed = None
            if r is not None:
                job_msg = pop_from_redis(r)
                if job_msg:
                    claimed = claim_by_id(conn, job_msg["applicationId"])
                    if claimed is None:
                        # Taken already, or user at concurrency cap: requeue
                        # with a 30s delay score if still queued in DB.
                        row = conn.execute("SELECT status FROM applications WHERE id=%s", (job_msg["applicationId"],)).fetchone()
                        if row and row["status"] == "queued":
                            r.zadd(MIRROR_KEY, {json.dumps(job_msg): mirror_score(job_msg.get("priority", 0), time.time() * 1000 + 30_000)})
                        time.sleep(1)
                        continue
                else:
                    heartbeat(conn, "idle", None)
                    continue
            if not process_one(conn, r, claimed):
                heartbeat(conn, "idle", None)
                time.sleep(POLL_SECONDS)
        except psycopg.OperationalError as exc:
            print(f"[{WORKER_ID}] DB connection lost ({exc}); reconnecting…", flush=True)
            time.sleep(POLL_SECONDS)
            conn = connect()
        except Exception as exc:  # noqa: BLE001
            print(f"[{WORKER_ID}] Loop error: {exc}", flush=True)
            time.sleep(POLL_SECONDS)


if __name__ == "__main__":
    main()
