"""Ephemeral, request-scoped SQLite copies for the anonymous browser demo.

Each browser profile receives one opaque, HttpOnly cookie bound to a private
copy of the verified, read-only demo seed. Protected demo handlers run against
that copy only: the request-scoped database and identity are bound by the
middleware, so reads, writes and allocation share the same SQLite connection
target and a missing or expired cookie can never fall back to application data.
The seed is snapshotted with SQLite's online backup API, verified before and
after the copy, and never opened for writing.

Each server process owns one private ``instance-<pid>-<token>`` directory
under ``DEMO_SESSION_DIR`` and writes only there. Startup cleanup discards this
process's snapshots and prunes only instance trees whose owning Haven process
is provably gone, so parallel servers cannot delete each other's files. The
registry, locks and cleanup are process-local; run a single API worker.
"""

import asyncio
import json
import os
import secrets
import shutil
import stat
import subprocess
import tempfile
import time
from dataclasses import dataclass
from http.cookies import SimpleCookie
from pathlib import Path

import apsw
from litestar import Request, Response, post
from litestar.exceptions import HTTPException

from haven.auth import (
    AuthenticatedUser,
    request_is_https,
    reset_request_user,
    set_request_user,
)
from haven.db import demo_database_path, paths_alias, reset_request_database, set_request_database
from haven.demo_data import DEMO_DISASTER_ID, DEMO_SEED_VERSION
from haven.demo_scope import (
    DEMO_COOKIE,
    DEMO_MUTATION_HEADER,
    DEMO_OPERATOR_PREFIX,
    DEMO_OPERATOR_USER_ID,
    DEMO_PREFIX,
    DEMO_RESET_PATH,
    DEMO_RESIDENT_PREFIX,
    DEMO_RESIDENT_USER_ID,
    DEMO_SESSION_PATH,
)


def _process_start_time(pid: int) -> int | None:
    """Return a stable process start time, used to detect PID reuse."""
    try:
        raw = Path(f"/proc/{pid}/stat").read_bytes()
    except OSError:
        raw = None
    if raw is not None:
        try:
            # The comm field is parenthesised and may itself contain spaces or parentheses.
            fields = raw.rsplit(b")", 1)[1].split()
            return int(fields[19])
        except IndexError, ValueError:
            return None
    if pid <= 0:
        return None
    # macOS and other Unix systems without procfs: parse ps' stable start timestamp.
    try:
        result = subprocess.run(
            ["ps", "-o", "lstart=", "-p", str(pid)],
            capture_output=True,
            check=False,
            env={**os.environ, "LC_ALL": "C"},
            text=True,
            timeout=2,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    text = " ".join(result.stdout.split())
    if result.returncode != 0 or not text:
        return None
    try:
        return int(time.mktime(time.strptime(text, "%a %b %d %H:%M:%S %Y")))
    except (OverflowError, ValueError):
        return None


DEFAULT_IDLE_SECONDS = 60 * 60
DEFAULT_MAX_SESSIONS = 32
_SAFE_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})
_MAX_TOKEN_LENGTH = 128
_INSTANCE_PREFIX = "instance-"
_INSTANCE_MARKER = "haven-demo-instance.json"
_INSTANCE_MARKER_KIND = "haven-demo-session-instance"
_SESSION_PREFIX = "session-"
_MAX_STALE_INSTANCE_CLEANUP = 32
_PROCESS_TOKEN = secrets.token_hex(8)


@dataclass
class Session:
    token: str
    path: Path
    created: float
    touched: float
    lock: asyncio.Lock


_sessions: dict[str, Session] = {}
_pending_sessions = 0
_registry_lock = asyncio.Lock()


def _fail(code: str, message: str, status: int = 404) -> HTTPException:
    return HTTPException(status_code=status, detail=message, extra={"code": code})


def _setting(name: str, default: int, minimum: int, maximum: int) -> int:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        return min(max(int(raw), minimum), maximum)
    except ValueError:
        return default


def _idle_seconds() -> int:
    return _setting("DEMO_SESSION_IDLE_SECONDS", DEFAULT_IDLE_SECONDS, 1, 24 * 60 * 60)


def _max_sessions() -> int:
    return _setting("DEMO_SESSION_MAX", DEFAULT_MAX_SESSIONS, 1, 1024)


def _application_path() -> Path:
    return Path(os.environ.get("DATABASE_PATH", "disaster_response.sqlite3")).expanduser()


def _session_root() -> Path:
    """A user-private directory for disposable snapshots, created safely."""
    configured = os.environ.get("DEMO_SESSION_DIR", "").strip()
    root = (
        Path(configured).expanduser()
        if configured
        else Path(tempfile.gettempdir()) / f"haven-demo-sessions-{os.getuid()}"
    )
    try:
        if root.is_symlink():
            raise OSError("session directory must not be a symlink")
        resolved = root.resolve(strict=False)
        protected = [_application_path()]
        seed = demo_database_path()
        if seed is not None:
            protected.append(seed)
        for path in protected:
            candidate = path.expanduser().resolve(strict=False)
            if candidate == resolved or resolved in candidate.parents:
                # Cleanup removes disposable copies below this directory; never let a
                # misconfiguration point it at the seed or application database.
                raise OSError("session directory contains a protected database")
        root.mkdir(mode=0o700, parents=True, exist_ok=True)
        info = os.lstat(root)
        if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid():
            raise OSError("session directory must be an owned directory")
        root.chmod(0o700)
    except (OSError, RuntimeError) as exc:
        raise _fail("demo_unavailable", "Demo session storage is unavailable.", 503) from exc
    return root


def _pid_alive(pid: int) -> bool:
    if pid <= 0:
        return False
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False
    return True


def _owned_entry(path: Path, parent: Path) -> bool:
    """Whether this path is an owned, non-symlink child of an expected directory."""
    try:
        info = os.lstat(path)
    except OSError:
        return False
    return (
        (stat.S_ISDIR(info.st_mode) or stat.S_ISREG(info.st_mode))
        and info.st_uid == os.getuid()
        and path.parent == parent
    )


def _owned_directory(path: Path, parent: Path) -> bool:
    try:
        info = os.lstat(path)
    except OSError:
        return False
    return stat.S_ISDIR(info.st_mode) and info.st_uid == os.getuid() and path.parent == parent


def _read_instance_marker(directory: Path) -> dict[str, object] | None:
    marker = directory / _INSTANCE_MARKER
    try:
        info = os.lstat(marker)
    except OSError:
        return None
    if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_size > 4096:
        return None
    try:
        payload = json.loads(marker.read_text(encoding="utf-8"))
    except OSError, ValueError:
        return None
    if not isinstance(payload, dict) or payload.get("kind") != _INSTANCE_MARKER_KIND:
        return None
    return payload


def _write_instance_marker(directory: Path) -> None:
    payload = {
        "kind": _INSTANCE_MARKER_KIND,
        "pid": os.getpid(),
        "start": _process_start_time(os.getpid()),
        "created": int(time.time()),
    }
    marker = directory / _INSTANCE_MARKER
    temporary = directory / f".{_INSTANCE_MARKER}.{secrets.token_hex(4)}"
    try:
        temporary.write_text(json.dumps(payload), encoding="utf-8")
        temporary.chmod(0o600)
        os.replace(temporary, marker)
    finally:
        temporary.unlink(missing_ok=True)


def _instance_directory(root: Path) -> Path:
    """This process's private child of the configured session root."""
    directory = root / f"{_INSTANCE_PREFIX}{os.getpid()}-{_PROCESS_TOKEN}"
    marker_path = directory / _INSTANCE_MARKER
    try:
        directory.mkdir(mode=0o700, exist_ok=True)
        info = os.lstat(directory)
        if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid():
            raise OSError("session instance must be an owned directory")
        directory.chmod(0o700)
        marker = _read_instance_marker(directory)
        start = _process_start_time(os.getpid())
        if marker is None:
            if marker_path.exists() or marker_path.is_symlink():
                raise OSError("session instance marker is invalid")
            _write_instance_marker(directory)
        elif marker.get("pid") != os.getpid() or marker.get("start") != start:
            raise OSError("session instance belongs to another process")
    except OSError as exc:
        raise _fail("demo_unavailable", "Demo session storage is unavailable.", 503) from exc
    return directory


def _remove_own_snapshots(directory: Path) -> None:
    """Remove only session entries this process created in its own instance tree."""
    try:
        entries = list(directory.iterdir())
    except OSError:
        return
    for item in entries:
        if not item.name.startswith(_SESSION_PREFIX) or not _owned_entry(item, directory):
            continue
        if item.is_dir():
            shutil.rmtree(item, ignore_errors=True)
        else:
            item.unlink(missing_ok=True)


def _stale_instance(directory: Path, parent: Path) -> bool:
    """Whether a Haven instance tree provably belongs to a process that is gone."""
    if not directory.name.startswith(_INSTANCE_PREFIX) or not _owned_directory(directory, parent):
        return False
    marker = _read_instance_marker(directory)
    if marker is None:
        return False
    pid = marker.get("pid")
    if not isinstance(pid, int) or isinstance(pid, bool) or pid <= 0 or pid == os.getpid():
        return False
    if not _pid_alive(pid):
        return True
    recorded = marker.get("start")
    current = _process_start_time(pid)
    if isinstance(recorded, int) and not isinstance(recorded, bool) and current is not None:
        # A live PID with a different start time was reused by another program.
        return recorded != current
    # A live PID whose identity cannot be verified is never treated as stale.
    return False


def _remove_stale_instances(parent: Path) -> None:
    """Prune a bounded number of orphaned Haven instance trees, never anything else."""
    try:
        entries = list(parent.iterdir())
    except OSError:
        return
    stale = [entry for entry in entries if _stale_instance(entry, parent)]

    def modified(entry: Path) -> float:
        try:
            return os.lstat(entry).st_mtime
        except OSError:
            return 0.0

    for entry in sorted(stale, key=modified)[:_MAX_STALE_INSTANCE_CLEANUP]:
        if _stale_instance(entry, parent):
            shutil.rmtree(entry, ignore_errors=True)


async def _verified_seed() -> Path:
    """Resolve and verify the immutable demo seed marker before copying it."""
    configured = demo_database_path()
    if configured is None:
        raise _fail("demo_not_configured", "The public demo is not configured.")
    try:
        seed = configured.expanduser().resolve(strict=True)
        application = _application_path().expanduser()
    except (OSError, RuntimeError) as exc:
        raise _fail("demo_not_configured", "The public demo is not configured.") from exc
    if (
        paths_alias(seed, application)
        or seed == application.resolve(strict=False)
        or not seed.is_file()
    ):
        raise _fail("demo_not_configured", "The public demo is not configured.")
    try:
        connection = await apsw.Connection.as_async(str(seed), flags=apsw.SQLITE_OPEN_READONLY)
    except apsw.Error as exc:
        raise _fail("demo_not_configured", "The public demo is not configured.") from exc
    try:
        row = await (
            await connection.execute(
                "SELECT seed_version FROM demo_seed WHERE disaster_id = ?",
                (DEMO_DISASTER_ID,),
            )
        ).fetchone()
    except apsw.Error as exc:
        raise _fail("demo_not_configured", "The public demo is not configured.") from exc
    finally:
        await connection.aclose()
    if row is None or row[0] != DEMO_SEED_VERSION:
        raise _fail("demo_not_configured", "The public demo seed is not supported.")
    return seed


def _snapshot_seed(source: Path, destination: Path) -> None:
    """Copy the seed through SQLite's backup API and verify the snapshot."""
    source_connection = apsw.Connection(str(source), flags=apsw.SQLITE_OPEN_READONLY)
    destination_connection = apsw.Connection(str(destination))
    try:
        backup = destination_connection.backup("main", source_connection, "main")
        try:
            backup.step(-1)
        finally:
            backup.finish()
        row = destination_connection.execute(
            "SELECT seed_version FROM demo_seed WHERE disaster_id = ?",
            (DEMO_DISASTER_ID,),
        ).fetchone()
        if row is None or row[0] != DEMO_SEED_VERSION:
            raise ValueError("snapshot is missing the demo seed marker")
        check = destination_connection.execute("PRAGMA quick_check").fetchone()
        if check is None or check[0] != "ok":
            raise ValueError("snapshot failed its integrity check")
    finally:
        destination_connection.close()
        source_connection.close()


async def _new_session(token: str | None = None, replacing: Session | None = None) -> Session:
    """Create a private snapshot, enforcing the bounded session registry.

    ``replacing`` lets a reset reuse its own slot even when the registry is at
    capacity, so one visitor can never deadlock the only available copy. The
    expensive seed snapshot runs outside the global registry lock, while a
    pending-slot reservation keeps concurrent creates within the capacity limit.
    """
    global _pending_sessions
    seed = await _verified_seed()
    opaque = token or secrets.token_urlsafe(32)
    reserves_slot = replacing is None
    async with _registry_lock:
        _cleanup_locked()
        if replacing is not None and _sessions.get(opaque) is not replacing:
            raise _fail("unauthorized", "Demo session expired or is missing.", 401)
        active = len(_sessions) - (0 if replacing is None else 1) + _pending_sessions
        if active >= _max_sessions():
            raise _fail("demo_busy", "The demo is temporarily at capacity.", 503)
        if reserves_slot:
            _pending_sessions += 1
    directory: Path | None = None
    committed = False
    try:
        try:
            directory = _instance_directory(_session_root()) / f"session-{secrets.token_hex(16)}"
            directory.mkdir(mode=0o700)
            copy = directory / "session.sqlite3"
            await asyncio.to_thread(_snapshot_seed, seed, copy)
            copy.chmod(0o600)
        except BaseException as exc:
            if directory is not None:
                shutil.rmtree(directory, ignore_errors=True)
            if isinstance(exc, (HTTPException, asyncio.CancelledError)):
                raise
            raise _fail("demo_unavailable", "Demo session storage is unavailable.", 503) from exc
        session = Session(opaque, copy, time.monotonic(), time.monotonic(), asyncio.Lock())
        async with _registry_lock:
            if replacing is not None and _sessions.get(opaque) is not replacing:
                raise _fail("unauthorized", "Demo session expired or is missing.", 401)
            if replacing is None and len(_sessions) + _pending_sessions > _max_sessions():
                raise _fail("demo_busy", "The demo is temporarily at capacity.", 503)
            _sessions[opaque] = session
            committed = True
            return session
    finally:
        if directory is not None and not committed:
            shutil.rmtree(directory, ignore_errors=True)
        if reserves_slot:
            async with _registry_lock:
                _pending_sessions -= 1


def _remove_session(session: Session) -> None:
    directory = session.path.parent
    if not directory.name.startswith(_SESSION_PREFIX):
        return
    if not _owned_directory(directory, directory.parent):
        return
    shutil.rmtree(directory, ignore_errors=True)


def _cleanup_locked() -> None:
    """Drop idle sessions that no request currently holds."""
    now = time.monotonic()
    idle = _idle_seconds()
    for token, session in list(_sessions.items()):
        if session.lock.locked() or now - session.touched <= idle:
            continue
        _sessions.pop(token, None)
        _remove_session(session)


async def _acquire(token: str | None) -> Session | None:
    """Lease a session for one request, retrying if reset swaps it underneath."""
    if not token or len(token) > _MAX_TOKEN_LENGTH:
        return None
    while True:
        async with _registry_lock:
            _cleanup_locked()
            session = _sessions.get(token)
        if session is None:
            return None
        await session.lock.acquire()
        try:
            async with _registry_lock:
                if _sessions.get(token) is session:
                    session.touched = time.monotonic()
                    return session
        except BaseException:
            session.lock.release()
            raise
        # A reset replaced this session while we waited; use the replacement.
        session.lock.release()


def _release(session: Session) -> None:
    session.lock.release()


def _session_cookie_header(request: Request, token: str) -> str:
    cookie = SimpleCookie()
    cookie[DEMO_COOKIE] = token
    morsel = cookie[DEMO_COOKIE]
    morsel["max-age"] = str(_idle_seconds())
    morsel["path"] = "/"
    morsel["httponly"] = True
    morsel["samesite"] = "Lax"
    if request_is_https(request):
        morsel["secure"] = True
    return morsel.OutputString()


def _session_response(request: Request, token: str) -> Response:
    response = Response(content=None, status_code=204)
    response.set_cookie(
        DEMO_COOKIE,
        token,
        max_age=_idle_seconds(),
        path="/",
        httponly=True,
        samesite="lax",
        secure=request_is_https(request),
    )
    response.headers["cache-control"] = "no-store"
    return response


@post(
    "/demo/session",
    include_in_schema=False,
    description="Create or resume this browser profile's isolated demo session.",
)
async def create_demo_session(request: Request) -> Response:
    existing = await _acquire(request.cookies.get(DEMO_COOKIE))
    if existing is None:
        session = await _new_session()
    else:
        try:
            session = existing
        finally:
            _release(existing)
    return _session_response(request, session.token)


@post(
    "/demo/session/reset",
    include_in_schema=False,
    description="Replace only this browser profile's demo snapshot with a fresh seed copy.",
)
async def reset_demo_session(request: Request) -> Response:
    token = request.cookies.get(DEMO_COOKIE)
    old = await _acquire(token)
    if old is None:
        raise _fail("unauthorized", "Demo session expired or is missing.", 401)
    try:
        replacement = await _new_session(token=token, replacing=old)
    finally:
        _release(old)
    _remove_session(old)
    return _session_response(request, replacement.token)


def _send_error(status: int, code: str, message: str) -> tuple[bytes, list[tuple[bytes, bytes]]]:
    body = json.dumps({"error": {"code": code, "message": message}}).encode("utf-8")
    headers = [
        (b"content-type", b"application/json"),
        (b"cache-control", b"no-store"),
        (b"content-length", str(len(body)).encode("ascii")),
    ]
    return body, headers


def _mutation_allowed(scope: dict, request: Request) -> bool:
    if request.headers.get(DEMO_MUTATION_HEADER) != "1":
        return False
    site = request.headers.get("sec-fetch-site")
    if site is not None:
        # Browsers classify the request before a development proxy rewrites Host.
        # Accept first-party fetches and reject cross-site or same-site ones.
        return site in {"same-origin", "none"}
    origin = request.headers.get("origin")
    if origin is None:
        # Non-browser clients and same-origin form posts may omit Origin. The custom
        # header above still cannot be sent cross-origin without a CORS preflight.
        return True
    host = request.headers.get("host")
    if not host:
        return False
    expected = f"{scope.get('scheme', 'http')}://{host}"
    return origin.rstrip("/").lower() == expected.lower()


class DemoScopeMiddleware:
    """Fail closed for demo paths and bind a scoped identity plus database."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        path = scope.get("path", "")
        if not path.startswith(DEMO_PREFIX) and path != DEMO_SESSION_PATH:
            await self.app(scope, receive, send)
            return
        request = Request(scope)
        method = scope.get("method", "GET").upper()
        if method not in _SAFE_METHODS and not _mutation_allowed(scope, request):
            body, headers = _send_error(
                403, "forbidden", "The demo mutation header or same origin is missing."
            )
            await send({"type": "http.response.start", "status": 403, "headers": headers})
            await send({"type": "http.response.body", "body": body})
            return
        if path in (DEMO_SESSION_PATH, DEMO_RESET_PATH):
            await self.app(scope, receive, send)
            return
        if not (path.startswith(DEMO_OPERATOR_PREFIX) or path.startswith(DEMO_RESIDENT_PREFIX)):
            # The remaining demo namespace is the public, read-only preview surface.
            if method not in {"GET", "HEAD"}:
                body, headers = _send_error(
                    405, "method_not_allowed", "The public demo surface is read-only."
                )
                await send({"type": "http.response.start", "status": 405, "headers": headers})
                await send({"type": "http.response.body", "body": body})
                return
            await self.app(scope, receive, send)
            return
        session = await _acquire(request.cookies.get(DEMO_COOKIE))
        if session is None:
            body, headers = _send_error(401, "unauthorized", "Demo session expired or is missing.")
            await send({"type": "http.response.start", "status": 401, "headers": headers})
            await send({"type": "http.response.body", "body": body})
            return
        resident = path.startswith(DEMO_RESIDENT_PREFIX)
        user = AuthenticatedUser(
            id=DEMO_RESIDENT_USER_ID if resident else DEMO_OPERATOR_USER_ID,
            role="family" if resident else "operator",
        )
        database_token = set_request_database(session.path)
        user_token = set_request_user(user)

        refreshed_cookie = _session_cookie_header(request, session.token).encode("latin-1")

        async def send_private(message):
            if message["type"] == "http.response.start":
                headers = [
                    (key, value)
                    for key, value in message.get("headers", [])
                    if key.lower() != b"cache-control"
                    and not (
                        key.lower() == b"set-cookie"
                        and value.lower().startswith(DEMO_COOKIE.encode("latin-1") + b"=")
                    )
                ]
                headers.append((b"cache-control", b"no-store"))
                headers.append((b"set-cookie", refreshed_cookie))
                message = {**message, "headers": headers}
            await send(message)

        try:
            await self.app(scope, receive, send_private)
        finally:
            reset_request_user(user_token)
            reset_request_database(database_token)
            _release(session)


async def cleanup_demo_sessions() -> None:
    """Drop this process's snapshots and prune only provably stale Haven orphans."""
    _sessions.clear()
    try:
        root = _session_root()
    except HTTPException:
        return
    try:
        own = _instance_directory(root)
    except HTTPException:
        own = None
    if own is not None:
        _remove_own_snapshots(own)
    _remove_stale_instances(root)
