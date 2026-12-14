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


def database_path() -> Path:
    """The database for the current request, or the application database."""
    return _request_database.get() or Path(
        os.environ.get("DATABASE_PATH", "disaster_response.sqlite3")
    )


def demo_database_path() -> Path | None:
    """The isolated disposable demo database, or None when demo reads are not configured."""
    value = os.environ.get("DEMO_DATABASE_PATH", "").strip()
    return Path(value) if value else None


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
        async for _ in await connection.execute(schema):
            pass
