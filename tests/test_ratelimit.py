"""Tests for the client-side token rate limiter."""

import threading
import time

import pytest

from rag.ratelimit import DailyBudgetExhausted, RateLimited, TokenRateLimiter


def test_disabled_limiter_never_blocks():
    limiter = TokenRateLimiter(tokens_per_minute=0, tokens_per_day=0)
    start = time.monotonic()
    for _ in range(50):
        handle = limiter.acquire()
        assert handle
        handle.record(100)  # no-op on a disabled limiter
    assert time.monotonic() - start < 0.1


def test_spend_is_tracked_against_the_minute_window():
    limiter = TokenRateLimiter(tokens_per_minute=10_000, headroom=0.0, initial_estimate=1000)
    limiter.acquire().record(4000)
    stats = limiter.stats()
    assert stats["tpm_spent"] == 4000
    assert stats["requests"] == 1
    assert stats["pending"] == 0


def test_estimate_converges_on_observed_cost():
    limiter = TokenRateLimiter(tokens_per_minute=100_000, headroom=0.0, initial_estimate=1000)
    for _ in range(10):
        limiter.acquire().record(4000)
    # Mean of ten 4000-token requests, regardless of the seeded estimate.
    assert limiter.stats()["avg_tokens_per_request"] == 4000


def test_non_blocking_acquire_refuses_when_budget_is_spent():
    limiter = TokenRateLimiter(tokens_per_minute=5000, headroom=0.0, initial_estimate=3000)
    limiter.acquire().record(4000)  # 4000 of 5000 spent; a 3000-token request does not fit
    assert limiter.acquire(blocking=False) is None


def test_headroom_reduces_the_effective_budget():
    limiter = TokenRateLimiter(tokens_per_minute=10_000, tokens_per_day=0, headroom=0.2)
    assert limiter.stats()["tpm_limit"] == 8000


def test_exhausted_daily_budget_raises_instead_of_hanging():
    # A TPD refill can be hours away; blocking that long is indistinguishable
    # from a hang, so the caller is told rather than parked.
    limiter = TokenRateLimiter(
        tokens_per_minute=0, tokens_per_day=5000, headroom=0.0, initial_estimate=3000, max_block=1.0
    )
    limiter.acquire().record(4000)
    with pytest.raises(DailyBudgetExhausted) as exc:
        limiter.acquire()
    assert exc.value.wait_seconds > 0
    assert isinstance(exc.value, RateLimited)


def test_long_minute_wait_fails_fast_with_retry_after():
    limiter = TokenRateLimiter(
        tokens_per_minute=5000, headroom=0.0, initial_estimate=3000, max_block=2.0
    )
    limiter.acquire().record(4000)
    start = time.monotonic()
    with pytest.raises(RateLimited) as exc:
        limiter.acquire()
    # Raised without sleeping through the cap, with a usable retry hint.
    assert time.monotonic() - start < 0.5
    assert 50 <= exc.value.retry_after <= 60
    assert not isinstance(exc.value, DailyBudgetExhausted)


def test_short_wait_within_the_cap_is_absorbed():
    limiter = TokenRateLimiter(
        tokens_per_minute=1000, headroom=0.0, initial_estimate=600, max_block=5.0, check_every=0.02
    )
    limiter.acquire().record(600)
    # Make the recorded spend age out of the window in ~0.1s.
    limiter._spend[0] = (limiter._spend[0][0] - 59.9, 600)
    assert limiter.acquire()


def test_blocking_acquire_proceeds_once_the_window_slides():
    limiter = TokenRateLimiter(
        tokens_per_minute=1000, headroom=0.0, initial_estimate=600, check_every=0.02
    )
    limiter.acquire().record(600)
    # 600 of 1000 spent, so a second 600-token request must wait. Rewrite the
    # recorded timestamp to just outside the minute window to simulate the slide
    # without sleeping through it.
    limiter._spend[0] = (limiter._spend[0][0] - 61, 600)
    assert limiter.acquire(blocking=False) is not None


def test_concurrent_acquires_do_not_oversubscribe_the_budget():
    """Reservations must be visible across threads.

    Without in-flight accounting every worker reads the same spend total, all
    conclude there is room, and the burst that follows is exactly the 429 the
    limiter exists to prevent.
    """
    limiter = TokenRateLimiter(
        tokens_per_minute=10_000, headroom=0.0, initial_estimate=1000, max_block=0.5
    )
    granted: list[bool] = []
    lock = threading.Lock()

    def worker():
        got = limiter.acquire(blocking=False)
        with lock:
            granted.append(got is not None)

    threads = [threading.Thread(target=worker) for _ in range(20)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()

    # 10,000 TPM at a 1000-token reservation admits exactly 10 concurrent
    # requests; the rest are refused rather than allowed to overshoot.
    assert sum(granted) == 10
    assert len(granted) == 20


def test_release_returns_capacity_after_a_failed_request():
    limiter = TokenRateLimiter(tokens_per_minute=5000, headroom=0.0, initial_estimate=4000)
    handle = limiter.acquire(blocking=False)
    assert handle is not None
    assert limiter.acquire(blocking=False) is None  # reservation holds the budget
    handle.release()  # request failed before spending anything
    assert limiter.acquire(blocking=False) is not None


def test_handles_are_keyed_per_request():
    """Settling one request must free *its* reservation, not the oldest one."""
    limiter = TokenRateLimiter(tokens_per_minute=100_000, headroom=0.0, initial_estimate=1000)
    first, second = limiter.acquire(), limiter.acquire()
    second.release()
    assert set(limiter._pending) == {first.id}
    first.record(1200)
    assert limiter.pending() == 0


def test_settling_twice_is_a_no_op():
    limiter = TokenRateLimiter(tokens_per_minute=100_000, headroom=0.0, initial_estimate=1000)
    handle = limiter.acquire()
    other = limiter.acquire()
    handle.record(500)
    handle.release()
    handle.record(500)
    assert limiter.stats()["tpm_spent"] == 500
    assert set(limiter._pending) == {other.id}


def test_context_manager_releases_on_exception():
    limiter = TokenRateLimiter(tokens_per_minute=100_000, headroom=0.0, initial_estimate=1000)
    with pytest.raises(ValueError):
        with limiter.acquire():
            raise ValueError("provider blew up")
    assert limiter.pending() == 0
    assert limiter.stats()["tpm_spent"] == 0


def test_book_estimate_counts_spend_without_moving_the_average():
    limiter = TokenRateLimiter(tokens_per_minute=100_000, headroom=0.0, initial_estimate=1000)
    limiter.acquire().book_estimate()
    stats = limiter.stats()
    assert stats["tpm_spent"] == 1000
    assert stats["requests"] == 0
    assert stats["pending"] == 0


# --------------------------------------------------------- per-user limits
def test_in_process_user_limiter_minute_and_day():
    from rag.ratelimit import InProcessUserLimiter, UserRateLimited

    lim = InProcessUserLimiter(rpm=2, daily=3)
    lim.check("a")
    lim.check("a")
    with pytest.raises(UserRateLimited) as exc:
        lim.check("a")
    assert 1 <= exc.value.retry_after <= 60
    lim.check("b")  # independent per user
    lim._minute["a"].clear()  # the minute passes
    lim.check("a")
    lim._minute["a"].clear()
    with pytest.raises(UserRateLimited, match="Daily"):
        lim.check("a")


# ------------------------------------------------------------------ Redis
import os  # noqa: E402

_REDIS = os.environ.get("TEST_REDIS_URL", "")
redis_only = pytest.mark.skipif(not _REDIS, reason="TEST_REDIS_URL is not set")


@pytest.fixture
def rclient():
    from rag.ratelimit import build_redis

    r = build_redis(_REDIS)
    r.flushdb()
    yield r
    r.flushdb()


@redis_only
def test_redis_budget_is_shared_across_instances(rclient):
    from rag.ratelimit import RedisTokenRateLimiter

    a = RedisTokenRateLimiter(rclient, 10_000, headroom=0.0, initial_estimate=4000, max_block=0)
    b = RedisTokenRateLimiter(rclient, 10_000, headroom=0.0, initial_estimate=4000, max_block=0)
    ra = a.acquire()
    rb = b.acquire()  # 8000 pending of 10000
    with pytest.raises(RateLimited):
        a.acquire()  # a third would overshoot, whichever process asks
    assert a.pending() == 2
    ra.release()
    rb.record(4000)
    assert a.pending() == 0
    a.acquire().release()  # 4000 spent + 4000 estimate fits


@redis_only
def test_redis_daily_budget_and_lease_expiry(rclient):
    from rag.ratelimit import RedisTokenRateLimiter

    lim = RedisTokenRateLimiter(rclient, 0, 5000, headroom=0.0, initial_estimate=3000, max_block=0,
                                lease_seconds=0.2)
    lim.acquire()  # never settled: a crashed process
    with pytest.raises(DailyBudgetExhausted):
        lim.acquire()
    time.sleep(0.3)  # the lease expires
    lim.acquire().record(3000)
    with pytest.raises(DailyBudgetExhausted) as exc:
        lim.acquire()
    assert exc.value.wait_seconds > 3600


@redis_only
def test_redis_user_limiter(rclient):
    from rag.ratelimit import RedisUserLimiter, UserRateLimited

    lim = RedisUserLimiter(rclient, rpm=2, daily=100)
    lim.check("u1")
    lim.check("u1")
    with pytest.raises(UserRateLimited):
        lim.check("u1")
    RedisUserLimiter(rclient, rpm=2, daily=100).check("u2")  # another process, another user


def test_redis_errors_fall_back_to_in_process():
    import redis

    from rag.ratelimit import RedisTokenRateLimiter, RedisUserLimiter

    dead = redis.Redis(host="127.0.0.1", port=1, socket_connect_timeout=0.2)
    lim = RedisTokenRateLimiter(dead, 10_000, headroom=0.0, initial_estimate=1000)
    handle = lim.acquire()
    assert handle and handle.cost == 1000
    handle.record(500)
    RedisUserLimiter(dead, rpm=5, daily=5).check("x")
