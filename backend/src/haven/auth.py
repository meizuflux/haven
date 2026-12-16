"""Family accounts and opaque, revocable bearer sessions."""

import asyncio
import hashlib
import ipaddress
import os
import re
import secrets
import threading
from contextvars import ContextVar
from datetime import UTC, datetime, timedelta
from typing import Literal
from uuid import uuid4

import apsw
import msgspec
from argon2 import PasswordHasher, Type
from argon2.exceptions import InvalidHashError, VerificationError
from litestar import Request, get, post
from litestar.connection import ASGIConnection
from litestar.exceptions import HTTPException, NotAuthorizedException, PermissionDeniedException
from litestar.handlers.base import BaseRouteHandler
from litestar.middleware import AbstractAuthenticationMiddleware, AuthenticationResult
from litestar.params import JSONBody

from haven.db import connect
from haven.demo_scope import DEMO_RESIDENT_USER_ID
from haven.openapi import BEARER, Registration, Session, User, errors

SESSION_LIFETIME = timedelta(hours=24)
LOGIN_WINDOW = timedelta(minutes=15)
LOGIN_ACCOUNT_LIMIT = 5
LOGIN_IP_LIMIT = 50
REGISTER_WINDOW = LOGIN_WINDOW
REGISTER_IP_LIMIT = 10
_EMAIL = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]+$")


class Credentials(msgspec.Struct, forbid_unknown_fields=True):
    email: str
    password: str


class AuthenticatedUser(msgspec.Struct, frozen=True):
    id: str
    role: Literal["family", "operator"]


_request_user: ContextVar[AuthenticatedUser | None] = ContextVar("haven_request_user", default=None)


def set_request_user(user: AuthenticatedUser | None):
    """Bind an identity for the current demo request, returning a context token."""
    return _request_user.set(user)


def reset_request_user(token) -> None:
    """Restore the identity binding that preceded ``set_request_user``."""
    _request_user.reset(token)


def get_authenticated_user(connection: ASGIConnection) -> AuthenticatedUser:
    scoped_user = _request_user.get()
    if scoped_user is not None:
        return scoped_user
    user = connection.user
    if not isinstance(user, AuthenticatedUser):
        raise NotAuthorizedException("Authentication required.")
    return user


def optional_authenticated_user(connection: ASGIConnection) -> AuthenticatedUser | None:
    """The scoped demo identity, a bearer identity, or None for an anonymous request."""
    scoped_user = _request_user.get()
    if scoped_user is not None:
        return scoped_user
    user = connection.user
    return user if isinstance(user, AuthenticatedUser) else None


def authenticated_guard(connection: ASGIConnection, _: BaseRouteHandler) -> None:
    get_authenticated_user(connection)


def operator_guard(connection: ASGIConnection, _: BaseRouteHandler) -> None:
    if get_authenticated_user(connection).role != "operator":
        raise PermissionDeniedException("Operator access required.")


def family_account_guard(connection: ASGIConnection, _: BaseRouteHandler) -> None:
    user = get_authenticated_user(connection)
    if user.role != "family":
        raise PermissionDeniedException("Only family accounts can create their own family profile.")
    if user.id == DEMO_RESIDENT_USER_ID:
        raise PermissionDeniedException(
            "The anonymous demo resident already has a household profile and cannot create another."
        )


def _trusted_proxy_entries() -> tuple[str, ...]:
    raw = os.environ.get("TRUSTED_PROXIES", "")
    return tuple(entry.strip() for entry in raw.split(",") if entry.strip())


def _is_trusted_proxy(address: str) -> bool:
    entries = _trusted_proxy_entries()
    if not entries:
        return False
    candidate = address.strip().strip('"')
    try:
        ip = ipaddress.ip_address(candidate)
    except ValueError:
        ip = None
    for entry in entries:
        if entry == "*":
            return True
        if ip is not None:
            try:
                if "/" in entry:
                    if ip in ipaddress.ip_network(entry, strict=False):
                        return True
                elif ip == ipaddress.ip_address(entry):
                    return True
            except ValueError:
                pass
        if candidate.lower() == entry.lower():
            return True
    return False


def _peer_host(request: Request) -> str:
    client = request.client
    return client.host if client is not None else "unknown"


def client_address(request: Request) -> str:
    """Client address, honoring X-Forwarded-For only from configured trusted proxies."""
    peer = _peer_host(request)
    if not _is_trusted_proxy(peer):
        return peer
    forwarded = request.headers.get("x-forwarded-for", "")
    candidates = [
        candidate.strip().strip('"') for candidate in forwarded.split(",") if candidate.strip()
    ]
    if candidates:
        for candidate in reversed(candidates):
            if not _is_trusted_proxy(candidate):
                return candidate
        return candidates[0]
    real_ip = request.headers.get("x-real-ip", "").strip()
    return real_ip or peer


def request_is_https(request: Request) -> bool:
    """Whether the browser used HTTPS, including a trusted proxy's forwarded scheme."""
    if request.url.scheme == "https":
        return True
    if not _is_trusted_proxy(_peer_host(request)):
        return False
    forwarded_proto = request.headers.get("x-forwarded-proto", "")
    if forwarded_proto:
        return forwarded_proto.split(",")[0].strip().lower() == "https"
    forwarded = request.headers.get("forwarded", "")
    if forwarded:
        first = forwarded.split(",")[0]
        for part in first.split(";"):
            key, _, value = part.strip().partition("=")
            if key.lower() == "proto":
                return value.strip().strip('"').lower() == "https"
    return False


def now() -> datetime:
    return datetime.now(UTC)


def timestamp(value: datetime) -> str:
    return value.isoformat(timespec="microseconds").replace("+00:00", "Z")


def normalize_email(email: str) -> str:
    email = email.strip().lower()
    if len(email) > 254 or not _EMAIL.fullmatch(email):
        raise HTTPException(
            status_code=400,
            detail="Enter a valid email address.",
            extra={"code": "invalid_request"},
        )
    return email


_PASSWORD_HASHER = PasswordHasher(type=Type.ID)
try:
    _PASSWORD_HASH_CONCURRENCY = max(
        1, min(int(os.environ.get("PASSWORD_HASH_CONCURRENCY", "4")), 64)
    )
except ValueError:
    _PASSWORD_HASH_CONCURRENCY = 4
_PASSWORD_HASH_SLOTS = threading.BoundedSemaphore(_PASSWORD_HASH_CONCURRENCY)


def hash_password(password: str) -> str:
    with _PASSWORD_HASH_SLOTS:
        return _PASSWORD_HASHER.hash(password)


def verify_password(password: str, encoded: str) -> bool:
    if not encoded.startswith("$argon2id$"):
        return False
    try:
        with _PASSWORD_HASH_SLOTS:
            return _PASSWORD_HASHER.verify(encoded, password)
    except InvalidHashError, VerificationError:
        return False


# Equalize the expensive password verification path for unknown accounts.
_DUMMY_HASH = hash_password("not-a-real-password")


def require_password(password: str, *, registration: bool = False) -> None:
    if len(password.encode("utf-8")) > 1024 or (registration and len(password) < 8):
        raise HTTPException(
            status_code=400,
            detail="Password must be at least 8 characters and at most 1024 bytes.",
            extra={"code": "invalid_request"},
        )


async def user_info(connection: apsw.AsyncConnection, user: AuthenticatedUser) -> User:
    family = await (
        await connection.execute("SELECT id FROM families WHERE owner_user_id = ?", (user.id,))
    ).fetchone()
    return User(
        id=user.id,
        role=user.role,
        family_id=family[0] if family else None,
    )


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


async def authenticate_digest(digest: str, connection: apsw.AsyncConnection) -> AuthenticatedUser:
    user = await (
        await connection.execute(
            "SELECT u.id, u.role FROM sessions s JOIN users u ON u.id = s.user_id "
            "WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ?",
            (digest, timestamp(now())),
        )
    ).fetchone()
    if user is None:
        raise HTTPException(
            status_code=401, detail="Authentication required.", extra={"code": "unauthorized"}
        )
    return AuthenticatedUser(id=user[0], role=user[1])


async def authenticate(
    authorization: str, connection: apsw.AsyncConnection
) -> tuple[AuthenticatedUser, str]:
    parts = authorization.split()
    if len(parts) != 2 or parts[0].lower() != "bearer" or len(parts[1]) > 256:
        raise HTTPException(
            status_code=401, detail="Authentication required.", extra={"code": "unauthorized"}
        )
    digest = token_hash(parts[1])
    user = await authenticate_digest(digest, connection)
    return user, digest


class DatabaseTokenAuthMiddleware(AbstractAuthenticationMiddleware):
    """Resolve optional opaque bearer tokens into Litestar's request user/auth."""

    async def authenticate_request(self, connection: ASGIConnection) -> AuthenticationResult:
        # Demo routes use their own scoped cookie and disposable database. Never resolve a
        # bearer token against the application database for them, and never let a normal token
        # grant access to the demo surface.
        path = connection.scope.get("path", "")
        if path == "/api/demo" or path.startswith("/api/demo/"):
            return AuthenticationResult(user=None, auth=None)
        authorization = connection.headers.get("authorization", "")
        if not authorization:
            return AuthenticationResult(user=None, auth=None)
        async with connect() as db_connection:
            user, digest = await authenticate(authorization, db_connection)
        return AuthenticationResult(user=user, auth=digest)


async def check_login_limit(connection: apsw.AsyncConnection, email: str, client: str) -> None:
    """Reject a login when the account or client failure count reached its limit."""
    current = now()
    cutoff = timestamp(current - LOGIN_WINDOW)
    keys = ["email:" + token_hash(email), "ip:" + token_hash(client)]
    for key, limit in zip(keys, (LOGIN_ACCOUNT_LIMIT, LOGIN_IP_LIMIT)):
        row = await (
            await connection.execute(
                "SELECT attempts FROM login_attempts WHERE key = ? AND window_start > ?",
                (key, cutoff),
            )
        ).fetchone()
        if row and row[0] >= limit:
            raise HTTPException(
                status_code=429,
                detail="Too many login attempts. Try again later.",
                extra={"code": "rate_limited"},
            )


async def record_login_failure(
    connection: apsw.AsyncConnection, email: str, client: str
) -> None:
    """Count only failed login attempts, atomically across workers."""
    current = now()
    keys = ["email:" + token_hash(email), "ip:" + token_hash(client)]
    await connection.execute("BEGIN IMMEDIATE")
    try:
        await connection.execute(
            "DELETE FROM login_attempts WHERE window_start <= ?",
            (timestamp(current - LOGIN_WINDOW),),
        )
        for key in keys:
            await connection.execute(
                "INSERT INTO login_attempts (key, window_start, attempts) VALUES (?, ?, 1) "
                "ON CONFLICT(key) DO UPDATE SET attempts = attempts + 1",
                (key, timestamp(current)),
            )
        await connection.execute("COMMIT")
    except BaseException:
        await connection.execute("ROLLBACK")
        raise


async def consume_registration_limit(
    connection: apsw.AsyncConnection, client: str
) -> None:
    """Limit account creation attempts per client address across workers."""
    current = now()
    key = "register:ip:" + token_hash(client)
    await connection.execute("BEGIN IMMEDIATE")
    try:
        await connection.execute(
            "DELETE FROM login_attempts WHERE key LIKE 'register:%' AND window_start <= ?",
            (timestamp(current - REGISTER_WINDOW),),
        )
        row = await (
            await connection.execute(
                "SELECT attempts FROM login_attempts WHERE key = ? AND window_start > ?",
                (key, timestamp(current - REGISTER_WINDOW)),
            )
        ).fetchone()
        if row and row[0] >= REGISTER_IP_LIMIT:
            raise HTTPException(
                status_code=429,
                detail="Too many registration attempts. Try again later.",
                extra={"code": "rate_limited"},
            )
        await connection.execute(
            "INSERT INTO login_attempts (key, window_start, attempts) VALUES (?, ?, 1) "
            "ON CONFLICT(key) DO UPDATE SET attempts = attempts + 1",
            (key, timestamp(current)),
        )
        await connection.execute("COMMIT")
    except BaseException:
        await connection.execute("ROLLBACK")
        raise


@post(
    "/register",
    responses=errors(400, 409, 429, 500),
    description="Register a family account. Passwords must be at least 8 characters and at most 1024 UTF-8 bytes.",
)
async def register(data: JSONBody[Credentials], request: Request) -> Registration:
    email = normalize_email(data.email)
    require_password(data.password, registration=True)
    client = client_address(request)
    async with connect() as connection:
        await consume_registration_limit(connection, client)
        existing = await (
            await connection.execute("SELECT 1 FROM users WHERE email = ?", (email,))
        ).fetchone()
    if existing is not None:
        raise HTTPException(
            status_code=409,
            detail="An account with this email already exists.",
            extra={"code": "email_in_use"},
        )
    user_id = "user_" + uuid4().hex
    password_hash = await asyncio.to_thread(hash_password, data.password)
    try:
        async with connect() as connection:
            await connection.execute(
                "INSERT INTO users (id, email, password_hash, role, created_at) VALUES (?, ?, ?, 'family', ?)",
                (user_id, email, password_hash, timestamp(now())),
            )
    except apsw.ConstraintError:
        raise HTTPException(
            status_code=409,
            detail="An account with this email already exists.",
            extra={"code": "email_in_use"},
        )
    return {"user_id": user_id, "role": "family"}


@post(
    "/login",
    status_code=200,
    responses=errors(400, 401, 429, 500),
    description="Sign in and receive an opaque bearer token valid for 24 hours.",
)
async def login(data: JSONBody[Credentials], request: Request) -> Session:
    email = normalize_email(data.email)
    require_password(data.password)
    client = client_address(request)
    async with connect() as connection:
        await check_login_limit(connection, email, client)
        user = await (
            await connection.execute(
                "SELECT id, role, password_hash FROM users WHERE email = ?", (email,)
            )
        ).fetchone()
        valid = await asyncio.to_thread(
            verify_password, data.password, user[2] if user else _DUMMY_HASH
        )
        if not user or not valid:
            await record_login_failure(connection, email, client)
            raise HTTPException(
                status_code=401,
                detail="Invalid email or password.",
                extra={"code": "invalid_credentials"},
            )
        token = secrets.token_urlsafe(32)
        expires = timestamp(now() + SESSION_LIFETIME)
        async with connection:
            await connection.execute(
                "INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)",
                ("session_" + uuid4().hex, user[0], token_hash(token), expires),
            )
            await connection.execute(
                "DELETE FROM login_attempts WHERE key = ?", ("email:" + token_hash(email),)
            )
            info = await user_info(connection, AuthenticatedUser(id=user[0], role=user[1]))
        return Session(
            access_token=token,
            token_type="Bearer",
            expires_at=expires,
            user=info,
        )


@get("/me", security=BEARER, guards=[authenticated_guard], responses=errors(401, 500))
async def me(request: Request) -> User:
    async with connect() as connection:
        return await user_info(connection, get_authenticated_user(request))


@post(
    "/logout",
    status_code=204,
    security=BEARER,
    guards=[authenticated_guard],
    responses=errors(401, 500),
)
async def logout(request: Request) -> None:
    async with connect() as connection, connection:
        get_authenticated_user(request)
        await connection.execute(
            "UPDATE sessions SET revoked_at = ? WHERE token_hash = ?",
            (timestamp(now()), request.auth),
        )
