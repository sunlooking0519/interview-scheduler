"""Run from this checkout. Default is a read-only preflight. Never log credentials or rows."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import urllib.error
import urllib.request
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
PHASE4 = "sales-work-transfer-migration.sql"
DIGEST = "245235142154755c1810efde9c0d707d13729acb87b90cf86ecf711902ae72e0"
CHECK = """
select
  to_regclass('scheduler.work_transfers') is not null and
  to_regclass('scheduler.work_transfer_items') is not null and
  to_regclass('scheduler.sales_workspaces') is not null and
  to_regprocedure('scheduler.transfer_schools(uuid,uuid,uuid[],text,text,uuid)') is not null
    as prerequisites,
  to_regprocedure('scheduler.transfer_sales_organizations(uuid,uuid,uuid[],text,text,uuid)') is not null as transfer_rpc,
  to_regprocedure('scheduler.sales_transfer_ready()') is not null as ready_rpc,
  coalesce(has_function_privilege('authenticated',to_regprocedure('scheduler.transfer_sales_organizations(uuid,uuid,uuid[],text,text,uuid)'),'execute')
    and not has_function_privilege('anon',to_regprocedure('scheduler.transfer_sales_organizations(uuid,uuid,uuid[],text,text,uuid)'),'execute'),false) as grants_ok
"""


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def query(sql, readonly=True):
    ref = os.getenv("SUPABASE_PROJECT_REF", "").strip()
    token = os.getenv("SUPABASE_ACCESS_TOKEN", "").strip()
    if not re.fullmatch("[a-z0-9]{20}", ref) or not token:
        raise SystemExit("Missing SUPABASE_ACCESS_TOKEN or invalid SUPABASE_PROJECT_REF")
    host = urlsplit(os.getenv("NEXT_PUBLIC_SUPABASE_URL", "")).hostname
    if host and host != ref + ".supabase.co":
        raise SystemExit("Project URL mismatch. Check project identity before proceeding.")
    request = urllib.request.Request(
        f"https://api.supabase.com/v1/projects/{ref}/database/query",
        data=json.dumps({"query": sql, "read_only": readonly}).encode(),
        headers={"Authorization": "Bearer " + token, "Content-Type": "application/json"},
    )
    try:
        with urllib.request.build_opener(NoRedirect()).open(request, timeout=60) as response:
            return json.loads(response.read() or b"[]")
    except urllib.error.HTTPError as exc:
        raise SystemExit(f"Supabase HTTP {exc.code}. Check status before retrying.") from None
    except (OSError, ValueError):
        raise SystemExit("Unconfirmed response. Run read-only preflight before retrying.") from None


def status():
    rows = query(CHECK)
    if not isinstance(rows, list) or len(rows) != 1 or not isinstance(rows[0], dict):
        raise SystemExit("Unexpected preflight response")
    flags = {key: rows[0].get(key) for key in ("prerequisites", "transfer_rpc", "ready_rpc", "grants_ok")}
    if not all(isinstance(value, bool) for value in flags.values()):
        raise SystemExit("Invalid preflight result")
    print(flags)
    return flags


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--apply-phase4", action="store_true")
    args = parser.parse_args()
    flags = status()
    if not args.apply_phase4:
        return
    if all(flags.values()):
        print("Phase 4 objects and privileges already present. No write.")
        return
    if not flags["prerequisites"] or flags["transfer_rpc"] or flags["ready_rpc"]:
        raise SystemExit("Missing prerequisites or partial installation. Inspect before writing.")
    sql = (ROOT / "supabase" / PHASE4).read_bytes()
    if hashlib.sha256(sql).hexdigest() != DIGEST:
        raise SystemExit("Migration differs from reviewed phase 4 SQL")
    query(sql.decode(), readonly=False)
    if not all(status().values()):
        raise SystemExit("Post-deployment check failed")
    print("Phase 4 objects and privileges verified.")


if __name__ == "__main__":
    main()
