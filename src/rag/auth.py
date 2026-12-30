"""Authentication (Supabase JWTs) and roles (``docent.profiles``).

``AUTH_MODE=supabase``: every route except health needs
``Authorization: Bearer <access token>``. Tokens are verified locally with the
project's asymmetric signing key, fetched from
``{SUPABASE_URL}/auth/v1/.well-known/jwks.json`` and cached by
:class:`jwt.PyJWKClient`: ES256 only, ``aud == "authenticated"``,
``iss == {SUPABASE_URL}/auth/v1`` and ``exp`` required.

``AUTH_MODE=dev``: no token; every request is a fixed admin. Refused when
``ENV=prod`` (see :mod:`rag.config`).

Roles live in ``docent.profiles``. A profile is created the first time a user
is seen, as ``admin`` when the email is in ``ADMIN_EMAILS`` and ``member``
otherwise, together with the user's first library, "My library". Later role
changes go through the admin API. The platform role says nothing about
libraries: access to those comes only from library ownership or membership.
"""

import logging
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

import jwt
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session, sessionmaker

from rag.config import Settings
from rag.db.models import Profile
from rag.library import Actor, bootstrap_library

logger = logging.getLogger(__name__)

DEV_USER_ID = uuid.UUID("00000000-0000-0000-0000-000000000001")
DEV_USER_EMAIL = "dev@localhost"
_SEEN_EVERY = timedelta(minutes=5)


class AuthError(Exception):
    """Missing or invalid credentials (HTTP 401, generic message)."""


@dataclass(frozen=True)
class CurrentUser:
    user_id: uuid.UUID
    email: str
    role: str

    @property
    def is_admin(self) -> bool:
        return self.role == "admin"

    @property
    def actor(self) -> Actor:
        return Actor(self.user_id, self.email)


class TokenVerifier:
    """Verifies Supabase access tokens against the project's JWKS."""

    def __init__(self, settings: Settings, jwk_client: jwt.PyJWKClient | None = None):
        self.issuer = f"{settings.supabase_url}/auth/v1"
        self.audience = settings.jwt_audience
        self.jwk_client = jwk_client or jwt.PyJWKClient(
            f"{self.issuer}/.well-known/jwks.json",
            cache_jwk_set=True,
            lifespan=settings.jwks_cache_seconds,
            timeout=10,
        )

    def verify(self, token: str) -> dict:
        try:
            key = self.jwk_client.get_signing_key_from_jwt(token)
            claims = jwt.decode(
                token,
                key.key,
                algorithms=["ES256"],
                audience=self.audience,
                issuer=self.issuer,
                options={"require": ["exp", "sub", "aud", "iss"]},
            )
        except (jwt.PyJWTError, ValueError) as exc:
            logger.info("Token rejected: %s", type(exc).__name__)
            raise AuthError from exc
        try:
            uuid.UUID(str(claims["sub"]))
        except ValueError as exc:
            raise AuthError from exc
        return claims


def bearer_token(header: str | None) -> str:
    if not header:
        raise AuthError
    scheme, _, token = header.partition(" ")
    if scheme.lower() != "bearer" or not token.strip():
        raise AuthError
    return token.strip()


def ensure_profile(
    sessions: sessionmaker[Session], settings: Settings, user_id: uuid.UUID, email: str,
    *, force_role: str | None = None,
) -> Profile:
    """Load the user's profile, creating it on first sight; refresh last_seen."""
    now = datetime.now(UTC)
    with sessions() as session, session.begin():
        profile = session.get(Profile, user_id)
        if profile is None:
            role = force_role or ("admin" if email.lower() in settings.admin_email_set else "member")
            session.execute(
                pg_insert(Profile)
                .values(user_id=user_id, email=email, role=role, last_seen_at=now)
                .on_conflict_do_nothing(index_elements=["user_id"])
            )
            profile = session.execute(select(Profile).where(Profile.user_id == user_id)).scalar_one()
            logger.info("Profile for %s: %s", user_id, profile.role)
        else:
            if profile.last_seen_at is None or now - profile.last_seen_at > _SEEN_EVERY:
                profile.last_seen_at = now
            if email and profile.email != email:
                profile.email = email
        if not profile.bootstrapped:
            # First sight: give the user their own library ("My library").
            bootstrap_library(session, user_id, profile.email)
            profile.bootstrapped = True
        session.flush()
        session.expunge(profile)
        return profile


class Authenticator:
    def __init__(self, settings: Settings, sessions: sessionmaker[Session],
                 verifier: TokenVerifier | None = None):
        self.settings = settings
        self.sessions = sessions
        self.mode = settings.auth_mode
        self.verifier = verifier
        if self.mode == "supabase" and self.verifier is None:
            if not settings.supabase_url:
                raise RuntimeError("AUTH_MODE=supabase requires SUPABASE_URL.")
            self.verifier = TokenVerifier(settings)

    def authenticate(self, authorization: str | None) -> CurrentUser:
        if self.mode == "dev":
            p = ensure_profile(self.sessions, self.settings, DEV_USER_ID, DEV_USER_EMAIL, force_role="admin")
            return CurrentUser(p.user_id, p.email, p.role)
        claims = self.verifier.verify(bearer_token(authorization))
        user_id = uuid.UUID(str(claims["sub"]))
        email = str(claims.get("email") or "")
        p = ensure_profile(self.sessions, self.settings, user_id, email)
        return CurrentUser(p.user_id, p.email, p.role)
