"""Safe November 2026 UAT data seeder for COS Employees with zero November records.

Defaults to DRY-RUN (read-only preview). Pass --apply to commit changes.
"""

import argparse
import datetime
from app.database import SessionLocal
from app import models
from app.uat_seed_service import (
    generate_november_plan,
    get_november_suspended_holidays,
    seed_november_uat_for_user,
    user_november_record_counts,
)


def main():
    parser = argparse.ArgumentParser(description="Seed November 2026 UAT data for COS Employees with no November records.")
    parser.add_argument("--apply", action="store_true", help="Commit changes to the database (default is dry-run).")
    parser.add_argument("--no-backdate-created", action="store_true", help="Do not backdate user_account.created_at to 2026-10-31.")
    args = parser.parse_args()

    db = SessionLocal()
    try:
        holidays_suspended = get_november_suspended_holidays(db)

        oct_gate = datetime.datetime(2026, 10, 31, 0, 0, 0)
        broadcast_count = (
            db.query(models.Notification)
            .filter(
                models.Notification.user_id == None,
                models.Notification.created_at >= oct_gate,
                (models.Notification.target_role == None) | (models.Notification.target_role == "COS Employee"),
            )
            .count()
        )

        cos_users = (
            db.query(models.UserAccount)
            .filter(models.UserAccount.role == "COS Employee", models.UserAccount.is_archived == False)
            .order_by(models.UserAccount.id)
            .all()
        )

        print(f"Mode: {'APPLY (WRITING TO DB)' if args.apply else 'DRY-RUN (READ-ONLY PREVIEW)'}")
        print(f"Nov 2026 suspended holidays: {sorted(str(d) for d in holidays_suspended)}")
        print(f"Role/Campus broadcast notifications since 2026-10-31: {broadcast_count}")
        print("-" * 100)

        to_seed = []
        skipped = []
        for u in cos_users:
            att_cnt, dar_cnt, lv_cnt = user_november_record_counts(db, u.id)
            if att_cnt > 0 or dar_cnt > 0 or lv_cnt > 0:
                skipped.append((u, att_cnt, dar_cnt, lv_cnt))
            else:
                plan = generate_november_plan(u, holidays_suspended)
                to_seed.append((u, plan))

        print(f"SKIPPED ({len(skipped)} users with existing November records):")
        for u, a, d, l in skipped:
            print(f"  - ID={u.id:2d} {u.full_name:<25s} (Att={a}, DAR={d}, Leave={l})")

        print(f"\nTO SEED ({len(to_seed)} users with ZERO November records):")
        total_att = 0
        total_dar = 0
        total_lv = 0
        for u, plan in to_seed:
            created_pht = (u.created_at + datetime.timedelta(hours=8)).date() if u.created_at else None
            total_att += len(plan["att_days"])
            total_dar += len(plan["dar_days"])
            if plan["leave_day"]:
                total_lv += 1
            backdate_note = "keep" if args.no_backdate_created else "2026-10-31"
            print(
                f"  + ID={u.id:2d} {u.full_name:<25s} | range={plan['eff_start']}..{plan['eff_end']} "
                f"| Att={len(plan['att_days']):2d} (Late={len(plan['late_days'])}), DAR={len(plan['dar_days']):2d}, "
                f"Leave={1 if plan['leave_day'] else 0}, Absent={1 if plan['absent_day'] else 0} "
                f"| created_at: {created_pht} -> {backdate_note}"
            )

        print(f"\nTotals planned: {total_att} AttendanceLogs, {total_dar} DARs, {total_lv} LeaveRequests")

        if not args.apply:
            print("\nDry-run complete. No database changes were made.")
            return

        for u, _plan in to_seed:
            seed_november_uat_for_user(
                db=db,
                user=u,
                holidays_suspended=holidays_suspended,
                backdate_created=not args.no_backdate_created,
                commit=False,
            )

        db.commit()
        print("\n[SUCCESS] Applied November 2026 UAT seed data.")
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


if __name__ == "__main__":
    main()
