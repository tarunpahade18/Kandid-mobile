"""Unit tests: OTP extraction, queue serialization/score, manual-OTP transit.
Run: python -m pytest test_otp_queue.py  (or plain python test_otp_queue.py)
Uses fakeredis if available; otherwise tests the pure functions only.
"""
import json
import os
import sys

sys.path.insert(0, os.path.dirname(__file__))
os.environ.setdefault("DATABASE_URL", "postgres://placeholder")

from otp import extract_code  # noqa: E402
from main import mirror_score  # noqa: E402


def test_extract_code():
    assert extract_code("Your OTP is 482913. Valid 10 min.") == "482913"
    assert extract_code("Verification code: 7319") == "7319"
    assert extract_code("Use 90210 as your one-time passcode") == "90210"
    assert extract_code("Order #12345678 shipped, code 4455 inside") == "4455"
    assert extract_code("no digits here") is None
    assert extract_code("") is None


def test_mirror_score_super_jumps_queue():
    now = 1_700_000_000_000
    assert mirror_score(1, now) < mirror_score(0, now - 3_600_000)  # super beats 1h-old normal
    assert mirror_score(0, now) < mirror_score(0, now + 1000)  # FIFO within priority


def test_job_serialization_roundtrip():
    job = {"applicationId": "app-1", "userId": "u-1", "priority": 1, "enqueuedAt": 123}
    assert json.loads(json.dumps(job)) == job


def test_redis_mirror_and_manual_otp():
    try:
        import fakeredis
    except ImportError:
        print("fakeredis not installed — skipping redis tests")
        return
    from otp import wait_manual_code

    r = fakeredis.FakeRedis()
    jobs = [
        {"applicationId": "normal", "userId": "u1", "priority": 0, "enqueuedAt": 1000},
        {"applicationId": "super", "userId": "u2", "priority": 1, "enqueuedAt": 2000},
    ]
    for j in jobs:
        r.zadd("kandid:apply-queue", {json.dumps(j): mirror_score(j["priority"], j["enqueuedAt"])})
    _k, member, _s = r.bzpopmin("kandid:apply-queue", timeout=1)
    assert json.loads(member)["applicationId"] == "super"  # super-like first
    _k, member, _s = r.bzpopmin("kandid:apply-queue", timeout=1)
    assert json.loads(member)["applicationId"] == "normal"

    # Manual OTP: read-and-delete, never persists
    r.set("kandid:otp:app-9", "654321", ex=120)
    assert wait_manual_code(r, "app-9", timeout_s=5) == "654321"
    assert r.get("kandid:otp:app-9") is None


if __name__ == "__main__":
    test_extract_code()
    test_mirror_score_super_jumps_queue()
    test_job_serialization_roundtrip()
    test_redis_mirror_and_manual_otp()
    print("all tests passed")
