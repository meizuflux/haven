"""Async SQLite connections using APSW."""

import asyncio
import os
from contextlib import asynccontextmanager
from contextvars import ContextVar
from pathlib import Path

import apsw

SCHEMA = Path(__file__).with_name("schema.sql")
_request_database: ContextVar[Path | None] = ContextVar("haven_request_database", default=None)


def set_request_database(path: Path | None):
    """Bind the current request to a database, returning a context token."""
    return _request_database.set(path)


def reset_request_database(token) -> None:
    """Restore the database binding that preceded ``set_request_database``."""
    _request_database.reset(token)


def application_database_path() -> Path:
    """The configured application database, ignoring any request-local demo binding."""
    return Path(os.environ.get("DATABASE_PATH", "disaster_response.sqlite3")).expanduser()


def database_path() -> Path:
    """The database for the current request, or the application database."""
    return _request_database.get() or application_database_path()


def paths_alias(first: Path, second: Path) -> bool:
    """Whether two paths can refer to the same file (resolved path, samefile, or inode)."""
    try:
        resolved_first = first.expanduser().resolve(strict=False)
        resolved_second = second.expanduser().resolve(strict=False)
    except (OSError, RuntimeError):
        resolved_first = resolved_second = None
    if resolved_first is not None and resolved_first == resolved_second:
        return True
    try:
        if os.path.samefile(first, second):
            return True
    except OSError:
        pass
    try:
        first_stat = first.stat()
        second_stat = second.stat()
    except OSError:
        return False
    return (first_stat.st_dev, first_stat.st_ino) == (second_stat.st_dev, second_stat.st_ino)


def demo_database_path() -> Path | None:
    """The isolated disposable demo database, or None when demo reads are not configured."""
    value = os.environ.get("DEMO_DATABASE_PATH", "").strip()
    if not value:
        return None
    candidate = Path(value).expanduser()
    if paths_alias(candidate, application_database_path()):
        # The public demo and protected demo sessions must never expose or mutate the
        # application database, even through a symlink or hardlink alias.
        return None
    return candidate


@asynccontextmanager
async def connect_to(path: Path, *, readonly: bool = False):
    if readonly:
        connection = await apsw.Connection.as_async(str(path), flags=apsw.SQLITE_OPEN_READONLY)
    else:
        connection = await apsw.Connection.as_async(str(path))
    try:
        # A two-pool reassignment may spend five seconds optimizing each pool.
        await connection.set_busy_timeout(15000)
        await connection.execute("PRAGMA foreign_keys = ON")
        yield connection
    finally:
        await connection.aclose()


@asynccontextmanager
async def connect():
    async with connect_to(database_path()) as connection:
        yield connection


async def initialize_schema() -> None:
    """Create tables declared in the base schema without application reconciliation."""
    schema = await asyncio.to_thread(SCHEMA.read_text, encoding="utf-8")
    async with connect() as connection:
        await connection.execute("BEGIN IMMEDIATE")
        try:
            async for _ in await connection.execute(schema):
                pass
            await connection.execute("COMMIT")
        except BaseException:
            await connection.execute("ROLLBACK")
            raise
