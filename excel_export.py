"""
1-click Excel (.xlsx) exporter generating 4 formatted sheets:
Ledger, Wallet_Balances, People_Summary, and Investments.
"""

from __future__ import annotations

from io import BytesIO
from pathlib import Path
from typing import Any

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

import database as db

HEADER_FILL = PatternFill(start_color="1E293B", end_color="1E293B", fill_type="solid")
HEADER_FONT = Font(name="Calibri", size=11, bold=True, color="FFFFFF")
SUBHEADER_FILL = PatternFill(start_color="F1F5F9", end_color="F1F5F9", fill_type="solid")
BOLD_FONT = Font(name="Calibri", size=11, bold=True, color="0F172A")
REGULAR_FONT = Font(name="Calibri", size=10, color="1E293B")
GREEN_FONT = Font(name="Calibri", size=10, bold=True, color="15803D")
RED_FONT = Font(name="Calibri", size=10, bold=True, color="B91C1C")
THIN_BORDER = Border(
    bottom=Side(style="thin", color="E2E8F0"),
)
CURRENCY_FMT = "₹#,##0.00;[Red]-₹#,##0.00;\"₹0.00\""
PCT_FMT = "0.00\"%\""


def _style_header(ws: Any, headers: list[str]) -> None:
    ws.append(headers)
    ws.freeze_panes = "A2"
    ws.row_dimensions[1].height = 24
    for col_idx in range(1, len(headers) + 1):
        cell = ws.cell(row=1, column=col_idx)
        cell.fill = HEADER_FILL
        cell.font = HEADER_FONT
        cell.alignment = Alignment(horizontal="left", vertical="center")


def _auto_width(ws: Any, min_width: int = 10, max_width: int = 44) -> None:
    for col in ws.columns:
        col_letter = get_column_letter(col[0].column)
        longest = 0
        for cell in col:
            val = "" if cell.value is None else str(cell.value)
            if len(val) > longest:
                longest = len(val)
        ws.column_dimensions[col_letter].width = max(min_width, min(max_width, longest + 4))


def generate_excel_bytes(db_path: str | Path | None = None) -> bytes:
    wb = Workbook()

    # ------------------------------------------------------------------
    # Sheet 1: Ledger
    # ------------------------------------------------------------------
    ws_ledger = wb.active
    ws_ledger.title = "Ledger"
    _style_header(
        ws_ledger,
        [
            "ID",
            "Date",
            "Action",
            "From / Paid By",
            "To / Asset",
            "Category",
            "Total Amount (₹)",
            "My Share (₹)",
            "Split?",
            "Split Breakdown",
            "Quantity",
            "Note",
        ],
    )

    txs = db.list_transactions(limit=100_000, db_path=db_path)
    action_labels = {
        "expense": "Expense",
        "income": "Income",
        "transfer": "Settle / Transfer",
        "invest_buy": "Invest Buy",
        "invest_sell": "Invest Sell",
    }

    for tx in txs:
        is_liability_borrow = tx["action_type"] == "expense" and tx.get("borrow_mode") == "liability_only"
        is_settle_var = tx.get("settlement_role") == "variance"
        if is_settle_var:
            person_src = tx.get("paid_by_person_name") or tx.get("paid_by_label") or "Friend"
            from_col = person_src
            to_col = f"Waived / Rounding Loss ({person_src})" if tx["action_type"] == "expense" else f"Rounding / Discount Gain ({person_src})"
        elif tx["action_type"] == "expense":
            from_col = tx["paid_by_label"]
            to_col = "Liability Only" if is_liability_borrow else ("Personal" if not tx["is_split"] else "Shared")
        elif tx["action_type"] == "income":
            from_col = tx["category_name"]
            to_col = tx["wallet_name"]
        elif tx["action_type"] == "transfer":
            from_col = tx["from_name"]
            to_col = tx["to_name"]
        else:
            from_col = tx["wallet_name"] if tx["action_type"] == "invest_buy" else tx["asset_name"]
            to_col = tx["asset_name"] if tx["action_type"] == "invest_buy" else tx["wallet_name"]

        action_label = (
            "Settlement Variance"
            if is_settle_var
            else ("Borrow (Bill Paid)" if is_liability_borrow else action_labels.get(tx["action_type"], tx["action_type"]))
        )
        split_desc = ", ".join(
            f"{s['person_name']}: ₹{s['share_amount']:.2f}" for s in tx["splits"]
        )
        ws_ledger.append(
            [
                tx["id"],
                tx["date"],
                action_label,
                from_col,
                to_col,
                tx["category_name"],
                tx["amount"],
                tx["my_share"] if tx["action_type"] == "expense" else None,
                "Yes" if tx["is_split"] else "No",
                split_desc,
                tx["quantity"] if tx["quantity"] else None,
                tx["note"],
            ]
        )
        r = ws_ledger.max_row
        for c in range(1, 13):
            cell = ws_ledger.cell(row=r, column=c)
            cell.font = REGULAR_FONT
            cell.border = THIN_BORDER
        ws_ledger.cell(row=r, column=7).number_format = CURRENCY_FMT
        if tx["action_type"] == "expense":
            ws_ledger.cell(row=r, column=8).number_format = CURRENCY_FMT

    _auto_width(ws_ledger)

    # ------------------------------------------------------------------
    # Sheet 2: Wallet_Balances
    # ------------------------------------------------------------------
    ws_wallets = wb.create_sheet("Wallet_Balances")
    _style_header(
        ws_wallets,
        [
            "Wallet",
            "Type",
            "Description",
            "Opening Balance (₹)",
            "Current Balance (₹)",
            "Total Limit (₹)",
            "Remaining Limit (₹)",
            "Billed Amount (₹)",
            "Unbilled Amount (₹)",
            "Next / Due Date",
            "Status",
        ],
    )
    wallets = db.get_wallets(include_archived=True, db_path=db_path)
    dash = db.get_dashboard(db_path=db_path)
    type_labels = {"bank": "Bank", "cash": "Cash", "credit_card": "Credit Card (Liability)"}

    for w in wallets:
        cc = w.get("credit_card")
        ws_wallets.append(
            [
                w["name"],
                type_labels.get(w["wallet_type"], w["wallet_type"]),
                w["description"],
                w["opening_balance"],
                w["balance"],
                cc["credit_limit"] if cc else None,
                cc["available_limit"] if cc else None,
                cc["billed_due"] if cc else None,
                cc["unbilled_amount"] if cc else None,
                cc["due_date"] if cc else "",
                "Archived" if w["is_archived"] else "Active",
            ]
        )
        r = ws_wallets.max_row
        for c in range(1, 12):
            ws_wallets.cell(row=r, column=c).font = REGULAR_FONT
            ws_wallets.cell(row=r, column=c).border = THIN_BORDER
        ws_wallets.cell(row=r, column=4).number_format = CURRENCY_FMT
        bal_cell = ws_wallets.cell(row=r, column=5)
        bal_cell.number_format = CURRENCY_FMT
        bal_cell.font = RED_FONT if w["balance"] < 0 else GREEN_FONT
        if cc:
            for c in (6, 7, 8, 9):
                ws_wallets.cell(row=r, column=c).number_format = CURRENCY_FMT

    ws_wallets.append([])
    for label, val in [
        ("Total Bank & Cash", dash["kpis"]["bank_cash_total"]),
        ("Credit Card Total Due", dash["kpis"]["axis_card_due"]),
        ("Credit Card Billed Amount", dash["kpis"]["billed_card_due"]),
        ("Credit Card Unbilled Amount", dash["kpis"]["unbilled_card_amount"]),
        ("True Net Worth", dash["kpis"]["true_net_worth"]),
    ]:
        ws_wallets.append([label, "", "", "", val, "", "", "", "", "", ""])
        r = ws_wallets.max_row
        ws_wallets.cell(row=r, column=1).font = BOLD_FONT
        ws_wallets.cell(row=r, column=5).font = BOLD_FONT
        ws_wallets.cell(row=r, column=5).number_format = CURRENCY_FMT
        for c in range(1, 12):
            ws_wallets.cell(row=r, column=c).fill = SUBHEADER_FILL

    _auto_width(ws_wallets)

    # ------------------------------------------------------------------
    # Sheet 3: People_Summary
    # ------------------------------------------------------------------
    ws_people = wb.create_sheet("People_Summary")
    _style_header(ws_people, ["Person", "Note", "Net Balance (₹)", "Direction", "Status"])
    people = db.get_people(include_archived=True, db_path=db_path)

    for p in people:
        bal = p["balance"]
        if bal > 0.005:
            direction = "Owes You"
        elif bal < -0.005:
            direction = "You Owe"
        else:
            direction = "Settled"
        ws_people.append(
            [
                p["name"],
                p["note"],
                bal,
                direction,
                "Archived" if p["is_archived"] else "Active",
            ]
        )
        r = ws_people.max_row
        for c in range(1, 6):
            ws_people.cell(row=r, column=c).font = REGULAR_FONT
            ws_people.cell(row=r, column=c).border = THIN_BORDER
        bcell = ws_people.cell(row=r, column=3)
        bcell.number_format = CURRENCY_FMT
        bcell.font = GREEN_FONT if bal > 0.005 else (RED_FONT if bal < -0.005 else REGULAR_FONT)

    ws_people.append([])
    for label, val in [
        ("Total Owed to Me", dash["kpis"]["owed_to_me"]),
        ("Total I Owe", dash["kpis"]["i_owe"]),
        ("Net Friend Dues", dash["kpis"]["net_friend_dues"]),
    ]:
        ws_people.append([label, "", val, "", ""])
        r = ws_people.max_row
        ws_people.cell(row=r, column=1).font = BOLD_FONT
        ws_people.cell(row=r, column=3).font = BOLD_FONT
        ws_people.cell(row=r, column=3).number_format = CURRENCY_FMT
        for c in range(1, 6):
            ws_people.cell(row=r, column=c).fill = SUBHEADER_FILL

    _auto_width(ws_people)

    # ------------------------------------------------------------------
    # Sheet 4: Investments
    # ------------------------------------------------------------------
    ws_inv = wb.create_sheet("Investments")
    _style_header(
        ws_inv,
        [
            "Asset Type",
            "Asset Name",
            "Quantity Held",
            "Avg Buy Price (₹)",
            "Invested Cost (₹)",
            "Current Spot / NAV (₹)",
            "Current Value (₹)",
            "Unrealized P&L (₹)",
            "P&L %",
            "Realized P&L (₹)",
        ],
    )
    inv_data = db.get_investments_summary(db_path=db_path)

    for h in inv_data["holdings"]:
        ws_inv.append(
            [
                h["asset_type"],
                h["name"],
                h["quantity"],
                h["avg_buy_price"],
                h["invested_cost"],
                h["current_price"],
                h["current_value"],
                h["unrealized_pnl"],
                h["unrealized_pnl_pct"],
                h["realized_pnl"],
            ]
        )
        r = ws_inv.max_row
        for c in range(1, 11):
            ws_inv.cell(row=r, column=c).font = REGULAR_FONT
            ws_inv.cell(row=r, column=c).border = THIN_BORDER
        for c in (4, 5, 6, 7, 8, 10):
            ws_inv.cell(row=r, column=c).number_format = CURRENCY_FMT
        ws_inv.cell(row=r, column=9).number_format = PCT_FMT
        pnl_cell = ws_inv.cell(row=r, column=8)
        pnl_cell.font = GREEN_FONT if h["unrealized_pnl"] >= 0 else RED_FONT

    ws_inv.append([])
    s = inv_data["summary"]
    ws_inv.append(
        [
            "TOTAL",
            "",
            "",
            "",
            s["total_invested"],
            "",
            s["total_current_value"],
            s["unrealized_pnl"],
            s["unrealized_pnl_pct"],
            "",
        ]
    )
    r = ws_inv.max_row
    for c in range(1, 11):
        ws_inv.cell(row=r, column=c).fill = SUBHEADER_FILL
        ws_inv.cell(row=r, column=c).font = BOLD_FONT
    for c in (5, 7, 8):
        ws_inv.cell(row=r, column=c).number_format = CURRENCY_FMT
    ws_inv.cell(row=r, column=9).number_format = PCT_FMT

    _auto_width(ws_inv)

    buf = BytesIO()
    wb.save(buf)
    return buf.getvalue()
