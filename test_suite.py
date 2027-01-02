"""
Comprehensive automated verification suite for FinLedger Personal Finance App.
Tests auth, wallets, 4 core actions, Smart Split Engine, reverse splits,
investments (Silver/MF/Stocks), edit/delete rollbacks, conservation of net worth,
and 4-sheet Excel export.
"""

from __future__ import annotations

import os
import tempfile
import unittest
from io import BytesIO
from pathlib import Path

from fastapi.testclient import TestClient
from openpyxl import load_workbook

import database as db
from app import app


class FinanceAppTestSuite(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp_dir = tempfile.TemporaryDirectory()
        self.db_path = Path(self._tmp_dir.name) / "test_finance.db"
        self._old_clock_override = os.environ.get("FINANCE_ALLOW_CLOCK_OVERRIDE")
        self._old_db_urls = {k: os.environ.pop(k, None) for k in ("DATABASE_URL", "POSTGRES_URL", "POSTGRES_PRISMA_URL")}
        os.environ["FINANCE_ALLOW_CLOCK_OVERRIDE"] = "1"
        os.environ["FINANCE_DB_PATH"] = str(self.db_path)
        db.init_db(self.db_path)
        self.client = TestClient(app)

    def tearDown(self) -> None:
        self.client.close()
        os.environ.pop("FINANCE_DB_PATH", None)
        if self._old_clock_override is None:
            os.environ.pop("FINANCE_ALLOW_CLOCK_OVERRIDE", None)
        else:
            os.environ["FINANCE_ALLOW_CLOCK_OVERRIDE"] = self._old_clock_override
        for k, v in self._old_db_urls.items():
            if v is not None:
                os.environ[k] = v
        self._tmp_dir.cleanup()

    def _login(self, password: str = "1234", user_id: str = "admin", remember: bool = True) -> None:
        r = self.client.post(
            "/api/auth/login",
            json={"user_id": user_id, "password": password, "remember": remember},
        )
        self.assertEqual(r.status_code, 200, r.text)

    def _meta_maps(self):
        meta = self.client.get("/api/meta").json()
        wallets = {w["name"]: w["id"] for w in meta["wallets"]}
        people = {p["name"]: p["id"] for p in meta["people"]}
        return meta, wallets, people

    def _assert_accounting_conservation(self, expected_extra_note: str = "") -> None:
        """
        Verify exact double-entry conservation of Net Worth to ₹0.00 error:
        True Net Worth == Sum(opening_balances) + Sum(income) - Sum(my_share of expenses)
                           + Sum(unrealized_pnl) + Sum(realized_pnl)
        """
        dash = self.client.get("/api/dashboard").json()
        kpis = dash["kpis"]
        computed_nw = round(
            kpis["bank_cash_total"]
            + kpis["credit_card_net"]
            + kpis["net_friend_dues"]
            + kpis["total_investment_value"],
            2,
        )
        self.assertAlmostEqual(computed_nw, kpis["true_net_worth"], places=2, msg=expected_extra_note)

        meta = self.client.get("/api/meta").json()
        opening_sum = sum(w["opening_balance"] for w in meta["all_wallets"])
        txs = self.client.get("/api/transactions?limit=2000").json()
        income_sum = sum(t["amount"] for t in txs if t["action_type"] == "income")
        my_expense_sum = sum(t["my_share"] for t in txs if t["action_type"] == "expense")
        inv = self.client.get("/api/investments").json()
        unrealized = inv["summary"]["unrealized_pnl"]
        realized = sum(h["realized_pnl"] for h in inv["holdings"])

        expected_nw = round(opening_sum + income_sum - my_expense_sum + unrealized + realized, 2)
        self.assertAlmostEqual(
            kpis["true_net_worth"],
            expected_nw,
            places=2,
            msg=f"Net worth conservation failed ({expected_extra_note}): got {kpis['true_net_worth']} vs expected {expected_nw}",
        )

    # ------------------------------------------------------------------
    # 1. Authentication, Lock Now, Change Password & Unauth Blocking
    # ------------------------------------------------------------------
    def test_01_auth_and_security(self) -> None:
        # Unauthenticated requests must be blocked
        for endpoint in ("/api/dashboard", "/api/meta", "/api/transactions", "/api/export/excel"):
            r = self.client.get(endpoint)
            self.assertEqual(r.status_code, 401, f"Endpoint {endpoint} leaked without auth")

        status_before = self.client.get("/api/auth/status").json()
        self.assertFalse(status_before["authenticated"])
        self.assertFalse(status_before["default_pin_changed"])

        # Wrong user_id or wrong password rejected
        r_bad_uid = self.client.post(
            "/api/auth/login",
            json={"user_id": "wronguser", "password": "1234", "remember": False},
        )
        self.assertEqual(r_bad_uid.status_code, 401)
        r = self.client.post(
            "/api/auth/login",
            json={"user_id": "admin", "password": "wrong", "remember": False},
        )
        self.assertEqual(r.status_code, 401)

        # Default credentials (admin / 1234) succeed and set HttpOnly cookie
        r = self.client.post(
            "/api/auth/login",
            json={"user_id": "admin", "password": "1234", "remember": True},
        )
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["user_id"], "admin")
        self.assertIn("pf_session", self.client.cookies)

        # Authenticated dashboard works
        self.assertEqual(self.client.get("/api/dashboard").status_code, 200)

        # Change User ID and Password together
        r = self.client.post(
            "/api/auth/change-password",
            json={
                "current_password": "1234",
                "new_user_id": "krish",
                "new_password": "mysecurepin",
            },
        )
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["user_id"], "krish")

        # Lock Now invalidates session
        r = self.client.post("/api/auth/lock")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(self.client.get("/api/dashboard").status_code, 401)

        # Old credentials rejected, new User ID + Password work
        self.assertEqual(
            self.client.post("/api/auth/login", json={"user_id": "admin", "password": "mysecurepin"}).status_code,
            401,
        )
        self.assertEqual(
            self.client.post("/api/auth/login", json={"user_id": "krish", "password": "1234"}).status_code,
            401,
        )
        self._login("mysecurepin", user_id="Krish", remember=False)
        status_after = self.client.get("/api/auth/status").json()
        self.assertTrue(status_after["authenticated"])
        self.assertEqual(status_after["user_id"], "krish")
        self.assertTrue(status_after["default_pin_changed"])

    # ------------------------------------------------------------------
    # 2. Wallets, Income, Expenses, Transfers, Credit Card & Splits
    # ------------------------------------------------------------------
    def test_02_core_actions_and_smart_splits(self) -> None:
        self._login()
        _, wallets, people = self._meta_maps()

        # Verify 5 pre-configured wallets
        for name in ("ICICI", "SBI", "SBM", "Cash", "Axis Bank Credit Card"):
            self.assertIn(name, wallets)

        # Set opening balance of Cash = ₹2,000
        r = self.client.patch(f"/api/wallets/{wallets['Cash']}", json={"opening_balance": 2000.0})
        self.assertEqual(r.status_code, 200)

        # 1. Income: ₹50,000 salary into ICICI
        r = self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-01",
                "action_type": "income",
                "wallet_id": wallets["ICICI"],
                "amount": 50000.0,
                "category_name": "Salary",
                "note": "Dec Salary",
            },
        )
        self.assertEqual(r.status_code, 201)

        # 2. Standard personal expense (Split OFF): ₹500 from Cash
        r = self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-02",
                "action_type": "expense",
                "paid_by_type": "wallet",
                "wallet_id": wallets["Cash"],
                "amount": 500.0,
                "category_name": "Groceries",
                "note": "Vegetables",
                "is_split": False,
            },
        )
        self.assertEqual(r.status_code, 201)

        # 3. Self-transfer: ICICI -> SBI ₹10,000
        r = self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-03",
                "action_type": "transfer",
                "from_type": "wallet",
                "from_id": wallets["ICICI"],
                "to_type": "wallet",
                "to_id": wallets["SBI"],
                "amount": 10000.0,
                "note": "Monthly UPI transfer",
            },
        )
        self.assertEqual(r.status_code, 201)

        # 4. Credit Card swipe: ₹3,000 on Axis Bank Credit Card (no split)
        r = self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-04",
                "action_type": "expense",
                "paid_by_type": "wallet",
                "wallet_id": wallets["Axis Bank Credit Card"],
                "amount": 3000.0,
                "category_name": "Shopping",
                "note": "Shoes",
                "is_split": False,
            },
        )
        self.assertEqual(r.status_code, 201)

        dash = self.client.get("/api/dashboard").json()
        w_bal = {w["name"]: w["balance"] for w in dash["wallets"]}
        self.assertAlmostEqual(w_bal["ICICI"], 40000.0)
        self.assertAlmostEqual(w_bal["SBI"], 10000.0)
        self.assertAlmostEqual(w_bal["Cash"], 1500.0)
        self.assertAlmostEqual(w_bal["Axis Bank Credit Card"], -3000.0)
        self.assertAlmostEqual(dash["kpis"]["axis_card_due"], 3000.0)

        # 5. Pay Axis Bank Credit Card bill: ICICI -> Axis Bank Credit Card ₹3,000
        r = self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-05",
                "action_type": "transfer",
                "from_type": "wallet",
                "from_id": wallets["ICICI"],
                "to_type": "wallet",
                "to_id": wallets["Axis Bank Credit Card"],
                "amount": 3000.0,
                "note": "CC bill paid",
            },
        )
        self.assertEqual(r.status_code, 201)

        # 6. Equal Split (100.00 / 3 across Me, Lovepreet, Garvit) paid from SBI
        r = self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-06",
                "action_type": "expense",
                "paid_by_type": "wallet",
                "wallet_id": wallets["SBI"],
                "amount": 100.0,
                "category_name": "Food",
                "note": "Chai snacks",
                "is_split": True,
                "split_mode": "equal",
                "include_me": True,
                "splits": [
                    {"person_id": people["Lovepreet"]},
                    {"person_id": people["Garvit"]},
                ],
            },
        )
        self.assertEqual(r.status_code, 201)
        eq_tx = r.json()
        self.assertAlmostEqual(eq_tx["my_share"], 33.34)
        shares_sum = eq_tx["my_share"] + sum(s["share_amount"] for s in eq_tx["splits"])
        self.assertAlmostEqual(shares_sum, 100.0, places=2)

        # 7. Exact Split (include_me=False): ₹1,200 paid from ICICI for Hriday (700) + Anubhav (500)
        r = self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-07",
                "action_type": "expense",
                "paid_by_type": "wallet",
                "wallet_id": wallets["ICICI"],
                "amount": 1200.0,
                "category_name": "Pool / Outing",
                "note": "Booked tickets for friends",
                "is_split": True,
                "split_mode": "exact",
                "include_me": False,
                "my_share": 0.0,
                "splits": [
                    {"person_id": people["Hriday"], "share_amount": 700.0},
                    {"person_id": people["Anubhav"], "share_amount": 500.0},
                ],
            },
        )
        self.assertEqual(r.status_code, 201)

        # Invalid exact split mismatch must fail with 400
        r_bad = self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-07",
                "action_type": "expense",
                "paid_by_type": "wallet",
                "wallet_id": wallets["ICICI"],
                "amount": 500.0,
                "category_name": "Food",
                "is_split": True,
                "split_mode": "exact",
                "include_me": True,
                "my_share": 200.0,
                "splits": [{"person_id": people["Lovepreet"], "share_amount": 100.0}],
            },
        )
        self.assertEqual(r_bad.status_code, 400)

        # 8. Reverse "Paid by Friend" split: Lovepreet paid ₹900 for Me, Lovepreet, Garvit (equal -> my_share = 300)
        r = self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-08",
                "action_type": "expense",
                "paid_by_type": "person",
                "paid_by_person_id": people["Lovepreet"],
                "amount": 900.0,
                "category_name": "Rent",
                "note": "WiFi + Electricity",
                "is_split": True,
                "split_mode": "equal",
                "include_me": True,
                "splits": [
                    {"person_id": people["Lovepreet"]},
                    {"person_id": people["Garvit"]},
                ],
            },
        )
        self.assertEqual(r.status_code, 201)
        rev_tx = r.json()
        self.assertAlmostEqual(rev_tx["my_share"], 300.0)

        # Verify balances before settlements
        dash = self.client.get("/api/dashboard").json()
        w_bal = {w["name"]: w["balance"] for w in dash["wallets"]}
        p_bal = {p["name"]: p["balance"] for p in self.client.get("/api/people").json()}

        self.assertAlmostEqual(w_bal["ICICI"], 35800.0)  # 50000 - 10000 - 3000 - 1200
        self.assertAlmostEqual(w_bal["SBI"], 9900.0)     # 10000 - 100
        self.assertAlmostEqual(w_bal["Axis Bank Credit Card"], 0.0)
        self.assertAlmostEqual(p_bal["Lovepreet"], -266.67)  # +33.33 - 300.00
        self.assertAlmostEqual(p_bal["Garvit"], 33.33)
        self.assertAlmostEqual(p_bal["Hriday"], 700.0)
        self.assertAlmostEqual(p_bal["Anubhav"], 500.0)
        self._assert_accounting_conservation("after reverse split")

        # 9. Settle Lovepreet (I pay Lovepreet 266.67 from ICICI) and Garvit (Garvit pays 33.33 to SBI)
        self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-09",
                "action_type": "transfer",
                "from_type": "wallet",
                "from_id": wallets["ICICI"],
                "to_type": "person",
                "to_id": people["Lovepreet"],
                "amount": 266.67,
                "note": "Settle Lovepreet",
            },
        )
        self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-09",
                "action_type": "transfer",
                "from_type": "person",
                "from_id": people["Garvit"],
                "to_type": "wallet",
                "to_id": wallets["SBI"],
                "amount": 33.33,
                "note": "Garvit settled",
            },
        )
        p_bal = {p["name"]: p["balance"] for p in self.client.get("/api/people").json()}
        self.assertAlmostEqual(p_bal["Lovepreet"], 0.0)
        self.assertAlmostEqual(p_bal["Garvit"], 0.0)
        self._assert_accounting_conservation("after friend settlements")

    # ------------------------------------------------------------------
    # 3. Investments (Silver, Mutual Funds, Stocks) & Spot Updates
    # ------------------------------------------------------------------
    def test_03_investments_silver_mf_stock(self) -> None:
        self._login()
        _, wallets, _ = self._meta_maps()

        # Fund ICICI
        self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-01",
                "action_type": "income",
                "wallet_id": wallets["ICICI"],
                "amount": 25000.0,
                "category_name": "Salary",
            },
        )

        # Buy 10g Silver @ ₹950 from ICICI
        r = self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-02",
                "action_type": "invest_buy",
                "asset_type": "Silver",
                "asset_name": "Silver",
                "wallet_id": wallets["ICICI"],
                "amount": 950.0,
                "quantity": 10.0,
                "note": "Silver lot 1",
            },
        )
        self.assertEqual(r.status_code, 201)

        # Buy 10g Silver @ ₹1150 from ICICI -> avg = ₹105/g, invested = ₹2100
        r = self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-03",
                "action_type": "invest_buy",
                "asset_type": "Silver",
                "asset_name": "Silver",
                "wallet_id": wallets["ICICI"],
                "amount": 1150.0,
                "quantity": 10.0,
                "note": "Silver lot 2",
            },
        )
        self.assertEqual(r.status_code, 201)

        inv = self.client.get("/api/investments").json()
        silver = inv["silver"]
        self.assertAlmostEqual(silver["quantity"], 20.0)
        self.assertAlmostEqual(silver["avg_buy_price"], 105.0)
        self.assertAlmostEqual(silver["invested_cost"], 2100.0)

        # Update Silver spot price to ₹120/g -> value ₹2400, unrealized +₹300
        self.client.patch(f"/api/assets/{silver['id']}/price", json={"current_price": 120.0})
        inv = self.client.get("/api/investments").json()
        self.assertAlmostEqual(inv["silver"]["current_value"], 2400.0)
        self.assertAlmostEqual(inv["silver"]["unrealized_pnl"], 300.0)

        # Sell 5g Silver @ ₹625 -> remaining 15g, cost 1575, realized +100, current val 1800, unrealized +225
        r = self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-04",
                "action_type": "invest_sell",
                "asset_type": "Silver",
                "asset_name": "Silver",
                "wallet_id": wallets["SBI"],
                "amount": 625.0,
                "quantity": 5.0,
                "note": "Partial profit",
            },
        )
        self.assertEqual(r.status_code, 201)

        # Overselling Silver (>15g) must fail
        r_over = self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-05",
                "action_type": "invest_sell",
                "asset_type": "Silver",
                "asset_name": "Silver",
                "wallet_id": wallets["SBI"],
                "amount": 2000.0,
                "quantity": 20.0,
            },
        )
        self.assertEqual(r_over.status_code, 400)

        # Buy Mutual Fund + Stock
        self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-05",
                "action_type": "invest_buy",
                "asset_type": "Mutual Fund",
                "asset_name": "Parag Parikh Flexi Cap",
                "wallet_id": wallets["ICICI"],
                "amount": 5000.0,
                "quantity": 50.0,
            },
        )
        self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-05",
                "action_type": "invest_buy",
                "asset_type": "Stock",
                "asset_name": "TCS",
                "wallet_id": wallets["ICICI"],
                "amount": 7000.0,
                "quantity": 2.0,
            },
        )

        inv = self.client.get("/api/investments").json()
        self.assertAlmostEqual(inv["silver"]["quantity"], 15.0)
        self.assertAlmostEqual(inv["silver"]["invested_cost"], 1575.0)
        self.assertAlmostEqual(inv["silver"]["realized_pnl"], 100.0)
        self.assertAlmostEqual(inv["silver"]["unrealized_pnl"], 225.0)
        self.assertAlmostEqual(inv["summary"]["total_invested"], 13575.0)  # 1575 + 5000 + 7000
        self.assertAlmostEqual(inv["summary"]["total_current_value"], 13800.0)  # 1800 + 5000 + 7000
        self._assert_accounting_conservation("after investments")

    # ------------------------------------------------------------------
    # 4. Edit & Delete Rollback Integrity + Excel Export + Backup
    # ------------------------------------------------------------------
    def test_04_edit_delete_rollback_and_excel_export(self) -> None:
        self._login()
        _, wallets, people = self._meta_maps()

        # Income 10,000 into ICICI
        self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-01",
                "action_type": "income",
                "wallet_id": wallets["ICICI"],
                "amount": 10000.0,
                "category_name": "Salary",
            },
        )

        # Create a split expense: ₹1,000 from ICICI split equally across Me + Lovepreet (500 each)
        r = self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-02",
                "action_type": "expense",
                "paid_by_type": "wallet",
                "wallet_id": wallets["ICICI"],
                "amount": 1000.0,
                "category_name": "Food",
                "note": "Dinner",
                "is_split": True,
                "split_mode": "equal",
                "include_me": True,
                "splits": [{"person_id": people["Lovepreet"]}],
            },
        )
        tx_id = r.json()["id"]

        # Edit the split: move paid_by to SBI, amount 600, exact split Me=200, Garvit=400 (Lovepreet removed!)
        r_upd = self.client.put(
            f"/api/transactions/{tx_id}",
            json={
                "date": "2026-12-02",
                "action_type": "expense",
                "paid_by_type": "wallet",
                "wallet_id": wallets["SBI"],
                "amount": 600.0,
                "category_name": "Food",
                "note": "Dinner edited",
                "is_split": True,
                "split_mode": "exact",
                "include_me": True,
                "my_share": 200.0,
                "splits": [{"person_id": people["Garvit"], "share_amount": 400.0}],
            },
        )
        self.assertEqual(r_upd.status_code, 200)

        w_bal = {w["name"]: w["balance"] for w in self.client.get("/api/dashboard").json()["wallets"]}
        p_bal = {p["name"]: p["balance"] for p in self.client.get("/api/people").json()}
        self.assertAlmostEqual(w_bal["ICICI"], 10000.0)  # cleanly rolled back
        self.assertAlmostEqual(w_bal["SBI"], -600.0)
        self.assertAlmostEqual(p_bal["Lovepreet"], 0.0)   # cleanly rolled back
        self.assertAlmostEqual(p_bal["Garvit"], 400.0)
        self._assert_accounting_conservation("after editing split")

        # Delete the split transaction -> everything must return to pre-split state
        r_del = self.client.delete(f"/api/transactions/{tx_id}")
        self.assertEqual(r_del.status_code, 200)

        w_bal = {w["name"]: w["balance"] for w in self.client.get("/api/dashboard").json()["wallets"]}
        p_bal = {p["name"]: p["balance"] for p in self.client.get("/api/people").json()}
        self.assertAlmostEqual(w_bal["ICICI"], 10000.0)
        self.assertAlmostEqual(w_bal["SBI"], 0.0)
        self.assertAlmostEqual(p_bal["Garvit"], 0.0)
        self._assert_accounting_conservation("after deleting split")

        # Excel export verification (4 sheets)
        r_xl = self.client.get("/api/export/excel")
        self.assertEqual(r_xl.status_code, 200)
        wb = load_workbook(BytesIO(r_xl.content))
        self.assertEqual(wb.sheetnames, ["Ledger", "Wallet_Balances", "People_Summary", "Investments"])
        self.assertGreaterEqual(wb["Ledger"].max_row, 2)
        self.assertGreaterEqual(wb["Wallet_Balances"].max_row, 6)

        # Backup download & restore round-trip
        r_bak = self.client.get("/api/backup/download")
        self.assertEqual(r_bak.status_code, 200)
        r_res = self.client.post(
            "/api/backup/restore",
            files={"file": ("finance.db", r_bak.content, "application/octet-stream")},
        )
        self.assertEqual(r_res.status_code, 200)

        # Reset all data: wrong password fails, right password wipes txs & keeps auth
        r_bad_reset = self.client.post("/api/settings/reset", json={"password": "wrong"})
        self.assertEqual(r_bad_reset.status_code, 400)
        r_ok_reset = self.client.post("/api/settings/reset", json={"password": "1234"})
        self.assertEqual(r_ok_reset.status_code, 200)
        self.assertEqual(len(self.client.get("/api/transactions").json()), 0)
        self.assertEqual(len(self.client.get("/api/meta").json()["wallets"]), 5)

    # ------------------------------------------------------------------
    # 5. UI HTML / JS Contract & Static Integrity Verification
    # ------------------------------------------------------------------
    def test_05_ui_contract_and_dom_integrity(self) -> None:
        import re

        self._login()
        r_idx = self.client.get("/")
        self.assertEqual(r_idx.status_code, 200)
        html = r_idx.text

        r_js = self.client.get("/static/app.js")
        self.assertEqual(r_js.status_code, 200)
        js = r_js.text

        # Required 5 screens, lock screen, modals, and 4 quick-add tabs
        for required_id in (
            "lock-screen",
            "login-user-id",
            "login-password",
            "app-shell",
            "cp-user-id",
            "screen-home",
            "home-cc-reminders",
            "screen-people",
            "people-summary-strip",
            "people-receivables-list",
            "people-payables-list",
            "screen-investments",
            "screen-history",
            "screen-settings",
            "settings-menu",
            "settings-detail-wrap",
            "settings-back-btn",
            "new-wallet-cc-fields",
            "person-modal",
            "edit-tx-modal",
            "qa-form-container",
            "chart-allocation",
            "chart-expenses",
            "screen-bills",
            "bills-new-btn",
            "bills-unified-kpi-strip",
            "bills-subtab-bar",
            "bills-overview-grid",
            "bills-unified-hist-tbody",
            "bills-grid",
            "bills-payments-tbody",
            "bill-modal",
            "bm-due-next-month",
            "bm-schedule-preview",
            "pay-bill-modal",
            "autopay-new-btn",
            "autopays-grid",
            "autopay-modal",
            "apm-debit-time",
            "apm-duration",
            "screen-notifications",
            "notifications-list",
            "header-notif-btn",
            "header-notif-badge",
            "header-notif-popover",
            "header-notif-popover-list",
            "pop-notif-filters",
            "pop-notif-clear-read-btn",
            "notif-clear-read-btn",
            "screen-analytics",
            "an-timeframe-filters",
            "analytics-spend-capacity",
            "analytics-kpi-strip",
            "analytics-insights-strip",
            "chart-an-trend",
            "chart-an-rhythm",
            "chart-an-cat-donut",
            "chart-an-wealth",
            "an-portfolio-summary",
            "an-friends-card",
            "an-reserves-card",
            "rec-income-new-btn",
            "rec-incomes-grid",
            "rec-income-modal",
            "rim-type",
            "rim-credit-time",
            "rim-duration",
            "rim-adjust-holidays",
            "rgm-wallet",
            "rem-wallet",
            "rem-mode-wallet-btn",
            "rem-mode-iso-btn",
            "reserve-link-wallet-modal",
            "rlm-wallet",
            "an-subtab-bar",
            "an-panel-overview",
            "an-panel-spending",
            "an-panel-wealth",
        ):
            self.assertIn(f'id="{required_id}"', html, f"Missing DOM element #{required_id}")

        for tab in ("expense", "income", "transfer", "lend_borrow", "invest"):
            self.assertIn(f'data-qa-tab="{tab}"', html, f"Missing Quick-Add tab {tab}")

        # Verify number input spinner arrows are globally disabled across amount blanks
        self.assertIn("input[type=\"number\"]::-webkit-inner-spin-button", html)
        self.assertIn("-moz-appearance: textfield", html)

        # Notifications removed from left sidebar, kept exclusively in top navigation bar + strict filter pills
        self.assertNotIn('data-nav="notifications"', html)
        self.assertNotIn('id="nav-notif-badge"', html)
        for nf in ("all", "bills_autopay", "income", "collections"):
            self.assertIn(f'data-notif-filter="{nf}"', html)
        self.assertIn("Clear All Read", html)

        for st in ("overview", "spending", "wealth"):
            self.assertIn(f'data-an-subtab="{st}"', html)

        for bt in ("overview", "bills", "autopay", "income", "history"):
            self.assertIn(f'data-bills-subtab="{bt}"', html)
            self.assertIn(f'id="bills-panel-{bt}"', html)
        for bhf in ("all", "bill", "autopay", "income"):
            self.assertIn(f'data-bills-hist-filter="{bhf}"', html)
        self.assertIn('id="bills-unified-kpi-strip"', html)
        self.assertIn('id="bills-overview-grid"', html)
        self.assertIn('id="bills-widgets-row"', html)
        self.assertIn('id="account-detail-drawer"', html)
        self.assertIn('id="header-quick-search"', html)
        self.assertNotIn('id="header-user-badge"', html)
        self.assertIn('nav-rail-btn', html)
        for cp_css in ("wallet-glass-card", "cp-seg-bar", "cp-dot-filled", "cp-month-check"):
            self.assertIn(cp_css, html)
            self.assertIn(cp_css, js)

        for panel in ("profile", "appearance", "wallets", "people", "groups", "categories", "backup"):
            self.assertIn(f'data-settings-open="{panel}"', html, f"Missing Settings menu item {panel}")
            self.assertIn(f'data-settings-panel="{panel}"', html, f"Missing Settings panel {panel}")

        # Verify Borrow sub-options UI contract & History badge labels
        for marker in (
            "Cash / Bank Received (Credit Account)",
            "Friend Paid My Bill (Liability Only",
            "No bank account will be credited",
            "Bill Paid by Friend",
            "Liability Only",
            "data-set-receivable-status",
            "data-set-payable-status",
            "status-pill-inactive",
            "This Cycle",
            "Deferred",
            "Confirmed Receivables",
            "Potential Receivables",
            "Current-Cycle Payables",
            "Deferred Liabilities",
            "Covered by Cash",
            "Uncovered Deficit",
            "kpis: k,",
        ):
            self.assertIn(marker, js, f"Missing UI marker in app.js: {marker}")

        for css_marker in ("status-pill-emerald-active", "status-pill-rose-active", "status-pill-inactive", "blur(0.6px)", "This Cycle"):
            self.assertIn(css_marker, html, f"Missing UI marker in index.html: {css_marker}")

        # Verify every static #id referenced via $('#...') in app.js exists in index.html or app.js
        html_ids = set(re.findall(r'id="([^"]+)"', html))
        js_created_ids = set(re.findall(r'id="([^"]+)"', js))
        all_known_ids = html_ids | js_created_ids
        referenced_ids = set(re.findall(r"\$\(\s*'#([a-zA-Z0-9_-]+)'\s*\)", js))
        missing_ids = referenced_ids - all_known_ids
        self.assertEqual(missing_ids, set(), f"Broken DOM #id selectors in app.js: {missing_ids}")

        # Verify every /api/... route called in app.js exists in FastAPI app.routes
        route_patterns = [getattr(rt, "path", "") for rt in app.routes]
        api_calls = set(re.findall(r"['\"`](/api/[^'\"`?]+)", js))
        for call in api_calls:
            base_call = call.split("?")[0]
            # Convert ${...} JS template interpolations to regex segment matcher
            regex_pat = "^" + re.sub(r"\$\{[^}]+\}", r"[^/]+", re.escape(base_call).replace(r"\$\{", "${").replace(r"\}", "}"))
            # Simpler: replace ${...} first then match against FastAPI route templates
            norm_call = re.sub(r"\$\{[^}]+\}", "1", base_call)
            matched = False
            for rpath in route_patterns:
                if not rpath.startswith("/api/"):
                    continue
                r_regex = "^" + re.sub(r"\{[^}]+\}", "[^/]+", rpath) + "$"
                if re.match(r_regex, norm_call):
                    matched = True
                    break
            self.assertTrue(matched, f"Frontend calls unknown API route: {call}")

        # Verify start_app.bat exists and references port 8000
        bat_path = Path(__file__).resolve().parent / "start_app.bat"
        self.assertTrue(bat_path.exists())
        bat_text = bat_path.read_text(encoding="utf-8")
        self.assertIn("http://localhost:8000", bat_text)
        self.assertIn("app.py", bat_text)

    # ------------------------------------------------------------------
    # 6. Archive Guards, Split Groups CRUD & Person Ledger Accuracy
    # ------------------------------------------------------------------
    def test_06_archive_guards_groups_and_person_ledger(self) -> None:
        self._login()
        _, wallets, people = self._meta_maps()

        # Non-zero wallet cannot be archived
        self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-10",
                "action_type": "income",
                "wallet_id": wallets["SBM"],
                "amount": 1500.0,
                "category_name": "Gift",
            },
        )
        r_arch_w_fail = self.client.patch(f"/api/wallets/{wallets['SBM']}", json={"is_archived": True})
        self.assertEqual(r_arch_w_fail.status_code, 400)

        # Reverse split paid by Lovepreet involving Garvit: Garvit's ledger must stay clean (0 entries)
        self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-11",
                "action_type": "expense",
                "paid_by_type": "person",
                "paid_by_person_id": people["Lovepreet"],
                "amount": 600.0,
                "category_name": "Food",
                "is_split": True,
                "split_mode": "equal",
                "include_me": True,
                "splits": [
                    {"person_id": people["Lovepreet"]},
                    {"person_id": people["Garvit"]},
                ],
            },
        )
        garvit_ledger = self.client.get(f"/api/people/{people['Garvit']}/ledger").json()
        self.assertEqual(len(garvit_ledger["entries"]), 0)
        self.assertAlmostEqual(garvit_ledger["person"]["balance"], 0.0)

        lovepreet_ledger = self.client.get(f"/api/people/{people['Lovepreet']}/ledger").json()
        self.assertEqual(len(lovepreet_ledger["entries"]), 1)
        self.assertAlmostEqual(lovepreet_ledger["person"]["balance"], -200.0)

        # Non-zero person cannot be archived
        r_arch_p_fail = self.client.patch(f"/api/people/{people['Lovepreet']}", json={"is_archived": True})
        self.assertEqual(r_arch_p_fail.status_code, 400)

        # Settle Lovepreet and archive succeeds
        self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-12",
                "action_type": "transfer",
                "from_type": "wallet",
                "from_id": wallets["SBM"],
                "to_type": "person",
                "to_id": people["Lovepreet"],
                "amount": 200.0,
            },
        )
        r_arch_p_ok = self.client.patch(f"/api/people/{people['Lovepreet']}", json={"is_archived": True})
        self.assertEqual(r_arch_p_ok.status_code, 200)

        # Quick-Split Group Create, Update & Delete
        g = self.client.post(
            "/api/groups",
            json={"name": "Weekend Trip", "member_ids": [people["Garvit"], people["Hriday"]]},
        )
        self.assertEqual(g.status_code, 201)
        gid = g.json()["id"]
        g_upd = self.client.put(
            f"/api/groups/{gid}",
            json={"name": "Goa Trip", "member_ids": [people["Garvit"], people["Anubhav"]]},
        )
        self.assertEqual(g_upd.status_code, 200)
        self.assertEqual(g_upd.json()["name"], "Goa Trip")
        self.assertEqual(set(g_upd.json()["member_ids"]), {people["Garvit"], people["Anubhav"]})
        self.assertEqual(self.client.delete(f"/api/groups/{gid}").status_code, 200)

        self._assert_accounting_conservation("end of test_06")

    # ------------------------------------------------------------------
    # 7. Credit Card Limit, Billing Cycle (16th -> 4th), Billed/Unbilled & Reminders
    # ------------------------------------------------------------------
    def test_07_credit_card_billing_cycle_limit_and_reminders(self) -> None:
        from datetime import date

        self._login()
        _, wallets, _ = self._meta_maps()
        cc_id = wallets["Axis Bank Credit Card"]
        icici_id = wallets["ICICI"]

        # Verify saving credit card config clears stray opening_balance and updates limit cleanly
        self.client.patch(f"/api/wallets/{cc_id}", json={"opening_balance": 42000.0})
        r_fix = self.client.patch(
            f"/api/wallets/{cc_id}",
            json={
                "credit_limit": 42000.0,
                "opening_billed": 0.0,
                "opening_unbilled": 0.0,
                "billing_day": 16,
                "due_days": 19,
            },
        )
        self.assertEqual(r_fix.status_code, 200)
        fixed_w = r_fix.json()
        self.assertAlmostEqual(fixed_w["opening_balance"], 0.0)
        self.assertAlmostEqual(fixed_w["credit_limit"], 42000.0)

        # Configure credit limit ₹1,00,000, billing day 16, due 19 days after bill (16 Dec -> 4 Jan)
        r = self.client.patch(
            f"/api/wallets/{cc_id}",
            json={"credit_limit": 100000.0, "billing_day": 16, "due_days": 19},
        )
        self.assertEqual(r.status_code, 200)

        # Fund ICICI
        self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-01",
                "action_type": "income",
                "wallet_id": icici_id,
                "amount": 50000.0,
                "category_name": "Salary",
            },
        )

        # Swipe before 16th Dec -> Billed on 16th Dec statement
        self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-10",
                "action_type": "expense",
                "paid_by_type": "wallet",
                "wallet_id": cc_id,
                "amount": 6000.0,
                "category_name": "Shopping",
                "note": "Pre-bill swipe",
            },
        )
        # Swipe ON statement generation date (16th Dec) -> Billed (inclusive <= last_bill_date)
        self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-16",
                "action_type": "expense",
                "paid_by_type": "wallet",
                "wallet_id": cc_id,
                "amount": 2000.0,
                "category_name": "Shopping",
                "note": "On-statement-day swipe",
            },
        )
        # Swipe strictly AFTER 16th Dec (17th Dec) -> Unbilled (next cycle)
        self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-17",
                "action_type": "expense",
                "paid_by_type": "wallet",
                "wallet_id": cc_id,
                "amount": 2500.0,
                "category_name": "Food",
                "note": "Post-bill swipe",
            },
        )

        # Verify shorter-month clamping for billing_day=31 (Feb non-leap 28, Feb leap 29, Apr 30)
        lb_feb, nb_feb = db._cycle_dates(date(2026, 2, 28), 31)
        self.assertEqual(lb_feb, date(2026, 2, 28))
        self.assertEqual(nb_feb, date(2026, 3, 31))
        lb_leap, _ = db._cycle_dates(date(2024, 2, 29), 31)
        self.assertEqual(lb_leap, date(2024, 2, 29))
        lb_apr, _ = db._cycle_dates(date(2026, 4, 30), 31)
        self.assertEqual(lb_apr, date(2026, 4, 30))

        dash = db.get_dashboard(as_of_date=date(2026, 12, 17), db_path=self.db_path)
        cc_wallet = next(w for w in dash["wallets"] if w["id"] == cc_id)
        cc = cc_wallet["credit_card"]
        self.assertEqual(cc["last_bill_date"], "2026-12-16")
        self.assertEqual(cc["due_date"], "2027-01-04")
        self.assertEqual(cc["days_until_due"], 18)
        self.assertAlmostEqual(cc["billed_due"], 8000.0)
        self.assertAlmostEqual(cc["unbilled_amount"], 2500.0)
        self.assertAlmostEqual(cc["billed_due"] + cc["unbilled_amount"], cc["total_outstanding"])
        self.assertAlmostEqual(cc["total_outstanding"], 10500.0)
        self.assertAlmostEqual(cc["available_limit"], 89500.0)
        self.assertAlmostEqual(cc["utilization_pct"], 10.5)
        self.assertEqual(len(dash["card_reminders"]), 1)
        self.assertEqual(dash["card_reminders"][0]["due_date"], "2027-01-04")

        # Partial payment ₹5,000 reduces Billed first -> Billed ₹3,000, Unbilled ₹2,500
        self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-20",
                "action_type": "transfer",
                "from_type": "wallet",
                "from_id": icici_id,
                "to_type": "wallet",
                "to_id": cc_id,
                "amount": 5000.0,
            },
        )
        dash = db.get_dashboard(as_of_date=date(2026, 12, 20), db_path=self.db_path)
        cc = next(w for w in dash["wallets"] if w["id"] == cc_id)["credit_card"]
        self.assertAlmostEqual(cc["billed_due"], 3000.0)
        self.assertAlmostEqual(cc["unbilled_amount"], 2500.0)
        self.assertEqual(cc["days_until_due"], 15)

        # Pay remaining Billed ₹3,000 -> Reminder clears, Unbilled ₹2,500 remains
        self.client.post(
            "/api/transactions",
            json={
                "date": "2027-01-02",
                "action_type": "transfer",
                "from_type": "wallet",
                "from_id": icici_id,
                "to_type": "wallet",
                "to_id": cc_id,
                "amount": 3000.0,
            },
        )
        dash = db.get_dashboard(as_of_date=date(2027, 1, 2), db_path=self.db_path)
        cc = next(w for w in dash["wallets"] if w["id"] == cc_id)["credit_card"]
        self.assertAlmostEqual(cc["billed_due"], 0.0)
        self.assertAlmostEqual(cc["unbilled_amount"], 2500.0)
        self.assertEqual(len(dash["card_reminders"]), 0)

        # Also test setting Prev. Billed Due & Prev. Unbilled on a new Credit Card
        r_cc2 = self.client.post(
            "/api/wallets",
            json={
                "name": "HDFC Card",
                "wallet_type": "credit_card",
                "credit_limit": 50000.0,
                "opening_billed": 4000.0,
                "opening_unbilled": 1500.0,
                "billing_day": 16,
                "due_days": 19,
            },
        )
        self.assertEqual(r_cc2.status_code, 201)
        cc2 = r_cc2.json()["credit_card"]
        self.assertAlmostEqual(cc2["billed_due"], 4000.0)
        self.assertAlmostEqual(cc2["unbilled_amount"], 1500.0)
        self.assertAlmostEqual(cc2["available_limit"], 44500.0)

        # Verify automatic date rollover on next statement date (16 Jan 2027):
        # All Dec unbilled amounts automatically roll into Jan 16 billed amount!
        cc2_id = r_cc2.json()["id"]
        self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-18",
                "action_type": "expense",
                "paid_by_type": "wallet",
                "wallet_id": cc2_id,
                "amount": 500.0,
                "category_name": "Food",
            },
        )
        dash_jan16 = db.get_dashboard(as_of_date=date(2027, 1, 16), db_path=self.db_path)
        cc2_jan = next(w for w in dash_jan16["wallets"] if w["id"] == cc2_id)["credit_card"]
        self.assertEqual(cc2_jan["last_bill_date"], "2027-01-16")
        self.assertEqual(cc2_jan["due_date"], "2027-02-04")
        self.assertAlmostEqual(cc2_jan["billed_due"], 6000.0)  # 4000 + 1500 + 500
        self.assertAlmostEqual(cc2_jan["unbilled_amount"], 0.0)

        self._assert_accounting_conservation("after credit card billing cycle test")

    # ------------------------------------------------------------------
    # 8. Lend / Borrow Tab Flow, Counterparty Balances & Conservation
    # ------------------------------------------------------------------
    def test_08_lend_and_borrow_flow(self) -> None:
        self._login()
        _, wallets, _ = self._meta_maps()

        # Create a brand-new counterparty (as Lend/Borrow tab allows typing a new name)
        p_new = self.client.post("/api/people", json={"name": "Rohit"}).json()
        rohit_id = p_new["id"]

        # Lend ₹2,000 from ICICI to Rohit -> ICICI -2000, Rohit +2000 (Receivable)
        r_lend = self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-16",
                "action_type": "transfer",
                "from_type": "wallet",
                "from_id": wallets["ICICI"],
                "to_type": "person",
                "to_id": rohit_id,
                "amount": 2000.0,
                "category_name": "Lend",
                "note": "Emergency loan",
            },
        )
        self.assertEqual(r_lend.status_code, 201)
        self.assertEqual(r_lend.json()["category_name"], "Lend")
        lend_id = r_lend.json()["id"]

        # Borrow ₹500 from Rohit into Cash -> Cash +500, Rohit net +1500
        r_borrow = self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-16",
                "action_type": "transfer",
                "from_type": "person",
                "from_id": rohit_id,
                "to_type": "wallet",
                "to_id": wallets["Cash"],
                "amount": 500.0,
                "category_name": "Borrow",
                "note": "Cab cash",
            },
        )
        self.assertEqual(r_borrow.status_code, 201)
        self.assertEqual(r_borrow.json()["category_name"], "Borrow")

        dash = self.client.get("/api/dashboard").json()
        w_bal = {w["name"]: w["balance"] for w in dash["wallets"]}
        p_bal = {p["name"]: p["balance"] for p in self.client.get("/api/people").json()}
        self.assertAlmostEqual(w_bal["ICICI"], -2000.0)
        self.assertAlmostEqual(w_bal["Cash"], 500.0)
        self.assertAlmostEqual(p_bal["Rohit"], 1500.0)
        self._assert_accounting_conservation("after lend & borrow")

        # Edit Lend from ₹2,000 to ₹1,200 via SBI -> ICICI rolls back to 0, SBI -1200, Rohit +700
        r_edit = self.client.put(
            f"/api/transactions/{lend_id}",
            json={
                "date": "2026-12-16",
                "action_type": "transfer",
                "from_type": "wallet",
                "from_id": wallets["SBI"],
                "to_type": "person",
                "to_id": rohit_id,
                "amount": 1200.0,
                "category_name": "Lend",
                "note": "Updated loan",
            },
        )
        self.assertEqual(r_edit.status_code, 200)
        w_bal = {w["name"]: w["balance"] for w in self.client.get("/api/dashboard").json()["wallets"]}
        p_bal = {p["name"]: p["balance"] for p in self.client.get("/api/people").json()}
        self.assertAlmostEqual(w_bal["ICICI"], 0.0)
        self.assertAlmostEqual(w_bal["SBI"], -1200.0)
        self.assertAlmostEqual(p_bal["Rohit"], 700.0)
        self._assert_accounting_conservation("after editing lend")

        # Test Case 1: Standard Borrow ("Cash / Bank Received") with fresh friend Priya
        p_priya = self.client.post("/api/people", json={"name": "Priya"}).json()
        priya_id = p_priya["id"]
        # Seed ICICI with ₹5,000 so bank balances are realistic before borrowing
        self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-17",
                "action_type": "income",
                "wallet_id": wallets["ICICI"],
                "amount": 5000.0,
                "category_name": "Salary",
                "note": "Seed balance",
            },
        )
        r_cash_borrow = self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-18",
                "action_type": "transfer",
                "from_type": "person",
                "from_id": priya_id,
                "to_type": "wallet",
                "to_id": wallets["SBI"],
                "amount": 1000.0,
                "category_name": "Borrow",
                "borrow_mode": "cash_bank",
                "note": "Direct UPI borrow",
            },
        )
        self.assertEqual(r_cash_borrow.status_code, 201)
        w_before_bill = {w["name"]: w["balance"] for w in self.client.get("/api/dashboard").json()["wallets"]}
        p_before_bill = {p["name"]: p["balance"] for p in self.client.get("/api/people").json()}
        self.assertAlmostEqual(w_before_bill["SBI"], -200.0)  # -1200 + 1000
        self.assertAlmostEqual(p_before_bill["Priya"], -1000.0)  # Payable ₹1,000
        self._assert_accounting_conservation("after standard cash_bank borrow")

        # Test Case 2: Friend Paid My Bill ("Liability Only — No Bank Credit")
        r_lib_borrow = self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-18",
                "action_type": "expense",
                "paid_by_type": "person",
                "paid_by_person_id": priya_id,
                "amount": 650.0,
                "category_name": "Food",
                "is_split": False,
                "borrow_mode": "liability_only",
                "note": "Dinner bill paid by friend",
            },
        )
        self.assertEqual(r_lib_borrow.status_code, 201)
        lib_tx = r_lib_borrow.json()
        self.assertEqual(lib_tx["borrow_mode"], "liability_only")
        self.assertIsNone(lib_tx["wallet_id"])
        lib_tx_id = lib_tx["id"]

        w_after_bill = {w["name"]: w["balance"] for w in self.client.get("/api/dashboard").json()["wallets"]}
        # Strictly guarantee ALL wallets (Bank, Card, Cash) remain 100% unchanged
        for wname, prev_bal in w_before_bill.items():
            self.assertAlmostEqual(w_after_bill[wname], prev_bal, msg=f"Wallet {wname} changed unexpectedly!")

        p_after_bill = {p["name"]: p["balance"] for p in self.client.get("/api/people").json()}
        self.assertAlmostEqual(p_after_bill["Priya"], -1650.0)  # -1000 - 650 combined payable
        self._assert_accounting_conservation("after friend-paid liability_only borrow")

        # Person ledger and search must reflect liability_only accurately
        ledger = self.client.get(f"/api/people/{priya_id}/ledger").json()
        self.assertAlmostEqual(ledger["person"]["balance"], -1650.0)
        lib_entry = next(e for e in ledger["entries"] if e["id"] == lib_tx_id)
        self.assertEqual(lib_entry["borrow_mode"], "liability_only")
        self.assertAlmostEqual(lib_entry["delta"], -650.0)
        self.assertIn("Liability only", lib_entry["summary"])
        search_res = self.client.get("/api/transactions?search=liability").json()
        self.assertTrue(any(t["id"] == lib_tx_id for t in search_res))

        # Test Case 3: Partial & Full Settlement of combined Payable against chosen Bank/Cash account
        r_part_settle = self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-18",
                "action_type": "transfer",
                "from_type": "wallet",
                "from_id": wallets["ICICI"],
                "to_type": "person",
                "to_id": priya_id,
                "amount": 500.0,
                "note": "Partial repayment",
            },
        )
        self.assertEqual(r_part_settle.status_code, 201)
        w_part = {w["name"]: w["balance"] for w in self.client.get("/api/dashboard").json()["wallets"]}
        p_part = {p["name"]: p["balance"] for p in self.client.get("/api/people").json()}
        self.assertAlmostEqual(w_part["ICICI"], 4500.0)  # 5000 - 500
        self.assertAlmostEqual(p_part["Priya"], -1150.0)  # -1650 + 500
        self._assert_accounting_conservation("after partial settlement of combined payable")

        r_full_settle = self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-18",
                "action_type": "transfer",
                "from_type": "wallet",
                "from_id": wallets["Cash"],
                "to_type": "person",
                "to_id": priya_id,
                "amount": 1150.0,
                "note": "Final repayment",
            },
        )
        self.assertEqual(r_full_settle.status_code, 201)
        w_full = {w["name"]: w["balance"] for w in self.client.get("/api/dashboard").json()["wallets"]}
        p_full = {p["name"]: p["balance"] for p in self.client.get("/api/people").json()}
        self.assertAlmostEqual(w_full["Cash"], -650.0)  # 500 - 1150
        self.assertAlmostEqual(p_full["Priya"], 0.0)
        self._assert_accounting_conservation("after full settlement of combined payable")

        # Edit & Delete rollback check on liability_only entry
        r_lib_edit = self.client.put(
            f"/api/transactions/{lib_tx_id}",
            json={
                "date": "2026-12-18",
                "action_type": "expense",
                "paid_by_type": "person",
                "paid_by_person_id": priya_id,
                "amount": 800.0,
                "category_name": "Food",
                "is_split": False,
                "borrow_mode": "liability_only",
                "note": "Updated dinner bill",
            },
        )
        self.assertEqual(r_lib_edit.status_code, 200)
        p_edited = {p["name"]: p["balance"] for p in self.client.get("/api/people").json()}
        self.assertAlmostEqual(p_edited["Priya"], -150.0)  # settled 1650 against 1800 total -> owes 150
        self._assert_accounting_conservation("after editing liability_only entry")

        r_lib_del = self.client.delete(f"/api/transactions/{lib_tx_id}")
        self.assertEqual(r_lib_del.status_code, 200)
        p_deleted = {p["name"]: p["balance"] for p in self.client.get("/api/people").json()}
        self.assertAlmostEqual(p_deleted["Priya"], 650.0)  # over-settled 1650 against 1000 loan
        self._assert_accounting_conservation("after deleting liability_only entry")

    def test_09_savings_and_reserves_isolation(self) -> None:
        self._login()
        _, wallets, _ = self._meta_maps()

        # Seed a real baseline across bank, card, income, expense, friend due, and investment
        self.client.post(
            "/api/transactions",
            json={"date": "2026-12-16", "action_type": "income", "wallet_id": wallets["ICICI"], "amount": 50000.0, "category_name": "Salary", "note": "Payday"},
        )
        self.client.post(
            "/api/transactions",
            json={"date": "2026-12-16", "action_type": "expense", "paid_by_type": "wallet", "wallet_id": wallets["SBI"], "amount": 1200.0, "category_name": "Food", "note": "Lunch", "is_split": False},
        )
        self.client.post(
            "/api/transactions",
            json={"date": "2026-12-16", "action_type": "invest_buy", "asset_type": "Silver", "asset_name": "Silver", "wallet_id": wallets["ICICI"], "amount": 5000.0, "quantity": 50.0, "note": "Bar"},
        )

        baseline_dash = self.client.get("/api/dashboard").json()
        baseline_people = self.client.get("/api/people").json()
        baseline_inv = self.client.get("/api/investments").json()
        baseline_txs = self.client.get("/api/transactions").json()

        # 1. Create Travel Fund (initial 5,000, target 20,000) & Emergency Reserve (target 50,000)
        r_g1 = self.client.post(
            "/api/reserves",
            json={"name": "Travel Fund", "target_amount": 20000.0, "initial_amount": 5000.0, "target_date": "2027-06-01", "notes": "Vacation"},
        )
        self.assertEqual(r_g1.status_code, 201)
        g1 = r_g1.json()
        self.assertAlmostEqual(g1["current_amount"], 5000.0)
        self.assertAlmostEqual(g1["remaining_amount"], 15000.0)
        self.assertAlmostEqual(g1["progress_pct"], 25.0)

        r_g2 = self.client.post(
            "/api/reserves",
            json={"name": "Emergency Reserve", "target_amount": 50000.0, "initial_amount": 0.0},
        )
        self.assertEqual(r_g2.status_code, 201)
        g2 = r_g2.json()

        # 2. Edit Travel Fund target & notes
        r_edit = self.client.put(
            f"/api/reserves/{g1['id']}",
            json={"name": "Travel Fund", "target_amount": 25000.0, "notes": "Summer vacation"},
        )
        self.assertEqual(r_edit.status_code, 200)
        self.assertAlmostEqual(r_edit.json()["target_amount"], 25000.0)

        # 3. Simulate Quick-Add "Add to Reserve / Savings" allocation deposit (+7,500 to Travel Fund, +10,000 to Emergency)
        r_dep1 = self.client.post(
            f"/api/reserves/{g1['id']}/entries",
            json={"date": "2026-12-16", "entry_type": "deposit", "amount": 7500.0, "note": "Dec savings"},
        )
        self.assertEqual(r_dep1.status_code, 201)
        r_dep2 = self.client.post(
            f"/api/reserves/{g2['id']}/entries",
            json={"date": "2026-12-16", "entry_type": "deposit", "amount": 10000.0, "note": "Bonus allocation"},
        )
        self.assertEqual(r_dep2.status_code, 201)

        # 4. Withdraw ₹2,500 from Travel Fund (5000 + 7500 - 2500 = 10,000 left)
        r_wd = self.client.post(
            f"/api/reserves/{g1['id']}/entries",
            json={"date": "2026-12-16", "entry_type": "withdrawal", "amount": 2500.0, "note": "Train tickets"},
        )
        self.assertEqual(r_wd.status_code, 201)
        wd_id = r_wd.json()["id"]

        # Over-withdrawal must fail
        r_over = self.client.post(
            f"/api/reserves/{g1['id']}/entries",
            json={"date": "2026-12-16", "entry_type": "withdrawal", "amount": 15000.0, "note": "Too high"},
        )
        self.assertEqual(r_over.status_code, 400)

        # Verify overview summary & entries
        ov = self.client.get("/api/reserves").json()
        self.assertEqual(ov["summary"]["goal_count"], 2)
        self.assertAlmostEqual(ov["summary"]["total_reserved"], 20000.0)
        self.assertAlmostEqual(ov["summary"]["total_target"], 75000.0)
        res_by_id = {x["id"]: x for x in ov["reserves"]}
        self.assertAlmostEqual(res_by_id[g1["id"]]["current_amount"], 10000.0)
        self.assertAlmostEqual(res_by_id[g1["id"]]["remaining_amount"], 15000.0)
        self.assertAlmostEqual(res_by_id[g1["id"]]["progress_pct"], 40.0)
        self.assertAlmostEqual(res_by_id[g2["id"]]["current_amount"], 10000.0)

        # Verify /api/meta includes active reserves for Quick-Add dropdown
        meta = self.client.get("/api/meta").json()
        self.assertEqual(len(meta["reserves"]), 2)

        # 5. CRITICAL ISOLATION CHECK: Core financials must be 100% IDENTICAL to baseline
        after_dash = self.client.get("/api/dashboard").json()
        after_people = self.client.get("/api/people").json()
        after_inv = self.client.get("/api/investments").json()
        after_txs = self.client.get("/api/transactions").json()
        self.assertEqual(after_dash, baseline_dash)
        self.assertEqual(after_people, baseline_people)
        self.assertEqual(after_inv, baseline_inv)
        self.assertEqual(after_txs, baseline_txs)

        # 6. Delete withdrawal entry and delete Emergency goal cleanly
        self.assertEqual(self.client.delete(f"/api/reserves/entries/{wd_id}").status_code, 200)
        self.assertEqual(self.client.delete(f"/api/reserves/{g2['id']}").status_code, 200)
        ov2 = self.client.get("/api/reserves").json()
        self.assertEqual(ov2["summary"]["goal_count"], 1)
        self.assertAlmostEqual(ov2["summary"]["total_reserved"], 12500.0)

        # 7. Optional Bank / Cash Wallet Funding & Withdrawal Return for Goals & Reserves
        _, wallets, _ = self._meta_maps()
        cash_id = wallets["Cash"]
        icici_id = wallets["ICICI"]
        sbi_id = wallets["SBI"]
        cc_id = wallets["Axis Bank Credit Card"]

        before_w = {w["name"]: w["balance"] for w in self.client.get("/api/dashboard").json()["wallets"]}

        # Reject credit card as reserve wallet source
        r_cc_bad = self.client.post(
            "/api/reserves",
            json={"name": "Bad CC Reserve", "initial_amount": 500.0, "wallet_id": cc_id},
        )
        self.assertEqual(r_cc_bad.status_code, 400)

        # Create goal funded initially from Cash (₹1,000)
        r_g3 = self.client.post(
            "/api/reserves",
            json={"name": "Gadget Fund", "target_amount": 5000.0, "initial_amount": 1000.0, "wallet_id": cash_id},
        )
        self.assertEqual(r_g3.status_code, 201)
        g3 = r_g3.json()
        self.assertAlmostEqual(g3["current_amount"], 1000.0)

        mid_w1 = {w["name"]: w["balance"] for w in self.client.get("/api/dashboard").json()["wallets"]}
        self.assertAlmostEqual(mid_w1["Cash"], round(before_w["Cash"] - 1000.0, 2))
        self.assertAlmostEqual(mid_w1["ICICI"], before_w["ICICI"])

        # Add deposit ₹500 from ICICI
        r_wdep = self.client.post(
            f"/api/reserves/{g3['id']}/entries",
            json={"date": "2026-12-17", "entry_type": "deposit", "amount": 500.0, "wallet_id": icici_id, "note": "From ICICI"},
        )
        self.assertEqual(r_wdep.status_code, 201)
        self.assertEqual(r_wdep.json()["wallet_name"], "ICICI")
        mid_w2 = {w["name"]: w["balance"] for w in self.client.get("/api/dashboard").json()["wallets"]}
        self.assertAlmostEqual(mid_w2["ICICI"], round(before_w["ICICI"] - 500.0, 2))

        # Withdraw ₹400 back into SBI
        r_wwd = self.client.post(
            f"/api/reserves/{g3['id']}/entries",
            json={"date": "2026-12-18", "entry_type": "withdrawal", "amount": 400.0, "wallet_id": sbi_id, "note": "Back to SBI"},
        )
        self.assertEqual(r_wwd.status_code, 201)
        self.assertEqual(r_wwd.json()["wallet_name"], "SBI")
        mid_w3 = {w["name"]: w["balance"] for w in self.client.get("/api/dashboard").json()["wallets"]}
        self.assertAlmostEqual(mid_w3["SBI"], round(before_w["SBI"] + 400.0, 2))

        # Link an initially isolated deposit to Cash via PATCH, then switch to ICICI, then back to isolated
        r_isodep = self.client.post(
            f"/api/reserves/{g3['id']}/entries",
            json={"date": "2026-12-19", "entry_type": "deposit", "amount": 250.0, "note": "Link later"},
        )
        self.assertEqual(r_isodep.status_code, 201)
        iso_eid = r_isodep.json()["id"]
        self.assertIsNone(r_isodep.json()["wallet_id"])

        # Reject credit card on PATCH
        self.assertEqual(
            self.client.patch(f"/api/reserves/entries/{iso_eid}", json={"wallet_id": cc_id}).status_code,
            400,
        )

        # Link to Cash -> Cash drops another ₹250
        r_link_cash = self.client.patch(f"/api/reserves/entries/{iso_eid}", json={"wallet_id": cash_id})
        self.assertEqual(r_link_cash.status_code, 200)
        self.assertEqual(r_link_cash.json()["wallet_name"], "Cash")
        w_after_link = {w["name"]: w["balance"] for w in self.client.get("/api/dashboard").json()["wallets"]}
        self.assertAlmostEqual(w_after_link["Cash"], round(before_w["Cash"] - 1250.0, 2))

        # Switch to SBI -> Cash restored (+250), SBI debited (-250)
        r_link_sbi = self.client.patch(f"/api/reserves/entries/{iso_eid}", json={"wallet_id": sbi_id})
        self.assertEqual(r_link_sbi.status_code, 200)
        w_after_switch = {w["name"]: w["balance"] for w in self.client.get("/api/dashboard").json()["wallets"]}
        self.assertAlmostEqual(w_after_switch["Cash"], round(before_w["Cash"] - 1000.0, 2))
        self.assertAlmostEqual(w_after_switch["SBI"], round(before_w["SBI"] + 150.0, 2))

        # Expenses & Income counts remain untouched by reserve transfers
        txs_after_res = self.client.get("/api/transactions").json()
        self.assertEqual(txs_after_res, baseline_txs)

        # Manual reserve transfers do NOT generate notifications (strict automated-only rule)
        notifs = self.client.get("/api/notifications").json()["notifications"]
        self.assertFalse(any("Reserve Transfer" in n["title"] for n in notifs))

        # Delete goal cascades entries and cleanly restores Cash, ICICI, and SBI balances
        self.assertEqual(self.client.delete(f"/api/reserves/{g3['id']}").status_code, 200)
        restored_w = {w["name"]: w["balance"] for w in self.client.get("/api/dashboard").json()["wallets"]}
        self.assertAlmostEqual(restored_w["Cash"], before_w["Cash"])
        self.assertAlmostEqual(restored_w["ICICI"], before_w["ICICI"])
        self.assertAlmostEqual(restored_w["SBI"], before_w["SBI"])
        self.assertEqual(self.client.get("/api/dashboard").json(), baseline_dash)

    # ------------------------------------------------------------------
    # 10. Postgres SQL Translator, Row Wrapper & Cloud Storage Detection
    # ------------------------------------------------------------------
    def test_10_postgres_sql_adapter_and_ddl(self) -> None:
        # ? inside string literal stays literal; outside becomes %s
        pg_sql, wants_id = db._translate_sql_for_postgres(
            "INSERT INTO transactions (date, action_type, amount, note) VALUES (?, ?, ?, 'What?')"
        )
        self.assertTrue(wants_id)
        self.assertIn("VALUES (%s, %s, %s, 'What?')", pg_sql)
        self.assertTrue(pg_sql.endswith("RETURNING id"))

        # INSERT OR IGNORE -> ON CONFLICT DO NOTHING without RETURNING
        pg_ign, wants_ign = db._translate_sql_for_postgres(
            "INSERT OR IGNORE INTO app_settings (key, value) VALUES (?, ?)"
        )
        self.assertFalse(wants_ign)
        self.assertIn("ON CONFLICT DO NOTHING", pg_ign)

        # INSERT OR REPLACE INTO app_settings -> ON CONFLICT (key) DO UPDATE
        pg_rep, wants_rep = db._translate_sql_for_postgres(
            "INSERT OR REPLACE INTO app_settings (key, value) VALUES ('theme', ?)"
        )
        self.assertFalse(wants_rep)
        self.assertIn("ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", pg_rep)

        # COLLATE NOCASE + LIKE translation
        pg_q, _ = db._translate_sql_for_postgres(
            "SELECT * FROM people WHERE name LIKE ? ORDER BY name COLLATE NOCASE ASC"
        )
        self.assertIn("ILIKE %s", pg_q)
        self.assertIn("LOWER(name) ASC", pg_q)

        # DDL conversion
        ddl = db._ddl_for_postgres("CREATE TABLE t (id INTEGER PRIMARY KEY AUTOINCREMENT, amt REAL NOT NULL)")
        self.assertIn("SERIAL PRIMARY KEY", ddl)
        self.assertIn("DOUBLE PRECISION NOT NULL", ddl)

        # _PgRow compatibility with sqlite3.Row
        row = db._PgRow(["id", "name", "balance"], [7, "ICICI", 1234.56])
        self.assertEqual(row["id"], 7)
        self.assertEqual(row[1], "ICICI")
        self.assertEqual(dict(row), {"id": 7, "name": "ICICI", "balance": 1234.56})

        # Storage mode detection
        old_fin = os.environ.pop("FINANCE_DB_PATH", None)
        old_db = os.environ.get("DATABASE_URL")
        try:
            os.environ["DATABASE_URL"] = "postgresql://user:pass@db.example.com:5432/fin?sslmode=require"
            info = db.get_storage_info()
            self.assertEqual(info["mode"], "postgres")
            self.assertEqual(info["persistent"], "1")
            self.assertIn("db.example.com", info["label"])
        finally:
            if old_db is None:
                os.environ.pop("DATABASE_URL", None)
            else:
                os.environ["DATABASE_URL"] = old_db
            if old_fin is not None:
                os.environ["FINANCE_DB_PATH"] = old_fin

    # ------------------------------------------------------------------
    # 11. Stateless Multi-Container Session Fallback (Vercel Serverless)
    # ------------------------------------------------------------------
    def test_11_stateless_session_across_containers(self) -> None:
        old_secret = os.environ.get("SESSION_SECRET")
        db_b = Path(self._tmp_dir.name) / "container_b.db"
        db.init_db(db_b)
        try:
            os.environ["SESSION_SECRET"] = "test-stateless-session-secret-key"
            res = db.authenticate_and_create_session("1234", user_id="admin", remember=True, db_path=self.db_path)
            self.assertIsNotNone(res)
            token, _ = res
            self.assertTrue(token.startswith("pf2."))

            # Simulate a separate serverless container with fresh /tmp DB (sessions table empty)
            self.assertTrue(db.validate_session(token, db_path=db_b))

            # Explicit revocation on container A still blocks token on container A
            db.revoke_session(token, db_path=self.db_path)
            self.assertFalse(db.validate_session(token, db_path=self.db_path))

            # Changing password invalidates old stateless token across all containers
            db.update_credentials("1234", new_password="newpass99", db_path=db_b)
            self.assertFalse(db.validate_session(token, db_path=db_b))
        finally:
            if old_secret is None:
                os.environ.pop("SESSION_SECRET", None)
            else:
                os.environ["SESSION_SECRET"] = old_secret

    # ------------------------------------------------------------------
    # 12. First-Party Vercel Private Blob SQLite Sync (Mocked SDK)
    # ------------------------------------------------------------------
    def test_12_vercel_blob_sync_flow(self) -> None:
        import types
        from unittest.mock import patch
        from vercel.blob import BlobNotFoundError, HeadResult, GetResult, PutResult
        from datetime import datetime, timezone

        remote_store: dict[str, dict] = {}
        etag_counter = [0]

        def fake_head(pathname: str) -> HeadResult:
            if pathname not in remote_store:
                raise BlobNotFoundError("not found")
            item = remote_store[pathname]
            return HeadResult(
                url=f"https://mock.private.blob.vercel-storage.com/{pathname}",
                download_url=f"https://mock.private.blob.vercel-storage.com/{pathname}",
                pathname=pathname,
                size=len(item["body"]),
                etag=item["etag"],
                uploaded_at=datetime.now(timezone.utc),
                content_type="application/x-sqlite3",
                content_disposition="inline",
                cache_control="max-age=0",
            )

        def fake_get(url_or_path: str, *, access: str) -> GetResult:
            # Support both full URL and pathname lookup
            item = None
            for k, v in remote_store.items():
                if url_or_path == k or url_or_path.endswith("/" + k):
                    item = v
                    break
            assert item is not None, f"Blob not found: {url_or_path}"
            meta = types.SimpleNamespace(etag=item["etag"])
            return GetResult(metadata=meta, body=item["body"])

        def fake_put(pathname: str, body: bytes, *, access: str, **kwargs) -> PutResult:
            assert access == "private"
            etag_counter[0] += 1
            etag = f"etag-{etag_counter[0]}"
            remote_store[pathname] = {
                "body": bytes(body),
                "etag": etag,
                "uploaded_at": datetime.now(timezone.utc),
            }
            return PutResult(
                url=f"https://mock.private.blob.vercel-storage.com/{pathname}",
                download_url=f"https://mock.private.blob.vercel-storage.com/{pathname}",
                pathname=pathname,
                content_type="application/x-sqlite3",
                content_disposition="inline",
                etag=etag,
            )

        def fake_query(*, prefix: str | None = None, page_size: int | None = None, cursor: str | None = None):
            from vercel.blob import ListBlob
            out = []
            for k, v in remote_store.items():
                if not prefix or k.startswith(prefix):
                    out.append(
                        ListBlob(
                            url=f"https://mock.private.blob.vercel-storage.com/{k}",
                            download_url=f"https://mock.private.blob.vercel-storage.com/{k}",
                            pathname=k,
                            size=len(v["body"]),
                            uploaded_at=v["uploaded_at"],
                            etag=v["etag"],
                        )
                    )
            return iter(out)

        def fake_delete(url_or_paths, *, if_match: str | None = None) -> None:
            items = [url_or_paths] if isinstance(url_or_paths, str) else list(url_or_paths)
            for u in items:
                for k in list(remote_store.keys()):
                    if u == k or u.endswith("/" + k):
                        remote_store.pop(k, None)

        fake_sdk = types.SimpleNamespace(
            head_blob=fake_head,
            get_blob=fake_get,
            put_blob=fake_put,
            query_blobs=fake_query,
            delete_blob=fake_delete,
        )
        container_a_db = Path(self._tmp_dir.name) / "blob_a.db"
        container_b_db = Path(self._tmp_dir.name) / "blob_b.db"

        old_fin = os.environ.pop("FINANCE_DB_PATH", None)
        old_tok = os.environ.get("BLOB_READ_WRITE_TOKEN")
        old_state = dict(db._BLOB_STATE)
        try:
            os.environ["BLOB_READ_WRITE_TOKEN"] = "vercel_blob_rw_mock_token"
            db._BLOB_STATE.update({"pathname": None, "etag": None, "last_head_ts": 0.0, "suppress_sync": 0})

            with patch.object(db, "_blob_sdk", return_value=(fake_sdk, BlobNotFoundError)):
                with patch.object(db, "get_db_path", return_value=container_a_db):
                    info = db.get_storage_info()
                    self.assertEqual(info["mode"], "vercel_blob")
                    self.assertEqual(info["persistent"], "1")
                    db.init_db()
                    # Restore existing populated test DB into Blob
                    db.create_person("BlobTestFriend")
                    self.assertTrue(any(k.startswith(db._BLOB_SNAPSHOT_PREFIX) for k in remote_store))
                    state_a = dict(db._BLOB_STATE)

                # Simulate fresh cold container B with empty disk pulling from Blob
                db._BLOB_STATE.update({"pathname": None, "etag": None, "last_head_ts": 0.0, "suppress_sync": 0})
                with patch.object(db, "get_db_path", return_value=container_b_db):
                    db.sync_blob_for_request(force_head=True)
                    people_b = [p["name"] for p in db.get_people()]
                    self.assertIn("BlobTestFriend", people_b)

                    # Also verify a credit card split expense written from B updates A immediately
                    wallets_b = {w["name"]: w["id"] for w in db.get_wallets()}
                    people_map_b = {p["name"]: p["id"] for p in db.get_people()}
                    db.create_transaction({
                        "date": "2026-12-17",
                        "action_type": "expense",
                        "paid_by_type": "wallet",
                        "wallet_id": wallets_b["Axis Bank Credit Card"],
                        "amount": 900.0,
                        "category_name": "Food",
                        "is_split": True,
                        "split_mode": "equal",
                        "include_me": True,
                        "splits": [
                            {"person_id": people_map_b["Garvit"], "share_amount": 300.0},
                            {"person_id": people_map_b["Hriday"], "share_amount": 300.0},
                        ],
                    })

                # Restore Container A's own in-memory state (separate serverless instance past read TTL)
                state_a["last_head_ts"] = 0.0
                db._BLOB_STATE.update(state_a)
                with patch.object(db, "get_db_path", return_value=container_a_db):
                    db.sync_blob_for_request(force_head=False)
                    dash_a = db.get_dashboard()
                    cc_a = next(w for w in dash_a["wallets"] if w["name"] == "Axis Bank Credit Card")
                    p_a = {p["name"]: p["balance"] for p in db.get_people()}
                    self.assertAlmostEqual(cc_a["balance"], -900.0)
                    self.assertAlmostEqual(p_a["Garvit"], 300.0)
                    self.assertAlmostEqual(p_a["Hriday"], 300.0)

                # Verify legacy finledger/finance.db fallback works when no finledger/db/* snapshots exist
                latest_snap = max(
                    (k for k in remote_store if k.startswith(db._BLOB_SNAPSHOT_PREFIX)),
                    key=lambda k: (remote_store[k]["uploaded_at"], k),
                )
                legacy_body = remote_store[latest_snap]["body"]
                for k in list(remote_store.keys()):
                    remote_store.pop(k, None)
                remote_store[db._BLOB_PATHNAME] = {
                    "body": legacy_body,
                    "etag": "etag-legacy",
                    "uploaded_at": datetime.now(timezone.utc),
                }
                legacy_db = Path(self._tmp_dir.name) / "blob_legacy.db"
                db._BLOB_STATE.update({"pathname": None, "etag": None, "last_head_ts": 0.0, "suppress_sync": 0})
                with patch.object(db, "get_db_path", return_value=legacy_db):
                    db.sync_blob_for_request(force_head=False)
                    p_legacy = {p["name"]: p["balance"] for p in db.get_people()}
                    self.assertIn("BlobTestFriend", p_legacy)
                    self.assertAlmostEqual(p_legacy["Garvit"], 300.0)

            # Verify graceful local fallback when Vercel Blob store is suspended (zero 500/save failure)
            from vercel.blob.errors import BlobStoreSuspendedError

            def suspended_op(*_args, **_kwargs):
                raise BlobStoreSuspendedError("Store is suspended")

            suspended_sdk = types.SimpleNamespace(
                head_blob=suspended_op,
                get_blob=suspended_op,
                put_blob=suspended_op,
                query_blobs=suspended_op,
                delete_blob=suspended_op,
            )
            db._BLOB_STATE.update({
                "pathname": None,
                "etag": None,
                "last_head_ts": 0.0,
                "suppress_sync": 0,
                "push_count": 0,
                "suspended_error": None,
                "suspended_ts": 0.0,
            })
            with patch.object(db, "_blob_sdk", return_value=(suspended_sdk, BlobNotFoundError)):
                with patch.object(db, "get_db_path", return_value=container_a_db):
                    db.sync_blob_for_request(force_head=False)
                    susp_info = db.get_storage_info()
                    self.assertEqual(susp_info["mode"], "blob_suspended")
                    self.assertEqual(susp_info["persistent"], "0")
                    cc_w = next(w for w in db.get_wallets() if w["wallet_type"] == "credit_card")
                    updated_cc = db.update_wallet(
                        cc_w["id"],
                        credit_limit=42000.0,
                        opening_billed=25198.17,
                        opening_unbilled=0.0,
                        billing_day=16,
                        due_days=19,
                    )
                    self.assertAlmostEqual(updated_cc["credit_limit"], 42000.0)
                    self.assertAlmostEqual(updated_cc["opening_billed"], 25198.17)
        finally:
            db._BLOB_STATE.update(old_state)
            if old_tok is None:
                os.environ.pop("BLOB_READ_WRITE_TOKEN", None)
            else:
                os.environ["BLOB_READ_WRITE_TOKEN"] = old_tok
            if old_fin is not None:
                os.environ["FINANCE_DB_PATH"] = old_fin

    # ------------------------------------------------------------------
    # 13. Recurring Monthly Bills & Auto-Due Tracking
    # ------------------------------------------------------------------
    def test_13_recurring_monthly_bills_and_dues(self) -> None:
        self._login()
        _, wallets, _ = self._meta_maps()

        # Seed SBI bank balance & a credit card billed due to verify unified Dashboard reminders
        self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-01",
                "action_type": "income",
                "wallet_id": wallets["SBI"],
                "amount": 30000.0,
                "category_name": "Salary",
                "note": "Monthly Salary",
            },
        )
        self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-10",
                "action_type": "expense",
                "paid_by_type": "wallet",
                "wallet_id": wallets["Axis Bank Credit Card"],
                "amount": 2500.0,
                "category_name": "Shopping",
                "note": "Card purchase",
                "is_split": False,
            },
        )

        # Test Case 1: Auto-Due & Overdue Detection evaluated on as_of=2026-12-18
        r_wifi = self.client.post(
            "/api/bills?as_of=2026-12-18",
            json={
                "name": "JioFiber Broadband",
                "amount": 999.0,
                "gen_day": 15,
                "due_day": 22,
                "default_wallet_id": wallets["SBI"],
                "category_name": "Bills",
                "note": "300Mbps plan",
            },
        )
        self.assertEqual(r_wifi.status_code, 201, r_wifi.text)
        wifi = r_wifi.json()
        self.assertEqual(wifi["status"], "due")
        self.assertEqual(wifi["days_until_due"], 4)
        self.assertEqual(wifi["status_badge"], "Due in 4 days")

        r_rent = self.client.post(
            "/api/bills?as_of=2026-12-18",
            json={
                "name": "Apartment Rent",
                "amount": 12000.0,
                "gen_day": 1,
                "due_day": 10,
                "default_wallet_id": wallets["ICICI"],
                "category_name": "Rent",
                "note": "Flat 302",
            },
        )
        self.assertEqual(r_rent.status_code, 201)
        rent = r_rent.json()
        self.assertEqual(rent["status"], "overdue")
        self.assertEqual(rent["days_overdue"], 8)

        r_gym = self.client.post(
            "/api/bills?as_of=2026-12-18",
            json={
                "name": "Gym Membership",
                "amount": 1500.0,
                "gen_day": 24,
                "due_day": 28,
                "default_wallet_id": wallets["Cash"],
                "category_name": "Other",
            },
        )
        self.assertEqual(r_gym.status_code, 201)
        self.assertEqual(r_gym.json()["status"], "upcoming")

        dash = self.client.get("/api/dashboard?as_of=2026-12-18").json()
        # Both Credit Card billed due and Recurring Bills due/overdue surface together
        self.assertTrue(any(c["name"] == "Axis Bank Credit Card" for c in dash["card_reminders"]))
        rem_names = {b["name"]: b["status"] for b in dash["bill_reminders"]}
        self.assertEqual(rem_names, {"Apartment Rent": "overdue", "JioFiber Broadband": "due"})
        self.assertAlmostEqual(dash["bills_summary"]["total_due_now"], 12999.0)
        self.assertAlmostEqual(dash["bills_summary"]["upcoming_total"], 1500.0)

        # Test Case 2: One-Click "Pay Now" updates wallet, Ledger History, marks cycle Paid & blocks duplicates
        r_pay_wifi = self.client.post(
            f"/api/bills/{wifi['id']}/pay?as_of=2026-12-18",
            json={
                "wallet_id": wallets["SBI"],
                "amount": 1050.0,
                "paid_date": "2026-12-18",
                "category_name": "Bills",
                "note": "JioFiber with GST",
            },
        )
        self.assertEqual(r_pay_wifi.status_code, 201, r_pay_wifi.text)
        pay_data = r_pay_wifi.json()
        self.assertEqual(pay_data["bill"]["status"], "paid")
        self.assertTrue(pay_data["bill"]["is_paid_cycle"])
        wifi_tx_id = pay_data["transaction"]["id"]

        # Duplicate payment in the same cycle must fail cleanly
        r_dup = self.client.post(
            f"/api/bills/{wifi['id']}/pay?as_of=2026-12-19",
            json={"wallet_id": wallets["SBI"]},
        )
        self.assertEqual(r_dup.status_code, 400)

        dash_after_pay = self.client.get("/api/dashboard?as_of=2026-12-18").json()
        w_bal = {w["name"]: w["balance"] for w in dash_after_pay["wallets"]}
        self.assertAlmostEqual(w_bal["SBI"], 28950.0)  # 30000 - 1050
        self.assertEqual(len(dash_after_pay["bill_reminders"]), 1)  # Only Rent remains due/overdue
        self.assertAlmostEqual(dash_after_pay["bills_summary"]["total_due_now"], 12000.0)
        self._assert_accounting_conservation("after paying recurring bill via bank")

        # Deleting the transaction in History reverts the bill cleanly to unpaid ('due')
        self.assertEqual(self.client.delete(f"/api/transactions/{wifi_tx_id}").status_code, 200)
        bills_after_del = self.client.get("/api/bills?as_of=2026-12-18").json()
        wifi_reverted = next(b for b in bills_after_del["bills"] if b["id"] == wifi["id"])
        self.assertEqual(wifi_reverted["status"], "due")
        self.assertFalse(wifi_reverted["is_paid_cycle"])

        # Re-pay via Credit Card and confirm Credit Card liability increases cleanly
        r_pay_cc = self.client.post(
            f"/api/bills/{wifi['id']}/pay?as_of=2026-12-18",
            json={"wallet_id": wallets["Axis Bank Credit Card"], "paid_date": "2026-12-18"},
        )
        self.assertEqual(r_pay_cc.status_code, 201)
        cc_wallet = next(w for w in self.client.get("/api/dashboard?as_of=2026-12-18").json()["wallets"] if w["name"] == "Axis Bank Credit Card")
        self.assertAlmostEqual(cc_wallet["balance"], -3499.0)  # -2500 - 999
        self._assert_accounting_conservation("after paying recurring bill via Credit Card")

        # Test Case 3: Shorter-month clamping (28/29/30/31) & next-cycle rollover
        r_month_end = self.client.post(
            "/api/bills?as_of=2026-02-28",
            json={
                "name": "Month-End Server Rent",
                "amount": 500.0,
                "gen_day": 31,
                "due_day": 31,
                "default_wallet_id": wallets["Cash"],
                "category_name": "Bills",
            },
        )
        self.assertEqual(r_month_end.status_code, 201)
        me_feb = r_month_end.json()
        self.assertEqual(me_feb["gen_date"], "2026-02-28")
        self.assertEqual(me_feb["due_date"], "2026-02-28")
        self.assertEqual(me_feb["status"], "due")
        self.assertEqual(me_feb["status_badge"], "Due Today")

        # Leap year Feb 2024 clamps day 31 -> 2024-02-29; April 2026 clamps day 31 -> 2026-04-30
        feb_leap = next(b for b in self.client.get("/api/bills?as_of=2024-02-29").json()["bills"] if b["id"] == me_feb["id"])
        self.assertEqual(feb_leap["gen_date"], "2024-02-29")
        self.assertEqual(feb_leap["due_date"], "2024-02-29")
        apr_2026 = next(b for b in self.client.get("/api/bills?as_of=2026-04-29").json()["bills"] if b["id"] == me_feb["id"])
        self.assertEqual(apr_2026["gen_date"], "2026-04-30")
        self.assertEqual(apr_2026["due_date"], "2026-04-30")
        self.assertEqual(apr_2026["status"], "upcoming")

        # Cross-month cycle (gen_day=25, due_day=5): paid Dec cycle stays paid in early Jan, resets Jan 25!
        r_cross = self.client.post(
            "/api/bills?as_of=2026-12-28",
            json={
                "name": "Cross-Month Electricity",
                "amount": 1800.0,
                "gen_day": 25,
                "due_day": 5,
                "default_wallet_id": wallets["SBI"],
                "category_name": "Bills",
            },
        )
        cross_id = r_cross.json()["id"]
        self.assertEqual(r_cross.json()["cycle_key"], "2026-12")
        self.assertEqual(r_cross.json()["due_date"], "2027-01-05")
        self.assertEqual(r_cross.json()["status"], "due")

        self.client.post(
            f"/api/bills/{cross_id}/pay?as_of=2027-01-02",
            json={"wallet_id": wallets["SBI"], "paid_date": "2027-01-02"},
        )
        jan10 = next(b for b in self.client.get("/api/bills?as_of=2027-01-10").json()["bills"] if b["id"] == cross_id)
        self.assertEqual(jan10["cycle_key"], "2026-12")
        self.assertEqual(jan10["status"], "paid")
        jan25 = next(b for b in self.client.get("/api/bills?as_of=2027-01-25").json()["bills"] if b["id"] == cross_id)
        self.assertEqual(jan25["cycle_key"], "2027-01")
        self.assertEqual(jan25["due_date"], "2027-02-05")
        self.assertEqual(jan25["status"], "due")

        # Rent example: Created on 2026-12-18 IST with Gen 26th -> Payable 2nd of Next Month
        # Must NOT show phantom Dec 2 overdue from before creation; shows Upcoming Dec 26 -> Due Jan 2!
        from datetime import datetime, timezone
        from unittest.mock import patch

        with patch.object(db, "_utc_now", return_value=datetime(2026, 12, 17, 21, 20, 0, tzinfo=timezone.utc)):
            r_rent_nm = self.client.post(
                "/api/bills",
                json={
                    "name": "Rent 26th-2nd",
                    "amount": 15000.0,
                    "gen_day": 26,
                    "due_day": 2,
                    "due_next_month": True,
                    "default_wallet_id": wallets["ICICI"],
                    "category_name": "Rent",
                },
            )
            self.assertEqual(r_rent_nm.status_code, 201)
            rb = r_rent_nm.json()
            self.assertTrue(rb["due_next_month"])
            self.assertEqual(rb["cycle_key"], "2026-12")
            self.assertEqual(rb["gen_date"], "2026-12-26")
            self.assertEqual(rb["due_date"], "2027-01-02")
            self.assertEqual(rb["status"], "upcoming")
            self.assertEqual(rb["days_until_gen"], 8)

            dec26 = next(b for b in self.client.get("/api/bills?as_of=2026-12-26").json()["bills"] if b["id"] == rb["id"])
            self.assertEqual(dec26["status"], "due")
            self.assertEqual(dec26["days_until_due"], 7)

            jan02 = next(b for b in self.client.get("/api/bills?as_of=2027-01-02").json()["bills"] if b["id"] == rb["id"])
            self.assertEqual(jan02["status"], "due")
            self.assertEqual(jan02["status_badge"], "Due Today")

            jan03 = next(b for b in self.client.get("/api/bills?as_of=2027-01-03").json()["bills"] if b["id"] == rb["id"])
            self.assertEqual(jan03["status"], "overdue")
            self.assertEqual(jan03["days_overdue"], 1)

            # Explicit due_next_month=True even when due_day == gen_day (e.g. 5th -> 5th of Next Month)
            r_same_day_nm = self.client.post(
                "/api/bills?as_of=2026-12-18",
                json={
                    "name": "30-Day Utility",
                    "amount": 1200.0,
                    "gen_day": 5,
                    "due_day": 5,
                    "due_next_month": True,
                },
            )
            self.assertEqual(r_same_day_nm.status_code, 201)
            sd_bill = r_same_day_nm.json()
            self.assertTrue(sd_bill["due_next_month"])
            self.assertEqual(sd_bill["gen_date"], "2026-12-05")
            self.assertEqual(sd_bill["due_date"], "2027-01-05")
            self.assertEqual(sd_bill["status"], "due")

        # Pause, Resume, Edit & Delete recurring bill
        r_pause = self.client.patch(f"/api/bills/{r_gym.json()['id']}?as_of=2026-12-25", json={"is_paused": True})
        self.assertEqual(r_pause.status_code, 200)
        self.assertEqual(r_pause.json()["status"], "paused")
        self.assertEqual(
            self.client.patch(f"/api/bills/{r_gym.json()['id']}?as_of=2026-12-25", json={"is_paused": False}).json()["status"],
            "due",
        )
        self.assertEqual(self.client.delete(f"/api/bills/{r_gym.json()['id']}").status_code, 200)

    # ------------------------------------------------------------------
    # 14. IST (UTC+05:30) Date & Due-Date Rollover Consistency
    # ------------------------------------------------------------------
    def test_14_ist_timezone_consistency(self) -> None:
        from datetime import datetime, timezone
        from unittest.mock import patch

        self._login()
        _, wallets, _ = self._meta_maps()

        # Setup Credit Card billed on 16th Dec -> due 4th Jan (19 days after 16th)
        cc_id = wallets["Axis Bank Credit Card"]
        self.client.patch(
            f"/api/wallets/{cc_id}",
            json={
                "credit_limit": 42000.0,
                "billing_day": 16,
                "due_days": 19,
                "opening_billed": 10000.0,
                "opening_unbilled": 0.0,
                "opening_balance": -10000.0,
            },
        )
        # Recurring bill generating on 18th & another overdue after 17th
        self.client.post(
            "/api/bills",
            json={"name": "IST 18th Bill", "amount": 500.0, "gen_day": 18, "due_day": 20},
        )
        self.client.post(
            "/api/bills",
            json={"name": "IST 17th Overdue Bill", "amount": 300.0, "gen_day": 10, "due_day": 17},
        )

        # Simulate Vercel server clock in UTC: 2026-12-17 21:07 UTC == 2026-12-18 02:37 IST!
        fake_utc = datetime(2026, 12, 17, 21, 7, 0, tzinfo=timezone.utc)
        with patch.object(db, "_utc_now", return_value=fake_utc):
            self.assertEqual(db._today_str(), "2026-12-18")
            self.assertEqual(db._ist_today().isoformat(), "2026-12-18")

            dash = self.client.get("/api/dashboard").json()
            cc = next(w for w in dash["wallets"] if w["name"] == "Axis Bank Credit Card")["credit_card"]
            # From 2026-12-18 IST to 2027-01-04 is 17 days (NOT 18 days from UTC 2026-12-17)
            self.assertEqual(cc["due_date"], "2027-01-04")
            self.assertEqual(cc["days_until_due"], 17)

            bills_map = {b["name"]: b for b in self.client.get("/api/bills").json()["bills"]}
            self.assertEqual(bills_map["IST 18th Bill"]["status"], "due")
            self.assertEqual(bills_map["IST 18th Bill"]["days_until_due"], 2)
            self.assertEqual(bills_map["IST 17th Overdue Bill"]["status"], "overdue")
            self.assertEqual(bills_map["IST 17th Overdue Bill"]["days_overdue"], 1)

            # Default transaction date when omitted must use IST 2026-12-18
            tx_res = self.client.post(
                "/api/transactions",
                json={
                    "action_type": "expense",
                    "paid_by_type": "wallet",
                    "wallet_id": wallets["Cash"],
                    "amount": 50.0,
                    "category_name": "Food",
                },
            )
            self.assertEqual(tx_res.status_code, 201)
            self.assertEqual(tx_res.json()["date"], "2026-12-18")

    # ------------------------------------------------------------------
    # 15. Auto-Pay Mandates (IST Date+Time, Duration, Pause/Cancel) & Notifications
    # ------------------------------------------------------------------
    def test_15_autopay_scheduled_ist_and_notifications(self) -> None:
        self._login()
        _, wallets, _ = self._meta_maps()

        # 1. Manual Income / Expense must NOT generate notifications (strict automated-only filter)
        r_inc = self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-18",
                "action_type": "income",
                "wallet_id": wallets["ICICI"],
                "amount": 10000.0,
                "category_name": "Salary",
                "note": "Monthly salary",
            },
        )
        self.assertEqual(r_inc.status_code, 201)
        notifs_manual = self.client.get("/api/notifications?as_of_dt=2026-12-18T11:00").json()
        self.assertEqual(len(notifs_manual["notifications"]), 0)

        # 2. Schedule Auto-Pay: Netflix ₹649 on 20th of every month at 10:00 IST for 3 months
        r_ap = self.client.post(
            "/api/autopays?as_of_dt=2026-12-18T12:00",
            json={
                "name": "Netflix",
                "amount": 649.0,
                "start_date": "2026-12-18",
                "debit_day": 20,
                "debit_time": "10:00",
                "duration_months": 3,
                "wallet_id": wallets["ICICI"],
                "category_name": "Bills",
                "note": "Family plan",
            },
        )
        self.assertEqual(r_ap.status_code, 201, r_ap.text)
        ap = r_ap.json()
        self.assertEqual(ap["status"], "active")
        self.assertEqual(ap["executed_count"], 0)
        self.assertEqual(ap["next_debit_at_ist"], "2026-12-20 10:00")

        # Pre-debit 24h reminder triggers on 2026-12-19 10:05 IST without debiting yet
        notifs_pre = self.client.get("/api/notifications?as_of_dt=2026-12-19T10:05").json()
        self.assertTrue(
            any(n["notif_type"] == "autopay_upcoming" and "Netflix" in n["title"] for n in notifs_pre["notifications"])
        )
        dash_pre = self.client.get("/api/dashboard?as_of_dt=2026-12-20T09:59").json()
        icici_pre = next(w for w in dash_pre["wallets"] if w["name"] == "ICICI")["balance"]
        self.assertAlmostEqual(icici_pre, 10000.0)  # 1 minute before 10:00 IST -> not debited yet!

        # Exact scheduled IST time arrives: 2026-12-20 10:00 IST -> Auto-Pay debits ₹649 automatically!
        dash_due = self.client.get("/api/dashboard?as_of_dt=2026-12-20T10:00").json()
        icici_due = next(w for w in dash_due["wallets"] if w["name"] == "ICICI")["balance"]
        self.assertAlmostEqual(icici_due, 9351.0)  # 10000 - 649
        self._assert_accounting_conservation("after 1st Auto-Pay debit")

        # Re-polling at 10:05 IST must NOT double-debit!
        dash_dup = self.client.get("/api/dashboard?as_of_dt=2026-12-20T10:05").json()
        self.assertAlmostEqual(
            next(w for w in dash_dup["wallets"] if w["name"] == "ICICI")["balance"],
            9351.0,
        )

        # Pause mandate -> advancing to Jan 20 10:30 IST does NOT debit while paused!
        self.assertEqual(
            self.client.patch(f"/api/autopays/{ap['id']}?as_of_dt=2027-01-19T10:00", json={"status": "paused"}).json()["status"],
            "paused",
        )
        dash_paused = self.client.get("/api/dashboard?as_of_dt=2027-01-20T10:30").json()
        self.assertAlmostEqual(
            next(w for w in dash_paused["wallets"] if w["name"] == "ICICI")["balance"],
            9351.0,
        )

        # Resume mandate -> Jan cycle catches up and debits 2nd installment; Feb cycle completes 3/3!
        r_res = self.client.patch(f"/api/autopays/{ap['id']}?as_of_dt=2027-01-20T11:00", json={"status": "active"})
        self.assertEqual(r_res.status_code, 200)
        self.assertEqual(r_res.json()["executed_count"], 2)

        ap_done_ov = self.client.get("/api/autopays?as_of_dt=2027-02-20T10:00").json()
        ap_done = next(a for a in ap_done_ov["autopays"] if a["id"] == ap["id"])
        self.assertEqual(ap_done["executed_count"], 3)
        self.assertEqual(ap_done["status"], "completed")
        self.assertAlmostEqual(
            next(w for w in self.client.get("/api/dashboard?as_of_dt=2027-03-20T10:00").json()["wallets"] if w["name"] == "ICICI")["balance"],
            8053.0,  # 10000 - 3 * 649 (4th month does NOT execute)
        )
        self._assert_accounting_conservation("after completing 3-month Auto-Pay duration")

        # Cancel an ongoing Auto-Pay -> stops future debits cleanly
        r_ap2 = self.client.post(
            "/api/autopays?as_of_dt=2026-12-18T12:00",
            json={
                "name": "Ongoing SIP",
                "amount": 1500.0,
                "start_date": "2026-12-25",
                "debit_day": 25,
                "debit_time": "08:30",
                "duration_months": 0,
                "wallet_id": wallets["SBI"],
            },
        )
        self.assertEqual(r_ap2.status_code, 201)
        ap2_id = r_ap2.json()["id"]
        self.assertEqual(
            self.client.patch(f"/api/autopays/{ap2_id}?as_of_dt=2026-12-20T10:00", json={"status": "cancelled"}).json()["status"],
            "cancelled",
        )
        self.assertAlmostEqual(
            next(w for w in self.client.get("/api/dashboard?as_of_dt=2027-01-25T10:00").json()["wallets"] if w["name"] == "SBI")["balance"],
            0.0,
        )

        # Verify Notifications contain Auto-Pay reminders/executions/completion & Bill Due (NO manual tx alerts) & Mark Read / Clear
        self.client.post(
            "/api/bills?as_of=2026-12-26",
            json={"name": "Rent Test", "amount": 5000.0, "gen_day": 26, "due_day": 2, "due_next_month": True, "default_wallet_id": wallets["ICICI"]},
        )
        notifs = self.client.get("/api/notifications?as_of_dt=2026-12-26T09:15").json()
        types_seen = {n["notif_type"] for n in notifs["notifications"]}
        self.assertNotIn("credit", types_seen)
        self.assertNotIn("debit", types_seen)
        self.assertIn("autopay_upcoming", types_seen)
        self.assertIn("autopay_executed", types_seen)
        self.assertIn("autopay_completed", types_seen)
        self.assertIn("bill_due", types_seen)
        self.assertGreater(notifs["unread_count"], 0)

        first_id = notifs["notifications"][0]["id"]
        self.client.post("/api/notifications/read", json={"notification_id": first_id, "mark_all": False})
        self.client.post("/api/notifications/read", json={"mark_all": True})
        after_read = self.client.get("/api/notifications?as_of_dt=2026-12-26T09:15").json()
        self.assertEqual(after_read["unread_count"], 0)
        r_clr = self.client.delete("/api/notifications/clear-read")
        self.assertEqual(r_clr.status_code, 200)
        self.assertGreater(r_clr.json()["deleted"], 0)

    # ------------------------------------------------------------------
    # 16. Analytics & Insights Reconciliation, Edge Cases & Isolation
    # ------------------------------------------------------------------
    def test_16_analytics_and_insights_reconciliation(self) -> None:
        self._login()
        _, wallets, people = self._meta_maps()
        icici_id = wallets["ICICI"]
        sbi_id = wallets["SBI"]
        cash_id = wallets["Cash"]
        cc_id = wallets["Axis Bank Credit Card"]

        # 1. Empty / zero-income / zero-credit-limit guard
        r_empty = self.client.get("/api/analytics?timeframe=this_month&as_of=2026-12-20")
        self.assertEqual(r_empty.status_code, 200)
        empty_an = r_empty.json()
        self.assertIsNone(empty_an["kpis"]["savings_rate_pct"])
        self.assertAlmostEqual(empty_an["kpis"]["credit_utilization_pct"], 0.0)
        self.assertAlmostEqual(empty_an["spend_capacity"]["available_liquid_cash"], 0.0)
        self.assertAlmostEqual(empty_an["spend_capacity"]["safe_to_spend"], 0.0)

        # Invalid timeframe rejected with 400
        self.assertEqual(self.client.get("/api/analytics?timeframe=bad_tf").status_code, 400)

        # 2. Configure Axis Card limit ₹42,000 (billing day 16, due 19d)
        self.client.patch(
            f"/api/wallets/{cc_id}",
            json={"credit_limit": 42000.0, "billing_day": 16, "due_days": 19},
        )

        # Seed prior-month income & expense (Nov 2026) for MoM comparison
        self.client.post(
            "/api/transactions",
            json={"date": "2026-11-05", "action_type": "income", "wallet_id": icici_id, "amount": 50000.0, "category_name": "Salary"},
        )
        self.client.post(
            "/api/transactions",
            json={"date": "2026-11-10", "action_type": "expense", "paid_by_type": "wallet", "wallet_id": icici_id, "amount": 10000.0, "category_name": "Rent"},
        )

        # Current month (Dec 2026) operational Income & Expenses
        self.client.post(
            "/api/transactions",
            json={"date": "2026-12-01", "action_type": "income", "wallet_id": icici_id, "amount": 60000.0, "category_name": "Salary"},
        )
        # CC swipe on 16th (Billed ₹5,000) + post-bill swipe on 18th (Unbilled ₹2,000)
        self.client.post(
            "/api/transactions",
            json={"date": "2026-12-16", "action_type": "expense", "paid_by_type": "wallet", "wallet_id": cc_id, "amount": 5000.0, "category_name": "Shopping"},
        )
        self.client.post(
            "/api/transactions",
            json={"date": "2026-12-18", "action_type": "expense", "paid_by_type": "wallet", "wallet_id": cc_id, "amount": 2000.0, "category_name": "Food"},
        )
        # Split expense from Cash ₹3,000 (My share ₹1,000, Lovepreet owes ₹2,000)
        r_sp = self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-19",
                "action_type": "expense",
                "paid_by_type": "wallet",
                "wallet_id": cash_id,
                "amount": 3000.0,
                "my_share": 1000.0,
                "category_name": "Pool / Outing",
                "is_split": True,
                "split_mode": "exact",
                "include_me": True,
                "splits": [{"person_id": people["Lovepreet"], "share_amount": 2000.0}],
            },
        )
        self.assertEqual(r_sp.status_code, 201)
        # Liability-only friend-paid bill ₹1,200 (counts in my Food expense, NO bank balance change, Garvit payable ₹1,200)
        self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-19",
                "action_type": "expense",
                "paid_by_type": "person",
                "paid_by_person_id": people["Garvit"],
                "borrow_mode": "liability_only",
                "amount": 1200.0,
                "category_name": "Food",
                "note": "Dinner paid by Garvit",
            },
        )
        # Non-operational internal transfer ICICI -> SBI (must NOT inflate income/expenses)
        self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-19",
                "action_type": "transfer",
                "from_type": "wallet",
                "from_id": icici_id,
                "to_type": "wallet",
                "to_id": sbi_id,
                "amount": 15000.0,
                "note": "Internal transfer",
            },
        )
        # Non-operational CC bill partial repayment ₹1,000 ICICI -> CC (reduces CC billed due to ₹4,000; NOT an expense)
        self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-19",
                "action_type": "transfer",
                "from_type": "wallet",
                "from_id": icici_id,
                "to_type": "wallet",
                "to_id": cc_id,
                "amount": 1000.0,
                "note": "Card payment",
            },
        )
        # Investment buy Silver ₹10,000 from ICICI (NOT an expense)
        self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-19",
                "action_type": "invest_buy",
                "asset_type": "Silver",
                "asset_name": "Silver",
                "wallet_id": icici_id,
                "amount": 10000.0,
                "quantity": 100.0,
            },
        )
        # Isolated Savings & Reserves goal with ₹15,000 (MUST NOT affect Net Worth, Spend Capacity, Cash, or Expenses)
        res_created = self.client.post(
            "/api/reserves",
            json={"name": "Emergency Buffer", "target_amount": 30000.0, "initial_amount": 15000.0},
        ).json()
        self.assertAlmostEqual(res_created["current_amount"], 15000.0)

        # Recurring Monthly Bills: one due (₹3,500) + one upcoming (₹2,500)
        self.client.post(
            "/api/bills?as_of=2026-12-20",
            json={"name": "Broadband", "amount": 3500.0, "gen_day": 10, "due_day": 25, "default_wallet_id": sbi_id},
        )
        self.client.post(
            "/api/bills?as_of=2026-12-20",
            json={"name": "Gym", "amount": 2500.0, "gen_day": 25, "due_day": 28, "default_wallet_id": sbi_id},
        )

        # 3. Verify rupee-exact reconciliation on 2026-12-20
        dash = self.client.get("/api/dashboard?as_of=2026-12-20").json()
        an = self.client.get("/api/analytics?timeframe=this_month&as_of=2026-12-20").json()

        # Operational Dec income = 60,000 (transfers excluded)
        # Operational Dec expenses (my_share) = 5,000 + 2,000 + 1,000 (split) + 1,200 (liability_only) = 9,200
        self.assertAlmostEqual(an["kpis"]["period_income"], 60000.0)
        self.assertAlmostEqual(an["kpis"]["period_expenses"], 9200.0)
        self.assertAlmostEqual(an["kpis"]["net_savings"], 50800.0)
        self.assertAlmostEqual(an["kpis"]["savings_rate_pct"], 84.7)
        self.assertAlmostEqual(an["kpis"]["income_delta_pct"], 20.0)   # 60k vs 50k
        self.assertAlmostEqual(an["kpis"]["expense_delta_pct"], -8.0)  # 9.2k vs 10k

        # True Net Worth must equal Dashboard exactly (excluding Reserves ₹15,000)
        self.assertAlmostEqual(an["kpis"]["true_net_worth"], dash["kpis"]["true_net_worth"])
        self.assertAlmostEqual(an["reserves_snapshot"]["total_reserved"], 15000.0)
        self.assertAlmostEqual(an["reserves_snapshot"]["overall_pct"], 50.0)

        # Spend Capacity exact formula:
        # Liquid Cash: 1,10,000 (50k + 60k) - 10k (exp Nov) - 3k (cash split) - 1k (CC pay) - 10k (Silver) = 86,000.0
        # Wait: ICICI+SBI+Cash balances directly from dashboard!
        expected_cash = dash["kpis"]["bank_cash_total"]  # 86,000.0
        expected_cc_billed = dash["kpis"]["billed_card_due"]  # 4,000.0
        expected_bills = dash["bills_summary"]["total_due_now"] + dash["bills_summary"]["upcoming_total"]  # 6,000.0
        expected_payables = dash["kpis"]["i_owe"]  # 1,200.0
        expected_commit = round(expected_cc_billed + expected_bills + expected_payables, 2)
        expected_safe = round(expected_cash - expected_commit, 2)

        sc = an["spend_capacity"]
        self.assertAlmostEqual(sc["available_liquid_cash"], expected_cash)
        self.assertAlmostEqual(sc["cc_billed_due"], expected_cc_billed)
        self.assertAlmostEqual(sc["recurring_bills_total"], expected_bills)
        self.assertAlmostEqual(sc["friend_payables"], expected_payables)
        self.assertAlmostEqual(sc["upcoming_commitments"], expected_commit)
        self.assertAlmostEqual(sc["safe_to_spend"], expected_safe)
        # Dec 20..31 = 12 days remaining
        self.assertEqual(sc["days_remaining_in_month"], 12)
        self.assertAlmostEqual(sc["daily_spend_allowance"], round(expected_safe / 12.0, 2))
        self.assertAlmostEqual(sc["daily_burn_rate"], round(9200.0 / 20.0, 2))

        # Credit Utilization: total CC outstanding = (5000 + 2000 - 1000) = 6,000 / 42,000 = 14.3%
        self.assertAlmostEqual(an["kpis"]["credit_card_outstanding"], 6000.0)
        self.assertAlmostEqual(an["kpis"]["total_credit_limit"], 42000.0)
        self.assertAlmostEqual(an["kpis"]["credit_utilization_pct"], 14.3)

        # Verify category breakdown sums to period_expenses (9,200)
        cat_sum = sum(c["amount"] for c in an["category_breakdown"])
        self.assertAlmostEqual(cat_sum, 9200.0)
        self.assertEqual(an["top_expenses"][0]["amount"], 5000.0)

        # Verify all timeframe filters + read-only non-mutation across calls
        for tf in ("last_month", "last_3m", "last_6m", "this_year", "all_time"):
            r_tf = self.client.get(f"/api/analytics?timeframe={tf}&as_of=2026-12-20")
            self.assertEqual(r_tf.status_code, 200)
            tf_data = r_tf.json()
            self.assertEqual(tf_data["timeframe"], tf)
            self.assertAlmostEqual(tf_data["kpis"]["true_net_worth"], dash["kpis"]["true_net_worth"])

        an_all = self.client.get("/api/analytics?timeframe=all_time&as_of=2026-12-20").json()
        self.assertAlmostEqual(an_all["kpis"]["period_income"], 110000.0)   # 50k + 60k
        self.assertAlmostEqual(an_all["kpis"]["period_expenses"], 19200.0)  # 10k + 9.2k

        # Add a next-month payable bill (Rent generated 26 Dec, payable 2nd Jan next month -> ₹10,500)
        # Note: CC billed ₹4,000 is also due 2027-01-04 (next month!) when billing_day=16, due_days=19
        r_next_bill = self.client.post(
            "/api/bills?as_of=2026-12-20",
            json={
                "name": "House Rent",
                "amount": 10500.0,
                "gen_day": 26,
                "due_day": 2,
                "due_next_month": True,
                "default_wallet_id": sbi_id,
            },
        )
        self.assertEqual(r_next_bill.status_code, 201)
        an_iso = self.client.get("/api/analytics?timeframe=this_month&as_of=2026-12-20").json()
        sc_iso = an_iso["spend_capacity"]
        # CC due 2027-01-04 (₹4,000) and Rent due 2027-01-02 (₹10,500) are excluded from Dec 2026 commitments!
        self.assertAlmostEqual(sc_iso["cc_billed_due_this_month"], 0.0)
        self.assertAlmostEqual(sc_iso["cc_billed_due_next_month"], expected_cc_billed)
        self.assertAlmostEqual(sc_iso["bills_due_this_month"], 6000.0)
        self.assertAlmostEqual(sc_iso["bills_due_next_month"], 10500.0)
        self.assertAlmostEqual(sc_iso["next_month_commitments"], round(expected_cc_billed + 10500.0, 2))
        self.assertAlmostEqual(sc_iso["current_month_commitments"], round(6000.0 + expected_payables, 2))
        self.assertAlmostEqual(sc_iso["current_month_safe_to_spend"], round(expected_cash - (6000.0 + expected_payables), 2))
        self.assertAlmostEqual(sc_iso["safe_to_spend"], round(expected_cash - (expected_commit + 10500.0), 2))
        self.assertAlmostEqual(sc_iso["net_overall_with_expected_income"], sc_iso["safe_to_spend"])

        # Two-Cycle Cash Flow Waterfall exact reconciliation (Reserves ₹15,000 strictly excluded!)
        wf = sc_iso["waterfall"]
        c1, c2, adv = wf["cycle1"], wf["cycle2"], wf["advisor"]
        # Cycle 1: Liquid Cash (86,000) vs Billed CC (4,000) + Current Due Bills (Broadband 3,500) + Friend Payables (1,200) = 8,700
        self.assertAlmostEqual(c1["current_liquid_cash"], expected_cash)
        self.assertAlmostEqual(c1["cc_billed_due"], expected_cc_billed)
        self.assertAlmostEqual(c1["current_due_bills"], 3500.0)
        self.assertAlmostEqual(c1["friend_payables"], expected_payables)
        self.assertAlmostEqual(c1["total_commitments"], round(expected_cc_billed + 3500.0 + expected_payables, 2))
        self.assertAlmostEqual(c1["safe_to_spend"], round(expected_cash - c1["total_commitments"], 2))
        self.assertAlmostEqual(c1["shortfall"], 0.0)
        self.assertAlmostEqual(c1["collectible_receivables"], dash["kpis"]["owed_to_me"])
        # Cycle 2: Carry-Forward (77,300) + Upcoming Recurring Income (0) - (Unbilled CC 2,000 + Next Bills (Gym 2,500 + Rent 10,500 = 13,000)) = 62,300
        self.assertAlmostEqual(c2["carry_forward_net"], c1["safe_to_spend"])
        self.assertAlmostEqual(c2["cc_unbilled_amount"], dash["kpis"]["unbilled_card_amount"])
        self.assertAlmostEqual(c2["next_cycle_bills"], 13000.0)
        self.assertAlmostEqual(c2["total_commitments"], round(dash["kpis"]["unbilled_card_amount"] + 13000.0, 2))
        self.assertAlmostEqual(c2["projected_balance"], round(c2["carry_forward_net"] - c2["total_commitments"], 2))
        self.assertTrue(adv["daily_text"])
        self.assertTrue(adv["pay_text"])
        self.assertTrue(adv["collect_text"])
        self.assertTrue(adv["unbilled_text"])

        # Simulate Cycle 1 Shortfall (remove cash via Silver investment ₹78,000 -> Liquid Cash = 8,000 < Commitments 8,700 -> Shortfall ₹700)
        # First with friend receivables still Potential (Red): Uncovered deficit ₹700 and Potential ₹2,000 excluded!
        self.client.post(
            "/api/transactions",
            json={"date": "2026-12-20", "action_type": "invest_buy", "asset_type": "Silver", "asset_name": "Silver", "wallet_id": icici_id, "amount": 78000.0, "quantity": 780.0},
        )
        an_short_red = self.client.get("/api/analytics?timeframe=this_month&as_of=2026-12-20").json()
        wf_red = an_short_red["spend_capacity"]["waterfall"]
        self.assertAlmostEqual(wf_red["cycle1"]["current_liquid_cash"], round(expected_cash - 78000.0, 2))
        self.assertAlmostEqual(wf_red["cycle1"]["confirmed_receivables"], 0.0)
        self.assertAlmostEqual(wf_red["cycle1"]["potential_receivables"], 2000.0)
        self.assertEqual(wf_red["cycle1"]["coverage_status"], "uncovered_deficit")
        self.assertAlmostEqual(wf_red["cycle1"]["safe_to_spend"], 0.0)
        self.assertAlmostEqual(wf_red["cycle1"]["cash_shortfall"], 700.0)
        self.assertAlmostEqual(wf_red["cycle1"]["uncovered_after_receivables"], 700.0)
        self.assertAlmostEqual(wf_red["cycle2"]["carry_forward_deficit"], 700.0)
        self.assertAlmostEqual(wf_red["cycle2"]["carry_forward_net"], -700.0)

        # Now toggle Lovepreet (₹2,000 receivable) to Confirmed (Green): shortfall ₹700 is closed by Confirmed receivables (and Reserves stay excluded)!
        self.assertEqual(self.client.patch(f"/api/people/{people['Lovepreet']}", json={"receivable_status": "confirmed"}).status_code, 200)
        an_short = self.client.get("/api/analytics?timeframe=this_month&as_of=2026-12-20").json()
        wf_s = an_short["spend_capacity"]["waterfall"]
        self.assertAlmostEqual(wf_s["cycle1"]["confirmed_receivables"], 2000.0)
        self.assertAlmostEqual(wf_s["cycle1"]["potential_receivables"], 0.0)
        self.assertEqual(wf_s["cycle1"]["coverage_status"], "collect_confirmed")
        self.assertAlmostEqual(wf_s["cycle1"]["cash_shortfall"], 700.0)
        self.assertAlmostEqual(wf_s["cycle1"]["receivables_needed_to_cover"], 700.0)
        self.assertAlmostEqual(wf_s["cycle1"]["uncovered_after_receivables"], 0.0)
        self.assertAlmostEqual(wf_s["cycle1"]["safe_to_spend"], 1300.0)
        self.assertAlmostEqual(wf_s["cycle2"]["carry_forward_deficit"], 0.0)
        self.assertAlmostEqual(wf_s["cycle2"]["carry_forward_net"], 1300.0)
        self.assertIn("700.00", wf_s["advisor"]["collect_text"])

        # Final dashboard balances unchanged after analytics reads
        dash_after = self.client.get("/api/dashboard?as_of=2026-12-20").json()
        self.assertAlmostEqual(dash_after["kpis"]["true_net_worth"], dash["kpis"]["true_net_worth"])
        self._assert_accounting_conservation("after read-only Analytics & Insights queries")

    # ------------------------------------------------------------------
    # 17. Recurring Income (Salary & Investment Redemption) + Analytics Date Sync
    # ------------------------------------------------------------------
    def test_17_recurring_income_ist_and_analytics_sync(self) -> None:
        self._login()
        _, wallets, _ = self._meta_maps()
        icici_id = wallets["ICICI"]
        sbi_id = wallets["SBI"]
        cc_id = wallets["Axis Bank Credit Card"]

        # Reject credit card as target for recurring income
        r_bad = self.client.post(
            "/api/recurring-incomes?as_of_dt=2026-12-20T10:00",
            json={
                "name": "Bad Card Income",
                "income_type": "salary",
                "amount": 5000.0,
                "start_date": "2026-12-01",
                "credit_day": 1,
                "credit_time": "09:00",
                "duration_months": 0,
                "wallet_id": cc_id,
            },
        )
        self.assertEqual(r_bad.status_code, 400)

        # 1. Create Monthly Salary ₹75,000 due 1st of month at 09:00 IST (already due by Dec 20)
        r_sal = self.client.post(
            "/api/recurring-incomes?as_of_dt=2026-12-20T10:00",
            json={
                "name": "Monthly Salary",
                "income_type": "salary",
                "amount": 75000.0,
                "start_date": "2026-12-01",
                "credit_day": 1,
                "credit_time": "09:00",
                "duration_months": 0,
                "wallet_id": icici_id,
                "category_name": "Salary",
                "note": "Primary employer",
            },
        )
        self.assertEqual(r_sal.status_code, 201)
        sal = r_sal.json()
        self.assertEqual(sal["executed_count"], 1)
        self.assertEqual(sal["status"], "active")

        # Immediately reflects in Analytics & Liquid Cash as of 2026-12-20
        an1 = self.client.get("/api/analytics?timeframe=this_month&as_of=2026-12-20").json()
        self.assertAlmostEqual(an1["kpis"]["period_income"], 75000.0)
        self.assertAlmostEqual(an1["spend_capacity"]["available_liquid_cash"], 75000.0)
        self.assertAlmostEqual(an1["spend_capacity"]["safe_to_spend"], 75000.0)

        # 2. Create Recurring Investment Redemption (SWP) ₹12,500 due 25th at 10:30 IST for 2 months
        r_swp = self.client.post(
            "/api/recurring-incomes?as_of_dt=2026-12-20T10:00",
            json={
                "name": "MF SWP Redemption",
                "income_type": "investment_redemption",
                "amount": 12500.0,
                "start_date": "2026-12-25",
                "credit_day": 25,
                "credit_time": "10:30",
                "duration_months": 2,
                "wallet_id": sbi_id,
                "category_name": "Investment Redemption",
            },
        )
        self.assertEqual(r_swp.status_code, 201)
        swp = r_swp.json()
        self.assertEqual(swp["executed_count"], 0)  # Dec 25 hasn't arrived on Dec 20

        # Analytics on Dec 20 shows realized 75,000 + scheduled 12,500 on Dec 25!
        an2 = self.client.get("/api/analytics?timeframe=this_month&as_of=2026-12-20").json()
        self.assertAlmostEqual(an2["kpis"]["period_income"], 75000.0)
        self.assertAlmostEqual(an2["kpis"]["expected_income_in_period"], 12500.0)
        self.assertAlmostEqual(an2["kpis"]["projected_period_income"], 87500.0)
        self.assertAlmostEqual(an2["spend_capacity"]["expected_income_this_month"], 12500.0)
        self.assertAlmostEqual(an2["spend_capacity"]["projected_liquid_with_expected_income"], 87500.0)
        dec_bucket = next(m for m in an2["monthly_trend"] if m["ym"] == "2026-12")
        self.assertAlmostEqual(dec_bucket["income"], 75000.0)
        self.assertAlmostEqual(dec_bucket["scheduled_income"], 12500.0)
        self.assertEqual(an2["spend_capacity"]["upcoming_incomes"][0]["date"], "2026-12-25")

        # 3. Advance IST clock past Dec 25 10:30 -> SWP auto-credits SBI & becomes realized in Analytics!
        dash_dec25 = self.client.get("/api/dashboard?as_of_dt=2026-12-25T10:35").json()
        sbi_w = next(w for w in dash_dec25["wallets"] if w["id"] == sbi_id)
        self.assertAlmostEqual(sbi_w["balance"], 12500.0)

        an3 = self.client.get("/api/analytics?timeframe=this_month&as_of=2026-12-25").json()
        self.assertAlmostEqual(an3["kpis"]["period_income"], 87500.0)
        self.assertAlmostEqual(an3["kpis"]["expected_income_in_period"], 0.0)
        self.assertAlmostEqual(an3["spend_capacity"]["available_liquid_cash"], 87500.0)

        # 4. Advance to Jan 25 2027 -> Jan Salary + 2nd SWP execute; SWP completes (2/2)!
        dash_jan25 = self.client.get("/api/dashboard?as_of_dt=2027-01-25T11:00").json()
        icici_w = next(w for w in dash_jan25["wallets"] if w["id"] == icici_id)
        sbi_w2 = next(w for w in dash_jan25["wallets"] if w["id"] == sbi_id)
        self.assertAlmostEqual(icici_w["balance"], 150000.0)  # Dec + Jan salary
        self.assertAlmostEqual(sbi_w2["balance"], 25000.0)    # 2 x 12,500 SWP

        ov_jan = self.client.get("/api/recurring-incomes?as_of_dt=2027-01-25T11:00").json()
        swp_after = next(x for x in ov_jan["recurring_incomes"] if x["id"] == swp["id"])
        self.assertEqual(swp_after["executed_count"], 2)
        self.assertEqual(swp_after["status"], "completed")

        # Analytics for Jan 2027 matches 75k + 12.5k = 87.5k realized
        an_jan = self.client.get("/api/analytics?timeframe=this_month&as_of=2027-01-25").json()
        self.assertAlmostEqual(an_jan["kpis"]["period_income"], 87500.0)

        # Pause Salary & verify no Feb credit executes while paused; Resume later
        r_pause = self.client.patch(f"/api/recurring-incomes/{sal['id']}?as_of_dt=2027-01-28T10:00", json={"status": "paused"})
        self.assertEqual(r_pause.status_code, 200)
        self.assertEqual(r_pause.json()["status"], "paused")
        dash_feb = self.client.get("/api/dashboard?as_of_dt=2027-02-05T10:00").json()
        self.assertAlmostEqual(next(w for w in dash_feb["wallets"] if w["id"] == icici_id)["balance"], 150000.0)

        # Verify Salary weekend & public holiday business-day rules:
        from datetime import date
        # 1) Dec 26, 2026 is Saturday & Dec 25 is Christmas -> adjusts to Dec 24 (Thu)
        _, dec_eff, _ = db._resolve_recurring_income_date(2026, 12, 26, True)
        self.assertEqual(dec_eff, date(2026, 12, 24))
        # 2) Apr 26, 2026 is Sunday -> advances to Apr 27 (Mon)
        _, apr_eff, _ = db._resolve_recurring_income_date(2026, 4, 26, True)
        self.assertEqual(apr_eff, date(2026, 4, 27))
        # 3) Sep 26, 2026 is Saturday (Sep 25 normal Friday) -> adjusts to Sep 25 (Fri)
        _, sep_eff, _ = db._resolve_recurring_income_date(2026, 9, 26, True)
        self.assertEqual(sep_eff, date(2026, 9, 25))
        # 4) Jan 26, 2027 is Republic Day (Tue) -> adjusts to Jan 25 (Mon)
        _, jan_eff, _ = db._resolve_recurring_income_date(2027, 1, 26, True)
        self.assertEqual(jan_eff, date(2027, 1, 25))

        # Verify end-to-end Salary on 26th (with start_date=2026-12-26, 04:30 IST) credits on Dec 24, 2026!
        r_sal26 = self.client.post(
            "/api/recurring-incomes?as_of_dt=2026-12-20T07:00",
            json={
                "name": "Salary 26th Rule",
                "income_type": "salary",
                "amount": 28333.0,
                "start_date": "2026-12-26",
                "credit_day": 26,
                "credit_time": "04:30",
                "duration_months": 0,
                "wallet_id": icici_id,
                "category_name": "Salary",
            },
        )
        self.assertEqual(r_sal26.status_code, 201)
        sal26 = r_sal26.json()
        self.assertTrue(sal26["adjust_business_days"])
        self.assertEqual(sal26["next_credit_at_ist"], "2026-12-24 04:30")
        self.assertEqual(sal26["executed_count"], 0)

        # Before Dec 24: reflected as upcoming scheduled income for 2026-12-24
        an_dec20 = self.client.get("/api/analytics?timeframe=this_month&as_of=2026-12-20").json()
        self.assertTrue(any(u["id"] == sal26["id"] and u["date"] == "2026-12-24" for u in an_dec20["spend_capacity"]["upcoming_incomes"]))

        # At 2026-12-24 04:35 IST: Salary auto-credits onto ICICI dated 2026-12-24!
        dash_dec24 = self.client.get("/api/dashboard?as_of_dt=2026-12-24T04:35").json()
        self.assertAlmostEqual(next(w for w in dash_dec24["wallets"] if w["id"] == icici_id)["balance"], 178333.0)
        an_dec24 = self.client.get("/api/analytics?timeframe=this_month&as_of=2026-12-24").json()
        self.assertAlmostEqual(an_dec24["kpis"]["period_income"], 75000.0 + 12500.0 + 28333.0)
        self._assert_accounting_conservation("after recurring salary & investment redemption executions")

    # ------------------------------------------------------------------
    # 18. Strict Notification Filtering, 4/2/1-Day Collection Series & Shortfall Alert
    # ------------------------------------------------------------------
    def test_18_collection_reminders_shortfall_and_strict_filtering(self) -> None:
        self._login()
        _, wallets, people = self._meta_maps()
        icici_id = wallets["ICICI"]
        cash_id = wallets["Cash"]
        cc_id = wallets["Axis Bank Credit Card"]
        love_id = people["Lovepreet"]
        garv_id = people["Garvit"]

        # 1. Manual expense, manual income, manual split, and manual transfer -> ZERO notifications!
        self.client.patch(f"/api/wallets/{icici_id}", json={"opening_balance": 5000.0})
        self.client.post(
            "/api/transactions",
            json={"date": "2026-12-10", "action_type": "income", "wallet_id": cash_id, "amount": 2000.0, "category_name": "Gift"},
        )
        self.client.post(
            "/api/transactions",
            json={"date": "2026-12-11", "action_type": "expense", "paid_by_type": "wallet", "wallet_id": cash_id, "amount": 500.0, "category_name": "Food", "is_split": False},
        )
        self.client.post(
            "/api/transactions",
            json={"date": "2026-12-12", "action_type": "transfer", "from_type": "wallet", "from_id": icici_id, "to_type": "wallet", "to_id": cash_id, "amount": 1000.0},
        )
        # Verify zero notifications from all manual entries
        n_manual = self.client.get("/api/notifications?as_of_dt=2026-12-20T10:00").json()
        self.assertEqual(len(n_manual["notifications"]), 0)

        # 2. Credit Card billed ₹8,000 due 2027-01-04 (billing_day=16, due_days=19), Liquid Cash = 4,000 + 2,500 - 500 = 6,500
        # Add split expense on CC before Dec 16 so ₹8,000 billed due AND Lovepreet owes ₹2,000 + Garvit owes ₹1,000 = ₹3,000 receivable!
        self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-15",
                "action_type": "expense",
                "paid_by_type": "wallet",
                "wallet_id": cc_id,
                "amount": 8000.0,
                "category_name": "Pool / Outing",
                "is_split": True,
                "split_mode": "exact",
                "include_me": True,
                "my_share": 5000.0,
                "splits": [
                    {"person_id": love_id, "share_amount": 2000.0},
                    {"person_id": garv_id, "share_amount": 1000.0},
                ],
            },
        )
        # Still zero notifications on 2026-12-20 (manual split ignored, and due-4 is Dec 31!)
        n_dec20 = self.client.get("/api/notifications?as_of_dt=2026-12-20T10:00").json()
        self.assertFalse(any(n["notif_type"] in ("debit", "credit") for n in n_dec20["notifications"]))
        self.assertFalse(any(n["notif_type"] == "cc_collection_reminder" for n in n_dec20["notifications"]))

        # 3. Recurring bill due in Dec (₹2,500) + Recurring Income scheduled Jan 1 (₹15,000) -> upcoming reminder Dec 31!
        self.client.post(
            "/api/bills?as_of=2026-12-20",
            json={"name": "WiFi Bill", "amount": 2500.0, "gen_day": 18, "due_day": 28, "default_wallet_id": icici_id},
        )
        self.client.post(
            "/api/recurring-incomes?as_of_dt=2026-12-20T10:00",
            json={"name": "Jan Stipend", "income_type": "salary", "amount": 15000.0, "start_date": "2027-01-01", "credit_day": 1, "credit_time": "09:00", "duration_months": 1, "wallet_id": icici_id, "adjust_business_days": False},
        )

        # Total upcoming dues on Dec 31 = CC Billed (8,000) + Due WiFi Bill (2,500) = 10,500
        # Available Liquid Cash = ICICI (4,000) + Cash (2,500) = 6,500 -> Shortfall = ₹4,000.00!
        # 4a. Milestone 4 days before due date (2026-12-31 -> due 2027-01-04)
        n_d4 = self.client.get("/api/notifications?as_of_dt=2026-12-31T09:15").json()
        col_d4 = [n for n in n_d4["notifications"] if n["notif_type"] == "cc_collection_reminder"]
        self.assertEqual(len(col_d4), 1)
        self.assertEqual(col_d4[0]["severity"], "danger")
        self.assertIn("4 days", col_d4[0]["title"])
        self.assertIn("3,000.00", col_d4[0]["title"])
        self.assertIn("Lovepreet", col_d4[0]["message"])
        self.assertIn("Garvit", col_d4[0]["message"])
        self.assertIn("Cash Shortfall: ₹4,000.00 needed before due date", col_d4[0]["message"])
        # Recurring income upcoming reminder ALSO appears cleanly
        self.assertTrue(any(n["notif_type"] == "rec_income_upcoming" for n in n_d4["notifications"]))

        # Re-polling at due - 4 must NOT duplicate!
        n_d4_dup = self.client.get("/api/notifications?as_of_dt=2026-12-31T18:00").json()
        self.assertEqual(len([n for n in n_d4_dup["notifications"] if n["notif_type"] == "cc_collection_reminder"]), 1)

        # 4b. Milestone 2 days before due date (2027-01-02): Note Jan Stipend +15,000 executed on Jan 1!
        # So Liquid Cash = 6,500 + 15,000 = 21,500 > Dues (10,500) -> ZERO shortfall!
        n_d2 = self.client.get("/api/notifications?as_of_dt=2027-01-02T09:00").json()
        col_d2 = [n for n in n_d2["notifications"] if n["notif_type"] == "cc_collection_reminder"]
        self.assertEqual(len(col_d2), 2)
        newest_d2 = col_d2[0]
        self.assertEqual(newest_d2["severity"], "warning")
        self.assertIn("2 days", newest_d2["title"])
        self.assertNotIn("Cash Shortfall", newest_d2["message"])
        # Recurring income executed notification ALSO present!
        self.assertTrue(any(n["notif_type"] == "rec_income_executed" for n in n_d2["notifications"]))

        # 4c. Milestone 1 day before due date (2027-01-03)
        n_d1 = self.client.get("/api/notifications?as_of_dt=2027-01-03T09:00").json()
        col_d1 = [n for n in n_d1["notifications"] if n["notif_type"] == "cc_collection_reminder"]
        self.assertEqual(len(col_d1), 3)
        self.assertIn("1 day", col_d1[0]["title"])

        # 5. Settle both friend receivables to ₹0 before next cycle's due-4 (2027-01-31 for Feb 4 due date)
        self.client.post(
            "/api/transactions",
            json={"date": "2027-01-03", "action_type": "transfer", "from_type": "person", "from_id": love_id, "to_type": "wallet", "to_id": icici_id, "amount": 2000.0},
        )
        self.client.post(
            "/api/transactions",
            json={"date": "2027-01-03", "action_type": "transfer", "from_type": "person", "from_id": garv_id, "to_type": "wallet", "to_id": icici_id, "amount": 1000.0},
        )
        # Re-open at next billing cycle due-4 (2027-01-31 -> next due 2027-02-04): ₹0 receivable -> NO new collection reminder!
        n_next = self.client.get("/api/notifications?as_of_dt=2027-01-31T09:00").json()
        col_next = [n for n in n_next["notifications"] if n["notif_type"] == "cc_collection_reminder"]
        self.assertEqual(len(col_next), 3)

        # Mark read & Clear All Read tidies up cleanly
        self.assertEqual(self.client.post("/api/notifications/read", json={"mark_all": True}).status_code, 200)
        clr = self.client.delete("/api/notifications/clear-read").json()
        self.assertGreater(clr["deleted"], 0)
        self.assertEqual(len(self.client.get("/api/notifications?as_of_dt=2027-01-31T09:00").json()["notifications"]), 0)

    # ------------------------------------------------------------------
    # 19. Confirmed vs Potential Receivables, Waterfall Coverage & Advisor
    # ------------------------------------------------------------------
    def test_19_confirmed_potential_receivables_waterfall_and_advisor(self) -> None:
        self._login()
        _, wallets, people = self._meta_maps()
        icici_id = wallets["ICICI"]
        cc_id = wallets["Axis Bank Credit Card"]
        love_id = people["Lovepreet"]
        papa_id = people["Papa"]
        anubhav_id = people["Anubhav"]
        garv_id = people["Garvit"]

        # Reject invalid receivable_status cleanly
        self.assertEqual(
            self.client.patch(f"/api/people/{love_id}", json={"receivable_status": "invalid_val"}).status_code,
            400,
        )

        # Setup:
        # - Liquid Cash: ₹5,737.63 (after seeding opening balance to cover the ₹26,513.97 lent out)
        # - CC Billed Due (before Dec 16): ₹25,170.17; CC Unbilled (after Dec 16): ₹3,543.08 -> Utilization = 28713.25 / 42000 = 68.4%
        # - Payables: Garvit ₹3,500.00
        # - Receivables: Lovepreet ₹6,935.00, Papa ₹6,505.00, Anubhav ₹13,073.97 -> Total owed_to_me = ₹26,513.97
        # - Locked Reserve: ₹8,000.00 (excluded completely from Cycle 1, Cycle 2, Advisor!)
        self.client.patch(f"/api/wallets/{icici_id}", json={"opening_balance": round(5737.63 + 6935.0 + 6505.0 + 13073.97, 2)})
        self.client.patch(f"/api/wallets/{cc_id}", json={"opening_balance": -25170.17, "prev_billed_due": 25170.17, "prev_unbilled": 0.0, "credit_limit": 42000.0})
        self.assertEqual(self.client.post("/api/transactions", json={"date": "2026-12-18", "action_type": "expense", "paid_by_type": "wallet", "wallet_id": cc_id, "amount": 3543.08, "category_name": "Shopping", "is_split": False}).status_code, 201)
        self.assertEqual(self.client.post("/api/transactions", json={"date": "2026-12-18", "action_type": "expense", "paid_by_type": "person", "paid_by_person_id": garv_id, "amount": 3500.0, "category_name": "Food", "is_split": False, "borrow_mode": "liability_only", "note": "Paid share"}).status_code, 201)
        self.assertEqual(self.client.post("/api/transactions", json={"date": "2026-12-18", "action_type": "transfer", "from_type": "wallet", "from_id": icici_id, "to_type": "person", "to_id": love_id, "amount": 6935.0, "category_name": "Lend"}).status_code, 201)
        self.assertEqual(self.client.post("/api/transactions", json={"date": "2026-12-18", "action_type": "transfer", "from_type": "wallet", "from_id": icici_id, "to_type": "person", "to_id": papa_id, "amount": 6505.0, "category_name": "Lend"}).status_code, 201)
        self.assertEqual(self.client.post("/api/transactions", json={"date": "2026-12-18", "action_type": "transfer", "from_type": "wallet", "from_id": icici_id, "to_type": "person", "to_id": anubhav_id, "amount": 13073.97, "category_name": "Lend"}).status_code, 201)
        self.assertEqual(self.client.post("/api/reserves", json={"name": "Emergency Reserve", "target_amount": 20000.0, "initial_amount": 8000.0}).status_code, 201)
        self.assertEqual(self.client.post("/api/recurring-incomes?as_of_dt=2026-12-22T10:00", json={"name": "Salary", "income_type": "salary", "amount": 28333.0, "start_date": "2026-12-26", "credit_day": 26, "credit_time": "04:30", "duration_months": 0, "wallet_id": icici_id}).status_code, 201)
        self.assertEqual(self.client.post("/api/bills?as_of=2026-12-22", json={"name": "Rent + Cook", "amount": 12834.0, "gen_day": 26, "due_day": 2, "due_next_month": True, "default_wallet_id": icici_id}).status_code, 201)

        # Case A: All receivables default to 'potential' (Red) -> Confirmed = 0, Uncovered Deficit = 28670.17 - 5737.63 = 22932.54
        an_a = self.client.get("/api/analytics?timeframe=this_month&as_of=2026-12-22").json()
        fe_a = an_a["friends_exposure"]
        c1_a = an_a["spend_capacity"]["waterfall"]["cycle1"]
        c2_a = an_a["spend_capacity"]["waterfall"]["cycle2"]
        adv_a = an_a["spend_capacity"]["waterfall"]["advisor"]
        self.assertAlmostEqual(fe_a["confirmed_receivables"], 0.0)
        self.assertAlmostEqual(fe_a["potential_receivables"], 26513.97)
        self.assertAlmostEqual(c1_a["confirmed_receivables"] + c1_a["potential_receivables"], fe_a["owed_to_me"])
        self.assertEqual(c1_a["coverage_status"], "uncovered_deficit")
        self.assertAlmostEqual(c1_a["cash_shortfall"], 22932.54)
        self.assertAlmostEqual(c1_a["uncovered_after_receivables"], 22932.54)
        self.assertAlmostEqual(c1_a["covered_pct"], round((5737.63 / 28670.17) * 100.0, 1))
        self.assertLess(c1_a["covered_pct"], 100.0)
        self.assertAlmostEqual(c2_a["carry_forward_net"], -22932.54)
        self.assertAlmostEqual(c2_a["projected_balance"], round(-22932.54 + 28333.0 - (3543.08 + 12834.0), 2))
        self.assertIn("Essential-Only", adv_a["daily_label"])
        # Exact <30% utilization paydown check: 28713.25 - (0.30 * 42000 = 12600) = 16113.25
        self.assertAlmostEqual(adv_a["util_paydown_for_30pct"], 16113.25)
        self.assertIn("16,113.25", adv_a["util_text"])

        # Case B: Toggle Papa & Lovepreet to 'confirmed' (Green) -> Confirmed = 13,440.00; Potential = 13,073.97
        # Verify persistence across subsequent GET /api/people
        self.assertEqual(self.client.patch(f"/api/people/{papa_id}", json={"receivable_status": "confirmed"}).status_code, 200)
        self.assertEqual(self.client.patch(f"/api/people/{love_id}", json={"receivable_status": "confirmed"}).status_code, 200)
        ppl = {p["id"]: p for p in self.client.get("/api/people").json()}
        self.assertEqual(ppl[papa_id]["receivable_status"], "confirmed")
        self.assertEqual(ppl[love_id]["receivable_status"], "confirmed")
        self.assertEqual(ppl[anubhav_id]["receivable_status"], "potential")

        an_b = self.client.get("/api/analytics?timeframe=this_month&as_of=2026-12-22").json()
        c1_b = an_b["spend_capacity"]["waterfall"]["cycle1"]
        c2_b = an_b["spend_capacity"]["waterfall"]["cycle2"]
        adv_b = an_b["spend_capacity"]["waterfall"]["advisor"]
        self.assertAlmostEqual(c1_b["confirmed_receivables"], 13440.0)
        self.assertAlmostEqual(c1_b["potential_receivables"], 13073.97)
        self.assertAlmostEqual(c1_b["confirmed_receivables"] + c1_b["potential_receivables"], 26513.97)
        # Repayment capacity = 5737.63 + 13440.0 = 19177.63 < 28670.17 -> Uncovered deficit = 9492.54
        self.assertEqual(c1_b["coverage_status"], "uncovered_deficit")
        self.assertAlmostEqual(c1_b["receivables_needed_to_cover"], 13440.0)
        self.assertAlmostEqual(c1_b["uncovered_after_receivables"], 9492.54)
        self.assertAlmostEqual(c2_b["carry_forward_net"], -9492.54)
        self.assertAlmostEqual(c2_b["projected_balance"], round(-9492.54 + 28333.0 - (3543.08 + 12834.0), 2))
        self.assertIn("Lovepreet", adv_b["collect_text"])
        self.assertIn("Papa", adv_b["collect_text"])

        # Case C: Mark Anubhav 'confirmed' as well -> Confirmed = 26,513.97; Liquid + Confirmed = 32,251.60 >= 28,670.17 -> 'collect_confirmed'!
        self.assertEqual(self.client.patch(f"/api/people/{anubhav_id}", json={"receivable_status": "confirmed"}).status_code, 200)
        an_c = self.client.get("/api/analytics?timeframe=this_month&as_of=2026-12-22").json()
        c1_c = an_c["spend_capacity"]["waterfall"]["cycle1"]
        self.assertEqual(c1_c["coverage_status"], "collect_confirmed")
        self.assertAlmostEqual(c1_c["cash_shortfall"], 22932.54)
        self.assertAlmostEqual(c1_c["receivables_needed_to_cover"], 22932.54)
        self.assertAlmostEqual(c1_c["uncovered_after_receivables"], 0.0)
        self.assertAlmostEqual(c1_c["covered_pct"], 100.0)
        self.assertAlmostEqual(c1_c["safe_to_spend"], round(32251.60 - 28670.17, 2))
        # Toggle Anubhav back to 'potential' (Red) -> immediately reverts to Case B
        self.assertEqual(self.client.patch(f"/api/people/{anubhav_id}", json={"receivable_status": "potential"}).status_code, 200)
        an_b2 = self.client.get("/api/analytics?timeframe=this_month&as_of=2026-12-22").json()
        self.assertAlmostEqual(an_b2["spend_capacity"]["waterfall"]["cycle1"]["uncovered_after_receivables"], 9492.54)

        # Case D: Payables This Cycle vs Deferred via POST /api/people/{id}/status + invalid guard
        self.assertEqual(
            self.client.post(f"/api/people/{garv_id}/status", json={"payable_status": "bad_pay_status"}).status_code,
            400,
        )
        self.assertEqual(an_b2["spend_capacity"]["waterfall"]["cycle1"]["current_cycle_payables"], 3500.0)
        self.assertEqual(an_b2["spend_capacity"]["waterfall"]["cycle1"]["deferred_payables"], 0.0)
        self.assertEqual(
            self.client.post(f"/api/people/{garv_id}/status", json={"payable_status": "deferred"}).status_code,
            200,
        )
        ppl_d = {p["id"]: p for p in self.client.get("/api/people").json()}
        self.assertEqual(ppl_d[garv_id]["payable_status"], "deferred")
        an_d = self.client.get("/api/analytics?timeframe=this_month&as_of=2026-12-22").json()
        c1_d = an_d["spend_capacity"]["waterfall"]["cycle1"]
        c2_d = an_d["spend_capacity"]["waterfall"]["cycle2"]
        adv_d = an_d["spend_capacity"]["waterfall"]["advisor"]
        # Deferred ₹3,500 removed from Cycle 1 commitments: 28,670.17 - 3,500.00 = 25,170.17
        # Uncovered deficit drops from 9,492.54 -> 5,992.54; current_cycle_payables + deferred_payables == i_owe (3,500.0)
        self.assertAlmostEqual(c1_d["current_cycle_payables"], 0.0)
        self.assertAlmostEqual(c1_d["deferred_payables"], 3500.0)
        self.assertAlmostEqual(c1_d["current_cycle_payables"] + c1_d["deferred_payables"], 3500.0)
        self.assertAlmostEqual(c1_d["total_commitments"], 25170.17)
        self.assertAlmostEqual(c1_d["uncovered_after_receivables"], 5992.54)
        self.assertAlmostEqual(c2_d["carry_forward_net"], -5992.54)
        self.assertIn("Deferred liabilities", adv_d["collect_text"])
        self.assertIn("Garvit", adv_d["collect_text"])
        # Toggle Garvit back to 'current_cycle' -> reverts cleanly
        self.assertEqual(
            self.client.post(f"/api/people/{garv_id}/status", json={"payable_status": "current_cycle"}).status_code,
            200,
        )
        an_d2 = self.client.get("/api/analytics?timeframe=this_month&as_of=2026-12-22").json()
        self.assertAlmostEqual(an_d2["spend_capacity"]["waterfall"]["cycle1"]["current_cycle_payables"], 3500.0)
        self.assertAlmostEqual(an_d2["spend_capacity"]["waterfall"]["cycle1"]["uncovered_after_receivables"], 9492.54)
        self._assert_accounting_conservation("after confirmed/potential & this-cycle/deferred toggles and waterfall checks")

    # ------------------------------------------------------------------
    # 20. Security, Sync, Rollover & Deduplication Regressions
    # ------------------------------------------------------------------
    def test_20_coderabbit_bugfix_regressions(self) -> None:
        import re
        from unittest.mock import patch

        root = Path(__file__).resolve().parent
        # 1. No duplicate API routes in app.py and no duplicate Auto-Pay handlers in static/app.js
        app_src = (root / "app.py").read_text(encoding="utf-8")
        route_defs = re.findall(r'@app\.(get|post|patch|put|delete)\("([^"]+)"', app_src)
        self.assertEqual(len(route_defs), len(set(route_defs)), f"Duplicate routes found: {route_defs}")

        js_src = (root / "static" / "app.js").read_text(encoding="utf-8")
        self.assertEqual(js_src.count("function renderAutoPaysSection()"), 1)
        self.assertEqual(js_src.count("$('#apm-form').addEventListener('submit'"), 1)

        # 2. Unauthenticated health/auth/status do not leak storage diagnostics
        r_health = self.client.get("/api/health")
        self.assertEqual(r_health.status_code, 200)
        self.assertEqual(r_health.json(), {"status": "ok"})
        r_status = self.client.get("/api/auth/status")
        self.assertEqual(r_status.status_code, 200)
        self.assertEqual(set(r_status.json()["storage"].keys()), {"mode"})

        # 3. _PgCursorWrapper & _PgConnectionWrapper preserve rowcount
        pg_cur = db._PgCursorWrapper(rows=[{"id": 10}], rowcount=3)
        self.assertEqual(pg_cur.rowcount, 3)

        class _DummyRawCur:
            def __init__(self) -> None:
                self.description = None
                self.rowcount = 4
            def execute(self, sql, params):
                pass
            def fetchone(self):
                return None
            def close(self):
                pass

        class _DummyRawConn:
            def cursor(self):
                return _DummyRawCur()

        pg_conn = db._PgConnectionWrapper(_DummyRawConn())
        wrapped = pg_conn.execute("UPDATE users SET username = ? WHERE id = ?", ("admin", 1))
        self.assertEqual(wrapped.rowcount, 4)

        # 4. Transient storage outage returns HTTP 503 (with generic safe message) and suspended-store 403 triggers fallback only after listing succeeds
        from vercel.blob.errors import BlobAccessError

        self.assertFalse(db._is_blob_suspended_error(RuntimeError("502 Bad Gateway timeout")))
        self.assertFalse(db._is_blob_suspended_error(BlobAccessError("Access denied"), after_listing=False))
        self.assertTrue(db._is_blob_suspended_error(BlobAccessError("Access denied"), after_listing=True))
        self.assertFalse(db._is_blob_suspended_error(BlobAccessError("Invalid token"), after_listing=True))
        self.assertTrue(db._is_blob_suspended_error(RuntimeError("store_suspended: quota exceeded")))
        self._login()
        with patch.object(db, "sync_blob_for_request", side_effect=db.TransientStorageError("secret token xyz")):
            r_503 = self.client.get("/api/dashboard")
            self.assertEqual(r_503.status_code, 503)
            self.assertNotIn("secret token", r_503.text)

        # 5. SSL verification stays enabled on require & sslrootcert=system
        import ssl
        import sys
        import types

        captured_ssl: list[ssl.SSLContext] = []

        def _fake_connect(**kw):
            captured_ssl.append(kw.get("ssl_context"))
            return _DummyRawConn()

        fake_dbapi = types.SimpleNamespace(connect=_fake_connect)
        fake_pg_pkg = types.SimpleNamespace(dbapi=fake_dbapi)
        with patch.dict(sys.modules, {"pg8000": fake_pg_pkg, "pg8000.dbapi": fake_dbapi}):
            db._connect_postgres("postgresql://u:p@ep-test.neon.tech/neondb?sslmode=require&sslrootcert=system")
        self.assertEqual(len(captured_ssl), 1)
        self.assertEqual(captured_ssl[0].verify_mode, ssl.CERT_REQUIRED)
        self.assertFalse(captured_ssl[0].check_hostname)

        # 6. Failed _blob_push inside atomic_tx rolls back local SQLite DB so retries never duplicate writes
        _, wallets, _ = self._meta_maps()
        saved_blob_tok = os.environ.get("BLOB_READ_WRITE_TOKEN")
        saved_fin_path = os.environ.pop("FINANCE_DB_PATH", None)
        os.environ["BLOB_READ_WRITE_TOKEN"] = "vercel_blob_rw_test_rollback_123"
        try:
            with (
                patch.object(db, "get_db_path", return_value=self.db_path),
                patch.object(db, "_blob_pull", return_value=(False, False)),
                patch.object(db, "_blob_push", side_effect=db.TransientStorageError("upload rate limited")),
            ):
                with self.assertRaises(db.TransientStorageError):
                    db.create_transaction(
                        {
                            "date": "2026-12-20",
                            "action_type": "income",
                            "wallet_id": wallets["ICICI"],
                            "amount": 777.0,
                            "category_name": "Salary",
                        }
                    )
        finally:
            if saved_fin_path is not None:
                os.environ["FINANCE_DB_PATH"] = saved_fin_path
            if saved_blob_tok is None:
                os.environ.pop("BLOB_READ_WRITE_TOKEN", None)
            else:
                os.environ["BLOB_READ_WRITE_TOKEN"] = saved_blob_tok
        icici_bal_after_fail = next(w for w in self.client.get("/api/dashboard").json()["wallets"] if w["name"] == "ICICI")["balance"]
        self.assertAlmostEqual(icici_bal_after_fail, 0.0)

        # 7. Unpaid overdue recurring bill remains visible across month boundary, handles Dec-1 prior Nov cycle, and skips paused cycles
        from datetime import datetime, timezone

        with patch.object(db, "_utc_now", return_value=datetime(2026, 12, 20, 4, 30, 0, tzinfo=timezone.utc)):
            r_bill = self.client.post(
                "/api/bills?as_of=2026-12-20",
                json={
                    "name": "Cross-Month Rent",
                    "amount": 10000.0,
                    "gen_day": 26,
                    "due_day": 2,
                    "due_next_month": True,
                    "default_wallet_id": wallets["ICICI"],
                },
            )
            self.assertEqual(r_bill.status_code, 201)
        bills_jan15 = self.client.get("/api/bills?as_of=2027-01-15").json()["bills"]
        rent_bill = next(b for b in bills_jan15 if b["id"] == r_bill.json()["id"])
        self.assertEqual(rent_bill["cycle_key"], "2026-12")
        self.assertEqual(rent_bill["status"], "overdue")
        bills_feb15 = self.client.get("/api/bills?as_of=2027-02-15").json()["bills"]
        rent_bill_feb = next(b for b in bills_feb15 if b["id"] == r_bill.json()["id"])
        self.assertEqual(rent_bill_feb["cycle_key"], "2026-12")
        self.assertEqual(rent_bill_feb["status"], "overdue")

        # Pause from 2027-01-10 -> Resume on 2027-03-15 skips 2027-01/2027-02 without resurrecting skipped cycle as overdue
        with patch.object(db, "_utc_now", return_value=datetime(2027, 1, 1, 4, 30, 0, tzinfo=timezone.utc)):
            r_sub = self.client.post(
                "/api/bills?as_of=2027-01-01",
                json={"name": "Gym Pause Test", "amount": 1200.0, "gen_day": 5, "due_day": 15, "due_next_month": False},
            )
            self.assertEqual(r_sub.status_code, 201)
        sub_id = r_sub.json()["id"]
        self.client.patch(f"/api/bills/{sub_id}?as_of=2027-01-10", json={"is_paused": True})
        resumed = self.client.patch(f"/api/bills/{sub_id}?as_of=2027-03-20", json={"is_paused": False}).json()
        self.assertEqual(resumed["cycle_key"], "2027-03")

        # Next-month bill created Dec 1 preserves unpaid Nov cycle (due Dec 2) even on Dec 26
        with patch.object(db, "_utc_now", return_value=datetime(2026, 12, 1, 4, 30, 0, tzinfo=timezone.utc)):
            r_nov = self.client.post(
                "/api/bills?as_of=2026-12-01",
                json={"name": "Nov Boundary Bill", "amount": 900.0, "gen_day": 26, "due_day": 2, "due_next_month": True},
            )
            self.assertEqual(r_nov.status_code, 201)
        dec26_bills = self.client.get("/api/bills?as_of=2026-12-26").json()["bills"]
        nov_b = next(b for b in dec26_bills if b["id"] == r_nov.json()["id"])
        self.assertEqual(nov_b["cycle_key"], "2026-11")
        self.assertEqual(nov_b["status"], "overdue")

        # 7b. Daily Spending Rhythm separates full-month Weekday sums (with exact dates) vs current Mon-Sun week
        self.client.post(
            "/api/transactions",
            json={"date": "2026-12-17", "action_type": "expense", "paid_by_type": "wallet", "wallet_id": wallets["SBI"], "amount": 140.0, "category_name": "Food"},
        )
        self.client.post(
            "/api/transactions",
            json={"date": "2026-12-21", "action_type": "expense", "paid_by_type": "wallet", "wallet_id": wallets["SBI"], "amount": 320.0, "category_name": "Food"},
        )
        self.client.post(
            "/api/transactions",
            json={"date": "2026-12-23", "action_type": "expense", "paid_by_type": "wallet", "wallet_id": wallets["SBI"], "amount": 65.0, "category_name": "Other"},
        )
        rhythm_res = self.client.get("/api/analytics?timeframe=this_month&as_of=2026-12-23").json()["spending_rhythm"]
        wd_thu = next(w for w in rhythm_res["by_weekday"] if w["label"] == "Thu")
        self.assertAlmostEqual(wd_thu["amount"], 140.0)
        self.assertEqual(wd_thu["dates"], ["2026-12-17"])
        wk_mon, _, wk_wed, wk_thu, wk_fri, wk_sat, wk_sun = rhythm_res["by_this_week"]
        self.assertEqual(wk_mon["label"], "Mon 21")
        self.assertAlmostEqual(wk_mon["amount"], 320.0)
        self.assertTrue(wk_wed["is_today"])
        self.assertAlmostEqual(wk_wed["amount"], 65.0)
        for fut_day in (wk_thu, wk_fri, wk_sat, wk_sun):
            self.assertTrue(fut_day["is_future"])
            self.assertAlmostEqual(fut_day["amount"], 0.0)

        # 8. GET as_of_dt clock override is ignored when FINANCE_ALLOW_CLOCK_OVERRIDE is unset
        self.client.post(
            "/api/transactions",
            json={"date": "2026-12-10", "action_type": "income", "wallet_id": wallets["ICICI"], "amount": 5000.0, "category_name": "Salary"},
        )
        self.client.post(
            "/api/autopays?as_of_dt=2026-12-15T10:00",
            json={
                "name": "Clock Guard Plan",
                "amount": 500.0,
                "start_date": "2030-01-10",
                "debit_day": 10,
                "debit_time": "09:00",
                "duration_months": 1,
                "wallet_id": wallets["ICICI"],
            },
        )
        saved_flag = os.environ.pop("FINANCE_ALLOW_CLOCK_OVERRIDE", None)
        try:
            dash_blocked = self.client.get("/api/dashboard?as_of_dt=2030-01-15T10:00").json()
            self.assertAlmostEqual(
                next(w for w in dash_blocked["wallets"] if w["name"] == "ICICI")["balance"],
                5000.0,
            )
        finally:
            if saved_flag is not None:
                os.environ["FINANCE_ALLOW_CLOCK_OVERRIDE"] = saved_flag
        dash_allowed = self.client.get("/api/dashboard?as_of_dt=2030-01-15T10:00").json()
        self.assertAlmostEqual(
            next(w for w in dash_allowed["wallets"] if w["name"] == "ICICI")["balance"],
            4500.0,
        )

    # ------------------------------------------------------------------
    # 21. Global Tactile Motion Primitives & 10s Undo Queue Contracts
    # ------------------------------------------------------------------
    def test_21_global_motion_primitives_and_undo_contract(self) -> None:
        self._login()
        r_idx = self.client.get("/")
        self.assertEqual(r_idx.status_code, 200)
        html = r_idx.text

        r_js = self.client.get("/static/app.js")
        self.assertEqual(r_js.status_code, 200)
        js = r_js.text

        # All 7 decoupled motion modules exist and are served HTTP 200 in script load order
        motion_files = (
            "/static/motion/index.js",
            "/static/motion/ExpandableSearch.js",
            "/static/motion/ElasticTabs.js",
            "/static/motion/SquashToggle.js",
            "/static/motion/OriginPopover.js",
            "/static/motion/HoldToConfirmButton.js",
            "/static/motion/UndoToastProvider.js",
            "/static/motion/StackedCardDeck.js",
        )
        motion_sources = {}
        for mf in motion_files:
            self.assertIn(mf, html, f"index.html missing motion script {mf}")
            rm = self.client.get(mf)
            self.assertEqual(rm.status_code, 200, f"Motion module {mf} failed to serve")
            motion_sources[mf] = rm.text

        # Verify ExpandableSearch, ElasticTabs, SquashToggle, OriginPopover, HoldToConfirmButton & UndoToastProvider specs
        self.assertIn("prefersReducedMotion", motion_sources["/static/motion/index.js"])
        self.assertIn("cubic-bezier(0.22, 1, 0.36, 1)", motion_sources["/static/motion/ExpandableSearch.js"])
        self.assertIn("ResizeObserver", motion_sources["/static/motion/ElasticTabs.js"])
        self.assertIn("MutationObserver", motion_sources["/static/motion/ElasticTabs.js"])
        self.assertIn("0.36s cubic-bezier(0.22, 1, 0.36, 1) 40ms", motion_sources["/static/motion/ElasticTabs.js"])
        self.assertIn("stiffness: 420", motion_sources["/static/motion/SquashToggle.js"])
        self.assertIn("damping: 22", motion_sources["/static/motion/SquashToggle.js"])
        self.assertIn("transformOrigin", motion_sources["/static/motion/OriginPopover.js"])
        self.assertIn("HOLD_DURATION_MS = 1300", motion_sources["/static/motion/HoldToConfirmButton.js"])
        self.assertIn("PEEK_OFFSETS", motion_sources["/static/motion/StackedCardDeck.js"])
        self.assertIn("fl:hold-confirm", motion_sources["/static/motion/HoldToConfirmButton.js"])
        self.assertIn("focusout", motion_sources["/static/motion/HoldToConfirmButton.js"])
        self.assertIn("UNDO_WINDOW_MS = 10000", motion_sources["/static/motion/UndoToastProvider.js"])
        self.assertIn("reserveKey", motion_sources["/static/motion/UndoToastProvider.js"])
        self.assertIn("beforeunload", motion_sources["/static/motion/UndoToastProvider.js"])

        # Verify every ElasticTabs container and screen control exists in HTML & JS
        for eid in (
            "top-nav-tabs",
            "header-search-wrap",
            "header-search-shell",
            "header-search-trigger",
            "header-search-clear",
            "people-view-tabs",
            "people-menu-btn",
            "inv-subtabs",
            "inv-hide-zero-btn",
            "inv-menu-btn",
            "inv-trades-tbody",
            "reserves-filter-bar",
            "reserves-menu-btn",
            "bills-menu-btn",
            "hist-quick-actions",
            "hist-sort-btn",
            "settings-backup-menu-btn",
            "acct-drawer-tabs",
        ):
            self.assertIn(f'id="{eid}"', html, f"Missing motion UI container #{eid}")

        # Zero legacy confirm() blocking dialogs on delete paths; unified fl:hold-confirm + undoQueue used everywhere
        for legacy_confirm in (
            "Delete this transaction?",
            "Delete goal",
            "Delete this reserve entry?",
            "Delete Auto-Pay",
            "Delete recurring bill",
            "Delete recurring income",
        ):
            self.assertNotIn(legacy_confirm, js, f"Legacy confirm() prompt still present: {legacy_confirm}")

        for contract_marker in (
            "fl:hold-confirm",
            "queueTransactionDelete",
            "queueClearReadNotifications",
            "undoQueue.enqueueDelete",
            "reapplyOnRefresh",
            "onCommitError",
            "_cancelDrawerAnims",
            "tx.my_share ?? amt",
            "keepalive: true",
            "Motion.ElasticTabs.mount",
            "#reserves-filter-bar",
            "#an-rhythm-bar",
            "#bills-hist-filter-bar",
            "#hist-quick-actions",
            "#pop-notif-filters",
            "#notif-filters",
            "#theme-selector",
            "#rem-mode-pills",
            ".qa-split-mode-bar",
            "Motion.ExpandableSearch?.init",
            "Motion.OriginPopover?.openMenu",
            "Motion.SquashToggle?.bounceBySelector",
            "Motion.StackedCardDeck.create",
        ):
            self.assertIn(contract_marker, js, f"Missing motion integration contract in app.js: {contract_marker}")

        # Reduced-motion accessibility rules & Optical Glass tiers present in index.html
        self.assertIn("@media (prefers-reduced-motion: reduce)", html)
        self.assertIn(".fl-hold-btn", html)
        self.assertIn(".fl-elastic-pill", html)
        self.assertIn(".bills-deck-card", html)
        self.assertIn("/static/glass/OpticalGlass.js", html)
        r_glass = self.client.get("/static/glass/OpticalGlass.js")
        self.assertEqual(r_glass.status_code, 200)
        self.assertIn("sdRoundedBox", r_glass.text)
        self.assertIn("refract(", r_glass.text)
        self.assertIn("webglcontextlost", r_glass.text)
        for optical_tier in (
            "optical-glass-surface",
            "optical-glass-elevated",
            "optical-glass-pill",
            "optical-glass-control",
        ):
            self.assertIn(optical_tier, html)

        # Midnight Navy & Ice Slate Optical Liquid Glass palette (zero legacy Deep Forest remnants)
        for token_hex in ("#111522", "#1E263B", "#303D59", "#536684", "#98A9C4", "#DCE3EF", "#EEF2F8"):
            self.assertIn(token_hex, html)
        self.assertIn("wallet-glass-card", js)
        for legacy_hex in ("#17251F", "#344B3A", "#65745A", "#A6A078", "#D6C99A", "#F1EBDD", "cp-grad-"):
            self.assertNotIn(legacy_hex, html, f"Legacy style {legacy_hex} still present in index.html")
            self.assertNotIn(legacy_hex, js, f"Legacy style {legacy_hex} still present in app.js")
            self.assertNotIn(legacy_hex, r_glass.text, f"Legacy style {legacy_hex} still present in OpticalGlass.js")

    def test_22_full_settlement_variance_and_atomic_delete(self) -> None:
        self._login()
        meta = self.client.get("/api/meta").json()
        icici_id = next(w["id"] for w in meta["wallets"] if w["name"] == "ICICI")
        aagam_id = next(p["id"] for p in meta["people"] if p["name"] == "Aagam")
        anubhav_id = next(p["id"] for p in meta["people"] if p["name"] == "Anubhav")

        # Seed clean starting bank balance and exact ₹3,756.35 receivable (Aagam) & payable (Anubhav)
        r_inc = self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-01",
                "action_type": "income",
                "wallet_id": icici_id,
                "category_name": "Salary",
                "amount": 50000.00,
                "note": "Base liquidity",
            },
        )
        self.assertEqual(r_inc.status_code, 201)

        r_lend = self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-10",
                "action_type": "transfer",
                "from_type": "wallet",
                "from_id": icici_id,
                "to_type": "person",
                "to_id": aagam_id,
                "amount": 3756.35,
                "category_name": "Lend",
                "note": "Loan to Aagam",
            },
        )
        self.assertEqual(r_lend.status_code, 201)

        r_borrow = self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-12",
                "action_type": "expense",
                "paid_by_type": "person",
                "paid_by_person_id": anubhav_id,
                "borrow_mode": "liability_only",
                "category_name": "Food",
                "amount": 3756.35,
                "my_share": 3756.35,
                "note": "Bill paid by Anubhav",
            },
        )
        self.assertEqual(r_borrow.status_code, 201)

        def _snap():
            dash = self.client.get("/api/dashboard").json()
            an = self.client.get("/api/analytics", params={"timeframe": "all_time"}).json()
            ppl = {p["id"]: p["balance"] for p in self.client.get("/api/people").json()}
            icici_bal = next(w["balance"] for w in dash["wallets"] if w["id"] == icici_id)
            return dash, an, ppl, icici_bal

        base_dash, base_an, base_ppl, base_icici = _snap()
        self.assertAlmostEqual(base_icici, 46243.65, places=2)
        self.assertAlmostEqual(base_ppl[aagam_id], 3756.35, places=2)
        self.assertAlmostEqual(base_ppl[anubhav_id], -3756.35, places=2)
        base_nw = base_dash["kpis"]["true_net_worth"]
        base_real_exp = base_an["kpis"]["period_expenses"]
        base_real_inc = base_an["kpis"]["period_income"]

        # 1. Negative amount rejected
        r_neg = self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-20",
                "action_type": "transfer",
                "from_type": "person",
                "from_id": aagam_id,
                "to_type": "wallet",
                "to_id": icici_id,
                "amount": -10,
                "full_settlement": True,
            },
        )
        self.assertEqual(r_neg.status_code, 400)

        # 2. Large difference (>₹200 or >10%) blocked unless confirm_large_variance=True
        r_guard = self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-20",
                "action_type": "transfer",
                "from_type": "person",
                "from_id": aagam_id,
                "to_type": "wallet",
                "to_id": icici_id,
                "amount": 3000.00,
                "full_settlement": True,
                "confirm_large_variance": False,
            },
        )
        self.assertEqual(r_guard.status_code, 400)

        # 3A. Short Receipt (₹3,700.00 on ₹3,756.35 -> variance -₹56.35 loss)
        r_sr = self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-20",
                "action_type": "transfer",
                "from_type": "person",
                "from_id": aagam_id,
                "to_type": "wallet",
                "to_id": icici_id,
                "amount": 3700.00,
                "note": "UPI short settle",
                "full_settlement": True,
                "confirm_large_variance": False,
            },
        )
        self.assertEqual(r_sr.status_code, 201)
        sr_body = r_sr.json()
        self.assertEqual(len(sr_body["linked_transactions"]), 2)
        sr_cash, sr_var = sr_body["linked_transactions"]
        self.assertEqual(sr_cash["settlement_role"], "cash")
        self.assertEqual(sr_var["settlement_role"], "variance")
        self.assertEqual(sr_var["action_type"], "expense")
        self.assertEqual(sr_var["category_name"], "Settlement Adjustments / Rounding")
        self.assertAlmostEqual(sr_var["amount"], 56.35, places=2)

        d1, an1, ppl1, icici1 = _snap()
        self.assertAlmostEqual(icici1, round(base_icici + 3700.00, 2), places=2)
        self.assertAlmostEqual(ppl1[aagam_id], 0.00, places=2)
        self.assertAlmostEqual(d1["kpis"]["true_net_worth"], round(base_nw - 56.35, 2), places=2)
        self.assertAlmostEqual(an1["kpis"]["period_expenses"], base_real_exp, places=2)
        self.assertAlmostEqual(an1["settlement_adjustments"]["losses"], 56.35, places=2)

        # Updating either linked row must be guarded
        self.assertEqual(
            self.client.put(
                f"/api/transactions/{sr_var['id']}",
                json={"date": "2026-12-20", "action_type": "expense", "wallet_id": icici_id, "amount": 10.0},
            ).status_code,
            400,
        )

        # Atomic delete via variance row removes BOTH entries and restores exact ₹3,756.35
        self.assertEqual(self.client.delete(f"/api/transactions/{sr_var['id']}").status_code, 200)
        self.assertEqual(self.client.get(f"/api/transactions/{sr_cash['id']}").status_code, 404)
        d1_rb, _, ppl1_rb, icici1_rb = _snap()
        self.assertAlmostEqual(icici1_rb, base_icici, places=2)
        self.assertAlmostEqual(ppl1_rb[aagam_id], 3756.35, places=2)
        self.assertAlmostEqual(d1_rb["kpis"]["true_net_worth"], base_nw, places=2)

        # 3B. Excess Receipt (₹3,800.00 on ₹3,756.35 -> variance +₹43.65 gain)
        r_er = self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-21",
                "action_type": "transfer",
                "from_type": "person",
                "from_id": aagam_id,
                "to_type": "wallet",
                "to_id": icici_id,
                "amount": 3800.00,
                "full_settlement": True,
            },
        )
        self.assertEqual(r_er.status_code, 201)
        er_cash, er_var = r_er.json()["linked_transactions"]
        self.assertEqual(er_var["action_type"], "income")
        self.assertAlmostEqual(er_var["amount"], 43.65, places=2)
        d2, an2, ppl2, icici2 = _snap()
        self.assertAlmostEqual(icici2, round(base_icici + 3800.00, 2), places=2)
        self.assertAlmostEqual(ppl2[aagam_id], 0.00, places=2)
        self.assertAlmostEqual(d2["kpis"]["true_net_worth"], round(base_nw + 43.65, 2), places=2)
        self.assertAlmostEqual(an2["kpis"]["period_income"], base_real_inc, places=2)
        self.assertEqual(self.client.delete(f"/api/transactions/{er_cash['id']}").status_code, 200)
        self.assertEqual(self.client.get(f"/api/transactions/{er_var['id']}").status_code, 404)

        # 4A. Short Payment (pay ₹3,700.00 on -₹3,756.35 payable -> variance +₹56.35 discount gain)
        r_sp = self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-22",
                "action_type": "transfer",
                "from_type": "wallet",
                "from_id": icici_id,
                "to_type": "person",
                "to_id": anubhav_id,
                "amount": 3700.00,
                "full_settlement": True,
            },
        )
        self.assertEqual(r_sp.status_code, 201)
        sp_cash, sp_var = r_sp.json()["linked_transactions"]
        self.assertEqual(sp_var["action_type"], "income")
        self.assertAlmostEqual(sp_var["amount"], 56.35, places=2)
        d3, an3, ppl3, icici3 = _snap()
        self.assertAlmostEqual(icici3, round(base_icici - 3700.00, 2), places=2)
        self.assertAlmostEqual(ppl3[anubhav_id], 0.00, places=2)
        self.assertAlmostEqual(d3["kpis"]["true_net_worth"], round(base_nw + 56.35, 2), places=2)
        self.assertAlmostEqual(an3["kpis"]["period_income"], base_real_inc, places=2)
        self.assertEqual(self.client.delete(f"/api/transactions/{sp_cash['id']}").status_code, 200)

        # 4B. Excess Payment (pay ₹3,800.00 on -₹3,756.35 payable -> variance -₹43.65 loss)
        r_ep = self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-23",
                "action_type": "transfer",
                "from_type": "wallet",
                "from_id": icici_id,
                "to_type": "person",
                "to_id": anubhav_id,
                "amount": 3800.00,
                "full_settlement": True,
            },
        )
        self.assertEqual(r_ep.status_code, 201)
        ep_cash, ep_var = r_ep.json()["linked_transactions"]
        self.assertEqual(ep_var["action_type"], "expense")
        self.assertAlmostEqual(ep_var["amount"], 43.65, places=2)
        d4, an4, ppl4, icici4 = _snap()
        self.assertAlmostEqual(icici4, round(base_icici - 3800.00, 2), places=2)
        self.assertAlmostEqual(ppl4[anubhav_id], 0.00, places=2)
        self.assertAlmostEqual(d4["kpis"]["true_net_worth"], round(base_nw - 43.65, 2), places=2)
        self.assertAlmostEqual(an4["kpis"]["period_expenses"], base_real_exp, places=2)
        self.assertEqual(self.client.delete(f"/api/transactions/{ep_var['id']}").status_code, 200)

        # 5. Exact Match creates NO variance row (1 row only), closes to ₹0.00
        r_ex = self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-24",
                "action_type": "transfer",
                "from_type": "wallet",
                "from_id": icici_id,
                "to_type": "person",
                "to_id": anubhav_id,
                "amount": 3756.35,
                "full_settlement": True,
            },
        )
        self.assertEqual(r_ex.status_code, 201)
        self.assertEqual(len(r_ex.json()["linked_transactions"]), 1)
        self.assertAlmostEqual(_snap()[2][anubhav_id], 0.00, places=2)
        self.assertEqual(self.client.delete(f"/api/transactions/{r_ex.json()['id']}").status_code, 200)

        # 6. Full 100% Waiver (amount=0.00 with confirm_large_variance=True) creates only variance row, 0 wallet delta
        r_waive = self.client.post(
            "/api/transactions",
            json={
                "date": "2026-12-25",
                "action_type": "transfer",
                "from_type": "person",
                "from_id": aagam_id,
                "to_type": "wallet",
                "to_id": icici_id,
                "amount": 0.0,
                "full_settlement": True,
                "confirm_large_variance": True,
            },
        )
        self.assertEqual(r_waive.status_code, 201)
        w_links = r_waive.json()["linked_transactions"]
        self.assertEqual(len(w_links), 1)
        self.assertEqual(w_links[0]["settlement_role"], "variance")
        self.assertAlmostEqual(_snap()[2][aagam_id], 0.00, places=2)
        self.assertAlmostEqual(_snap()[3], base_icici, places=2)

        # Person ledger + Excel export + Frontend contract checks
        ledger = self.client.get(f"/api/people/{aagam_id}/ledger").json()
        self.assertTrue(any(en.get("settlement_group_id") for en in ledger["entries"]))
        r_xlsx = self.client.get("/api/export/excel")
        self.assertEqual(r_xlsx.status_code, 200)

        js = self.client.get("/static/app.js").text
        for marker in (
            "full-settle-toggle",
            "full-settle-preview",
            "full-settle-warn",
            "Settlement Adjustments / Rounding",
            "fullSettlementBadgeInfo",
            "linked_transactions",
        ):
            self.assertIn(marker, js)


if __name__ == "__main__":
    unittest.main(verbosity=2)
