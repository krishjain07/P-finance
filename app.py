"""
FastAPI backend for Personal Finance Tracker.
Serves REST APIs and static SPA files on 0.0.0.0:8000.
"""

from __future__ import annotations

import os
import tempfile
from contextlib import asynccontextmanager
from datetime import date, datetime
from pathlib import Path
from typing import Any

import uvicorn
from fastapi import Depends, FastAPI, File, HTTPException, Query, Request, Response, UploadFile, status
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

import database as db
import excel_export

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
SESSION_COOKIE_NAME = "pf_session"


_INITIALIZED_DB_PATHS: set[str] = set()


def _ensure_db_ready() -> None:
    key = db.get_storage_key()
    is_pg = key.startswith("pg:")
    if key not in _INITIALIZED_DB_PATHS or (not is_pg and not db.get_db_path().exists()):
        db.init_db()
        _INITIALIZED_DB_PATHS.add(key)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    _ensure_db_ready()
    yield


app = FastAPI(title="Personal Finance Tracker", version="1.0.0", lifespan=lifespan)

if STATIC_DIR.exists():
    app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


@app.middleware("http")
async def _no_cache_static(request: Request, call_next):
    path = request.url.path
    if not path.startswith("/static/") and path not in ("/favicon.ico", "/favicon.png"):
        _ensure_db_ready()
        sync_fresh = request.headers.get("x-sync-fresh") == "1" or request.method not in ("GET", "HEAD")
        db.sync_blob_for_request(force_head=sync_fresh)
    response = await call_next(request)
    if path == "/" or path.startswith("/static/") or path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
    return response


# ---------------------------------------------------------------------------
# Auth Helpers & Dependencies
# ---------------------------------------------------------------------------

def _extract_token(request: Request) -> str | None:
    cookie_token = request.cookies.get(SESSION_COOKIE_NAME)
    if cookie_token:
        return cookie_token
    auth_header = request.headers.get("Authorization", "")
    if auth_header.startswith("Bearer "):
        return auth_header[7:].strip()
    return None


def require_auth(request: Request) -> None:
    settings = db.get_settings()
    if settings.get("lock_enabled", "1") != "1":
        return
    token = _extract_token(request)
    if not db.validate_session(token):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required",
        )


# ---------------------------------------------------------------------------
# Request Models
# ---------------------------------------------------------------------------

class LoginPayload(BaseModel):
    user_id: str
    password: str
    remember: bool = False


class ChangePasswordPayload(BaseModel):
    current_password: str
    new_user_id: str | None = None
    new_password: str | None = None


class PreferencesPayload(BaseModel):
    theme: str | None = None
    privacy_blur: bool | None = None
    lock_enabled: bool | None = None


class SplitItemPayload(BaseModel):
    person_id: int
    share_amount: float = 0.0


class TransactionPayload(BaseModel):
    date: str | None = None
    action_type: str
    amount: float
    my_share: float = 0.0
    is_split: bool = False
    split_mode: str = "none"
    include_me: bool = True
    paid_by_type: str | None = None
    wallet_id: int | None = None
    paid_by_person_id: int | None = None
    from_type: str | None = None
    from_id: int | None = None
    to_type: str | None = None
    to_id: int | None = None
    category_name: str = ""
    asset_type: str | None = None
    asset_name: str | None = None
    quantity: float = 0.0
    borrow_mode: str = ""
    note: str = ""
    splits: list[SplitItemPayload] = Field(default_factory=list)


class WalletCreatePayload(BaseModel):
    name: str
    wallet_type: str
    description: str = ""
    opening_balance: float = 0.0
    opening_billed: float = 0.0
    opening_unbilled: float = 0.0
    credit_limit: float = 0.0
    billing_day: int = 16
    due_days: int = 19


class WalletUpdatePayload(BaseModel):
    name: str | None = None
    wallet_type: str | None = None
    description: str | None = None
    opening_balance: float | None = None
    opening_billed: float | None = None
    opening_unbilled: float | None = None
    credit_limit: float | None = None
    billing_day: int | None = None
    due_days: int | None = None
    is_archived: bool | None = None


class PersonCreatePayload(BaseModel):
    name: str
    note: str = ""


class PersonUpdatePayload(BaseModel):
    name: str | None = None
    note: str | None = None
    is_archived: bool | None = None
    receivable_status: str | None = None
    payable_status: str | None = None


class GroupPayload(BaseModel):
    name: str
    member_ids: list[int] = Field(default_factory=list)


class CategoryCreatePayload(BaseModel):
    name: str
    kind: str


class CategoryUpdatePayload(BaseModel):
    name: str


class AssetPricePayload(BaseModel):
    current_price: float


class ResetPayload(BaseModel):
    password: str


class ReserveCreatePayload(BaseModel):
    name: str
    target_amount: float = 0.0
    initial_amount: float = 0.0
    target_date: str = ""
    notes: str = ""
    wallet_id: int | None = None


class ReserveUpdatePayload(BaseModel):
    name: str | None = None
    target_amount: float | None = None
    target_date: str | None = None
    notes: str | None = None


class ReserveEntryCreatePayload(BaseModel):
    date: str | None = None
    entry_type: str = "deposit"
    amount: float
    note: str = ""
    wallet_id: int | None = None


class ReserveEntryWalletPayload(BaseModel):
    wallet_id: int | None = None


class RecurringBillPayload(BaseModel):
    name: str
    amount: float
    gen_day: int
    due_day: int
    due_next_month: bool | None = None
    default_wallet_id: int | None = None
    category_name: str = "Bills"
    note: str = ""


class RecurringBillPatchPayload(BaseModel):
    name: str | None = None
    amount: float | None = None
    gen_day: int | None = None
    due_day: int | None = None
    due_next_month: bool | None = None
    default_wallet_id: int | None = None
    clear_default_wallet: bool = False
    category_name: str | None = None
    note: str | None = None
    is_paused: bool | None = None


class RecurringBillPayPayload(BaseModel):
    wallet_id: int
    amount: float | None = None
    paid_date: str | None = None
    category_name: str | None = None
    note: str | None = None


class AutoPayCreatePayload(BaseModel):
    name: str
    amount: float
    start_date: str
    debit_day: int
    debit_time: str = "09:00"
    duration_months: int = 0
    wallet_id: int
    category_name: str = "Bills"
    note: str = ""


class AutoPayPatchPayload(BaseModel):
    name: str | None = None
    amount: float | None = None
    start_date: str | None = None
    debit_day: int | None = None
    debit_time: str | None = None
    duration_months: int | None = None
    wallet_id: int | None = None
    category_name: str | None = None
    note: str | None = None
    status: str | None = None


class NotificationReadPayload(BaseModel):
    notification_id: int | None = None
    mark_all: bool = False


class RecurringIncomeCreatePayload(BaseModel):
    name: str
    income_type: str = "salary"
    amount: float
    start_date: str
    credit_day: int
    credit_time: str = "09:00"
    duration_months: int = 0
    wallet_id: int
    category_name: str = "Salary"
    note: str = ""
    adjust_business_days: bool | None = None


class RecurringIncomePatchPayload(BaseModel):
    name: str | None = None
    income_type: str | None = None
    amount: float | None = None
    start_date: str | None = None
    credit_day: int | None = None
    credit_time: str | None = None
    duration_months: int | None = None
    wallet_id: int | None = None
    category_name: str | None = None
    note: str | None = None
    status: str | None = None
    adjust_business_days: bool | None = None


# ---------------------------------------------------------------------------
# Root & Health
# ---------------------------------------------------------------------------

@app.get("/")
def serve_index():
    index_path = STATIC_DIR / "index.html"
    if not index_path.exists():
        raise HTTPException(status_code=404, detail="Frontend not found")
    return FileResponse(str(index_path))


@app.get("/api/health")
def health():
    return {"status": "ok", "storage": db.get_storage_info()}


# ---------------------------------------------------------------------------
# Auth Endpoints
# ---------------------------------------------------------------------------

@app.get("/api/auth/status")
def auth_status(request: Request):
    settings = db.get_settings()
    lock_enabled = settings.get("lock_enabled", "1") == "1"
    authenticated = True if not lock_enabled else db.validate_session(_extract_token(request))
    return {
        "authenticated": authenticated,
        "lock_enabled": lock_enabled,
        "user_id": settings.get("user_id", "admin") if authenticated else None,
        "default_pin_changed": settings.get("default_pin_changed", "0") == "1",
        "theme": settings.get("theme", "system"),
        "privacy_blur": settings.get("privacy_blur", "0") == "1",
        "storage": db.get_storage_info(),
    }


@app.post("/api/auth/login")
def login(payload: LoginPayload, request: Request, response: Response):
    res = db.authenticate_and_create_session(
        payload.password,
        user_id=payload.user_id,
        remember=payload.remember,
    )
    if not res:
        raise HTTPException(status_code=401, detail="Invalid User ID or password")
    token, max_age = res
    is_https = (
        request.url.scheme == "https"
        or request.headers.get("x-forwarded-proto", "").lower() == "https"
    )
    cookie_kwargs: dict[str, Any] = {
        "key": SESSION_COOKIE_NAME,
        "value": token,
        "httponly": True,
        "samesite": "lax",
        "secure": is_https,
        "path": "/",
    }
    if max_age > 0:
        cookie_kwargs["max_age"] = max_age
    response.set_cookie(**cookie_kwargs)
    settings = db.get_settings()
    return {
        "authenticated": True,
        "user_id": settings.get("user_id", "admin"),
        "default_pin_changed": settings.get("default_pin_changed", "0") == "1",
    }


@app.post("/api/auth/lock")
def lock_now(request: Request, response: Response):
    db.revoke_session(_extract_token(request))
    response.delete_cookie(key=SESSION_COOKIE_NAME, path="/")
    return {"authenticated": False}


@app.post("/api/auth/change-password", dependencies=[Depends(require_auth)])
def change_password(payload: ChangePasswordPayload):
    try:
        updated_uid = db.update_credentials(
            payload.current_password,
            new_user_id=payload.new_user_id,
            new_password=payload.new_password,
        )
        return {"ok": True, "user_id": updated_uid}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


# ---------------------------------------------------------------------------
# Core Data & Dashboard
# ---------------------------------------------------------------------------

@app.get("/api/meta", dependencies=[Depends(require_auth)])
def api_meta():
    return db.get_meta()


@app.get("/api/dashboard", dependencies=[Depends(require_auth)])
def api_dashboard(as_of: str | None = None, as_of_dt: str | None = None):
    return db.get_dashboard(as_of_date=_parse_as_of_query(as_of), as_of_dt=_parse_as_of_dt_query(as_of_dt))


@app.get("/api/analytics", dependencies=[Depends(require_auth)])
def api_analytics(timeframe: str = "this_month", as_of: str | None = None):
    try:
        return db.get_analytics(timeframe=timeframe, as_of_date=_parse_as_of_query(as_of))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/api/analytics", dependencies=[Depends(require_auth)])
def api_analytics(timeframe: str = "this_month", as_of: str | None = None):
    try:
        return db.get_analytics(timeframe=timeframe, as_of_date=_parse_as_of_query(as_of))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


# ---------------------------------------------------------------------------
# Transactions
# ---------------------------------------------------------------------------

@app.get("/api/transactions", dependencies=[Depends(require_auth)])
def api_list_transactions(
    search: str | None = None,
    wallet_id: int | None = None,
    person_id: int | None = None,
    category: str | None = None,
    action_type: str | None = None,
    splits_only: bool = False,
    limit: int = Query(default=200, ge=1, le=2000),
):
    return db.list_transactions(
        search=search,
        wallet_id=wallet_id,
        person_id=person_id,
        category=category,
        action_type=action_type,
        splits_only=splits_only,
        limit=limit,
    )


@app.get("/api/transactions/{tx_id}", dependencies=[Depends(require_auth)])
def api_get_transaction(tx_id: int):
    try:
        return db.get_transaction(tx_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.post("/api/transactions", dependencies=[Depends(require_auth)], status_code=201)
def api_create_transaction(payload: TransactionPayload):
    try:
        return db.create_transaction(payload.model_dump())
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.put("/api/transactions/{tx_id}", dependencies=[Depends(require_auth)])
def api_update_transaction(tx_id: int, payload: TransactionPayload):
    try:
        return db.update_transaction(tx_id, payload.model_dump())
    except ValueError as exc:
        msg = str(exc)
        code = 404 if "not found" in msg.lower() else 400
        raise HTTPException(status_code=code, detail=msg) from exc


# ---------------------------------------------------------------------------
# Auto-Pay Mandates & Scheduled IST Debits
# ---------------------------------------------------------------------------

@app.get("/api/autopays", dependencies=[Depends(require_auth)])
def api_autopays_overview(as_of_dt: str | None = None):
    return db.get_autopays_overview(as_of_dt=_parse_as_of_dt_query(as_of_dt))


@app.post("/api/autopays", dependencies=[Depends(require_auth)], status_code=201)
def api_create_autopay(payload: AutoPayCreatePayload, as_of_dt: str | None = None):
    try:
        return db.create_autopay(
            name=payload.name,
            amount=payload.amount,
            start_date=payload.start_date,
            debit_day=payload.debit_day,
            debit_time=payload.debit_time,
            duration_months=payload.duration_months,
            wallet_id=payload.wallet_id,
            category_name=payload.category_name,
            note=payload.note,
            as_of_dt=_parse_as_of_dt_query(as_of_dt),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.put("/api/autopays/{autopay_id}", dependencies=[Depends(require_auth)])
def api_update_autopay(autopay_id: int, payload: AutoPayCreatePayload, as_of_dt: str | None = None):
    try:
        return db.update_autopay(
            autopay_id=autopay_id,
            name=payload.name,
            amount=payload.amount,
            start_date=payload.start_date,
            debit_day=payload.debit_day,
            debit_time=payload.debit_time,
            duration_months=payload.duration_months,
            wallet_id=payload.wallet_id,
            category_name=payload.category_name,
            note=payload.note,
            as_of_dt=_parse_as_of_dt_query(as_of_dt),
        )
    except ValueError as exc:
        msg = str(exc)
        code = 404 if "not found" in msg.lower() else 400
        raise HTTPException(status_code=code, detail=msg) from exc


@app.patch("/api/autopays/{autopay_id}", dependencies=[Depends(require_auth)])
def api_patch_autopay(autopay_id: int, payload: AutoPayPatchPayload, as_of_dt: str | None = None):
    try:
        return db.update_autopay(
            autopay_id=autopay_id,
            name=payload.name,
            amount=payload.amount,
            start_date=payload.start_date,
            debit_day=payload.debit_day,
            debit_time=payload.debit_time,
            duration_months=payload.duration_months,
            wallet_id=payload.wallet_id,
            category_name=payload.category_name,
            note=payload.note,
            status=payload.status,
            as_of_dt=_parse_as_of_dt_query(as_of_dt),
        )
    except ValueError as exc:
        msg = str(exc)
        code = 404 if "not found" in msg.lower() else 400
        raise HTTPException(status_code=code, detail=msg) from exc


@app.delete("/api/autopays/{autopay_id}", dependencies=[Depends(require_auth)])
def api_delete_autopay(autopay_id: int):
    try:
        db.delete_autopay(autopay_id)
        return {"ok": True}
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


# ---------------------------------------------------------------------------
# Notifications Center (IST Alerts, Reminders, Debits & Credits)
# ---------------------------------------------------------------------------

@app.get("/api/notifications", dependencies=[Depends(require_auth)])
def api_notifications(as_of_dt: str | None = None, limit: int = Query(default=200, ge=1, le=500)):
    return db.get_notifications(as_of_dt=_parse_as_of_dt_query(as_of_dt), limit=limit)


@app.post("/api/notifications/read", dependencies=[Depends(require_auth)])
def api_notifications_read(payload: NotificationReadPayload):
    db.mark_notifications_read(notification_id=payload.notification_id, mark_all=payload.mark_all)
    return {"ok": True}


@app.delete("/api/notifications/clear-read", dependencies=[Depends(require_auth)])
def api_notifications_clear_read():
    deleted = db.clear_read_notifications()
    return {"ok": True, "deleted": deleted}


@app.delete("/api/transactions/{tx_id}", dependencies=[Depends(require_auth)])
def api_delete_transaction(tx_id: int):
    try:
        db.delete_transaction(tx_id)
        return {"ok": True}
    except ValueError as exc:
        msg = str(exc)
        code = 404 if "not found" in msg.lower() else 400
        raise HTTPException(status_code=code, detail=msg) from exc


# ---------------------------------------------------------------------------
# Auto-Pay Mandates & Scheduled IST Debits
# ---------------------------------------------------------------------------

@app.get("/api/autopays", dependencies=[Depends(require_auth)])
def api_autopays_overview(as_of_dt: str | None = None):
    return db.get_autopays_overview(as_of_dt=_parse_as_of_dt_query(as_of_dt))


@app.post("/api/autopays", dependencies=[Depends(require_auth)], status_code=201)
def api_create_autopay(payload: AutoPayCreatePayload, as_of_dt: str | None = None):
    try:
        return db.create_autopay(
            name=payload.name,
            amount=payload.amount,
            start_date=payload.start_date,
            debit_day=payload.debit_day,
            debit_time=payload.debit_time,
            duration_months=payload.duration_months,
            wallet_id=payload.wallet_id,
            category_name=payload.category_name,
            note=payload.note,
            as_of_dt=_parse_as_of_dt_query(as_of_dt),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.put("/api/autopays/{autopay_id}", dependencies=[Depends(require_auth)])
def api_update_autopay(autopay_id: int, payload: AutoPayCreatePayload, as_of_dt: str | None = None):
    try:
        return db.update_autopay(
            autopay_id=autopay_id,
            name=payload.name,
            amount=payload.amount,
            start_date=payload.start_date,
            debit_day=payload.debit_day,
            debit_time=payload.debit_time,
            duration_months=payload.duration_months,
            wallet_id=payload.wallet_id,
            category_name=payload.category_name,
            note=payload.note,
            as_of_dt=_parse_as_of_dt_query(as_of_dt),
        )
    except ValueError as exc:
        msg = str(exc)
        code = 404 if "not found" in msg.lower() else 400
        raise HTTPException(status_code=code, detail=msg) from exc


@app.patch("/api/autopays/{autopay_id}", dependencies=[Depends(require_auth)])
def api_patch_autopay(autopay_id: int, payload: AutoPayPatchPayload, as_of_dt: str | None = None):
    try:
        return db.update_autopay(
            autopay_id=autopay_id,
            name=payload.name,
            amount=payload.amount,
            start_date=payload.start_date,
            debit_day=payload.debit_day,
            debit_time=payload.debit_time,
            duration_months=payload.duration_months,
            wallet_id=payload.wallet_id,
            category_name=payload.category_name,
            note=payload.note,
            status=payload.status,
            as_of_dt=_parse_as_of_dt_query(as_of_dt),
        )
    except ValueError as exc:
        msg = str(exc)
        code = 404 if "not found" in msg.lower() else 400
        raise HTTPException(status_code=code, detail=msg) from exc


@app.delete("/api/autopays/{autopay_id}", dependencies=[Depends(require_auth)])
def api_delete_autopay(autopay_id: int):
    try:
        db.delete_autopay(autopay_id)
        return {"ok": True}
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


# ---------------------------------------------------------------------------
# Notifications Center (IST Alerts, Reminders, Debits & Credits)
# ---------------------------------------------------------------------------

@app.get("/api/notifications", dependencies=[Depends(require_auth)])
def api_notifications(as_of_dt: str | None = None, limit: int = Query(default=200, ge=1, le=500)):
    return db.get_notifications(as_of_dt=_parse_as_of_dt_query(as_of_dt), limit=limit)


@app.post("/api/notifications/read", dependencies=[Depends(require_auth)])
def api_notifications_read(payload: NotificationReadPayload):
    db.mark_notifications_read(notification_id=payload.notification_id, mark_all=payload.mark_all)
    return {"ok": True}


@app.delete("/api/notifications/clear-read", dependencies=[Depends(require_auth)])
def api_notifications_clear_read():
    deleted = db.clear_read_notifications()
    return {"ok": True, "deleted": deleted}


# ---------------------------------------------------------------------------
# People & Split Groups
# ---------------------------------------------------------------------------

@app.get("/api/people", dependencies=[Depends(require_auth)])
def api_people(include_archived: bool = False):
    return db.get_people(include_archived=include_archived)


@app.get("/api/people/{person_id}/ledger", dependencies=[Depends(require_auth)])
def api_person_ledger(person_id: int):
    try:
        return db.get_person_ledger(person_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.post("/api/people", dependencies=[Depends(require_auth)], status_code=201)
def api_create_person(payload: PersonCreatePayload):
    try:
        return db.create_person(payload.name, payload.note)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.patch("/api/people/{person_id}", dependencies=[Depends(require_auth)])
def api_update_person(person_id: int, payload: PersonUpdatePayload):
    try:
        return db.update_person(
            person_id,
            name=payload.name,
            note=payload.note,
            is_archived=payload.is_archived,
            receivable_status=payload.receivable_status,
            payable_status=payload.payable_status,
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/people/{person_id}/status", dependencies=[Depends(require_auth)])
def api_update_person_status(person_id: int, payload: PersonUpdatePayload):
    try:
        return db.update_person(
            person_id,
            receivable_status=payload.receivable_status,
            payable_status=payload.payable_status,
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/groups", dependencies=[Depends(require_auth)], status_code=201)
def api_create_group(payload: GroupPayload):
    try:
        return db.create_split_group(payload.name, payload.member_ids)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.put("/api/groups/{group_id}", dependencies=[Depends(require_auth)])
def api_update_group(group_id: int, payload: GroupPayload):
    try:
        return db.update_split_group(group_id, payload.name, payload.member_ids)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.delete("/api/groups/{group_id}", dependencies=[Depends(require_auth)])
def api_delete_group(group_id: int):
    db.delete_split_group(group_id)
    return {"ok": True}


# ---------------------------------------------------------------------------
# Investments
# ---------------------------------------------------------------------------

@app.get("/api/investments", dependencies=[Depends(require_auth)])
def api_investments():
    return db.get_investments_summary()


@app.patch("/api/assets/{asset_id}/price", dependencies=[Depends(require_auth)])
def api_update_asset_price(asset_id: int, payload: AssetPricePayload):
    try:
        return db.update_asset_price(asset_id, payload.current_price)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


# ---------------------------------------------------------------------------
# Savings & Reserves (Strictly Isolated)
# ---------------------------------------------------------------------------

@app.get("/api/reserves", dependencies=[Depends(require_auth)])
def api_reserves_overview():
    return db.get_reserves_overview()


@app.post("/api/reserves", dependencies=[Depends(require_auth)], status_code=201)
def api_create_reserve(payload: ReserveCreatePayload):
    try:
        return db.create_reserve(
            name=payload.name,
            target_amount=payload.target_amount,
            initial_amount=payload.initial_amount,
            target_date=payload.target_date,
            notes=payload.notes,
            wallet_id=payload.wallet_id,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.put("/api/reserves/{reserve_id}", dependencies=[Depends(require_auth)])
def api_update_reserve(reserve_id: int, payload: ReserveUpdatePayload):
    try:
        return db.update_reserve(
            reserve_id=reserve_id,
            name=payload.name,
            target_amount=payload.target_amount,
            target_date=payload.target_date,
            notes=payload.notes,
        )
    except ValueError as exc:
        msg = str(exc)
        code = 404 if "not found" in msg.lower() else 400
        raise HTTPException(status_code=code, detail=msg) from exc


# ---------------------------------------------------------------------------
# Auto-Pay Mandates & Scheduled IST Debits
# ---------------------------------------------------------------------------

@app.get("/api/autopays", dependencies=[Depends(require_auth)])
def api_autopays_overview(as_of_dt: str | None = None):
    return db.get_autopays_overview(as_of_dt=_parse_as_of_dt_query(as_of_dt))


@app.post("/api/autopays", dependencies=[Depends(require_auth)], status_code=201)
def api_create_autopay(payload: AutoPayCreatePayload, as_of_dt: str | None = None):
    try:
        return db.create_autopay(
            name=payload.name,
            amount=payload.amount,
            start_date=payload.start_date,
            debit_day=payload.debit_day,
            debit_time=payload.debit_time,
            duration_months=payload.duration_months,
            wallet_id=payload.wallet_id,
            category_name=payload.category_name,
            note=payload.note,
            as_of_dt=_parse_as_of_dt_query(as_of_dt),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.put("/api/autopays/{autopay_id}", dependencies=[Depends(require_auth)])
def api_update_autopay(autopay_id: int, payload: AutoPayCreatePayload, as_of_dt: str | None = None):
    try:
        return db.update_autopay(
            autopay_id=autopay_id,
            name=payload.name,
            amount=payload.amount,
            start_date=payload.start_date,
            debit_day=payload.debit_day,
            debit_time=payload.debit_time,
            duration_months=payload.duration_months,
            wallet_id=payload.wallet_id,
            category_name=payload.category_name,
            note=payload.note,
            as_of_dt=_parse_as_of_dt_query(as_of_dt),
        )
    except ValueError as exc:
        msg = str(exc)
        code = 404 if "not found" in msg.lower() else 400
        raise HTTPException(status_code=code, detail=msg) from exc


@app.patch("/api/autopays/{autopay_id}", dependencies=[Depends(require_auth)])
def api_patch_autopay(autopay_id: int, payload: AutoPayPatchPayload, as_of_dt: str | None = None):
    try:
        return db.update_autopay(
            autopay_id=autopay_id,
            name=payload.name,
            amount=payload.amount,
            start_date=payload.start_date,
            debit_day=payload.debit_day,
            debit_time=payload.debit_time,
            duration_months=payload.duration_months,
            wallet_id=payload.wallet_id,
            category_name=payload.category_name,
            note=payload.note,
            status=payload.status,
            as_of_dt=_parse_as_of_dt_query(as_of_dt),
        )
    except ValueError as exc:
        msg = str(exc)
        code = 404 if "not found" in msg.lower() else 400
        raise HTTPException(status_code=code, detail=msg) from exc


@app.delete("/api/autopays/{autopay_id}", dependencies=[Depends(require_auth)])
def api_delete_autopay(autopay_id: int):
    try:
        db.delete_autopay(autopay_id)
        return {"ok": True}
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


# ---------------------------------------------------------------------------
# Notifications Center (IST Alerts, Reminders, Debits & Credits)
# ---------------------------------------------------------------------------

@app.get("/api/notifications", dependencies=[Depends(require_auth)])
def api_notifications(as_of_dt: str | None = None, limit: int = Query(default=200, ge=1, le=500)):
    return db.get_notifications(as_of_dt=_parse_as_of_dt_query(as_of_dt), limit=limit)


@app.post("/api/notifications/read", dependencies=[Depends(require_auth)])
def api_notifications_read(payload: NotificationReadPayload):
    db.mark_notifications_read(notification_id=payload.notification_id, mark_all=payload.mark_all)
    return {"ok": True}


@app.delete("/api/notifications/clear-read", dependencies=[Depends(require_auth)])
def api_notifications_clear_read():
    deleted = db.clear_read_notifications()
    return {"ok": True, "deleted": deleted}


@app.delete("/api/reserves/{reserve_id}", dependencies=[Depends(require_auth)])
def api_delete_reserve(reserve_id: int):
    try:
        db.delete_reserve(reserve_id)
        return {"ok": True}
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.post("/api/reserves/{reserve_id}/entries", dependencies=[Depends(require_auth)], status_code=201)
def api_add_reserve_entry(reserve_id: int, payload: ReserveEntryCreatePayload):
    try:
        return db.add_reserve_entry(
            reserve_id=reserve_id,
            entry_type=payload.entry_type,
            amount=payload.amount,
            entry_date=payload.date,
            note=payload.note,
            wallet_id=payload.wallet_id,
        )
    except ValueError as exc:
        msg = str(exc)
        code = 404 if "not found" in msg.lower() else 400
        raise HTTPException(status_code=code, detail=msg) from exc


@app.patch("/api/reserves/entries/{entry_id}", dependencies=[Depends(require_auth)])
def api_update_reserve_entry_wallet(entry_id: int, payload: ReserveEntryWalletPayload):
    try:
        return db.update_reserve_entry_wallet(entry_id=entry_id, wallet_id=payload.wallet_id)
    except ValueError as exc:
        msg = str(exc)
        code = 404 if "not found" in msg.lower() else 400
        raise HTTPException(status_code=code, detail=msg) from exc


# ---------------------------------------------------------------------------
# Auto-Pay Mandates & Scheduled IST Debits
# ---------------------------------------------------------------------------

@app.get("/api/autopays", dependencies=[Depends(require_auth)])
def api_autopays_overview(as_of_dt: str | None = None):
    return db.get_autopays_overview(as_of_dt=_parse_as_of_dt_query(as_of_dt))


@app.post("/api/autopays", dependencies=[Depends(require_auth)], status_code=201)
def api_create_autopay(payload: AutoPayCreatePayload, as_of_dt: str | None = None):
    try:
        return db.create_autopay(
            name=payload.name,
            amount=payload.amount,
            start_date=payload.start_date,
            debit_day=payload.debit_day,
            debit_time=payload.debit_time,
            duration_months=payload.duration_months,
            wallet_id=payload.wallet_id,
            category_name=payload.category_name,
            note=payload.note,
            as_of_dt=_parse_as_of_dt_query(as_of_dt),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.put("/api/autopays/{autopay_id}", dependencies=[Depends(require_auth)])
def api_update_autopay(autopay_id: int, payload: AutoPayCreatePayload, as_of_dt: str | None = None):
    try:
        return db.update_autopay(
            autopay_id=autopay_id,
            name=payload.name,
            amount=payload.amount,
            start_date=payload.start_date,
            debit_day=payload.debit_day,
            debit_time=payload.debit_time,
            duration_months=payload.duration_months,
            wallet_id=payload.wallet_id,
            category_name=payload.category_name,
            note=payload.note,
            as_of_dt=_parse_as_of_dt_query(as_of_dt),
        )
    except ValueError as exc:
        msg = str(exc)
        code = 404 if "not found" in msg.lower() else 400
        raise HTTPException(status_code=code, detail=msg) from exc


@app.patch("/api/autopays/{autopay_id}", dependencies=[Depends(require_auth)])
def api_patch_autopay(autopay_id: int, payload: AutoPayPatchPayload, as_of_dt: str | None = None):
    try:
        return db.update_autopay(
            autopay_id=autopay_id,
            name=payload.name,
            amount=payload.amount,
            start_date=payload.start_date,
            debit_day=payload.debit_day,
            debit_time=payload.debit_time,
            duration_months=payload.duration_months,
            wallet_id=payload.wallet_id,
            category_name=payload.category_name,
            note=payload.note,
            status=payload.status,
            as_of_dt=_parse_as_of_dt_query(as_of_dt),
        )
    except ValueError as exc:
        msg = str(exc)
        code = 404 if "not found" in msg.lower() else 400
        raise HTTPException(status_code=code, detail=msg) from exc


@app.delete("/api/autopays/{autopay_id}", dependencies=[Depends(require_auth)])
def api_delete_autopay(autopay_id: int):
    try:
        db.delete_autopay(autopay_id)
        return {"ok": True}
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


# ---------------------------------------------------------------------------
# Notifications Center (IST Alerts, Reminders, Debits & Credits)
# ---------------------------------------------------------------------------

@app.get("/api/notifications", dependencies=[Depends(require_auth)])
def api_notifications(as_of_dt: str | None = None, limit: int = Query(default=200, ge=1, le=500)):
    return db.get_notifications(as_of_dt=_parse_as_of_dt_query(as_of_dt), limit=limit)


@app.post("/api/notifications/read", dependencies=[Depends(require_auth)])
def api_notifications_read(payload: NotificationReadPayload):
    db.mark_notifications_read(notification_id=payload.notification_id, mark_all=payload.mark_all)
    return {"ok": True}


@app.delete("/api/notifications/clear-read", dependencies=[Depends(require_auth)])
def api_notifications_clear_read():
    deleted = db.clear_read_notifications()
    return {"ok": True, "deleted": deleted}


@app.delete("/api/reserves/entries/{entry_id}", dependencies=[Depends(require_auth)])
def api_delete_reserve_entry(entry_id: int):
    try:
        db.delete_reserve_entry(entry_id)
        return {"ok": True}
    except ValueError as exc:
        msg = str(exc)
        code = 404 if "not found" in msg.lower() else 400
        raise HTTPException(status_code=code, detail=msg) from exc


# ---------------------------------------------------------------------------
# Auto-Pay Mandates & Scheduled IST Debits
# ---------------------------------------------------------------------------

@app.get("/api/autopays", dependencies=[Depends(require_auth)])
def api_autopays_overview(as_of_dt: str | None = None):
    return db.get_autopays_overview(as_of_dt=_parse_as_of_dt_query(as_of_dt))


@app.post("/api/autopays", dependencies=[Depends(require_auth)], status_code=201)
def api_create_autopay(payload: AutoPayCreatePayload, as_of_dt: str | None = None):
    try:
        return db.create_autopay(
            name=payload.name,
            amount=payload.amount,
            start_date=payload.start_date,
            debit_day=payload.debit_day,
            debit_time=payload.debit_time,
            duration_months=payload.duration_months,
            wallet_id=payload.wallet_id,
            category_name=payload.category_name,
            note=payload.note,
            as_of_dt=_parse_as_of_dt_query(as_of_dt),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.put("/api/autopays/{autopay_id}", dependencies=[Depends(require_auth)])
def api_update_autopay(autopay_id: int, payload: AutoPayCreatePayload, as_of_dt: str | None = None):
    try:
        return db.update_autopay(
            autopay_id=autopay_id,
            name=payload.name,
            amount=payload.amount,
            start_date=payload.start_date,
            debit_day=payload.debit_day,
            debit_time=payload.debit_time,
            duration_months=payload.duration_months,
            wallet_id=payload.wallet_id,
            category_name=payload.category_name,
            note=payload.note,
            as_of_dt=_parse_as_of_dt_query(as_of_dt),
        )
    except ValueError as exc:
        msg = str(exc)
        code = 404 if "not found" in msg.lower() else 400
        raise HTTPException(status_code=code, detail=msg) from exc


@app.patch("/api/autopays/{autopay_id}", dependencies=[Depends(require_auth)])
def api_patch_autopay(autopay_id: int, payload: AutoPayPatchPayload, as_of_dt: str | None = None):
    try:
        return db.update_autopay(
            autopay_id=autopay_id,
            name=payload.name,
            amount=payload.amount,
            start_date=payload.start_date,
            debit_day=payload.debit_day,
            debit_time=payload.debit_time,
            duration_months=payload.duration_months,
            wallet_id=payload.wallet_id,
            category_name=payload.category_name,
            note=payload.note,
            status=payload.status,
            as_of_dt=_parse_as_of_dt_query(as_of_dt),
        )
    except ValueError as exc:
        msg = str(exc)
        code = 404 if "not found" in msg.lower() else 400
        raise HTTPException(status_code=code, detail=msg) from exc


@app.delete("/api/autopays/{autopay_id}", dependencies=[Depends(require_auth)])
def api_delete_autopay(autopay_id: int):
    try:
        db.delete_autopay(autopay_id)
        return {"ok": True}
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


# ---------------------------------------------------------------------------
# Notifications Center (IST Alerts, Reminders, Debits & Credits)
# ---------------------------------------------------------------------------

@app.get("/api/notifications", dependencies=[Depends(require_auth)])
def api_notifications(as_of_dt: str | None = None, limit: int = Query(default=200, ge=1, le=500)):
    return db.get_notifications(as_of_dt=_parse_as_of_dt_query(as_of_dt), limit=limit)


@app.post("/api/notifications/read", dependencies=[Depends(require_auth)])
def api_notifications_read(payload: NotificationReadPayload):
    db.mark_notifications_read(notification_id=payload.notification_id, mark_all=payload.mark_all)
    return {"ok": True}


@app.delete("/api/notifications/clear-read", dependencies=[Depends(require_auth)])
def api_notifications_clear_read():
    deleted = db.clear_read_notifications()
    return {"ok": True, "deleted": deleted}


# ---------------------------------------------------------------------------
# Recurring Monthly Bills & Auto-Due Tracking
# ---------------------------------------------------------------------------

def _parse_as_of_query(as_of: str | None) -> date | None:
    if not as_of:
        return None
    try:
        return date.fromisoformat(as_of.strip())
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Invalid as_of date format (expected YYYY-MM-DD)") from exc


def _parse_as_of_dt_query(as_of_dt: str | None) -> datetime | None:
    if not as_of_dt:
        return None
    s = as_of_dt.strip().replace(" ", "T")
    try:
        dt = datetime.fromisoformat(s)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=db.IST)
        return dt.astimezone(db.IST)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Invalid as_of_dt format (expected YYYY-MM-DDTHH:MM)") from exc


@app.get("/api/bills", dependencies=[Depends(require_auth)])
def api_bills_overview(as_of: str | None = None):
    return db.get_recurring_bills_overview(as_of_date=_parse_as_of_query(as_of))


@app.post("/api/bills", dependencies=[Depends(require_auth)], status_code=201)
def api_create_bill(payload: RecurringBillPayload, as_of: str | None = None):
    try:
        return db.create_recurring_bill(
            name=payload.name,
            amount=payload.amount,
            gen_day=payload.gen_day,
            due_day=payload.due_day,
            due_next_month=payload.due_next_month,
            default_wallet_id=payload.default_wallet_id,
            category_name=payload.category_name,
            note=payload.note,
            as_of_date=_parse_as_of_query(as_of),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.put("/api/bills/{bill_id}", dependencies=[Depends(require_auth)])
def api_update_bill(bill_id: int, payload: RecurringBillPayload, as_of: str | None = None):
    try:
        return db.update_recurring_bill(
            bill_id=bill_id,
            name=payload.name,
            amount=payload.amount,
            gen_day=payload.gen_day,
            due_day=payload.due_day,
            due_next_month=payload.due_next_month,
            default_wallet_id=payload.default_wallet_id,
            clear_default_wallet=payload.default_wallet_id is None,
            category_name=payload.category_name,
            note=payload.note,
            as_of_date=_parse_as_of_query(as_of),
        )
    except ValueError as exc:
        msg = str(exc)
        code = 404 if "not found" in msg.lower() else 400
        raise HTTPException(status_code=code, detail=msg) from exc


# ---------------------------------------------------------------------------
# Auto-Pay Mandates & Scheduled IST Debits
# ---------------------------------------------------------------------------

@app.get("/api/autopays", dependencies=[Depends(require_auth)])
def api_autopays_overview(as_of_dt: str | None = None):
    return db.get_autopays_overview(as_of_dt=_parse_as_of_dt_query(as_of_dt))


@app.post("/api/autopays", dependencies=[Depends(require_auth)], status_code=201)
def api_create_autopay(payload: AutoPayCreatePayload, as_of_dt: str | None = None):
    try:
        return db.create_autopay(
            name=payload.name,
            amount=payload.amount,
            start_date=payload.start_date,
            debit_day=payload.debit_day,
            debit_time=payload.debit_time,
            duration_months=payload.duration_months,
            wallet_id=payload.wallet_id,
            category_name=payload.category_name,
            note=payload.note,
            as_of_dt=_parse_as_of_dt_query(as_of_dt),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.put("/api/autopays/{autopay_id}", dependencies=[Depends(require_auth)])
def api_update_autopay(autopay_id: int, payload: AutoPayCreatePayload, as_of_dt: str | None = None):
    try:
        return db.update_autopay(
            autopay_id=autopay_id,
            name=payload.name,
            amount=payload.amount,
            start_date=payload.start_date,
            debit_day=payload.debit_day,
            debit_time=payload.debit_time,
            duration_months=payload.duration_months,
            wallet_id=payload.wallet_id,
            category_name=payload.category_name,
            note=payload.note,
            as_of_dt=_parse_as_of_dt_query(as_of_dt),
        )
    except ValueError as exc:
        msg = str(exc)
        code = 404 if "not found" in msg.lower() else 400
        raise HTTPException(status_code=code, detail=msg) from exc


@app.patch("/api/autopays/{autopay_id}", dependencies=[Depends(require_auth)])
def api_patch_autopay(autopay_id: int, payload: AutoPayPatchPayload, as_of_dt: str | None = None):
    try:
        return db.update_autopay(
            autopay_id=autopay_id,
            name=payload.name,
            amount=payload.amount,
            start_date=payload.start_date,
            debit_day=payload.debit_day,
            debit_time=payload.debit_time,
            duration_months=payload.duration_months,
            wallet_id=payload.wallet_id,
            category_name=payload.category_name,
            note=payload.note,
            status=payload.status,
            as_of_dt=_parse_as_of_dt_query(as_of_dt),
        )
    except ValueError as exc:
        msg = str(exc)
        code = 404 if "not found" in msg.lower() else 400
        raise HTTPException(status_code=code, detail=msg) from exc


@app.delete("/api/autopays/{autopay_id}", dependencies=[Depends(require_auth)])
def api_delete_autopay(autopay_id: int):
    try:
        db.delete_autopay(autopay_id)
        return {"ok": True}
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


# ---------------------------------------------------------------------------
# Notifications Center (IST Alerts, Reminders, Debits & Credits)
# ---------------------------------------------------------------------------

@app.get("/api/notifications", dependencies=[Depends(require_auth)])
def api_notifications(as_of_dt: str | None = None, limit: int = Query(default=200, ge=1, le=500)):
    return db.get_notifications(as_of_dt=_parse_as_of_dt_query(as_of_dt), limit=limit)


@app.post("/api/notifications/read", dependencies=[Depends(require_auth)])
def api_notifications_read(payload: NotificationReadPayload):
    db.mark_notifications_read(notification_id=payload.notification_id, mark_all=payload.mark_all)
    return {"ok": True}


@app.delete("/api/notifications/clear-read", dependencies=[Depends(require_auth)])
def api_notifications_clear_read():
    deleted = db.clear_read_notifications()
    return {"ok": True, "deleted": deleted}


@app.patch("/api/bills/{bill_id}", dependencies=[Depends(require_auth)])
def api_patch_bill(bill_id: int, payload: RecurringBillPatchPayload, as_of: str | None = None):
    try:
        return db.update_recurring_bill(
            bill_id=bill_id,
            name=payload.name,
            amount=payload.amount,
            gen_day=payload.gen_day,
            due_day=payload.due_day,
            due_next_month=payload.due_next_month,
            default_wallet_id=payload.default_wallet_id,
            clear_default_wallet=payload.clear_default_wallet,
            category_name=payload.category_name,
            note=payload.note,
            is_paused=payload.is_paused,
            as_of_date=_parse_as_of_query(as_of),
        )
    except ValueError as exc:
        msg = str(exc)
        code = 404 if "not found" in msg.lower() else 400
        raise HTTPException(status_code=code, detail=msg) from exc


# ---------------------------------------------------------------------------
# Auto-Pay Mandates & Scheduled IST Debits
# ---------------------------------------------------------------------------

@app.get("/api/autopays", dependencies=[Depends(require_auth)])
def api_autopays_overview(as_of_dt: str | None = None):
    return db.get_autopays_overview(as_of_dt=_parse_as_of_dt_query(as_of_dt))


@app.post("/api/autopays", dependencies=[Depends(require_auth)], status_code=201)
def api_create_autopay(payload: AutoPayCreatePayload, as_of_dt: str | None = None):
    try:
        return db.create_autopay(
            name=payload.name,
            amount=payload.amount,
            start_date=payload.start_date,
            debit_day=payload.debit_day,
            debit_time=payload.debit_time,
            duration_months=payload.duration_months,
            wallet_id=payload.wallet_id,
            category_name=payload.category_name,
            note=payload.note,
            as_of_dt=_parse_as_of_dt_query(as_of_dt),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.put("/api/autopays/{autopay_id}", dependencies=[Depends(require_auth)])
def api_update_autopay(autopay_id: int, payload: AutoPayCreatePayload, as_of_dt: str | None = None):
    try:
        return db.update_autopay(
            autopay_id=autopay_id,
            name=payload.name,
            amount=payload.amount,
            start_date=payload.start_date,
            debit_day=payload.debit_day,
            debit_time=payload.debit_time,
            duration_months=payload.duration_months,
            wallet_id=payload.wallet_id,
            category_name=payload.category_name,
            note=payload.note,
            as_of_dt=_parse_as_of_dt_query(as_of_dt),
        )
    except ValueError as exc:
        msg = str(exc)
        code = 404 if "not found" in msg.lower() else 400
        raise HTTPException(status_code=code, detail=msg) from exc


@app.patch("/api/autopays/{autopay_id}", dependencies=[Depends(require_auth)])
def api_patch_autopay(autopay_id: int, payload: AutoPayPatchPayload, as_of_dt: str | None = None):
    try:
        return db.update_autopay(
            autopay_id=autopay_id,
            name=payload.name,
            amount=payload.amount,
            start_date=payload.start_date,
            debit_day=payload.debit_day,
            debit_time=payload.debit_time,
            duration_months=payload.duration_months,
            wallet_id=payload.wallet_id,
            category_name=payload.category_name,
            note=payload.note,
            status=payload.status,
            as_of_dt=_parse_as_of_dt_query(as_of_dt),
        )
    except ValueError as exc:
        msg = str(exc)
        code = 404 if "not found" in msg.lower() else 400
        raise HTTPException(status_code=code, detail=msg) from exc


@app.delete("/api/autopays/{autopay_id}", dependencies=[Depends(require_auth)])
def api_delete_autopay(autopay_id: int):
    try:
        db.delete_autopay(autopay_id)
        return {"ok": True}
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


# ---------------------------------------------------------------------------
# Notifications Center (IST Alerts, Reminders, Debits & Credits)
# ---------------------------------------------------------------------------

@app.get("/api/notifications", dependencies=[Depends(require_auth)])
def api_notifications(as_of_dt: str | None = None, limit: int = Query(default=200, ge=1, le=500)):
    return db.get_notifications(as_of_dt=_parse_as_of_dt_query(as_of_dt), limit=limit)


@app.post("/api/notifications/read", dependencies=[Depends(require_auth)])
def api_notifications_read(payload: NotificationReadPayload):
    db.mark_notifications_read(notification_id=payload.notification_id, mark_all=payload.mark_all)
    return {"ok": True}


@app.delete("/api/notifications/clear-read", dependencies=[Depends(require_auth)])
def api_notifications_clear_read():
    deleted = db.clear_read_notifications()
    return {"ok": True, "deleted": deleted}


@app.delete("/api/bills/{bill_id}", dependencies=[Depends(require_auth)])
def api_delete_bill(bill_id: int):
    try:
        db.delete_recurring_bill(bill_id)
        return {"ok": True}
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.post("/api/bills/{bill_id}/pay", dependencies=[Depends(require_auth)], status_code=201)
def api_pay_bill(bill_id: int, payload: RecurringBillPayPayload, as_of: str | None = None):
    try:
        return db.pay_recurring_bill(
            bill_id=bill_id,
            wallet_id=payload.wallet_id,
            amount=payload.amount,
            paid_date=payload.paid_date,
            category_name=payload.category_name,
            note=payload.note,
            as_of_date=_parse_as_of_query(as_of),
        )
    except ValueError as exc:
        msg = str(exc)
        code = 404 if "not found" in msg.lower() else 400
        raise HTTPException(status_code=code, detail=msg) from exc


# ---------------------------------------------------------------------------
# Auto-Pay Mandates & Scheduled IST Debits
# ---------------------------------------------------------------------------

@app.get("/api/autopays", dependencies=[Depends(require_auth)])
def api_autopays_overview(as_of_dt: str | None = None):
    return db.get_autopays_overview(as_of_dt=_parse_as_of_dt_query(as_of_dt))


@app.post("/api/autopays", dependencies=[Depends(require_auth)], status_code=201)
def api_create_autopay(payload: AutoPayCreatePayload, as_of_dt: str | None = None):
    try:
        return db.create_autopay(
            name=payload.name,
            amount=payload.amount,
            start_date=payload.start_date,
            debit_day=payload.debit_day,
            debit_time=payload.debit_time,
            duration_months=payload.duration_months,
            wallet_id=payload.wallet_id,
            category_name=payload.category_name,
            note=payload.note,
            as_of_dt=_parse_as_of_dt_query(as_of_dt),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.put("/api/autopays/{autopay_id}", dependencies=[Depends(require_auth)])
def api_update_autopay(autopay_id: int, payload: AutoPayCreatePayload, as_of_dt: str | None = None):
    try:
        return db.update_autopay(
            autopay_id=autopay_id,
            name=payload.name,
            amount=payload.amount,
            start_date=payload.start_date,
            debit_day=payload.debit_day,
            debit_time=payload.debit_time,
            duration_months=payload.duration_months,
            wallet_id=payload.wallet_id,
            category_name=payload.category_name,
            note=payload.note,
            as_of_dt=_parse_as_of_dt_query(as_of_dt),
        )
    except ValueError as exc:
        msg = str(exc)
        code = 404 if "not found" in msg.lower() else 400
        raise HTTPException(status_code=code, detail=msg) from exc


@app.patch("/api/autopays/{autopay_id}", dependencies=[Depends(require_auth)])
def api_patch_autopay(autopay_id: int, payload: AutoPayPatchPayload, as_of_dt: str | None = None):
    try:
        return db.update_autopay(
            autopay_id=autopay_id,
            name=payload.name,
            amount=payload.amount,
            start_date=payload.start_date,
            debit_day=payload.debit_day,
            debit_time=payload.debit_time,
            duration_months=payload.duration_months,
            wallet_id=payload.wallet_id,
            category_name=payload.category_name,
            note=payload.note,
            status=payload.status,
            as_of_dt=_parse_as_of_dt_query(as_of_dt),
        )
    except ValueError as exc:
        msg = str(exc)
        code = 404 if "not found" in msg.lower() else 400
        raise HTTPException(status_code=code, detail=msg) from exc


@app.delete("/api/autopays/{autopay_id}", dependencies=[Depends(require_auth)])
def api_delete_autopay(autopay_id: int):
    try:
        db.delete_autopay(autopay_id)
        return {"ok": True}
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


# ---------------------------------------------------------------------------
# Notifications Center (IST Alerts, Reminders, Debits & Credits)
# ---------------------------------------------------------------------------

@app.get("/api/notifications", dependencies=[Depends(require_auth)])
def api_notifications(as_of_dt: str | None = None, limit: int = Query(default=200, ge=1, le=500)):
    return db.get_notifications(as_of_dt=_parse_as_of_dt_query(as_of_dt), limit=limit)


@app.post("/api/notifications/read", dependencies=[Depends(require_auth)])
def api_notifications_read(payload: NotificationReadPayload):
    db.mark_notifications_read(notification_id=payload.notification_id, mark_all=payload.mark_all)
    return {"ok": True}


@app.delete("/api/notifications/clear-read", dependencies=[Depends(require_auth)])
def api_notifications_clear_read():
    deleted = db.clear_read_notifications()
    return {"ok": True, "deleted": deleted}


# ---------------------------------------------------------------------------
# Wallets, Categories & Settings
# ---------------------------------------------------------------------------

@app.post("/api/wallets", dependencies=[Depends(require_auth)], status_code=201)
def api_create_wallet(payload: WalletCreatePayload):
    try:
        return db.create_wallet(
            payload.name,
            payload.wallet_type,
            payload.description,
            payload.opening_balance,
            opening_billed=payload.opening_billed,
            opening_unbilled=payload.opening_unbilled,
            credit_limit=payload.credit_limit,
            billing_day=payload.billing_day,
            due_days=payload.due_days,
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.patch("/api/wallets/{wallet_id}", dependencies=[Depends(require_auth)])
def api_update_wallet(wallet_id: int, payload: WalletUpdatePayload):
    try:
        return db.update_wallet(
            wallet_id,
            name=payload.name,
            wallet_type=payload.wallet_type,
            description=payload.description,
            opening_balance=payload.opening_balance,
            opening_billed=payload.opening_billed,
            opening_unbilled=payload.opening_unbilled,
            credit_limit=payload.credit_limit,
            billing_day=payload.billing_day,
            due_days=payload.due_days,
            is_archived=payload.is_archived,
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/categories", dependencies=[Depends(require_auth)], status_code=201)
def api_create_category(payload: CategoryCreatePayload):
    try:
        return db.create_category(payload.name, payload.kind)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.patch("/api/categories/{cat_id}", dependencies=[Depends(require_auth)])
def api_rename_category(cat_id: int, payload: CategoryUpdatePayload):
    try:
        return db.rename_category(cat_id, payload.name)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.delete("/api/categories/{cat_id}", dependencies=[Depends(require_auth)])
def api_delete_category(cat_id: int):
    db.delete_category(cat_id)
    return {"ok": True}


@app.patch("/api/settings/preferences", dependencies=[Depends(require_auth)])
def api_update_preferences(payload: PreferencesPayload):
    try:
        return db.update_app_preferences(
            theme=payload.theme,
            privacy_blur=payload.privacy_blur,
            lock_enabled=payload.lock_enabled,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/settings/reset", dependencies=[Depends(require_auth)])
def api_reset_data(payload: ResetPayload):
    try:
        db.reset_all_data(payload.password)
        return {"ok": True}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


# ---------------------------------------------------------------------------
# Excel Export & SQLite Backup / Restore
# ---------------------------------------------------------------------------

@app.get("/api/export/excel", dependencies=[Depends(require_auth)])
def api_export_excel():
    xlsx_bytes = excel_export.generate_excel_bytes()
    return StreamingResponse(
        iter([xlsx_bytes]),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": 'attachment; filename="personal_finance_export.xlsx"'},
    )


@app.get("/api/backup/download", dependencies=[Depends(require_auth)])
def api_download_backup():
    tmp_dir = tempfile.mkdtemp()
    tmp_file = Path(tmp_dir) / "finance_backup.db"
    db.backup_database_to_temp(tmp_file)
    data = tmp_file.read_bytes()
    try:
        tmp_file.unlink(missing_ok=True)
        os.rmdir(tmp_dir)
    except OSError:
        pass
    return StreamingResponse(
        iter([data]),
        media_type="application/octet-stream",
        headers={"Content-Disposition": 'attachment; filename="finance.db"'},
    )


@app.post("/api/backup/restore", dependencies=[Depends(require_auth)])
async def api_restore_backup(file: UploadFile = File(...)):
    content = await file.read()
    if not content:
        raise HTTPException(status_code=400, detail="Uploaded file is empty")
    tmp_fd, tmp_name = tempfile.mkstemp(suffix=".db")
    os.close(tmp_fd)
    tmp_path = Path(tmp_name)
    try:
        tmp_path.write_bytes(content)
        db.restore_database_from_file(tmp_path)
        return {"ok": True}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    finally:
        tmp_path.unlink(missing_ok=True)


# ---------------------------------------------------------------------------
# Recurring Income Schedules (Salary, Investment Redemption, Dividend, etc.)
# ---------------------------------------------------------------------------

@app.get("/api/recurring-incomes", dependencies=[Depends(require_auth)])
def api_recurring_incomes_overview(as_of_dt: str | None = None):
    return db.get_recurring_incomes_overview(as_of_dt=_parse_as_of_dt_query(as_of_dt))


@app.post("/api/recurring-incomes", dependencies=[Depends(require_auth)], status_code=201)
def api_create_recurring_income(payload: RecurringIncomeCreatePayload, as_of_dt: str | None = None):
    try:
        return db.create_recurring_income(
            name=payload.name,
            income_type=payload.income_type,
            amount=payload.amount,
            start_date=payload.start_date,
            credit_day=payload.credit_day,
            credit_time=payload.credit_time,
            duration_months=payload.duration_months,
            wallet_id=payload.wallet_id,
            category_name=payload.category_name,
            note=payload.note,
            adjust_business_days=payload.adjust_business_days,
            as_of_dt=_parse_as_of_dt_query(as_of_dt),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.put("/api/recurring-incomes/{recurring_income_id}", dependencies=[Depends(require_auth)])
def api_update_recurring_income(recurring_income_id: int, payload: RecurringIncomeCreatePayload, as_of_dt: str | None = None):
    try:
        return db.update_recurring_income(
            recurring_income_id=recurring_income_id,
            name=payload.name,
            income_type=payload.income_type,
            amount=payload.amount,
            start_date=payload.start_date,
            credit_day=payload.credit_day,
            credit_time=payload.credit_time,
            duration_months=payload.duration_months,
            wallet_id=payload.wallet_id,
            category_name=payload.category_name,
            note=payload.note,
            adjust_business_days=payload.adjust_business_days,
            as_of_dt=_parse_as_of_dt_query(as_of_dt),
        )
    except ValueError as exc:
        msg = str(exc)
        code = 404 if "not found" in msg.lower() else 400
        raise HTTPException(status_code=code, detail=msg) from exc


@app.patch("/api/recurring-incomes/{recurring_income_id}", dependencies=[Depends(require_auth)])
def api_patch_recurring_income(recurring_income_id: int, payload: RecurringIncomePatchPayload, as_of_dt: str | None = None):
    try:
        return db.update_recurring_income(
            recurring_income_id=recurring_income_id,
            name=payload.name,
            income_type=payload.income_type,
            amount=payload.amount,
            start_date=payload.start_date,
            credit_day=payload.credit_day,
            credit_time=payload.credit_time,
            duration_months=payload.duration_months,
            wallet_id=payload.wallet_id,
            category_name=payload.category_name,
            note=payload.note,
            status=payload.status,
            adjust_business_days=payload.adjust_business_days,
            as_of_dt=_parse_as_of_dt_query(as_of_dt),
        )
    except ValueError as exc:
        msg = str(exc)
        code = 404 if "not found" in msg.lower() else 400
        raise HTTPException(status_code=code, detail=msg) from exc


@app.delete("/api/recurring-incomes/{recurring_income_id}", dependencies=[Depends(require_auth)])
def api_delete_recurring_income(recurring_income_id: int):
    try:
        db.delete_recurring_income(recurring_income_id)
        return {"ok": True}
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


if __name__ == "__main__":
    uvicorn.run("app:app", host="0.0.0.0", port=8000, reload=False)
