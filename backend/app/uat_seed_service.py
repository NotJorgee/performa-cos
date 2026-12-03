"""Reusable helper to seed November 2026 UAT data for COS Employees with no November records."""

import datetime
import random
from typing import Optional
from sqlalchemy.orm import Session
from . import models

NOV_START = datetime.date(2026, 11, 1)
NOV_END = datetime.date(2026, 11, 30)
BACKDATE_CREATED_UTC = datetime.datetime(2026, 10, 31, 0, 0, 0)
MAIN_SITE_NAME = "EVSU Ormoc — Main Campus"
MAIN_LAT = 11.010466
MAIN_LNG = 124.605469

DAR_TEMPLATES_BY_CATEGORY = {
    "Instruction": [
        (
            "Lecture Preparation & Syllabus Alignment",
            "Instruction",
            "Prepared instructional materials, slide decks, and assessment rubrics for scheduled classes.",
            "2 modules",
        ),
        (
            "Student Consultation & Output Checking",
            "Academic Support",
            "Checked laboratory exercises, recorded student scores, and held consultation hours.",
            "25 outputs",
        ),
        (
            "Departmental Curriculum & Exam Review",
            "Instruction",
            "Reviewed midterm/final test items and compiled course evaluation attachments.",
            "1 exam bank",
        ),
    ],
    "Administrative": [
        (
            "Office Records & Document Routing",
            "Administration",
            "Processed incoming office communications, logged routing slips, and organized digital filing.",
            "14 documents",
        ),
        (
            "Daily Clerical & Client Frontline Support",
            "Frontline Service",
            "Assisted walk-in faculty/students with inquiries and verified submitted forms.",
            "18 clients",
        ),
        (
            "Weekly Accomplishment & Inventory Filing",
            "Records Management",
            "Updated office tracking spreadsheets and reconciled weekly supply/document logs.",
            "3 logs",
        ),
    ],
    "QA / Testing": [
        (
            "System QA & UAT Scenario Verification",
            "Quality Assurance",
            "Executed assigned UAT test cases, verified attendance/DAR flows, and documented findings.",
            "10 test cases",
        ),
        (
            "Data & Report Export Validation",
            "Database QA",
            "Cross-checked generated DTR and DAR outputs against schedule and holiday rules.",
            "5 reports",
        ),
        (
            "Stakeholder Feedback Compilation",
            "Stakeholder Support",
            "Collected evaluator notes and verified UI behavior across desktop and mobile browsers.",
            "1 UAT batch",
        ),
    ],
}


def pick_dar_bucket(user: models.UserAccount) -> str:
    title = (user.job_title or "").lower()
    name = (user.full_name or "").lower()
    dept_name = (user.department.name if getattr(user, "department", None) else "").lower()
    if "instr" in title or "instr." in name or "faculty" in title:
        return "Instruction"
    if "tester" in title or "system testing" in dept_name:
        return "QA / Testing"
    return "Administrative"


def get_november_suspended_holidays(db: Session) -> set[datetime.date]:
    holidays = (
        db.query(models.InstitutionalHoliday)
        .filter(
            models.InstitutionalHoliday.holiday_date >= NOV_START,
            models.InstitutionalHoliday.holiday_date <= NOV_END,
        )
        .all()
    )
    return {h.holiday_date for h in holidays if h.is_work_suspended}


def user_november_record_counts(db: Session, user_id: int) -> tuple[int, int, int]:
    att_cnt = (
        db.query(models.AttendanceLog)
        .filter(
            models.AttendanceLog.user_id == user_id,
            models.AttendanceLog.log_date >= NOV_START,
            models.AttendanceLog.log_date <= NOV_END,
        )
        .count()
    )
    dar_cnt = (
        db.query(models.DailyAccomplishmentReport)
        .filter(
            models.DailyAccomplishmentReport.user_id == user_id,
            models.DailyAccomplishmentReport.log_date >= NOV_START,
            models.DailyAccomplishmentReport.log_date <= NOV_END,
        )
        .count()
    )
    lv_cnt = (
        db.query(models.LeaveRequest)
        .filter(
            models.LeaveRequest.user_id == user_id,
            models.LeaveRequest.start_date <= NOV_END,
            models.LeaveRequest.end_date >= NOV_START,
        )
        .count()
    )
    return att_cnt, dar_cnt, lv_cnt


def is_eligible_for_november_auto_seed(user: models.UserAccount) -> bool:
    """True only when a COS Employee's assigned contract covers November 2026."""
    if not user or user.role != "COS Employee" or user.is_archived:
        return False
    if not user.contract_start_date or user.contract_start_date > NOV_END:
        return False
    if user.contract_end_date and user.contract_end_date < NOV_START:
        return False
    return True


def generate_november_plan(user: models.UserAccount, holidays_suspended: set[datetime.date]) -> dict:
    """Build deterministic realistic November weekday plan within contract coverage."""
    rng = random.Random(20261100 + user.id)
    contract_start = user.contract_start_date or NOV_START
    contract_end = user.contract_end_date or NOV_END
    eff_start = max(NOV_START, contract_start)
    eff_end = min(NOV_END, contract_end)

    workdays = []
    cur = eff_start
    while cur <= eff_end:
        if cur.weekday() not in (5, 6) and cur not in holidays_suspended:
            workdays.append(cur)
        cur += datetime.timedelta(days=1)

    bucket = pick_dar_bucket(user)
    templates = DAR_TEMPLATES_BY_CATEGORY[bucket]

    leave_day = None
    absent_day = None
    if len(workdays) >= 12:
        leave_day = workdays[rng.randint(2, len(workdays) - 4)]
    if len(workdays) >= 8 and (user.id % 2 == 0):
        candidates = [d for d in workdays if d != leave_day]
        absent_day = candidates[rng.randint(1, len(candidates) - 2)]

    present_candidates = [d for d in workdays if d not in (leave_day, absent_day)]
    late_days = set(
        rng.sample(present_candidates, k=min(2 if len(present_candidates) >= 10 else 1, len(present_candidates)))
    )

    att_days = []
    dar_days = []
    for idx, d in enumerate(workdays):
        if d == leave_day or d == absent_day:
            continue
        if d in late_days:
            mins_late = rng.randint(18, 42)
            t_in = datetime.datetime(d.year, d.month, d.day, 8, mins_late, rng.randint(0, 59))
            status = "LATE"
        else:
            mins_late = 0
            in_min = rng.randint(42, 58)
            t_in = datetime.datetime(d.year, d.month, d.day, 7, in_min, rng.randint(0, 59))
            status = "ON_TIME"

        out_min = rng.randint(1, 14)
        t_out = datetime.datetime(d.year, d.month, d.day, 17, out_min, rng.randint(0, 59))
        att_days.append({
            "date": d,
            "time_in": t_in,
            "time_out": t_out,
            "status": status,
            "minutes_late": mins_late,
        })

        tpl = templates[idx % len(templates)]
        dar_days.append({
            "date": d,
            "title": tpl[0],
            "category": tpl[1],
            "work": tpl[2],
            "quantity": tpl[3],
            "created_at": datetime.datetime(d.year, d.month, d.day, 17, rng.randint(15, 29)),
        })

    return {
        "eff_start": eff_start,
        "eff_end": eff_end,
        "workdays": workdays,
        "att_days": att_days,
        "dar_days": dar_days,
        "leave_day": leave_day,
        "absent_day": absent_day,
        "late_days": sorted(late_days),
        "bucket": bucket,
    }


def _resolve_default_site(db: Session) -> tuple[str, float, float]:
    primary = (
        db.query(models.CampusGeofence)
        .filter(models.CampusGeofence.is_primary == True)
        .first()
    )
    if primary:
        return primary.name, float(primary.latitude), float(primary.longitude)
    return MAIN_SITE_NAME, MAIN_LAT, MAIN_LNG


def _resolve_default_reviewer_id(db: Session) -> Optional[int]:
    reviewer = (
        db.query(models.UserAccount)
        .filter(
            models.UserAccount.role.in_(["HR Personnel", "Department Head"]),
            models.UserAccount.is_archived == False,
        )
        .order_by(models.UserAccount.id)
        .first()
    )
    return reviewer.id if reviewer else None


def seed_november_uat_for_user(
    db: Session,
    user: models.UserAccount,
    holidays_suspended: Optional[set[datetime.date]] = None,
    reviewer_id: Optional[int] = None,
    backdate_created: bool = True,
    commit: bool = True,
) -> dict:
    """Seed November 2026 records for a COS user if they currently have zero November rows."""
    att_cnt, dar_cnt, lv_cnt = user_november_record_counts(db, user.id)
    if att_cnt > 0 or dar_cnt > 0 or lv_cnt > 0:
        return {"seeded": False, "reason": "existing_november_records"}

    if holidays_suspended is None:
        holidays_suspended = get_november_suspended_holidays(db)
    if reviewer_id is None:
        reviewer_id = _resolve_default_reviewer_id(db)

    site_name, site_lat, site_lng = _resolve_default_site(db)
    plan = generate_november_plan(user, holidays_suspended)

    if not plan["workdays"]:
        return {"seeded": False, "reason": "no_workdays_in_range"}

    if backdate_created:
        current_created_date = (
            (user.created_at + datetime.timedelta(hours=8)).date() if user.created_at else None
        )
        if current_created_date is None or current_created_date > datetime.date(2026, 10, 31):
            user.created_at = BACKDATE_CREATED_UTC

    for item in plan["att_days"]:
        db.add(
            models.AttendanceLog(
                user_id=user.id,
                log_date=item["date"],
                time_in=item["time_in"],
                time_out=item["time_out"],
                shift_type="ADMINISTRATIVE",
                status=item["status"],
                is_geofence_verified=True,
                in_latitude=site_lat,
                in_longitude=site_lng,
                out_latitude=site_lat,
                out_longitude=site_lng,
                geofence_site_name=site_name,
                minutes_late=item["minutes_late"],
                undertime_minutes=0,
                is_overtime=False,
                overtime_hours=0.0,
                presence_state="off_campus",
                presence_source="auto",
                duty_mode="REGULAR",
                created_at=item["time_in"] - datetime.timedelta(hours=8),
            )
        )

    for d_item in plan["dar_days"]:
        db.add(
            models.DailyAccomplishmentReport(
                user_id=user.id,
                log_date=d_item["date"],
                status="Submitted",
                is_geofence_verified=True,
                latitude=site_lat,
                longitude=site_lng,
                remarks=f"[{site_name}] Completed assigned tasks.",
                tasks=[
                    {
                        "title": d_item["title"],
                        "workAccomplished": d_item["work"],
                        "category": d_item["category"],
                        "hours": 8.0,
                        "quantity": d_item["quantity"],
                        "requiresPhoto": False,
                        "photos": [],
                    }
                ],
                created_at=d_item["created_at"],
            )
        )

    if plan["leave_day"]:
        lv_d = plan["leave_day"]
        db.add(
            models.LeaveRequest(
                user_id=user.id,
                leave_type="Personal Leave",
                request_kind="LEAVE",
                start_date=lv_d,
                end_date=lv_d,
                reason="Scheduled personal errand (UAT historical sample).",
                status="Approved",
                reviewed_by_id=reviewer_id,
                review_notes="Approved for UAT evaluation dataset.",
                reviewed_at=datetime.datetime(lv_d.year, lv_d.month, lv_d.day, 2, 0, 0),
                created_at=datetime.datetime(lv_d.year, lv_d.month, lv_d.day, 1, 0, 0),
            )
        )

    if commit:
        db.commit()

    return {
        "seeded": True,
        "att_count": len(plan["att_days"]),
        "dar_count": len(plan["dar_days"]),
        "leave_count": 1 if plan["leave_day"] else 0,
        "absent_count": 1 if plan["absent_day"] else 0,
    }
