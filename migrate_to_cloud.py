"""
One-step CLI helper to migrate your local finance.db (all wallets, transactions,
friends, credit card cycles, investments, reserves, and login credentials)
into a permanent cloud PostgreSQL database (Neon / Supabase / Vercel Postgres).

Usage:
    python migrate_to_cloud.py "postgresql://user:pass@host/dbname?sslmode=require"
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

import database as db


def main() -> int:
    if len(sys.argv) < 2:
        pg_url = os.environ.get("DATABASE_URL") or os.environ.get("POSTGRES_URL")
        if not pg_url:
            print('Usage: python migrate_to_cloud.py "postgresql://user:pass@host/db?sslmode=require"')
            return 1
    else:
        pg_url = sys.argv[1].strip()

    local_db = Path(__file__).resolve().parent / "finance.db"
    if not local_db.exists():
        print(f"Error: local database not found at {local_db}")
        return 1

    os.environ.pop("FINANCE_DB_PATH", None)
    os.environ["DATABASE_URL"] = pg_url

    print(f"Migrating {local_db.name} -> {db.get_storage_info()['label']} ...")
    db.restore_database_from_file(local_db)
    dash = db.get_dashboard()
    res = db.get_reserves_overview()
    print("Migration complete! Verified cloud data:")
    print(f"  Wallets        : {len(dash['wallets'])}")
    print(f"  Bank & Cash    : INR {dash['kpis']['bank_cash_total']:.2f}")
    print(f"  Card Due       : INR {dash['kpis']['axis_card_due']:.2f}")
    print(f"  Investments    : INR {dash['kpis']['total_investment_value']:.2f}")
    print(f"  True Net Worth : INR {dash['kpis']['true_net_worth']:.2f}")
    print(f"  Reserve Goals  : {res['summary']['goal_count']} (Total INR {res['summary']['total_reserved']:.2f})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
