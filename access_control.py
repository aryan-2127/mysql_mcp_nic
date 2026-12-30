"""Local account storage for the Student Records app."""

import hashlib
import hmac
import os
import secrets
import sqlite3
from contextlib import contextmanager
from pathlib import Path


APP_DATA = Path(os.getenv("LOCALAPPDATA") or os.getenv("XDG_DATA_HOME") or Path.home()) / "StudentRecords"
USER_DB = APP_DATA / "users.sqlite3"
ITERATIONS = 310_000


@contextmanager
def _connect():
    APP_DATA.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(USER_DB, timeout=10)
    connection.row_factory = sqlite3.Row
    try:
        yield connection
        connection.commit()
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()


def _hash(password: str, salt: bytes) -> bytes:
    return hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, ITERATIONS, dklen=32)


def initialize_users() -> None:
    with _connect() as db:
        db.execute("""
            CREATE TABLE IF NOT EXISTS users (
                username TEXT PRIMARY KEY COLLATE NOCASE,
                role TEXT NOT NULL CHECK (role IN ('admin', 'employee')),
                salt BLOB NOT NULL,
                password_hash BLOB NOT NULL,
                must_change INTEGER NOT NULL DEFAULT 1,
                active INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            )
        """)
        if db.execute("SELECT COUNT(*) FROM users").fetchone()[0] == 0:
            for username, role, password in (
                ("admin", "admin", "admin123"),
                ("employee", "employee", "emp123"),
            ):
                salt = secrets.token_bytes(16)
                db.execute(
                    "INSERT INTO users (username, role, salt, password_hash, must_change) VALUES (?, ?, ?, ?, 1)",
                    (username, role, salt, _hash(password, salt)),
                )


def authenticate(username: str, password: str) -> dict | None:
    with _connect() as db:
        row = db.execute(
            "SELECT username, role, salt, password_hash, must_change, active FROM users WHERE username = ? COLLATE NOCASE",
            (username.strip(),),
        ).fetchone()
    if not row:
        # Spend the same hash cost for unknown usernames to reduce timing clues.
        _hash(password, b"student-records-salt")
        return None
    if not row["active"] or not hmac.compare_digest(_hash(password, row["salt"]), row["password_hash"]):
        return None
    return {"username": row["username"], "role": row["role"], "must_change": bool(row["must_change"])}


def change_password(username: str, current: str, new: str) -> bool:
    if len(new) < 12 or len(new) > 256:
        raise ValueError("Choose a password between 12 and 256 characters.")
    with _connect() as db:
        row = db.execute("SELECT salt, password_hash FROM users WHERE username = ?", (username,)).fetchone()
        if not row or not hmac.compare_digest(_hash(current, row["salt"]), row["password_hash"]):
            return False
        salt = secrets.token_bytes(16)
        db.execute(
            "UPDATE users SET salt = ?, password_hash = ?, must_change = 0 WHERE username = ?",
            (salt, _hash(new, salt), username),
        )
    return True


def create_employee(username: str, temporary_password: str) -> None:
    username = username.strip()
    if not 3 <= len(username) <= 64 or not username.replace("_", "").replace("-", "").isalnum():
        raise ValueError("Use a 3–64 character username with letters, numbers, _ or -.")
    if len(temporary_password) < 12 or len(temporary_password) > 256:
        raise ValueError("Temporary passwords must be at least 12 characters.")
    salt = secrets.token_bytes(16)
    with _connect() as db:
        try:
            db.execute(
                "INSERT INTO users (username, role, salt, password_hash, must_change) VALUES (?, 'employee', ?, ?, 1)",
                (username, salt, _hash(temporary_password, salt)),
            )
        except sqlite3.IntegrityError as exc:
            raise ValueError("That username already exists.") from exc


def set_active(username: str, active: bool) -> None:
    with _connect() as db:
        db.execute("UPDATE users SET active = ? WHERE username = ? AND role = 'employee'", (int(active), username))


def user_is_active(username: str) -> bool:
    with _connect() as db:
        row = db.execute("SELECT active FROM users WHERE username = ?", (username,)).fetchone()
    return bool(row and row["active"])


def list_users() -> list[dict]:
    with _connect() as db:
        rows = db.execute(
            "SELECT username, role, active, must_change, created_at FROM users ORDER BY role, username"
        ).fetchall()
    return [dict(row) for row in rows]


initialize_users()
