"""Create an operator locally; never put credentials in command-line arguments."""

import asyncio
from getpass import getpass
from uuid import uuid4

import apsw
from litestar.exceptions import HTTPException

from haven.auth import hash_password, normalize_email, now, require_password, timestamp
from haven.db import connect
from haven.startup import initialize_database


async def main() -> None:
    try:
        email = normalize_email(await asyncio.to_thread(input, "Operator email: "))
    except HTTPException as exc:
        raise SystemExit(exc.detail) from None
    password = await asyncio.to_thread(getpass, "Password: ")
    if password != await asyncio.to_thread(getpass, "Confirm password: "):
        raise SystemExit("Passwords do not match.")
    try:
        require_password(password, registration=True)
    except HTTPException as exc:
        raise SystemExit(exc.detail) from None
    await initialize_database()
    async with connect() as connection:
        existing = await (
            await connection.execute("SELECT 1 FROM users WHERE email = ?", (email,))
        ).fetchone()
        if existing is not None:
            raise SystemExit("An account with this email already exists.")
        password_hash = await asyncio.to_thread(hash_password, password)
        try:
            await connection.execute(
                "INSERT INTO users (id, email, password_hash, role, created_at) "
                "VALUES (?, ?, ?, 'operator', ?)",
                ("user_" + uuid4().hex, email, password_hash, timestamp(now())),
            )
        except apsw.ConstraintError:
            raise SystemExit("An account with this email already exists.") from None
    print("Operator created.")


if __name__ == "__main__":
    asyncio.run(main())
