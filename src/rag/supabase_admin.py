"""Supabase Auth admin API (GoTrue), called with the secret key.

Only the endpoints the admin screens need: list, create (with a password),
invite link (``generate_link`` type ``invite``; no SMTP needed, the admin
copies the link), and delete.
"""

import logging
from typing import Any, Protocol

import httpx

logger = logging.getLogger(__name__)


class AdminApiError(RuntimeError):
    def __init__(self, status: int, message: str):
        self.status = status
        super().__init__(message)


class UserAdmin(Protocol):
    def list_users(self) -> list[dict[str, Any]]: ...

    def create_user(self, email: str, password: str) -> dict[str, Any]: ...

    def invite_link(self, email: str, redirect_to: str) -> tuple[dict[str, Any], str]: ...

    def delete_user(self, user_id: str) -> None: ...


class SupabaseUserAdmin:
    def __init__(self, url: str, secret_key: str, *, timeout: float = 20.0,
                 transport: httpx.BaseTransport | None = None):
        self._base = f"{url.rstrip('/')}/auth/v1/admin"
        self._client = httpx.Client(
            timeout=timeout,
            transport=transport,
            headers={"apikey": secret_key, "Authorization": f"Bearer {secret_key}"},
        )

    @staticmethod
    def _check(resp: httpx.Response, what: str) -> None:
        if resp.status_code < 400:
            return
        msg = ""
        try:
            body = resp.json()
            msg = str(body.get("msg") or body.get("message") or body.get("error_description") or "")
        except ValueError:
            pass
        logger.warning("Supabase admin %s failed: HTTP %s %s", what, resp.status_code, msg[:200])
        raise AdminApiError(resp.status_code, msg or f"Supabase admin {what} failed.")

    def list_users(self) -> list[dict[str, Any]]:
        users: list[dict[str, Any]] = []
        page = 1
        while True:
            resp = self._client.get(f"{self._base}/users", params={"page": page, "per_page": 200})
            self._check(resp, "list users")
            batch = resp.json().get("users", [])
            users.extend(batch)
            if len(batch) < 200 or page >= 50:
                return users
            page += 1

    def create_user(self, email: str, password: str) -> dict[str, Any]:
        resp = self._client.post(
            f"{self._base}/users", json={"email": email, "password": password, "email_confirm": True}
        )
        self._check(resp, "create user")
        return resp.json()

    def invite_link(self, email: str, redirect_to: str) -> tuple[dict[str, Any], str]:
        resp = self._client.post(
            f"{self._base}/generate_link",
            json={"type": "invite", "email": email, "redirect_to": redirect_to},
        )
        self._check(resp, "generate link")
        body = resp.json()
        user = body.get("user") if isinstance(body.get("user"), dict) else body
        link = body.get("action_link") or (body.get("properties") or {}).get("action_link") or ""
        if not link:
            raise AdminApiError(502, "Supabase returned no invite link.")
        return user, link

    def delete_user(self, user_id: str) -> None:
        resp = self._client.delete(f"{self._base}/users/{user_id}")
        if resp.status_code == 404:
            return
        self._check(resp, "delete user")
