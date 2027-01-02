"""
SQLite database layer, schema migrations, seed data, authentication,
and atomic personal-finance accounting engine.
"""

from __future__ import annotations

import calendar
import hashlib
import hmac
import json
import math
import os
import re
import secrets
import shutil
import sqlite3
import ssl
import tempfile
import threading
import time
import uuid
from collections.abc import Mapping
from contextlib import contextmanager
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterator
from urllib.parse import parse_qs, unquote, urlparse

BASE_DIR = Path(__file__).resolve().parent
DEFAULT_DB_PATH = BASE_DIR / "finance.db"
SETTLEMENT_ADJUSTMENT_CATEGORY = "Settlement Adjustments / Rounding"

PBKDF2_ITERATIONS = 200_000
SESSION_DAYS_REMEMBER = 30
SESSION_HOURS_TEMP = 12


class TransientStorageError(RuntimeError):
    """Raised when remote cloud storage encounters a temporary retryable error."""


def _is_readonly_runtime() -> bool:
    if os.environ.get("VERCEL") or os.environ.get("VERCEL_ENV") or os.environ.get("NOW_REGION"):
        return True
    return not os.access(BASE_DIR, os.W_OK)


def _active_pg_url(db_path: str | Path | None = None) -> str | None:
    if db_path is not None or os.environ.get("FINANCE_DB_PATH"):
        return None
    return (
        os.environ.get("DATABASE_URL")
        or os.environ.get("POSTGRES_URL")
        or os.environ.get("POSTGRES_PRISMA_URL")
        or None
    )


def _active_blob_token(db_path: str | Path | None = None) -> str | None:
    if db_path is not None or os.environ.get("FINANCE_DB_PATH") or _active_pg_url(db_path):
        return None
    return os.environ.get("BLOB_READ_WRITE_TOKEN") or os.environ.get("FINANCE_BLOB_TOKEN") or None


def get_storage_info(db_path: str | Path | None = None) -> dict[str, str]:
    pg_url = _active_pg_url(db_path)
    if pg_url:
        host = urlparse(pg_url).hostname or "cloud"
        return {
            "mode": "postgres",
            "persistent": "1",
            "label": f"Permanent Cloud PostgreSQL ({host})",
        }
    if _active_blob_token(db_path):
        if _BLOB_STATE.get("suspended_error"):
            return {
                "mode": "blob_suspended",
                "persistent": "0",
                "label": "Vercel Blob Suspended — using temporary local storage",
                "warning": str(_BLOB_STATE["suspended_error"]),
            }
        return {
            "mode": "vercel_blob",
            "persistent": "1",
            "label": "Permanent Vercel Private Blob Storage",
        }
    if _is_readonly_runtime() and db_path is None and not os.environ.get("FINANCE_DB_PATH"):
        return {
            "mode": "ephemeral_sqlite",
            "persistent": "0",
            "label": "Temporary Vercel Storage (/tmp/finance.db) — connect storage for persistence",
        }
    return {
        "mode": "sqlite",
        "persistent": "1",
        "label": f"Local SQLite ({get_db_path(db_path).name})",
    }


def get_storage_key(db_path: str | Path | None = None) -> str:
    pg_url = _active_pg_url(db_path)
    if pg_url:
        parsed = urlparse(pg_url)
        return f"pg:{parsed.hostname}:{parsed.port or 5432}{parsed.path}"
    if _active_blob_token(db_path):
        return f"blob:{get_db_path(db_path).resolve()}"
    return f"sqlite:{get_db_path(db_path).resolve()}"


IST = timezone(timedelta(hours=5, minutes=30))


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _utc_iso(dt: datetime | None = None) -> str:
    return (dt or _utc_now()).strftime("%Y-%m-%dT%H:%M:%SZ")


def _ist_now() -> datetime:
    """Current datetime in Indian Standard Time (IST, UTC+05:30)."""
    return _utc_now().astimezone(IST)


def _ist_today() -> date:
    """Current calendar date in IST (UTC+05:30)."""
    return _ist_now().date()


def _today_str() -> str:
    return _ist_now().strftime("%Y-%m-%d")


def round2(val: float) -> float:
    return round(float(val) + 1e-12 if float(val) >= 0 else float(val) - 1e-12, 2)


def hash_password(password: str, salt_hex: str | None = None) -> str:
    if not password:
        raise ValueError("Password/PIN cannot be empty")
    salt = bytes.fromhex(salt_hex) if salt_hex else secrets.token_bytes(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, PBKDF2_ITERATIONS)
    return f"pbkdf2_sha256${PBKDF2_ITERATIONS}${salt.hex()}${dk.hex()}"


def verify_password(password: str, stored_hash: str) -> bool:
    try:
        algo, iter_str, salt_hex, hash_hex = stored_hash.split("$", 3)
        if algo != "pbkdf2_sha256":
            return False
        iterations = int(iter_str)
        salt = bytes.fromhex(salt_hex)
        expected = bytes.fromhex(hash_hex)
        actual = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, iterations)
        return hmac.compare_digest(actual, expected)
    except Exception:
        return False


def _hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def get_db_path(db_path: str | Path | None = None) -> Path:
    if db_path is not None:
        return Path(db_path)
    env_path = os.environ.get("FINANCE_DB_PATH")
    if env_path:
        return Path(env_path)
    if _is_readonly_runtime():
        return Path(tempfile.gettempdir()) / "finance.db"
    return DEFAULT_DB_PATH


# ---------------------------------------------------------------------------
# PostgreSQL Adapter (Transparently mirrors sqlite3.Connection / sqlite3.Row)
# ---------------------------------------------------------------------------

_TABLES_WITH_ID = {
    "wallets",
    "people",
    "split_groups",
    "categories",
    "assets",
    "transactions",
    "transaction_splits",
    "reserves",
    "reserve_entries",
    "recurring_bills",
    "recurring_bill_payments",
    "autopays",
    "autopay_executions",
    "recurring_incomes",
    "recurring_income_executions",
    "notifications",
}


class _PgRow(Mapping):
    """Row wrapper supporting row['col'], row[idx], dict(row), and row.keys()."""

    __slots__ = ("_cols", "_vals", "_map")

    def __init__(self, cols: list[str], vals: tuple[Any, ...] | list[Any]):
        self._cols = tuple(cols)
        self._vals = tuple(vals)
        self._map = dict(zip(self._cols, self._vals))

    def keys(self) -> tuple[str, ...]:
        return self._cols

    def __getitem__(self, key: str | int) -> Any:
        if isinstance(key, int):
            return self._vals[key]
        return self._map[key]

    def __iter__(self) -> Iterator[str]:
        return iter(self._cols)

    def __len__(self) -> int:
        return len(self._cols)

    def __repr__(self) -> str:
        return repr(self._map)


def _transform_outside_quotes(sql: str, fn) -> str:
    out: list[str] = []
    i = 0
    n = len(sql)
    in_sq = False
    seg_start = 0
    while i < n:
        ch = sql[i]
        if in_sq:
            if ch == "'":
                if i + 1 < n and sql[i + 1] == "'":
                    i += 2
                    continue
                out.append(sql[seg_start : i + 1])
                in_sq = False
                seg_start = i + 1
        else:
            if ch == "'":
                if i > seg_start:
                    out.append(fn(sql[seg_start:i]))
                in_sq = True
                seg_start = i
        i += 1
    if seg_start < n:
        tail = sql[seg_start:]
        out.append(tail if in_sq else fn(tail))
    return "".join(out)


def _translate_sql_for_postgres(sql: str) -> tuple[str, bool]:
    stripped = sql.strip().rstrip(";").strip()
    is_or_ignore = bool(re.match(r"(?i)^INSERT\s+OR\s+IGNORE\s+INTO\b", stripped))
    is_or_replace_settings = bool(re.match(r"(?i)^INSERT\s+OR\s+REPLACE\s+INTO\s+app_settings\b", stripped))

    if is_or_ignore:
        stripped = re.sub(r"(?i)^INSERT\s+OR\s+IGNORE\s+INTO\b", "INSERT INTO", stripped, count=1)
        stripped += " ON CONFLICT DO NOTHING"
    elif is_or_replace_settings:
        stripped = re.sub(
            r"(?i)^INSERT\s+OR\s+REPLACE\s+INTO\s+app_settings\b",
            "INSERT INTO app_settings",
            stripped,
            count=1,
        )
        stripped += " ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value"

    def _rewrite_chunk(chunk: str) -> str:
        chunk = chunk.replace("?", "%s")
        chunk = re.sub(r"(?i)\bname\s+COLLATE\s+NOCASE\b", "LOWER(name)", chunk)
        chunk = re.sub(r"(?i)\bLIKE\b", "ILIKE", chunk)
        return chunk

    pg_sql = _transform_outside_quotes(stripped, _rewrite_chunk)

    wants_returning_id = False
    if not is_or_ignore and not is_or_replace_settings:
        m = re.match(r"(?i)^INSERT\s+INTO\s+([a-z_]+)\b", pg_sql)
        if m and m.group(1).lower() in _TABLES_WITH_ID and not re.search(r"(?i)\bRETURNING\b", pg_sql):
            pg_sql += " RETURNING id"
            wants_returning_id = True

    return pg_sql, wants_returning_id


def _ddl_for_postgres(stmt: str) -> str:
    s = re.sub(r"\bINTEGER\s+PRIMARY\s+KEY\s+AUTOINCREMENT\b", "SERIAL PRIMARY KEY", stmt)
    s = re.sub(r"\bREAL\b", "DOUBLE PRECISION", s)
    return s


class _PgCursorWrapper:
    def __init__(self, rows: list[_PgRow], lastrowid: int | None = None, rowcount: int = 0):
        self._rows = rows
        self._idx = 0
        self.lastrowid = lastrowid
        self.rowcount = rowcount

    def fetchone(self) -> _PgRow | None:
        if self._idx >= len(self._rows):
            return None
        row = self._rows[self._idx]
        self._idx += 1
        return row

    def fetchall(self) -> list[_PgRow]:
        rest = self._rows[self._idx :]
        self._idx = len(self._rows)
        return rest


class _PgConnectionWrapper:
    is_postgres = True

    def __init__(self, raw_conn: Any):
        self._conn = raw_conn
        self._conn.autocommit = True
        self.in_transaction = False

    def execute(self, sql: str, params: tuple[Any, ...] | list[Any] | None = None) -> _PgCursorWrapper:
        cmd = sql.strip().upper()
        if cmd.startswith("PRAGMA"):
            return _PgCursorWrapper([])
        if cmd in ("BEGIN", "BEGIN IMMEDIATE", "BEGIN EXCLUSIVE", "BEGIN DEFERRED"):
            cur = self._conn.cursor()
            cur.execute("BEGIN")
            if cmd != "BEGIN":
                cur.execute("SELECT pg_advisory_xact_lock(748291045)")
            cur.close()
            self.in_transaction = True
            return _PgCursorWrapper([])
        if cmd == "COMMIT":
            cur = self._conn.cursor()
            cur.execute("COMMIT")
            cur.close()
            self.in_transaction = False
            return _PgCursorWrapper([])
        if cmd == "ROLLBACK":
            cur = self._conn.cursor()
            cur.execute("ROLLBACK")
            cur.close()
            self.in_transaction = False
            return _PgCursorWrapper([])

        pg_sql, wants_id = _translate_sql_for_postgres(sql)
        cur = self._conn.cursor()
        try:
            cur.execute(pg_sql, tuple(params) if params is not None else ())
            cols = [d[0] for d in (cur.description or [])]
            rc = int(getattr(cur, "rowcount", 0) or 0)
            if wants_id:
                row = cur.fetchone()
                rid = int(row[0]) if row else None
                return _PgCursorWrapper([], lastrowid=rid, rowcount=max(1, rc))
            if not cols:
                return _PgCursorWrapper([], rowcount=rc)
            raw_rows = cur.fetchall()
            wrapped = [_PgRow(cols, r) for r in raw_rows]
            return _PgCursorWrapper(wrapped, rowcount=rc)
        finally:
            cur.close()

    def close(self) -> None:
        self._conn.close()


def _connect_postgres(pg_url: str) -> _PgConnectionWrapper:
    import pg8000.dbapi  # imported lazily so local SQLite-only setups still work if pg8000 is absent

    parsed = urlparse(pg_url)
    qs = parse_qs(parsed.query)
    sslmode = (qs.get("sslmode", [""])[0] or "").lower()
    sslrootcert = (qs.get("sslrootcert", [""])[0] or "").strip()
    host = parsed.hostname or "localhost"
    port = parsed.port or 5432
    database_name = parsed.path.lstrip("/") or "postgres"
    user = unquote(parsed.username or "")
    password = unquote(parsed.password or "")

    kwargs: dict[str, Any] = {
        "host": host,
        "port": port,
        "database": database_name,
        "user": user,
        "password": password,
        "timeout": 15,
    }
    if sslmode == "disable" or (not sslmode and host in ("localhost", "127.0.0.1")):
        pass
    else:
        cafile_arg = None if sslrootcert.lower() == "system" else (sslrootcert or None)
        if sslmode in ("verify-ca", "verify-full"):
            ctx = ssl.create_default_context(cafile=cafile_arg)
            ctx.verify_mode = ssl.CERT_REQUIRED
            ctx.check_hostname = (sslmode == "verify-full")
        elif sslmode in ("require", "prefer", "allow"):
            ctx = ssl.create_default_context(cafile=cafile_arg)
            ctx.verify_mode = ssl.CERT_REQUIRED
            ctx.check_hostname = False
        else:
            ctx = ssl.create_default_context(cafile=cafile_arg)
        kwargs["ssl_context"] = ctx

    raw = pg8000.dbapi.connect(**kwargs)
    return _PgConnectionWrapper(raw)


_BLOB_PATHNAME = "finledger/finance.db"
_BLOB_SNAPSHOT_PREFIX = "finledger/db/"
_BLOB_KEEP_SNAPSHOTS = 5
_BLOB_READ_PULL_TTL = 5.0
_BLOB_PRUNE_EVERY_PUSHES = 10
_BLOB_SUSPENDED_RETRY_TTL = 60.0
_BLOB_LOCK = threading.RLock()
_BLOB_TLS = threading.local()
_BLOB_STATE: dict[str, Any] = {
    "pathname": None,
    "etag": None,
    "last_head_ts": 0.0,
    "suppress_sync": 0,
    "push_count": 0,
    "suspended_error": None,
    "suspended_ts": 0.0,
}


def _is_sync_suppressed() -> bool:
    return int(getattr(_BLOB_TLS, "suppress_sync", 0)) > 0 or int(_BLOB_STATE.get("suppress_sync", 0)) > 0


def _push_sync_suppress() -> None:
    _BLOB_TLS.suppress_sync = int(getattr(_BLOB_TLS, "suppress_sync", 0)) + 1


def _pop_sync_suppress() -> None:
    _BLOB_TLS.suppress_sync = max(0, int(getattr(_BLOB_TLS, "suppress_sync", 0)) - 1)


def _blob_sdk():
    from vercel.blob import BlobNotFoundError, sync as blob_sync
    return blob_sync, BlobNotFoundError


def _is_blob_suspended_error(exc: Exception, after_listing: bool = False) -> bool:
    cls_name = type(exc).__name__
    if cls_name in ("BlobStoreSuspendedError", "BlobStoreNotFoundError"):
        return True
    try:
        from vercel.blob.errors import BlobAccessError, BlobStoreNotFoundError, BlobStoreSuspendedError
        if isinstance(exc, (BlobStoreSuspendedError, BlobStoreNotFoundError)):
            return True
    except Exception:
        BlobAccessError = ()  # type: ignore[assignment,misc]
    code = str(getattr(exc, "code", "") or "").lower()
    msg = str(exc).lower()
    if (
        code in ("store_suspended", "store_not_found")
        or "store is suspended" in msg
        or "store suspended" in msg
        or "store_suspended" in msg
        or "store not found" in msg
    ):
        return True
    if after_listing:
        is_access_err = cls_name == "BlobAccessError" or (isinstance(BlobAccessError, type) and isinstance(exc, BlobAccessError))
        status_code = getattr(exc, "status_code", None)
        looks_invalid_token = any(tok in msg for tok in ("invalid token", "invalid_token", "unauthorized", "signature", "expired"))
        if not looks_invalid_token and (is_access_err or status_code == 403 or code == "forbidden"):
            return True
    return False


def _blob_write_local(local_path: Path, body: bytes) -> None:
    if len(body) < 16 or body[:16] != b"SQLite format 3\x00":
        raise ValueError("Remote Vercel Blob finance.db is not a valid SQLite file")
    tmp_dl = local_path.with_suffix(".db.dl")
    tmp_dl.write_bytes(body)
    os.replace(tmp_dl, local_path)
    for suffix in ("-wal", "-shm"):
        sidecar = Path(str(local_path) + suffix)
        sidecar.unlink(missing_ok=True)


def _blob_pull(force_head: bool = False) -> tuple[bool, bool]:
    """
    Sync latest finance.db from Vercel Private Blob using immutable versioned snapshots
    so CDN edge caching can never return a stale DB body after an update.
    Returns (remote_exists, downloaded_new).
    """
    if not _active_blob_token():
        return False, False
    with _BLOB_LOCK:
        if _is_sync_suppressed():
            return True, False
        local_path = get_db_path()
        local_path.parent.mkdir(parents=True, exist_ok=True)
        now_m = time.monotonic()
        if _BLOB_STATE.get("suspended_error") and (now_m - float(_BLOB_STATE.get("suspended_ts", 0.0))) < _BLOB_SUSPENDED_RETRY_TTL:
            return local_path.exists(), False
        # Collapse parallel page-load GETs onto a single warm-container check unless force_head
        if not force_head and local_path.exists() and (now_m - _BLOB_STATE["last_head_ts"]) < _BLOB_READ_PULL_TTL:
            return True, False

        blob_sync, BlobNotFoundError = _blob_sdk()
        listed_ok = False
        try:
            snapshots = list(blob_sync.query_blobs(prefix=_BLOB_SNAPSHOT_PREFIX, page_size=50))
            listed_ok = True
            _BLOB_STATE["last_head_ts"] = time.monotonic()

            if snapshots:
                latest = max(snapshots, key=lambda b: (b.uploaded_at, b.pathname))
                if (
                    local_path.exists()
                    and _BLOB_STATE["pathname"] == latest.pathname
                    and _BLOB_STATE["etag"] == latest.etag
                ):
                    _BLOB_STATE["suspended_error"] = None
                    _BLOB_STATE["suspended_ts"] = 0.0
                    return True, False

                res = blob_sync.get_blob(latest.url, access="private")
                _blob_write_local(local_path, res.body)
                _BLOB_STATE["pathname"] = latest.pathname
                _BLOB_STATE["etag"] = latest.etag
                _BLOB_STATE["suspended_error"] = None
                _BLOB_STATE["suspended_ts"] = 0.0
                return True, True

            # Backward compatibility: migrate seamlessly from legacy finledger/finance.db if present
            listed_ok = False
            try:
                head = blob_sync.head_blob(_BLOB_PATHNAME)
                listed_ok = True
            except BlobNotFoundError:
                _BLOB_STATE["suspended_error"] = None
                _BLOB_STATE["suspended_ts"] = 0.0
                return False, False

            if (
                local_path.exists()
                and _BLOB_STATE["pathname"] == _BLOB_PATHNAME
                and _BLOB_STATE["etag"] == head.etag
            ):
                _BLOB_STATE["suspended_error"] = None
                _BLOB_STATE["suspended_ts"] = 0.0
                return True, False

            res = blob_sync.get_blob(head.url, access="private")
            _blob_write_local(local_path, res.body)
            _BLOB_STATE["pathname"] = _BLOB_PATHNAME
            _BLOB_STATE["etag"] = head.etag
            _BLOB_STATE["suspended_error"] = None
            _BLOB_STATE["suspended_ts"] = 0.0
            return True, True
        except Exception as exc:
            if _is_blob_suspended_error(exc, after_listing=listed_ok):
                _BLOB_STATE["suspended_error"] = str(exc)
                _BLOB_STATE["suspended_ts"] = time.monotonic()
                _BLOB_STATE["last_head_ts"] = time.monotonic()
                return local_path.exists(), False
            raise TransientStorageError(f"Temporary cloud storage read failure: {exc}") from exc


def _blob_push(target_path: Path | None = None) -> None:
    """Create a clean checkpointed SQLite snapshot and upload to an uncached immutable Blob key."""
    if not _active_blob_token():
        return
    with _BLOB_LOCK:
        if _is_sync_suppressed():
            return
        now_m = time.monotonic()
        if _BLOB_STATE.get("suspended_error") and (now_m - float(_BLOB_STATE.get("suspended_ts", 0.0))) < _BLOB_SUSPENDED_RETRY_TTL:
            return
        local_path = target_path or get_db_path()
        if not local_path.exists():
            return
        blob_sync, _ = _blob_sdk()
        tmp_fd, tmp_name = tempfile.mkstemp(suffix=".db")
        os.close(tmp_fd)
        snap_path = Path(tmp_name)
        try:
            src = sqlite3.connect(str(local_path), timeout=15.0)
            dst = sqlite3.connect(str(snap_path))
            try:
                src.backup(dst)
            finally:
                dst.close()
                src.close()
            data = snap_path.read_bytes()
        finally:
            snap_path.unlink(missing_ok=True)

        new_pathname = f"{_BLOB_SNAPSHOT_PREFIX}v-{time.time_ns():020d}-{secrets.token_hex(3)}.db"
        try:
            put_res = blob_sync.put_blob(
                new_pathname,
                data,
                access="private",
                content_type="application/x-sqlite3",
                add_random_suffix=False,
                allow_overwrite=False,
                cache_control_max_age=0,
            )
        except Exception as exc:
            if _is_blob_suspended_error(exc):
                _BLOB_STATE["suspended_error"] = str(exc)
                _BLOB_STATE["suspended_ts"] = time.monotonic()
                return
            raise TransientStorageError(f"Temporary cloud storage write failure: {exc}") from exc

        _BLOB_STATE["pathname"] = put_res.pathname
        _BLOB_STATE["etag"] = put_res.etag
        _BLOB_STATE["last_head_ts"] = time.monotonic()
        _BLOB_STATE["suspended_error"] = None
        _BLOB_STATE["suspended_ts"] = 0.0
        _BLOB_STATE["push_count"] = int(_BLOB_STATE.get("push_count", 0)) + 1

        # Trim older snapshots periodically (keep latest 5) without spending a list op on every single write
        if _BLOB_STATE["push_count"] == 1 or (_BLOB_STATE["push_count"] % _BLOB_PRUNE_EVERY_PUSHES == 0):
            try:
                snapshots = sorted(
                    blob_sync.query_blobs(prefix=_BLOB_SNAPSHOT_PREFIX, page_size=50),
                    key=lambda b: (b.uploaded_at, b.pathname),
                    reverse=True,
                )
                stale_urls = [b.url for b in snapshots[_BLOB_KEEP_SNAPSHOTS:]]
                if stale_urls:
                    blob_sync.delete_blob(stale_urls)
            except Exception:
                pass


def sync_blob_for_request(force_head: bool = False) -> None:
    """Called before handling HTTP requests when Vercel Private Blob storage is active."""
    if not _active_blob_token():
        return
    remote_exists, downloaded = _blob_pull(force_head=force_head)
    if _BLOB_STATE.get("suspended_error"):
        if not get_db_path().exists():
            _push_sync_suppress()
            try:
                init_db()
            finally:
                _pop_sync_suppress()
        return
    if not remote_exists:
        if not get_db_path().exists():
            init_db()
        else:
            _blob_push()
    elif downloaded:
        _push_sync_suppress()
        try:
            init_db()
        finally:
            _pop_sync_suppress()


def get_connection(db_path: str | Path | None = None) -> Any:
    pg_url = _active_pg_url(db_path)
    if pg_url:
        return _connect_postgres(pg_url)
    path = get_db_path(db_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path), timeout=15.0, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    if _active_blob_token(db_path):
        conn.execute("PRAGMA journal_mode = DELETE")
    else:
        try:
            conn.execute("PRAGMA journal_mode = WAL")
        except sqlite3.Error:
            conn.execute("PRAGMA journal_mode = DELETE")
    return conn


@contextmanager
def atomic_tx(db_path: str | Path | None = None) -> Iterator[Any]:
    sync_blob = bool(_active_blob_token(db_path) and not _is_sync_suppressed())
    if not sync_blob:
        conn = get_connection(db_path)
        try:
            conn.execute("BEGIN IMMEDIATE")
            yield conn
            if conn.in_transaction:
                conn.execute("COMMIT")
        except Exception:
            try:
                if conn.in_transaction:
                    conn.execute("ROLLBACK")
            except Exception:
                pass
            raise
        finally:
            conn.close()
        return

    with _BLOB_LOCK:
        _blob_pull(force_head=True)
        local_path = get_db_path(db_path)
        pre_tx_bytes = local_path.read_bytes() if local_path.exists() else None
        conn = get_connection(db_path)
        committed = False
        try:
            conn.execute("BEGIN IMMEDIATE")
            yield conn
            if conn.in_transaction:
                conn.execute("COMMIT")
                committed = True
        except Exception:
            try:
                if conn.in_transaction:
                    conn.execute("ROLLBACK")
            except Exception:
                pass
            raise
        finally:
            conn.close()
            if committed:
                try:
                    _blob_push(local_path)
                except Exception:
                    if pre_tx_bytes is not None:
                        tmp_rb = local_path.with_suffix(".db.rb")
                        tmp_rb.write_bytes(pre_tx_bytes)
                        os.replace(tmp_rb, local_path)
                    else:
                        local_path.unlink(missing_ok=True)
                    for suffix in ("-wal", "-shm"):
                        Path(str(local_path) + suffix).unlink(missing_ok=True)
                    raise


def init_db(db_path: str | Path | None = None) -> None:
    """Create tables if missing and seed default configuration on first run."""
    blob_mode = bool(_active_blob_token(db_path) and not _is_sync_suppressed())
    remote_existed = True
    if blob_mode:
        remote_existed, _ = _blob_pull(force_head=True)
        _push_sync_suppress()
    try:
        _init_db_internal(db_path)
    finally:
        if blob_mode:
            _pop_sync_suppress()
    if blob_mode and not remote_existed:
        _blob_push()


def _init_db_internal(db_path: str | Path | None = None) -> None:
    ddl_statements = [
        """
        CREATE TABLE IF NOT EXISTS app_settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS sessions (
            token_hash TEXT PRIMARY KEY,
            remember INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            expires_at TEXT NOT NULL
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS wallets (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL UNIQUE,
            wallet_type TEXT NOT NULL CHECK(wallet_type IN ('bank', 'cash', 'credit_card')),
            description TEXT NOT NULL DEFAULT '',
            opening_balance REAL NOT NULL DEFAULT 0.0,
            opening_billed REAL NOT NULL DEFAULT 0.0,
            opening_unbilled REAL NOT NULL DEFAULT 0.0,
            opening_cycle_date TEXT NOT NULL DEFAULT '',
            credit_limit REAL NOT NULL DEFAULT 0.0,
            billing_day INTEGER NOT NULL DEFAULT 16,
            due_days INTEGER NOT NULL DEFAULT 19,
            is_archived INTEGER NOT NULL DEFAULT 0,
            sort_order INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS people (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL UNIQUE,
            note TEXT NOT NULL DEFAULT '',
            is_archived INTEGER NOT NULL DEFAULT 0,
            receivable_status TEXT NOT NULL DEFAULT 'potential',
            payable_status TEXT NOT NULL DEFAULT 'current_cycle',
            created_at TEXT NOT NULL
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS split_groups (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL UNIQUE,
            created_at TEXT NOT NULL
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS split_group_members (
            group_id INTEGER NOT NULL REFERENCES split_groups(id) ON DELETE CASCADE,
            person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
            PRIMARY KEY (group_id, person_id)
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS categories (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            kind TEXT NOT NULL CHECK(kind IN ('expense', 'income')),
            sort_order INTEGER NOT NULL DEFAULT 0,
            UNIQUE(name, kind)
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS assets (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            asset_type TEXT NOT NULL CHECK(asset_type IN ('Silver', 'Mutual Fund', 'Stock')),
            name TEXT NOT NULL,
            current_price REAL NOT NULL DEFAULT 0.0,
            updated_at TEXT NOT NULL,
            UNIQUE(asset_type, name)
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS transactions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            date TEXT NOT NULL,
            action_type TEXT NOT NULL CHECK(action_type IN ('expense', 'income', 'transfer', 'invest_buy', 'invest_sell')),
            amount REAL NOT NULL CHECK(amount > 0),
            my_share REAL NOT NULL DEFAULT 0.0,
            is_split INTEGER NOT NULL DEFAULT 0,
            split_mode TEXT NOT NULL DEFAULT 'none' CHECK(split_mode IN ('none', 'equal', 'exact')),
            include_me INTEGER NOT NULL DEFAULT 1,
            wallet_id INTEGER REFERENCES wallets(id),
            paid_by_person_id INTEGER REFERENCES people(id),
            from_type TEXT CHECK(from_type IN ('wallet', 'person') OR from_type IS NULL),
            from_id INTEGER,
            to_type TEXT CHECK(to_type IN ('wallet', 'person') OR to_type IS NULL),
            to_id INTEGER,
            category_name TEXT NOT NULL DEFAULT '',
            asset_id INTEGER REFERENCES assets(id),
            quantity REAL NOT NULL DEFAULT 0.0,
            borrow_mode TEXT NOT NULL DEFAULT '',
            note TEXT NOT NULL DEFAULT '',
            settlement_group_id TEXT NOT NULL DEFAULT '',
            settlement_role TEXT NOT NULL DEFAULT '',
            settlement_meta TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS transaction_splits (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            transaction_id INTEGER NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
            person_id INTEGER NOT NULL REFERENCES people(id),
            share_amount REAL NOT NULL CHECK(share_amount >= 0),
            UNIQUE(transaction_id, person_id)
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS reserves (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL UNIQUE,
            target_amount REAL NOT NULL DEFAULT 0.0 CHECK(target_amount >= 0),
            target_date TEXT NOT NULL DEFAULT '',
            notes TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS reserve_entries (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            reserve_id INTEGER NOT NULL REFERENCES reserves(id) ON DELETE CASCADE,
            date TEXT NOT NULL,
            entry_type TEXT NOT NULL CHECK(entry_type IN ('deposit', 'withdrawal')),
            amount REAL NOT NULL CHECK(amount > 0),
            note TEXT NOT NULL DEFAULT '',
            wallet_id INTEGER REFERENCES wallets(id) ON DELETE SET NULL,
            created_at TEXT NOT NULL
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS recurring_bills (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            amount REAL NOT NULL CHECK(amount > 0),
            gen_day INTEGER NOT NULL CHECK(gen_day BETWEEN 1 AND 31),
            due_day INTEGER NOT NULL CHECK(due_day BETWEEN 1 AND 31),
            due_next_month INTEGER NOT NULL DEFAULT -1,
            default_wallet_id INTEGER REFERENCES wallets(id) ON DELETE SET NULL,
            category_name TEXT NOT NULL DEFAULT 'Bills',
            note TEXT NOT NULL DEFAULT '',
            is_paused INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS recurring_bill_payments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            bill_id INTEGER NOT NULL REFERENCES recurring_bills(id) ON DELETE CASCADE,
            cycle_key TEXT NOT NULL,
            paid_date TEXT NOT NULL,
            paid_amount REAL NOT NULL CHECK(paid_amount > 0),
            wallet_id INTEGER REFERENCES wallets(id) ON DELETE SET NULL,
            transaction_id INTEGER REFERENCES transactions(id) ON DELETE SET NULL,
            created_at TEXT NOT NULL,
            UNIQUE(bill_id, cycle_key)
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS autopays (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            amount REAL NOT NULL CHECK(amount > 0),
            start_date TEXT NOT NULL,
            debit_day INTEGER NOT NULL CHECK(debit_day BETWEEN 1 AND 31),
            debit_time TEXT NOT NULL DEFAULT '09:00',
            duration_months INTEGER NOT NULL DEFAULT 0 CHECK(duration_months >= 0),
            wallet_id INTEGER NOT NULL REFERENCES wallets(id),
            category_name TEXT NOT NULL DEFAULT 'Bills',
            note TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'paused', 'cancelled', 'completed')),
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS autopay_executions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            autopay_id INTEGER NOT NULL REFERENCES autopays(id) ON DELETE CASCADE,
            cycle_key TEXT NOT NULL,
            cycle_index INTEGER NOT NULL DEFAULT 1,
            scheduled_at_ist TEXT NOT NULL,
            executed_at_ist TEXT NOT NULL,
            amount REAL NOT NULL CHECK(amount > 0),
            wallet_id INTEGER REFERENCES wallets(id) ON DELETE SET NULL,
            transaction_id INTEGER REFERENCES transactions(id) ON DELETE SET NULL,
            created_at TEXT NOT NULL,
            UNIQUE(autopay_id, cycle_key)
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS notifications (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            event_key TEXT NOT NULL UNIQUE,
            notif_type TEXT NOT NULL,
            severity TEXT NOT NULL DEFAULT 'info',
            title TEXT NOT NULL,
            message TEXT NOT NULL,
            amount REAL,
            wallet_id INTEGER,
            transaction_id INTEGER,
            bill_id INTEGER,
            autopay_id INTEGER,
            recurring_income_id INTEGER,
            notify_at_ist TEXT NOT NULL,
            is_read INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS recurring_incomes (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            income_type TEXT NOT NULL DEFAULT 'salary' CHECK(income_type IN ('salary', 'investment_redemption', 'dividend', 'rental', 'other')),
            amount REAL NOT NULL CHECK(amount > 0),
            start_date TEXT NOT NULL,
            credit_day INTEGER NOT NULL CHECK(credit_day BETWEEN 1 AND 31),
            credit_time TEXT NOT NULL DEFAULT '09:00',
            duration_months INTEGER NOT NULL DEFAULT 0 CHECK(duration_months >= 0),
            adjust_business_days INTEGER NOT NULL DEFAULT 0,
            wallet_id INTEGER NOT NULL REFERENCES wallets(id),
            category_name TEXT NOT NULL DEFAULT 'Salary',
            note TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'paused', 'cancelled', 'completed')),
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS recurring_income_executions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            recurring_income_id INTEGER NOT NULL REFERENCES recurring_incomes(id) ON DELETE CASCADE,
            cycle_key TEXT NOT NULL,
            cycle_index INTEGER NOT NULL DEFAULT 1,
            scheduled_at_ist TEXT NOT NULL,
            executed_at_ist TEXT NOT NULL,
            amount REAL NOT NULL CHECK(amount > 0),
            wallet_id INTEGER REFERENCES wallets(id) ON DELETE SET NULL,
            transaction_id INTEGER REFERENCES transactions(id) ON DELETE SET NULL,
            created_at TEXT NOT NULL,
            UNIQUE(recurring_income_id, cycle_key)
        )
        """,
        "CREATE INDEX IF NOT EXISTS idx_tx_date ON transactions(date DESC, id DESC)",
        "CREATE INDEX IF NOT EXISTS idx_tx_action ON transactions(action_type)",
        "CREATE INDEX IF NOT EXISTS idx_splits_tx ON transaction_splits(transaction_id)",
        "CREATE INDEX IF NOT EXISTS idx_splits_person ON transaction_splits(person_id)",
        "CREATE INDEX IF NOT EXISTS idx_reserve_entries_res ON reserve_entries(reserve_id, date DESC, id DESC)",
        "CREATE INDEX IF NOT EXISTS idx_bill_payments_cycle ON recurring_bill_payments(bill_id, cycle_key)",
        "CREATE INDEX IF NOT EXISTS idx_autopay_exec_cycle ON autopay_executions(autopay_id, cycle_key)",
        "CREATE INDEX IF NOT EXISTS idx_rec_income_exec_cycle ON recurring_income_executions(recurring_income_id, cycle_key)",
        "CREATE INDEX IF NOT EXISTS idx_notifications_time ON notifications(is_read, notify_at_ist DESC, id DESC)",
    ]
    with atomic_tx(db_path) as conn:
        is_pg = getattr(conn, "is_postgres", False)
        for stmt in ddl_statements:
            conn.execute(_ddl_for_postgres(stmt) if is_pg else stmt)
        # Safe column migrations for existing databases
        if is_pg:
            wallet_cols = {
                r["name"]
                for r in conn.execute(
                    "SELECT column_name AS name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'wallets'"
                ).fetchall()
            }
            float_type = "DOUBLE PRECISION"
        else:
            wallet_cols = {r["name"] for r in conn.execute("PRAGMA table_info(wallets)").fetchall()}
            float_type = "REAL"
        if "credit_limit" not in wallet_cols:
            conn.execute(f"ALTER TABLE wallets ADD COLUMN credit_limit {float_type} NOT NULL DEFAULT 0.0")
        if "billing_day" not in wallet_cols:
            conn.execute("ALTER TABLE wallets ADD COLUMN billing_day INTEGER NOT NULL DEFAULT 16")
        if "due_days" not in wallet_cols:
            conn.execute("ALTER TABLE wallets ADD COLUMN due_days INTEGER NOT NULL DEFAULT 19")
        if "opening_billed" not in wallet_cols:
            conn.execute(f"ALTER TABLE wallets ADD COLUMN opening_billed {float_type} NOT NULL DEFAULT 0.0")
        if "opening_unbilled" not in wallet_cols:
            conn.execute(f"ALTER TABLE wallets ADD COLUMN opening_unbilled {float_type} NOT NULL DEFAULT 0.0")
        if "opening_cycle_date" not in wallet_cols:
            conn.execute("ALTER TABLE wallets ADD COLUMN opening_cycle_date TEXT NOT NULL DEFAULT ''")
        if is_pg:
            tx_cols = {
                r["name"]
                for r in conn.execute(
                    "SELECT column_name AS name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'transactions'"
                ).fetchall()
            }
        else:
            tx_cols = {r["name"] for r in conn.execute("PRAGMA table_info(transactions)").fetchall()}
        if "borrow_mode" not in tx_cols:
            conn.execute("ALTER TABLE transactions ADD COLUMN borrow_mode TEXT NOT NULL DEFAULT ''")
        if "settlement_group_id" not in tx_cols:
            conn.execute("ALTER TABLE transactions ADD COLUMN settlement_group_id TEXT NOT NULL DEFAULT ''")
        if "settlement_role" not in tx_cols:
            conn.execute("ALTER TABLE transactions ADD COLUMN settlement_role TEXT NOT NULL DEFAULT ''")
        if "settlement_meta" not in tx_cols:
            conn.execute("ALTER TABLE transactions ADD COLUMN settlement_meta TEXT NOT NULL DEFAULT ''")
        if is_pg:
            bill_cols = {
                r["name"]
                for r in conn.execute(
                    "SELECT column_name AS name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'recurring_bills'"
                ).fetchall()
            }
        else:
            bill_cols = {r["name"] for r in conn.execute("PRAGMA table_info(recurring_bills)").fetchall()}
        if "due_next_month" not in bill_cols:
            conn.execute("ALTER TABLE recurring_bills ADD COLUMN due_next_month INTEGER NOT NULL DEFAULT -1")
        if is_pg:
            notif_cols = {
                r["name"]
                for r in conn.execute(
                    "SELECT column_name AS name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'notifications'"
                ).fetchall()
            }
        else:
            notif_cols = {r["name"] for r in conn.execute("PRAGMA table_info(notifications)").fetchall()}
        if "recurring_income_id" not in notif_cols:
            conn.execute("ALTER TABLE notifications ADD COLUMN recurring_income_id INTEGER")
        if is_pg:
            ri_cols = {
                r["name"]
                for r in conn.execute(
                    "SELECT column_name AS name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'recurring_incomes'"
                ).fetchall()
            }
        else:
            ri_cols = {r["name"] for r in conn.execute("PRAGMA table_info(recurring_incomes)").fetchall()}
        if "adjust_business_days" not in ri_cols:
            conn.execute("ALTER TABLE recurring_incomes ADD COLUMN adjust_business_days INTEGER NOT NULL DEFAULT 0")
        if is_pg:
            re_cols = {
                r["name"]
                for r in conn.execute(
                    "SELECT column_name AS name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'reserve_entries'"
                ).fetchall()
            }
        else:
            re_cols = {r["name"] for r in conn.execute("PRAGMA table_info(reserve_entries)").fetchall()}
        if "wallet_id" not in re_cols:
            conn.execute("ALTER TABLE reserve_entries ADD COLUMN wallet_id INTEGER")
        if is_pg:
            ppl_cols = {
                r["name"]
                for r in conn.execute(
                    "SELECT column_name AS name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'people'"
                ).fetchall()
            }
        else:
            ppl_cols = {r["name"] for r in conn.execute("PRAGMA table_info(people)").fetchall()}
        if "receivable_status" not in ppl_cols:
            conn.execute("ALTER TABLE people ADD COLUMN receivable_status TEXT NOT NULL DEFAULT 'potential'")
        if "payable_status" not in ppl_cols:
            conn.execute("ALTER TABLE people ADD COLUMN payable_status TEXT NOT NULL DEFAULT 'current_cycle'")
        _seed_defaults(conn)


def _seed_defaults(conn: sqlite3.Connection) -> None:
    now = _utc_iso()

    default_settings = {
        "user_id": "admin",
        "password_hash": hash_password("1234"),
        "lock_enabled": "1",
        "default_pin_changed": "0",
        "theme": "system",
        "privacy_blur": "0",
        "schema_version": "1",
    }
    for k, v in default_settings.items():
        conn.execute(
            "INSERT OR IGNORE INTO app_settings (key, value) VALUES (?, ?)",
            (k, v),
        )

    # Seed wallets only if table is empty
    wallet_count = conn.execute("SELECT COUNT(*) FROM wallets").fetchone()[0]
    if wallet_count == 0:
        default_wallets = [
            ("ICICI", "bank", "Bank — Salary & Transfers", 0.0, 0.0, 16, 19, 1),
            ("SBI", "bank", "Bank — UPI & Family", 0.0, 0.0, 16, 19, 2),
            ("SBM", "bank", "Bank — Secondary", 0.0, 0.0, 16, 19, 3),
            ("Cash", "cash", "Physical Wallet", 0.0, 0.0, 16, 19, 4),
            ("Axis Bank Credit Card", "credit_card", "Liability wallet", 0.0, 0.0, 16, 19, 5),
        ]
        for name, wtype, desc, bal, climit, bday, ddays, order in default_wallets:
            conn.execute(
                """
                INSERT INTO wallets (
                    name, wallet_type, description, opening_balance,
                    credit_limit, billing_day, due_days, sort_order, created_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (name, wtype, desc, bal, climit, bday, ddays, order, now),
            )

    # Seed people only if table is empty
    people_count = conn.execute("SELECT COUNT(*) FROM people").fetchone()[0]
    if people_count == 0:
        default_people = [
            ("Papa", "Family"),
            ("Lovepreet", "Flatmate"),
            ("Garvit", "Flatmate"),
            ("Hriday", "Flatmate"),
            ("Anubhav", "Friend"),
            ("Aagam", "Friend"),
            ("Aayush Bhaiya", "Family / Friend"),
        ]
        for name, note in default_people:
            conn.execute(
                "INSERT INTO people (name, note, created_at) VALUES (?, ?, ?)",
                (name, note, now),
            )

    # Seed split groups only if empty
    group_count = conn.execute("SELECT COUNT(*) FROM split_groups").fetchone()[0]
    if group_count == 0:
        people_map = {
            row["name"]: row["id"]
            for row in conn.execute("SELECT id, name FROM people").fetchall()
        }
        groups = {
            "Flatmates": ["Lovepreet", "Garvit", "Hriday"],
            "Pool Group": ["Anubhav", "Aagam", "Aayush Bhaiya"],
        }
        for gname, members in groups.items():
            cur = conn.execute(
                "INSERT INTO split_groups (name, created_at) VALUES (?, ?)",
                (gname, now),
            )
            gid = cur.lastrowid
            for m in members:
                if m in people_map:
                    conn.execute(
                        "INSERT OR IGNORE INTO split_group_members (group_id, person_id) VALUES (?, ?)",
                        (gid, people_map[m]),
                    )

    # Seed categories only if empty
    cat_count = conn.execute("SELECT COUNT(*) FROM categories").fetchone()[0]
    if cat_count == 0:
        exp_cats = ["Food", "Rent", "Groceries", "Commute", "Shopping", "Bills", "Pool / Outing", "Other"]
        inc_cats = ["Salary", "Cashback", "Gift", "Dividend / Gain", "Other"]
        for i, name in enumerate(exp_cats, 1):
            conn.execute(
                "INSERT INTO categories (name, kind, sort_order) VALUES (?, 'expense', ?)",
                (name, i),
            )
        for i, name in enumerate(inc_cats, 1):
            conn.execute(
                "INSERT INTO categories (name, kind, sort_order) VALUES (?, 'income', ?)",
                (name, i),
            )

    # Always ensure core Silver asset exists
    conn.execute(
        """
        INSERT OR IGNORE INTO assets (asset_type, name, current_price, updated_at)
        VALUES ('Silver', 'Silver', 0.0, ?)
        """,
        (now,),
    )


# ---------------------------------------------------------------------------
# Settings & Auth Helpers
# ---------------------------------------------------------------------------

def get_settings(db_path: str | Path | None = None) -> dict[str, str]:
    conn = get_connection(db_path)
    try:
        rows = conn.execute("SELECT key, value FROM app_settings").fetchall()
        return {r["key"]: r["value"] for r in rows}
    finally:
        conn.close()


def update_app_preferences(
    theme: str | None = None,
    privacy_blur: bool | None = None,
    lock_enabled: bool | None = None,
    db_path: str | Path | None = None,
) -> dict[str, Any]:
    with atomic_tx(db_path) as conn:
        if theme is not None:
            if theme not in ("dark", "light", "system"):
                raise ValueError("Invalid theme")
            conn.execute(
                "INSERT OR REPLACE INTO app_settings (key, value) VALUES ('theme', ?)",
                (theme,),
            )
        if privacy_blur is not None:
            conn.execute(
                "INSERT OR REPLACE INTO app_settings (key, value) VALUES ('privacy_blur', ?)",
                ("1" if privacy_blur else "0",),
            )
        if lock_enabled is not None:
            conn.execute(
                "INSERT OR REPLACE INTO app_settings (key, value) VALUES ('lock_enabled', ?)",
                ("1" if lock_enabled else "0",),
            )
    s = get_settings(db_path)
    return {
        "theme": s.get("theme", "system"),
        "privacy_blur": s.get("privacy_blur", "0") == "1",
        "lock_enabled": s.get("lock_enabled", "1") == "1",
        "default_pin_changed": s.get("default_pin_changed", "0") == "1",
    }


def _session_secret() -> str:
    return os.environ.get("SESSION_SECRET", "")


def _pwd_fingerprint(stored_hash: str, default_pin_changed: bool = True) -> str:
    if not default_pin_changed:
        return "default"
    return hashlib.sha256(stored_hash.encode("utf-8")).hexdigest()[:12]


def _issue_stateless_token(
    expires_at: datetime,
    stored_password_hash: str,
    default_pin_changed: bool = True,
) -> str:
    exp_ts = int(expires_at.timestamp())
    fp = _pwd_fingerprint(stored_password_hash, default_pin_changed=default_pin_changed)
    nonce = secrets.token_urlsafe(16)
    secret = _session_secret()
    if not secret:
        return secrets.token_urlsafe(32)
    payload = f"pf2.{exp_ts}.{fp}.{nonce}"
    sig = hmac.new(secret.encode("utf-8"), payload.encode("utf-8"), hashlib.sha256).hexdigest()
    return f"{payload}.{sig}"


def _verify_stateless_token(
    token: str,
    stored_password_hash: str,
    default_pin_changed: bool = True,
) -> bool:
    secret = _session_secret()
    if not secret or not token.startswith("pf2."):
        return False
    parts = token.split(".")
    if len(parts) != 5:
        return False
    _, exp_str, fp, nonce, sig = parts
    try:
        exp_ts = int(exp_str)
    except ValueError:
        return False
    if exp_ts <= int(_utc_now().timestamp()):
        return False
    expected_fp = _pwd_fingerprint(stored_password_hash, default_pin_changed=default_pin_changed)
    if not hmac.compare_digest(fp, expected_fp):
        return False
    payload = f"pf2.{exp_ts}.{fp}.{nonce}"
    expected_sig = hmac.new(secret.encode("utf-8"), payload.encode("utf-8"), hashlib.sha256).hexdigest()
    return hmac.compare_digest(sig, expected_sig)


def authenticate_and_create_session(
    password: str,
    user_id: str | None = None,
    remember: bool = False,
    db_path: str | Path | None = None,
) -> tuple[str, int] | None:
    """Verify User ID + password and create a persisted session. Returns (raw_token, max_age_seconds) or None."""
    with atomic_tx(db_path) as conn:
        uid_row = conn.execute(
            "SELECT value FROM app_settings WHERE key = 'user_id'"
        ).fetchone()
        stored_uid = (uid_row["value"] if uid_row else "admin").strip().lower()
        if user_id is None or user_id.strip().lower() != stored_uid:
            return None

        row = conn.execute(
            "SELECT value FROM app_settings WHERE key = 'password_hash'"
        ).fetchone()
        if not row or not verify_password(password, row["value"]):
            return None

        now = _utc_now()
        conn.execute(
            "DELETE FROM sessions WHERE expires_at <= ? AND expires_at != '1970-01-01T00:00:00Z'",
            (_utc_iso(now),),
        )

        pin_row = conn.execute(
            "SELECT value FROM app_settings WHERE key = 'default_pin_changed'"
        ).fetchone()
        pin_changed = (pin_row["value"] == "1") if pin_row else False

        delta = timedelta(days=SESSION_DAYS_REMEMBER) if remember else timedelta(hours=SESSION_HOURS_TEMP)
        expires = now + delta
        raw_token = _issue_stateless_token(expires, row["value"], default_pin_changed=pin_changed)
        token_hash = _hash_token(raw_token)
        conn.execute(
            "INSERT INTO sessions (token_hash, remember, created_at, expires_at) VALUES (?, ?, ?, ?)",
            (token_hash, 1 if remember else 0, _utc_iso(now), _utc_iso(expires)),
        )
        max_age = int(delta.total_seconds()) if remember else 0
        return raw_token, max_age


def validate_session(token: str | None, db_path: str | Path | None = None) -> bool:
    if not token:
        return False
    token_hash = _hash_token(token)
    now_iso = _utc_iso()
    conn = get_connection(db_path)
    try:
        row = conn.execute(
            "SELECT expires_at FROM sessions WHERE token_hash = ?",
            (token_hash,),
        ).fetchone()
        if row:
            return row["expires_at"] > now_iso
        # Fallback for multi-container serverless runtimes sharing SESSION_SECRET
        pwd_row = conn.execute(
            "SELECT value FROM app_settings WHERE key = 'password_hash'"
        ).fetchone()
        pin_row = conn.execute(
            "SELECT value FROM app_settings WHERE key = 'default_pin_changed'"
        ).fetchone()
        pin_changed = (pin_row["value"] == "1") if pin_row else False
        if pwd_row and _verify_stateless_token(token, pwd_row["value"], default_pin_changed=pin_changed):
            return True
        return False
    finally:
        conn.close()


def revoke_session(token: str | None, db_path: str | Path | None = None) -> None:
    if not token:
        return
    token_hash = _hash_token(token)
    now_iso = _utc_iso()
    with atomic_tx(db_path) as conn:
        existing = conn.execute(
            "SELECT token_hash FROM sessions WHERE token_hash = ?",
            (token_hash,),
        ).fetchone()
        if existing:
            conn.execute(
                "UPDATE sessions SET expires_at = '1970-01-01T00:00:00Z' WHERE token_hash = ?",
                (token_hash,),
            )
        else:
            conn.execute(
                "INSERT INTO sessions (token_hash, remember, created_at, expires_at) VALUES (?, 0, ?, '1970-01-01T00:00:00Z')",
                (token_hash, now_iso),
            )


def update_credentials(
    current_password: str,
    new_user_id: str | None = None,
    new_password: str | None = None,
    db_path: str | Path | None = None,
) -> str:
    uid_clean = new_user_id.strip() if new_user_id is not None else None
    pwd_clean = new_password if new_password is not None and new_password != "" else None
    if uid_clean is None and pwd_clean is None:
        raise ValueError("Provide a new User ID or a new Password")
    if uid_clean is not None and len(uid_clean) < 2:
        raise ValueError("User ID must be at least 2 characters")
    if pwd_clean is not None and len(pwd_clean.strip()) < 4:
        raise ValueError("New password must be at least 4 characters")

    with atomic_tx(db_path) as conn:
        row = conn.execute(
            "SELECT value FROM app_settings WHERE key = 'password_hash'"
        ).fetchone()
        if not row or not verify_password(current_password, row["value"]):
            raise ValueError("Current password is incorrect")
        if uid_clean is not None:
            conn.execute(
                "INSERT OR REPLACE INTO app_settings (key, value) VALUES ('user_id', ?)",
                (uid_clean,),
            )
        if pwd_clean is not None:
            new_hash = hash_password(pwd_clean)
            conn.execute(
                "INSERT OR REPLACE INTO app_settings (key, value) VALUES ('password_hash', ?)",
                (new_hash,),
            )
        conn.execute(
            "INSERT OR REPLACE INTO app_settings (key, value) VALUES ('default_pin_changed', '1')"
        )
        final_uid = conn.execute("SELECT value FROM app_settings WHERE key = 'user_id'").fetchone()
        return final_uid["value"] if final_uid else "admin"


def change_password(
    current_password: str,
    new_password: str,
    db_path: str | Path | None = None,
) -> None:
    if not new_password or len(new_password.strip()) < 4:
        raise ValueError("New password must be at least 4 characters")
    update_credentials(current_password, new_password=new_password, db_path=db_path)


def reset_all_data(password: str, db_path: str | Path | None = None) -> None:
    """Verify password, wipe all transactions/custom data, and re-seed defaults while keeping current credentials."""
    with atomic_tx(db_path) as conn:
        row = conn.execute(
            "SELECT value FROM app_settings WHERE key = 'password_hash'"
        ).fetchone()
        if not row or not verify_password(password, row["value"]):
            raise ValueError("Password verification failed")
        saved_hash = row["value"]
        uid_row = conn.execute(
            "SELECT value FROM app_settings WHERE key = 'user_id'"
        ).fetchone()
        saved_uid = uid_row["value"] if uid_row else "admin"
        pin_changed_row = conn.execute(
            "SELECT value FROM app_settings WHERE key = 'default_pin_changed'"
        ).fetchone()
        pin_changed = pin_changed_row["value"] if pin_changed_row else "0"

        for tbl in (
            "notifications",
            "recurring_income_executions",
            "recurring_incomes",
            "autopay_executions",
            "autopays",
            "recurring_bill_payments",
            "recurring_bills",
            "reserve_entries",
            "reserves",
            "transaction_splits",
            "transactions",
            "split_group_members",
            "split_groups",
            "assets",
            "categories",
            "people",
            "wallets",
        ):
            conn.execute(f"DELETE FROM {tbl}")
        _seed_defaults(conn)
        conn.execute(
            "INSERT OR REPLACE INTO app_settings (key, value) VALUES ('user_id', ?)",
            (saved_uid,),
        )
        conn.execute(
            "INSERT OR REPLACE INTO app_settings (key, value) VALUES ('password_hash', ?)",
            (saved_hash,),
        )
        conn.execute(
            "INSERT OR REPLACE INTO app_settings (key, value) VALUES ('default_pin_changed', ?)",
            (pin_changed,),
        )


# ---------------------------------------------------------------------------
# Deterministic Accounting & Portfolio Computation
# ---------------------------------------------------------------------------

def _compute_wallet_balances(conn: sqlite3.Connection) -> dict[int, float]:
    wallets = conn.execute("SELECT id, opening_balance FROM wallets").fetchall()
    balances: dict[int, float] = {w["id"]: float(w["opening_balance"]) for w in wallets}

    # Expenses paid from my wallet
    for row in conn.execute(
        "SELECT wallet_id, SUM(amount) AS total FROM transactions WHERE action_type = 'expense' AND wallet_id IS NOT NULL GROUP BY wallet_id"
    ).fetchall():
        balances[row["wallet_id"]] = balances.get(row["wallet_id"], 0.0) - float(row["total"])

    # Income
    for row in conn.execute(
        "SELECT wallet_id, SUM(amount) AS total FROM transactions WHERE action_type = 'income' AND wallet_id IS NOT NULL GROUP BY wallet_id"
    ).fetchall():
        balances[row["wallet_id"]] = balances.get(row["wallet_id"], 0.0) + float(row["total"])

    # Transfers out
    for row in conn.execute(
        "SELECT from_id, SUM(amount) AS total FROM transactions WHERE action_type = 'transfer' AND from_type = 'wallet' GROUP BY from_id"
    ).fetchall():
        balances[row["from_id"]] = balances.get(row["from_id"], 0.0) - float(row["total"])

    # Transfers in
    for row in conn.execute(
        "SELECT to_id, SUM(amount) AS total FROM transactions WHERE action_type = 'transfer' AND to_type = 'wallet' GROUP BY to_id"
    ).fetchall():
        balances[row["to_id"]] = balances.get(row["to_id"], 0.0) + float(row["total"])

    # Investment buys
    for row in conn.execute(
        "SELECT wallet_id, SUM(amount) AS total FROM transactions WHERE action_type = 'invest_buy' AND wallet_id IS NOT NULL GROUP BY wallet_id"
    ).fetchall():
        balances[row["wallet_id"]] = balances.get(row["wallet_id"], 0.0) - float(row["total"])

    # Investment sells
    for row in conn.execute(
        "SELECT wallet_id, SUM(amount) AS total FROM transactions WHERE action_type = 'invest_sell' AND wallet_id IS NOT NULL GROUP BY wallet_id"
    ).fetchall():
        balances[row["wallet_id"]] = balances.get(row["wallet_id"], 0.0) + float(row["total"])

    # Wallet-funded Savings & Reserves transfers (isolated entries have wallet_id IS NULL)
    for row in conn.execute(
        "SELECT wallet_id, SUM(amount) AS total FROM reserve_entries WHERE entry_type = 'deposit' AND wallet_id IS NOT NULL GROUP BY wallet_id"
    ).fetchall():
        balances[row["wallet_id"]] = balances.get(row["wallet_id"], 0.0) - float(row["total"])

    for row in conn.execute(
        "SELECT wallet_id, SUM(amount) AS total FROM reserve_entries WHERE entry_type = 'withdrawal' AND wallet_id IS NOT NULL GROUP BY wallet_id"
    ).fetchall():
        balances[row["wallet_id"]] = balances.get(row["wallet_id"], 0.0) + float(row["total"])

    return {k: round2(v) for k, v in balances.items()}


def _compute_people_balances(conn: sqlite3.Connection) -> dict[int, float]:
    """
    Positive (+): Person owes me (Receivable)
    Negative (-): I owe Person (Payable)
    """
    people = conn.execute("SELECT id FROM people").fetchall()
    balances: dict[int, float] = {p["id"]: 0.0 for p in people}

    # 1. Expenses paid by my wallet with splits -> friends owe me their shares
    for row in conn.execute(
        """
        SELECT ts.person_id, SUM(ts.share_amount) AS total
        FROM transaction_splits ts
        JOIN transactions t ON t.id = ts.transaction_id
        WHERE t.action_type = 'expense' AND t.wallet_id IS NOT NULL
        GROUP BY ts.person_id
        """
    ).fetchall():
        balances[row["person_id"]] = balances.get(row["person_id"], 0.0) + float(row["total"])

    # 2. Expenses paid by a friend -> I owe that friend my_share
    for row in conn.execute(
        """
        SELECT paid_by_person_id, SUM(my_share) AS total
        FROM transactions
        WHERE action_type = 'expense' AND paid_by_person_id IS NOT NULL
        GROUP BY paid_by_person_id
        """
    ).fetchall():
        pid = row["paid_by_person_id"]
        balances[pid] = balances.get(pid, 0.0) - float(row["total"])

    # 3. Transfers FROM a person (they paid me / settled receivable) -> balance decreases
    for row in conn.execute(
        """
        SELECT from_id, SUM(amount) AS total
        FROM transactions
        WHERE action_type = 'transfer' AND from_type = 'person'
        GROUP BY from_id
        """
    ).fetchall():
        balances[row["from_id"]] = balances.get(row["from_id"], 0.0) - float(row["total"])

    # 4. Transfers TO a person (I paid them / settled payable) -> balance increases
    for row in conn.execute(
        """
        SELECT to_id, SUM(amount) AS total
        FROM transactions
        WHERE action_type = 'transfer' AND to_type = 'person'
        GROUP BY to_id
        """
    ).fetchall():
        balances[row["to_id"]] = balances.get(row["to_id"], 0.0) + float(row["total"])

    # 5. Settlement rounding/discount gains (settlement_role = 'variance' & action_type = 'income') -> balance increases
    for row in conn.execute(
        """
        SELECT paid_by_person_id, SUM(amount) AS total
        FROM transactions
        WHERE action_type = 'income' AND settlement_role = 'variance' AND paid_by_person_id IS NOT NULL
        GROUP BY paid_by_person_id
        """
    ).fetchall():
        balances[row["paid_by_person_id"]] = balances.get(row["paid_by_person_id"], 0.0) + float(row["total"])

    return {k: round2(v) for k, v in balances.items()}


def _compute_investments(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    assets = conn.execute(
        "SELECT id, asset_type, name, current_price, updated_at FROM assets ORDER BY CASE asset_type WHEN 'Silver' THEN 1 WHEN 'Mutual Fund' THEN 2 ELSE 3 END, name ASC"
    ).fetchall()

    txs = conn.execute(
        """
        SELECT id, date, action_type, amount, quantity, asset_id
        FROM transactions
        WHERE action_type IN ('invest_buy', 'invest_sell') AND asset_id IS NOT NULL
        ORDER BY date ASC, id ASC
        """
    ).fetchall()

    tx_by_asset: dict[int, list[sqlite3.Row]] = {}
    for t in txs:
        tx_by_asset.setdefault(t["asset_id"], []).append(t)

    holdings: list[dict[str, Any]] = []
    for a in assets:
        aid = a["id"]
        qty = 0.0
        cost_basis = 0.0
        realized_pnl = 0.0

        for t in tx_by_asset.get(aid, []):
            t_qty = float(t["quantity"])
            t_amt = float(t["amount"])
            if t["action_type"] == "invest_buy":
                qty += t_qty
                cost_basis += t_amt
            else:
                if qty <= 1e-9:
                    avg = 0.0
                else:
                    avg = cost_basis / qty
                sold_cost = avg * t_qty
                realized_pnl += (t_amt - sold_cost)
                qty -= t_qty
                cost_basis -= sold_cost
                if qty < 1e-7:
                    qty = 0.0
                    cost_basis = 0.0

        avg_buy_price = (cost_basis / qty) if qty > 1e-9 else 0.0
        current_price = float(a["current_price"])
        current_value = qty * current_price
        unrealized_pnl = current_value - cost_basis
        pnl_pct = (unrealized_pnl / cost_basis * 100.0) if cost_basis > 1e-9 else 0.0

        holdings.append(
            {
                "id": aid,
                "asset_type": a["asset_type"],
                "name": a["name"],
                "quantity": round(qty, 4),
                "avg_buy_price": round2(avg_buy_price),
                "invested_cost": round2(cost_basis),
                "current_price": round2(current_price),
                "current_value": round2(current_value),
                "unrealized_pnl": round2(unrealized_pnl),
                "unrealized_pnl_pct": round2(pnl_pct),
                "realized_pnl": round2(realized_pnl),
                "updated_at": a["updated_at"],
            }
        )
    return holdings


def _validate_asset_timeline(conn: sqlite3.Connection, asset_id: int) -> None:
    rows = conn.execute(
        """
        SELECT id, action_type, quantity
        FROM transactions
        WHERE action_type IN ('invest_buy', 'invest_sell') AND asset_id = ?
        ORDER BY date ASC, id ASC
        """,
        (asset_id,),
    ).fetchall()
    qty = 0.0
    for r in rows:
        if r["action_type"] == "invest_buy":
            qty += float(r["quantity"])
        else:
            qty -= float(r["quantity"])
            if qty < -1e-6:
                raise ValueError(
                    f"Insufficient asset quantity: sell exceeds held units at transaction #{r['id']}"
                )


def _bill_date_for_month(year: int, month: int, billing_day: int) -> date:
    last_dom = calendar.monthrange(year, month)[1]
    return date(year, month, min(max(1, billing_day), last_dom))


def _cycle_dates(ref: date, billing_day: int) -> tuple[date, date]:
    this_month_bill = _bill_date_for_month(ref.year, ref.month, billing_day)
    if ref >= this_month_bill:
        last_bill = this_month_bill
        ny, nm = (ref.year + 1, 1) if ref.month == 12 else (ref.year, ref.month + 1)
        next_bill = _bill_date_for_month(ny, nm, billing_day)
    else:
        py, pm = (ref.year - 1, 12) if ref.month == 1 else (ref.year, ref.month - 1)
        last_bill = _bill_date_for_month(py, pm, billing_day)
        next_bill = this_month_bill
    return last_bill, next_bill


def _compute_credit_card_details(
    conn: sqlite3.Connection,
    wallet_row: sqlite3.Row,
    current_balance: float,
    as_of_date: date | None = None,
) -> dict[str, Any]:
    """Compute statement billed due, unbilled spend, available limit, due date & reminder status."""
    ref = as_of_date or _ist_today()
    billing_day = max(1, min(31, int(wallet_row["billing_day"] or 16)))
    due_days = max(1, min(60, int(wallet_row["due_days"] or 19)))
    credit_limit = round2(max(0.0, float(wallet_row["credit_limit"] or 0.0)))

    last_bill, next_bill = _cycle_dates(ref, billing_day)

    due_date = last_bill + timedelta(days=due_days)
    days_until_due = (due_date - ref).days
    last_bill_iso = last_bill.strftime("%Y-%m-%d")

    wid = wallet_row["id"]
    open_bal = float(wallet_row["opening_balance"])
    obilled = float(wallet_row["opening_billed"] or 0.0)
    ounbilled = float(wallet_row["opening_unbilled"] or 0.0)
    ocycle = (wallet_row["opening_cycle_date"] or "").strip()
    if obilled > 0 or ounbilled > 0:
        # Once a newer billing date passes, opening_unbilled automatically rolls into billed
        if ocycle and last_bill_iso > ocycle:
            billed_charges = obilled + ounbilled
            unbilled_charges = 0.0
        else:
            billed_charges = obilled
            unbilled_charges = ounbilled
        total_credits = 0.0
    else:
        billed_charges = -open_bal if open_bal < 0 else 0.0
        total_credits = open_bal if open_bal > 0 else 0.0
        unbilled_charges = 0.0

    # Debits (swipes / purchases / outward transfers)
    debit_rows = conn.execute(
        """
        SELECT date, amount FROM transactions
        WHERE (action_type IN ('expense', 'invest_buy') AND wallet_id = ?)
           OR (action_type = 'transfer' AND from_type = 'wallet' AND from_id = ?)
        """,
        (wid, wid),
    ).fetchall()
    for r in debit_rows:
        # Inclusive of statement generation date: tx on/before last_bill_iso is Billed; strictly after is Unbilled
        if str(r["date"])[:10] <= last_bill_iso:
            billed_charges += float(r["amount"])
        else:
            unbilled_charges += float(r["amount"])

    # Credits (bill repayments / refunds / inward transfers)
    credit_rows = conn.execute(
        """
        SELECT amount FROM transactions
        WHERE (action_type IN ('income', 'invest_sell') AND wallet_id = ?)
           OR (action_type = 'transfer' AND to_type = 'wallet' AND to_id = ?)
        """,
        (wid, wid),
    ).fetchall()
    for r in credit_rows:
        total_credits += float(r["amount"])

    # FIFO payment allocation: credits clear Billed charges first, overflow reduces Unbilled
    billed_due = round2(max(0.0, billed_charges - total_credits))
    leftover_credits = max(0.0, total_credits - billed_charges)
    unbilled_amount = round2(max(0.0, unbilled_charges - leftover_credits))
    total_outstanding = round2(max(0.0, -current_balance))
    credit_surplus = round2(max(0.0, current_balance))

    available_limit = round2(max(0.0, credit_limit + current_balance)) if credit_limit > 0 else None
    utilization_pct = round2(min(100.0, (total_outstanding / credit_limit) * 100.0)) if credit_limit > 0 else 0.0

    due_fmt = due_date.strftime("%d %b %Y")
    next_bill_fmt = next_bill.strftime("%d %b %Y")
    if billed_due >= 0.01:
        if days_until_due < 0:
            reminder_level = "overdue"
            reminder_text = f"OVERDUE by {-days_until_due} day(s)! Due was {due_fmt}"
        elif days_until_due == 0:
            reminder_level = "due_today"
            reminder_text = f"Due TODAY ({due_fmt}) • 0 days remaining"
        elif days_until_due <= 5:
            reminder_level = "due_soon"
            reminder_text = f"Due {due_fmt} • {days_until_due} day(s) remaining"
        else:
            reminder_level = "billed"
            reminder_text = f"Pay before {due_fmt} • {days_until_due} days remaining"
    else:
        reminder_level = "clear"
        reminder_text = f"Billed due ₹0.00 • Next bill {next_bill_fmt}"

    return {
        "credit_limit": credit_limit,
        "available_limit": available_limit,
        "utilization_pct": utilization_pct,
        "billing_day": billing_day,
        "due_days": due_days,
        "last_bill_date": last_bill_iso,
        "next_bill_date": next_bill.strftime("%Y-%m-%d"),
        "due_date": due_date.strftime("%Y-%m-%d"),
        "days_until_due": days_until_due,
        "billed_due": billed_due,
        "unbilled_amount": unbilled_amount,
        "total_outstanding": total_outstanding,
        "credit_surplus": credit_surplus,
        "reminder_level": reminder_level,
        "reminder_text": reminder_text,
    }


def _wallet_to_dict(
    conn: sqlite3.Connection,
    r: sqlite3.Row,
    bal: float,
    as_of_date: date | None = None,
) -> dict[str, Any]:
    item: dict[str, Any] = {
        "id": r["id"],
        "name": r["name"],
        "wallet_type": r["wallet_type"],
        "description": r["description"],
        "opening_balance": round2(r["opening_balance"]),
        "opening_billed": round2(float(r["opening_billed"] or 0.0)),
        "opening_unbilled": round2(float(r["opening_unbilled"] or 0.0)),
        "credit_limit": round2(float(r["credit_limit"] or 0.0)),
        "billing_day": int(r["billing_day"] or 16),
        "due_days": int(r["due_days"] or 19),
        "balance": bal,
        "is_archived": bool(r["is_archived"]),
        "sort_order": r["sort_order"],
    }
    if r["wallet_type"] == "credit_card":
        item["credit_card"] = _compute_credit_card_details(conn, r, bal, as_of_date=as_of_date)
    else:
        item["credit_card"] = None
    return item


# ---------------------------------------------------------------------------
# Read Queries (Dashboard, People, Investments, History, Settings)
# ---------------------------------------------------------------------------

def get_wallets(
    include_archived: bool = False,
    as_of_date: date | None = None,
    db_path: str | Path | None = None,
) -> list[dict[str, Any]]:
    conn = get_connection(db_path)
    try:
        balances = _compute_wallet_balances(conn)
        sql = "SELECT * FROM wallets"
        if not include_archived:
            sql += " WHERE is_archived = 0"
        sql += " ORDER BY sort_order ASC, id ASC"
        rows = conn.execute(sql).fetchall()
        return [
            _wallet_to_dict(conn, r, balances.get(r["id"], round2(r["opening_balance"])), as_of_date=as_of_date)
            for r in rows
        ]
    finally:
        conn.close()


def get_people(include_archived: bool = False, db_path: str | Path | None = None) -> list[dict[str, Any]]:
    conn = get_connection(db_path)
    try:
        balances = _compute_people_balances(conn)
        sql = "SELECT * FROM people"
        if not include_archived:
            sql += " WHERE is_archived = 0"
        sql += " ORDER BY name COLLATE NOCASE ASC"
        rows = conn.execute(sql).fetchall()
        result = []
        for r in rows:
            bal = balances.get(r["id"], 0.0)
            keys = set(r.keys())
            raw_rec = str(r["receivable_status"] or "potential").strip().lower() if "receivable_status" in keys else "potential"
            rec_status = raw_rec if raw_rec in ("confirmed", "potential") else "potential"
            raw_pay = str(r["payable_status"] or "current_cycle").strip().lower() if "payable_status" in keys else "current_cycle"
            pay_status = raw_pay if raw_pay in ("current_cycle", "deferred") else "current_cycle"
            result.append(
                {
                    "id": r["id"],
                    "name": r["name"],
                    "note": r["note"],
                    "balance": bal,
                    "is_archived": bool(r["is_archived"]),
                    "receivable_status": rec_status,
                    "payable_status": pay_status,
                }
            )
        # Sort by largest open balance descending (abs), settled at bottom alphabetically
        result.sort(key=lambda x: (0 if abs(x["balance"]) >= 0.01 else 1, -abs(x["balance"]), x["name"].lower()))
        return result
    finally:
        conn.close()


def get_person_ledger(person_id: int, db_path: str | Path | None = None) -> dict[str, Any]:
    conn = get_connection(db_path)
    try:
        person = conn.execute("SELECT * FROM people WHERE id = ?", (person_id,)).fetchone()
        if not person:
            raise ValueError("Person not found")
        balances = _compute_people_balances(conn)
        wallets_map = {r["id"]: r["name"] for r in conn.execute("SELECT id, name FROM wallets").fetchall()}
        people_map = {r["id"]: r["name"] for r in conn.execute("SELECT id, name FROM people").fetchall()}

        tx_rows = conn.execute(
            """
            SELECT DISTINCT t.*, ts.share_amount AS person_split_share
            FROM transactions t
            LEFT JOIN transaction_splits ts ON ts.transaction_id = t.id AND ts.person_id = ?
            WHERE (t.action_type = 'expense' AND t.wallet_id IS NOT NULL AND ts.person_id = ?)
               OR (t.action_type = 'expense' AND t.paid_by_person_id = ?)
               OR (t.action_type = 'transfer' AND ((t.from_type = 'person' AND t.from_id = ?) OR (t.to_type = 'person' AND t.to_id = ?)))
               OR (t.action_type = 'income' AND t.settlement_role = 'variance' AND t.paid_by_person_id = ?)
            ORDER BY t.date DESC, t.id DESC
            """,
            (person_id, person_id, person_id, person_id, person_id, person_id),
        ).fetchall()

        entries = []
        for r in tx_rows:
            delta = 0.0
            summary = ""
            keys = set(r.keys())
            s_role = (r["settlement_role"] or "") if "settlement_role" in keys else ""
            s_gid = (r["settlement_group_id"] or "") if "settlement_group_id" in keys else ""
            raw_meta = (r["settlement_meta"] or "") if "settlement_meta" in keys else ""
            s_meta = None
            if raw_meta:
                try:
                    s_meta = json.loads(raw_meta)
                except Exception:
                    s_meta = None

            if s_role == "variance":
                if r["action_type"] == "expense":
                    delta = -float(r["my_share"])
                    summary = "Settlement Adjustment — Waived / Rounding"
                else:
                    delta = float(r["amount"])
                    summary = "Settlement Adjustment — Rounding / Discount"
            elif r["action_type"] == "expense" and r["wallet_id"] is not None:
                delta = float(r["person_split_share"] or 0.0)
                wname = wallets_map.get(r["wallet_id"], "Wallet")
                summary = f"You paid via {wname} (Total ₹{r['amount']:.2f})"
            elif r["action_type"] == "expense" and r["paid_by_person_id"] == person_id:
                delta = -float(r["my_share"])
                if (r["borrow_mode"] or "") == "liability_only":
                    summary = f"{person['name']} paid your bill (Liability only)"
                else:
                    summary = f"{person['name']} paid (Total ₹{r['amount']:.2f}, Your share ₹{r['my_share']:.2f})"
            elif r["action_type"] == "transfer":
                if r["from_type"] == "person" and r["from_id"] == person_id:
                    delta = -float(r["amount"])
                    to_name = wallets_map.get(r["to_id"], "Wallet") if r["to_type"] == "wallet" else people_map.get(r["to_id"], "Person")
                    summary = f"{person['name']} paid → {to_name}"
                else:
                    delta = float(r["amount"])
                    from_name = wallets_map.get(r["from_id"], "Wallet") if r["from_type"] == "wallet" else people_map.get(r["from_id"], "Person")
                    summary = f"{from_name} paid → {person['name']}"

            entries.append(
                {
                    "id": r["id"],
                    "date": r["date"],
                    "action_type": r["action_type"],
                    "category_name": r["category_name"],
                    "borrow_mode": r["borrow_mode"] or "",
                    "note": r["note"],
                    "amount": round2(r["amount"]),
                    "delta": round2(delta),
                    "summary": summary,
                    "settlement_group_id": s_gid,
                    "settlement_role": s_role,
                    "settlement_meta": s_meta,
                }
            )

        return {
            "person": {
                "id": person["id"],
                "name": person["name"],
                "note": person["note"],
                "balance": balances.get(person_id, 0.0),
                "is_archived": bool(person["is_archived"]),
            },
            "entries": entries,
        }
    finally:
        conn.close()


def get_investments_summary(db_path: str | Path | None = None) -> dict[str, Any]:
    conn = get_connection(db_path)
    try:
        holdings = _compute_investments(conn)
        silver = next((h for h in holdings if h["asset_type"] == "Silver" and h["name"] == "Silver"), None)
        others = [h for h in holdings if not (h["asset_type"] == "Silver" and h["name"] == "Silver")]

        total_invested = round2(sum(h["invested_cost"] for h in holdings))
        total_current = round2(sum(h["current_value"] for h in holdings))
        total_unrealized = round2(total_current - total_invested)
        total_pnl_pct = round2((total_unrealized / total_invested * 100.0) if total_invested > 1e-9 else 0.0)

        # Silver purchase log
        silver_logs = []
        if silver:
            rows = conn.execute(
                """
                SELECT t.id, t.date, t.action_type, t.amount, t.quantity, t.note, w.name AS wallet_name
                FROM transactions t
                LEFT JOIN wallets w ON w.id = t.wallet_id
                WHERE t.asset_id = ? AND t.action_type IN ('invest_buy', 'invest_sell')
                ORDER BY t.date DESC, t.id DESC
                """,
                (silver["id"],),
            ).fetchall()
            for r in rows:
                rate = (float(r["amount"]) / float(r["quantity"])) if float(r["quantity"]) > 0 else 0.0
                silver_logs.append(
                    {
                        "id": r["id"],
                        "date": r["date"],
                        "action_type": r["action_type"],
                        "amount": round2(r["amount"]),
                        "quantity": round(float(r["quantity"]), 4),
                        "rate_per_gram": round2(rate),
                        "wallet_name": r["wallet_name"] or "",
                        "note": r["note"],
                    }
                )

        return {
            "summary": {
                "total_invested": total_invested,
                "total_current_value": total_current,
                "unrealized_pnl": total_unrealized,
                "unrealized_pnl_pct": total_pnl_pct,
            },
            "silver": silver,
            "silver_logs": silver_logs,
            "holdings": holdings,
            "mf_stocks": others,
        }
    finally:
        conn.close()


def get_dashboard(
    as_of_date: date | None = None,
    as_of_dt: datetime | None = None,
    db_path: str | Path | None = None,
) -> dict[str, Any]:
    if as_of_dt is not None:
        sync_ist_automations(as_of_dt=as_of_dt, db_path=db_path)
        if as_of_date is None:
            as_of_date = as_of_dt.astimezone(IST).date()
    elif as_of_date is None:
        sync_ist_automations(db_path=db_path)

    conn = get_connection(db_path)
    try:
        wallet_balances = _compute_wallet_balances(conn)
        people_balances = _compute_people_balances(conn)
        holdings = _compute_investments(conn)

        wallet_rows = conn.execute(
            "SELECT * FROM wallets WHERE is_archived = 0 ORDER BY sort_order ASC, id ASC"
        ).fetchall()
        all_wallet_rows = conn.execute("SELECT * FROM wallets ORDER BY sort_order ASC, id ASC").fetchall()

        wallets = [
            _wallet_to_dict(conn, r, wallet_balances.get(r["id"], 0.0), as_of_date=as_of_date)
            for r in wallet_rows
        ]

        # Compute totals across ALL wallets (including archived if any non-zero)
        bank_cash_total = 0.0
        credit_card_net = 0.0
        billed_card_due = 0.0
        unbilled_card_amount = 0.0
        card_reminders: list[dict[str, Any]] = []
        for r in all_wallet_rows:
            bal = wallet_balances.get(r["id"], 0.0)
            if r["wallet_type"] in ("bank", "cash"):
                bank_cash_total += bal
            elif r["wallet_type"] == "credit_card":
                credit_card_net += bal
                cc = _compute_credit_card_details(conn, r, bal, as_of_date=as_of_date)
                billed_card_due += cc["billed_due"]
                unbilled_card_amount += cc["unbilled_amount"]
                if not r["is_archived"] and cc["billed_due"] >= 0.01:
                    card_reminders.append({"wallet_id": r["id"], "name": r["name"], **cc})

        bank_cash_total = round2(bank_cash_total)
        credit_card_net = round2(credit_card_net)
        billed_card_due = round2(billed_card_due)
        unbilled_card_amount = round2(unbilled_card_amount)
        # Positive due means money owed on credit card(s)
        axis_due = round2(max(0.0, -credit_card_net))

        net_friend_dues = round2(sum(people_balances.values()))
        owed_to_me = round2(sum(v for v in people_balances.values() if v > 0))
        i_owe = round2(sum(-v for v in people_balances.values() if v < 0))

        total_investment_value = round2(sum(h["current_value"] for h in holdings))
        total_investment_cost = round2(sum(h["invested_cost"] for h in holdings))

        true_net_worth = round2(bank_cash_total + credit_card_net + net_friend_dues + total_investment_value)

        # Charts data:
        # 1. Asset Allocation (Banks & Cash, Receivables, Silver, MF & Stocks)
        silver_val = round2(sum(h["current_value"] for h in holdings if h["asset_type"] == "Silver"))
        mf_stock_val = round2(sum(h["current_value"] for h in holdings if h["asset_type"] != "Silver"))
        allocation = [
            {"label": "Bank & Cash", "value": round2(max(0.0, bank_cash_total))},
            {"label": "Receivables", "value": round2(max(0.0, owed_to_me))},
            {"label": "Silver", "value": silver_val},
            {"label": "MF & Stocks", "value": mf_stock_val},
        ]

        # 2. Monthly Expense Breakdown (current month in IST, excluding non-cash settlement rounding)
        cur_month = _ist_now().strftime("%Y-%m")
        cat_rows = conn.execute(
            """
            SELECT category_name, SUM(my_share) AS total
            FROM transactions
            WHERE action_type = 'expense' AND substr(date, 1, 7) = ? AND settlement_role != 'variance'
            GROUP BY category_name
            ORDER BY total DESC
            """,
            (cur_month,),
        ).fetchall()
        monthly_categories = [
            {"category": r["category_name"] or "Other", "amount": round2(r["total"])}
            for r in cat_rows
            if float(r["total"]) > 0
        ]

        # Fallback: if current month has no expenses, show all-time category breakdown so chart isn't blank
        chart_scope = f"This Month ({cur_month})"
        if not monthly_categories:
            all_cat_rows = conn.execute(
                """
                SELECT category_name, SUM(my_share) AS total
                FROM transactions
                WHERE action_type = 'expense' AND settlement_role != 'variance'
                GROUP BY category_name
                ORDER BY total DESC
                """
            ).fetchall()
            if all_cat_rows:
                monthly_categories = [
                    {"category": r["category_name"] or "Other", "amount": round2(r["total"])}
                    for r in all_cat_rows
                    if float(r["total"]) > 0
                ]
                chart_scope = "All Time"

        bills_overview = _build_recurring_bills_overview(conn, as_of_date=as_of_date)
        bill_reminders = [b for b in bills_overview["bills"] if b["status"] in ("overdue", "due")]
        now_ist = (as_of_dt.astimezone(IST) if as_of_dt else _ist_now())
        autopays_ov = _build_autopays_overview(conn, now_ist)
        rec_incomes_ov = _build_recurring_incomes_overview(conn, now_ist)
        unread_notifications = conn.execute(
            f"SELECT COUNT(*) FROM notifications WHERE is_read = 0 AND {_ALLOWED_NOTIF_SQL}"
        ).fetchone()[0]

        return {
            "kpis": {
                "bank_cash_total": bank_cash_total,
                "axis_card_due": axis_due,
                "billed_card_due": billed_card_due,
                "unbilled_card_amount": unbilled_card_amount,
                "credit_card_net": credit_card_net,
                "net_friend_dues": net_friend_dues,
                "owed_to_me": owed_to_me,
                "i_owe": i_owe,
                "total_investment_value": total_investment_value,
                "total_investment_cost": total_investment_cost,
                "true_net_worth": true_net_worth,
            },
            "wallets": wallets,
            "card_reminders": card_reminders,
            "bill_reminders": bill_reminders,
            "bills_summary": bills_overview["summary"],
            "autopays_summary": autopays_ov["summary"],
            "recurring_incomes_summary": rec_incomes_ov["summary"],
            "unread_notifications": int(unread_notifications),
            "charts": {
                "allocation": allocation,
                "expense_breakdown": monthly_categories,
                "expense_scope": chart_scope,
            },
        }
    finally:
        conn.close()


def _shift_ym(year: int, month: int, delta: int) -> tuple[int, int]:
    idx = (year * 12 + (month - 1)) + delta
    return idx // 12, (idx % 12) + 1


def _ym_bounds(year: int, month: int) -> tuple[date, date]:
    last_dom = calendar.monthrange(year, month)[1]
    return date(year, month, 1), date(year, month, last_dom)


def _analytics_timeframe_spec(timeframe: str, ref: date) -> dict[str, Any]:
    tf = (timeframe or "this_month").strip().lower()
    valid = ("this_month", "last_month", "last_3m", "last_6m", "this_year", "all_time")
    if tf not in valid:
        raise ValueError(f"Invalid timeframe '{timeframe}'. Must be one of: {', '.join(valid)}")

    if tf == "this_month":
        cs, ce = _ym_bounds(ref.year, ref.month)
        py, pm = _shift_ym(ref.year, ref.month, -1)
        ps, pe = _ym_bounds(py, pm)
        label = f"This Month ({ref.strftime('%b %Y')})"
        prev_label = date(py, pm, 1).strftime("%b %Y")
        trend_end = (ref.year, ref.month)
        trend_months = 6
    elif tf == "last_month":
        cy, cm = _shift_ym(ref.year, ref.month, -1)
        cs, ce = _ym_bounds(cy, cm)
        py, pm = _shift_ym(ref.year, ref.month, -2)
        ps, pe = _ym_bounds(py, pm)
        label = f"Last Month ({cs.strftime('%b %Y')})"
        prev_label = date(py, pm, 1).strftime("%b %Y")
        trend_end = (cy, cm)
        trend_months = 6
    elif tf == "last_3m":
        sy, sm = _shift_ym(ref.year, ref.month, -2)
        cs, _ = _ym_bounds(sy, sm)
        _, ce = _ym_bounds(ref.year, ref.month)
        psy, psm = _shift_ym(ref.year, ref.month, -5)
        pey, pem = _shift_ym(ref.year, ref.month, -3)
        ps, _ = _ym_bounds(psy, psm)
        _, pe = _ym_bounds(pey, pem)
        label = f"Last 3 Months ({cs.strftime('%b %Y')} – {ce.strftime('%b %Y')})"
        prev_label = "Prior 3 Months"
        trend_end = (ref.year, ref.month)
        trend_months = 3
    elif tf == "last_6m":
        sy, sm = _shift_ym(ref.year, ref.month, -5)
        cs, _ = _ym_bounds(sy, sm)
        _, ce = _ym_bounds(ref.year, ref.month)
        psy, psm = _shift_ym(ref.year, ref.month, -11)
        pey, pem = _shift_ym(ref.year, ref.month, -6)
        ps, _ = _ym_bounds(psy, psm)
        _, pe = _ym_bounds(pey, pem)
        label = f"Last 6 Months ({cs.strftime('%b %Y')} – {ce.strftime('%b %Y')})"
        prev_label = "Prior 6 Months"
        trend_end = (ref.year, ref.month)
        trend_months = 6
    elif tf == "this_year":
        cs, ce = date(ref.year, 1, 1), date(ref.year, 12, 31)
        ps, pe = date(ref.year - 1, 1, 1), date(ref.year - 1, 12, 31)
        label = f"This Year ({ref.year})"
        prev_label = str(ref.year - 1)
        trend_end = (ref.year, ref.month)
        trend_months = ref.month
    else:
        cs, ce = None, None
        ps, pe = None, None
        label = "All Time"
        prev_label = None
        trend_end = (ref.year, ref.month)
        trend_months = 12

    return {
        "timeframe": tf,
        "label": label,
        "prev_label": prev_label,
        "cur_start": cs.strftime("%Y-%m-%d") if cs else None,
        "cur_end": ce.strftime("%Y-%m-%d") if ce else None,
        "prev_start": ps.strftime("%Y-%m-%d") if ps else None,
        "prev_end": pe.strftime("%Y-%m-%d") if pe else None,
        "trend_end": trend_end,
        "trend_months": trend_months,
    }


def _pct_delta(cur: float, prev: float) -> float | None:
    if prev <= 1e-9:
        return None
    return round(((cur - prev) / prev) * 100.0, 1)


def get_analytics(
    timeframe: str = "this_month",
    as_of_date: date | None = None,
    db_path: str | Path | None = None,
) -> dict[str, Any]:
    """
    Strictly read-only Analytics & Insights engine reconciling to the exact rupee
    with dashboard KPIs, Spend Capacity, Credit Utilization, Cash Flow, Investments,
    Friend Net Exposure, and isolated Savings & Reserves snapshot.
    """
    ref = as_of_date or _ist_today()
    spec = _analytics_timeframe_spec(timeframe, ref)

    conn = get_connection(db_path)
    try:
        wallet_balances = _compute_wallet_balances(conn)
        people_balances = _compute_people_balances(conn)
        holdings = _compute_investments(conn)
        all_wallet_rows = conn.execute("SELECT * FROM wallets ORDER BY sort_order ASC, id ASC").fetchall()
        wallet_name_map = {r["id"]: r["name"] for r in all_wallet_rows}
        people_rows = conn.execute("SELECT id, name, is_archived, receivable_status, payable_status FROM people ORDER BY name ASC").fetchall()
        people_name_map = {r["id"]: r["name"] for r in people_rows}
        people_status_map = {
            r["id"]: (
                str(r["receivable_status"] or "potential").strip().lower()
                if str(r["receivable_status"] or "potential").strip().lower() in ("confirmed", "potential")
                else "potential"
            )
            for r in people_rows
        }
        people_payable_status_map = {
            r["id"]: (
                str(r["payable_status"] or "current_cycle").strip().lower()
                if "payable_status" in r.keys()
                and str(r["payable_status"] or "current_cycle").strip().lower() in ("current_cycle", "deferred")
                else "current_cycle"
            )
            for r in people_rows
        }

        bank_cash_total = 0.0
        credit_card_net = 0.0
        billed_card_due = 0.0
        cc_billed_due_this_month = 0.0
        cc_billed_due_next_month = 0.0
        unbilled_card_amount = 0.0
        total_credit_limit = 0.0
        card_reminders: list[dict[str, Any]] = []
        cur_ym = ref.strftime("%Y-%m")
        cur_month_label = ref.strftime("%b %Y")

        for r in all_wallet_rows:
            bal = wallet_balances.get(r["id"], 0.0)
            if r["wallet_type"] in ("bank", "cash"):
                bank_cash_total += bal
            elif r["wallet_type"] == "credit_card":
                credit_card_net += bal
                cc = _compute_credit_card_details(conn, r, bal, as_of_date=ref)
                billed_card_due += cc["billed_due"]
                unbilled_card_amount += cc["unbilled_amount"]
                total_credit_limit += float(cc["credit_limit"] or 0.0)
                if cc["billed_due"] >= 0.01:
                    cc_due_ym = str(cc.get("due_date") or "")[:7]
                    if not cc_due_ym or cc_due_ym <= cur_ym:
                        cc_billed_due_this_month += cc["billed_due"]
                    else:
                        cc_billed_due_next_month += cc["billed_due"]
                if not r["is_archived"] and cc["billed_due"] >= 0.01:
                    card_reminders.append({"wallet_id": r["id"], "name": r["name"], **cc})

        bank_cash_total = round2(bank_cash_total)
        credit_card_net = round2(credit_card_net)
        billed_card_due = round2(billed_card_due)
        cc_billed_due_this_month = round2(cc_billed_due_this_month)
        cc_billed_due_next_month = round2(cc_billed_due_next_month)
        unbilled_card_amount = round2(unbilled_card_amount)
        credit_card_outstanding = round2(max(0.0, -credit_card_net))
        total_credit_limit = round2(total_credit_limit)
        credit_utilization_pct = (
            round((credit_card_outstanding / total_credit_limit) * 100.0, 1)
            if total_credit_limit > 0
            else 0.0
        )

        owed_to_me = round2(sum(v for v in people_balances.values() if v > 0))
        confirmed_receivables = round2(
            sum(v for pid, v in people_balances.items() if v > 0 and people_status_map.get(pid) == "confirmed")
        )
        potential_receivables = round2(max(0.0, owed_to_me - confirmed_receivables))
        i_owe = round2(sum(-v for v in people_balances.values() if v < 0))
        current_cycle_payables = round2(
            sum(-v for pid, v in people_balances.items() if v < 0 and people_payable_status_map.get(pid) == "current_cycle")
        )
        deferred_payables = round2(max(0.0, i_owe - current_cycle_payables))
        net_friend_dues = round2(owed_to_me - i_owe)

        total_investment_value = round2(sum(h["current_value"] for h in holdings))
        total_investment_cost = round2(sum(h["invested_cost"] for h in holdings))
        true_net_worth = round2(bank_cash_total + credit_card_net + net_friend_dues + total_investment_value)

        bills_overview = _build_recurring_bills_overview(conn, as_of_date=ref)
        bills_summary = bills_overview["summary"]
        bills_due_now = round2(bills_summary["total_due_now"])
        bills_upcoming = round2(bills_summary["upcoming_total"])
        recurring_commitments = round2(bills_due_now + bills_upcoming)
        bills_due_this_month = 0.0
        bills_due_next_month = 0.0
        for b in bills_overview["bills"]:
            if b["status"] in ("overdue", "due", "upcoming"):
                b_due_ym = str(b.get("due_date") or "")[:7]
                b_amt = float(b.get("amount") or 0.0)
                if not b_due_ym or b_due_ym <= cur_ym:
                    bills_due_this_month += b_amt
                else:
                    bills_due_next_month += b_amt
        bills_due_this_month = round2(bills_due_this_month)
        bills_due_next_month = round2(bills_due_next_month)

        # Spend Capacity & Safe-to-Spend Gauge (Overall vs Current-Month + Two-Cycle Cash Flow Waterfall)
        upcoming_commitments = round2(billed_card_due + recurring_commitments + i_owe)
        spend_capacity = round2(bank_cash_total - upcoming_commitments)
        current_month_commitments = round2(cc_billed_due_this_month + bills_due_this_month + i_owe)
        current_month_safe_to_spend = round2(bank_cash_total - current_month_commitments)
        next_month_commitments = round2(cc_billed_due_next_month + bills_due_next_month)
        days_in_month = calendar.monthrange(ref.year, ref.month)[1]
        days_remaining_month = max(1, (days_in_month - ref.day) + 1)
        daily_spend_allowance = round2(max(0.0, spend_capacity) / days_remaining_month)
        current_month_daily_allowance = round2(max(0.0, current_month_safe_to_spend) / days_remaining_month)
        committed_pct_of_cash = (
            round(min(100.0, (upcoming_commitments / bank_cash_total) * 100.0), 1)
            if bank_cash_total > 0
            else (100.0 if upcoming_commitments > 0 else 0.0)
        )
        current_month_committed_pct = (
            round(min(100.0, (current_month_commitments / bank_cash_total) * 100.0), 1)
            if bank_cash_total > 0
            else (100.0 if current_month_commitments > 0 else 0.0)
        )

        # Cycle 1 — Current Obligations (Priority 1, Reserves, Potential Red receivables, & Deferred Red payables excluded)
        cycle1_commitments = round2(billed_card_due + bills_due_now + current_cycle_payables)
        cycle1_repayment_capacity = round2(bank_cash_total + confirmed_receivables)
        cycle1_cash_before_receivables = round2(bank_cash_total - cycle1_commitments)
        cycle1_cash_shortfall = round2(max(0.0, cycle1_commitments - bank_cash_total))
        cycle1_net_position = round2(cycle1_repayment_capacity - cycle1_commitments)
        cycle1_safe_to_spend = round2(max(0.0, cycle1_net_position))
        cycle1_uncovered_deficit = round2(max(0.0, -cycle1_net_position))
        cycle1_receivables_to_collect = round2(min(confirmed_receivables, cycle1_cash_shortfall))
        if bank_cash_total >= cycle1_commitments:
            cycle1_coverage_status = "covered_by_cash"
        elif cycle1_repayment_capacity >= cycle1_commitments:
            cycle1_coverage_status = "collect_confirmed"
        else:
            cycle1_coverage_status = "uncovered_deficit"
        if cycle1_commitments <= 0:
            cycle1_covered_pct = 100.0
        elif cycle1_repayment_capacity <= 0:
            cycle1_covered_pct = 0.0
        else:
            cycle1_covered_pct = round(min(100.0, (cycle1_repayment_capacity / cycle1_commitments) * 100.0), 1)
        cycle1_daily_limit = round2(cycle1_safe_to_spend / days_remaining_month)

        # Fetch strictly operational Income & Expense rows (transfers, CC repayments, invest, reserve entries excluded)
        tx_rows = conn.execute(
            """
            SELECT id, date, action_type, amount, my_share, category_name,
                   wallet_id, paid_by_person_id, borrow_mode, note, is_split, settlement_role
            FROM transactions
            WHERE action_type IN ('income', 'expense')
            ORDER BY date DESC, id DESC
            """
        ).fetchall()

        cs, ce = spec["cur_start"], spec["cur_end"]
        ps, pe = spec["prev_start"], spec["prev_end"]
        cur_ym = ref.strftime("%Y-%m")

        def _in_range(d_str: str, s: str | None, e: str | None) -> bool:
            if s and d_str < s:
                return False
            if e and d_str > e:
                return False
            return True

        period_income = 0.0
        period_expenses = 0.0
        prev_income = 0.0
        prev_expenses = 0.0
        mtd_expenses = 0.0
        last_month_ym = "%04d-%02d" % _shift_ym(ref.year, ref.month, -1)
        last_month_expenses = 0.0
        settle_gains = 0.0
        settle_losses = 0.0
        settle_var_count = 0

        cat_totals: dict[str, dict[str, Any]] = {}
        weekday_totals = [0.0] * 7  # 0=Mon .. 6=Sun
        weekday_dates: list[set[str]] = [set() for _ in range(7)]
        monthday_totals = [0.0] * 31  # index 0=day 1 .. 30=day 31
        week_start = ref - timedelta(days=ref.weekday())
        week_end = week_start + timedelta(days=6)
        this_week_totals = [0.0] * 7
        top_expenses: list[dict[str, Any]] = []
        monthly_buckets: dict[str, dict[str, float]] = {}

        for r in tx_rows:
            d_str = str(r["date"])[:10]
            ym = d_str[:7]
            atype = r["action_type"]
            val = float(r["amount"]) if atype == "income" else float(r["my_share"])
            if val <= 0:
                continue

            s_role = (r["settlement_role"] or "") if "settlement_role" in r.keys() else ""
            if s_role == "variance":
                if _in_range(d_str, cs, ce):
                    if atype == "income":
                        settle_gains += val
                    else:
                        settle_losses += val
                    settle_var_count += 1
                continue

            d_obj: date | None = None
            try:
                d_obj = date.fromisoformat(d_str)
            except ValueError:
                d_obj = None

            b = monthly_buckets.setdefault(ym, {"income": 0.0, "expense": 0.0})
            if atype == "income":
                b["income"] += val
            else:
                b["expense"] += val

            if atype == "expense":
                if ym == cur_ym:
                    mtd_expenses += val
                elif ym == last_month_ym:
                    last_month_expenses += val
                if d_obj is not None and week_start <= d_obj <= week_end:
                    this_week_totals[d_obj.weekday()] += val

            if _in_range(d_str, ps, pe):
                if atype == "income":
                    prev_income += val
                else:
                    prev_expenses += val

            if _in_range(d_str, cs, ce):
                if atype == "income":
                    period_income += val
                else:
                    period_expenses += val
                    cat = (r["category_name"] or "Other").strip() or "Other"
                    c_entry = cat_totals.setdefault(cat, {"category": cat, "amount": 0.0, "count": 0})
                    c_entry["amount"] += val
                    c_entry["count"] += 1

                    if d_obj is not None:
                        wd_idx = d_obj.weekday()
                        weekday_totals[wd_idx] += val
                        weekday_dates[wd_idx].add(d_str)
                        monthday_totals[d_obj.day - 1] += val

                    payer = (
                        wallet_name_map.get(r["wallet_id"], "")
                        if r["wallet_id"]
                        else (f"Paid by {people_name_map.get(r['paid_by_person_id'], 'Friend')}" if r["paid_by_person_id"] else "")
                    )
                    top_expenses.append(
                        {
                            "id": r["id"],
                            "date": d_str,
                            "category": cat,
                            "amount": round2(val),
                            "total_tx_amount": round2(float(r["amount"])),
                            "is_split": bool(r["is_split"]),
                            "borrow_mode": r["borrow_mode"] or "",
                            "payer": payer or "—",
                            "note": r["note"] or "",
                        }
                    )

        period_income = round2(period_income)
        period_expenses = round2(period_expenses)
        prev_income = round2(prev_income)
        prev_expenses = round2(prev_expenses)
        mtd_expenses = round2(mtd_expenses)
        last_month_expenses = round2(last_month_expenses)
        net_savings = round2(period_income - period_expenses)
        savings_rate_pct = (
            round(((period_income - period_expenses) / period_income) * 100.0, 1)
            if period_income > 0
            else None
        )

        # Burn rate for current month IST
        days_elapsed = max(1, ref.day)
        daily_burn_rate = round2(mtd_expenses / days_elapsed)
        projected_month_end_spend = round2(daily_burn_rate * days_in_month)
        remaining_projected_spend = round2(max(0.0, projected_month_end_spend - mtd_expenses))
        projected_month_end_liquid = round2(bank_cash_total - remaining_projected_spend)

        # Scheduled Future Recurring Incomes (date-aware: after ref within current month / timeframe)
        ri_rows = conn.execute("SELECT * FROM recurring_incomes WHERE status = 'active' ORDER BY credit_day ASC, id ASC").fetchall()
        ri_done_rows = conn.execute("SELECT recurring_income_id, cycle_key FROM recurring_income_executions").fetchall()
        ri_done_map: dict[int, set[str]] = {}
        for er in ri_done_rows:
            ri_done_map.setdefault(er["recurring_income_id"], set()).add(er["cycle_key"])

        cur_month_end = _ym_bounds(ref.year, ref.month)[1]
        expected_end_str = ce if ce else cur_month_end.strftime("%Y-%m-%d")
        max_ym_end = max(cur_month_end.strftime("%Y-%m-%d"), expected_end_str)
        max_y, max_m = int(max_ym_end[:4]), int(max_ym_end[5:7])
        ref_iso = ref.strftime("%Y-%m-%d")
        expected_income_this_month = 0.0
        expected_income_in_period = 0.0
        scheduled_by_ym: dict[str, float] = {}
        upcoming_incomes: list[dict[str, Any]] = []

        for ri in ri_rows:
            rid = ri["id"]
            ramt = round2(float(ri["amount"]))
            sd = date.fromisoformat(ri["start_date"])
            cday = int(ri["credit_day"])
            dur = int(ri["duration_months"] or 0)
            adj = bool(ri["adjust_business_days"] if "adjust_business_days" in ri.keys() else (ri["income_type"] == "salary"))
            done_keys = ri_done_map.get(rid, set())
            fy, fm = _autopay_first_ym(sd, cday)
            # Scan +1 extra nominal month in case a month-start occurrence shifts backward into the current period
            total_span_months = max(1, (max_y - fy) * 12 + (max_m - fm) + 2)
            max_cycles = min(total_span_months, dur) if dur > 0 else min(total_span_months, 240)
            for idx in range(max_cycles):
                oy, om = _add_months_ym(fy, fm, idx)
                nom_d, occ_d, adj_reason = _resolve_recurring_income_date(oy, om, cday, adj)
                occ_iso = occ_d.strftime("%Y-%m-%d")
                ckey = f"{oy:04d}-{om:02d}"
                if nom_d < sd or occ_iso <= ref_iso or ckey in done_keys:
                    continue
                if occ_d <= cur_month_end:
                    expected_income_this_month += ramt
                if _in_range(occ_iso, cs, ce) and (ce is not None or occ_d <= cur_month_end):
                    expected_income_in_period += ramt
                    adj_ym = occ_iso[:7]
                    scheduled_by_ym[adj_ym] = scheduled_by_ym.get(adj_ym, 0.0) + ramt
                    upcoming_incomes.append(
                        {
                            "id": rid,
                            "name": ri["name"],
                            "income_type": ri["income_type"],
                            "category_name": ri["category_name"] or "Salary",
                            "date": occ_iso,
                            "nominal_date": nom_d.strftime("%Y-%m-%d"),
                            "adjustment_reason": adj_reason,
                            "credit_time": ri["credit_time"] or "09:00",
                            "amount": ramt,
                            "wallet_name": wallet_name_map.get(ri["wallet_id"], ""),
                        }
                    )

        expected_income_this_month = round2(expected_income_this_month)
        expected_income_in_period = round2(expected_income_in_period)
        upcoming_incomes.sort(key=lambda x: (x["date"], x["id"]))
        projected_liquid_with_expected_income = round2(projected_month_end_liquid + expected_income_this_month)
        net_overall_with_expected_income = round2((bank_cash_total + expected_income_this_month) - upcoming_commitments)
        projected_period_income = round2(period_income + expected_income_in_period)
        projected_savings_rate_pct = (
            round(((projected_period_income - period_expenses) / projected_period_income) * 100.0, 1)
            if projected_period_income > 0
            else None
        )

        # Monthly trend sequence
        trend_end_y, trend_end_m = spec["trend_end"]
        if spec["timeframe"] == "all_time" and monthly_buckets:
            sorted_yms = sorted(k for k in monthly_buckets.keys() if len(k) == 7)
            trend_yms = sorted_yms[-12:] if sorted_yms else [cur_ym]
        else:
            t_len = max(1, int(spec["trend_months"]))
            trend_yms = [
                "%04d-%02d" % _shift_ym(trend_end_y, trend_end_m, -off)
                for off in range(t_len - 1, -1, -1)
            ]

        monthly_trend = []
        for ym in trend_yms:
            inc = round2(monthly_buckets.get(ym, {}).get("income", 0.0))
            sched_inc = round2(scheduled_by_ym.get(ym, 0.0))
            exp = round2(monthly_buckets.get(ym, {}).get("expense", 0.0))
            try:
                y_i, m_i = int(ym[:4]), int(ym[5:7])
                lbl = date(y_i, m_i, 1).strftime("%b '%y")
            except Exception:
                lbl = ym
            monthly_trend.append(
                {
                    "ym": ym,
                    "label": lbl,
                    "income": inc,
                    "scheduled_income": sched_inc,
                    "expense": exp,
                    "net_cash_flow": round2(inc - exp),
                }
            )

        # Ranked Expense Categories + Share %
        category_breakdown = []
        for c in sorted(cat_totals.values(), key=lambda x: (-x["amount"], x["category"])):
            amt = round2(c["amount"])
            share = round((amt / period_expenses) * 100.0, 1) if period_expenses > 0 else 0.0
            category_breakdown.append(
                {
                    "category": c["category"],
                    "amount": amt,
                    "share_pct": share,
                    "count": c["count"],
                }
            )

        top_expenses.sort(key=lambda x: (-x["amount"], x["date"], -x["id"]))
        top_expenses = top_expenses[:5]

        weekday_labels = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
        by_weekday = [
            {
                "label": weekday_labels[i],
                "amount": round2(weekday_totals[i]),
                "dates": sorted(weekday_dates[i]),
            }
            for i in range(7)
        ]
        by_this_week = [
            {
                "label": f"{weekday_labels[i]} {(week_start + timedelta(days=i)).day}",
                "date": (week_start + timedelta(days=i)).isoformat(),
                "amount": round2(this_week_totals[i]),
                "is_future": (week_start + timedelta(days=i)) > ref,
                "is_today": (week_start + timedelta(days=i)) == ref,
            }
            for i in range(7)
        ]
        by_month_day = [
            {"day": i + 1, "label": str(i + 1), "amount": round2(monthday_totals[i])}
            for i in range(31)
        ]

        # Portfolio & Wealth Breakdown
        silver_holdings = [h for h in holdings if h["asset_type"] == "Silver"]
        mf_holdings = [h for h in holdings if h["asset_type"] == "Mutual Fund"]
        stock_holdings = [h for h in holdings if h["asset_type"] == "Stock"]

        asset_type_summary = []
        for tname, group in (("Silver", silver_holdings), ("Mutual Fund", mf_holdings), ("Stock", stock_holdings)):
            cost = round2(sum(h["invested_cost"] for h in group))
            val = round2(sum(h["current_value"] for h in group))
            pnl = round2(val - cost)
            pnl_pct = round((pnl / cost) * 100.0, 1) if cost > 0 else 0.0
            asset_type_summary.append(
                {
                    "asset_type": tname,
                    "invested_cost": cost,
                    "current_value": val,
                    "unrealized_pnl": pnl,
                    "unrealized_pnl_pct": pnl_pct,
                    "holdings_count": len([h for h in group if h["quantity"] > 0]),
                }
            )

        wealth_allocation = [
            {"label": "Bank & Cash", "value": round2(max(0.0, bank_cash_total))},
            {"label": "Silver", "value": round2(sum(h["current_value"] for h in silver_holdings))},
            {"label": "MF & Stocks", "value": round2(sum(h["current_value"] for h in mf_holdings + stock_holdings))},
            {"label": "Friend Receivables", "value": owed_to_me},
        ]

        # Friends Exposure (split into Confirmed Green vs Potential Red and This Cycle Green vs Deferred Red)
        open_friends = []
        for p in people_rows:
            bal = round2(people_balances.get(p["id"], 0.0))
            if abs(bal) >= 0.01:
                open_friends.append(
                    {
                        "id": p["id"],
                        "name": p["name"],
                        "balance": bal,
                        "receivable_status": people_status_map.get(p["id"], "potential"),
                        "payable_status": people_payable_status_map.get(p["id"], "current_cycle"),
                    }
                )
        open_friends.sort(key=lambda x: (-abs(x["balance"]), x["name"]))
        confirmed_receivable_list = sorted(
            [f for f in open_friends if f["balance"] > 0 and f["receivable_status"] == "confirmed"],
            key=lambda x: (-x["balance"], x["name"]),
        )
        potential_receivable_list = sorted(
            [f for f in open_friends if f["balance"] > 0 and f["receivable_status"] != "confirmed"],
            key=lambda x: (-x["balance"], x["name"]),
        )
        deferred_payable_list = sorted(
            [f for f in open_friends if f["balance"] < 0 and f["payable_status"] == "deferred"],
            key=lambda x: (x["balance"], x["name"]),
        )
        top_confirmed_receivables = confirmed_receivable_list[:2]
        top_deferred_payables = deferred_payable_list[:2]

        # Cycle 2 — Next-Cycle Waterfall & Habit-Based Smart Spend Advisor
        # Carries forward Cycle 1 Net Position (Confirmed Green receivables included, Potential Red excluded)
        carry_forward_surplus = cycle1_safe_to_spend
        carry_forward_deficit = cycle1_uncovered_deficit
        carry_forward_net = cycle1_net_position
        cycle2_income = expected_income_this_month
        cycle2_commitments = round2(unbilled_card_amount + bills_upcoming)
        cycle2_pool_net = round2(carry_forward_net + cycle2_income)
        cycle2_projected_balance = round2(cycle2_pool_net - cycle2_commitments)
        cycle2_post_income_safe_daily = round2(max(0.0, cycle2_projected_balance) / days_remaining_month)

        primary_cc_name = card_reminders[0]["name"] if card_reminders else "Axis Bank Credit Card"
        healthy_util_cap = round2(total_credit_limit * 0.30) if total_credit_limit > 0 else 0.0
        util_paydown_for_30pct = round2(max(0.0, credit_card_outstanding - healthy_util_cap)) if total_credit_limit > 0 else 0.0
        top_green_names = ", ".join(f"{r['name']} (₹{r['balance']:,.0f})" for r in top_confirmed_receivables)

        # 1. Liquidity & Bill-Payment Routing (Credit card APR avalanche first)
        if billed_card_due > 0:
            if cycle1_cash_shortfall <= 0:
                adv_pay_label = "Bank / Cash Routing — Clear Card First"
                adv_pay_text = (
                    f"Use ₹{billed_card_due:,.2f} from Bank/Cash (₹{bank_cash_total:,.2f} ready) to clear {primary_cc_name} "
                    f"billed due first — avoiding 36%–42% APR interest charges and late fees."
                )
                adv_pay_tone = "emerald"
            elif cycle1_uncovered_deficit <= 0:
                adv_pay_label = "Cash + Confirmed Ask -> Clear Card"
                adv_pay_text = (
                    f"Use ₹{bank_cash_total:,.2f} from Bank/Cash + collect ₹{cycle1_cash_shortfall:,.2f} from {top_green_names} "
                    f"to clear {primary_cc_name} billed due (₹{billed_card_due:,.2f}) first, avoiding 36%–42% APR charges."
                )
                adv_pay_tone = "amber"
            else:
                green_part = f" + ₹{confirmed_receivables:,.2f} Confirmed ({top_green_names})" if confirmed_receivables > 0 else ""
                adv_pay_label = "Prioritize Billed Card Over Extras"
                adv_pay_text = (
                    f"Route ₹{bank_cash_total:,.2f} Bank/Cash{green_part} toward {primary_cc_name} billed due (₹{billed_card_due:,.2f}) first "
                    f"(avoids 36%–42% APR); ₹{cycle1_uncovered_deficit:,.2f} uncovered deficit must come from next salary or expense cuts."
                )
                adv_pay_tone = "rose"
        elif cycle1_cash_shortfall > 0:
            adv_pay_label = "Fund Current Bills & Payables First"
            if cycle1_uncovered_deficit <= 0:
                adv_pay_text = (
                    f"Pay current due bills & payables (₹{cycle1_commitments:,.2f}) using ₹{bank_cash_total:,.2f} Bank/Cash + "
                    f"₹{cycle1_cash_shortfall:,.2f} collected from {top_green_names}."
                )
                adv_pay_tone = "amber"
            else:
                adv_pay_text = (
                    f"Cycle 1 dues (₹{cycle1_commitments:,.2f}) leave an uncovered deficit of ₹{cycle1_uncovered_deficit:,.2f}; "
                    f"route liquid cash to fixed bills only and hold Reserves untouched."
                )
                adv_pay_tone = "rose"
        else:
            adv_pay_label = "Liquidity Ready for All Dues"
            adv_pay_text = (
                f"Bank/Cash (₹{bank_cash_total:,.2f}) covers all current commitments cleanly with +₹{cycle1_cash_before_receivables:,.2f} cash buffer."
            )
            adv_pay_tone = "emerald"

        # 2. Credit Card Utilization Discipline (<30% Rule)
        if total_credit_limit > 0 and credit_utilization_pct > 30:
            adv_util_label = f"Cut Utilization Under 30% ({credit_utilization_pct:.1f}%)"
            adv_util_tone = "rose" if credit_utilization_pct > 60 else "amber"
            adv_util_text = (
                f"Pay ₹{util_paydown_for_30pct:,.2f} on {primary_cc_name} to drop below 30% (₹{healthy_util_cap:,.2f} cap). "
                f"Pause new card swipes and route daily spends via Debit/UPI until billed due clears."
            )
        elif total_credit_limit > 0:
            adv_util_label = f"Utilization Healthy ({credit_utilization_pct:.1f}%)"
            adv_util_tone = "emerald"
            adv_util_text = (
                f"Below the 30% threshold (₹{healthy_util_cap:,.2f} cap). Pay card bills in full monthly to keep interest at ₹0."
            )
        else:
            adv_util_label = "Credit Discipline"
            adv_util_tone = "emerald"
            adv_util_text = "No credit limit utilization active; route everyday purchases through Debit/UPI."

        # 3. Receivable Collection & Deferred Liability Playbook
        top_deferred_names = ", ".join(f"{r['name']} (₹{abs(r['balance']):,.0f})" for r in top_deferred_payables)
        deferred_note = (
            f" Deferred liabilities (Red): ₹{deferred_payables:,.2f} ({top_deferred_names}) excluded from Cycle 1 — plan payoff after Cycle 2 salary."
            if deferred_payables > 0
            else ""
        )
        if cycle1_cash_shortfall > 0 and confirmed_receivables > 0:
            red_note = f" Never budget Potential (Red) ₹{potential_receivables:,.2f} for fixed bills." if potential_receivables > 0 else ""
            adv_collect_label = "Collect Confirmed First"
            adv_collect_tone = "amber" if cycle1_uncovered_deficit <= 0 else "rose"
            adv_collect_text = (
                f"Ask {top_green_names} first to collect ₹{cycle1_receivables_to_collect:,.2f} (Confirmed) against your "
                f"₹{cycle1_cash_shortfall:,.2f} cash gap.{red_note}{deferred_note}"
            )
        elif cycle1_cash_shortfall > 0 and potential_receivables > 0:
            adv_collect_label = "Do Not Rely on Potential Dues"
            adv_collect_tone = "rose"
            adv_collect_text = (
                f"₹{cycle1_cash_shortfall:,.2f} cash gap with ₹0.00 Confirmed receivables. Do not budget ₹{potential_receivables:,.2f} "
                f"Potential (Red) receivables for fixed bills — only mark reliable repayments Green.{deferred_note}"
            )
        elif confirmed_receivables > 0 or potential_receivables > 0:
            parts = []
            if confirmed_receivables > 0:
                parts.append(f"Confirmed ask: {top_green_names} (₹{confirmed_receivables:,.2f} total)")
            if potential_receivables > 0:
                parts.append(f"keep ₹{potential_receivables:,.2f} Potential (Red) off bill budgets")
            adv_collect_label = "Receivable & Deferred Playbook"
            adv_collect_tone = "cyan" if potential_receivables == 0 and deferred_payables == 0 else "amber"
            adv_collect_text = f"Cash covers Cycle 1 dues. {'; '.join(parts)}.{deferred_note}"
        elif deferred_payables > 0:
            adv_collect_label = "Deferred Liabilities Reminder"
            adv_collect_tone = "amber"
            adv_collect_text = f"No open receivables.{deferred_note}"
        else:
            adv_collect_label = "Receivables & Payables Clear"
            adv_collect_tone = "emerald"
            adv_collect_text = "No open friend receivables or deferred liabilities pending."

        # 4. Income-Backed Daily Spending Guardrail
        if cycle2_projected_balance < 0:
            adv_daily_label = "Essential-Only Spend Mode"
            adv_daily_tone = "rose"
            adv_daily_text = (
                f"Cycle 2 projects -₹{abs(cycle2_projected_balance):,.2f} after Unbilled CC (₹{unbilled_card_amount:,.2f}) & "
                f"Next Bills (₹{bills_upcoming:,.2f}). Hold discretionary spend at ₹0/day until salary credits and billed dues clear."
            )
        elif cycle1_uncovered_deficit > 0:
            adv_daily_label = "Essential-Only Until Salary"
            adv_daily_tone = "amber"
            adv_daily_text = (
                f"Cycle 1 carries -₹{cycle1_uncovered_deficit:,.2f} deficit now; post-salary surplus (₹{cycle2_projected_balance:,.2f}) "
                f"resets safe cap to ₹{cycle2_post_income_safe_daily:,.2f}/day. Never tap Reserves."
            )
        else:
            safe_surplus_pool = round2(min(cycle1_safe_to_spend, cycle2_projected_balance))
            income_backed_daily = round2(max(0.0, safe_surplus_pool) / days_remaining_month)
            adv_daily_label = "Income-Backed Daily Cap"
            adv_daily_tone = "amber" if cycle1_cash_shortfall > 0 else "emerald"
            prefix = f"Once ₹{cycle1_cash_shortfall:,.2f} Confirmed is collected, " if cycle1_cash_shortfall > 0 else ""
            adv_daily_text = (
                f"{prefix}cap spend at ₹{income_backed_daily:,.2f}/day ({days_remaining_month}d left), preserving +₹{cycle2_projected_balance:,.2f} "
                f"after Unbilled CC & Next Bills."
            )

        adv_unbilled_text = (
            f"Projected post-bill balance: {'+' if cycle2_projected_balance >= 0 else '-'}₹{abs(cycle2_projected_balance):,.2f}."
        )
        adv_unbilled_tone = "emerald" if cycle2_projected_balance >= 0 else "rose"

        waterfall_payload = {
            "cycle1": {
                "current_liquid_cash": bank_cash_total,
                "confirmed_receivables": confirmed_receivables,
                "potential_receivables": potential_receivables,
                "collectible_receivables": owed_to_me,
                "repayment_capacity": cycle1_repayment_capacity,
                "cc_billed_due": billed_card_due,
                "current_due_bills": bills_due_now,
                "current_cycle_payables": current_cycle_payables,
                "deferred_payables": deferred_payables,
                "friend_payables": current_cycle_payables,
                "total_friend_payables": i_owe,
                "total_commitments": cycle1_commitments,
                "cash_before_receivables": cycle1_cash_before_receivables,
                "raw_net": cycle1_net_position,
                "safe_to_spend": cycle1_safe_to_spend,
                "cash_shortfall": cycle1_cash_shortfall,
                "shortfall": cycle1_cash_shortfall,
                "receivables_needed_to_cover": cycle1_receivables_to_collect,
                "uncovered_after_receivables": cycle1_uncovered_deficit,
                "coverage_status": cycle1_coverage_status,
                "covered_pct": cycle1_covered_pct,
                "daily_safe_limit": cycle1_daily_limit,
            },
            "cycle2": {
                "carry_forward_surplus": carry_forward_surplus,
                "carry_forward_deficit": carry_forward_deficit,
                "carry_forward_net": carry_forward_net,
                "upcoming_recurring_income": cycle2_income,
                "cc_unbilled_amount": unbilled_card_amount,
                "next_cycle_bills": bills_upcoming,
                "total_commitments": cycle2_commitments,
                "projected_balance": cycle2_projected_balance,
                "post_income_daily_limit": cycle2_post_income_safe_daily,
            },
            "advisor": {
                "daily_limit": round2(max(0.0, min(cycle1_safe_to_spend, cycle2_projected_balance)) / days_remaining_month)
                if cycle1_uncovered_deficit <= 0 and cycle2_projected_balance > 0
                else 0.0,
                "daily_label": adv_daily_label,
                "daily_text": adv_daily_text,
                "daily_tone": adv_daily_tone,
                "pay_label": adv_pay_label,
                "pay_text": adv_pay_text,
                "pay_tone": adv_pay_tone,
                "util_label": adv_util_label,
                "util_text": adv_util_text,
                "util_tone": adv_util_tone,
                "util_paydown_for_30pct": util_paydown_for_30pct,
                "collect_label": adv_collect_label,
                "collect_text": adv_collect_text,
                "collect_tone": adv_collect_tone,
                "unbilled_text": adv_unbilled_text,
                "unbilled_tone": adv_unbilled_tone,
            },
        }

        # Isolated Savings & Reserves Snapshot
        reserves_list = _list_reserves_summary(conn)
        reserves_total = round2(sum(r["current_amount"] for r in reserves_list))
        reserves_target = round2(sum(r["target_amount"] for r in reserves_list if r["target_amount"] > 0))
        reserves_pct = round((reserves_total / reserves_target) * 100.0, 1) if reserves_target > 0 else 0.0

        # Smart Computed Insights
        insights: list[dict[str, str]] = []
        if category_breakdown:
            top_cat = category_breakdown[0]
            insights.append(
                {
                    "tone": "cyan",
                    "title": "Top Spend Category",
                    "text": f"{top_cat['category']} accounts for {top_cat['share_pct']:.1f}% (₹{top_cat['amount']:,.2f}) of spending in {spec['label']}.",
                }
            )
        else:
            insights.append(
                {
                    "tone": "neutral",
                    "title": "Top Spend Category",
                    "text": f"No expenses logged yet in {spec['label']}.",
                }
            )

        mom_delta = _pct_delta(mtd_expenses, last_month_expenses)
        if mom_delta is not None:
            direction = "higher" if mom_delta > 0 else "lower" if mom_delta < 0 else "flat"
            sign = "+" if mom_delta > 0 else ""
            insights.append(
                {
                    "tone": "rose" if mom_delta > 10 else "emerald" if mom_delta <= 0 else "amber",
                    "title": "Month-over-Month Spend",
                    "text": f"This month's spend (₹{mtd_expenses:,.2f}) is {sign}{mom_delta:.1f}% ({direction}) vs last month (₹{last_month_expenses:,.2f}).",
                }
            )
        else:
            insights.append(
                {
                    "tone": "cyan",
                    "title": "Monthly Baseline",
                    "text": f"Month-to-date expenses total ₹{mtd_expenses:,.2f} (no expenses recorded in {last_month_ym}).",
                }
            )

        insights.append(
            {
                "tone": "emerald" if projected_month_end_liquid >= 0 else "rose",
                "title": "Projected Month-End",
                "text": f"At ₹{daily_burn_rate:,.2f}/day burn rate, full-month spend projects to ₹{projected_month_end_spend:,.2f} (projected liquid balance ₹{projected_month_end_liquid:,.2f}).",
            }
        )

        # Next upcoming CC due or Recurring Bill due
        due_events: list[tuple[int, str]] = []
        for cr in card_reminders:
            dleft = int(cr["days_until_due"])
            if dleft < 0:
                due_events.append((dleft, f"{cr['name']} billed due ₹{cr['billed_due']:,.2f} is overdue by {-dleft} day(s)."))
            elif dleft == 0:
                due_events.append((0, f"{cr['name']} billed due ₹{cr['billed_due']:,.2f} is due TODAY ({cr['due_date']})."))
            else:
                due_events.append((dleft, f"{dleft} day(s) left until {cr['name']} billed due ₹{cr['billed_due']:,.2f} ({cr['due_date']})."))
        for b in bills_overview["bills"]:
            if b["status"] in ("overdue", "due", "upcoming"):
                try:
                    dleft = (date.fromisoformat(b["due_date"]) - ref).days
                except Exception:
                    continue
                if dleft < 0:
                    due_events.append((dleft, f"Recurring bill '{b['name']}' (₹{b['amount']:,.2f}) is overdue by {-dleft} day(s)."))
                elif dleft == 0:
                    due_events.append((0, f"Recurring bill '{b['name']}' (₹{b['amount']:,.2f}) is due TODAY ({b['due_date']})."))
                else:
                    due_events.append((dleft, f"{dleft} day(s) until recurring bill '{b['name']}' (₹{b['amount']:,.2f}) due {b['due_date']}."))

        if due_events:
            due_events.sort(key=lambda x: x[0])
            nearest_days, nearest_msg = due_events[0]
            insights.append(
                {
                    "tone": "rose" if nearest_days <= 2 else "amber" if nearest_days <= 7 else "cyan",
                    "title": "Next Payment Countdown",
                    "text": nearest_msg,
                }
            )
        else:
            insights.append(
                {
                    "tone": "emerald",
                    "title": "Dues Clear",
                    "text": "No pending credit card billed dues or active recurring bills for this cycle.",
                }
            )

        if expected_income_this_month > 0 and upcoming_incomes:
            nxt_inc = upcoming_incomes[0]
            insights.append(
                {
                    "tone": "emerald",
                    "title": "Upcoming Recurring Income",
                    "text": f"₹{expected_income_this_month:,.2f} scheduled later this month (next: {nxt_inc['name']} +₹{nxt_inc['amount']:,.2f} on {nxt_inc['date']}), projecting month-end liquid cash to ₹{projected_liquid_with_expected_income:,.2f}.",
                }
            )

        total_inv_pnl = round2(total_investment_value - total_investment_cost)
        total_inv_pnl_pct = round((total_inv_pnl / total_investment_cost) * 100.0, 1) if total_investment_cost > 0 else 0.0

        return {
            "as_of_date": ref.strftime("%Y-%m-%d"),
            "timeframe": spec["timeframe"],
            "timeframe_label": spec["label"],
            "prev_label": spec["prev_label"],
            "spend_capacity": {
                "available_liquid_cash": bank_cash_total,
                "current_month_label": cur_month_label,
                "cc_billed_due": billed_card_due,
                "cc_billed_due_this_month": cc_billed_due_this_month,
                "cc_billed_due_next_month": cc_billed_due_next_month,
                "cc_unbilled_amount": unbilled_card_amount,
                "bills_due_now": bills_due_now,
                "bills_upcoming": bills_upcoming,
                "bills_due_this_month": bills_due_this_month,
                "bills_due_next_month": bills_due_next_month,
                "recurring_bills_total": recurring_commitments,
                "friend_payables": i_owe,
                "upcoming_commitments": upcoming_commitments,
                "safe_to_spend": spend_capacity,
                "current_month_commitments": current_month_commitments,
                "current_month_safe_to_spend": current_month_safe_to_spend,
                "current_month_daily_allowance": current_month_daily_allowance,
                "current_month_committed_pct": current_month_committed_pct,
                "next_month_commitments": next_month_commitments,
                "days_remaining_in_month": days_remaining_month,
                "daily_spend_allowance": daily_spend_allowance,
                "committed_pct_of_cash": committed_pct_of_cash,
                "mtd_expenses": mtd_expenses,
                "days_elapsed_in_month": days_elapsed,
                "daily_burn_rate": daily_burn_rate,
                "projected_month_end_spend": projected_month_end_spend,
                "projected_month_end_liquid": projected_month_end_liquid,
                "expected_income_this_month": expected_income_this_month,
                "projected_liquid_with_expected_income": projected_liquid_with_expected_income,
                "net_overall_with_expected_income": net_overall_with_expected_income,
                "upcoming_incomes": upcoming_incomes[:6],
                "waterfall": waterfall_payload,
            },
            "kpis": {
                "true_net_worth": true_net_worth,
                "bank_cash_total": bank_cash_total,
                "total_investment_value": total_investment_value,
                "total_investment_cost": total_investment_cost,
                "total_investment_pnl": total_inv_pnl,
                "total_investment_pnl_pct": total_inv_pnl_pct,
                "credit_card_outstanding": credit_card_outstanding,
                "total_credit_limit": total_credit_limit,
                "credit_utilization_pct": credit_utilization_pct,
                "period_income": period_income,
                "expected_income_in_period": expected_income_in_period,
                "projected_period_income": projected_period_income,
                "projected_savings_rate_pct": projected_savings_rate_pct,
                "period_expenses": period_expenses,
                "net_savings": net_savings,
                "savings_rate_pct": savings_rate_pct,
                "prev_income": prev_income if spec["prev_label"] else None,
                "prev_expenses": prev_expenses if spec["prev_label"] else None,
                "income_delta_pct": _pct_delta(period_income, prev_income) if spec["prev_label"] else None,
                "expense_delta_pct": _pct_delta(period_expenses, prev_expenses) if spec["prev_label"] else None,
            },
            "monthly_trend": monthly_trend,
            "category_breakdown": category_breakdown,
            "top_expenses": top_expenses,
            "spending_rhythm": {
                "by_weekday": by_weekday,
                "by_this_week": by_this_week,
                "week_label": f"{week_start.strftime('%d %b')} – {week_end.strftime('%d %b')}",
                "by_month_day": by_month_day,
            },
            "portfolio": {
                "wealth_allocation": wealth_allocation,
                "by_asset_type": asset_type_summary,
                "holdings": holdings,
            },
            "friends_exposure": {
                "owed_to_me": owed_to_me,
                "confirmed_receivables": confirmed_receivables,
                "potential_receivables": potential_receivables,
                "i_owe": i_owe,
                "current_cycle_payables": current_cycle_payables,
                "deferred_payables": deferred_payables,
                "net_position": net_friend_dues,
                "open_balances": open_friends[:8],
                "open_count": len(open_friends),
            },
            "settlement_adjustments": {
                "category": SETTLEMENT_ADJUSTMENT_CATEGORY,
                "gains": round2(settle_gains),
                "losses": round2(settle_losses),
                "net": round2(settle_gains - settle_losses),
                "count": settle_var_count,
            },
            "reserves_snapshot": {
                "total_reserved": reserves_total,
                "total_target": reserves_target,
                "overall_pct": reserves_pct,
                "goal_count": len(reserves_list),
                "excluded_note": "Excluded from Net Worth, Income/Expense sums & Spend Capacity.",
            },
            "insights": insights,
        }
    finally:
        conn.close()


def get_meta(db_path: str | Path | None = None) -> dict[str, Any]:
    """Return active dropdowns, groups, categories, assets, and settings for frontend hydration."""
    conn = get_connection(db_path)
    try:
        settings = {
            r["key"]: r["value"]
            for r in conn.execute("SELECT key, value FROM app_settings").fetchall()
        }
        wallets = get_wallets(include_archived=False, db_path=db_path)
        all_wallets = get_wallets(include_archived=True, db_path=db_path)
        people = get_people(include_archived=False, db_path=db_path)
        all_people = get_people(include_archived=True, db_path=db_path)

        groups_rows = conn.execute("SELECT id, name FROM split_groups ORDER BY name ASC").fetchall()
        groups = []
        for g in groups_rows:
            mems = conn.execute(
                "SELECT person_id FROM split_group_members WHERE group_id = ?",
                (g["id"],),
            ).fetchall()
            groups.append(
                {
                    "id": g["id"],
                    "name": g["name"],
                    "member_ids": [m["person_id"] for m in mems],
                }
            )

        cats = conn.execute(
            "SELECT id, name, kind, sort_order FROM categories ORDER BY kind ASC, sort_order ASC, name ASC"
        ).fetchall()
        categories = {
            "expense": [{"id": c["id"], "name": c["name"]} for c in cats if c["kind"] == "expense"],
            "income": [{"id": c["id"], "name": c["name"]} for c in cats if c["kind"] == "income"],
        }

        assets = conn.execute(
            "SELECT id, asset_type, name, current_price FROM assets ORDER BY asset_type ASC, name ASC"
        ).fetchall()

        reserves = _list_reserves_summary(conn)

        return {
            "wallets": wallets,
            "all_wallets": all_wallets,
            "people": people,
            "all_people": all_people,
            "split_groups": groups,
            "categories": categories,
            "assets": [dict(a) for a in assets],
            "reserves": reserves,
            "storage": get_storage_info(db_path),
            "preferences": {
                "user_id": settings.get("user_id", "admin"),
                "theme": settings.get("theme", "system"),
                "privacy_blur": settings.get("privacy_blur", "0") == "1",
                "lock_enabled": settings.get("lock_enabled", "1") == "1",
                "default_pin_changed": settings.get("default_pin_changed", "0") == "1",
            },
        }
    finally:
        conn.close()


def _hydrate_transactions(conn: sqlite3.Connection, rows: list[sqlite3.Row]) -> list[dict[str, Any]]:
    if not rows:
        return []
    tx_ids = [r["id"] for r in rows]
    placeholders = ",".join("?" for _ in tx_ids)

    wallets_map = {r["id"]: r["name"] for r in conn.execute("SELECT id, name FROM wallets").fetchall()}
    people_map = {r["id"]: r["name"] for r in conn.execute("SELECT id, name FROM people").fetchall()}
    assets_map = {r["id"]: dict(r) for r in conn.execute("SELECT id, asset_type, name FROM assets").fetchall()}

    split_rows = conn.execute(
        f"""
        SELECT ts.transaction_id, ts.person_id, ts.share_amount, p.name AS person_name
        FROM transaction_splits ts
        JOIN people p ON p.id = ts.person_id
        WHERE ts.transaction_id IN ({placeholders})
        ORDER BY ts.id ASC
        """,
        tx_ids,
    ).fetchall()
    splits_by_tx: dict[int, list[dict[str, Any]]] = {}
    for s in split_rows:
        splits_by_tx.setdefault(s["transaction_id"], []).append(
            {
                "person_id": s["person_id"],
                "person_name": s["person_name"],
                "share_amount": round2(s["share_amount"]),
            }
        )

    result = []
    for r in rows:
        tid = r["id"]
        asset = assets_map.get(r["asset_id"]) if r["asset_id"] else None
        from_name = ""
        to_name = ""
        if r["action_type"] == "transfer":
            from_name = (
                wallets_map.get(r["from_id"], "Unknown Wallet")
                if r["from_type"] == "wallet"
                else people_map.get(r["from_id"], "Unknown Person")
            )
            to_name = (
                wallets_map.get(r["to_id"], "Unknown Wallet")
                if r["to_type"] == "wallet"
                else people_map.get(r["to_id"], "Unknown Person")
            )

        paid_by_label = ""
        if r["action_type"] == "expense":
            if r["wallet_id"]:
                paid_by_label = wallets_map.get(r["wallet_id"], "Wallet")
            elif r["paid_by_person_id"]:
                paid_by_label = people_map.get(r["paid_by_person_id"], "Friend")

        keys = set(r.keys())
        raw_meta = (r["settlement_meta"] or "") if "settlement_meta" in keys else ""
        s_meta = None
        if raw_meta:
            try:
                s_meta = json.loads(raw_meta)
            except Exception:
                s_meta = None

        result.append(
            {
                "id": tid,
                "date": r["date"],
                "action_type": r["action_type"],
                "amount": round2(r["amount"]),
                "my_share": round2(r["my_share"]),
                "is_split": bool(r["is_split"]),
                "split_mode": r["split_mode"],
                "include_me": bool(r["include_me"]),
                "wallet_id": r["wallet_id"],
                "wallet_name": wallets_map.get(r["wallet_id"], "") if r["wallet_id"] else "",
                "paid_by_person_id": r["paid_by_person_id"],
                "paid_by_person_name": people_map.get(r["paid_by_person_id"], "") if r["paid_by_person_id"] else "",
                "paid_by_label": paid_by_label,
                "from_type": r["from_type"],
                "from_id": r["from_id"],
                "from_name": from_name,
                "to_type": r["to_type"],
                "to_id": r["to_id"],
                "to_name": to_name,
                "category_name": r["category_name"],
                "asset_id": r["asset_id"],
                "asset_type": asset["asset_type"] if asset else "",
                "asset_name": asset["name"] if asset else "",
                "quantity": round(float(r["quantity"]), 4),
                "borrow_mode": r["borrow_mode"] or "",
                "note": r["note"],
                "settlement_group_id": (r["settlement_group_id"] or "") if "settlement_group_id" in keys else "",
                "settlement_role": (r["settlement_role"] or "") if "settlement_role" in keys else "",
                "settlement_meta": s_meta,
                "splits": splits_by_tx.get(tid, []),
                "created_at": r["created_at"],
                "updated_at": r["updated_at"],
            }
        )
    return result


def list_transactions(
    search: str | None = None,
    wallet_id: int | None = None,
    person_id: int | None = None,
    category: str | None = None,
    action_type: str | None = None,
    splits_only: bool = False,
    limit: int = 200,
    db_path: str | Path | None = None,
) -> list[dict[str, Any]]:
    conn = get_connection(db_path)
    try:
        clauses: list[str] = ["1=1"]
        params: list[Any] = []

        if action_type:
            clauses.append("t.action_type = ?")
            params.append(action_type)
        if splits_only:
            clauses.append("t.is_split = 1")
        if category:
            clauses.append("t.category_name = ?")
            params.append(category)
        if wallet_id is not None:
            clauses.append(
                "(t.wallet_id = ? OR (t.from_type = 'wallet' AND t.from_id = ?) OR (t.to_type = 'wallet' AND t.to_id = ?))"
            )
            params.extend([wallet_id, wallet_id, wallet_id])
        if person_id is not None:
            clauses.append(
                """(
                    t.paid_by_person_id = ?
                    OR (t.from_type = 'person' AND t.from_id = ?)
                    OR (t.to_type = 'person' AND t.to_id = ?)
                    OR EXISTS (SELECT 1 FROM transaction_splits ts WHERE ts.transaction_id = t.id AND ts.person_id = ?)
                )"""
            )
            params.extend([person_id, person_id, person_id, person_id])
        if search:
            q = f"%{search.strip()}%"
            clauses.append(
                """(
                    t.note LIKE ? OR t.category_name LIKE ? OR t.date LIKE ? OR t.borrow_mode LIKE ?
                    OR EXISTS (SELECT 1 FROM wallets w WHERE (w.id = t.wallet_id OR (t.from_type='wallet' AND w.id=t.from_id) OR (t.to_type='wallet' AND w.id=t.to_id)) AND w.name LIKE ?)
                    OR EXISTS (SELECT 1 FROM people p WHERE (p.id = t.paid_by_person_id OR (t.from_type='person' AND p.id=t.from_id) OR (t.to_type='person' AND p.id=t.to_id)) AND p.name LIKE ?)
                    OR EXISTS (SELECT 1 FROM transaction_splits ts JOIN people p2 ON p2.id = ts.person_id WHERE ts.transaction_id = t.id AND p2.name LIKE ?)
                    OR EXISTS (SELECT 1 FROM assets a WHERE a.id = t.asset_id AND (a.name LIKE ? OR a.asset_type LIKE ?))
                )"""
            )
            params.extend([q, q, q, q, q, q, q, q, q])

        sql = f"""
            SELECT t.*
            FROM transactions t
            WHERE {' AND '.join(clauses)}
            ORDER BY t.date DESC, t.id DESC
            LIMIT ?
        """
        params.append(limit)
        rows = conn.execute(sql, params).fetchall()
        return _hydrate_transactions(conn, rows)
    finally:
        conn.close()


def get_transaction(tx_id: int, db_path: str | Path | None = None) -> dict[str, Any]:
    conn = get_connection(db_path)
    try:
        row = conn.execute("SELECT * FROM transactions WHERE id = ?", (tx_id,)).fetchone()
        if not row:
            raise ValueError("Transaction not found")
        hydrated = _hydrate_transactions(conn, [row])[0]
        gid = hydrated.get("settlement_group_id") or ""
        if gid:
            group_rows = conn.execute(
                "SELECT * FROM transactions WHERE settlement_group_id = ? ORDER BY id ASC",
                (gid,),
            ).fetchall()
            hydrated["linked_transactions"] = _hydrate_transactions(conn, group_rows)
        return hydrated
    finally:
        conn.close()


# ---------------------------------------------------------------------------
# Transaction Mutations (Create / Update / Delete) — Atomic Engine
# ---------------------------------------------------------------------------

def _validate_and_normalize_tx(conn: sqlite3.Connection, data: dict[str, Any]) -> dict[str, Any]:
    action_type = data.get("action_type")
    if action_type not in ("expense", "income", "transfer", "invest_buy", "invest_sell"):
        raise ValueError("Invalid action_type")

    date_str = (data.get("date") or _today_str()).strip()
    try:
        datetime.strptime(date_str, "%Y-%m-%d")
    except ValueError as exc:
        raise ValueError("Date must be YYYY-MM-DD") from exc

    amount = round2(float(data.get("amount", 0)))
    if amount <= 0:
        raise ValueError("Amount must be greater than 0")

    note = (data.get("note") or "").strip()
    borrow_mode = (data.get("borrow_mode") or "").strip()
    if borrow_mode not in ("", "cash_bank", "liability_only"):
        raise ValueError("Invalid borrow_mode")

    normalized: dict[str, Any] = {
        "date": date_str,
        "action_type": action_type,
        "amount": amount,
        "my_share": 0.0,
        "is_split": 0,
        "split_mode": "none",
        "include_me": 1,
        "wallet_id": None,
        "paid_by_person_id": None,
        "from_type": None,
        "from_id": None,
        "to_type": None,
        "to_id": None,
        "category_name": (data.get("category_name") or "").strip(),
        "asset_id": None,
        "quantity": 0.0,
        "borrow_mode": "",
        "note": note,
        "splits": [],
    }

    if action_type == "expense":
        paid_by_type = data.get("paid_by_type") or ("person" if data.get("paid_by_person_id") else "wallet")
        if paid_by_type == "wallet":
            wid = int(data.get("wallet_id") or 0)
            if not conn.execute("SELECT 1 FROM wallets WHERE id = ?", (wid,)).fetchone():
                raise ValueError("Valid Paid By wallet is required")
            normalized["wallet_id"] = wid
        elif paid_by_type == "person":
            pid = int(data.get("paid_by_person_id") or 0)
            if not conn.execute("SELECT 1 FROM people WHERE id = ?", (pid,)).fetchone():
                raise ValueError("Valid Paid By person is required")
            normalized["paid_by_person_id"] = pid
        else:
            raise ValueError("paid_by_type must be 'wallet' or 'person'")

        if borrow_mode == "liability_only":
            if paid_by_type != "person":
                raise ValueError("Liability-only borrow requires a friend as payer and cannot credit or debit a wallet")
            normalized["borrow_mode"] = "liability_only"

        if not normalized["category_name"]:
            normalized["category_name"] = "Other"

        is_split = bool(data.get("is_split", False))
        normalized["is_split"] = 1 if is_split else 0
        if not is_split:
            normalized["my_share"] = amount
            normalized["split_mode"] = "none"
            normalized["include_me"] = 1
        else:
            split_mode = data.get("split_mode") or "equal"
            if split_mode not in ("equal", "exact"):
                raise ValueError("split_mode must be 'equal' or 'exact'")
            include_me = bool(data.get("include_me", True))
            raw_splits = data.get("splits") or []
            if not raw_splits and not include_me:
                raise ValueError("Split must include at least one participant")

            # Deduplicate person splits
            seen_pids: set[int] = set()
            clean_splits: list[tuple[int, float]] = []
            for s in raw_splits:
                pid = int(s["person_id"])
                if pid in seen_pids:
                    raise ValueError("Duplicate person in split")
                seen_pids.add(pid)
                if not conn.execute("SELECT 1 FROM people WHERE id = ?", (pid,)).fetchone():
                    raise ValueError(f"Person #{pid} not found")
                share = round2(float(s.get("share_amount", 0)))
                if share < 0:
                    raise ValueError("Split share cannot be negative")
                clean_splits.append((pid, share))

            if split_mode == "equal":
                n = len(clean_splits) + (1 if include_me else 0)
                if n <= 0:
                    raise ValueError("At least one participant required for equal split")
                total_paise = int(round(amount * 100))
                base_paise = total_paise // n
                rem_paise = total_paise % n
                if include_me:
                    my_paise = base_paise + (1 if rem_paise > 0 else 0)
                    rem_left = max(0, rem_paise - 1)
                    normalized["my_share"] = round2(my_paise / 100.0)
                else:
                    normalized["my_share"] = 0.0
                    rem_left = rem_paise
                recomputed: list[tuple[int, float]] = []
                for idx, (pid, _) in enumerate(clean_splits):
                    p_paise = base_paise + (1 if idx < rem_left else 0)
                    recomputed.append((pid, round2(p_paise / 100.0)))
                clean_splits = recomputed
            else:
                my_share = round2(float(data.get("my_share", 0.0))) if include_me else 0.0
                if my_share < 0:
                    raise ValueError("My share cannot be negative")
                normalized["my_share"] = my_share

            total_allocated = round2(normalized["my_share"] + sum(s[1] for s in clean_splits))
            if abs(total_allocated - amount) > 0.01:
                raise ValueError(
                    f"Split shares (₹{total_allocated:.2f}) must equal Total Amount (₹{amount:.2f})"
                )

            normalized["split_mode"] = split_mode
            normalized["include_me"] = 1 if include_me else 0
            normalized["splits"] = clean_splits

    elif action_type == "income":
        wid = int(data.get("wallet_id") or 0)
        row = conn.execute("SELECT wallet_type FROM wallets WHERE id = ?", (wid,)).fetchone()
        if not row:
            raise ValueError("Valid Wallet is required for income")
        normalized["wallet_id"] = wid
        if not normalized["category_name"]:
            normalized["category_name"] = "Other"

    elif action_type == "transfer":
        from_type = data.get("from_type")
        to_type = data.get("to_type")
        from_id = int(data.get("from_id") or 0)
        to_id = int(data.get("to_id") or 0)
        if from_type not in ("wallet", "person") or to_type not in ("wallet", "person"):
            raise ValueError("from_type and to_type must be 'wallet' or 'person'")
        if from_type == to_type and from_id == to_id:
            raise ValueError("Source and destination cannot be the same")

        from_tbl = "wallets" if from_type == "wallet" else "people"
        to_tbl = "wallets" if to_type == "wallet" else "people"
        if not conn.execute(f"SELECT 1 FROM {from_tbl} WHERE id = ?", (from_id,)).fetchone():
            raise ValueError("Invalid source account/person")
        if not conn.execute(f"SELECT 1 FROM {to_tbl} WHERE id = ?", (to_id,)).fetchone():
            raise ValueError("Invalid destination account/person")

        normalized["from_type"] = from_type
        normalized["from_id"] = from_id
        normalized["to_type"] = to_type
        normalized["to_id"] = to_id
        req_cat = (data.get("category_name") or "Transfer").strip()
        normalized["category_name"] = req_cat if req_cat in ("Transfer", "Lend", "Borrow") else "Transfer"

    elif action_type in ("invest_buy", "invest_sell"):
        wid = int(data.get("wallet_id") or 0)
        if not conn.execute("SELECT 1 FROM wallets WHERE id = ?", (wid,)).fetchone():
            raise ValueError("Valid Wallet is required for investment")
        asset_type = (data.get("asset_type") or "").strip()
        if asset_type not in ("Silver", "Mutual Fund", "Stock"):
            raise ValueError("Asset Type must be Silver, Mutual Fund, or Stock")
        asset_name = "Silver" if asset_type == "Silver" else (data.get("asset_name") or "").strip()
        if not asset_name:
            raise ValueError("Asset Name / Symbol is required")
        quantity = float(data.get("quantity") or 0)
        if quantity <= 0:
            raise ValueError("Quantity must be greater than 0")

        asset_row = conn.execute(
            "SELECT id, current_price FROM assets WHERE asset_type = ? AND LOWER(name) = LOWER(?)",
            (asset_type, asset_name),
        ).fetchone()
        now = _utc_iso()
        unit_price = round2(amount / quantity)
        if not asset_row:
            cur = conn.execute(
                "INSERT INTO assets (asset_type, name, current_price, updated_at) VALUES (?, ?, ?, ?)",
                (asset_type, asset_name, unit_price, now),
            )
            asset_id = cur.lastrowid
        else:
            asset_id = asset_row["id"]
            if action_type == "invest_buy" and float(asset_row["current_price"]) == 0.0:
                conn.execute(
                    "UPDATE assets SET current_price = ?, updated_at = ? WHERE id = ?",
                    (unit_price, now, asset_id),
                )

        normalized["wallet_id"] = wid
        normalized["asset_id"] = asset_id
        normalized["quantity"] = round(quantity, 4)
        normalized["category_name"] = f"Invest ({asset_type})"

    return normalized


def _create_full_settlement_tx(conn: sqlite3.Connection, data: dict[str, Any]) -> dict[str, Any]:
    """
    Create an atomic Full Settlement entry (optional cash transfer + exact integer-paise
    Settlement Adjustments / Rounding variance row) linking both under a shared settlement_group_id.
    """
    action_type = data.get("action_type")
    if action_type != "transfer":
        raise ValueError("Full Settlement applies only to Settle / Transfer transactions")

    date_str = (data.get("date") or _today_str()).strip()
    try:
        datetime.strptime(date_str, "%Y-%m-%d")
    except ValueError as exc:
        raise ValueError("Date must be YYYY-MM-DD") from exc

    try:
        raw_amt = float(data.get("amount", 0))
    except (TypeError, ValueError) as exc:
        raise ValueError("Enter a valid non-negative settlement amount") from exc
    if not math.isfinite(raw_amt) or raw_amt < 0:
        raise ValueError("Actual settlement amount cannot be negative")

    actual_paise = int(round(raw_amt * 100))
    actual_amount = round2(actual_paise / 100.0)

    from_type = data.get("from_type")
    from_id = int(data.get("from_id") or 0)
    to_type = data.get("to_type")
    to_id = int(data.get("to_id") or 0)

    if from_type == "person" and to_type == "wallet":
        direction = "receipt"
        person_id = from_id
        wallet_id = to_id
    elif from_type == "wallet" and to_type == "person":
        direction = "payment"
        person_id = to_id
        wallet_id = from_id
    else:
        raise ValueError("Full Settlement requires one Friend/Family party and one Wallet/Card")

    person_row = conn.execute("SELECT id, name FROM people WHERE id = ?", (person_id,)).fetchone()
    if not person_row:
        raise ValueError("Selected friend/family member not found")
    wallet_row = conn.execute("SELECT id, name FROM wallets WHERE id = ?", (wallet_id,)).fetchone()
    if not wallet_row:
        raise ValueError("Selected wallet/card not found")

    person_name = person_row["name"]
    wallet_name = wallet_row["name"]

    balances = _compute_people_balances(conn)
    live_paise = int(round(balances.get(person_id, 0.0) * 100))
    if direction == "receipt":
        if live_paise <= 0:
            raise ValueError(f"{person_name} does not owe you an open receivable balance to settle")
        due_paise = live_paise
        # Short (< due) => negative variance (loss); Excess (> due) => positive variance (gain)
        variance_paise = actual_paise - due_paise
    else:
        if live_paise >= 0:
            raise ValueError(f"You do not owe an open payable balance to {person_name}")
        due_paise = -live_paise
        # Short (< due) => positive variance (discount/gain); Excess (> due) => negative variance (extra paid/loss)
        variance_paise = due_paise - actual_paise

    balance_due = round2(due_paise / 100.0)
    variance = round2(variance_paise / 100.0)

    is_large_diff = abs(variance_paise) > 20000 or (due_paise > 0 and abs(variance_paise) * 10 > due_paise)
    if is_large_diff and not bool(data.get("confirm_large_variance")):
        raise ValueError(
            f"Large difference of ₹{abs(variance):,.2f} on ₹{balance_due:,.2f} balance requires confirmation"
        )

    user_note = (data.get("note") or "").strip()
    group_id = f"settle_{uuid.uuid4().hex[:12]}"
    meta_obj = {
        "is_full_settlement": True,
        "direction": direction,
        "person_id": person_id,
        "person_name": person_name,
        "wallet_id": wallet_id,
        "wallet_name": wallet_name,
        "settled_balance": balance_due,
        "actual_amount": actual_amount,
        "variance": variance,
        "variance_type": "none" if variance_paise == 0 else ("gain" if variance_paise > 0 else "loss"),
    }
    meta_json = json.dumps(meta_obj, ensure_ascii=False)
    now = _utc_iso()
    created_ids: list[int] = []

    if actual_paise > 0:
        cash_note = user_note or f"Settled up with {person_name}"
        cur = conn.execute(
            """
            INSERT INTO transactions (
                date, action_type, amount, my_share, is_split, split_mode, include_me,
                wallet_id, paid_by_person_id, from_type, from_id, to_type, to_id,
                category_name, asset_id, quantity, borrow_mode, note,
                settlement_group_id, settlement_role, settlement_meta, created_at, updated_at
            ) VALUES (?, 'transfer', ?, 0.0, 0, 'none', 1, NULL, NULL, ?, ?, ?, ?, 'Transfer', NULL, 0.0, '', ?, ?, 'cash', ?, ?, ?)
            """,
            (
                date_str,
                actual_amount,
                from_type,
                from_id,
                to_type,
                to_id,
                cash_note,
                group_id,
                meta_json,
                now,
                now,
            ),
        )
        created_ids.append(cur.lastrowid)

    if variance_paise != 0:
        var_amt = round2(abs(variance_paise) / 100.0)
        var_action = "expense" if variance_paise < 0 else "income"
        var_my_share = var_amt if var_action == "expense" else 0.0
        summary_note = f"Settled ₹{balance_due:.2f} for ₹{actual_amount:.2f}"
        var_note = f"{user_note} • {summary_note}" if user_note else summary_note
        cur_v = conn.execute(
            """
            INSERT INTO transactions (
                date, action_type, amount, my_share, is_split, split_mode, include_me,
                wallet_id, paid_by_person_id, from_type, from_id, to_type, to_id,
                category_name, asset_id, quantity, borrow_mode, note,
                settlement_group_id, settlement_role, settlement_meta, created_at, updated_at
            ) VALUES (?, ?, ?, ?, 0, 'none', 1, NULL, ?, NULL, NULL, NULL, NULL, ?, NULL, 0.0, '', ?, ?, 'variance', ?, ?, ?)
            """,
            (
                date_str,
                var_action,
                var_amt,
                var_my_share,
                person_id,
                SETTLEMENT_ADJUSTMENT_CATEGORY,
                var_note,
                group_id,
                meta_json,
                now,
                now,
            ),
        )
        created_ids.append(cur_v.lastrowid)

    placeholders = ",".join("?" for _ in created_ids)
    rows = conn.execute(
        f"SELECT * FROM transactions WHERE id IN ({placeholders}) ORDER BY id ASC",
        created_ids,
    ).fetchall()
    hydrated_group = _hydrate_transactions(conn, rows)
    primary = dict(hydrated_group[0])
    primary["linked_transactions"] = hydrated_group
    return primary


def create_transaction(data: dict[str, Any], db_path: str | Path | None = None) -> dict[str, Any]:
    with atomic_tx(db_path) as conn:
        if bool(data.get("full_settlement")):
            return _create_full_settlement_tx(conn, data)
        tx = _validate_and_normalize_tx(conn, data)
        now = _utc_iso()
        cur = conn.execute(
            """
            INSERT INTO transactions (
                date, action_type, amount, my_share, is_split, split_mode, include_me,
                wallet_id, paid_by_person_id, from_type, from_id, to_type, to_id,
                category_name, asset_id, quantity, borrow_mode, note, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                tx["date"],
                tx["action_type"],
                tx["amount"],
                tx["my_share"],
                tx["is_split"],
                tx["split_mode"],
                tx["include_me"],
                tx["wallet_id"],
                tx["paid_by_person_id"],
                tx["from_type"],
                tx["from_id"],
                tx["to_type"],
                tx["to_id"],
                tx["category_name"],
                tx["asset_id"],
                tx["quantity"],
                tx["borrow_mode"],
                tx["note"],
                now,
                now,
            ),
        )
        tx_id = cur.lastrowid
        for pid, share in tx["splits"]:
            conn.execute(
                "INSERT INTO transaction_splits (transaction_id, person_id, share_amount) VALUES (?, ?, ?)",
                (tx_id, pid, share),
            )
        if tx["asset_id"] is not None:
            _validate_asset_timeline(conn, tx["asset_id"])

        row = conn.execute("SELECT * FROM transactions WHERE id = ?", (tx_id,)).fetchone()
        hydrated = _hydrate_transactions(conn, [row])[0]
        return hydrated


def update_transaction(tx_id: int, data: dict[str, Any], db_path: str | Path | None = None) -> dict[str, Any]:
    with atomic_tx(db_path) as conn:
        existing = conn.execute("SELECT * FROM transactions WHERE id = ?", (tx_id,)).fetchone()
        if not existing:
            raise ValueError("Transaction not found")
        ex_keys = set(existing.keys())
        if (
            ("settlement_role" in ex_keys and (existing["settlement_role"] or "") == "variance")
            or ("settlement_group_id" in ex_keys and bool(existing["settlement_group_id"]))
        ):
            raise ValueError(
                "Full Settlement entries are linked for double-entry accuracy; hold Delete (with Undo) and re-record if needed"
            )
        old_asset_id = existing["asset_id"]

        tx = _validate_and_normalize_tx(conn, data)
        now = _utc_iso()
        conn.execute(
            """
            UPDATE transactions
            SET date = ?, action_type = ?, amount = ?, my_share = ?, is_split = ?, split_mode = ?, include_me = ?,
                wallet_id = ?, paid_by_person_id = ?, from_type = ?, from_id = ?, to_type = ?, to_id = ?,
                category_name = ?, asset_id = ?, quantity = ?, borrow_mode = ?, note = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                tx["date"],
                tx["action_type"],
                tx["amount"],
                tx["my_share"],
                tx["is_split"],
                tx["split_mode"],
                tx["include_me"],
                tx["wallet_id"],
                tx["paid_by_person_id"],
                tx["from_type"],
                tx["from_id"],
                tx["to_type"],
                tx["to_id"],
                tx["category_name"],
                tx["asset_id"],
                tx["quantity"],
                tx["borrow_mode"],
                tx["note"],
                now,
                tx_id,
            ),
        )
        conn.execute("DELETE FROM transaction_splits WHERE transaction_id = ?", (tx_id,))
        for pid, share in tx["splits"]:
            conn.execute(
                "INSERT INTO transaction_splits (transaction_id, person_id, share_amount) VALUES (?, ?, ?)",
                (tx_id, pid, share),
            )

        if old_asset_id is not None:
            _validate_asset_timeline(conn, old_asset_id)
        if tx["asset_id"] is not None and tx["asset_id"] != old_asset_id:
            _validate_asset_timeline(conn, tx["asset_id"])

        conn.execute(
            "UPDATE recurring_bill_payments SET paid_date = ?, paid_amount = ?, wallet_id = ? WHERE transaction_id = ?",
            (tx["date"], tx["amount"], tx["wallet_id"], tx_id),
        )
        conn.execute(
            "UPDATE autopay_executions SET amount = ?, wallet_id = ? WHERE transaction_id = ?",
            (tx["amount"], tx["wallet_id"], tx_id),
        )
        conn.execute(
            "UPDATE recurring_income_executions SET amount = ?, wallet_id = ? WHERE transaction_id = ?",
            (tx["amount"], tx["wallet_id"], tx_id),
        )

        row = conn.execute("SELECT * FROM transactions WHERE id = ?", (tx_id,)).fetchone()
        hydrated = _hydrate_transactions(conn, [row])[0]
        return hydrated


def delete_transaction(tx_id: int, db_path: str | Path | None = None) -> None:
    with atomic_tx(db_path) as conn:
        existing = conn.execute(
            "SELECT id, asset_id, settlement_group_id FROM transactions WHERE id = ?",
            (tx_id,),
        ).fetchone()
        if not existing:
            raise ValueError("Transaction not found")
        gid = (existing["settlement_group_id"] or "").strip() if "settlement_group_id" in existing.keys() else ""
        if gid:
            target_rows = conn.execute(
                "SELECT id, asset_id FROM transactions WHERE settlement_group_id = ?",
                (gid,),
            ).fetchall()
        else:
            target_rows = [existing]

        target_ids = [r["id"] for r in target_rows]
        placeholders = ",".join("?" for _ in target_ids)
        asset_ids = {r["asset_id"] for r in target_rows if r["asset_id"] is not None}

        conn.execute(
            f"DELETE FROM recurring_bill_payments WHERE transaction_id IN ({placeholders})",
            target_ids,
        )
        conn.execute(
            f"DELETE FROM transactions WHERE id IN ({placeholders})",
            target_ids,
        )
        for aid in asset_ids:
            _validate_asset_timeline(conn, aid)


# ---------------------------------------------------------------------------
# Asset Price Updates & Settings CRUD (Wallets, People, Groups, Categories)
# ---------------------------------------------------------------------------

def update_asset_price(asset_id: int, current_price: float, db_path: str | Path | None = None) -> dict[str, Any]:
    price = round2(float(current_price))
    if price < 0:
        raise ValueError("Price cannot be negative")
    with atomic_tx(db_path) as conn:
        row = conn.execute("SELECT * FROM assets WHERE id = ?", (asset_id,)).fetchone()
        if not row:
            raise ValueError("Asset not found")
        now = _utc_iso()
        conn.execute(
            "UPDATE assets SET current_price = ?, updated_at = ? WHERE id = ?",
            (price, now, asset_id),
        )
        updated = conn.execute("SELECT * FROM assets WHERE id = ?", (asset_id,)).fetchone()
        return dict(updated)


def create_wallet(
    name: str,
    wallet_type: str,
    description: str = "",
    opening_balance: float = 0.0,
    opening_billed: float = 0.0,
    opening_unbilled: float = 0.0,
    credit_limit: float = 0.0,
    billing_day: int = 16,
    due_days: int = 19,
    db_path: str | Path | None = None,
) -> dict[str, Any]:
    name = name.strip()
    if not name:
        raise ValueError("Wallet name is required")
    if wallet_type not in ("bank", "cash", "credit_card"):
        raise ValueError("Invalid wallet type")
    climit = round2(float(credit_limit or 0.0))
    if climit < 0:
        raise ValueError("Credit limit cannot be negative")
    obilled = round2(float(opening_billed or 0.0))
    ounbilled = round2(float(opening_unbilled or 0.0))
    if obilled < 0 or ounbilled < 0:
        raise ValueError("Opening billed/unbilled amounts cannot be negative")
    eff_open = round2(opening_balance)
    if wallet_type == "credit_card" and (obilled > 0 or ounbilled > 0):
        eff_open = -round2(obilled + ounbilled)
    bday = int(billing_day or 16)
    ddays = int(due_days or 19)
    if not (1 <= bday <= 31):
        raise ValueError("Billing day must be between 1 and 31")
    if not (1 <= ddays <= 60):
        raise ValueError("Due days must be between 1 and 60")
    ocycle = _cycle_dates(_ist_today(), bday)[0].strftime("%Y-%m-%d") if wallet_type == "credit_card" else ""
    with atomic_tx(db_path) as conn:
        max_order = conn.execute("SELECT COALESCE(MAX(sort_order), 0) FROM wallets").fetchone()[0]
        cur = conn.execute(
            """
            INSERT INTO wallets (
                name, wallet_type, description, opening_balance,
                opening_billed, opening_unbilled, opening_cycle_date,
                credit_limit, billing_day, due_days, sort_order, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (name, wallet_type, description.strip(), eff_open, obilled, ounbilled, ocycle, climit, bday, ddays, max_order + 1, _utc_iso()),
        )
        wid = cur.lastrowid
    return next(w for w in get_wallets(include_archived=True, db_path=db_path) if w["id"] == wid)


def update_wallet(
    wallet_id: int,
    name: str | None = None,
    wallet_type: str | None = None,
    description: str | None = None,
    opening_balance: float | None = None,
    opening_billed: float | None = None,
    opening_unbilled: float | None = None,
    credit_limit: float | None = None,
    billing_day: int | None = None,
    due_days: int | None = None,
    is_archived: bool | None = None,
    db_path: str | Path | None = None,
) -> dict[str, Any]:
    with atomic_tx(db_path) as conn:
        row = conn.execute("SELECT * FROM wallets WHERE id = ?", (wallet_id,)).fetchone()
        if not row:
            raise ValueError("Wallet not found")
        new_name = name.strip() if name is not None else row["name"]
        if not new_name:
            raise ValueError("Wallet name cannot be empty")
        new_type = wallet_type if wallet_type is not None else row["wallet_type"]
        if new_type not in ("bank", "cash", "credit_card"):
            raise ValueError("Invalid wallet type")
        new_desc = description.strip() if description is not None else row["description"]

        new_obilled = round2(float(opening_billed)) if opening_billed is not None else float(row["opening_billed"] or 0.0)
        new_ounbilled = round2(float(opening_unbilled)) if opening_unbilled is not None else float(row["opening_unbilled"] or 0.0)
        if new_obilled < 0 or new_ounbilled < 0:
            raise ValueError("Opening billed/unbilled amounts cannot be negative")

        if new_type == "credit_card" and (opening_billed is not None or opening_unbilled is not None):
            total_cc_open = round2(new_obilled + new_ounbilled)
            new_open = 0.0 if total_cc_open == 0 else -total_cc_open
        elif opening_balance is not None:
            new_open = round2(opening_balance)
            if new_type == "credit_card":
                new_obilled = round2(-new_open) if new_open < 0 else 0.0
                new_ounbilled = 0.0
        else:
            new_open = float(row["opening_balance"])

        new_limit = round2(float(credit_limit)) if credit_limit is not None else float(row["credit_limit"] or 0.0)
        if new_limit < 0:
            raise ValueError("Credit limit cannot be negative")
        new_bday = int(billing_day) if billing_day is not None else int(row["billing_day"] or 16)
        new_ddays = int(due_days) if due_days is not None else int(row["due_days"] or 19)
        if not (1 <= new_bday <= 31):
            raise ValueError("Billing day must be between 1 and 31")
        if not (1 <= new_ddays <= 60):
            raise ValueError("Due days must be between 1 and 60")
        new_arch = (1 if is_archived else 0) if is_archived is not None else row["is_archived"]

        if new_arch == 1 and row["is_archived"] == 0:
            # Temporarily reflect new_open if provided, then check balance
            balances = _compute_wallet_balances(conn)
            cur_bal = round2(balances.get(wallet_id, 0.0) - float(row["opening_balance"]) + new_open)
            if abs(cur_bal) >= 0.01:
                raise ValueError(
                    f"Cannot archive '{new_name}' with non-zero balance (₹{cur_bal:.2f}). Transfer/settle to ₹0.00 first."
                )

        new_ocycle = row["opening_cycle_date"] if "opening_cycle_date" in row.keys() else ""
        if new_type == "credit_card" and (opening_billed is not None or opening_unbilled is not None or opening_balance is not None):
            new_ocycle = _cycle_dates(_ist_today(), new_bday)[0].strftime("%Y-%m-%d")

        conn.execute(
            """
            UPDATE wallets
            SET name = ?, wallet_type = ?, description = ?, opening_balance = ?,
                opening_billed = ?, opening_unbilled = ?, opening_cycle_date = ?,
                credit_limit = ?, billing_day = ?, due_days = ?, is_archived = ?
            WHERE id = ?
            """,
            (
                new_name,
                new_type,
                new_desc,
                new_open,
                new_obilled,
                new_ounbilled,
                new_ocycle,
                new_limit,
                new_bday,
                new_ddays,
                new_arch,
                wallet_id,
            ),
        )
    return next(w for w in get_wallets(include_archived=True, db_path=db_path) if w["id"] == wallet_id)


def create_person(name: str, note: str = "", db_path: str | Path | None = None) -> dict[str, Any]:
    name = name.strip()
    if not name:
        raise ValueError("Person name is required")
    with atomic_tx(db_path) as conn:
        existing = conn.execute("SELECT id, is_archived FROM people WHERE LOWER(name) = LOWER(?)", (name,)).fetchone()
        if existing:
            if existing["is_archived"]:
                conn.execute("UPDATE people SET is_archived = 0, name = ?, note = ? WHERE id = ?", (name, note.strip(), existing["id"]))
                pid = existing["id"]
            else:
                raise ValueError(f"Person '{name}' already exists")
        else:
            cur = conn.execute(
                "INSERT INTO people (name, note, created_at) VALUES (?, ?, ?)",
                (name, note.strip(), _utc_iso()),
            )
            pid = cur.lastrowid
    return next(p for p in get_people(include_archived=True, db_path=db_path) if p["id"] == pid)


def update_person(
    person_id: int,
    name: str | None = None,
    note: str | None = None,
    is_archived: bool | None = None,
    receivable_status: str | None = None,
    payable_status: str | None = None,
    db_path: str | Path | None = None,
) -> dict[str, Any]:
    with atomic_tx(db_path) as conn:
        row = conn.execute("SELECT * FROM people WHERE id = ?", (person_id,)).fetchone()
        if not row:
            raise ValueError("Person not found")
        new_name = name.strip() if name is not None else row["name"]
        if not new_name:
            raise ValueError("Person name cannot be empty")
        new_note = note.strip() if note is not None else row["note"]
        new_arch = (1 if is_archived else 0) if is_archived is not None else row["is_archived"]
        keys = set(row.keys())
        cur_status = str(row["receivable_status"] or "potential").strip().lower() if "receivable_status" in keys else "potential"
        if cur_status not in ("confirmed", "potential"):
            cur_status = "potential"
        if receivable_status is not None:
            cand = str(receivable_status).strip().lower()
            if cand not in ("confirmed", "potential"):
                raise ValueError("receivable_status must be 'confirmed' or 'potential'")
            new_status = cand
        else:
            new_status = cur_status
        cur_pay_status = str(row["payable_status"] or "current_cycle").strip().lower() if "payable_status" in keys else "current_cycle"
        if cur_pay_status not in ("current_cycle", "deferred"):
            cur_pay_status = "current_cycle"
        if payable_status is not None:
            cand_pay = str(payable_status).strip().lower()
            if cand_pay not in ("current_cycle", "deferred"):
                raise ValueError("payable_status must be 'current_cycle' or 'deferred'")
            new_pay_status = cand_pay
        else:
            new_pay_status = cur_pay_status
        if new_arch == 1 and row["is_archived"] == 0:
            cur_bal = _compute_people_balances(conn).get(person_id, 0.0)
            if abs(cur_bal) >= 0.01:
                raise ValueError(
                    f"Cannot archive '{new_name}' with open balance (₹{cur_bal:.2f}). Settle up to ₹0.00 first."
                )
        conn.execute(
            "UPDATE people SET name = ?, note = ?, is_archived = ?, receivable_status = ?, payable_status = ? WHERE id = ?",
            (new_name, new_note, new_arch, new_status, new_pay_status, person_id),
        )
    return next(p for p in get_people(include_archived=True, db_path=db_path) if p["id"] == person_id)


def create_split_group(name: str, member_ids: list[int], db_path: str | Path | None = None) -> dict[str, Any]:
    name = name.strip()
    if not name:
        raise ValueError("Group name is required")
    with atomic_tx(db_path) as conn:
        cur = conn.execute(
            "INSERT INTO split_groups (name, created_at) VALUES (?, ?)",
            (name, _utc_iso()),
        )
        gid = cur.lastrowid
        for pid in set(int(x) for x in member_ids):
            conn.execute(
                "INSERT OR IGNORE INTO split_group_members (group_id, person_id) VALUES (?, ?)",
                (gid, pid),
            )
    return {"id": gid, "name": name, "member_ids": list(dict.fromkeys(int(x) for x in member_ids))}


def update_split_group(group_id: int, name: str, member_ids: list[int], db_path: str | Path | None = None) -> dict[str, Any]:
    name = name.strip()
    if not name:
        raise ValueError("Group name is required")
    with atomic_tx(db_path) as conn:
        if not conn.execute("SELECT 1 FROM split_groups WHERE id = ?", (group_id,)).fetchone():
            raise ValueError("Group not found")
        conn.execute("UPDATE split_groups SET name = ? WHERE id = ?", (name, group_id))
        conn.execute("DELETE FROM split_group_members WHERE group_id = ?", (group_id,))
        for pid in set(int(x) for x in member_ids):
            conn.execute(
                "INSERT OR IGNORE INTO split_group_members (group_id, person_id) VALUES (?, ?)",
                (group_id, pid),
            )
    return {"id": group_id, "name": name, "member_ids": list(dict.fromkeys(int(x) for x in member_ids))}


def delete_split_group(group_id: int, db_path: str | Path | None = None) -> None:
    with atomic_tx(db_path) as conn:
        conn.execute("DELETE FROM split_groups WHERE id = ?", (group_id,))


def create_category(name: str, kind: str, db_path: str | Path | None = None) -> dict[str, Any]:
    name = name.strip()
    if not name:
        raise ValueError("Category name is required")
    if kind not in ("expense", "income"):
        raise ValueError("Category kind must be 'expense' or 'income'")
    with atomic_tx(db_path) as conn:
        max_order = conn.execute(
            "SELECT COALESCE(MAX(sort_order), 0) FROM categories WHERE kind = ?",
            (kind,),
        ).fetchone()[0]
        cur = conn.execute(
            "INSERT INTO categories (name, kind, sort_order) VALUES (?, ?, ?)",
            (name, kind, max_order + 1),
        )
        return {"id": cur.lastrowid, "name": name, "kind": kind}


def rename_category(cat_id: int, new_name: str, db_path: str | Path | None = None) -> dict[str, Any]:
    new_name = new_name.strip()
    if not new_name:
        raise ValueError("Category name cannot be empty")
    with atomic_tx(db_path) as conn:
        row = conn.execute("SELECT * FROM categories WHERE id = ?", (cat_id,)).fetchone()
        if not row:
            raise ValueError("Category not found")
        old_name = row["name"]
        kind = row["kind"]
        conn.execute("UPDATE categories SET name = ? WHERE id = ?", (new_name, cat_id))
        conn.execute(
            "UPDATE transactions SET category_name = ? WHERE category_name = ? AND action_type = ?",
            (new_name, old_name, kind),
        )
        return {"id": cat_id, "name": new_name, "kind": kind}


def delete_category(cat_id: int, db_path: str | Path | None = None) -> None:
    with atomic_tx(db_path) as conn:
        conn.execute("DELETE FROM categories WHERE id = ?", (cat_id,))


# ---------------------------------------------------------------------------
# Savings & Reserves (Strictly Isolated from Core Wallets / Net Worth / P&L)
# ---------------------------------------------------------------------------

def _compute_reserve_balances(conn: sqlite3.Connection) -> dict[int, float]:
    rows = conn.execute(
        """
        SELECT reserve_id,
               SUM(CASE WHEN entry_type = 'deposit' THEN amount ELSE -amount END) AS bal
        FROM reserve_entries
        GROUP BY reserve_id
        """
    ).fetchall()
    return {r["reserve_id"]: round2(float(r["bal"] or 0.0)) for r in rows}


def _list_reserves_summary(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    balances = _compute_reserve_balances(conn)
    rows = conn.execute("SELECT * FROM reserves ORDER BY created_at ASC, id ASC").fetchall()
    items: list[dict[str, Any]] = []
    for r in rows:
        cur = round2(max(0.0, balances.get(r["id"], 0.0)))
        target = round2(float(r["target_amount"] or 0.0))
        rem = round2(max(0.0, target - cur)) if target > 0 else 0.0
        pct = round(min(100.0, (cur / target) * 100.0), 1) if target > 0 else 0.0
        items.append(
            {
                "id": r["id"],
                "name": r["name"],
                "target_amount": target,
                "current_amount": cur,
                "remaining_amount": rem,
                "progress_pct": pct,
                "target_date": r["target_date"] or "",
                "notes": r["notes"] or "",
                "created_at": r["created_at"],
                "updated_at": r["updated_at"],
            }
        )
    return items


def get_reserves_overview(db_path: str | Path | None = None) -> dict[str, Any]:
    conn = get_connection(db_path)
    try:
        reserves = _list_reserves_summary(conn)
        total_reserved = round2(sum(r["current_amount"] for r in reserves))
        total_target = round2(sum(r["target_amount"] for r in reserves if r["target_amount"] > 0))
        overall_pct = round((total_reserved / total_target) * 100.0, 1) if total_target > 0 else 0.0

        entry_rows = conn.execute(
            """
            SELECT re.*, res.name AS reserve_name, COALESCE(w.name, '') AS wallet_name
            FROM reserve_entries re
            JOIN reserves res ON res.id = re.reserve_id
            LEFT JOIN wallets w ON w.id = re.wallet_id
            ORDER BY re.date DESC, re.id DESC
            LIMIT 300
            """
        ).fetchall()
        entries = [
            {
                "id": e["id"],
                "reserve_id": e["reserve_id"],
                "reserve_name": e["reserve_name"],
                "date": e["date"],
                "entry_type": e["entry_type"],
                "amount": round2(float(e["amount"])),
                "wallet_id": e["wallet_id"],
                "wallet_name": e["wallet_name"] or "",
                "note": e["note"] or "",
                "created_at": e["created_at"],
            }
            for e in entry_rows
        ]
        return {
            "summary": {
                "total_reserved": total_reserved,
                "total_target": total_target,
                "overall_pct": overall_pct,
                "goal_count": len(reserves),
            },
            "reserves": reserves,
            "entries": entries,
        }
    finally:
        conn.close()


def _validate_reserve_wallet(conn: sqlite3.Connection, wallet_id: int | None) -> int | None:
    if wallet_id is None:
        return None
    w = conn.execute("SELECT id, name, wallet_type FROM wallets WHERE id = ?", (int(wallet_id),)).fetchone()
    if not w:
        raise ValueError("Selected funding wallet not found")
    if w["wallet_type"] not in ("bank", "cash"):
        raise ValueError("Reserve transfers only support Bank accounts or Cash wallet")
    return int(w["id"])


def _emit_reserve_wallet_notification(
    conn: sqlite3.Connection,
    *,
    entry_id: int,
    reserve_name: str,
    entry_type: str,
    amount: float,
    wallet_id: int | None,
    entry_date: str,
) -> None:
    if wallet_id is None:
        return
    w = conn.execute("SELECT name FROM wallets WHERE id = ?", (wallet_id,)).fetchone()
    wname = w["name"] if w else "Account"
    now_ist_str = _ist_now().strftime("%Y-%m-%d %H:%M")
    if entry_type == "deposit":
        _insert_notification(
            conn,
            event_key=f"reserve_debit:{entry_id}:{wallet_id}",
            notif_type="debit",
            severity="info",
            title=f"Reserve Transfer: {wname} → {reserve_name}",
            message=f"Debited ₹{amount:,.2f} from {wname} into '{reserve_name}' on {entry_date}.",
            notify_at_ist=now_ist_str,
            amount=amount,
            wallet_id=wallet_id,
        )
    else:
        _insert_notification(
            conn,
            event_key=f"reserve_credit:{entry_id}:{wallet_id}",
            notif_type="credit",
            severity="info",
            title=f"Reserve Return: {reserve_name} → {wname}",
            message=f"Credited ₹{amount:,.2f} from '{reserve_name}' back to {wname} on {entry_date}.",
            notify_at_ist=now_ist_str,
            amount=amount,
            wallet_id=wallet_id,
        )


def create_reserve(
    name: str,
    target_amount: float = 0.0,
    initial_amount: float = 0.0,
    target_date: str = "",
    notes: str = "",
    wallet_id: int | None = None,
    db_path: str | Path | None = None,
) -> dict[str, Any]:
    clean_name = name.strip()
    if not clean_name:
        raise ValueError("Goal / Reserve name is required")
    target = round2(float(target_amount or 0.0))
    initial = round2(float(initial_amount or 0.0))
    if target < 0:
        raise ValueError("Target amount cannot be negative")
    if initial < 0:
        raise ValueError("Initial amount cannot be negative")
    tdate = (target_date or "").strip()
    if tdate:
        try:
            date.fromisoformat(tdate)
        except ValueError as exc:
            raise ValueError("Invalid target date format (expected YYYY-MM-DD)") from exc
    now = _utc_iso()
    with atomic_tx(db_path) as conn:
        dup = conn.execute("SELECT id FROM reserves WHERE LOWER(name) = LOWER(?)", (clean_name,)).fetchone()
        if dup:
            raise ValueError(f"Reserve '{clean_name}' already exists")
        cur = conn.execute(
            """
            INSERT INTO reserves (name, target_amount, target_date, notes, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (clean_name, target, tdate, (notes or "").strip(), now, now),
        )
        res_id = cur.lastrowid
        if initial > 0:
            validated_wid = _validate_reserve_wallet(conn, wallet_id)
            conn.execute(
                """
                INSERT INTO reserve_entries (reserve_id, date, entry_type, amount, note, wallet_id, created_at)
                VALUES (?, ?, 'deposit', ?, ?, ?, ?)
                """,
                (res_id, _today_str(), initial, "Initial balance", validated_wid, now),
            )
        items = [r for r in _list_reserves_summary(conn) if r["id"] == res_id]
        return items[0]


def update_reserve(
    reserve_id: int,
    name: str | None = None,
    target_amount: float | None = None,
    target_date: str | None = None,
    notes: str | None = None,
    db_path: str | Path | None = None,
) -> dict[str, Any]:
    with atomic_tx(db_path) as conn:
        existing = conn.execute("SELECT * FROM reserves WHERE id = ?", (reserve_id,)).fetchone()
        if not existing:
            raise ValueError("Reserve not found")
        new_name = existing["name"] if name is None else name.strip()
        if not new_name:
            raise ValueError("Goal / Reserve name cannot be empty")
        dup = conn.execute(
            "SELECT id FROM reserves WHERE LOWER(name) = LOWER(?) AND id != ?",
            (new_name, reserve_id),
        ).fetchone()
        if dup:
            raise ValueError(f"Reserve '{new_name}' already exists")
        new_target = float(existing["target_amount"]) if target_amount is None else round2(float(target_amount))
        if new_target < 0:
            raise ValueError("Target amount cannot be negative")
        new_date = existing["target_date"] if target_date is None else target_date.strip()
        if new_date:
            try:
                date.fromisoformat(new_date)
            except ValueError as exc:
                raise ValueError("Invalid target date format (expected YYYY-MM-DD)") from exc
        new_notes = existing["notes"] if notes is None else notes.strip()
        conn.execute(
            """
            UPDATE reserves SET name = ?, target_amount = ?, target_date = ?, notes = ?, updated_at = ?
            WHERE id = ?
            """,
            (new_name, new_target, new_date, new_notes, _utc_iso(), reserve_id),
        )
        items = [r for r in _list_reserves_summary(conn) if r["id"] == reserve_id]
        return items[0]


def delete_reserve(reserve_id: int, db_path: str | Path | None = None) -> None:
    with atomic_tx(db_path) as conn:
        existing = conn.execute("SELECT id FROM reserves WHERE id = ?", (reserve_id,)).fetchone()
        if not existing:
            raise ValueError("Reserve not found")
        entry_ids = [
            r["id"]
            for r in conn.execute("SELECT id FROM reserve_entries WHERE reserve_id = ?", (reserve_id,)).fetchall()
        ]
        for eid in entry_ids:
            conn.execute(
                "DELETE FROM notifications WHERE event_key LIKE ? OR event_key LIKE ?",
                (f"reserve_debit:{eid}:%", f"reserve_credit:{eid}:%"),
            )
        conn.execute("DELETE FROM reserve_entries WHERE reserve_id = ?", (reserve_id,))
        conn.execute("DELETE FROM reserves WHERE id = ?", (reserve_id,))


def add_reserve_entry(
    reserve_id: int,
    entry_type: str,
    amount: float,
    entry_date: str | None = None,
    note: str = "",
    wallet_id: int | None = None,
    db_path: str | Path | None = None,
) -> dict[str, Any]:
    if entry_type not in ("deposit", "withdrawal"):
        raise ValueError("Invalid reserve entry_type (must be deposit or withdrawal)")
    amt = round2(float(amount or 0.0))
    if amt <= 0:
        raise ValueError("Amount must be greater than zero")
    dt = (entry_date or _today_str()).strip()
    try:
        date.fromisoformat(dt)
    except ValueError as exc:
        raise ValueError("Invalid date format (expected YYYY-MM-DD)") from exc

    with atomic_tx(db_path) as conn:
        res_row = conn.execute("SELECT id, name FROM reserves WHERE id = ?", (reserve_id,)).fetchone()
        if not res_row:
            raise ValueError("Selected Goal / Reserve not found")
        validated_wid = _validate_reserve_wallet(conn, wallet_id)
        cur_bal = _compute_reserve_balances(conn).get(reserve_id, 0.0)
        if entry_type == "withdrawal" and amt > cur_bal + 1e-6:
            raise ValueError(f"Insufficient balance in '{res_row['name']}' (available ₹{cur_bal:.2f})")
        now = _utc_iso()
        cur = conn.execute(
            """
            INSERT INTO reserve_entries (reserve_id, date, entry_type, amount, note, wallet_id, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (reserve_id, dt, entry_type, amt, (note or "").strip(), validated_wid, now),
        )
        conn.execute("UPDATE reserves SET updated_at = ? WHERE id = ?", (now, reserve_id))
        entry_id = cur.lastrowid
        row = conn.execute(
            """
            SELECT re.*, res.name AS reserve_name, COALESCE(w.name, '') AS wallet_name
            FROM reserve_entries re
            JOIN reserves res ON res.id = re.reserve_id
            LEFT JOIN wallets w ON w.id = re.wallet_id
            WHERE re.id = ?
            """,
            (entry_id,),
        ).fetchone()
        return {
            "id": row["id"],
            "reserve_id": row["reserve_id"],
            "reserve_name": row["reserve_name"],
            "date": row["date"],
            "entry_type": row["entry_type"],
            "amount": round2(float(row["amount"])),
            "wallet_id": row["wallet_id"],
            "wallet_name": row["wallet_name"] or "",
            "note": row["note"] or "",
            "created_at": row["created_at"],
        }


def update_reserve_entry_wallet(
    entry_id: int,
    wallet_id: int | None = None,
    db_path: str | Path | None = None,
) -> dict[str, Any]:
    with atomic_tx(db_path) as conn:
        existing = conn.execute(
            """
            SELECT re.*, res.name AS reserve_name
            FROM reserve_entries re
            JOIN reserves res ON res.id = re.reserve_id
            WHERE re.id = ?
            """,
            (entry_id,),
        ).fetchone()
        if not existing:
            raise ValueError("Reserve entry not found")
        validated_wid = _validate_reserve_wallet(conn, wallet_id)
        now = _utc_iso()
        conn.execute(
            "UPDATE reserve_entries SET wallet_id = ? WHERE id = ?",
            (validated_wid, entry_id),
        )
        conn.execute("UPDATE reserves SET updated_at = ? WHERE id = ?", (now, existing["reserve_id"]))
        if validated_wid != existing["wallet_id"]:
            conn.execute(
                "DELETE FROM notifications WHERE event_key LIKE ? OR event_key LIKE ?",
                (f"reserve_debit:{entry_id}:%", f"reserve_credit:{entry_id}:%"),
            )
        row = conn.execute(
            """
            SELECT re.*, res.name AS reserve_name, COALESCE(w.name, '') AS wallet_name
            FROM reserve_entries re
            JOIN reserves res ON res.id = re.reserve_id
            LEFT JOIN wallets w ON w.id = re.wallet_id
            WHERE re.id = ?
            """,
            (entry_id,),
        ).fetchone()
        return {
            "id": row["id"],
            "reserve_id": row["reserve_id"],
            "reserve_name": row["reserve_name"],
            "date": row["date"],
            "entry_type": row["entry_type"],
            "amount": round2(float(row["amount"])),
            "wallet_id": row["wallet_id"],
            "wallet_name": row["wallet_name"] or "",
            "note": row["note"] or "",
            "created_at": row["created_at"],
        }


def delete_reserve_entry(entry_id: int, db_path: str | Path | None = None) -> None:
    with atomic_tx(db_path) as conn:
        row = conn.execute("SELECT * FROM reserve_entries WHERE id = ?", (entry_id,)).fetchone()
        if not row:
            raise ValueError("Reserve entry not found")
        if row["entry_type"] == "deposit":
            cur_bal = _compute_reserve_balances(conn).get(row["reserve_id"], 0.0)
            if cur_bal - float(row["amount"]) < -1e-6:
                raise ValueError("Cannot delete deposit because later withdrawals exceed the remaining balance")
        conn.execute(
            "DELETE FROM notifications WHERE event_key LIKE ? OR event_key LIKE ?",
            (f"reserve_debit:{entry_id}:%", f"reserve_credit:{entry_id}:%"),
        )
        conn.execute("DELETE FROM reserve_entries WHERE id = ?", (entry_id,))
        conn.execute("UPDATE reserves SET updated_at = ? WHERE id = ?", (_utc_iso(), row["reserve_id"]))


# ---------------------------------------------------------------------------
# Recurring Monthly Bills & Auto-Due Tracking
# ---------------------------------------------------------------------------

def _created_ist_date(created_at_iso: str) -> date | None:
    s = (created_at_iso or "").strip()
    if not s:
        return None
    try:
        dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(IST).date()
    except ValueError:
        return None


def _load_bill_pause_meta(conn: sqlite3.Connection) -> dict[str, dict[str, Any]]:
    import json
    row = conn.execute("SELECT value FROM app_settings WHERE key = 'bill_pause_meta'").fetchone()
    if not row or not row["value"]:
        return {}
    try:
        data = json.loads(row["value"])
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _save_bill_pause_meta(conn: sqlite3.Connection, meta: dict[str, dict[str, Any]]) -> None:
    import json
    conn.execute(
        "INSERT OR REPLACE INTO app_settings (key, value) VALUES ('bill_pause_meta', ?)",
        (json.dumps(meta, separators=(",", ":")),),
    )


def _bill_cycle_state(
    ref: date,
    gen_day: int,
    due_day: int,
    paid_cycles: dict[str, dict[str, Any]],
    is_paused: bool,
    due_next_month: int = -1,
    created_ist_date: date | None = None,
    skipped_cycles: set[str] | None = None,
) -> dict[str, Any]:
    """
    Evaluate current cycle, resolved dates (clamped cleanly for shorter months),
    and status ('overdue', 'due', 'upcoming', 'paid', 'paused').
    Supports both same-month (due_next_month=0, due_day >= gen_day)
    and cross-month (due_next_month=1, e.g. generated 26th -> due 2nd of next month).
    """
    gen_day = max(1, min(31, int(gen_day)))
    due_day = max(1, min(31, int(due_day)))
    is_next_month = (due_day < gen_day) if int(due_next_month) < 0 else (bool(due_next_month) or due_day < gen_day)

    ny, nm = (ref.year + 1, 1) if ref.month == 12 else (ref.year, ref.month + 1)
    py, pm = (ref.year - 1, 12) if ref.month == 1 else (ref.year, ref.month - 1)
    this_gen = _bill_date_for_month(ref.year, ref.month, gen_day)

    def _cycle_dates_for_ym(cy: int, cm: int) -> tuple[str, date, date, date, date]:
        c_key = f"{cy:04d}-{cm:02d}"
        c_gen = _bill_date_for_month(cy, cm, gen_day)
        c_ny, c_nm = (cy + 1, 1) if cm == 12 else (cy, cm + 1)
        c_due = _bill_date_for_month(c_ny, c_nm, due_day) if is_next_month else _bill_date_for_month(cy, cm, due_day)
        n_gen = _bill_date_for_month(c_ny, c_nm, gen_day)
        c_ny2, c_nm2 = (c_ny + 1, 1) if c_nm == 12 else (c_ny, c_nm + 1)
        n_due = _bill_date_for_month(c_ny2, c_nm2, due_day) if is_next_month else _bill_date_for_month(c_ny, c_nm, due_day)
        return c_key, c_gen, c_due, n_gen, n_due

    if not is_next_month:
        anchor_ym = (ref.year, ref.month)
    else:
        prev_due = _bill_date_for_month(ref.year, ref.month, due_day)
        prev_cycle_key = f"{py:04d}-{pm:02d}"
        skip_phantom_prev = (
            created_ist_date is not None
            and prev_cycle_key not in paid_cycles
            and prev_due < created_ist_date
        )
        anchor_ym = (ref.year, ref.month) if (ref >= this_gen or skip_phantom_prev) else (py, pm)

    cycle_key, gen_date, due_date, next_gen_date, next_due_date = _cycle_dates_for_ym(*anchor_ym)

    # Preserve oldest unpaid cycle after bill creation across month rollovers so overdue bills never disappear
    if not is_paused and (created_ist_date is None or ref >= created_ist_date):
        skip_set = skipped_cycles or set()
        cand_cycles: list[tuple[str, date, date, date, date]] = []
        cy, cm = anchor_ym
        for _ in range(24):
            py_i, pm_i = (cy - 1, 12) if cm == 1 else (cy, cm - 1)
            ck, cg, cd, ng, nd = _cycle_dates_for_ym(py_i, pm_i)
            if created_ist_date is not None:
                if is_next_month:
                    if cd < created_ist_date:
                        break
                else:
                    created_ym = (created_ist_date.year, created_ist_date.month)
                    if (py_i, pm_i) < created_ym:
                        break
                    if cd < created_ist_date and (py_i, pm_i) != created_ym:
                        break
            if ck not in paid_cycles and ck not in skip_set and cd < ref:
                cand_cycles.append((ck, cg, cd, ng, nd))
            cy, cm = py_i, pm_i
        if cand_cycles:
            cycle_key, gen_date, due_date, next_gen_date, next_due_date = cand_cycles[-1]

    paid_info = paid_cycles.get(cycle_key)
    days_until_due = (due_date - ref).days
    days_until_gen = (gen_date - ref).days
    days_overdue = max(0, (ref - due_date).days)

    if is_paused:
        status = "paused"
        status_badge = "Paused"
        status_text = "Auto-due tracking paused"
    elif paid_info is not None:
        status = "paid"
        status_badge = f"Paid ({cycle_key})"
        status_text = f"Paid ₹{paid_info['paid_amount']:.2f} on {paid_info['paid_date']} • Next bill {next_gen_date.strftime('%d %b')}"
    elif ref < gen_date:
        status = "upcoming"
        status_badge = f"In {days_until_gen}d" if days_until_gen > 0 else "Upcoming"
        status_text = f"Generates {gen_date.strftime('%d %b')} • Payable by {due_date.strftime('%d %b')}"
    elif ref <= due_date:
        status = "due"
        if days_until_due == 0:
            status_badge = "Due Today"
            status_text = f"Due today ({due_date.strftime('%d %b')})"
        else:
            status_badge = f"Due in {days_until_due} day" + ("s" if days_until_due != 1 else "")
            status_text = f"Generated {gen_date.strftime('%d %b')} • Due {due_date.strftime('%d %b')}"
    else:
        status = "overdue"
        status_badge = f"Overdue ({days_overdue}d)"
        status_text = f"Was due {due_date.strftime('%d %b')} ({days_overdue} day{'s' if days_overdue != 1 else ''} overdue)"

    return {
        "cycle_key": cycle_key,
        "due_next_month": bool(is_next_month),
        "gen_date": gen_date.strftime("%Y-%m-%d"),
        "due_date": due_date.strftime("%Y-%m-%d"),
        "next_gen_date": next_gen_date.strftime("%Y-%m-%d"),
        "next_due_date": next_due_date.strftime("%Y-%m-%d"),
        "status": status,
        "status_badge": status_badge,
        "status_text": status_text,
        "days_until_due": days_until_due,
        "days_until_gen": days_until_gen,
        "days_overdue": days_overdue,
        "is_paid_cycle": paid_info is not None,
        "paid_info": paid_info,
    }


def _build_recurring_bills_overview(
    conn: sqlite3.Connection,
    as_of_date: date | None = None,
) -> dict[str, Any]:
    ref = as_of_date or _ist_today()
    wallets_map = {r["id"]: r["name"] for r in conn.execute("SELECT id, name FROM wallets").fetchall()}
    bill_rows = conn.execute("SELECT * FROM recurring_bills ORDER BY is_paused ASC, due_day ASC, id ASC").fetchall()
    pay_rows = conn.execute(
        """
        SELECT bp.*, rb.name AS bill_name, w.name AS wallet_name
        FROM recurring_bill_payments bp
        JOIN recurring_bills rb ON rb.id = bp.bill_id
        LEFT JOIN wallets w ON w.id = bp.wallet_id
        ORDER BY bp.paid_date DESC, bp.id DESC
        """
    ).fetchall()

    payments_by_bill: dict[int, dict[str, dict[str, Any]]] = {}
    recent_payments: list[dict[str, Any]] = []
    for pr in pay_rows:
        pdict = {
            "id": pr["id"],
            "bill_id": pr["bill_id"],
            "bill_name": pr["bill_name"],
            "cycle_key": pr["cycle_key"],
            "paid_date": pr["paid_date"],
            "paid_amount": round2(float(pr["paid_amount"])),
            "wallet_id": pr["wallet_id"],
            "wallet_name": pr["wallet_name"] or wallets_map.get(pr["wallet_id"], ""),
            "transaction_id": pr["transaction_id"],
            "created_at": pr["created_at"],
        }
        payments_by_bill.setdefault(pr["bill_id"], {})[pr["cycle_key"]] = pdict
        recent_payments.append(pdict)

    pause_meta = _load_bill_pause_meta(conn)
    priority_rank = {"overdue": 0, "due": 1, "upcoming": 2, "paid": 3, "paused": 4}
    bills: list[dict[str, Any]] = []
    for r in bill_rows:
        bid = r["id"]
        is_paused = bool(r["is_paused"])
        dnm_raw = int(r["due_next_month"]) if "due_next_month" in r.keys() else -1
        b_meta = pause_meta.get(str(bid), {})
        b_skipped = set(b_meta.get("skipped_cycles") or [])
        state_info = _bill_cycle_state(
            ref=ref,
            gen_day=int(r["gen_day"]),
            due_day=int(r["due_day"]),
            paid_cycles=payments_by_bill.get(bid, {}),
            is_paused=is_paused,
            due_next_month=dnm_raw,
            created_ist_date=_created_ist_date(r["created_at"]),
            skipped_cycles=b_skipped,
        )
        bills.append(
            {
                "id": bid,
                "name": r["name"],
                "amount": round2(float(r["amount"])),
                "gen_day": int(r["gen_day"]),
                "due_day": int(r["due_day"]),
                "default_wallet_id": r["default_wallet_id"],
                "default_wallet_name": wallets_map.get(r["default_wallet_id"], "") if r["default_wallet_id"] else "",
                "category_name": r["category_name"] or "Bills",
                "note": r["note"] or "",
                "is_paused": is_paused,
                "created_at": r["created_at"],
                "updated_at": r["updated_at"],
                **state_info,
            }
        )

    bills.sort(key=lambda b: (priority_rank.get(b["status"], 9), b["due_date"], b["id"]))

    overdue_bills = [b for b in bills if b["status"] == "overdue"]
    due_bills = [b for b in bills if b["status"] == "due"]
    upcoming_bills = [b for b in bills if b["status"] == "upcoming"]
    paid_bills = [b for b in bills if b["status"] == "paid"]
    paused_bills = [b for b in bills if b["status"] == "paused"]
    active_bills = [b for b in bills if not b["is_paused"]]

    summary = {
        "as_of_date": ref.strftime("%Y-%m-%d"),
        "active_count": len(active_bills),
        "paused_count": len(paused_bills),
        "overdue_count": len(overdue_bills),
        "due_count": len(due_bills),
        "pending_count": len(overdue_bills) + len(due_bills),
        "upcoming_count": len(upcoming_bills),
        "paid_count": len(paid_bills),
        "total_due_now": round2(sum(b["amount"] for b in overdue_bills + due_bills)),
        "upcoming_total": round2(sum(b["amount"] for b in upcoming_bills)),
        "total_monthly_commitment": round2(sum(b["amount"] for b in active_bills)),
    }
    return {
        "summary": summary,
        "bills": bills,
        "recent_payments": recent_payments[:100],
    }


def get_recurring_bills_overview(
    as_of_date: date | None = None,
    db_path: str | Path | None = None,
) -> dict[str, Any]:
    if as_of_date is None:
        sync_ist_automations(db_path=db_path)
    conn = get_connection(db_path)
    try:
        return _build_recurring_bills_overview(conn, as_of_date=as_of_date)
    finally:
        conn.close()


def create_recurring_bill(
    name: str,
    amount: float,
    gen_day: int,
    due_day: int,
    due_next_month: bool | int | None = None,
    default_wallet_id: int | None = None,
    category_name: str = "Bills",
    note: str = "",
    as_of_date: date | None = None,
    db_path: str | Path | None = None,
) -> dict[str, Any]:
    clean_name = (name or "").strip()
    if not clean_name:
        raise ValueError("Bill name is required")
    amt = round2(float(amount))
    if amt <= 0:
        raise ValueError("Bill amount must be greater than 0")
    g_day = int(gen_day)
    d_day = int(due_day)
    if not (1 <= g_day <= 31) or not (1 <= d_day <= 31):
        raise ValueError("Generation day and payable-by day must be between 1 and 31")
    if d_day < g_day:
        dnm_val = 1
    elif due_next_month is None:
        dnm_val = 0
    else:
        dnm_val = 1 if bool(int(due_next_month)) else 0
    cat = (category_name or "").strip() or "Bills"

    with atomic_tx(db_path) as conn:
        if default_wallet_id is not None:
            if not conn.execute("SELECT 1 FROM wallets WHERE id = ?", (int(default_wallet_id),)).fetchone():
                raise ValueError("Selected default wallet does not exist")
        now = _utc_iso()
        cur = conn.execute(
            """
            INSERT INTO recurring_bills (
                name, amount, gen_day, due_day, due_next_month, default_wallet_id, category_name, note, is_paused, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
            """,
            (clean_name, amt, g_day, d_day, dnm_val, int(default_wallet_id) if default_wallet_id is not None else None, cat, (note or "").strip(), now, now),
        )
        bid = cur.lastrowid
        overview = _build_recurring_bills_overview(conn, as_of_date=as_of_date)
        return next(b for b in overview["bills"] if b["id"] == bid)


def update_recurring_bill(
    bill_id: int,
    name: str | None = None,
    amount: float | None = None,
    gen_day: int | None = None,
    due_day: int | None = None,
    due_next_month: bool | int | None = None,
    default_wallet_id: int | None = None,
    clear_default_wallet: bool = False,
    category_name: str | None = None,
    note: str | None = None,
    is_paused: bool | None = None,
    as_of_date: date | None = None,
    db_path: str | Path | None = None,
) -> dict[str, Any]:
    with atomic_tx(db_path) as conn:
        row = conn.execute("SELECT * FROM recurring_bills WHERE id = ?", (bill_id,)).fetchone()
        if not row:
            raise ValueError("Recurring bill not found")

        new_name = name.strip() if name is not None else row["name"]
        if not new_name:
            raise ValueError("Bill name cannot be empty")
        new_amt = round2(float(amount)) if amount is not None else round2(float(row["amount"]))
        if new_amt <= 0:
            raise ValueError("Bill amount must be greater than 0")
        new_gen = int(gen_day) if gen_day is not None else int(row["gen_day"])
        new_due = int(due_day) if due_day is not None else int(row["due_day"])
        if not (1 <= new_gen <= 31) or not (1 <= new_due <= 31):
            raise ValueError("Generation day and payable-by day must be between 1 and 31")

        old_dnm = int(row["due_next_month"]) if "due_next_month" in row.keys() else -1
        if new_due < new_gen:
            new_dnm = 1
        elif due_next_month is not None:
            new_dnm = 1 if bool(int(due_next_month)) else 0
        elif old_dnm >= 0:
            new_dnm = old_dnm
        else:
            new_dnm = 0

        if clear_default_wallet:
            new_wid = None
        elif default_wallet_id is not None:
            if not conn.execute("SELECT 1 FROM wallets WHERE id = ?", (int(default_wallet_id),)).fetchone():
                raise ValueError("Selected default wallet does not exist")
            new_wid = int(default_wallet_id)
        else:
            new_wid = row["default_wallet_id"]

        new_cat = (category_name.strip() or "Bills") if category_name is not None else (row["category_name"] or "Bills")
        new_note = note.strip() if note is not None else (row["note"] or "")
        old_paused = int(row["is_paused"])
        new_paused = (1 if is_paused else 0) if is_paused is not None else old_paused

        if is_paused is not None and new_paused != old_paused:
            ref_ist = as_of_date or _ist_today()
            pmeta = _load_bill_pause_meta(conn)
            bkey = str(bill_id)
            entry = dict(pmeta.get(bkey) or {})
            if new_paused == 1:
                entry["paused_since"] = ref_ist.isoformat()
            else:
                paused_since_str = entry.pop("paused_since", None)
                if paused_since_str:
                    try:
                        paused_since_date = date.fromisoformat(paused_since_str)
                    except ValueError:
                        paused_since_date = None
                    if paused_since_date is not None and paused_since_date <= ref_ist:
                        skipped = set(entry.get("skipped_cycles") or [])
                        is_nm = (new_due < new_gen) or bool(new_dnm)
                        cy, cm = ref_ist.year, ref_ist.month
                        for _ in range(25):
                            c_due_y, c_due_m = ((cy + 1, 1) if cm == 12 else (cy, cm + 1)) if is_nm else (cy, cm)
                            c_due = _bill_date_for_month(c_due_y, c_due_m, new_due)
                            if paused_since_date <= c_due < ref_ist:
                                skipped.add(f"{cy:04d}-{cm:02d}")
                            if c_due < paused_since_date:
                                break
                            cy, cm = (cy - 1, 12) if cm == 1 else (cy, cm - 1)
                        entry["skipped_cycles"] = sorted(skipped)
            pmeta[bkey] = entry
            _save_bill_pause_meta(conn, pmeta)

        conn.execute(
            """
            UPDATE recurring_bills
            SET name = ?, amount = ?, gen_day = ?, due_day = ?, due_next_month = ?, default_wallet_id = ?,
                category_name = ?, note = ?, is_paused = ?, updated_at = ?
            WHERE id = ?
            """,
            (new_name, new_amt, new_gen, new_due, new_dnm, new_wid, new_cat, new_note, new_paused, _utc_iso(), bill_id),
        )
        overview = _build_recurring_bills_overview(conn, as_of_date=as_of_date)
        return next(b for b in overview["bills"] if b["id"] == bill_id)


def delete_recurring_bill(bill_id: int, db_path: str | Path | None = None) -> None:
    with atomic_tx(db_path) as conn:
        if not conn.execute("SELECT 1 FROM recurring_bills WHERE id = ?", (bill_id,)).fetchone():
            raise ValueError("Recurring bill not found")
        conn.execute("DELETE FROM recurring_bills WHERE id = ?", (bill_id,))
        pmeta = _load_bill_pause_meta(conn)
        if str(bill_id) in pmeta:
            pmeta.pop(str(bill_id), None)
            _save_bill_pause_meta(conn, pmeta)


def pay_recurring_bill(
    bill_id: int,
    wallet_id: int,
    amount: float | None = None,
    paid_date: str | None = None,
    category_name: str | None = None,
    note: str | None = None,
    as_of_date: date | None = None,
    db_path: str | Path | None = None,
) -> dict[str, Any]:
    ref = as_of_date or _ist_today()
    pdate_str = (paid_date or ref.strftime("%Y-%m-%d")).strip()
    try:
        date.fromisoformat(pdate_str)
    except ValueError as exc:
        raise ValueError("Invalid payment date (expected YYYY-MM-DD)") from exc

    with atomic_tx(db_path) as conn:
        row = conn.execute("SELECT * FROM recurring_bills WHERE id = ?", (bill_id,)).fetchone()
        if not row:
            raise ValueError("Recurring bill not found")
        if bool(row["is_paused"]):
            raise ValueError(f"Bill '{row['name']}' is paused. Resume it before recording a cycle payment.")

        wid = int(wallet_id)
        if not conn.execute("SELECT 1 FROM wallets WHERE id = ?", (wid,)).fetchone():
            raise ValueError("Valid paying account is required")

        paid_amt = round2(float(amount) if amount is not None else float(row["amount"]))
        if paid_amt <= 0:
            raise ValueError("Payment amount must be greater than 0")

        existing_pays = conn.execute(
            "SELECT * FROM recurring_bill_payments WHERE bill_id = ?",
            (bill_id,),
        ).fetchall()
        paid_map = {
            pr["cycle_key"]: {
                "id": pr["id"],
                "cycle_key": pr["cycle_key"],
                "paid_date": pr["paid_date"],
                "paid_amount": round2(float(pr["paid_amount"])),
            }
            for pr in existing_pays
        }
        dnm_raw = int(row["due_next_month"]) if "due_next_month" in row.keys() else -1
        cycle_info = _bill_cycle_state(
            ref,
            int(row["gen_day"]),
            int(row["due_day"]),
            paid_map,
            False,
            due_next_month=dnm_raw,
            created_ist_date=_created_ist_date(row["created_at"]),
        )
        cycle_key = cycle_info["cycle_key"]
        if cycle_key in paid_map:
            raise ValueError(f"'{row['name']}' is already marked Paid for cycle {cycle_key}")

        cat = (category_name or "").strip() or (row["category_name"] or "Bills")
        tx_note = (note or "").strip() or f"Recurring Bill: {row['name']} ({cycle_key})"
        tx = _validate_and_normalize_tx(
            conn,
            {
                "date": pdate_str,
                "action_type": "expense",
                "paid_by_type": "wallet",
                "wallet_id": wid,
                "amount": paid_amt,
                "category_name": cat,
                "is_split": False,
                "note": tx_note,
            },
        )
        now = _utc_iso()
        tx_cur = conn.execute(
            """
            INSERT INTO transactions (
                date, action_type, amount, my_share, is_split, split_mode, include_me,
                wallet_id, paid_by_person_id, from_type, from_id, to_type, to_id,
                category_name, asset_id, quantity, borrow_mode, note, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                tx["date"],
                tx["action_type"],
                tx["amount"],
                tx["my_share"],
                tx["is_split"],
                tx["split_mode"],
                tx["include_me"],
                tx["wallet_id"],
                tx["paid_by_person_id"],
                tx["from_type"],
                tx["from_id"],
                tx["to_type"],
                tx["to_id"],
                tx["category_name"],
                tx["asset_id"],
                tx["quantity"],
                tx["borrow_mode"],
                tx["note"],
                now,
                now,
            ),
        )
        tx_id = tx_cur.lastrowid

        conn.execute(
            """
            INSERT INTO recurring_bill_payments (
                bill_id, cycle_key, paid_date, paid_amount, wallet_id, transaction_id, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (bill_id, cycle_key, pdate_str, paid_amt, wid, tx_id, now),
        )

        wrow = conn.execute("SELECT name FROM wallets WHERE id = ?", (wid,)).fetchone()
        wname = wrow["name"] if wrow else "Account"
        _insert_notification(
            conn,
            event_key=f"bill_paid:{bill_id}:{cycle_key}:{tx_id}",
            notif_type="bill_paid",
            severity="success",
            title=f"Bill Paid & Debited: {row['name']} (₹{paid_amt:,.2f})",
            message=f"Debited ₹{paid_amt:,.2f} from {wname} for cycle {cycle_key} on {pdate_str}.",
            amount=paid_amt,
            wallet_id=wid,
            transaction_id=tx_id,
            bill_id=bill_id,
            notify_at_ist=_ist_now().strftime("%Y-%m-%d %H:%M"),
        )

        overview = _build_recurring_bills_overview(conn, as_of_date=ref)
        updated_bill = next(b for b in overview["bills"] if b["id"] == bill_id)
        tx_row = conn.execute("SELECT * FROM transactions WHERE id = ?", (tx_id,)).fetchone()
        return {
            "bill": updated_bill,
            "transaction": _hydrate_transactions(conn, [tx_row])[0],
            "overview": overview,
        }


# ---------------------------------------------------------------------------
# Auto-Pay Mandates & Scheduled IST Debits + Smart Notifications
# ---------------------------------------------------------------------------

def _parse_hhmm(time_str: str | None) -> tuple[int, int, str]:
    s = (time_str or "09:00").strip()
    m = re.match(r"^(\d{1,2}):(\d{2})$", s)
    if not m:
        raise ValueError("Debit time must be in HH:MM (24-hour IST) format")
    hh = int(m.group(1))
    mm = int(m.group(2))
    if not (0 <= hh <= 23 and 0 <= mm <= 59):
        raise ValueError("Debit time hours must be 00-23 and minutes 00-59")
    return hh, mm, f"{hh:02d}:{mm:02d}"


def _add_months_ym(year: int, month: int, offset: int) -> tuple[int, int]:
    total = (year * 12 + (month - 1)) + offset
    return total // 12, (total % 12) + 1


def _autopay_first_ym(start_d: date, debit_day: int) -> tuple[int, int]:
    clamped = _bill_date_for_month(start_d.year, start_d.month, debit_day)
    if start_d <= clamped:
        return start_d.year, start_d.month
    return _add_months_ym(start_d.year, start_d.month, 1)


def _autopay_schedule_window(
    start_d: date,
    debit_day: int,
    hh: int,
    mm: int,
    duration_months: int,
    now_ist: datetime,
    executed_keys: set[str],
) -> tuple[list[tuple[int, str, datetime]], tuple[int, str, datetime] | None]:
    """
    Compute (due_unexecuted_occurrences_up_to_now_ist, next_upcoming_occurrence_after_now_ist).
    Caps total installments strictly to duration_months if duration_months > 0.
    """
    fy, fm = _autopay_first_ym(start_d, debit_day)
    max_scan = duration_months if duration_months > 0 else (
        max(1, ((now_ist.year - fy) * 12 + (now_ist.month - fm)) + 4)
    )
    due_list: list[tuple[int, str, datetime]] = []
    next_occ: tuple[int, str, datetime] | None = None

    for idx in range(max_scan):
        cy, cm = _add_months_ym(fy, fm, idx)
        ckey = f"{cy:04d}-{cm:02d}"
        occ_d = _bill_date_for_month(cy, cm, debit_day)
        occ_dt = datetime(occ_d.year, occ_d.month, occ_d.day, hh, mm, tzinfo=IST)
        if occ_dt <= now_ist:
            if ckey not in executed_keys:
                due_list.append((idx + 1, ckey, occ_dt))
        else:
            if ckey not in executed_keys and next_occ is None:
                next_occ = (idx + 1, ckey, occ_dt)
                break
    return due_list, next_occ


_INDIAN_FIXED_HOLIDAYS: dict[tuple[int, int], str] = {
    (1, 26): "Republic Day",
    (8, 15): "Independence Day",
    (10, 2): "Gandhi Jayanti",
    (12, 25): "Christmas Day",
}

_INDIAN_MOVABLE_HOLIDAYS: dict[str, str] = {
    # 2025 major gazetted/public holidays
    "2025-02-26": "Maha Shivaratri",
    "2025-03-14": "Holi",
    "2025-03-31": "Id-ul-Fitr",
    "2025-04-10": "Mahavir Jayanti",
    "2025-04-18": "Good Friday",
    "2025-05-12": "Buddha Purnima",
    "2025-06-07": "Id-ul-Zuha",
    "2025-07-06": "Muharram",
    "2025-10-02": "Gandhi Jayanti / Dussehra",
    "2025-10-20": "Diwali",
    "2025-11-05": "Guru Nanak Jayanti",
    # 2026 official Indian gazetted/public holidays
    "2026-03-04": "Holi",
    "2026-03-21": "Id-ul-Fitr",
    "2026-03-26": "Ram Navami",
    "2026-03-31": "Mahavir Jayanti",
    "2026-04-03": "Good Friday",
    "2026-05-01": "Buddha Purnima",
    "2026-05-27": "Id-ul-Zuha",
    "2026-06-26": "Muharram",
    "2026-08-26": "Milad-un-Nabi",
    "2026-09-04": "Janmashtami",
    "2026-10-20": "Dussehra",
    "2026-11-08": "Diwali",
    "2026-11-24": "Guru Nanak Jayanti",
    # 2027 official Indian gazetted/public holidays
    "2027-03-10": "Id-ul-Fitr",
    "2027-03-23": "Holi",
    "2027-03-26": "Good Friday",
    "2027-04-15": "Ram Navami",
    "2027-04-19": "Mahavir Jayanti",
    "2027-05-17": "Id-ul-Zuha",
    "2027-05-20": "Buddha Purnima",
    "2027-06-16": "Muharram",
    "2027-08-25": "Janmashtami",
    "2027-10-09": "Dussehra",
    "2027-10-29": "Diwali",
    "2027-11-14": "Guru Nanak Jayanti",
}


def _indian_holiday_name(d: date) -> str | None:
    iso = d.strftime("%Y-%m-%d")
    if iso in _INDIAN_MOVABLE_HOLIDAYS:
        return _INDIAN_MOVABLE_HOLIDAYS[iso]
    return _INDIAN_FIXED_HOLIDAYS.get((d.month, d.day))


def _resolve_recurring_income_date(
    year: int,
    month: int,
    credit_day: int,
    adjust_business_days: bool = False,
) -> tuple[date, date, str]:
    """
    Resolve (nominal_date, effective_credit_date, adjustment_reason).
    Salary banking rule when adjust_business_days=True:
    - Nominal Sunday -> advances to next working day (Monday 27th, or next non-holiday weekday)
    - Nominal Saturday or Public Holiday -> steps backward to previous working day
      (e.g. Dec 26, 2026 Sat -> Dec 25 Christmas Holiday -> Dec 24 Thu).
    """
    nominal = _bill_date_for_month(year, month, credit_day)
    if not adjust_business_days:
        return nominal, nominal, ""

    reasons: list[str] = []
    eff = nominal
    if nominal.weekday() == 6:
        reasons.append(f"{nominal.strftime('%d %b')} is Sunday")
        eff = nominal + timedelta(days=1)
        for _ in range(15):
            hname = _indian_holiday_name(eff)
            if eff.weekday() >= 5:
                reasons.append(f"{eff.strftime('%d %b')} is {'Saturday' if eff.weekday() == 5 else 'Sunday'}")
                eff += timedelta(days=1)
            elif hname:
                reasons.append(f"{eff.strftime('%d %b')} is {hname}")
                eff += timedelta(days=1)
            else:
                break
    else:
        for _ in range(15):
            hname = _indian_holiday_name(eff)
            if eff.weekday() >= 5:
                reasons.append(f"{eff.strftime('%d %b')} is {'Saturday' if eff.weekday() == 5 else 'Sunday'}")
                eff -= timedelta(days=1)
            elif hname:
                reasons.append(f"{eff.strftime('%d %b')} is {hname}")
                eff -= timedelta(days=1)
            else:
                break

    if eff == nominal:
        return nominal, nominal, ""
    reason_str = f"Adjusted ({', '.join(reasons)} -> {eff.strftime('%d %b')})"
    return nominal, eff, reason_str


def _recurring_income_schedule_window(
    start_d: date,
    credit_day: int,
    hh: int,
    mm: int,
    duration_months: int,
    now_ist: datetime,
    executed_keys: set[str],
    adjust_business_days: bool = False,
) -> tuple[list[tuple[int, str, datetime, str]], tuple[int, str, datetime, str] | None]:
    """
    Compute (due_unexecuted_occurrences, next_upcoming_occurrence) for recurring income,
    applying weekend/holiday rules when adjust_business_days=True.
    Note: checks nominal cycle date against start_d via _autopay_first_ym so an earlier
    adjusted date (e.g. Dec 26 -> Dec 24 when start_date=2026-12-26) is still included.
    """
    fy, fm = _autopay_first_ym(start_d, credit_day)
    max_scan = duration_months if duration_months > 0 else (
        max(1, ((now_ist.year - fy) * 12 + (now_ist.month - fm)) + 4)
    )
    due_list: list[tuple[int, str, datetime, str]] = []
    next_occ: tuple[int, str, datetime, str] | None = None

    for idx in range(max_scan):
        cy, cm = _add_months_ym(fy, fm, idx)
        ckey = f"{cy:04d}-{cm:02d}"
        _, eff_d, adj_reason = _resolve_recurring_income_date(cy, cm, credit_day, adjust_business_days)
        occ_dt = datetime(eff_d.year, eff_d.month, eff_d.day, hh, mm, tzinfo=IST)
        if occ_dt <= now_ist:
            if ckey not in executed_keys:
                due_list.append((idx + 1, ckey, occ_dt, adj_reason))
        else:
            if ckey not in executed_keys and next_occ is None:
                next_occ = (idx + 1, ckey, occ_dt, adj_reason)
                break
    return due_list, next_occ


_ALLOWED_NOTIF_SQL = (
    "(notif_type IN ("
    "'bill_due', 'bill_overdue', 'bill_paid', 'card_due', "
    "'autopay_upcoming', 'autopay_executed', 'autopay_completed', 'autopay_paused', "
    "'rec_income_upcoming', 'rec_income_executed', 'rec_income_completed', "
    "'cc_collection_reminder'"
    ") OR (notif_type = 'credit' AND recurring_income_id IS NOT NULL))"
)


def _cc_collection_milestone(days_until_due: int) -> int | None:
    if 3 <= days_until_due <= 4:
        return 4
    if days_until_due == 2:
        return 2
    if days_until_due == 1:
        return 1
    return None


def _insert_notification(
    conn: sqlite3.Connection,
    *,
    event_key: str,
    notif_type: str,
    severity: str,
    title: str,
    message: str,
    notify_at_ist: str,
    amount: float | None = None,
    wallet_id: int | None = None,
    transaction_id: int | None = None,
    bill_id: int | None = None,
    autopay_id: int | None = None,
    recurring_income_id: int | None = None,
) -> bool:
    if conn.execute("SELECT 1 FROM notifications WHERE event_key = ?", (event_key,)).fetchone():
        return False
    conn.execute(
        """
        INSERT INTO notifications (
            event_key, notif_type, severity, title, message, amount,
            wallet_id, transaction_id, bill_id, autopay_id, recurring_income_id, notify_at_ist, is_read, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
        """,
        (
            event_key,
            notif_type,
            severity,
            title,
            message,
            round2(amount) if amount is not None else None,
            wallet_id,
            transaction_id,
            bill_id,
            autopay_id,
            recurring_income_id,
            notify_at_ist,
            _utc_iso(),
        ),
    )
    return True


def _emit_tx_notification(conn: sqlite3.Connection, tx: dict[str, Any], now_ist: datetime) -> None:
    tx_id = tx["id"]
    amt = float(tx["amount"])
    cat = tx.get("category_name") or "Transaction"
    ts_str = now_ist.strftime("%Y-%m-%d %H:%M")
    d_label = tx["date"]
    atype = tx["action_type"]

    if atype == "expense":
        if tx.get("wallet_id"):
            wrow = conn.execute("SELECT name, wallet_type FROM wallets WHERE id = ?", (tx["wallet_id"],)).fetchone()
            wname = wrow["name"] if wrow else (tx.get("wallet_name") or "Wallet")
            is_cc = wrow and wrow["wallet_type"] == "credit_card"
            kind_lbl = "Credit Card Spend" if is_cc else "Account Debited"
            _insert_notification(
                conn,
                event_key=f"tx_debit:{tx_id}",
                notif_type="debit",
                severity="info",
                title=f"{kind_lbl}: {wname} — ₹{amt:,.2f}",
                message=f"₹{amt:,.2f} debited via {wname} ({cat}) on {d_label}." + (f" Note: {tx['note']}" if tx.get("note") else ""),
                amount=amt,
                wallet_id=tx["wallet_id"],
                transaction_id=tx_id,
                notify_at_ist=ts_str,
            )
        elif tx.get("paid_by_person_id"):
            pname = tx.get("paid_by_person_name") or tx.get("paid_by_label") or "Friend"
            _insert_notification(
                conn,
                event_key=f"tx_liability:{tx_id}",
                notif_type="debit",
                severity="warning",
                title=f"Friend Paid Bill: {pname} — ₹{amt:,.2f}",
                message=f"{pname} paid ₹{amt:,.2f} ({cat}); payable added ₹{tx['my_share']:,.2f} with zero bank debit.",
                amount=tx["my_share"],
                transaction_id=tx_id,
                notify_at_ist=ts_str,
            )
    elif atype == "income":
        wname = tx.get("wallet_name") or "Account"
        _insert_notification(
            conn,
            event_key=f"tx_credit:{tx_id}",
            notif_type="credit",
            severity="success",
            title=f"Account Credited: {wname} +₹{amt:,.2f}",
            message=f"+₹{amt:,.2f} credited to {wname} ({cat}) on {d_label}." + (f" Note: {tx['note']}" if tx.get("note") else ""),
            amount=amt,
            wallet_id=tx.get("wallet_id"),
            transaction_id=tx_id,
            notify_at_ist=ts_str,
        )
    elif atype == "transfer":
        if tx.get("from_type") == "wallet":
            _insert_notification(
                conn,
                event_key=f"tx_debit:{tx_id}",
                notif_type="debit",
                severity="info",
                title=f"Account Debited: {tx.get('from_name', 'Wallet')} — ₹{amt:,.2f}",
                message=f"₹{amt:,.2f} transferred from {tx.get('from_name', 'Wallet')} → {tx.get('to_name', 'Target')} ({cat}) on {d_label}.",
                amount=amt,
                wallet_id=tx.get("from_id"),
                transaction_id=tx_id,
                notify_at_ist=ts_str,
            )
        if tx.get("to_type") == "wallet":
            _insert_notification(
                conn,
                event_key=f"tx_credit:{tx_id}",
                notif_type="credit",
                severity="success",
                title=f"Account Credited: {tx.get('to_name', 'Wallet')} +₹{amt:,.2f}",
                message=f"+₹{amt:,.2f} credited to {tx.get('to_name', 'Wallet')} from {tx.get('from_name', 'Source')} ({cat}) on {d_label}.",
                amount=amt,
                wallet_id=tx.get("to_id"),
                transaction_id=tx_id,
                notify_at_ist=ts_str,
            )
    elif atype == "invest_buy":
        _insert_notification(
            conn,
            event_key=f"tx_debit:{tx_id}",
            notif_type="debit",
            severity="info",
            title=f"Investment Debit: {tx.get('wallet_name', 'Wallet')} — ₹{amt:,.2f}",
            message=f"₹{amt:,.2f} debited for {tx.get('asset_name', 'Asset')} purchase on {d_label}.",
            amount=amt,
            wallet_id=tx.get("wallet_id"),
            transaction_id=tx_id,
            notify_at_ist=ts_str,
        )
    elif atype == "invest_sell":
        _insert_notification(
            conn,
            event_key=f"tx_credit:{tx_id}",
            notif_type="credit",
            severity="success",
            title=f"Investment Credit: {tx.get('wallet_name', 'Wallet')} +₹{amt:,.2f}",
            message=f"+₹{amt:,.2f} credited from {tx.get('asset_name', 'Asset')} redemption on {d_label}.",
            amount=amt,
            wallet_id=tx.get("wallet_id"),
            transaction_id=tx_id,
            notify_at_ist=ts_str,
        )


def _compute_pending_ist_work(conn: sqlite3.Connection, now_ist: datetime) -> bool:
    """Fast read-only check so Vercel Blob stays fast when nothing new is due."""
    # Check active autopays
    ap_rows = conn.execute("SELECT * FROM autopays WHERE status = 'active'").fetchall()
    if ap_rows:
        exec_rows = conn.execute("SELECT autopay_id, cycle_key FROM autopay_executions").fetchall()
        exec_map: dict[int, set[str]] = {}
        for er in exec_rows:
            exec_map.setdefault(er["autopay_id"], set()).add(er["cycle_key"])
        for r in ap_rows:
            sd = date.fromisoformat(r["start_date"])
            hh, mm, _ = _parse_hhmm(r["debit_time"])
            dur = int(r["duration_months"] or 0)
            done_keys = exec_map.get(r["id"], set())
            if dur > 0 and len(done_keys) >= dur:
                return True
            due_list, next_occ = _autopay_schedule_window(sd, int(r["debit_day"]), hh, mm, dur, now_ist, done_keys)
            if due_list:
                return True
            if next_occ is not None:
                _, n_ckey, n_dt = next_occ
                if now_ist >= n_dt - timedelta(hours=24):
                    ev = f"autopay_pre:{r['id']}:{n_ckey}"
                    if not conn.execute("SELECT 1 FROM notifications WHERE event_key = ?", (ev,)).fetchone():
                        return True

    # Check recurring bills morning IST reminders (upcoming <=3d, due, overdue)
    bills_ov = _build_recurring_bills_overview(conn, as_of_date=now_ist.date())
    for b in bills_ov["bills"]:
        if b["status"] == "upcoming" and 0 <= b["days_until_gen"] <= 3:
            if not conn.execute("SELECT 1 FROM notifications WHERE event_key = ?", (f"bill_upcoming:{b['id']}:{b['cycle_key']}",)).fetchone():
                return True
        elif b["status"] == "due":
            if now_ist >= datetime.combine(date.fromisoformat(b["gen_date"]), datetime.min.time(), tzinfo=IST).replace(hour=9):
                if not conn.execute("SELECT 1 FROM notifications WHERE event_key = ?", (f"bill_gen:{b['id']}:{b['cycle_key']}",)).fetchone():
                    return True
            if b["days_until_due"] == 0 and now_ist.hour >= 8:
                if not conn.execute("SELECT 1 FROM notifications WHERE event_key = ?", (f"bill_today:{b['id']}:{b['cycle_key']}",)).fetchone():
                    return True
        elif b["status"] == "overdue":
            due_d = date.fromisoformat(b["due_date"])
            if now_ist >= datetime(due_d.year, due_d.month, due_d.day, 9, 30, tzinfo=IST) + timedelta(days=1):
                if not conn.execute("SELECT 1 FROM notifications WHERE event_key = ?", (f"bill_overdue:{b['id']}:{b['cycle_key']}",)).fetchone():
                    return True

    # Check credit card reminders & 4/2/1-day Friend Collection reminder series
    wbal = _compute_wallet_balances(conn)
    pbal = _compute_people_balances(conn)
    total_receivable = round2(sum(v for v in pbal.values() if v >= 0.01))
    for wr in conn.execute("SELECT * FROM wallets WHERE wallet_type = 'credit_card' AND is_archived = 0").fetchall():
        cc = _compute_credit_card_details(conn, wr, wbal.get(wr["id"], 0.0), as_of_date=now_ist.date())
        if cc["billed_due"] >= 0.01:
            if cc["days_until_due"] < 0:
                ev = f"cc_over:{wr['id']}:{cc['last_bill_date']}"
                if not conn.execute("SELECT 1 FROM notifications WHERE event_key = ?", (ev,)).fetchone():
                    return True
            elif cc["days_until_due"] == 0 and now_ist.hour >= 8:
                ev = f"cc_today:{wr['id']}:{cc['last_bill_date']}"
                if not conn.execute("SELECT 1 FROM notifications WHERE event_key = ?", (ev,)).fetchone():
                    return True
            elif cc["days_until_due"] <= 5 and (now_ist.hour >= 9 or cc["days_until_due"] <= 4):
                ev = f"cc_soon:{wr['id']}:{cc['last_bill_date']}"
                if not conn.execute("SELECT 1 FROM notifications WHERE event_key = ?", (ev,)).fetchone():
                    return True
            if total_receivable >= 0.01:
                milestone = _cc_collection_milestone(int(cc["days_until_due"]))
                if milestone is not None:
                    c_ev = f"cc_collect:{wr['id']}:{cc['last_bill_date']}:d{milestone}"
                    if not conn.execute("SELECT 1 FROM notifications WHERE event_key = ?", (c_ev,)).fetchone():
                        return True

    # Check active recurring incomes
    ri_rows = conn.execute("SELECT * FROM recurring_incomes WHERE status = 'active'").fetchall()
    if ri_rows:
        ri_exec_rows = conn.execute("SELECT recurring_income_id, cycle_key FROM recurring_income_executions").fetchall()
        ri_exec_map: dict[int, set[str]] = {}
        for er in ri_exec_rows:
            ri_exec_map.setdefault(er["recurring_income_id"], set()).add(er["cycle_key"])
        for r in ri_rows:
            sd = date.fromisoformat(r["start_date"])
            hh, mm, _ = _parse_hhmm(r["credit_time"])
            dur = int(r["duration_months"] or 0)
            adj = bool(r["adjust_business_days"] if "adjust_business_days" in r.keys() else (r["income_type"] == "salary"))
            done_keys = ri_exec_map.get(r["id"], set())
            if dur > 0 and len(done_keys) >= dur:
                return True
            due_list, next_occ = _recurring_income_schedule_window(sd, int(r["credit_day"]), hh, mm, dur, now_ist, done_keys, adjust_business_days=adj)
            if due_list:
                return True
            if next_occ is not None:
                _, n_ckey, n_dt, _ = next_occ
                if now_ist >= n_dt - timedelta(hours=24):
                    ev = f"rec_inc_pre:{r['id']}:{n_ckey}"
                    if not conn.execute("SELECT 1 FROM notifications WHERE event_key = ?", (ev,)).fetchone():
                        return True
    return False


def _run_ist_automations_in_conn(conn: sqlite3.Connection, now_ist: datetime) -> int:
    """Execute due Auto-Pays and generate scheduled IST notifications atomically inside conn."""
    changes = 0
    wallets_map = {r["id"]: dict(r) for r in conn.execute("SELECT id, name, wallet_type FROM wallets").fetchall()}
    ap_rows = conn.execute("SELECT * FROM autopays WHERE status = 'active' ORDER BY id ASC").fetchall()
    exec_rows = conn.execute("SELECT autopay_id, cycle_key FROM autopay_executions").fetchall()
    exec_map: dict[int, set[str]] = {}
    for er in exec_rows:
        exec_map.setdefault(er["autopay_id"], set()).add(er["cycle_key"])

    for r in ap_rows:
        aid = r["id"]
        wid = r["wallet_id"]
        if wid not in wallets_map:
            continue
        wname = wallets_map[wid]["name"]
        amt = round2(float(r["amount"]))
        sd = date.fromisoformat(r["start_date"])
        hh, mm, dtime_str = _parse_hhmm(r["debit_time"])
        dur = int(r["duration_months"] or 0)
        done_keys = exec_map.setdefault(aid, set())

        due_list, next_occ = _autopay_schedule_window(sd, int(r["debit_day"]), hh, mm, dur, now_ist, done_keys)
        for cnum, ckey, occ_dt in due_list:
            if dur > 0 and len(done_keys) >= dur:
                break
            occ_date_str = occ_dt.strftime("%Y-%m-%d")
            occ_ts_str = occ_dt.strftime("%Y-%m-%d %H:%M")
            cat = (r["category_name"] or "").strip() or "Bills"
            tx_note = f"Auto-Pay: {r['name']} ({ckey} at {dtime_str} IST)" + (f" • {r['note']}" if r["note"] else "")
            tx = _validate_and_normalize_tx(
                conn,
                {
                    "date": occ_date_str,
                    "action_type": "expense",
                    "paid_by_type": "wallet",
                    "wallet_id": wid,
                    "amount": amt,
                    "category_name": cat,
                    "is_split": False,
                    "note": tx_note,
                },
            )
            now_utc = _utc_iso()
            tx_cur = conn.execute(
                """
                INSERT INTO transactions (
                    date, action_type, amount, my_share, is_split, split_mode, include_me,
                    wallet_id, paid_by_person_id, from_type, from_id, to_type, to_id,
                    category_name, asset_id, quantity, borrow_mode, note, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    tx["date"], tx["action_type"], tx["amount"], tx["my_share"], tx["is_split"],
                    tx["split_mode"], tx["include_me"], tx["wallet_id"], tx["paid_by_person_id"],
                    tx["from_type"], tx["from_id"], tx["to_type"], tx["to_id"],
                    tx["category_name"], tx["asset_id"], tx["quantity"], tx["borrow_mode"],
                    tx["note"], now_utc, now_utc,
                ),
            )
            tx_id = tx_cur.lastrowid
            conn.execute(
                """
                INSERT INTO autopay_executions (
                    autopay_id, cycle_key, cycle_index, scheduled_at_ist, executed_at_ist,
                    amount, wallet_id, transaction_id, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (aid, ckey, cnum, occ_ts_str, now_ist.strftime("%Y-%m-%d %H:%M"), amt, wid, tx_id, now_utc),
            )
            done_keys.add(ckey)
            _insert_notification(
                conn,
                event_key=f"autopay_exec:{aid}:{ckey}",
                notif_type="autopay_executed",
                severity="success",
                title=f"Auto-Pay Debited: {r['name']} (₹{amt:,.2f})",
                message=f"₹{amt:,.2f} auto-debited from {wname} for cycle {ckey} (scheduled {occ_ts_str} IST).",
                amount=amt,
                wallet_id=wid,
                transaction_id=tx_id,
                autopay_id=aid,
                notify_at_ist=occ_ts_str,
            )
            changes += 1

        if dur > 0 and len(done_keys) >= dur:
            conn.execute("UPDATE autopays SET status = 'completed', updated_at = ? WHERE id = ?", (_utc_iso(), aid))
            if _insert_notification(
                conn,
                event_key=f"autopay_done:{aid}",
                notif_type="autopay_completed",
                severity="info",
                title=f"Auto-Pay Completed: {r['name']}",
                message=f"All {dur} scheduled monthly payments for {r['name']} via {wname} have completed.",
                amount=amt,
                wallet_id=wid,
                autopay_id=aid,
                notify_at_ist=now_ist.strftime("%Y-%m-%d %H:%M"),
            ):
                changes += 1
        elif next_occ is not None:
            _, n_ckey, n_dt = next_occ
            if now_ist >= n_dt - timedelta(hours=24):
                pre_dt = n_dt - timedelta(hours=24)
                if _insert_notification(
                    conn,
                    event_key=f"autopay_pre:{aid}:{n_ckey}",
                    notif_type="autopay_upcoming",
                    severity="warning",
                    title=f"Auto-Pay Upcoming: {r['name']} (₹{amt:,.2f})",
                    message=f"₹{amt:,.2f} will auto-debit from {wname} on {n_dt.strftime('%d %b %Y')} at {dtime_str} IST.",
                    amount=amt,
                    wallet_id=wid,
                    autopay_id=aid,
                    notify_at_ist=pre_dt.strftime("%Y-%m-%d %H:%M"),
                ):
                    changes += 1

    # Recurring Monthly Bills morning IST reminders
    bills_ov = _build_recurring_bills_overview(conn, as_of_date=now_ist.date())
    for b in bills_ov["bills"]:
        gen_d = date.fromisoformat(b["gen_date"])
        due_d = date.fromisoformat(b["due_date"])
        if b["status"] == "upcoming" and 0 <= b["days_until_gen"] <= 3:
            if _insert_notification(
                conn,
                event_key=f"bill_upcoming:{b['id']}:{b['cycle_key']}",
                notif_type="bill_due",
                severity="info",
                title=f"Upcoming Bill: {b['name']} (₹{b['amount']:,.2f})",
                message=f"Generates {gen_d.strftime('%d %b')} (in {b['days_until_gen']}d) • Payable by {due_d.strftime('%d %b %Y')}.",
                amount=b["amount"],
                wallet_id=b["default_wallet_id"],
                bill_id=b["id"],
                notify_at_ist=now_ist.strftime("%Y-%m-%d %H:%M"),
            ):
                changes += 1
        elif b["status"] == "due":
            gen_trigger = datetime(gen_d.year, gen_d.month, gen_d.day, 9, 0, tzinfo=IST)
            if now_ist >= gen_trigger:
                if _insert_notification(
                    conn,
                    event_key=f"bill_gen:{b['id']}:{b['cycle_key']}",
                    notif_type="bill_due",
                    severity="info",
                    title=f"Bill Due: {b['name']} (₹{b['amount']:,.2f})",
                    message=f"Generated {gen_d.strftime('%d %b')} • Payable by {due_d.strftime('%d %b %Y')} ({b['days_until_due']}d left).",
                    amount=b["amount"],
                    wallet_id=b["default_wallet_id"],
                    bill_id=b["id"],
                    notify_at_ist=gen_trigger.strftime("%Y-%m-%d %H:%M"),
                ):
                    changes += 1
            if b["days_until_due"] == 0 and now_ist.hour >= 8:
                today_trigger = datetime(due_d.year, due_d.month, due_d.day, 8, 0, tzinfo=IST)
                if _insert_notification(
                    conn,
                    event_key=f"bill_today:{b['id']}:{b['cycle_key']}",
                    notif_type="bill_due",
                    severity="warning",
                    title=f"Due Today: {b['name']} (₹{b['amount']:,.2f})",
                    message=f"Final day to pay {b['name']} ({due_d.strftime('%d %b %Y')} IST).",
                    amount=b["amount"],
                    wallet_id=b["default_wallet_id"],
                    bill_id=b["id"],
                    notify_at_ist=today_trigger.strftime("%Y-%m-%d %H:%M"),
                ):
                    changes += 1
        elif b["status"] == "overdue":
            over_trigger = datetime(due_d.year, due_d.month, due_d.day, 9, 30, tzinfo=IST) + timedelta(days=1)
            if now_ist >= over_trigger:
                if _insert_notification(
                    conn,
                    event_key=f"bill_overdue:{b['id']}:{b['cycle_key']}",
                    notif_type="bill_overdue",
                    severity="danger",
                    title=f"Overdue Bill: {b['name']} (₹{b['amount']:,.2f})",
                    message=f"Was due {due_d.strftime('%d %b %Y')} ({b['days_overdue']} day(s) overdue).",
                    amount=b["amount"],
                    wallet_id=b["default_wallet_id"],
                    bill_id=b["id"],
                    notify_at_ist=over_trigger.strftime("%Y-%m-%d %H:%M"),
                ):
                    changes += 1

    # Recurring Income IST Scheduled Credits (run before shortfall checks so live liquid cash includes due credits)
    ri_rows = conn.execute("SELECT * FROM recurring_incomes WHERE status = 'active' ORDER BY id ASC").fetchall()
    ri_exec_rows = conn.execute("SELECT recurring_income_id, cycle_key FROM recurring_income_executions").fetchall()
    ri_exec_map: dict[int, set[str]] = {}
    for er in ri_exec_rows:
        ri_exec_map.setdefault(er["recurring_income_id"], set()).add(er["cycle_key"])

    income_type_labels = {
        "salary": "Salary",
        "investment_redemption": "Investment Redemption",
        "dividend": "Dividend / Gain",
        "rental": "Rental / Retainer",
        "other": "Recurring Income",
    }
    for r in ri_rows:
        rid = r["id"]
        wid = r["wallet_id"]
        if wid not in wallets_map or wallets_map[wid]["wallet_type"] == "credit_card":
            continue
        wname = wallets_map[wid]["name"]
        amt = round2(float(r["amount"]))
        sd = date.fromisoformat(r["start_date"])
        hh, mm, ctime_str = _parse_hhmm(r["credit_time"])
        dur = int(r["duration_months"] or 0)
        adj = bool(r["adjust_business_days"] if "adjust_business_days" in r.keys() else (r["income_type"] == "salary"))
        done_keys = ri_exec_map.setdefault(rid, set())
        tlabel = income_type_labels.get(r["income_type"], "Recurring Income")

        due_list, next_occ = _recurring_income_schedule_window(sd, int(r["credit_day"]), hh, mm, dur, now_ist, done_keys, adjust_business_days=adj)
        for cnum, ckey, occ_dt, adj_reason in due_list:
            if dur > 0 and len(done_keys) >= dur:
                break
            occ_date_str = occ_dt.strftime("%Y-%m-%d")
            occ_ts_str = occ_dt.strftime("%Y-%m-%d %H:%M")
            cat = (r["category_name"] or "").strip() or tlabel
            adj_tag = f" • {adj_reason}" if adj_reason else ""
            tx_note = f"Recurring Income ({tlabel}): {r['name']} ({ckey} at {ctime_str} IST{adj_tag})" + (f" • {r['note']}" if r["note"] else "")
            tx = _validate_and_normalize_tx(
                conn,
                {
                    "date": occ_date_str,
                    "action_type": "income",
                    "wallet_id": wid,
                    "amount": amt,
                    "category_name": cat,
                    "note": tx_note,
                },
            )
            now_utc = _utc_iso()
            tx_cur = conn.execute(
                """
                INSERT INTO transactions (
                    date, action_type, amount, my_share, is_split, split_mode, include_me,
                    wallet_id, paid_by_person_id, from_type, from_id, to_type, to_id,
                    category_name, asset_id, quantity, borrow_mode, note, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    tx["date"], tx["action_type"], tx["amount"], tx["my_share"], tx["is_split"],
                    tx["split_mode"], tx["include_me"], tx["wallet_id"], tx["paid_by_person_id"],
                    tx["from_type"], tx["from_id"], tx["to_type"], tx["to_id"],
                    tx["category_name"], tx["asset_id"], tx["quantity"], tx["borrow_mode"],
                    tx["note"], now_utc, now_utc,
                ),
            )
            tx_id = tx_cur.lastrowid
            conn.execute(
                """
                INSERT INTO recurring_income_executions (
                    recurring_income_id, cycle_key, cycle_index, scheduled_at_ist, executed_at_ist,
                    amount, wallet_id, transaction_id, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (rid, ckey, cnum, occ_ts_str, now_ist.strftime("%Y-%m-%d %H:%M"), amt, wid, tx_id, now_utc),
            )
            done_keys.add(ckey)
            _insert_notification(
                conn,
                event_key=f"rec_inc_exec:{rid}:{ckey}",
                notif_type="rec_income_executed",
                severity="success",
                title=f"Recurring Income Credited: {r['name']} (+₹{amt:,.2f})",
                message=f"+₹{amt:,.2f} ({tlabel}) credited to {wname} for cycle {ckey} (scheduled {occ_ts_str} IST).",
                amount=amt,
                wallet_id=wid,
                transaction_id=tx_id,
                recurring_income_id=rid,
                notify_at_ist=occ_ts_str,
            )
            changes += 1

        if dur > 0 and len(done_keys) >= dur:
            conn.execute("UPDATE recurring_incomes SET status = 'completed', updated_at = ? WHERE id = ?", (_utc_iso(), rid))
            if _insert_notification(
                conn,
                event_key=f"rec_inc_done:{rid}",
                notif_type="rec_income_completed",
                severity="info",
                title=f"Recurring Income Completed: {r['name']}",
                message=f"All {dur} scheduled monthly credits for {r['name']} into {wname} have completed.",
                amount=amt,
                wallet_id=wid,
                recurring_income_id=rid,
                notify_at_ist=now_ist.strftime("%Y-%m-%d %H:%M"),
            ):
                changes += 1
        elif next_occ is not None:
            _, n_ckey, n_dt, n_reason = next_occ
            if now_ist >= n_dt - timedelta(hours=24):
                pre_dt = n_dt - timedelta(hours=24)
                extra_msg = f" ({n_reason})" if n_reason else ""
                if _insert_notification(
                    conn,
                    event_key=f"rec_inc_pre:{rid}:{n_ckey}",
                    notif_type="rec_income_upcoming",
                    severity="info",
                    title=f"Recurring Income Upcoming: {r['name']} (+₹{amt:,.2f})",
                    message=f"+₹{amt:,.2f} ({tlabel}) scheduled to credit {wname} on {n_dt.strftime('%d %b %Y')} at {ctime_str} IST{extra_msg}.",
                    amount=amt,
                    wallet_id=wid,
                    recurring_income_id=rid,
                    notify_at_ist=pre_dt.strftime("%Y-%m-%d %H:%M"),
                ):
                    changes += 1

    # Credit Card Due Alerts + 4/2/1-Day Friend & Family Collection Series with Shortfall Check
    wbal = _compute_wallet_balances(conn)
    all_wallet_rows = conn.execute("SELECT * FROM wallets ORDER BY sort_order ASC, id ASC").fetchall()
    available_liquid_cash = round2(
        sum(wbal.get(w["id"], 0.0) for w in all_wallet_rows if w["wallet_type"] in ("bank", "cash"))
    )
    active_cc_cards: list[tuple[sqlite3.Row, dict[str, Any]]] = []
    total_cc_billed_due = 0.0
    for wr in all_wallet_rows:
        if wr["wallet_type"] == "credit_card":
            cc = _compute_credit_card_details(conn, wr, wbal.get(wr["id"], 0.0), as_of_date=now_ist.date())
            total_cc_billed_due += cc["billed_due"]
            if not wr["is_archived"]:
                active_cc_cards.append((wr, cc))
    total_cc_billed_due = round2(total_cc_billed_due)
    due_bills_total = round2(bills_ov["summary"]["total_due_now"])
    total_upcoming_dues = round2(total_cc_billed_due + due_bills_total)
    shortfall = round2(max(0.0, total_upcoming_dues - available_liquid_cash))

    pbal = _compute_people_balances(conn)
    people_rows = conn.execute("SELECT id, name FROM people ORDER BY name ASC").fetchall()
    receivables = [
        (p["id"], p["name"], round2(bal))
        for p in people_rows
        for bal in [pbal.get(p["id"], 0.0)]
        if bal >= 0.01
    ]
    receivables.sort(key=lambda x: (-x[2], x[1]))
    total_receivable = round2(sum(x[2] for x in receivables))

    for wr, cc in active_cc_cards:
        if cc["billed_due"] >= 0.01:
            due_d = date.fromisoformat(cc["due_date"])
            if cc["days_until_due"] < 0:
                t_str = (datetime(due_d.year, due_d.month, due_d.day, 9, 30, tzinfo=IST) + timedelta(days=1)).strftime("%Y-%m-%d %H:%M")
                if _insert_notification(
                    conn,
                    event_key=f"cc_over:{wr['id']}:{cc['last_bill_date']}",
                    notif_type="card_due",
                    severity="danger",
                    title=f"Credit Card Overdue: {wr['name']} (₹{cc['billed_due']:,.2f})",
                    message=cc["reminder_text"],
                    amount=cc["billed_due"],
                    wallet_id=wr["id"],
                    notify_at_ist=t_str,
                ):
                    changes += 1
            elif cc["days_until_due"] == 0 and now_ist.hour >= 8:
                if _insert_notification(
                    conn,
                    event_key=f"cc_today:{wr['id']}:{cc['last_bill_date']}",
                    notif_type="card_due",
                    severity="warning",
                    title=f"Card Due Today: {wr['name']} (₹{cc['billed_due']:,.2f})",
                    message=cc["reminder_text"],
                    amount=cc["billed_due"],
                    wallet_id=wr["id"],
                    notify_at_ist=now_ist.strftime("%Y-%m-%d 08:00"),
                ):
                    changes += 1
            elif cc["days_until_due"] <= 5 and (now_ist.hour >= 9 or cc["days_until_due"] <= 4):
                if _insert_notification(
                    conn,
                    event_key=f"cc_soon:{wr['id']}:{cc['last_bill_date']}",
                    notif_type="card_due",
                    severity="warning",
                    title=f"Card Payment Reminder: {wr['name']} (₹{cc['billed_due']:,.2f})",
                    message=cc["reminder_text"],
                    amount=cc["billed_due"],
                    wallet_id=wr["id"],
                    notify_at_ist=now_ist.strftime("%Y-%m-%d 09:00"),
                ):
                    changes += 1

            # Friend & Family Collection Series (4d / 2d / 1d before CC due date)
            if total_receivable >= 0.01:
                milestone = _cc_collection_milestone(int(cc["days_until_due"]))
                if milestone is not None:
                    dleft = int(cc["days_until_due"])
                    day_lbl = "1 day" if dleft == 1 else f"{dleft} days"
                    breakdown = ", ".join(f"{name} ₹{amt:,.2f}" for _, name, amt in receivables[:4])
                    if len(receivables) > 4:
                        breakdown += f" +{len(receivables) - 4} more"
                    msg = f"{day_lbl} left until {wr['name']} due date ({due_d.strftime('%d %b %Y')}). Collect ₹{total_receivable:,.2f} from: {breakdown}."
                    if shortfall >= 0.01:
                        msg += f" Cash Shortfall: ₹{shortfall:,.2f} needed before due date (Liquid Cash ₹{available_liquid_cash:,.2f} vs Dues ₹{total_upcoming_dues:,.2f})."
                    if _insert_notification(
                        conn,
                        event_key=f"cc_collect:{wr['id']}:{cc['last_bill_date']}:d{milestone}",
                        notif_type="cc_collection_reminder",
                        severity="danger" if shortfall >= 0.01 else "warning",
                        title=f"Collect ₹{total_receivable:,.2f} from Friends — {day_lbl} to Card Due ({wr['name']})",
                        message=msg,
                        amount=total_receivable,
                        wallet_id=wr["id"],
                        notify_at_ist=now_ist.strftime("%Y-%m-%d %H:%M"),
                    ):
                        changes += 1

    return changes


def sync_ist_automations(
    as_of_dt: datetime | None = None,
    db_path: str | Path | None = None,
) -> int:
    """Process any due Auto-Pays and scheduled IST notifications if pending."""
    now_ist = (as_of_dt.astimezone(IST) if as_of_dt else _ist_now())
    conn = get_connection(db_path)
    try:
        needs_write = _compute_pending_ist_work(conn, now_ist)
    finally:
        conn.close()
    if not needs_write:
        return 0
    with atomic_tx(db_path) as conn:
        return _run_ist_automations_in_conn(conn, now_ist)


def _build_autopays_overview(
    conn: sqlite3.Connection,
    now_ist: datetime,
) -> dict[str, Any]:
    wallets_map = {r["id"]: r["name"] for r in conn.execute("SELECT id, name FROM wallets").fetchall()}
    ap_rows = conn.execute("SELECT * FROM autopays ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'paused' THEN 1 WHEN 'completed' THEN 2 ELSE 3 END, debit_day ASC, id ASC").fetchall()
    exec_rows = conn.execute(
        """
        SELECT ae.*, ap.name AS autopay_name, w.name AS wallet_name
        FROM autopay_executions ae
        JOIN autopays ap ON ap.id = ae.autopay_id
        LEFT JOIN wallets w ON w.id = ae.wallet_id
        ORDER BY ae.scheduled_at_ist DESC, ae.id DESC
        """
    ).fetchall()

    exec_by_ap: dict[int, list[dict[str, Any]]] = {}
    recent_executions: list[dict[str, Any]] = []
    for er in exec_rows:
        ed = {
            "id": er["id"],
            "autopay_id": er["autopay_id"],
            "autopay_name": er["autopay_name"],
            "cycle_key": er["cycle_key"],
            "cycle_index": int(er["cycle_index"]),
            "scheduled_at_ist": er["scheduled_at_ist"],
            "executed_at_ist": er["executed_at_ist"],
            "amount": round2(float(er["amount"])),
            "wallet_id": er["wallet_id"],
            "wallet_name": er["wallet_name"] or wallets_map.get(er["wallet_id"], ""),
            "transaction_id": er["transaction_id"],
        }
        exec_by_ap.setdefault(er["autopay_id"], []).append(ed)
        recent_executions.append(ed)

    autopays: list[dict[str, Any]] = []
    for r in ap_rows:
        aid = r["id"]
        amt = round2(float(r["amount"]))
        sd = date.fromisoformat(r["start_date"])
        hh, mm, dtime_str = _parse_hhmm(r["debit_time"])
        dur = int(r["duration_months"] or 0)
        done_list = exec_by_ap.get(aid, [])
        done_keys = {e["cycle_key"] for e in done_list}
        _, next_occ = _autopay_schedule_window(sd, int(r["debit_day"]), hh, mm, dur, now_ist, done_keys)
        next_debit_at = next_occ[2].strftime("%Y-%m-%d %H:%M") if (r["status"] == "active" and next_occ) else ""
        next_debit_label = next_occ[2].strftime("%d %b %Y, %H:%M IST") if (r["status"] == "active" and next_occ) else ""

        end_date_preview = ""
        if dur > 0:
            fy, fm = _autopay_first_ym(sd, int(r["debit_day"]))
            ly, lm = _add_months_ym(fy, fm, dur - 1)
            end_date_preview = _bill_date_for_month(ly, lm, int(r["debit_day"])).strftime("%Y-%m-%d")

        autopays.append(
            {
                "id": aid,
                "name": r["name"],
                "amount": amt,
                "start_date": r["start_date"],
                "debit_day": int(r["debit_day"]),
                "debit_time": dtime_str,
                "duration_months": dur,
                "wallet_id": r["wallet_id"],
                "wallet_name": wallets_map.get(r["wallet_id"], ""),
                "category_name": r["category_name"] or "Bills",
                "note": r["note"] or "",
                "status": r["status"],
                "executed_count": len(done_list),
                "remaining_count": max(0, dur - len(done_list)) if dur > 0 else None,
                "next_debit_at_ist": next_debit_at,
                "next_debit_label": next_debit_label,
                "end_date_preview": end_date_preview,
                "created_at": r["created_at"],
                "updated_at": r["updated_at"],
            }
        )

    active_list = [a for a in autopays if a["status"] == "active"]
    paused_list = [a for a in autopays if a["status"] == "paused"]
    cancelled_list = [a for a in autopays if a["status"] == "cancelled"]
    completed_list = [a for a in autopays if a["status"] == "completed"]
    summary = {
        "now_ist": now_ist.strftime("%Y-%m-%d %H:%M IST"),
        "active_count": len(active_list),
        "paused_count": len(paused_list),
        "cancelled_count": len(cancelled_list),
        "completed_count": len(completed_list),
        "monthly_autopay_total": round2(sum(a["amount"] for a in active_list)),
    }
    return {
        "summary": summary,
        "autopays": autopays,
        "recent_executions": recent_executions[:100],
    }


def get_autopays_overview(
    as_of_dt: datetime | None = None,
    db_path: str | Path | None = None,
) -> dict[str, Any]:
    now_ist = (as_of_dt.astimezone(IST) if as_of_dt else _ist_now())
    sync_ist_automations(as_of_dt=now_ist, db_path=db_path)
    conn = get_connection(db_path)
    try:
        return _build_autopays_overview(conn, now_ist)
    finally:
        conn.close()


def create_autopay(
    name: str,
    amount: float,
    start_date: str,
    debit_day: int,
    debit_time: str = "09:00",
    duration_months: int = 0,
    wallet_id: int = 0,
    category_name: str = "Bills",
    note: str = "",
    as_of_dt: datetime | None = None,
    db_path: str | Path | None = None,
) -> dict[str, Any]:
    clean_name = (name or "").strip()
    if not clean_name:
        raise ValueError("Auto-Pay name is required")
    amt = round2(float(amount))
    if amt <= 0:
        raise ValueError("Auto-Pay amount must be greater than 0")
    sdate_str = (start_date or _today_str()).strip()
    try:
        date.fromisoformat(sdate_str)
    except ValueError as exc:
        raise ValueError("Start date must be YYYY-MM-DD") from exc
    d_day = int(debit_day)
    if not (1 <= d_day <= 31):
        raise ValueError("Recurrence day of month must be between 1 and 31")
    _, _, dtime_str = _parse_hhmm(debit_time)
    dur = int(duration_months or 0)
    if dur < 0:
        raise ValueError("Duration cannot be negative (use 0 for Ongoing)")
    wid = int(wallet_id or 0)
    cat = (category_name or "").strip() or "Bills"
    now_ist = (as_of_dt.astimezone(IST) if as_of_dt else _ist_now())

    with atomic_tx(db_path) as conn:
        if not conn.execute("SELECT 1 FROM wallets WHERE id = ?", (wid,)).fetchone():
            raise ValueError("Valid bank / wallet account is required for Auto-Pay")
        now_utc = _utc_iso()
        cur = conn.execute(
            """
            INSERT INTO autopays (
                name, amount, start_date, debit_day, debit_time, duration_months,
                wallet_id, category_name, note, status, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
            """,
            (clean_name, amt, sdate_str, d_day, dtime_str, dur, wid, cat, (note or "").strip(), now_utc, now_utc),
        )
        aid = cur.lastrowid
        _run_ist_automations_in_conn(conn, now_ist)
        ov = _build_autopays_overview(conn, now_ist)
        return next(a for a in ov["autopays"] if a["id"] == aid)


def update_autopay(
    autopay_id: int,
    name: str | None = None,
    amount: float | None = None,
    start_date: str | None = None,
    debit_day: int | None = None,
    debit_time: str | None = None,
    duration_months: int | None = None,
    wallet_id: int | None = None,
    category_name: str | None = None,
    note: str | None = None,
    status: str | None = None,
    as_of_dt: datetime | None = None,
    db_path: str | Path | None = None,
) -> dict[str, Any]:
    now_ist = (as_of_dt.astimezone(IST) if as_of_dt else _ist_now())
    with atomic_tx(db_path) as conn:
        row = conn.execute("SELECT * FROM autopays WHERE id = ?", (autopay_id,)).fetchone()
        if not row:
            raise ValueError("Auto-Pay mandate not found")

        new_name = name.strip() if name is not None else row["name"]
        if not new_name:
            raise ValueError("Auto-Pay name cannot be empty")
        new_amt = round2(float(amount)) if amount is not None else round2(float(row["amount"]))
        if new_amt <= 0:
            raise ValueError("Auto-Pay amount must be greater than 0")
        new_start = start_date.strip() if start_date is not None else row["start_date"]
        try:
            date.fromisoformat(new_start)
        except ValueError as exc:
            raise ValueError("Start date must be YYYY-MM-DD") from exc
        new_day = int(debit_day) if debit_day is not None else int(row["debit_day"])
        if not (1 <= new_day <= 31):
            raise ValueError("Recurrence day of month must be between 1 and 31")
        _, _, new_time = _parse_hhmm(debit_time if debit_time is not None else row["debit_time"])
        new_dur = int(duration_months) if duration_months is not None else int(row["duration_months"])
        if new_dur < 0:
            raise ValueError("Duration cannot be negative")
        new_wid = int(wallet_id) if wallet_id is not None else int(row["wallet_id"])
        if not conn.execute("SELECT 1 FROM wallets WHERE id = ?", (new_wid,)).fetchone():
            raise ValueError("Valid bank / wallet account is required")
        new_cat = (category_name.strip() or "Bills") if category_name is not None else (row["category_name"] or "Bills")
        new_note = note.strip() if note is not None else (row["note"] or "")

        new_status = status if status is not None else row["status"]
        if new_status not in ("active", "paused", "cancelled", "completed"):
            raise ValueError("Invalid Auto-Pay status")
        if row["status"] == "cancelled" and new_status == "active" and status == "active":
            pass  # allow explicit re-activation if user ever edits/resumes

        conn.execute(
            """
            UPDATE autopays
            SET name = ?, amount = ?, start_date = ?, debit_day = ?, debit_time = ?,
                duration_months = ?, wallet_id = ?, category_name = ?, note = ?, status = ?, updated_at = ?
            WHERE id = ?
            """,
            (new_name, new_amt, new_start, new_day, new_time, new_dur, new_wid, new_cat, new_note, new_status, _utc_iso(), autopay_id),
        )
        if status in ("paused", "cancelled") and status != row["status"]:
            _insert_notification(
                conn,
                event_key=f"autopay_status:{autopay_id}:{new_status}:{_utc_iso()}",
                notif_type="autopay_paused",
                severity="info",
                title=f"Auto-Pay {new_status.title()}: {new_name}",
                message=f"Auto-Pay '{new_name}' (₹{new_amt:,.2f}) was marked {new_status}.",
                amount=new_amt,
                wallet_id=new_wid,
                autopay_id=autopay_id,
                notify_at_ist=now_ist.strftime("%Y-%m-%d %H:%M"),
            )
        if new_status == "active":
            _run_ist_automations_in_conn(conn, now_ist)
        ov = _build_autopays_overview(conn, now_ist)
        return next(a for a in ov["autopays"] if a["id"] == autopay_id)


def delete_autopay(autopay_id: int, db_path: str | Path | None = None) -> None:
    with atomic_tx(db_path) as conn:
        if not conn.execute("SELECT 1 FROM autopays WHERE id = ?", (autopay_id,)).fetchone():
            raise ValueError("Auto-Pay mandate not found")
        conn.execute("DELETE FROM autopays WHERE id = ?", (autopay_id,))


_VALID_INCOME_TYPES = ("salary", "investment_redemption", "dividend", "rental", "other")


def _build_recurring_incomes_overview(
    conn: sqlite3.Connection,
    now_ist: datetime,
) -> dict[str, Any]:
    wallets_map = {r["id"]: r["name"] for r in conn.execute("SELECT id, name FROM wallets").fetchall()}
    ri_rows = conn.execute(
        "SELECT * FROM recurring_incomes ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'paused' THEN 1 WHEN 'completed' THEN 2 ELSE 3 END, credit_day ASC, id ASC"
    ).fetchall()
    exec_rows = conn.execute(
        """
        SELECT rie.*, ri.name AS income_name, ri.income_type, w.name AS wallet_name
        FROM recurring_income_executions rie
        JOIN recurring_incomes ri ON ri.id = rie.recurring_income_id
        LEFT JOIN wallets w ON w.id = rie.wallet_id
        ORDER BY rie.scheduled_at_ist DESC, rie.id DESC
        """
    ).fetchall()

    exec_by_ri: dict[int, list[dict[str, Any]]] = {}
    recent_executions: list[dict[str, Any]] = []
    for er in exec_rows:
        ed = {
            "id": er["id"],
            "recurring_income_id": er["recurring_income_id"],
            "income_name": er["income_name"],
            "income_type": er["income_type"],
            "cycle_key": er["cycle_key"],
            "cycle_index": int(er["cycle_index"]),
            "scheduled_at_ist": er["scheduled_at_ist"],
            "executed_at_ist": er["executed_at_ist"],
            "amount": round2(float(er["amount"])),
            "wallet_id": er["wallet_id"],
            "wallet_name": er["wallet_name"] or wallets_map.get(er["wallet_id"], ""),
            "transaction_id": er["transaction_id"],
        }
        exec_by_ri.setdefault(er["recurring_income_id"], []).append(ed)
        recent_executions.append(ed)

    incomes: list[dict[str, Any]] = []
    for r in ri_rows:
        rid = r["id"]
        amt = round2(float(r["amount"]))
        sd = date.fromisoformat(r["start_date"])
        hh, mm, ctime_str = _parse_hhmm(r["credit_time"])
        dur = int(r["duration_months"] or 0)
        adj = bool(r["adjust_business_days"] if "adjust_business_days" in r.keys() else (r["income_type"] == "salary"))
        done_list = exec_by_ri.get(rid, [])
        done_keys = {e["cycle_key"] for e in done_list}
        _, next_occ = _recurring_income_schedule_window(sd, int(r["credit_day"]), hh, mm, dur, now_ist, done_keys, adjust_business_days=adj)
        next_credit_at = next_occ[2].strftime("%Y-%m-%d %H:%M") if (r["status"] == "active" and next_occ) else ""
        next_credit_label = next_occ[2].strftime("%d %b %Y, %H:%M IST") if (r["status"] == "active" and next_occ) else ""
        next_adj_reason = next_occ[3] if (r["status"] == "active" and next_occ) else ""

        end_date_preview = ""
        if dur > 0:
            fy, fm = _autopay_first_ym(sd, int(r["credit_day"]))
            ly, lm = _add_months_ym(fy, fm, dur - 1)
            _, end_d, _ = _resolve_recurring_income_date(ly, lm, int(r["credit_day"]), adj)
            end_date_preview = end_d.strftime("%Y-%m-%d")

        incomes.append(
            {
                "id": rid,
                "name": r["name"],
                "income_type": r["income_type"],
                "amount": amt,
                "start_date": r["start_date"],
                "credit_day": int(r["credit_day"]),
                "credit_time": ctime_str,
                "duration_months": dur,
                "adjust_business_days": adj,
                "wallet_id": r["wallet_id"],
                "wallet_name": wallets_map.get(r["wallet_id"], ""),
                "category_name": r["category_name"] or "Salary",
                "note": r["note"] or "",
                "status": r["status"],
                "executed_count": len(done_list),
                "remaining_count": max(0, dur - len(done_list)) if dur > 0 else None,
                "next_credit_at_ist": next_credit_at,
                "next_credit_label": next_credit_label,
                "next_adjustment_reason": next_adj_reason,
                "end_date_preview": end_date_preview,
                "created_at": r["created_at"],
                "updated_at": r["updated_at"],
            }
        )

    active_list = [x for x in incomes if x["status"] == "active"]
    paused_list = [x for x in incomes if x["status"] == "paused"]
    cancelled_list = [x for x in incomes if x["status"] == "cancelled"]
    completed_list = [x for x in incomes if x["status"] == "completed"]
    summary = {
        "now_ist": now_ist.strftime("%Y-%m-%d %H:%M IST"),
        "active_count": len(active_list),
        "paused_count": len(paused_list),
        "cancelled_count": len(cancelled_list),
        "completed_count": len(completed_list),
        "monthly_recurring_income_total": round2(sum(x["amount"] for x in active_list)),
    }
    return {
        "summary": summary,
        "recurring_incomes": incomes,
        "recent_executions": recent_executions[:100],
    }


def get_recurring_incomes_overview(
    as_of_dt: datetime | None = None,
    db_path: str | Path | None = None,
) -> dict[str, Any]:
    now_ist = (as_of_dt.astimezone(IST) if as_of_dt else _ist_now())
    sync_ist_automations(as_of_dt=now_ist, db_path=db_path)
    conn = get_connection(db_path)
    try:
        return _build_recurring_incomes_overview(conn, now_ist)
    finally:
        conn.close()


def create_recurring_income(
    name: str,
    amount: float,
    start_date: str,
    credit_day: int,
    credit_time: str = "09:00",
    duration_months: int = 0,
    wallet_id: int = 0,
    income_type: str = "salary",
    category_name: str = "Salary",
    note: str = "",
    adjust_business_days: bool | None = None,
    as_of_dt: datetime | None = None,
    db_path: str | Path | None = None,
) -> dict[str, Any]:
    clean_name = (name or "").strip()
    if not clean_name:
        raise ValueError("Recurring income name is required")
    itype = (income_type or "salary").strip()
    if itype not in _VALID_INCOME_TYPES:
        raise ValueError("Invalid income_type")
    amt = round2(float(amount))
    if amt <= 0:
        raise ValueError("Amount must be greater than 0")
    sdate_str = (start_date or _today_str()).strip()
    try:
        date.fromisoformat(sdate_str)
    except ValueError as exc:
        raise ValueError("Start date must be YYYY-MM-DD") from exc
    c_day = int(credit_day)
    if not (1 <= c_day <= 31):
        raise ValueError("Recurrence day of month must be between 1 and 31")
    _, _, ctime_str = _parse_hhmm(credit_time)
    dur = int(duration_months or 0)
    if dur < 0:
        raise ValueError("Duration cannot be negative (use 0 for Ongoing)")
    wid = int(wallet_id or 0)
    cat = (category_name or "").strip() or ("Dividend / Gain" if itype in ("investment_redemption", "dividend") else "Salary")
    adj_flag = (itype == "salary") if adjust_business_days is None else bool(adjust_business_days)
    now_ist = (as_of_dt.astimezone(IST) if as_of_dt else _ist_now())

    with atomic_tx(db_path) as conn:
        wrow = conn.execute("SELECT id, wallet_type FROM wallets WHERE id = ?", (wid,)).fetchone()
        if not wrow or wrow["wallet_type"] == "credit_card":
            raise ValueError("Valid Bank or Cash wallet is required for Recurring Income")
        now_utc = _utc_iso()
        cur = conn.execute(
            """
            INSERT INTO recurring_incomes (
                name, income_type, amount, start_date, credit_day, credit_time, duration_months,
                adjust_business_days, wallet_id, category_name, note, status, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
            """,
            (clean_name, itype, amt, sdate_str, c_day, ctime_str, dur, 1 if adj_flag else 0, wid, cat, (note or "").strip(), now_utc, now_utc),
        )
        rid = cur.lastrowid
        _run_ist_automations_in_conn(conn, now_ist)
        ov = _build_recurring_incomes_overview(conn, now_ist)
        return next(x for x in ov["recurring_incomes"] if x["id"] == rid)


def update_recurring_income(
    recurring_income_id: int,
    name: str | None = None,
    income_type: str | None = None,
    amount: float | None = None,
    start_date: str | None = None,
    credit_day: int | None = None,
    credit_time: str | None = None,
    duration_months: int | None = None,
    wallet_id: int | None = None,
    category_name: str | None = None,
    note: str | None = None,
    status: str | None = None,
    adjust_business_days: bool | None = None,
    as_of_dt: datetime | None = None,
    db_path: str | Path | None = None,
) -> dict[str, Any]:
    now_ist = (as_of_dt.astimezone(IST) if as_of_dt else _ist_now())
    with atomic_tx(db_path) as conn:
        row = conn.execute("SELECT * FROM recurring_incomes WHERE id = ?", (recurring_income_id,)).fetchone()
        if not row:
            raise ValueError("Recurring income schedule not found")

        new_name = name.strip() if name is not None else row["name"]
        if not new_name:
            raise ValueError("Recurring income name cannot be empty")
        new_itype = income_type.strip() if income_type is not None else row["income_type"]
        if new_itype not in _VALID_INCOME_TYPES:
            raise ValueError("Invalid income_type")
        new_amt = round2(float(amount)) if amount is not None else round2(float(row["amount"]))
        if new_amt <= 0:
            raise ValueError("Amount must be greater than 0")
        new_start = start_date.strip() if start_date is not None else row["start_date"]
        try:
            date.fromisoformat(new_start)
        except ValueError as exc:
            raise ValueError("Start date must be YYYY-MM-DD") from exc
        new_day = int(credit_day) if credit_day is not None else int(row["credit_day"])
        if not (1 <= new_day <= 31):
            raise ValueError("Recurrence day of month must be between 1 and 31")
        _, _, new_time = _parse_hhmm(credit_time if credit_time is not None else row["credit_time"])
        new_dur = int(duration_months) if duration_months is not None else int(row["duration_months"])
        if new_dur < 0:
            raise ValueError("Duration cannot be negative")
        new_wid = int(wallet_id) if wallet_id is not None else int(row["wallet_id"])
        wrow = conn.execute("SELECT id, wallet_type FROM wallets WHERE id = ?", (new_wid,)).fetchone()
        if not wrow or wrow["wallet_type"] == "credit_card":
            raise ValueError("Valid Bank or Cash wallet is required")
        new_cat = (category_name.strip() or "Salary") if category_name is not None else (row["category_name"] or "Salary")
        new_note = note.strip() if note is not None else (row["note"] or "")
        new_status = status if status is not None else row["status"]
        if new_status not in ("active", "paused", "cancelled", "completed"):
            raise ValueError("Invalid status")
        cur_adj = bool(row["adjust_business_days"]) if "adjust_business_days" in row.keys() else (new_itype == "salary")
        new_adj = bool(adjust_business_days) if adjust_business_days is not None else cur_adj

        conn.execute(
            """
            UPDATE recurring_incomes
            SET name = ?, income_type = ?, amount = ?, start_date = ?, credit_day = ?, credit_time = ?,
                duration_months = ?, adjust_business_days = ?, wallet_id = ?, category_name = ?, note = ?, status = ?, updated_at = ?
            WHERE id = ?
            """,
            (new_name, new_itype, new_amt, new_start, new_day, new_time, new_dur, 1 if new_adj else 0, new_wid, new_cat, new_note, new_status, _utc_iso(), recurring_income_id),
        )
        if status in ("paused", "cancelled") and status != row["status"]:
            _insert_notification(
                conn,
                event_key=f"rec_inc_status:{recurring_income_id}:{new_status}:{_utc_iso()}",
                notif_type="credit",
                severity="info",
                title=f"Recurring Income {new_status.title()}: {new_name}",
                message=f"Recurring income '{new_name}' (+₹{new_amt:,.2f}) was marked {new_status}.",
                amount=new_amt,
                wallet_id=new_wid,
                recurring_income_id=recurring_income_id,
                notify_at_ist=now_ist.strftime("%Y-%m-%d %H:%M"),
            )
        if new_status == "active":
            _run_ist_automations_in_conn(conn, now_ist)
        ov = _build_recurring_incomes_overview(conn, now_ist)
        return next(x for x in ov["recurring_incomes"] if x["id"] == recurring_income_id)


def delete_recurring_income(recurring_income_id: int, db_path: str | Path | None = None) -> None:
    with atomic_tx(db_path) as conn:
        if not conn.execute("SELECT 1 FROM recurring_incomes WHERE id = ?", (recurring_income_id,)).fetchone():
            raise ValueError("Recurring income schedule not found")
        conn.execute("DELETE FROM recurring_incomes WHERE id = ?", (recurring_income_id,))


def get_notifications(
    as_of_dt: datetime | None = None,
    limit: int = 200,
    db_path: str | Path | None = None,
) -> dict[str, Any]:
    now_ist = (as_of_dt.astimezone(IST) if as_of_dt else _ist_now())
    sync_ist_automations(as_of_dt=now_ist, db_path=db_path)
    conn = get_connection(db_path)
    try:
        rows = conn.execute(
            f"""
            SELECT * FROM notifications
            WHERE is_read < 2 AND {_ALLOWED_NOTIF_SQL}
            ORDER BY notify_at_ist DESC, id DESC
            LIMIT ?
            """,
            (limit,),
        ).fetchall()
        items = [
            {
                "id": r["id"],
                "notif_type": r["notif_type"],
                "severity": r["severity"],
                "title": r["title"],
                "message": r["message"],
                "amount": round2(float(r["amount"])) if r["amount"] is not None else None,
                "wallet_id": r["wallet_id"],
                "transaction_id": r["transaction_id"],
                "bill_id": r["bill_id"],
                "autopay_id": r["autopay_id"],
                "recurring_income_id": r["recurring_income_id"] if "recurring_income_id" in r.keys() else None,
                "notify_at_ist": r["notify_at_ist"],
                "is_read": bool(r["is_read"]),
                "created_at": r["created_at"],
            }
            for r in rows
        ]
        unread_count = conn.execute(
            f"SELECT COUNT(*) FROM notifications WHERE is_read = 0 AND {_ALLOWED_NOTIF_SQL}"
        ).fetchone()[0]
        return {
            "now_ist": now_ist.strftime("%Y-%m-%d %H:%M IST"),
            "unread_count": int(unread_count),
            "notifications": items,
        }
    finally:
        conn.close()


def mark_notifications_read(
    notification_id: int | None = None,
    mark_all: bool = False,
    db_path: str | Path | None = None,
) -> None:
    with atomic_tx(db_path) as conn:
        if mark_all:
            conn.execute(f"UPDATE notifications SET is_read = 1 WHERE is_read = 0 AND {_ALLOWED_NOTIF_SQL}")
        elif notification_id is not None:
            conn.execute("UPDATE notifications SET is_read = 1 WHERE id = ?", (int(notification_id),))


def clear_read_notifications(db_path: str | Path | None = None) -> int:
    with atomic_tx(db_path) as conn:
        # Soft-dismiss (is_read = 2) so cleared event_keys do not re-trigger in the same billing cycle
        cur = conn.execute(f"UPDATE notifications SET is_read = 2 WHERE is_read = 1 AND {_ALLOWED_NOTIF_SQL}")
        return cur.rowcount or 0


# ---------------------------------------------------------------------------
# Backup & Restore
# ---------------------------------------------------------------------------

def _export_pg_to_sqlite(pg_conn: Any, dest_path: Path) -> None:
    if dest_path.exists():
        dest_path.unlink()
    init_db(dest_path)
    dst = get_connection(dest_path)
    try:
        dst.execute("BEGIN IMMEDIATE")
        for tbl in (
            "notifications",
            "recurring_income_executions",
            "recurring_incomes",
            "autopay_executions",
            "autopays",
            "recurring_bill_payments",
            "recurring_bills",
            "reserve_entries",
            "reserves",
            "transaction_splits",
            "transactions",
            "split_group_members",
            "split_groups",
            "assets",
            "categories",
            "people",
            "wallets",
            "app_settings",
        ):
            dst.execute(f"DELETE FROM {tbl}")
        copy_order = (
            "app_settings",
            "wallets",
            "people",
            "split_groups",
            "split_group_members",
            "categories",
            "assets",
            "transactions",
            "transaction_splits",
            "reserves",
            "reserve_entries",
            "recurring_bills",
            "recurring_bill_payments",
            "autopays",
            "autopay_executions",
            "recurring_incomes",
            "recurring_income_executions",
            "notifications",
        )
        for tbl in copy_order:
            rows = pg_conn.execute(f"SELECT * FROM {tbl}").fetchall()
            if not rows:
                continue
            cols = list(rows[0].keys())
            ph = ", ".join("?" for _ in cols)
            col_sql = ", ".join(cols)
            for r in rows:
                dst.execute(
                    f"INSERT INTO {tbl} ({col_sql}) VALUES ({ph})",
                    tuple(r[c] for c in cols),
                )
        dst.execute("COMMIT")
    except Exception:
        if dst.in_transaction:
            dst.execute("ROLLBACK")
        raise
    finally:
        dst.close()


def _import_sqlite_to_pg(sqlite_conn: sqlite3.Connection, pg_conn: Any) -> None:
    pg_tables_set = {
        r["table_name"]
        for r in pg_conn.execute(
            "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'"
        ).fetchall()
    }
    sqlite_tables_set = {
        r[0]
        for r in sqlite_conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
    }
    delete_order = (
        "notifications",
        "recurring_income_executions",
        "recurring_incomes",
        "autopay_executions",
        "autopays",
        "recurring_bill_payments",
        "recurring_bills",
        "reserve_entries",
        "reserves",
        "transaction_splits",
        "transactions",
        "split_group_members",
        "split_groups",
        "assets",
        "categories",
        "people",
        "wallets",
        "app_settings",
    )
    for tbl in delete_order:
        if tbl in pg_tables_set:
            pg_conn.execute(f"DELETE FROM {tbl}")

    copy_order = (
        "app_settings",
        "wallets",
        "people",
        "split_groups",
        "split_group_members",
        "categories",
        "assets",
        "transactions",
        "transaction_splits",
        "reserves",
        "reserve_entries",
        "recurring_bills",
        "recurring_bill_payments",
        "autopays",
        "autopay_executions",
        "recurring_incomes",
        "recurring_income_executions",
        "notifications",
    )
    for tbl in copy_order:
        if tbl not in sqlite_tables_set or tbl not in pg_tables_set:
            continue
        rows = sqlite_conn.execute(f"SELECT * FROM {tbl}").fetchall()
        if not rows:
            continue
        cols = list(rows[0].keys())
        ph = ", ".join("%s" for _ in cols)
        col_sql = ", ".join(cols)
        sql_ins = f"INSERT INTO {tbl} ({col_sql}) VALUES ({ph})"
        for r in rows:
            cur = pg_conn._conn.cursor()
            try:
                cur.execute(sql_ins, tuple(r[c] for c in cols))
            finally:
                cur.close()

    for tbl in _TABLES_WITH_ID:
        if tbl in pg_tables_set:
            pg_conn.execute(
                f"SELECT setval(pg_get_serial_sequence('{tbl}', 'id'), COALESCE((SELECT MAX(id) FROM {tbl}), 1), (SELECT MAX(id) FROM {tbl}) IS NOT NULL)"
            )


def backup_database_to_temp(dest_path: Path, db_path: str | Path | None = None) -> Path:
    """Create a consistent SQLite backup file at dest_path (works for both SQLite and PostgreSQL)."""
    src_conn = get_connection(db_path)
    try:
        if getattr(src_conn, "is_postgres", False):
            _export_pg_to_sqlite(src_conn, dest_path)
            return dest_path
        dst_conn = sqlite3.connect(str(dest_path))
        try:
            src_conn.backup(dst_conn)
        finally:
            dst_conn.close()
        return dest_path
    finally:
        src_conn.close()


def restore_database_from_file(uploaded_path: Path, db_path: str | Path | None = None) -> None:
    """Validate an uploaded SQLite backup and atomically replace the active database (SQLite or PostgreSQL)."""
    check_conn = sqlite3.connect(str(uploaded_path))
    check_conn.row_factory = sqlite3.Row
    try:
        integrity = check_conn.execute("PRAGMA integrity_check").fetchone()
        if not integrity or integrity[0] != "ok":
            raise ValueError("Uploaded file failed SQLite integrity check")
        tables = {
            r[0]
            for r in check_conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table'"
            ).fetchall()
        }
        required = {"app_settings", "wallets", "people", "transactions", "transaction_splits", "assets"}
        if not required.issubset(tables):
            raise ValueError("Uploaded file is not a valid personal finance backup")

        if _active_pg_url(db_path):
            init_db(db_path)
            with atomic_tx(db_path) as pg_conn:
                _import_sqlite_to_pg(check_conn, pg_conn)
            return
    finally:
        check_conn.close()

    target = get_db_path(db_path)
    blob_mode = bool(_active_blob_token(db_path))
    if not blob_mode:
        src = sqlite3.connect(str(uploaded_path))
        dst = sqlite3.connect(str(target))
        try:
            src.backup(dst)
        finally:
            dst.close()
            src.close()
        init_db(db_path)
        return

    with _BLOB_LOCK:
        _push_sync_suppress()
        try:
            src = sqlite3.connect(str(uploaded_path))
            dst = sqlite3.connect(str(target))
            try:
                src.backup(dst)
            finally:
                dst.close()
                src.close()
            init_db(db_path)
        finally:
            _pop_sync_suppress()
        _blob_push(target)
