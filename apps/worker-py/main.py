"""
Candid Hire shared VM worker — Browser Use harness.

One instance serves ALL users: claims the next queued application from Neon
(FOR UPDATE SKIP LOCKED, super-likes first), tailors it, then applies via
Browser Use (browser-use.com) on the company's career page / ATS.

APPLY_MODE:
  simulate   (default) full flow, submits nothing, no keys needed
  live-local browser-use library + local Chromium on this VM + own LLM key
  live-cloud Browser Use Cloud agent/browser via BROWSER_USE_API_KEY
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


def claim_next(conn) -> dict | None:
    return conn.execute(
        """
        UPDATE applications
        SET status = 'tailoring', worker_id = %s, updated_at = now()
        WHERE id = (
          SELECT id FROM applications
          WHERE status = 'queued'
          ORDER BY priority DESC, created_at ASC
          FOR UPDATE SKIP LOCKED
          LIMIT 1
        )
        RETURNING *
        """,
        (WORKER_ID,),
    ).fetchone()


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


def build_task(applicant: dict, profile: dict, job: dict, cover_note: str) -> str:
    """The instruction handed to the Browser Use agent. Guardrails included."""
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
"""


def apply_with_browser_use(applicant: dict, profile: dict, job: dict, cover_note: str) -> tuple[bool, list[str]]:
    task = build_task(applicant, profile, job, cover_note)

    if APPLY_MODE == "simulate":
        return True, [
            f"[browser-use:simulate] Would open {job['apply_url']}",
            f"[browser-use:simulate] Task prepared ({len(task)} chars): fill form, paste tailored cover note, submit once.",
            "[browser-use:simulate] Nothing submitted — set APPLY_MODE=live-local or live-cloud with keys to go live.",
        ]

    # Imported lazily so simulate mode works without the heavy dependency tree loaded.
    from browser_use import Agent

    if APPLY_MODE == "live-cloud":
        if not os.getenv("BROWSER_USE_API_KEY"):
            return False, ["BROWSER_USE_API_KEY missing for live-cloud mode. Get one at cloud.browser-use.com."]
        # Defaults: bu-fast model on Browser Use gateway + Cloud browser.
        result = Agent(task).run_sync()
        return True, [f"[browser-use:cloud] {result.final_result()}"]

    if APPLY_MODE == "live-local":
        from browser_use import Browser, ChatAnthropic, ChatGoogle, ChatOpenAI

        provider = os.getenv("LLM_PROVIDER", "openai").lower()
        model = os.getenv("LLM_MODEL", "gpt-5-mini")
        key_env = {"openai": "OPENAI_API_KEY", "anthropic": "ANTHROPIC_API_KEY", "google": "GOOGLE_API_KEY"}.get(provider)
        if not key_env or not os.getenv(key_env):
            return False, [f"{key_env or 'LLM key'} missing for live-local mode (LLM_PROVIDER={provider})."]
        llm = {"openai": ChatOpenAI, "anthropic": ChatAnthropic, "google": ChatGoogle}[provider](model)
        agent = Agent(task, llm=llm, browser=Browser("chromium"))
        result = agent.run_sync()
        return True, [f"[browser-use:local] {result.final_result()}"]

    return False, [f"Unknown APPLY_MODE={APPLY_MODE!r}. Use simulate | live-local | live-cloud."]


def process_one(conn) -> bool:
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

        ok, logs = apply_with_browser_use(applicant, profile, job, tailored["cover_note"])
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


def main() -> None:
    conn = connect()
    print(f"[{WORKER_ID}] Shared VM worker (Browser Use) online. APPLY_MODE={APPLY_MODE}. Polling every {POLL_SECONDS}s.", flush=True)
    heartbeat(conn, "idle", None)
    while True:
        try:
            if not process_one(conn):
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
