"""Daily sync of public employer job boards into Kandid's shared jobs table.

Only published roles from each employer's public ATS feed are read. The feed
is a snapshot: jobs missing from a successfully fetched board are marked
inactive; a failed board fetch never hides its last known listings.
"""

from __future__ import annotations

import hashlib
import html
import json
import os
import re
import sys
import time
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

import psycopg
from dotenv import load_dotenv
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

load_dotenv()

# Mix product and service companies. Every public role on each board is
# ingested; there is no software-only or department filter.
JOB_BOARDS = (
    ("greenhouse", "airbnb", "Airbnb"),
    ("greenhouse", "anthropic", "Anthropic"),
    ("greenhouse", "asana", "Asana"),
    ("greenhouse", "cloudflare", "Cloudflare"),
    ("greenhouse", "discord", "Discord"),
    ("greenhouse", "figma", "Figma"),
    ("greenhouse", "mercury", "Mercury"),
    ("greenhouse", "ramp", "Ramp"),
    ("greenhouse", "stripe", "Stripe"),
    ("greenhouse", "vercel", "Vercel"),
    ("ashby", "linear", "Linear"),
    ("ashby", "notion", "Notion"),
    ("ashby", "perplexity", "Perplexity"),
    ("ashby", "replit", "Replit"),
    ("ashby", "supabase", "Supabase"),
    ("ashby", "webflow", "Webflow"),
)

KEYWORDS = (
    "account management", "accounting", "analytics", "android", "artificial intelligence",
    "aws", "brand", "business development", "cloud", "communications", "content",
    "customer experience", "customer success", "customer support", "data", "design",
    "engineering", "finance", "growth", "human resources", "ios", "java",
    "javascript", "legal", "machine learning", "management", "marketing", "operations",
    "partnerships", "people", "product", "program management", "project management",
    "python", "react", "recruiting", "research", "rust", "sales", "security",
    "software", "support", "typescript", "ux", "writing",
)


def _board_url(provider: str, board: str) -> str:
    if provider == "greenhouse":
        return f"https://boards-api.greenhouse.io/v1/boards/{board}/jobs?content=true"
    if provider == "ashby":
        return f"https://api.ashbyhq.com/posting-api/job-board/{board}"
    raise ValueError(f"Unsupported job board provider: {provider}")


def _fetch_json(url: str) -> dict:
    request = Request(url, headers={"Accept": "application/json", "User-Agent": "KandidJobFeed/1.0 (public employer job listings)"})
    last_error: Exception | None = None
    for attempt in range(2):
        try:
            with urlopen(request, timeout=25) as response:
                payload = json.loads(response.read().decode("utf-8"))
            if not isinstance(payload, dict):
                raise ValueError("Job board returned a non-object response")
            return payload
        except (HTTPError, URLError, TimeoutError, json.JSONDecodeError, ValueError) as exc:
            last_error = exc
            if attempt == 0:
                time.sleep(1)
    raise RuntimeError(f"Could not read job board: {last_error}")


def _plain_text(value: str | None, limit: int = 320) -> str:
    text = html.unescape(value or "")
    text = re.sub(r"<[^>]+>", " ", text)
    text = re.sub(r"\s+", " ", text).strip()
    if len(text) > limit:
        text = text[:limit].rsplit(" ", 1)[0].rstrip(".,;:") + "…"
    return text


def _unique(values: list[str]) -> list[str]:
    result: list[str] = []
    seen: set[str] = set()
    for value in values:
        label = _plain_text(str(value), 80)
        key = label.casefold()
        if label and key not in seen:
            result.append(label)
            seen.add(key)
    return result[:12]


def _role_keywords(title: str, categories: list[str], description: str) -> list[str]:
    text = " ".join([title, *categories, description]).casefold()
    found = [word for word in KEYWORDS if re.search(rf"(?<!\w){re.escape(word)}(?!\w)", text)]
    # Department/team labels make non-engineering roles searchable too.
    return _unique(found + categories)


def _normalize_greenhouse(raw: dict, company: str) -> dict | None:
    external_id = str(raw.get("id") or "").strip()
    title = _plain_text(raw.get("title"), 160)
    apply_url = str(raw.get("absolute_url") or "").strip()
    if not external_id or not title or not apply_url:
        return None
    location_data = raw.get("location") or {}
    location = _plain_text(location_data.get("name") if isinstance(location_data, dict) else str(location_data), 140)
    metadata = raw.get("metadata") or []
    categories = [str(item.get("value")) for item in metadata if isinstance(item, dict) and item.get("value")]
    categories.extend(str(item.get("name")) for item in (raw.get("departments") or []) if isinstance(item, dict) and item.get("name"))
    categories.extend(str(item.get("name")) for item in (raw.get("offices") or []) if isinstance(item, dict) and item.get("name"))
    description = _plain_text(raw.get("content"), 5000)
    return {
        "external_id": external_id,
        "company": company,
        "role": title,
        "location": location or "Location not listed",
        "remote": "remote" in location.casefold(),
        "skills": _role_keywords(title, categories, description),
        "pitch": _plain_text(description, 320) or f"{title} role at {company}. Open the employer listing for full details.",
        "apply_url": apply_url,
    }


def _normalize_ashby(raw: dict, company: str) -> dict | None:
    external_id = str(raw.get("id") or "").strip()
    title = _plain_text(raw.get("title"), 160)
    apply_url = str(raw.get("applyUrl") or raw.get("jobUrl") or "").strip()
    if not external_id or not title or not apply_url or raw.get("isListed") is False:
        return None
    locations = [raw.get("location") or ""] + list(raw.get("secondaryLocations") or [])
    locations = [str(item.get("location") or item.get("name") or "") if isinstance(item, dict) else str(item) for item in locations]
    location = _plain_text(", ".join(item for item in locations if item), 140) or "Location not listed"
    categories = [raw.get("department") or "", raw.get("team") or "", raw.get("employmentType") or ""]
    description = _plain_text(raw.get("descriptionPlain") or raw.get("descriptionHtml"), 5000)
    workplace = str(raw.get("workplaceType") or "").casefold()
    return {
        "external_id": external_id,
        "company": company,
        "role": title,
        "location": location,
        "remote": raw.get("isRemote") is True or str(raw.get("isRemote") or "").casefold() == "true" or "remote" in workplace or "remote" in location.casefold(),
        "skills": _role_keywords(title, categories, description),
        "pitch": _plain_text(description, 320) or f"{title} role at {company}. Open the employer listing for full details.",
        "apply_url": apply_url,
    }


def _normalize(provider: str, raw: dict, company: str) -> dict | None:
    if provider == "greenhouse":
        return _normalize_greenhouse(raw, company)
    if provider == "ashby":
        return _normalize_ashby(raw, company)
    raise ValueError(f"Unsupported job board provider: {provider}")


def _job_id(provider: str, board: str, external_id: str) -> str:
    digest = hashlib.sha256(external_id.encode("utf-8")).hexdigest()[:32]
    return f"ing_{provider}_{board}_{digest}"


def sync_board(conn: psycopg.Connection, provider: str, board: str, company: str) -> int:
    payload = _fetch_json(_board_url(provider, board))
    raw_jobs = payload.get("jobs")
    if not isinstance(raw_jobs, list):
        raise ValueError("Job board response has no jobs array")
    normalized = [item for raw in raw_jobs if isinstance(raw, dict) if (item := _normalize(provider, raw, company))]
    prefix = f"ing_{provider}_{board}_"
    ids = [_job_id(provider, board, item["external_id"]) for item in normalized]

    # Apply the complete snapshot atomically. A failed board fetch leaves its
    # old rows active; only a successful response can close missing roles.
    with conn.transaction():
        for item, job_id in zip(normalized, ids):
            conn.execute(
                """
                INSERT INTO jobs (id, company, role, location, remote, salary_min_lpa,
                  salary_max_lpa, skills, pitch, perks, apply_url, source, active)
                VALUES (%s, %s, %s, %s, %s, NULL, NULL, %s, %s, %s, %s, %s, true)
                ON CONFLICT (id) DO UPDATE SET
                  company = EXCLUDED.company, role = EXCLUDED.role,
                  location = EXCLUDED.location, remote = EXCLUDED.remote,
                  skills = EXCLUDED.skills, pitch = EXCLUDED.pitch,
                  apply_url = EXCLUDED.apply_url, source = EXCLUDED.source, active = true
                """,
                (job_id, item["company"], item["role"], item["location"], item["remote"], Jsonb(item["skills"]), item["pitch"], Jsonb([]), item["apply_url"], provider),
            )
        if ids:
            conn.execute(
                "UPDATE jobs SET active = false WHERE left(id, %s) = %s AND NOT (id = ANY(%s::text[]))",
                (len(prefix), prefix, ids),
            )
        else:
            conn.execute("UPDATE jobs SET active = false WHERE left(id, %s) = %s", (len(prefix), prefix))
    return len(normalized)


def sync_all(conn: psycopg.Connection) -> tuple[int, int, list[str]]:
    total = 0
    successful_boards = 0
    errors: list[str] = []
    for provider, board, company in JOB_BOARDS:
        try:
            count = sync_board(conn, provider, board, company)
            total += count
            successful_boards += 1
            print(f"[job-ingest] {company}: synced {count} public roles", flush=True)
        except Exception as exc:  # keep other boards healthy if one feed fails
            message = f"{provider}/{board}: {exc}"
            errors.append(message)
            print(f"[job-ingest] Feed failed: {message}", flush=True)
    if successful_boards:
        # The seeded rows are UX placeholders, not verified live openings.
        conn.execute("UPDATE jobs SET active = false WHERE left(id, 5) = 'seed-'")
    return total, successful_boards, errors


def main() -> None:
    url = os.getenv("DATABASE_URL")
    if not url or "placeholder" in url:
        sys.exit("DATABASE_URL is required to sync jobs.")
    with psycopg.connect(url, row_factory=dict_row, autocommit=True) as conn:
        total, successful, errors = sync_all(conn)
    print(f"[job-ingest] Completed: {total} roles across {successful}/{len(JOB_BOARDS)} boards.", flush=True)
    if successful == 0 or errors:
        sys.exit(1)


if __name__ == "__main__":
    main()
