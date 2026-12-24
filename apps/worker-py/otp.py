"""
Email-OTP handling — Gmail via Composio is OPTIONAL.

Two paths, same result (code held in memory only, never logged/stored):
  1. User opted in (Profile → Connect Gmail): poll Composio GMAIL_FETCH_EMAILS
     for a recent message from the hiring site, extract the 4-8 digit code.
  2. Not connected (default): application pauses as `awaiting_otp`, the user
     types the code in the Agent tab, API drops it in Redis (2-min TTL),
     we read-and-delete it here.
Simulate mode mocks both.
"""

import json
import os
import re
import time
import urllib.request

COMPOSIO_BASE = os.getenv("COMPOSIO_BASE_URL", "https://backend.composio.dev/api/v3.1").rstrip("/")

_CODE_NEAR_KEYWORD = re.compile(
    r"(?:otp|one[- ]?time|verification|security|login|confirm\w*|passcode|code)"
    r"[^0-9]{0,40}?(\d{4,8})\b",
    re.IGNORECASE,
)
_ANY_CODE = re.compile(r"\b(\d{4,8})\b")


def extract_code(text: str) -> str | None:
    """Prefer a digit run near OTP-ish keywords; fall back to first 4-8 digits."""
    if not text:
        return None
    m = _CODE_NEAR_KEYWORD.search(text)
    if m:
        return m.group(1)
    m = _ANY_CODE.search(text)
    return m.group(1) if m else None


def _flatten_text(obj) -> str:
    """Composio/Gmail payloads nest differently across versions — collect all strings."""
    if isinstance(obj, str):
        return obj
    if isinstance(obj, dict):
        return " ".join(_flatten_text(v) for v in obj.values())
    if isinstance(obj, list):
        return " ".join(_flatten_text(v) for v in obj)
    return ""


def fetch_gmail_code(user_id: str, connection_id: str, sender_hint: str) -> str | None:
    """One Composio GMAIL_FETCH_EMAILS call. Returns code or None. Never logs it."""
    api_key = os.getenv("COMPOSIO_API_KEY")
    if not api_key or not connection_id:
        return None
    query = "newer_than:1h (otp OR verification OR code)"
    if sender_hint:
        query = f"newer_than:1h from:{sender_hint} (otp OR verification OR code)"
    body = json.dumps(
        {
            "user_id": user_id,
            "connected_account_id": connection_id,
            "arguments": {"query": query, "max_results": 5, "include_payload": True},
        }
    ).encode()
    req = urllib.request.Request(
        f"{COMPOSIO_BASE}/tools/execute/GMAIL_FETCH_EMAILS",
        data=body,
        headers={"x-api-key": api_key, "content-type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        payload = json.loads(resp.read().decode())
    return extract_code(_flatten_text(payload))


def poll_gmail_code(user_id: str, connection_id: str, sender_hint: str, timeout_s: int = 120) -> str | None:
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        try:
            code = fetch_gmail_code(user_id, connection_id, sender_hint)
        except Exception:  # noqa: BLE001 - transient Composio/Gmail errors: keep polling
            code = None
        if code:
            return code
        time.sleep(10)
    return None


def wait_manual_code(redis_client, application_id: str, timeout_s: int = 600) -> str | None:
    """Wait for the user to type the OTP in the Agent tab. Read-and-delete."""
    if redis_client is None:
        return None
    key = f"kandid:otp:{application_id}"
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        code = redis_client.getdel(key)  # atomic read+delete; code never persists
        if code:
            return code.decode() if isinstance(code, bytes) else str(code)
        time.sleep(3)
    return None
