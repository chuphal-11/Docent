"""Client-side rate limiting for token-metered LLM endpoints.

Groq's free tier meters two independent budgets — tokens per minute (TPM) and
tokens per day (TPD) — and answers an overspend with HTTP 429 rather than
queueing the request. Retrying after the rejection is the wrong layer to fix
this at, for two reasons this project hit in practice:

* By the time the 429 arrives the tokens are already spent from the caller's
  point of view: the round trip cost wall-clock and bought nothing.
* Under concurrency the failure is correlated. RAGAS scores with several
  workers, so they all discover the limit within the same second, all back off
  on the same schedule, and all retry into the same instant — reproducing the
  burst that caused the rejection.

So the budget is enforced *before* the request leaves the process. A single
shared deque of ``(timestamp, tokens)`` serves both windows: entries inside the
last 60s sum to the minute spend, entries inside the last 24h sum to the daily
spend. :meth:`TokenRateLimiter.acquire` waits briefly (up to ``max_block``)
for the next request to fit under both, and otherwise fails fast with
:class:`RateLimited` so an interactive caller can answer HTTP 429 with a
``Retry-After`` instead of parking a request thread for minutes.

LangChain's own :class:`InMemoryRateLimiter` is requests-per-second and cannot
express "12,000 tokens per minute", which is the constraint that actually binds
here — one 4K-token RAG call costs as much as thirty short ones.

The limiter reserves its running estimate of a request's cost up front and
reconciles against the real number afterwards. Each :meth:`acquire` returns a
:class:`Reservation` handle owned by that one request; the caller settles it
exactly once with :meth:`Reservation.record` (real usage) or
:meth:`Reservation.release` (nothing spent), normally from a ``finally`` block
or by using the handle as a context manager. Keying reservations per request
means one request's failure can never free another request's reservation, and
a leaked handle is impossible as long as the caller settles it in ``finally``.
"""

import logging
import math
import threading
import time
from collections import deque

logger = logging.getLogger(__name__)

_MINUTE = 60.0
_DAY = 24 * 60 * 60.0


class RateLimited(RuntimeError):
    """The token budget cannot accommodate this request within ``max_block``.

    ``retry_after`` is the whole number of seconds until capacity is expected
    to return; the API maps this to HTTP 429 with a ``Retry-After`` header.
    """

    def __init__(self, wait_seconds: float, message: str | None = None):
        self.wait_seconds = wait_seconds
        self.retry_after = max(1, math.ceil(wait_seconds))
        super().__init__(
            message or f"Token rate limit reached; next capacity in {self.retry_after}s."
        )


class DailyBudgetExhausted(RateLimited):
    """The *daily* token budget is the binding constraint (refill may be hours away)."""

    def __init__(self, wait_seconds: float):
        super().__init__(
            wait_seconds,
            f"Daily token budget exhausted; next capacity in {wait_seconds / 60:.1f} min.",
        )


class Reservation:
    """One request's claim on the budget. Settle it exactly once.

    Settling twice is a no-op, so ``record`` followed by a ``release`` in a
    ``finally`` block is safe. Used as a context manager, an unsettled handle is
    released on exit (including on exceptions and ``GeneratorExit``).
    """

    __slots__ = ("_limiter", "id", "cost", "_settled")

    def __init__(self, limiter: "TokenRateLimiter | None", rid: int, cost: int):
        self._limiter = limiter
        self.id = rid
        self.cost = cost
        self._settled = limiter is None

    @property
    def settled(self) -> bool:
        return self._settled

    def record(self, tokens: int) -> None:
        """Book the real cost of the completed request."""
        if self._settled:
            return
        self._settled = True
        self._limiter._settle(self.id, tokens, observe=True)

    def book_estimate(self) -> None:
        """Book the reserved estimate as spent without learning from it.

        For a request that reached the provider but whose real usage was never
        reported (e.g. the client disconnected mid-stream): tokens were spent,
        but the number is unknown, so the running average is left alone.
        """
        if self._settled:
            return
        self._settled = True
        self._limiter._settle(self.id, self.cost, observe=False)

    def release(self) -> None:
        """Drop the reservation for a request that spent nothing."""
        if self._settled:
            return
        self._settled = True
        self._limiter._settle(self.id, None, observe=False)

    def __enter__(self) -> "Reservation":
        return self

    def __exit__(self, *exc) -> None:
        self.release()

    def __bool__(self) -> bool:  # a granted reservation is truthy
        return True


class TokenRateLimiter:
    """Meters a token-metered endpoint so it is never knowingly overrun.

    Args:
        tokens_per_minute: TPM ceiling. ``0`` disables the minute window.
        tokens_per_day: TPD ceiling. ``0`` disables the daily window.
        initial_estimate: Assumed cost of the first request, before any real
            usage has been observed. This project's RAG calls run ~3.8K tokens
            at ``retrieval_k=12``, most of it retrieved context.
        headroom: Fraction of each budget left unspent. The provider's
            accounting and ours drift — its counter includes tokens from
            requests we never saw the response for (timeouts, dropped streams)
            — so spending to exactly 100% still yields occasional 429s.
        max_block: Longest a single acquire may wait for capacity. When the
            required wait is longer, :class:`RateLimited` is raised at once
            (no sleeping) so the caller can report a retry time.
    """

    def __init__(
        self,
        tokens_per_minute: int,
        tokens_per_day: int = 0,
        *,
        initial_estimate: int = 4000,
        headroom: float = 0.1,
        max_block: float = 10.0,
        check_every: float = 0.5,
    ) -> None:
        self._tpm = int(tokens_per_minute * (1 - headroom)) if tokens_per_minute else 0
        self._tpd = int(tokens_per_day * (1 - headroom)) if tokens_per_day else 0
        self._max_block = max_block
        self._check_every = check_every

        # (timestamp, tokens), oldest first. Pruned at the 24h boundary, so it
        # holds at most one day of requests.
        self._spend: deque[tuple[float, int]] = deque()
        # Reservations for in-flight requests, keyed by the handle's id, so
        # concurrent workers see each other's pending cost instead of all
        # reading the same stale total and collectively overshooting.
        self._pending: dict[int, int] = {}
        self._next_id = 0

        self._estimate = float(initial_estimate)
        self._observed = 0
        self._lock = threading.Lock()

    @property
    def enabled(self) -> bool:
        return bool(self._tpm or self._tpd)

    # ------------------------------------------------------------- internals
    def _prune(self, now: float) -> None:
        while self._spend and now - self._spend[0][0] > _DAY:
            self._spend.popleft()

    def _spent_since(self, now: float, window: float) -> int:
        cutoff = now - window
        total = 0
        for ts, tokens in reversed(self._spend):
            if ts < cutoff:
                break
            total += tokens
        return total

    def _wait_for_capacity(self, now: float, cost: int) -> tuple[float, bool]:
        """``(seconds until cost fits, daily_is_binding)``; ``(0.0, False)`` if it fits now."""
        pending = sum(self._pending.values())

        if self._tpd:
            daily = self._spent_since(now, _DAY) + pending
            if daily + cost > self._tpd:
                # Capacity returns as the oldest entries age out of the window.
                freed = 0
                need = daily + cost - self._tpd
                for ts, tokens in self._spend:
                    freed += tokens
                    if freed >= need:
                        return max(0.0, (ts + _DAY) - now), True
                # Only in-flight reservations stand in the way; they settle soon
                # but we cannot know when. Report a short, honest retry.
                return _MINUTE, True

        if self._tpm:
            minute = self._spent_since(now, _MINUTE) + pending
            if minute + cost > self._tpm:
                freed = 0
                need = minute + cost - self._tpm
                cutoff = now - _MINUTE
                for ts, tokens in self._spend:
                    if ts < cutoff:
                        continue
                    freed += tokens
                    if freed >= need:
                        return max(0.0, (ts + _MINUTE) - now), False
                return _MINUTE, False

        return 0.0, False

    def _settle(self, rid: int, tokens: int | None, *, observe: bool) -> None:
        with self._lock:
            self._pending.pop(rid, None)
            if tokens is None:
                return
            now = time.monotonic()
            self._prune(now)
            self._spend.append((now, max(0, int(tokens))))
            if observe:
                self._observed += 1
                self._estimate += (tokens - self._estimate) / self._observed

    # ---------------------------------------------------------------- public
    def acquire(self, *, blocking: bool = True) -> Reservation | None:
        """Reserve capacity for one request and return its handle.

        Waits (polling) only while the expected wait fits within ``max_block``;
        otherwise raises :class:`RateLimited` (or :class:`DailyBudgetExhausted`)
        immediately. With ``blocking=False`` returns ``None`` instead of
        waiting or raising when the request does not currently fit.
        """
        if not self.enabled:
            return Reservation(None, 0, 0)

        deadline = time.monotonic() + self._max_block
        while True:
            with self._lock:
                now = time.monotonic()
                self._prune(now)
                cost = int(self._estimate)
                wait, daily = self._wait_for_capacity(now, cost)
                if wait <= 0:
                    self._next_id += 1
                    self._pending[self._next_id] = cost
                    return Reservation(self, self._next_id, cost)

            if not blocking:
                return None
            if now + wait > deadline:
                logger.warning(
                    "Rate limit: %d tokens would exceed the %s budget; failing fast "
                    "(capacity in %.0fs)", cost, "daily" if daily else "minute", wait,
                )
                raise DailyBudgetExhausted(wait) if daily else RateLimited(wait)

            sleep = min(wait, self._check_every, max(0.0, deadline - now))
            time.sleep(sleep)

    async def aacquire(self, *, blocking: bool = True) -> Reservation | None:
        """Async counterpart to :meth:`acquire` (runs it in a worker thread)."""
        import asyncio

        return await asyncio.to_thread(self.acquire, blocking=blocking)

    def pending(self) -> int:
        """Number of unsettled reservations (in-flight requests)."""
        with self._lock:
            return len(self._pending)

    def stats(self) -> dict[str, float]:
        """Current spend against each window — used for logging and metrics."""
        with self._lock:
            now = time.monotonic()
            self._prune(now)
            return {
                "tpm_limit": self._tpm,
                "tpm_spent": self._spent_since(now, _MINUTE),
                "tpd_limit": self._tpd,
                "tpd_spent": self._spent_since(now, _DAY),
                "pending": len(self._pending),
                "avg_tokens_per_request": round(self._estimate),
                "requests": self._observed,
            }


def build_rate_limiter(settings) -> TokenRateLimiter | None:
    """Construct the limiter from settings, or ``None`` when disabled."""
    if not settings.rate_limit_enabled:
        return None
    if not settings.rate_limit_tpm and not settings.rate_limit_tpd:
        return None
    limiter = TokenRateLimiter(
        tokens_per_minute=settings.rate_limit_tpm,
        tokens_per_day=settings.rate_limit_tpd,
        headroom=settings.rate_limit_headroom,
        max_block=settings.rate_limit_max_wait,
    )
    logger.info(
        "Rate limiter active: %d TPM / %d TPD (%.0f%% headroom, max wait %.0fs)",
        settings.rate_limit_tpm,
        settings.rate_limit_tpd,
        settings.rate_limit_headroom * 100,
        settings.rate_limit_max_wait,
    )
    return limiter


# ============================================================================
# Distributed (Redis) limiters
# ============================================================================
#
# With several processes (API replicas, the worker, serve-all) an in-process
# budget is enforced once *per process*, so N processes overspend N-fold. The
# Redis limiter below keeps the same model — a 24h log of (time, tokens) plus
# leases for in-flight requests — in Redis, and does every check-and-reserve
# as ONE Lua script (one command), because Upstash's free tier bills per
# command. A request costs two commands (acquire + settle); nothing polls.
#
# Leases expire (``lease_seconds``), so a process that dies holding one cannot
# block the budget forever.

_ACQUIRE_LUA = """
local now = tonumber(ARGV[1])
local tpm = tonumber(ARGV[2])
local tpd = tonumber(ARGV[3])
local rid = ARGV[4]
local lease = tonumber(ARGV[5])
local init = tonumber(ARGV[6])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - 86400)
local est = tonumber(redis.call('HGET', KEYS[3], 'estimate') or init)
local cost = math.floor(est)
local pend = 0
local p = redis.call('HGETALL', KEYS[2])
for i = 1, #p, 2 do
  local c, exp = string.match(p[i + 1], '^(%d+):([%d%.]+)$')
  if c == nil or tonumber(exp) < now then
    redis.call('HDEL', KEYS[2], p[i])
  else
    pend = pend + tonumber(c)
  end
end
local entries = redis.call('ZRANGEBYSCORE', KEYS[1], now - 86400, '+inf', 'WITHSCORES')
local daily, minute = 0, 0
local list = {}
for i = 1, #entries, 2 do
  local tok = tonumber(string.match(entries[i], ':(%d+)$')) or 0
  local ts = tonumber(entries[i + 1])
  daily = daily + tok
  if ts >= now - 60 then minute = minute + tok end
  list[#list + 1] = {ts, tok}
end
if tpd > 0 and daily + pend + cost > tpd then
  local need = daily + pend + cost - tpd
  local freed = 0
  for _, e in ipairs(list) do
    freed = freed + e[2]
    if freed >= need then return {0, tostring(math.max(0, e[1] + 86400 - now)), 1, cost} end
  end
  return {0, '60', 1, cost}
end
if tpm > 0 and minute + pend + cost > tpm then
  local need = minute + pend + cost - tpm
  local freed = 0
  for _, e in ipairs(list) do
    if e[1] >= now - 60 then
      freed = freed + e[2]
      if freed >= need then return {0, tostring(math.max(0, e[1] + 60 - now)), 0, cost} end
    end
  end
  return {0, '60', 0, cost}
end
redis.call('HSET', KEYS[2], rid, cost .. ':' .. (now + lease))
redis.call('EXPIRE', KEYS[2], 86400)
return {1, '0', 0, cost}
"""

_SETTLE_LUA = """
redis.call('HDEL', KEYS[2], ARGV[1])
local tok = tonumber(ARGV[2])
if tok >= 0 then
  redis.call('ZADD', KEYS[1], ARGV[3], ARGV[1] .. ':' .. tok)
  redis.call('EXPIRE', KEYS[1], 90000)
  if ARGV[4] == '1' then
    local n = math.min(redis.call('HINCRBY', KEYS[3], 'observed', 1), 50)
    local est = tonumber(redis.call('HGET', KEYS[3], 'estimate') or ARGV[5])
    est = est + (tok - est) / n
    redis.call('HSET', KEYS[3], 'estimate', tostring(est))
    redis.call('EXPIRE', KEYS[3], 604800)
  end
end
return 1
"""


def build_redis(url: str):
    """A Redis client that sends no extra per-connection commands."""
    import redis

    return redis.Redis.from_url(
        url,
        decode_responses=True,
        socket_timeout=5,
        socket_connect_timeout=5,
        health_check_interval=0,
        driver_info=None,
        max_connections=20,
    )


class RedisTokenRateLimiter:
    """The global answer-model budget, shared by every process via Redis.

    Same contract as :class:`TokenRateLimiter` (``acquire`` returns a
    :class:`Reservation`). If Redis errors, the request falls back to the
    in-process ``fallback`` limiter rather than failing.
    """

    def __init__(
        self,
        client,
        tokens_per_minute: int,
        tokens_per_day: int = 0,
        *,
        initial_estimate: int = 4000,
        headroom: float = 0.1,
        max_block: float = 10.0,
        lease_seconds: float = 300.0,
        prefix: str = "docent:llm",
        fallback: TokenRateLimiter | None = None,
    ) -> None:
        self._r = client
        self._tpm = int(tokens_per_minute * (1 - headroom)) if tokens_per_minute else 0
        self._tpd = int(tokens_per_day * (1 - headroom)) if tokens_per_day else 0
        self._init = initial_estimate
        self._max_block = max_block
        self._lease = lease_seconds
        self._keys = [f"{prefix}:spend", f"{prefix}:pending", f"{prefix}:est"]
        self._acquire = client.register_script(_ACQUIRE_LUA)
        self._settle_script = client.register_script(_SETTLE_LUA)
        self._fallback = fallback or TokenRateLimiter(
            tokens_per_minute, tokens_per_day, initial_estimate=initial_estimate,
            headroom=headroom, max_block=max_block,
        )

    @property
    def enabled(self) -> bool:
        return bool(self._tpm or self._tpd)

    def acquire(self, *, blocking: bool = True) -> Reservation | None:
        import redis
        import uuid as _uuid

        if not self.enabled:
            return Reservation(None, 0, 0)
        rid = _uuid.uuid4().hex
        deadline = time.time() + self._max_block
        while True:
            now = time.time()
            try:
                ok, wait, daily, cost = self._acquire(
                    keys=self._keys,
                    args=[f"{now:.3f}", self._tpm, self._tpd, rid, self._lease, self._init],
                )
            except redis.RedisError:
                logger.warning("Redis limiter unavailable; using the in-process budget", exc_info=True)
                return self._fallback.acquire(blocking=blocking)
            if int(ok) == 1:
                return Reservation(self, rid, int(cost))
            wait = float(wait)
            if not blocking:
                return None
            if now + wait > deadline:
                raise DailyBudgetExhausted(wait) if int(daily) else RateLimited(wait)
            # One retry after the computed wait (no tight polling: each try is
            # a billed command).
            time.sleep(max(0.05, wait))

    def _settle(self, rid, tokens: int | None, *, observe: bool) -> None:
        import redis

        try:
            self._settle_script(
                keys=self._keys,
                args=[rid, -1 if tokens is None else max(0, int(tokens)), f"{time.time():.3f}",
                      "1" if observe else "0", self._init],
            )
        except redis.RedisError:
            # The lease expires on its own; only the spend record is lost.
            logger.warning("Could not settle reservation in Redis", exc_info=True)

    def pending(self) -> int:
        return int(self._r.hlen(self._keys[1]))

    def stats(self) -> dict[str, float]:
        return {"tpm_limit": self._tpm, "tpd_limit": self._tpd}


# ------------------------------------------------------------ per-user limits
class UserRateLimited(RateLimited):
    """A per-user request limit (USER_RPM / USER_DAILY_QUESTIONS) was hit."""


def _seconds_to_next_minute(now: float) -> float:
    return 60 - (now % 60)


def _seconds_to_utc_midnight(now: float) -> float:
    return 86400 - (now % 86400)


class InProcessUserLimiter:
    """Per-user sliding-minute and per-UTC-day question limits, one process."""

    def __init__(self, rpm: int, daily: int):
        self.rpm = rpm
        self.daily = daily
        self._minute: dict[str, deque[float]] = {}
        self._day: dict[tuple[str, int], int] = {}
        self._lock = threading.Lock()

    def check(self, user_id: str) -> None:
        now = time.time()
        day = int(now // 86400)
        with self._lock:
            q = self._minute.setdefault(user_id, deque())
            while q and now - q[0] >= 60:
                q.popleft()
            if self.rpm and len(q) >= self.rpm:
                raise UserRateLimited(60 - (now - q[0]), "Too many questions this minute.")
            used = self._day.get((user_id, day), 0)
            if self.daily and used >= self.daily:
                raise UserRateLimited(_seconds_to_utc_midnight(now), "Daily question limit reached.")
            q.append(now)
            self._day[(user_id, day)] = used + 1
            # Forget earlier days.
            for key in [k for k in self._day if k[1] != day]:
                del self._day[key]


_USER_LUA = """
local m = tonumber(redis.call('GET', KEYS[1]) or '0')
local d = tonumber(redis.call('GET', KEYS[2]) or '0')
local rpm = tonumber(ARGV[1])
local daily = tonumber(ARGV[2])
if rpm > 0 and m >= rpm then return 1 end
if daily > 0 and d >= daily then return 2 end
redis.call('INCR', KEYS[1])
redis.call('EXPIRE', KEYS[1], 120)
redis.call('INCR', KEYS[2])
redis.call('EXPIRE', KEYS[2], 172800)
return 0
"""


class RedisUserLimiter:
    """Per-user limits in Redis: fixed minute and UTC-day windows, one command."""

    def __init__(self, client, rpm: int, daily: int, *, prefix: str = "docent:u",
                 fallback: InProcessUserLimiter | None = None):
        self._script = client.register_script(_USER_LUA)
        self.rpm = rpm
        self.daily = daily
        self._prefix = prefix
        self._fallback = fallback or InProcessUserLimiter(rpm, daily)

    def check(self, user_id: str) -> None:
        import redis

        if not self.rpm and not self.daily:
            return
        now = time.time()
        minute = int(now // 60)
        day = time.strftime("%Y%m%d", time.gmtime(now))
        keys = [f"{self._prefix}:{user_id}:m:{minute}", f"{self._prefix}:{user_id}:d:{day}"]
        try:
            verdict = int(self._script(keys=keys, args=[self.rpm, self.daily]))
        except redis.RedisError:
            logger.warning("Redis user limiter unavailable; using in-process limits", exc_info=True)
            self._fallback.check(user_id)
            return
        if verdict == 1:
            raise UserRateLimited(_seconds_to_next_minute(now), "Too many questions this minute.")
        if verdict == 2:
            raise UserRateLimited(_seconds_to_utc_midnight(now), "Daily question limit reached.")


def build_limiters(settings, redis_client=None):
    """``(global token limiter | None, per-user limiter)`` from settings."""
    user = (
        RedisUserLimiter(redis_client, settings.user_rpm, settings.user_daily_questions)
        if redis_client is not None
        else InProcessUserLimiter(settings.user_rpm, settings.user_daily_questions)
    )
    if not settings.rate_limit_enabled or not (settings.rate_limit_tpm or settings.rate_limit_tpd):
        return None, user
    if redis_client is None:
        return build_rate_limiter(settings), user
    limiter = RedisTokenRateLimiter(
        redis_client,
        settings.rate_limit_tpm,
        settings.rate_limit_tpd,
        headroom=settings.rate_limit_headroom,
        max_block=settings.rate_limit_max_wait,
    )
    logger.info("Redis rate limiter active: %d TPM / %d TPD", settings.rate_limit_tpm, settings.rate_limit_tpd)
    return limiter, user
