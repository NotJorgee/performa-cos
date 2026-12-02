"""
routers/attendance.py — Attendance Logging, Campus Geofence Punching, 
Semi-Monthly 15-Day Payroll & DTR Aggregator, and Leave Management for PerformaCOS.
"""
import calendar
import datetime
import re
from typing import List, Optional, Tuple
from pydantic import BaseModel
from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.orm import Session
from sqlalchemy import desc, func, and_, or_

from ..database import get_db
from ..auth import get_current_user
from .. import models
from .audit import log_audit
from .geofence import calculate_haversine_distance_meters, is_point_in_polygon, distance_to_polygon_meters
from ..department_helpers import get_overseeing_department_ids

router = APIRouter(prefix="/api/attendance", tags=["Attendance & Leave Engine"])


# ---------------------------------------------------------------------------
# Pydantic Request & Response Schemas
# ---------------------------------------------------------------------------
class PunchRequest(BaseModel):
    latitude: float
    longitude: float
    remarks: Optional[str] = None
    accuracy: Optional[float] = None


class PresencePingRequest(BaseModel):
    latitude: float
    longitude: float
    accuracy: Optional[float] = None
    source: Optional[str] = "auto"  # 'auto' | 'manual'


PRESENCE_ARRIVAL_BUFFER_MINUTES = 15   # Start scanning 15m before shift (6:45 AM Maint / 7:45 AM Admin)
PRESENCE_MONITOR_START_HOUR = 6        # Legacy fallback hour
PRESENCE_MONITOR_END_HOUR = 17         # 5:30 PM PHT non-overtime hard stop
PRESENCE_MONITOR_END_MINUTE = 30
PRESENCE_MAKEUP_END_HOUR = 23
PRESENCE_LATE_BUFFER_MINUTES = 5       # 5-min GPS detection buffer (7:20 AM Maintenance / 8:20 AM Admin)
SIGNAL_STALE_MINUTES = 20              # Flag Lost Signal if no ping > 20 mins (15m heartbeat + 5m buffer)


class AfterHoursLogRequest(BaseModel):
    mode: str  # 'OVERTIME' | 'FINISHING_SHIFT' | 'WEEKEND_HOLIDAY'
    reason: Optional[str] = None
    evidence_photo_url: Optional[str] = None
    latitude: float
    longitude: float
    accuracy: Optional[float] = None
    detected_at_iso: Optional[str] = None


class LeaveApplyRequest(BaseModel):
    leave_type: str  # 'Make-Up Duty' | 'Use Banked Hours' | 'Official Business (OB)'
    start_date: str  # 'YYYY-MM-DD'
    end_date: Optional[str] = None  # 'YYYY-MM-DD' (defaults to start_date if omitted)
    reason: str
    hours: Optional[float] = None
    attachment_url: Optional[str] = None


class LeaveReviewRequest(BaseModel):
    action: str  # 'APPROVE' | 'REJECT'
    review_notes: Optional[str] = None


class HolidayCreateRequest(BaseModel):
    name: str
    holiday_date: str  # 'YYYY-MM-DD'
    holiday_type: Optional[str] = "REGULAR"  # 'REGULAR' | 'SPECIAL_NON_WORKING' | 'LOCAL' | 'SUSPENSION'
    description: Optional[str] = None
    is_work_suspended: Optional[bool] = True


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
def get_pht_now() -> datetime.datetime:
    """Returns current date and time in Philippine Time (UTC+8)."""
    return datetime.datetime.utcnow() + datetime.timedelta(hours=8)


def get_user_shift_schedule(user: models.UserAccount, db: Session) -> dict:
    """
    Determines shift schedule based strictly on the user's Department:
    - Department (Maintenance and Janitorial) -> MAINTENANCE (7:00 AM - 5:00 PM, 15m grace = 7:15 AM)
    - All other departments -> ADMINISTRATIVE (8:00 AM - 5:00 PM, 15m grace = 8:15 AM)
    Campus check-in gate opens at 6:00 AM PHT.
    """
    is_maintenance = False
    if user.department_id == 22:
        is_maintenance = True
    elif user.department and ("maintenance" in user.department.name.lower() or "janitorial" in user.department.name.lower()):
        is_maintenance = True

    if is_maintenance:
        return {
            "shift_type": "MAINTENANCE",
            "earliest_punch_hour": 6,
            "earliest_punch_minute": 45,
            "earliest_punch_str": "6:45 AM",
            "monitor_start_hour": 6,
            "monitor_start_minute": 45,
            "monitor_end_hour": PRESENCE_MONITOR_END_HOUR,
            "monitor_end_minute": PRESENCE_MONITOR_END_MINUTE,
            "start_hour": 7,
            "start_minute": 0,
            "grace_period_minute": 15,
            "late_buffer_minute": PRESENCE_LATE_BUFFER_MINUTES,
            "end_hour": 17,
            "end_minute": 0,
            "official_time": "7:00 AM - 5:00 PM",
            "official_start_str": "07:00 AM",
            "lunch_break": "11:00 AM - 1:00 PM (2 hrs)",
            "lunch_hours": 2.0,
            "net_hours": 8.0,
            "grace_cutoff": "7:15 AM",
            "presence_late_cutoff": "7:20 AM",
            "monitor_window": "6:45 AM - 5:30 PM",
            "label": "Maintenance and Janitorial Shift",
        }
    else:
        return {
            "shift_type": "ADMINISTRATIVE",
            "earliest_punch_hour": 7,
            "earliest_punch_minute": 45,
            "earliest_punch_str": "7:45 AM",
            "monitor_start_hour": 7,
            "monitor_start_minute": 45,
            "monitor_end_hour": PRESENCE_MONITOR_END_HOUR,
            "monitor_end_minute": PRESENCE_MONITOR_END_MINUTE,
            "start_hour": 8,
            "start_minute": 0,
            "grace_period_minute": 15,
            "late_buffer_minute": PRESENCE_LATE_BUFFER_MINUTES,
            "end_hour": 17,
            "end_minute": 0,
            "official_time": "8:00 AM - 5:00 PM",
            "official_start_str": "08:00 AM",
            "lunch_break": "12:00 PM - 1:00 PM (1 hr)",
            "lunch_hours": 1.0,
            "net_hours": 8.0,
            "grace_cutoff": "8:15 AM",
            "presence_late_cutoff": "8:20 AM",
            "monitor_window": "7:45 AM - 5:30 PM",
            "label": "Administrative & Academic Support Shift",
        }


def _build_monitoring_window_payload(win: dict, *, is_active_override: Optional[bool] = None) -> dict:
    return {
        "is_active": win["is_active"] if is_active_override is None else is_active_override,
        "start_hour": win["start_hour"],
        "start_minute": win.get("start_minute", 0),
        "end_hour": win["end_hour"],
        "end_minute": win.get("end_minute", 0),
        "window_label": win["window_label"],
        "has_active_overtime": bool(win.get("has_active_overtime")),
        "duty_mode": win.get("duty_mode"),
        "is_weekend": bool(win.get("is_weekend")),
        "is_holiday_suspended": bool(win.get("is_holiday_suspended")),
    }


def _resolve_today_requests(user_id: int, target_date: datetime.date, db: Session):
    reqs = (
        db.query(models.LeaveRequest)
        .filter(
            models.LeaveRequest.user_id == user_id,
            models.LeaveRequest.status == "APPROVED",
            models.LeaveRequest.start_date <= target_date,
            models.LeaveRequest.end_date >= target_date,
        )
        .all()
    )
    active_leave = next(
        (
            r
            for r in reqs
            if resolve_request_kind(r.leave_type, getattr(r, "request_kind", None))
            in (
                "SICK_LEAVE",
                "VACATION_LEAVE",
                "EMERGENCY_LEAVE",
                "OFFICIAL_BUSINESS",
                "USE_BANKED_HOURS",
                "LEGACY_LEAVE",
            )
        ),
        None,
    )
    return active_leave, None


def resolve_monitoring_window(
    user: models.UserAccount,
    today_date: datetime.date,
    pht_now: datetime.datetime,
    db: Session,
    today_holiday: Optional[models.InstitutionalHoliday] = None,
    shift: Optional[dict] = None,
    today_log: Optional[models.AttendanceLog] = None,
) -> dict:
    """Computes whether automatic presence monitoring is active using shift-matched bounds and unlimited OT exit tracking."""
    shift = shift or get_user_shift_schedule(user, db)
    contract_gate = resolve_cos_contract_gate(user, today_date)
    active_leave, approved_makeup = _resolve_today_requests(user.id, today_date, db)
    if today_holiday is None:
        today_holiday = (
            db.query(models.InstitutionalHoliday)
            .filter(models.InstitutionalHoliday.holiday_date == today_date)
            .first()
        )
    if today_log is None:
        today_log = (
            db.query(models.AttendanceLog)
            .filter(
                models.AttendanceLog.user_id == user.id,
                models.AttendanceLog.log_date == today_date,
            )
            .first()
        )

    is_weekend = pht_now.weekday() in (5, 6)
    is_holiday_suspended = bool(today_holiday and today_holiday.is_work_suspended)
    start_hour = shift.get("monitor_start_hour", shift["start_hour"])
    start_minute = shift.get("monitor_start_minute", 0)
    start_mins = start_hour * 60 + start_minute
    standard_end_mins = PRESENCE_MONITOR_END_HOUR * 60 + PRESENCE_MONITOR_END_MINUTE
    now_mins = pht_now.hour * 60 + pht_now.minute

    duty_mode = getattr(today_log, "duty_mode", None) if today_log else None
    has_active_overtime = bool(
        today_log
        and duty_mode in ("OVERTIME", "WEEKEND_HOLIDAY")
        and today_log.time_out is None
    )

    if is_weekend or is_holiday_suspended:
        is_active = bool(contract_gate["is_active_contract"] and has_active_overtime)
        window_label = (
            "Overtime / Weekend Exit Tracking Active"
            if has_active_overtime
            else "Weekend / Holiday (Awaiting Intentional Duty Confirmation)"
        )
    else:
        in_standard_hours = start_mins <= now_mins < standard_end_mins
        in_extended_ot = has_active_overtime and now_mins >= start_mins
        is_active = bool(contract_gate["is_active_contract"] and (in_standard_hours or in_extended_ot))
        window_label = (
            f"{shift['earliest_punch_str']} - Until Campus Exit (Overtime)"
            if has_active_overtime
            else shift["monitor_window"]
        )

    return {
        "is_active": is_active,
        "start_hour": start_hour,
        "start_minute": start_minute,
        "end_hour": PRESENCE_MONITOR_END_HOUR,
        "end_minute": PRESENCE_MONITOR_END_MINUTE,
        "window_label": window_label,
        "is_weekend": is_weekend,
        "is_holiday_suspended": is_holiday_suspended,
        "has_active_overtime": has_active_overtime,
        "duty_mode": duty_mode,
        "has_approved_makeup": bool(approved_makeup),
        "approved_makeup": approved_makeup,
        "active_leave": active_leave,
        "contract_gate": contract_gate,
    }


def compute_signal_stale(
    att: Optional[models.AttendanceLog],
    pht_now: datetime.datetime,
    target_date: datetime.date,
    shift: dict,
    approved_makeup: Optional[models.LeaveRequest] = None,
) -> bool:
    """Flags Lost Signal (>20m without ping) only for on-campus staff during active shift or Overtime tracking."""
    if target_date != pht_now.date() or not att or att.presence_state != "on_campus" or not att.last_seen_at:
        return False
    now_mins = pht_now.hour * 60 + pht_now.minute
    shift_start_mins = shift["start_hour"] * 60 + shift["start_minute"]
    shift_end_mins = PRESENCE_MONITOR_END_HOUR * 60 + PRESENCE_MONITOR_END_MINUTE
    in_shift = shift_start_mins <= now_mins <= shift_end_mins
    in_after_hours_ot = getattr(att, "duty_mode", None) in ("OVERTIME", "WEEKEND_HOLIDAY") and att.time_out is None
    if not (in_shift or in_after_hours_ot):
        return False
    return (pht_now - att.last_seen_at).total_seconds() > (SIGNAL_STALE_MINUTES * 60)


def resolve_normalized_time_in(
    time_in_dt: Optional[datetime.datetime],
    shift: dict,
    is_overtime: bool = False,
) -> tuple[Optional[str], bool, int]:
    """
    Applies Approach B (Time Normalization / CSC Form 48 standard):
    - Returns: (credited_time_in_str, is_early, early_minutes)
    - If user punches in before official shift start (e.g. 7:15 AM for an 8:00 AM shift),
      their official credited start time is normalized to shift start (8:00 AM / 7:00 AM).
    - If Saturday overtime or timed in after shift start, credited time equals actual time_in.
    """
    if not time_in_dt:
        return (None, False, 0)

    if is_overtime:
        return (time_in_dt.strftime("%I:%M %p"), False, 0)

    start_mins = shift["start_hour"] * 60 + shift["start_minute"]
    arrival_mins = time_in_dt.hour * 60 + time_in_dt.minute

    if arrival_mins < start_mins:
        early_mins = start_mins - arrival_mins
        credited_dt = time_in_dt.replace(
            hour=shift["start_hour"],
            minute=shift["start_minute"],
            second=0,
            microsecond=0,
        )
        return (credited_dt.strftime("%I:%M %p"), True, early_mins)

    return (time_in_dt.strftime("%I:%M %p"), False, 0)


# ---------------------------------------------------------------------------
# COS Companion Leave & Official Business (OB) Categories
# ---------------------------------------------------------------------------
CATEGORY_SICK_LEAVE = "Sick Leave"
CATEGORY_VACATION_LEAVE = "Vacation Leave"
CATEGORY_EMERGENCY_LEAVE = "Emergency Leave"
CATEGORY_OB = "Official Business (OB)"

# Retired legacy labels kept only for backward compatibility when reading past records
CATEGORY_MAKEUP = "Make-Up Duty"
CATEGORY_OFFSET = "Use Banked Hours"

VALID_COS_CATEGORIES = {
    CATEGORY_SICK_LEAVE: "SICK_LEAVE",
    CATEGORY_VACATION_LEAVE: "VACATION_LEAVE",
    CATEGORY_EMERGENCY_LEAVE: "EMERGENCY_LEAVE",
    CATEGORY_OB: "OFFICIAL_BUSINESS",
}

MONTHLY_ACCRUAL_CAP = 40.0
TOTAL_BALANCE_CAP = 120.0
MAX_WEEKDAY_MAKEUP_HOURS = 5.0
MAX_NONWORKING_MAKEUP_HOURS = 12.0


def resolve_request_kind(leave_type: Optional[str], db_kind: Optional[str] = None) -> str:
    """Normalizes stored request category/kind to canonical Leave, OB, or legacy kinds."""
    if db_kind in (
        "SICK_LEAVE",
        "VACATION_LEAVE",
        "EMERGENCY_LEAVE",
        "OFFICIAL_BUSINESS",
        "MAKEUP_DUTY",
        "USE_BANKED_HOURS",
    ):
        return db_kind
    low = (leave_type or "").lower()
    if "sick" in low:
        return "SICK_LEAVE"
    if "vacation" in low:
        return "VACATION_LEAVE"
    if "emergency" in low:
        return "EMERGENCY_LEAVE"
    if "official business" in low or low == "ob" or "(ob)" in low:
        return "OFFICIAL_BUSINESS"
    if "make-up" in low or "makeup" in low or "overtime" in low:
        return "MAKEUP_DUTY"
    if "banked" in low or "offset" in low:
        return "USE_BANKED_HOURS"
    return "LEGACY_LEAVE"


def is_leave_or_ob_kind(req_kind: str) -> bool:
    """Returns True for Leave/OB requests that excuse presence without requiring campus attendance."""
    return req_kind != "MAKEUP_DUTY"


def format_request_label(req_kind: str, leave_type: Optional[str] = None) -> str:
    return {
        "SICK_LEAVE": "Sick Leave Request",
        "VACATION_LEAVE": "Vacation Leave Request",
        "EMERGENCY_LEAVE": "Emergency Leave Request",
        "OFFICIAL_BUSINESS": "Official Business (OB) Slip",
        "MAKEUP_DUTY": "Make-Up Duty Request",
        "USE_BANKED_HOURS": "Banked Hours Offset",
    }.get(req_kind, f"{leave_type or 'Leave'} Request")


def is_non_working_day(target_date: datetime.date, db: Session) -> Tuple[bool, Optional[str]]:
    """Checks if target_date is a Weekend (Sat/Sun) or suspended InstitutionalHoliday."""
    holiday = (
        db.query(models.InstitutionalHoliday)
        .filter(models.InstitutionalHoliday.holiday_date == target_date)
        .first()
    )
    if holiday and holiday.is_work_suspended:
        return True, holiday.name
    if target_date.weekday() in (5, 6):
        return True, target_date.strftime("%A")
    return False, None


def get_working_days_in_range(start_d: datetime.date, end_d: datetime.date, db: Session) -> List[datetime.date]:
    """Returns regular working days inside [start_d, end_d] (excluding weekends & suspended holidays)."""
    holidays = (
        db.query(models.InstitutionalHoliday)
        .filter(
            models.InstitutionalHoliday.holiday_date >= start_d,
            models.InstitutionalHoliday.holiday_date <= end_d,
            models.InstitutionalHoliday.is_work_suspended == True,
        )
        .all()
    )
    holiday_dates = {h.holiday_date for h in holidays}
    workdays: List[datetime.date] = []
    cur = start_d
    while cur <= end_d:
        if cur.weekday() not in (5, 6) and cur not in holiday_dates:
            workdays.append(cur)
        cur += datetime.timedelta(days=1)
    return workdays


def compute_makeup_balance(
    user_id: int,
    db: Session,
    target_month: Optional[int] = None,
    target_year: Optional[int] = None,
    exclude_request_id: Optional[int] = None,
) -> dict:
    """
    Computes an employee's strict COA-compliant Make-Up Duty banked hours ledger:
    - earned_hours: credited_hours from APPROVED MAKEUP_DUTY requests (populated only after Time-Out).
    - spent_hours: hours from APPROVED USE_BANKED_HOURS requests.
    - pending_deduction_hours: hours reserved by PENDING_DEPT_HEAD USE_BANKED_HOURS requests.
    - Enforces 40h monthly accrual cap and 120h total balance cap (CSC-DBM JC No. 2, s. 2004).
    """
    pht_today = get_pht_now().date()
    mo = target_month or pht_today.month
    yr = target_year or pht_today.year

    reqs = (
        db.query(models.LeaveRequest)
        .filter(models.LeaveRequest.user_id == user_id)
        .all()
    )

    earned = 0.0
    spent = 0.0
    pending_spent = 0.0
    month_earned = 0.0

    for r in reqs:
        if exclude_request_id is not None and r.id == exclude_request_id:
            continue
        kind = resolve_request_kind(r.leave_type, getattr(r, "request_kind", None))
        if kind == "MAKEUP_DUTY" and r.status == "APPROVED":
            c_hrs = float(getattr(r, "credited_hours", 0.0) or 0.0)
            earned += c_hrs
            if r.start_date and r.start_date.year == yr and r.start_date.month == mo:
                month_earned += c_hrs
        elif kind == "USE_BANKED_HOURS":
            u_hrs = float(r.hours or ((r.days_count or 1) * 8.0))
            if r.status == "APPROVED":
                spent += u_hrs
            elif r.status == "PENDING_DEPT_HEAD":
                pending_spent += u_hrs

    net_approved = max(0.0, earned - spent)
    available = max(0.0, net_approved - pending_spent)

    return {
        "earned_hours": round(earned, 2),
        "spent_hours": round(spent, 2),
        "pending_deduction_hours": round(pending_spent, 2),
        "available_hours": round(available, 2),
        "approved_available_hours": round(net_approved, 2),
        "month_earned_hours": round(month_earned, 2),
        "monthly_cap": MONTHLY_ACCRUAL_CAP,
        "balance_cap": TOTAL_BALANCE_CAP,
        "monthly_remaining": round(max(0.0, MONTHLY_ACCRUAL_CAP - month_earned), 2),
        "balance_cap_remaining": round(max(0.0, TOTAL_BALANCE_CAP - net_approved), 2),
        "month": mo,
        "year": yr,
    }


def credit_makeup_duty_on_timeout(
    att_log: models.AttendanceLog,
    timeout_pht: datetime.datetime,
    shift: dict,
    db: Session,
) -> Tuple[float, Optional[float]]:
    """
    Credits actual rendered Make-Up Duty hours upon Time-Out:
    - Non-working days (Weekends / Holidays): deducts 1h lunch break if span > 5h,
      caps base hours at approved request hours, applies 1.5x multiplier.
    - Regular weekdays: counts elapsed hours after shift end, caps at approved hours (max 5h), applies 1.0x.
    - Strictly enforces 40h monthly accrual cap and 120h balance cap.
    Returns (credited_hours, multiplier).
    """
    if not att_log or not att_log.time_in:
        return (0.0, None)

    today_date = att_log.log_date
    approved_reqs = (
        db.query(models.LeaveRequest)
        .filter(
            models.LeaveRequest.user_id == att_log.user_id,
            models.LeaveRequest.status == "APPROVED",
            models.LeaveRequest.start_date <= today_date,
            models.LeaveRequest.end_date >= today_date,
        )
        .order_by(desc(models.LeaveRequest.id))
        .all()
    )
    makeup_req = next(
        (r for r in approved_reqs if resolve_request_kind(r.leave_type, getattr(r, "request_kind", None)) == "MAKEUP_DUTY"),
        None,
    )
    if not makeup_req:
        return (0.0, None)

    is_non_work, _ = is_non_working_day(today_date, db)
    if is_non_work:
        raw_hours = max(0.0, (timeout_pht - att_log.time_in).total_seconds() / 3600.0)
        worked_hours = raw_hours - 1.0 if raw_hours > 5.0 else raw_hours
        approved_cap = float(makeup_req.hours or MAX_NONWORKING_MAKEUP_HOURS)
        base_hours = max(0.0, round(min(worked_hours, approved_cap), 2))
        rate = 1.5
        att_log.overtime_hours = base_hours
    else:
        end_dt = timeout_pht.replace(
            hour=shift["end_hour"],
            minute=shift["end_minute"],
            second=0,
            microsecond=0,
        )
        effective_start = max(att_log.time_in, end_dt)
        after_hours = max(0.0, (timeout_pht - effective_start).total_seconds() / 3600.0)
        approved_cap = min(float(makeup_req.hours or MAX_WEEKDAY_MAKEUP_HOURS), MAX_WEEKDAY_MAKEUP_HOURS)
        base_hours = max(0.0, round(min(after_hours, approved_cap), 2))
        rate = 1.0
        att_log.overtime_hours = base_hours

    raw_credit = round(base_hours * rate, 2)
    bal = compute_makeup_balance(
        att_log.user_id,
        db,
        target_month=today_date.month,
        target_year=today_date.year,
        exclude_request_id=makeup_req.id,
    )
    capped_credit = round(max(0.0, min(raw_credit, bal["monthly_remaining"], bal["balance_cap_remaining"])), 2)

    makeup_req.multiplier = rate
    makeup_req.credited_hours = capped_credit
    makeup_req.credited_at = datetime.datetime.utcnow()
    return (capped_credit, rate)


def verify_campus_perimeter(lat: float, lon: float, db: Session, accuracy: Optional[float] = None) -> tuple[bool, str, float]:
    """
    Verifies if coordinates fall within any active EVSU Campus Geofence perimeter.
    Supports both polygon boundaries (with mobile device accuracy buffer) and radial perimeters.
    Returns: (is_inside: bool, site_name: str, distance_meters: float)
    """
    campuses = db.query(models.CampusGeofence).all()
    if not campuses:
        # Fallback to EVSU Main coordinates if table not seeded
        dist = calculate_haversine_distance_meters(lat, lon, 11.010466, 124.605469)
        return (dist <= 500.0, "EVSU Main Campus", round(dist, 1))

    # Mobile device accuracy tolerance: minimum 50m buffer, or device accuracy capped at 150m
    device_acc = accuracy if (accuracy is not None and accuracy > 0) else 0.0
    tolerance_m = max(50.0, min(device_acc, 150.0))

    closest_site = None
    min_dist = float("inf")
    matched_sites = []

    for campus in campuses:
        if campus.enforce_geofence is False:
            continue

        # Polygon-defined campus boundary: check inside polygon or within mobile accuracy tolerance
        if campus.boundary_type == "polygon" and campus.polygon_coords:
            poly_dist = distance_to_polygon_meters(lat, lon, campus.polygon_coords)
            if poly_dist < min_dist:
                min_dist = poly_dist
                closest_site = campus

            if poly_dist <= tolerance_m:
                matched_sites.append((campus, poly_dist))
        # Radial-defined campus boundary: check radial perimeter with tolerance
        else:
            radius = campus.radius_meters or 500.0
            dist_to_center = calculate_haversine_distance_meters(lat, lon, campus.latitude, campus.longitude)
            dist_to_perimeter = max(0.0, dist_to_center - radius)
            if dist_to_perimeter < min_dist:
                min_dist = dist_to_perimeter
                closest_site = campus

            if dist_to_center <= (radius + tolerance_m):
                matched_sites.append((campus, dist_to_perimeter))

    if matched_sites:
        # Sort by distance (polygon/radial matches with lowest distance first)
        matched_sites.sort(key=lambda x: x[1])
        best_campus, best_dist = matched_sites[0]
        return (True, best_campus.name, round(best_dist, 1))

    site_name = closest_site.name if closest_site else "Campus Perimeter"
    return (False, site_name, round(min_dist, 1))


# ---------------------------------------------------------------------------
# COS Contract Status Gate Helper
# ---------------------------------------------------------------------------
def resolve_cos_contract_gate(user: models.UserAccount, target_date: datetime.date) -> dict:
    """
    Determines whether a COS Employee has an active contract covering target_date.
    Returns state in {'ACTIVE', 'PENDING_CONTRACT', 'NOT_STARTED', 'EXPIRED'}.
    """
    if user.role != "COS Employee":
        return {"is_active_contract": True, "state": "ACTIVE", "reason": None}

    if user.contract_start_date is None or user.contract_end_date is None:
        return {
            "is_active_contract": False,
            "state": "PENDING_CONTRACT",
            "reason": "Attendance and reporting are locked while your official contract dates are awaiting HR assignment.",
        }

    if target_date < user.contract_start_date:
        return {
            "is_active_contract": False,
            "state": "NOT_STARTED",
            "reason": f"Your contract starts on {user.contract_start_date.strftime('%B %d, %Y')}. Attendance and reporting will open on that date.",
        }

    if target_date > user.contract_end_date:
        return {
            "is_active_contract": False,
            "state": "EXPIRED",
            "reason": f"Your contract ended on {user.contract_end_date.strftime('%B %d, %Y')}. Attendance and reporting are locked until HR finalizes your contract renewal.",
        }

    return {"is_active_contract": True, "state": "ACTIVE", "reason": None}


# ---------------------------------------------------------------------------
# Automatic Campus Presence Ping Endpoint (Path 1 Mobile Engine)
# ---------------------------------------------------------------------------
@router.post("/presence-ping")
def attendance_presence_ping(
    payload: PresencePingRequest,
    db: Session = Depends(get_db),
    current_user: models.UserAccount = Depends(get_current_user),
):
    """
    Receives transition & 30-minute heartbeat pings from the COS Android presence service
    (or manual 'Verify Presence Now' fallback).
    RA 10173 Privacy Guard: off-campus GPS coordinates are NEVER stored or returned;
    transitioning off-campus immediately clears live coordinates.
    Zero audit_logs spam on routine pings to protect Free-Tier DB quotas.
    """
    pht_now = get_pht_now()
    today_date = pht_now.date()
    shift = get_user_shift_schedule(current_user, db)
    source = "manual" if (payload.source or "").lower() == "manual" else "auto"

    win = resolve_monitoring_window(current_user, today_date, pht_now, db)
    contract_gate = win["contract_gate"]
    if not contract_gate["is_active_contract"]:
        return {
            "status": "inactive_contract",
            "monitoring_active": False,
            "presence_state": "not_detected",
            "message": contract_gate["reason"],
            "monitoring_window": _build_monitoring_window_payload(win, is_active_override=False),
        }

    # Outside monitoring hours/days: never leave non-OT employees stuck in on_campus past 5:30 PM
    if not win["is_active"] and (source == "auto" or (not win["is_weekend"] and not win["is_holiday_suspended"])):
        existing_log = (
            db.query(models.AttendanceLog)
            .filter(
                models.AttendanceLog.user_id == current_user.id,
                models.AttendanceLog.log_date == today_date,
            )
            .first()
        )
        if existing_log and (existing_log.presence_state == "on_campus" or (existing_log.time_in and existing_log.time_out is None)):
            if existing_log.time_in and existing_log.time_out is None:
                existing_log.time_out = existing_log.last_seen_at or existing_log.time_in
            existing_log.presence_state = "off_campus"
            existing_log.last_latitude = None
            existing_log.last_longitude = None
            existing_log.last_accuracy = None
            db.commit()
        return {
            "status": "outside_monitoring_window",
            "monitoring_active": False,
            "presence_state": "off_campus" if (existing_log and existing_log.time_in) else "not_detected",
            "message": "Presence monitoring is currently paused outside active duty hours (5:30 PM cutoff unless Overtime is logged).",
            "monitoring_window": _build_monitoring_window_payload(win, is_active_override=False),
        }

    is_inside, site_name, distance_m = verify_campus_perimeter(
        payload.latitude, payload.longitude, db, accuracy=payload.accuracy
    )

    existing = (
        db.query(models.AttendanceLog)
        .filter(
            models.AttendanceLog.user_id == current_user.id,
            models.AttendanceLog.log_date == today_date,
        )
        .first()
    )

    approved_makeup = win["approved_makeup"]
    active_leave = win["active_leave"]
    is_ot_day = win["is_weekend"] or win["is_holiday_suspended"] or (
        approved_makeup is not None and (pht_now.hour * 60 + pht_now.minute) >= (shift["end_hour"] * 60 + shift["end_minute"])
    )

    if is_inside:
        if existing and existing.time_in:
            existing.presence_state = "on_campus"
            existing.last_seen_at = pht_now
            existing.last_latitude = payload.latitude
            existing.last_longitude = payload.longitude
            existing.last_accuracy = payload.accuracy
            existing.geofence_site_name = site_name
            existing.is_geofence_verified = True
            existing.presence_source = source
            existing.undertime_minutes = 0
            # Re-entering active shift clears an earlier mid-shift Left stamp so Arrived/Left stays consistent
            if win["is_active"] and existing.time_out is not None:
                existing.time_out = None
            if approved_makeup and not existing.is_overtime and is_ot_day:
                existing.is_overtime = True
            if existing.is_overtime and existing.time_in:
                existing.overtime_hours = max(0.0, round((pht_now - existing.time_in).total_seconds() / 3600.0, 2))
            log_record = existing
            transition = "heartbeat"
        else:
            arrival_mins = pht_now.hour * 60 + pht_now.minute
            start_mins = shift["start_hour"] * 60 + shift["start_minute"]
            buffer_mins = PRESENCE_LATE_BUFFER_MINUTES if source == "auto" else 0
            grace_mins = start_mins + shift["grace_period_minute"] + buffer_mins

            if is_ot_day or active_leave is not None:
                punch_status = "OVERTIME" if is_ot_day else "ON_TIME"
                minutes_late = 0
            elif arrival_mins > grace_mins:
                punch_status = "LATE"
                minutes_late = arrival_mins - start_mins
            else:
                punch_status = "ON_TIME"
                minutes_late = 0

            if existing:
                existing.time_in = pht_now
                existing.shift_type = shift["shift_type"]
                existing.status = punch_status
                existing.is_geofence_verified = True
                existing.in_latitude = payload.latitude
                existing.in_longitude = payload.longitude
                existing.geofence_site_name = site_name
                existing.minutes_late = minutes_late
                existing.undertime_minutes = 0
                existing.is_overtime = bool(is_ot_day)
                existing.presence_state = "on_campus"
                existing.last_seen_at = pht_now
                existing.last_latitude = payload.latitude
                existing.last_longitude = payload.longitude
                existing.last_accuracy = payload.accuracy
                existing.presence_source = source
                log_record = existing
            else:
                log_record = models.AttendanceLog(
                    user_id=current_user.id,
                    log_date=today_date,
                    time_in=pht_now,
                    shift_type=shift["shift_type"],
                    status=punch_status,
                    is_geofence_verified=True,
                    in_latitude=payload.latitude,
                    in_longitude=payload.longitude,
                    geofence_site_name=site_name,
                    minutes_late=minutes_late,
                    undertime_minutes=0,
                    is_overtime=bool(is_ot_day),
                    presence_state="on_campus",
                    last_seen_at=pht_now,
                    last_latitude=payload.latitude,
                    last_longitude=payload.longitude,
                    last_accuracy=payload.accuracy,
                    presence_source=source,
                )
                db.add(log_record)
            transition = "entered_campus"

        db.commit()
        db.refresh(log_record)

        return {
            "status": "on_campus",
            "transition": transition,
            "monitoring_active": win["is_active"],
            "presence_state": "on_campus",
            "geofence_site": site_name,
            "distance_meters": distance_m,
            "first_detected_at": log_record.time_in.strftime("%I:%M %p") if log_record.time_in else None,
            "last_seen_at": log_record.last_seen_at.strftime("%I:%M %p") if log_record.last_seen_at else None,
            "late_arrival": log_record.status == "LATE",
            "minutes_late": log_record.minutes_late or 0,
            "monitoring_window": _build_monitoring_window_payload(win),
        }

    # Outside campus boundaries -> RA 10173 Privacy Guard: wipe live lat/lon/accuracy immediately
    duty_completed = False
    if existing:
        was_on_campus = existing.presence_state == "on_campus"
        existing.presence_state = "off_campus"
        existing.last_latitude = None
        existing.last_longitude = None
        existing.last_accuracy = None
        existing.presence_source = source
        existing.undertime_minutes = 0
        now_mins = pht_now.hour * 60 + pht_now.minute
        shift_end_mins = shift["end_hour"] * 60 + shift["end_minute"]
        if was_on_campus and existing.time_in and (
            getattr(existing, "duty_mode", None) in ("OVERTIME", "WEEKEND_HOLIDAY") or now_mins >= shift_end_mins
        ):
            existing.time_out = pht_now
            if existing.is_overtime:
                existing.overtime_hours = max(0.0, round((pht_now - existing.time_in).total_seconds() / 3600.0, 2))
            if getattr(existing, "duty_mode", None) in ("OVERTIME", "WEEKEND_HOLIDAY"):
                duty_completed = True
        db.commit()

    return {
        "status": "off_campus",
        "transition": "exited_campus" if existing else "outside_campus",
        "duty_completed": duty_completed,
        "monitoring_active": False if duty_completed else win["is_active"],
        "presence_state": "off_campus" if (existing and existing.time_in) else "not_detected",
        "geofence_site": site_name,
        "distance_meters": distance_m,
        "first_detected_at": existing.time_in.strftime("%I:%M %p") if (existing and existing.time_in) else None,
        "last_seen_at": existing.last_seen_at.strftime("%I:%M %p") if (existing and existing.last_seen_at) else None,
        "time_out": existing.time_out.strftime("%I:%M %p") if (existing and existing.time_out) else None,
        "late_arrival": bool(existing and existing.status == "LATE"),
        "minutes_late": existing.minutes_late if existing else 0,
        "monitoring_window": _build_monitoring_window_payload(
            win,
            is_active_override=False if duty_completed else None,
        ),
    }


@router.post("/after-hours-log")
def submit_after_hours_presence_log(
    payload: AfterHoursLogRequest,
    db: Session = Depends(get_db),
    current_user: models.UserAccount = Depends(get_current_user),
):
    """
    Logs post-shift Overtime (with reason & photo evidence), Finishing Shift acknowledgement,
    or Weekend/Holiday intentional campus duty (with purpose & photo evidence).
    Read-only evidence for supervisors and HR; excludes accidental perimeter bumps.
    """
    pht_now = get_pht_now()
    today_date = pht_now.date()
    contract_gate = resolve_cos_contract_gate(current_user, today_date)
    if not contract_gate["is_active_contract"]:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=contract_gate["reason"])

    mode = (payload.mode or "").strip().upper()
    if mode not in ("OVERTIME", "FINISHING_SHIFT", "WEEKEND_HOLIDAY"):
        raise HTTPException(status_code=400, detail="Invalid mode. Use OVERTIME, FINISHING_SHIFT, or WEEKEND_HOLIDAY.")

    reason_text = (payload.reason or "").strip()
    photo_url = (payload.evidence_photo_url or "").strip() or None
    if mode in ("OVERTIME", "WEEKEND_HOLIDAY"):
        if not reason_text:
            raise HTTPException(status_code=400, detail="Please enter what you are working on.")
        if not photo_url:
            raise HTTPException(status_code=400, detail="Photo evidence is required for Overtime / Weekend duty.")

    shift = get_user_shift_schedule(current_user, db)
    is_inside, site_name, distance_m = verify_campus_perimeter(
        payload.latitude, payload.longitude, db, accuracy=payload.accuracy
    )

    existing = (
        db.query(models.AttendanceLog)
        .filter(
            models.AttendanceLog.user_id == current_user.id,
            models.AttendanceLog.log_date == today_date,
        )
        .first()
    )

    if mode == "FINISHING_SHIFT":
        now_mins = pht_now.hour * 60 + pht_now.minute
        cutoff_mins = PRESENCE_MONITOR_END_HOUR * 60 + PRESENCE_MONITOR_END_MINUTE
        if existing:
            if not getattr(existing, "duty_mode", None):
                existing.duty_mode = "FINISHING_SHIFT"
            if now_mins >= cutoff_mins:
                existing.presence_state = "off_campus"
                existing.time_out = existing.time_out or existing.last_seen_at or pht_now
                existing.last_latitude = None
                existing.last_longitude = None
                existing.last_accuracy = None
            db.commit()
        return {
            "status": "ok",
            "mode": "FINISHING_SHIFT",
            "message": "Noted — campus tracking will stop once you step outside EVSU or by 5:30 PM.",
        }

    # Verify the employee is on campus (allow 650m fallback tolerance if GPS drifted slightly while uploading photo indoors)
    if not is_inside and distance_m > 650.0 and not (existing and existing.presence_state == "on_campus"):
        raise HTTPException(
            status_code=400,
            detail=f"You appear to be outside EVSU campus ({distance_m:.0f}m from {site_name}). Move inside campus before logging {mode.lower()} duty.",
        )

    if mode == "OVERTIME":
        if not existing or not existing.time_in:
            existing = models.AttendanceLog(
                user_id=current_user.id,
                log_date=today_date,
                time_in=pht_now,
                shift_type=shift["shift_type"],
                status="OVERTIME",
                is_geofence_verified=True,
                in_latitude=payload.latitude,
                in_longitude=payload.longitude,
                geofence_site_name=site_name,
                presence_state="on_campus",
                last_seen_at=pht_now,
                last_latitude=payload.latitude,
                last_longitude=payload.longitude,
                last_accuracy=payload.accuracy,
                presence_source="manual",
            )
            db.add(existing)
        existing.duty_mode = "OVERTIME"
        existing.is_overtime = True
        existing.after_hours_reason = reason_text
        existing.evidence_photo_url = photo_url
        existing.evidence_submitted_at = pht_now
        existing.presence_state = "on_campus"
        existing.last_seen_at = pht_now
        existing.last_latitude = payload.latitude
        existing.last_longitude = payload.longitude
        existing.last_accuracy = payload.accuracy
        existing.geofence_site_name = site_name
        db.commit()
        db.refresh(existing)
        return {
            "status": "ok",
            "mode": "OVERTIME",
            "message": "Overtime reason and photo evidence recorded. Tracking stays active until you exit campus.",
            "duty_mode": existing.duty_mode,
        }

    # WEEKEND_HOLIDAY mode: only create time_in AFTER employee confirms intentional duty + photo evidence
    arrival_dt = pht_now
    if payload.detected_at_iso:
        try:
            parsed = datetime.datetime.fromisoformat(payload.detected_at_iso.replace("Z", "+00:00"))
            if parsed.tzinfo is not None:
                parsed = parsed.astimezone(datetime.timezone(datetime.timedelta(hours=8))).replace(tzinfo=None)
            if parsed.date() == today_date and parsed <= pht_now:
                arrival_dt = parsed
        except Exception:
            pass

    if existing:
        if not existing.time_in:
            existing.time_in = arrival_dt
            existing.in_latitude = payload.latitude
            existing.in_longitude = payload.longitude
        existing.shift_type = shift["shift_type"]
        existing.status = "OVERTIME"
        existing.is_overtime = True
        existing.is_geofence_verified = True
        existing.duty_mode = "WEEKEND_HOLIDAY"
        existing.after_hours_reason = reason_text
        existing.evidence_photo_url = photo_url
        existing.evidence_submitted_at = pht_now
        existing.presence_state = "on_campus"
        existing.last_seen_at = pht_now
        existing.last_latitude = payload.latitude
        existing.last_longitude = payload.longitude
        existing.last_accuracy = payload.accuracy
        existing.geofence_site_name = site_name
        existing.presence_source = "auto"
    else:
        existing = models.AttendanceLog(
            user_id=current_user.id,
            log_date=today_date,
            time_in=arrival_dt,
            shift_type=shift["shift_type"],
            status="OVERTIME",
            is_geofence_verified=True,
            in_latitude=payload.latitude,
            in_longitude=payload.longitude,
            geofence_site_name=site_name,
            minutes_late=0,
            undertime_minutes=0,
            is_overtime=True,
            duty_mode="WEEKEND_HOLIDAY",
            after_hours_reason=reason_text,
            evidence_photo_url=photo_url,
            evidence_submitted_at=pht_now,
            presence_state="on_campus",
            last_seen_at=pht_now,
            last_latitude=payload.latitude,
            last_longitude=payload.longitude,
            last_accuracy=payload.accuracy,
            presence_source="auto",
        )
        db.add(existing)
    db.commit()
    db.refresh(existing)
    return {
        "status": "ok",
        "mode": "WEEKEND_HOLIDAY",
        "arrived_at": existing.time_in.strftime("%I:%M %p"),
        "message": "Weekend / Holiday campus duty logged with evidence. Tracking stops automatically when you exit campus.",
        "duty_mode": existing.duty_mode,
    }


# ---------------------------------------------------------------------------
# Attendance Punch Endpoints (Manual Fallback & Finish Make-Up Duty)
# ---------------------------------------------------------------------------
@router.post("/time-in")
def attendance_time_in(
    payload: PunchRequest,
    db: Session = Depends(get_db),
    current_user: models.UserAccount = Depends(get_current_user),
):
    """
    Records official Time-In with live GPS campus geofence validation.
    Applies 15-minute grace period based on department shift.
    Saturday punches are automatically flagged as OVERTIME.
    """
    pht_now = get_pht_now()
    today_date = pht_now.date()

    # 0. Active Contract Gate (Pending / Not Started / Expired)
    contract_gate = resolve_cos_contract_gate(current_user, today_date)
    if not contract_gate["is_active_contract"]:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=contract_gate["reason"],
        )

    # 1. Shift Schedule Resolution
    shift = get_user_shift_schedule(current_user, db)
    arrival_mins = pht_now.hour * 60 + pht_now.minute
    earliest_mins = shift["earliest_punch_hour"] * 60 + shift["earliest_punch_minute"]
    end_mins = shift["end_hour"] * 60 + shift["end_minute"]

    weekday = pht_now.weekday()  # 0=Mon, ..., 5=Sat, 6=Sun
    is_weekend = (weekday in (5, 6))
    is_after_hours = (not is_weekend and arrival_mins >= end_mins)

    # Check if today is an official institutional holiday or declared suspension
    today_holiday = (
        db.query(models.InstitutionalHoliday)
        .filter(models.InstitutionalHoliday.holiday_date == today_date)
        .first()
    )
    is_holiday_duty = bool(today_holiday and today_holiday.is_work_suspended)

    # 1.1 Make-Up Duty / Holiday Duty Gate Check
    # Weekends, after 5:00 PM, or Institutional Holidays
    approved_ot = None
    if is_weekend or is_after_hours:
        today_approved = (
            db.query(models.LeaveRequest)
            .filter(
                models.LeaveRequest.user_id == current_user.id,
                models.LeaveRequest.status == "APPROVED",
                models.LeaveRequest.start_date <= today_date,
                models.LeaveRequest.end_date >= today_date,
            )
            .all()
        )
        approved_ot = next(
            (r for r in today_approved if resolve_request_kind(r.leave_type, getattr(r, "request_kind", None)) == "MAKEUP_DUTY"),
            None,
        )
        if not approved_ot and not is_holiday_duty:
            if is_weekend:
                day_name = pht_now.strftime("%A")
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Weekend attendance on {day_name} requires an approved Make-Up Duty request. Please submit a Make-Up Duty authorization under Time & Shift Requests before reporting for non-working day duty.",
                )
            else:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Regular check-in closed at 5:00 PM. An approved Make-Up Duty request under Time & Shift Requests is required to clock in after hours.",
                )

    # 1.2 Morning Gate Opening Check (Regular weekday shifts, bypassed on holidays/weekends)
    if not is_weekend and not is_after_hours and not is_holiday_duty and arrival_mins < earliest_mins:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Campus check-in is not yet open. Official morning gate check-in opens at {shift['earliest_punch_str']} (official shift starts at {shift['official_start_str']}).",
        )

    # 2. Check existing record today
    existing = (
        db.query(models.AttendanceLog)
        .filter(
            models.AttendanceLog.user_id == current_user.id,
            models.AttendanceLog.log_date == today_date,
        )
        .first()
    )

    if existing and existing.time_in:
        cred_str, early_flag, early_mins = resolve_normalized_time_in(
            existing.time_in, shift, is_overtime=existing.is_overtime
        )
        return {
            "status": "already_timed_in",
            "message": "You have already timed in for today.",
            "record": {
                "id": existing.id,
                "time_in": existing.time_in.strftime("%I:%M %p"),
                "credited_time_in": cred_str,
                "is_early": early_flag,
                "early_minutes": early_mins,
                "time_out": existing.time_out.strftime("%I:%M %p") if existing.time_out else None,
                "status": existing.status,
                "minutes_late": existing.minutes_late,
                "shift_type": existing.shift_type,
                "geofence_site": existing.geofence_site_name,
            },
        }

    # 3. Geofence Verification
    is_inside, site_name, distance_m = verify_campus_perimeter(payload.latitude, payload.longitude, db, accuracy=payload.accuracy)
    if not is_inside:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Attendance punch rejected: You are outside designated EVSU campus boundaries ({distance_m}m away from {site_name}).",
        )

    # 4. Shift and Tardiness Resolution
    if is_holiday_duty or is_weekend or is_after_hours:
        punch_status = "OVERTIME"
        is_ot = True
        minutes_late = 0
    else:
        is_ot = False
        start_mins = shift["start_hour"] * 60 + shift["start_minute"]
        grace_mins = start_mins + shift["grace_period_minute"]

        if arrival_mins > grace_mins:
            punch_status = "LATE"
            minutes_late = arrival_mins - start_mins
        else:
            punch_status = "ON_TIME"
            minutes_late = 0

    credited_time_in_str, is_early, early_minutes = resolve_normalized_time_in(
        pht_now, shift, is_overtime=is_ot
    )

    # 5. Save Record
    if existing:
        existing.time_in = pht_now
        existing.shift_type = shift["shift_type"]
        existing.status = punch_status
        existing.is_geofence_verified = True
        existing.in_latitude = payload.latitude
        existing.in_longitude = payload.longitude
        existing.geofence_site_name = site_name
        existing.minutes_late = minutes_late
        existing.undertime_minutes = 0
        existing.is_overtime = is_ot
        existing.presence_state = "on_campus"
        existing.last_seen_at = pht_now
        existing.last_latitude = payload.latitude
        existing.last_longitude = payload.longitude
        existing.last_accuracy = payload.accuracy
        existing.presence_source = "manual"
        if payload.remarks:
            existing.remarks = payload.remarks
        log_record = existing
    else:
        log_record = models.AttendanceLog(
            user_id=current_user.id,
            log_date=today_date,
            time_in=pht_now,
            shift_type=shift["shift_type"],
            status=punch_status,
            is_geofence_verified=True,
            in_latitude=payload.latitude,
            in_longitude=payload.longitude,
            geofence_site_name=site_name,
            minutes_late=minutes_late,
            undertime_minutes=0,
            is_overtime=is_ot,
            presence_state="on_campus",
            last_seen_at=pht_now,
            last_latitude=payload.latitude,
            last_longitude=payload.longitude,
            last_accuracy=payload.accuracy,
            presence_source="manual",
            remarks=payload.remarks,
        )
        db.add(log_record)

    db.commit()
    db.refresh(log_record)

    audit_details = f"Time-In recorded at {pht_now.strftime('%I:%M %p')}. Status: {punch_status} ({site_name})"
    if is_ot and approved_ot:
        audit_details += f" [Approved Make-Up Duty #{approved_ot.id}]"
    elif is_early:
        audit_details += f" [Approach B: Early arrival normalized to {credited_time_in_str}]"

    log_audit(
        db=db,
        action="ATTENDANCE_TIME_IN",
        target_scope=f"{current_user.full_name} ({shift['shift_type']})",
        operation_details=audit_details,
        user=current_user,
    )

    return {
        "status": "success",
        "message": f"Time-In recorded successfully at {pht_now.strftime('%I:%M %p')}.",
        "record": {
            "id": log_record.id,
            "log_date": str(log_record.log_date),
            "time_in": log_record.time_in.strftime("%I:%M %p"),
            "credited_time_in": credited_time_in_str,
            "is_early": is_early,
            "early_minutes": early_minutes,
            "time_out": None,
            "status": log_record.status,
            "minutes_late": log_record.minutes_late,
            "shift_type": log_record.shift_type,
            "is_overtime": log_record.is_overtime,
            "geofence_site": log_record.geofence_site_name,
        },
    }


@router.post("/time-out")
def attendance_time_out(
    payload: PunchRequest,
    db: Session = Depends(get_db),
    current_user: models.UserAccount = Depends(get_current_user),
):
    """
    Records official Time-Out with live GPS campus geofence validation.
    Calculates undertime if leaving before 5:00 PM, or overtime hours if Saturday.
    """
    pht_now = get_pht_now()
    today_date = pht_now.date()

    existing = (
        db.query(models.AttendanceLog)
        .filter(
            models.AttendanceLog.user_id == current_user.id,
            models.AttendanceLog.log_date == today_date,
        )
        .first()
    )

    if not existing or not existing.time_in:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="You must record Time-In first before recording Time-Out.",
        )

    # Geofence Verification
    is_inside, site_name, distance_m = verify_campus_perimeter(payload.latitude, payload.longitude, db, accuracy=payload.accuracy)
    if not is_inside:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Attendance punch rejected: You are outside designated EVSU campus boundaries ({distance_m}m away from {site_name}).",
        )

    shift = get_user_shift_schedule(current_user, db)
    existing.time_out = pht_now
    existing.out_latitude = payload.latitude
    existing.out_longitude = payload.longitude
    existing.last_seen_at = pht_now
    existing.presence_state = "off_campus"
    existing.last_latitude = None
    existing.last_longitude = None
    existing.last_accuracy = None
    existing.presence_source = "manual"
    existing.undertime_minutes = 0

    # Credit Make-Up Duty if approved, without applying DTR undertime deductions
    if existing.is_overtime:
        total_seconds = (pht_now - existing.time_in).total_seconds()
        existing.overtime_hours = max(0.0, round(total_seconds / 3600.0, 2))

    credited_makeup_hours, makeup_rate = credit_makeup_duty_on_timeout(existing, pht_now, shift, db)

    db.commit()
    db.refresh(existing)

    makeup_balance = compute_makeup_balance(current_user.id, db)

    credit_note = (
        f", Credited Make-Up Hours: {credited_makeup_hours}h ({makeup_rate}x)"
        if credited_makeup_hours > 0
        else ""
    )
    log_audit(
        db=db,
        action="ATTENDANCE_TIME_OUT",
        target_scope=f"{current_user.full_name} ({shift['shift_type']})",
        operation_details=f"Time-Out recorded at {pht_now.strftime('%I:%M %p')}. Undertime: {existing.undertime_minutes}m, Extra Hrs: {existing.overtime_hours}h{credit_note} ({site_name})",
        user=current_user,
    )

    msg = f"Time-Out recorded successfully at {pht_now.strftime('%I:%M %p')}."
    if credited_makeup_hours > 0:
        msg += f" {credited_makeup_hours} Make-Up Duty hour(s) ({makeup_rate}x) credited to your balance."

    return {
        "status": "success",
        "message": msg,
        "record": {
            "id": existing.id,
            "log_date": str(existing.log_date),
            "time_in": existing.time_in.strftime("%I:%M %p") if existing.time_in else None,
            "time_out": existing.time_out.strftime("%I:%M %p") if existing.time_out else None,
            "status": existing.status,
            "minutes_late": existing.minutes_late,
            "undertime_minutes": existing.undertime_minutes,
            "overtime_hours": existing.overtime_hours,
            "credited_makeup_hours": credited_makeup_hours,
            "makeup_rate": makeup_rate,
            "geofence_site": existing.geofence_site_name,
        },
        "makeup_balance": makeup_balance,
    }


@router.get("/today")
def get_today_status(
    db: Session = Depends(get_db),
    current_user: models.UserAccount = Depends(get_current_user),
):
    """
    Returns today's punch status for the logged-in user, their shift details,
    and whether today's Daily Accomplishment Report (DAR) has been submitted.
    """
    pht_now = get_pht_now()
    today_date = pht_now.date()
    shift = get_user_shift_schedule(current_user, db)

    log = (
        db.query(models.AttendanceLog)
        .filter(
            models.AttendanceLog.user_id == current_user.id,
            models.AttendanceLog.log_date == today_date,
        )
        .first()
    )

    dars_today = (
        db.query(models.DailyAccomplishmentReport)
        .filter(
            models.DailyAccomplishmentReport.user_id == current_user.id,
            models.DailyAccomplishmentReport.log_date == today_date,
        )
        .all()
    )
    all_today_tasks = []
    for d in dars_today:
        if d.tasks:
            all_today_tasks.extend(d.tasks)

    today_reqs = (
        db.query(models.LeaveRequest)
        .filter(
            models.LeaveRequest.user_id == current_user.id,
            models.LeaveRequest.status == "APPROVED",
            models.LeaveRequest.start_date <= today_date,
            models.LeaveRequest.end_date >= today_date,
        )
        .all()
    )
    active_leave = next(
        (r for r in today_reqs if is_leave_or_ob_kind(resolve_request_kind(r.leave_type, getattr(r, "request_kind", None)))),
        None,
    )
    approved_makeup = next(
        (r for r in today_reqs if resolve_request_kind(r.leave_type, getattr(r, "request_kind", None)) == "MAKEUP_DUTY"),
        None,
    )

    today_holiday = (
        db.query(models.InstitutionalHoliday)
        .filter(models.InstitutionalHoliday.holiday_date == today_date)
        .first()
    )

    credited_time_in_str, is_early, early_minutes = resolve_normalized_time_in(
        log.time_in if log else None, shift, is_overtime=bool(log and log.is_overtime)
    )

    if active_leave:
        if resolve_request_kind(active_leave.leave_type, getattr(active_leave, "request_kind", None)) == "USE_BANKED_HOURS":
            hrs = float(active_leave.hours or 8.0)
            today_display_status = "Banked Hours Offset (Half-Day · 4h)" if hrs <= 4.0 else "Banked Hours Offset (Full Day)"
        else:
            today_display_status = active_leave.leave_type
    elif log and log.time_in:
        if today_holiday and today_holiday.is_work_suspended:
            today_display_status = f"Holiday Duty: {today_holiday.name}"
        elif approved_makeup and log.is_overtime:
            today_display_status = "Make-Up Duty"
        else:
            today_display_status = log.status
    elif today_holiday and today_holiday.is_work_suspended:
        today_display_status = f"Official Holiday: {today_holiday.name}"
    else:
        today_display_status = "PENDING_PUNCH"

    contract_gate = resolve_cos_contract_gate(current_user, today_date)
    makeup_balance = compute_makeup_balance(current_user.id, db)
    mon_win = resolve_monitoring_window(current_user, today_date, pht_now, db, today_holiday=today_holiday)
    sig_stale = compute_signal_stale(log, pht_now, today_date, shift, approved_makeup)

    return {
        "date": today_date.strftime("%B %d, %Y"),
        "day_of_week": pht_now.strftime("%A"),
        "server_time_pht": pht_now.strftime("%I:%M:%S %p"),
        "shift": shift,
        "contract_state": contract_gate["state"],
        "is_contract_active": contract_gate["is_active_contract"],
        "contract_gate_message": contract_gate["reason"],
        "contract_start_date": current_user.contract_start_date.isoformat() if current_user.contract_start_date else None,
        "contract_end_date": current_user.contract_end_date.isoformat() if current_user.contract_end_date else None,
        "is_weekend": pht_now.weekday() in (5, 6),
        "is_saturday": pht_now.weekday() == 5,
        "is_holiday": bool(today_holiday),
        "holiday_name": today_holiday.name if today_holiday else None,
        "holiday_type": today_holiday.holiday_type if today_holiday else None,
        "is_work_suspended": today_holiday.is_work_suspended if today_holiday else False,
        "holiday_description": today_holiday.description if today_holiday else None,
        "is_overtime": log.is_overtime if log else False,
        "has_timed_in": bool(log and log.time_in),
        "has_timed_out": bool(log and log.time_out),
        "presence_state": log.presence_state if (log and log.presence_state) else ("on_campus" if (log and log.time_in and not log.time_out) else ("off_campus" if (log and log.time_out) else "not_detected")),
        "signal_stale": sig_stale,
        "last_seen_at": log.last_seen_at.strftime("%I:%M %p") if (log and log.last_seen_at) else (log.time_in.strftime("%I:%M %p") if (log and log.time_in) else None),
        "presence_source": log.presence_source if log else "auto",
        "duty_mode": getattr(log, "duty_mode", None) if log else None,
        "after_hours_reason": getattr(log, "after_hours_reason", None) if log else None,
        "evidence_photo_url": getattr(log, "evidence_photo_url", None) if log else None,
        "evidence_submitted_at": (
            log.evidence_submitted_at.strftime("%I:%M %p")
            if (log and getattr(log, "evidence_submitted_at", None))
            else None
        ),
        "monitoring_window": _build_monitoring_window_payload(mon_win),
        "time_in": log.time_in.strftime("%I:%M %p") if (log and log.time_in) else None,
        "credited_time_in": credited_time_in_str,
        "is_early": is_early,
        "early_minutes": early_minutes,
        "time_out": log.time_out.strftime("%I:%M %p") if (log and log.time_out) else None,
        "status": today_display_status,
        "minutes_late": log.minutes_late if log else 0,
        "undertime_minutes": log.undertime_minutes if log else 0,
        "overtime_hours": log.overtime_hours if log else 0.0,
        "geofence_site": log.geofence_site_name if log else None,
        "dar_submitted": len(dars_today) > 0,
        "dar_tasks_count": len(all_today_tasks),
        "on_approved_leave": bool(active_leave),
        "leave_type": active_leave.leave_type if active_leave else None,
        "has_approved_makeup_duty": bool(approved_makeup),
        "approved_makeup_hours": approved_makeup.hours if approved_makeup else None,
        "makeup_credited_hours": float(approved_makeup.credited_hours or 0.0) if approved_makeup else 0.0,
        "makeup_rate": approved_makeup.multiplier if approved_makeup else None,
        "makeup_balance": makeup_balance,
    }


# ---------------------------------------------------------------------------
# Department Head: Live Attendance Radar & Subordinate Roster
# ---------------------------------------------------------------------------
@router.get("/department-roster")
def get_department_attendance_roster(
    date: Optional[str] = None,
    department_id: Optional[int] = None,
    department_name: Optional[str] = None,
    db: Session = Depends(get_db),
    current_user: models.UserAccount = Depends(get_current_user),
):
    """
    Returns live subordinate attendance status for Department Heads (or HR).
    Identifies who is present on campus, who is late, who is on approved leave,
    and who has not yet clocked in.
    """
    if current_user.role not in ["Department Head", "HR Personnel"]:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access restricted to Department Heads and HR Personnel.",
        )

    target_date = datetime.date.fromisoformat(date) if date else get_pht_now().date()
    dept_id = current_user.department_id

    # For HR or Department Head with multiple departments
    query = db.query(models.UserAccount).filter(models.UserAccount.role == "COS Employee", models.UserAccount.is_active == True)
    if current_user.role == "Department Head":
        overseeing_ids = get_overseeing_department_ids(current_user, db)
        if department_id:
            if department_id not in overseeing_ids:
                raise HTTPException(status_code=403, detail="Cannot access department outside your supervisory scope.")
            query = query.filter(models.UserAccount.department_id == department_id)
        else:
            query = query.filter(models.UserAccount.department_id.in_(overseeing_ids))
    elif current_user.role == "HR Personnel":
        if department_id:
            query = query.filter(models.UserAccount.department_id == department_id)
        elif department_name and department_name != "ALL":
            query = query.join(models.Department).filter(models.Department.name == department_name)

    subordinates = query.order_by(models.UserAccount.full_name.asc()).all()

    target_holiday = (
        db.query(models.InstitutionalHoliday)
        .filter(models.InstitutionalHoliday.holiday_date == target_date)
        .first()
    )
    is_work_suspended_holiday = bool(target_holiday and target_holiday.is_work_suspended)

    pht_now = get_pht_now()
    is_today_target = (target_date == pht_now.date())
    roster = []
    total_present = 0
    total_on_campus = 0
    total_off_campus = 0
    total_stale = 0
    total_late = 0
    total_on_leave = 0
    total_pending = 0
    total_makeup = 0

    for sub in subordinates:
        shift = get_user_shift_schedule(sub, db)
        att = (
            db.query(models.AttendanceLog)
            .filter(
                models.AttendanceLog.user_id == sub.id,
                models.AttendanceLog.log_date == target_date,
            )
            .first()
        )
        sub_reqs = (
            db.query(models.LeaveRequest)
            .filter(
                models.LeaveRequest.user_id == sub.id,
                models.LeaveRequest.status == "APPROVED",
                models.LeaveRequest.start_date <= target_date,
                models.LeaveRequest.end_date >= target_date,
            )
            .all()
        )
        leave = next(
            (r for r in sub_reqs if is_leave_or_ob_kind(resolve_request_kind(r.leave_type, getattr(r, "request_kind", None)))),
            None,
        )
        makeup_req = next(
            (r for r in sub_reqs if resolve_request_kind(r.leave_type, getattr(r, "request_kind", None)) == "MAKEUP_DUTY"),
            None,
        )
        dars_sub = (
            db.query(models.DailyAccomplishmentReport)
            .filter(
                models.DailyAccomplishmentReport.user_id == sub.id,
                models.DailyAccomplishmentReport.log_date == target_date,
            )
            .all()
        )
        all_sub_tasks = []
        for d in dars_sub:
            if d.tasks:
                all_sub_tasks.extend(d.tasks)

        sub_created = (sub.created_at + datetime.timedelta(hours=8)).date() if sub.created_at else None
        sub_contract = sub.contract_start_date
        sub_contract_end = sub.contract_end_date
        is_outside_contract = False
        outside_label = "N/A"
        if not att and not leave and not makeup_req:
            if sub_created and target_date < sub_created:
                is_outside_contract = True
            if sub_contract is None or sub_contract_end is None:
                is_outside_contract = True
                outside_label = "Pending Contract"
            elif target_date < sub_contract:
                is_outside_contract = True
            elif target_date > sub_contract_end:
                is_outside_contract = True
                outside_label = "Contract Expired"

        raw_presence = att.presence_state if (att and att.presence_state) else (
            "on_campus" if (att and att.time_in and not att.time_out) else (
                "off_campus" if (att and att.time_out) else "not_detected"
            )
        )
        now_mins_pht = pht_now.hour * 60 + pht_now.minute
        cutoff_mins_pht = PRESENCE_MONITOR_END_HOUR * 60 + PRESENCE_MONITOR_END_MINUTE
        att_duty_mode = getattr(att, "duty_mode", None) if att else None
        in_active_ot_duty = bool(
            att
            and (att_duty_mode in ("OVERTIME", "WEEKEND_HOLIDAY") or makeup_req is not None)
            and att.time_out is None
        )
        past_standard_cutoff = is_today_target and now_mins_pht >= cutoff_mins_pht and not in_active_ot_duty
        already_left_shift = bool(att and att.time_out is not None and not in_active_ot_duty)

        # Historical rows, stamped departures, or non-OT staff past 5:30 PM are never shown as live On Campus
        effective_presence = (
            "off_campus"
            if (att and att.time_in and (not is_today_target or past_standard_cutoff or already_left_shift))
            else raw_presence
        )
        sig_stale = compute_signal_stale(att, pht_now, target_date, shift, makeup_req)

        if leave:
            leave_kind = resolve_request_kind(leave.leave_type, getattr(leave, "request_kind", None))
            if leave_kind == "USE_BANKED_HOURS":
                hrs = float(leave.hours or 8.0)
                sub_status = f"Banked Hours Offset ({hrs:g}h)"
            else:
                sub_status = f"Official Business (OB)" if leave_kind == "OFFICIAL_BUSINESS" else f"Excused ({leave.leave_type})"
            badge_type = "leave"
            total_on_leave += 1
        elif att and att.time_in:
            total_present += 1
            if sig_stale:
                sub_status = "Lost Signal"
                badge_type = "stale"
                total_stale += 1
            elif effective_presence == "off_campus":
                sub_status = "Off Campus"
                badge_type = "off_campus"
                total_off_campus += 1
            elif is_work_suspended_holiday:
                sub_status = f"Holiday Make-Up Duty ({target_holiday.name})" if makeup_req else f"Holiday Duty ({target_holiday.name})"
                badge_type = "holiday_duty"
                total_on_campus += 1
                if makeup_req:
                    total_makeup += 1
            elif att.status == "LATE":
                sub_status = f"On Campus · Late ({att.minutes_late} mins)" if is_today_target else f"Late ({att.minutes_late} mins)"
                badge_type = "late"
                total_late += 1
                if is_today_target:
                    total_on_campus += 1
            elif att.status == "OVERTIME" or att.is_overtime or getattr(att, "duty_mode", None) in ("OVERTIME", "WEEKEND_HOLIDAY"):
                d_mode = getattr(att, "duty_mode", None)
                sub_status = (
                    "Weekend / Holiday Duty"
                    if d_mode == "WEEKEND_HOLIDAY"
                    else f"Overtime ({att.overtime_hours:g} hrs)"
                    if (att.overtime_hours or 0) > 0
                    else "Overtime"
                )
                badge_type = "overtime"
                total_makeup += 1
                if is_today_target:
                    total_on_campus += 1
            else:
                sub_status = "On Campus" if is_today_target else "On-Time (Present)"
                badge_type = "on_time"
                if is_today_target:
                    total_on_campus += 1
        elif makeup_req:
            sub_status = "Make-Up Duty (Not Yet Detected)"
            badge_type = "pending"
            total_pending += 1
            total_makeup += 1
        elif is_work_suspended_holiday:
            sub_status = f"Official Holiday ({target_holiday.name})"
            badge_type = "holiday"
        elif is_outside_contract:
            sub_status = outside_label
            badge_type = "na"
        else:
            sub_status = "Not Yet Detected"
            badge_type = "pending"
            total_pending += 1

        sub_cred_str, sub_early_flag, sub_early_mins = resolve_normalized_time_in(
            att.time_in if att else None, shift, is_overtime=bool(att and att.is_overtime)
        )

        # RA 10173 Privacy Guard: NEVER emit live GPS coordinates when employee is off campus or not detected
        show_live_coords = bool(is_today_target and att and effective_presence == "on_campus")
        live_lat = (
            att.last_latitude if (show_live_coords and att.last_latitude is not None) else (att.in_latitude if show_live_coords else None)
        )
        live_lon = (
            att.last_longitude if (show_live_coords and att.last_longitude is not None) else (att.in_longitude if show_live_coords else None)
        )

        last_seen_dt = (att.last_seen_at or att.time_out or att.time_in) if att else None

        roster.append({
            "id": sub.id,
            "employee_id_number": sub.employee_id_number or f"D0105{sub.id}",
            "name": sub.full_name,
            "job_title": sub.job_title or "COS Staff",
            "department_id": sub.department_id,
            "department": sub.department.name if sub.department else "Unassigned",
            "shift_type": shift["shift_type"],
            "official_time": shift["official_time"],
            "presence_late_cutoff": shift["presence_late_cutoff"],
            "presence_state": effective_presence,
            "signal_stale": sig_stale,
            "last_seen_at": last_seen_dt.strftime("%I:%M %p") if last_seen_dt else "—",
            "last_seen_iso": last_seen_dt.isoformat() if last_seen_dt else None,
            "last_latitude": live_lat,
            "last_longitude": live_lon,
            "last_accuracy": att.last_accuracy if (show_live_coords and att.last_accuracy is not None) else None,
            "presence_source": att.presence_source if att else "auto",
            "time_in": att.time_in.strftime("%I:%M %p") if (att and att.time_in) else "—",
            "credited_time_in": sub_cred_str if (att and att.time_in) else "—",
            "is_early": sub_early_flag,
            "early_minutes": sub_early_mins,
            "time_out": att.time_out.strftime("%I:%M %p") if (att and att.time_out) else "—",
            "status": sub_status,
            "badge_type": badge_type,
            "geofence_site": att.geofence_site_name if (att and att.geofence_site_name) else "—",
            "in_latitude": att.in_latitude if (att and att.in_latitude is not None) else None,
            "in_longitude": att.in_longitude if (att and att.in_longitude is not None) else None,
            "out_latitude": att.out_latitude if (att and att.out_latitude is not None) else None,
            "out_longitude": att.out_longitude if (att and att.out_longitude is not None) else None,
            "is_geofence_verified": att.is_geofence_verified if att else False,
            "duty_mode": getattr(att, "duty_mode", None) if att else None,
            "after_hours_reason": getattr(att, "after_hours_reason", None) if att else None,
            "evidence_photo_url": getattr(att, "evidence_photo_url", None) if att else None,
            "evidence_submitted_at": (
                att.evidence_submitted_at.strftime("%I:%M %p")
                if (att and getattr(att, "evidence_submitted_at", None))
                else None
            ),
            "dar_submitted": len(dars_sub) > 0,
            "dar_tasks_count": len(all_sub_tasks),
        })

    # Enforce strict alphabetical order by employee name
    roster.sort(key=lambda item: (item["name"] or "").lower())

    return {
        "date": target_date.strftime("%B %d, %Y"),
        "raw_date": target_date.isoformat(),
        "is_holiday": bool(target_holiday),
        "holiday_name": target_holiday.name if target_holiday else None,
        "holiday_type": target_holiday.holiday_type if target_holiday else None,
        "is_work_suspended": is_work_suspended_holiday,
        "holiday_description": target_holiday.description if target_holiday else None,
        "total_subordinates": len(subordinates),
        "present_count": total_present,
        "on_campus_now_count": total_on_campus,
        "off_campus_count": total_off_campus,
        "stale_count": total_stale,
        "makeup_count": total_makeup,
        "late_count": total_late,
        "on_leave_count": total_on_leave,
        "pending_count": total_pending,
        "roster": roster,
    }


# ---------------------------------------------------------------------------
# HR Personnel: University-Wide Attendance Overview
# ---------------------------------------------------------------------------
@router.get("/campus-overview")
def get_campus_attendance_overview(
    date: Optional[str] = None,
    db: Session = Depends(get_db),
    current_user: models.UserAccount = Depends(get_current_user),
):
    """
    Returns campus-wide live attendance overview for HR Personnel.
    Breaks down present, late, on-leave, and pending counts per department.
    """
    if current_user.role != "HR Personnel":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access restricted to HR Personnel.",
        )

    target_date = datetime.date.fromisoformat(date) if date else get_pht_now().date()
    target_holiday = (
        db.query(models.InstitutionalHoliday)
        .filter(models.InstitutionalHoliday.holiday_date == target_date)
        .first()
    )
    departments = db.query(models.Department).order_by(models.Department.name.asc()).all()

    pht_now = get_pht_now()
    is_today_target = (target_date == pht_now.date())
    dept_summaries = []
    campus_total_cos = 0
    campus_present = 0
    campus_on_campus = 0
    campus_off_campus = 0
    campus_stale = 0
    campus_late = 0
    campus_on_leave = 0

    for dept in departments:
        cos_users = (
            db.query(models.UserAccount)
            .filter(
                models.UserAccount.department_id == dept.id,
                models.UserAccount.role == "COS Employee",
                models.UserAccount.is_active == True,
            )
            .all()
        )
        if not cos_users:
            continue

        dept_cos_count = len(cos_users)
        campus_total_cos += dept_cos_count
        dept_user_ids = [u.id for u in cos_users]
        user_by_id = {u.id: u for u in cos_users}

        # Present / Late / Live State today
        att_logs = (
            db.query(models.AttendanceLog)
            .filter(
                models.AttendanceLog.user_id.in_(dept_user_ids),
                models.AttendanceLog.log_date == target_date,
            )
            .all()
        )
        dept_present = len([a for a in att_logs if a.time_in])
        dept_late = len([a for a in att_logs if a.status == "LATE"])

        # Excused / Offset / Official Business (exclude MAKEUP_DUTY which requires active reporting)
        dept_approved_reqs = (
            db.query(models.LeaveRequest)
            .filter(
                models.LeaveRequest.user_id.in_(dept_user_ids),
                models.LeaveRequest.status == "APPROVED",
                models.LeaveRequest.start_date <= target_date,
                models.LeaveRequest.end_date >= target_date,
            )
            .all()
        )
        makeup_by_uid = {
            r.user_id: r
            for r in dept_approved_reqs
            if resolve_request_kind(r.leave_type, getattr(r, "request_kind", None)) == "MAKEUP_DUTY"
        }
        leaves = len({
            r.user_id
            for r in dept_approved_reqs
            if is_leave_or_ob_kind(resolve_request_kind(r.leave_type, getattr(r, "request_kind", None)))
        })

        dept_on_campus = 0
        dept_off_campus = 0
        dept_stale = 0
        for a in att_logs:
            if not a.time_in:
                continue
            state = a.presence_state or ("on_campus" if not a.time_out else "off_campus")
            if not is_today_target or state == "off_campus":
                dept_off_campus += 1
            else:
                u = user_by_id.get(a.user_id)
                is_stale_u = False
                if u:
                    u_shift = get_user_shift_schedule(u, db)
                    is_stale_u = compute_signal_stale(a, pht_now, target_date, u_shift, makeup_by_uid.get(u.id))
                if is_stale_u:
                    dept_stale += 1
                else:
                    dept_on_campus += 1

        campus_present += dept_present
        campus_on_campus += dept_on_campus
        campus_off_campus += dept_off_campus
        campus_stale += dept_stale
        campus_late += dept_late
        campus_on_leave += leaves

        dept_summaries.append({
            "department_id": dept.id,
            "department_name": dept.name,
            "is_maintenance": (dept.id == 22 or "maintenance" in dept.name.lower() or "janitorial" in dept.name.lower()),
            "is_meso": (dept.id == 22 or "maintenance" in dept.name.lower() or "janitorial" in dept.name.lower()),
            "total_cos": dept_cos_count,
            "present": dept_present,
            "on_campus_now": dept_on_campus,
            "off_campus": dept_off_campus,
            "stale": dept_stale,
            "late": dept_late,
            "on_leave": leaves,
            "pending": max(0, dept_cos_count - dept_present - leaves),
        })

    return {
        "date": target_date.strftime("%B %d, %Y"),
        "raw_date": target_date.isoformat(),
        "is_holiday": bool(target_holiday),
        "holiday_name": target_holiday.name if target_holiday else None,
        "holiday_type": target_holiday.holiday_type if target_holiday else None,
        "is_work_suspended": bool(target_holiday and target_holiday.is_work_suspended),
        "holiday_description": target_holiday.description if target_holiday else None,
        "total_active_cos": campus_total_cos,
        "total_present_today": campus_present,
        "total_on_campus_now": campus_on_campus,
        "total_off_campus_today": campus_off_campus,
        "total_signal_stale_today": campus_stale,
        "total_late_today": campus_late,
        "total_on_leave_today": campus_on_leave,
        "total_pending_today": max(0, campus_total_cos - campus_present - campus_on_leave),
        "department_summaries": dept_summaries,
    }


# ---------------------------------------------------------------------------
# Semi-Monthly 15-Day Payroll & DTR Packet Generator
# (1st Quincena: 1-15 | 2nd Quincena: 16-30/31)
# ---------------------------------------------------------------------------
@router.get("/payroll-packet")
def get_payroll_dtr_packet(
    cutoff: str = Query("1st_half", pattern="^(1st_half|2nd_half)$"),
    month: Optional[int] = None,
    year: Optional[int] = None,
    employee_id: Optional[int] = None,
    db: Session = Depends(get_db),
    current_user: models.UserAccount = Depends(get_current_user),
):
    """
    Compiles the official semi-monthly 15-day DTR (Form 48) and DAR Accomplishment packet
    required for Philippine government COS salary disbursement.
    - 1st_half: Days 1 to 15 of the target month.
    - 2nd_half: Days 16 to end of month.
    """
    pht_now = get_pht_now()
    target_year = year or pht_now.year
    target_month = month or pht_now.month

    # Target employee resolution
    if employee_id and current_user.role in ["HR Personnel", "Department Head"]:
        target_user = db.query(models.UserAccount).filter(models.UserAccount.id == employee_id).first()
        if not target_user:
            raise HTTPException(status_code=404, detail="Employee record not found.")
        # SEC-07: Department Head boundary scoping check
        if current_user.role == "Department Head" and target_user.department_id != current_user.department_id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Department Heads can only access payroll packets and DTR records for employees within their assigned department.",
            )
    else:
        target_user = current_user

    # Determine date range
    days_in_month = calendar.monthrange(target_year, target_month)[1]
    if cutoff == "1st_half":
        start_day, end_day = 1, 15
        cutoff_label = f"{datetime.date(target_year, target_month, 1).strftime('%B')} 01–15, {target_year} (1st Quincena)"
    else:
        start_day, end_day = 16, days_in_month
        cutoff_label = f"{datetime.date(target_year, target_month, 1).strftime('%B')} 16–{days_in_month}, {target_year} (2nd Quincena)"

    start_date = datetime.date(target_year, target_month, start_day)
    end_date = datetime.date(target_year, target_month, end_day)

    shift = get_user_shift_schedule(target_user, db)

    # Pre-fetch attendance logs for target range
    att_logs = (
        db.query(models.AttendanceLog)
        .filter(
            models.AttendanceLog.user_id == target_user.id,
            models.AttendanceLog.log_date >= start_date,
            models.AttendanceLog.log_date <= end_date,
        )
        .all()
    )
    att_map = {log.log_date: log for log in att_logs}

    # Pre-fetch DARs for target range (grouping all DARs per date)
    dar_logs = (
        db.query(models.DailyAccomplishmentReport)
        .filter(
            models.DailyAccomplishmentReport.user_id == target_user.id,
            models.DailyAccomplishmentReport.log_date >= start_date,
            models.DailyAccomplishmentReport.log_date <= end_date,
        )
        .all()
    )
    dar_map = {}
    for d in dar_logs:
        if d.log_date not in dar_map:
            dar_map[d.log_date] = []
        dar_map[d.log_date].append(d)

    # Pre-fetch approved leaves
    leaves = (
        db.query(models.LeaveRequest)
        .filter(
            models.LeaveRequest.user_id == target_user.id,
            models.LeaveRequest.status == "APPROVED",
            models.LeaveRequest.start_date <= end_date,
            models.LeaveRequest.end_date >= start_date,
        )
        .all()
    )

    # Pre-fetch institutional holidays and executive work suspensions
    holidays = (
        db.query(models.InstitutionalHoliday)
        .filter(
            models.InstitutionalHoliday.holiday_date >= start_date,
            models.InstitutionalHoliday.holiday_date <= end_date,
        )
        .all()
    )
    holiday_map = {h.holiday_date: h for h in holidays}

    daily_records = []
    total_working_days = 0
    days_present = 0
    days_on_time = 0
    days_late = 0
    total_late_minutes = 0
    total_undertime_minutes = 0
    total_overtime_hours = 0.0
    approved_leave_days = 0
    total_accomplishment_tasks = 0

    curr_date = start_date
    today = pht_now.date()
    account_created_date = None
    if target_user.created_at:
        account_created_pht = target_user.created_at + datetime.timedelta(hours=8)
        account_created_date = account_created_pht.date()
    contract_start = target_user.contract_start_date

    while curr_date <= end_date:
        weekday = curr_date.weekday()
        is_weekend = weekday in (5, 6)
        is_sat = (weekday == 5)
        is_future = curr_date > today

        att = att_map.get(curr_date)
        day_dars = dar_map.get(curr_date, [])
        all_day_tasks = []
        for d in day_dars:
            if d.tasks:
                all_day_tasks.extend(d.tasks)
        has_dar = len(day_dars) > 0
        day_reqs = [l for l in leaves if l.start_date <= curr_date <= l.end_date]
        leave = next(
            (r for r in day_reqs if is_leave_or_ob_kind(resolve_request_kind(r.leave_type, getattr(r, "request_kind", None)))),
            None,
        )
        makeup_req = next(
            (r for r in day_reqs if resolve_request_kind(r.leave_type, getattr(r, "request_kind", None)) == "MAKEUP_DUTY"),
            None,
        )

        # Date is outside contract coverage if prior to account creation/contract start, after contract end, or while contract is pending HR assignment
        is_outside_contract = False
        if not att and not leave and not makeup_req:
            if account_created_date and curr_date < account_created_date:
                is_outside_contract = True
            if target_user.role == "COS Employee":
                if contract_start is None or target_user.contract_end_date is None:
                    is_outside_contract = True
                elif curr_date < contract_start or curr_date > target_user.contract_end_date:
                    is_outside_contract = True
            elif contract_start and curr_date < contract_start:
                is_outside_contract = True

        day_holiday = holiday_map.get(curr_date)
        is_holiday_suspended = bool(day_holiday and day_holiday.is_work_suspended)

        # CSC/SUC Rule: Official holidays and executive suspensions do not count as required working days for absent deductions
        if not is_weekend and not is_outside_contract and not is_holiday_suspended:
            total_working_days += 1

        time_in_str = att.time_in.strftime("%I:%M %p") if (att and att.time_in) else "—"
        time_out_str = att.time_out.strftime("%I:%M %p") if (att and att.time_out) else "—"
        dtr_cred_str, dtr_early_flag, dtr_early_mins = resolve_normalized_time_in(
            att.time_in if att else None, shift, is_overtime=bool(att and (att.is_overtime or is_weekend or is_holiday_suspended))
        )

        discrepancy = None
        if leave:
            l_kind = resolve_request_kind(leave.leave_type, getattr(leave, "request_kind", None))
            if l_kind == "USE_BANKED_HOURS":
                hrs = float(leave.hours or 8.0)
                day_status = f"Banked Hours Offset ({hrs:g}h)"
            else:
                day_status = f"Approved {leave.leave_type}"
            approved_leave_days += 1
            badge_type = "leave"
        elif att and att.time_in:
            days_present += 1
            if is_holiday_suspended:
                day_status = f"Holiday Make-Up Duty: {day_holiday.name}" if makeup_req else f"Holiday Duty: {day_holiday.name}"
                total_overtime_hours += (att.overtime_hours or 0.0)
                badge_type = "holiday_duty"
            elif att.is_overtime or is_weekend or getattr(att, "duty_mode", None) in ("OVERTIME", "WEEKEND_HOLIDAY"):
                d_mode = getattr(att, "duty_mode", None)
                day_status = "Weekend / Holiday Duty" if d_mode == "WEEKEND_HOLIDAY" else "Overtime Duty"
                total_overtime_hours += (att.overtime_hours or 0.0)
                badge_type = "overtime"
            elif att.status == "LATE":
                day_status = f"Late ({att.minutes_late}m)"
                days_late += 1
                total_late_minutes += att.minutes_late
                badge_type = "late"
            else:
                day_status = "On Campus" if curr_date == today and att.presence_state == "on_campus" else "Present"
                days_on_time += 1
                badge_type = "on_time"

            if not has_dar and not is_weekend and not is_future and not is_holiday_suspended:
                discrepancy = "Campus presence logged without Daily Accomplishment Report."
        else:
            if is_holiday_suspended:
                day_status = f"Official Holiday: {day_holiday.name}"
                badge_type = "holiday"
            elif is_weekend:
                day_status = "Weekend Rest Day"
                badge_type = "weekend"
            elif is_outside_contract:
                day_status = "N/A"
                badge_type = "na"
            elif is_future:
                day_status = "N/A"
                badge_type = "na"
            elif curr_date == today:
                day_status = "Pending Punch"
                badge_type = "pending"
            else:
                day_status = "Absent"
                badge_type = "absent"
                if has_dar:
                    discrepancy = "Accomplishment reported on a day with no verified campus punch."

        task_list = all_day_tasks
        total_accomplishment_tasks += len(task_list)

        daily_records.append({
            "date": curr_date.strftime("%Y-%m-%d"),
            "display_date": curr_date.strftime("%b %d (%a)"),
            "day_of_week": curr_date.strftime("%A"),
            "is_weekend": is_weekend,
            "is_future": is_future,
            "is_holiday": bool(day_holiday),
            "holiday_name": day_holiday.name if day_holiday else None,
            "holiday_type": day_holiday.holiday_type if day_holiday else None,
            "is_work_suspended": is_holiday_suspended,
            "shift_type": shift["shift_type"],
            "time_in": time_in_str,
            "credited_time_in": dtr_cred_str or "—",
            "is_early": dtr_early_flag,
            "early_minutes": dtr_early_mins,
            "time_out": time_out_str,
            "status": day_status,
            "badge_type": badge_type,
            "minutes_late": att.minutes_late if att else 0,
            "undertime_minutes": att.undertime_minutes if att else 0,
            "overtime_hours": att.overtime_hours if att else 0.0,
            "geofence_verified": att.is_geofence_verified if att else False,
            "geofence_site": att.geofence_site_name if att else "—",
            "in_latitude": att.in_latitude if (att and att.in_latitude is not None) else None,
            "in_longitude": att.in_longitude if (att and att.in_longitude is not None) else None,
            "out_latitude": att.out_latitude if (att and att.out_latitude is not None) else None,
            "out_longitude": att.out_longitude if (att and att.out_longitude is not None) else None,
            "dar_submitted": has_dar,
            "dar_tasks": task_list,
            "dar_tasks_count": len(task_list),
            "duty_mode": getattr(att, "duty_mode", None) if att else None,
            "after_hours_reason": getattr(att, "after_hours_reason", None) if att else None,
            "evidence_photo_url": getattr(att, "evidence_photo_url", None) if att else None,
            "evidence_submitted_at": (
                att.evidence_submitted_at.strftime("%I:%M %p")
                if (att and getattr(att, "evidence_submitted_at", None))
                else None
            ),
            "discrepancy_flag": discrepancy,
        })

        curr_date += datetime.timedelta(days=1)

    attendance_rate = (
        round(((days_present + approved_leave_days) / max(1, total_working_days)) * 100.0, 1)
        if total_working_days > 0
        else 100.0
    )

    return {
        "cutoff_label": cutoff_label,
        "cutoff_code": cutoff,
        "year": target_year,
        "month": target_month,
        "employee": {
            "id": target_user.id,
            "name": target_user.full_name,
            "employee_id": target_user.employee_id_number or f"D0105{target_user.id}",
            "job_title": target_user.job_title or "COS Staff",
            "department": target_user.department.name if target_user.department else "Unassigned",
            "shift_type": shift["shift_type"],
            "official_time": shift["official_time"],
        },
        "summary": {
            "total_working_days": total_working_days,
            "days_present": days_present,
            "days_on_time": days_on_time,
            "days_late": days_late,
            "total_late_minutes": total_late_minutes,
            "total_undertime_minutes": total_undertime_minutes,
            "total_overtime_hours": round(total_overtime_hours, 2),
            "approved_leave_days": approved_leave_days,
            "total_accomplishment_tasks": total_accomplishment_tasks,
            "attendance_rate_pct": min(100.0, attendance_rate),
        },
        "records": daily_records,
    }


@router.get("/employee/{employee_id}/stats")
def get_employee_attendance_stats(
    employee_id: int,
    db: Session = Depends(get_db),
    current_user: models.UserAccount = Depends(get_current_user),
):
    """
    Returns attendance punctuality, tardiness, leaves, and DAR statistics for an employee,
    used during supervisory performance evaluation and AI performance summarization.
    """
    if current_user.role == "COS Employee" and current_user.id != employee_id:
        raise HTTPException(status_code=403, detail="Forbidden")

    emp = db.query(models.UserAccount).filter(models.UserAccount.id == employee_id).first()
    if not emp:
        raise HTTPException(status_code=404, detail="Employee not found")

    logs = (
        db.query(models.AttendanceLog)
        .filter(models.AttendanceLog.user_id == employee_id)
        .order_by(models.AttendanceLog.log_date.asc())
        .all()
    )

    total_days = len(logs)
    on_time = sum(1 for l in logs if l.status in ["ON_TIME", "OVERTIME", "Present", "UNDERTIME"])
    late = sum(1 for l in logs if l.status in ["LATE", "Late"])
    punctuality_rate = round((on_time / total_days * 100), 1) if total_days > 0 else 100.0
    campus_presence_rate = round((len([l for l in logs if l.time_in]) / total_days * 100), 1) if total_days > 0 else 100.0

    approved_leaves = (
        db.query(models.LeaveRequest)
        .filter(
            models.LeaveRequest.user_id == employee_id,
            models.LeaveRequest.status.in_(["APPROVED", "Approved"]),
        )
        .all()
    )
    sick_leave_days = 0
    vacation_leave_days = 0
    emergency_leave_days = 0
    ob_days = 0
    for r in approved_leaves:
        kind = resolve_request_kind(r.leave_type, getattr(r, "request_kind", None))
        d_cnt = int(r.days_count or 1)
        if kind == "OFFICIAL_BUSINESS":
            ob_days += d_cnt
        elif kind == "SICK_LEAVE":
            sick_leave_days += d_cnt
        elif kind == "VACATION_LEAVE":
            vacation_leave_days += d_cnt
        elif kind == "EMERGENCY_LEAVE":
            emergency_leave_days += d_cnt
    total_approved_leaves = sum(
        int(l.days_count or 1)
        for l in approved_leaves
        if resolve_request_kind(l.leave_type, getattr(l, "request_kind", None)) != "MAKEUP_DUTY"
    )
    excused_leave_days = max(0, total_approved_leaves - ob_days)

    dar_tasks = (
        db.query(models.DailyAccomplishmentReport)
        .filter(models.DailyAccomplishmentReport.user_id == employee_id)
        .count()
    )

    rating_suggestion = (
        "5 - Outstanding (95%-100% campus presence & on-time arrival)"
        if punctuality_rate >= 95
        else "4 - Very Satisfactory (85%-94% campus presence & on-time arrival)"
        if punctuality_rate >= 85
        else "3 - Satisfactory (75%-84% campus presence & on-time arrival)"
        if punctuality_rate >= 75
        else "2 - Needs Coaching (Frequent Late Campus Arrivals)"
    )

    ai_bullet = (
        f"Recorded {campus_presence_rate}% verified campus presence and a {punctuality_rate}% on-time arrival rate "
        f"across {total_days} monitored day(s), with {late} late arrival(s), {excused_leave_days} supervisor-verified Leave day(s), "
        f"{ob_days} Official Business day(s), and {dar_tasks} DAR submission(s)."
        if total_days > 0
        else f"Completed {dar_tasks} DAR submission(s) with {excused_leave_days} verified Leave day(s) and {ob_days} Official Business day(s)."
    )

    return {
        "employee_id": employee_id,
        "employee_name": emp.full_name,
        "total_days_logged": total_days,
        "on_time_days": on_time,
        "late_days": late,
        "punctuality_rate": punctuality_rate,
        "campus_presence_rate": campus_presence_rate,
        "after_grace_arrival_rate": punctuality_rate,
        "approved_leave_days": excused_leave_days,
        "sick_leave_days": sick_leave_days,
        "vacation_leave_days": vacation_leave_days,
        "emergency_leave_days": emergency_leave_days,
        "ob_days": ob_days,
        "total_approved_leaves": total_approved_leaves,
        "total_dar_tasks": dar_tasks,
        "attendance_rating_suggestion": rating_suggestion,
        "ai_attendance_summary": ai_bullet,
    }


# ---------------------------------------------------------------------------
# COS Time, Make-Up Duty, Banked Hours & Official Business Endpoints
# ---------------------------------------------------------------------------
@router.get("/makeup-balance")
def get_my_makeup_balance(
    employee_id: Optional[int] = None,
    month: Optional[int] = None,
    year: Optional[int] = None,
    db: Session = Depends(get_db),
    current_user: models.UserAccount = Depends(get_current_user),
):
    """Returns live Make-Up Duty banked hours ledger and CSC-DBM JC No. 2 caps (40h/mo, 120h cap)."""
    target_id = employee_id or current_user.id
    if target_id != current_user.id and current_user.role not in ["Department Head", "HR Personnel"]:
        raise HTTPException(status_code=403, detail="Access denied.")
    return compute_makeup_balance(target_id, db, target_month=month, target_year=year)


@router.post("/leaves/apply")
def apply_for_leave(
    payload: LeaveApplyRequest,
    db: Session = Depends(get_db),
    current_user: models.UserAccount = Depends(get_current_user),
):
    """
    Submits a COS Leave or Official Business (OB) request (Sick Leave, Vacation Leave,
    Emergency Leave, or Official Business (OB)) as a supervisor-verified companion record
    to government biometrics. Supports retroactive filing up to 30 days back for missed dates.
    """
    if current_user.role != "COS Employee":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Leave and Official Business requests are designated exclusively for Contract of Service (COS) personnel.",
        )

    req_kind = VALID_COS_CATEGORIES.get(payload.leave_type)
    if not req_kind:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid leave category. Choose Sick Leave, Vacation Leave, Emergency Leave, or Official Business (OB).",
        )

    reason_text = (payload.reason or "").strip()
    if not reason_text:
        raise HTTPException(status_code=400, detail="Leave / Official Business reason is required.")

    try:
        start_d = datetime.date.fromisoformat(payload.start_date)
        end_d = datetime.date.fromisoformat(payload.end_date) if payload.end_date else start_d
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid date format. Use YYYY-MM-DD.")

    if end_d < start_d:
        raise HTTPException(status_code=400, detail="End date cannot be earlier than start date.")

    pht_today = get_pht_now().date()
    if start_d < (pht_today - datetime.timedelta(days=30)):
        raise HTTPException(
            status_code=400,
            detail="Retroactive leave filing is limited to dates within the past 30 days.",
        )

    # Enforce active contract gate for requested dates
    start_gate = resolve_cos_contract_gate(current_user, start_d)
    if not start_gate["is_active_contract"]:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=start_gate["reason"])
    end_gate = resolve_cos_contract_gate(current_user, end_d)
    if not end_gate["is_active_contract"]:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=end_gate["reason"])

    workdays = get_working_days_in_range(start_d, end_d, db)
    days_cnt = len(workdays) if workdays else ((end_d - start_d).days + 1)
    req_hours: Optional[float] = None
    req_multiplier: Optional[float] = None

    leave_entry = models.LeaveRequest(
        user_id=current_user.id,
        department_id=current_user.department_id,
        leave_type=payload.leave_type,
        request_kind=req_kind,
        start_date=start_d,
        end_date=end_d,
        days_count=days_cnt,
        hours=req_hours,
        multiplier=req_multiplier,
        credited_hours=0.0,
        reason=reason_text,
        attachment_url=payload.attachment_url,
        status="PENDING_DEPT_HEAD",
    )
    db.add(leave_entry)
    db.commit()
    db.refresh(leave_entry)

    # Notify Department Head (primary or overseeing assignment) (LOG-08)
    if current_user.department_id:
        dept_heads = (
            db.query(models.UserAccount)
            .filter(
                models.UserAccount.department_id == current_user.department_id,
                models.UserAccount.role == "Department Head",
                models.UserAccount.is_active == True,
                models.UserAccount.is_archived == False,
            )
            .all()
        )
        overseeing_assignments = (
            db.query(models.UserDepartmentAssignment)
            .filter(
                models.UserDepartmentAssignment.department_id == current_user.department_id,
                models.UserDepartmentAssignment.assignment_type == "overseeing",
            )
            .all()
        )
        overseeing_ids = {a.user_id for a in overseeing_assignments}
        if overseeing_ids:
            overseeing_heads = (
                db.query(models.UserAccount)
                .filter(
                    models.UserAccount.id.in_(overseeing_ids),
                    models.UserAccount.role == "Department Head",
                    models.UserAccount.is_active == True,
                    models.UserAccount.is_archived == False,
                )
                .all()
            )
            all_dept_heads = list({dh.id: dh for dh in dept_heads + overseeing_heads}.values())
        else:
            all_dept_heads = dept_heads

        req_label = format_request_label(req_kind, payload.leave_type)
        scope_info = f" ({days_cnt} day(s))"
        for dh in all_dept_heads:
            notif = models.Notification(
                user_id=dh.id,
                target_role=None,
                title=f"{req_label}: {current_user.full_name}",
                message=f"{current_user.full_name} submitted a {payload.leave_type} request for {start_d}{scope_info}. Details: {reason_text[:80]}",
                category="leave_request",
                is_read=False,
                action_view="department_leaves",
                created_at=datetime.datetime.utcnow(),
            )
            db.add(notif)
        db.commit()

    action_label = f"{req_kind}_FILED"
    log_audit(
        db=db,
        action=action_label,
        target_scope=f"{payload.leave_type} ({req_hours:g}h)" if req_hours else f"{payload.leave_type} ({days_cnt} day(s))",
        operation_details=f"{current_user.full_name} submitted {payload.leave_type} for {start_d} to {end_d}.",
        user=current_user,
    )

    return {
        "status": "success",
        "message": f"{payload.leave_type} request submitted successfully. Awaiting Department Head review.",
        "leave_id": leave_entry.id,
    }


def _format_pht(dt: Optional[datetime.datetime], fmt: str = "%b %d, %Y %I:%M %p") -> Optional[str]:
    """Formats a UTC timestamp to Philippine Standard Time (PHT, UTC+8)."""
    if not dt:
        return None
    return (dt + datetime.timedelta(hours=8)).strftime(fmt)


def _parse_reason_and_hours(raw_reason: Optional[str], db_hours: Optional[float] = None) -> Tuple[str, Optional[float]]:
    """
    Strips legacy bracketed prefix like '[5.0 hr(s) Overtime]' or '[Weekend OT · 4.0 hr(s)]'
    from the reason string and resolves the overtime hours.
    """
    if not raw_reason:
        return "", db_hours
    hours = db_hours
    match = re.search(r"\[(?:Weekend OT · )?([0-9.]+)\s*hr\(s\)[^\]]*\]", raw_reason)
    if match:
        if hours is None:
            try:
                hours = float(match.group(1))
            except ValueError:
                pass
        clean_reason = re.sub(r"\[(?:Weekend OT · )?[0-9.]+\s*hr\(s\)[^\]]*\]\s*", "", raw_reason).strip()
        return clean_reason, hours
    return raw_reason.strip(), hours


@router.get("/leaves/my-requests")
def get_my_leave_requests(
    db: Session = Depends(get_db),
    current_user: models.UserAccount = Depends(get_current_user),
):
    """Returns all leave applications filed by the current logged-in employee."""
    leaves = (
        db.query(models.LeaveRequest)
        .filter(models.LeaveRequest.user_id == current_user.id)
        .order_by(desc(models.LeaveRequest.created_at))
        .all()
    )
    res = []
    for l in leaves:
        clean_reason, ot_hours = _parse_reason_and_hours(l.reason, getattr(l, "hours", None))
        kind = resolve_request_kind(l.leave_type, getattr(l, "request_kind", None))
        res.append({
            "id": l.id,
            "leave_type": l.leave_type,
            "request_kind": kind,
            "start_date": str(l.start_date),
            "end_date": str(l.end_date),
            "days_count": l.days_count,
            "hours": ot_hours,
            "multiplier": getattr(l, "multiplier", None),
            "credited_hours": float(getattr(l, "credited_hours", 0.0) or 0.0),
            "credited_at": _format_pht(getattr(l, "credited_at", None), "%b %d, %Y %I:%M %p"),
            "reason": clean_reason,
            "status": l.status,
            "review_notes": l.review_notes,
            "reviewed_at": _format_pht(l.reviewed_at, "%b %d, %Y"),
            "created_at": _format_pht(l.created_at, "%b %d, %Y"),
        })
    return res


@router.get("/leaves/department-queue")
def get_department_leave_queue(
    department_id: Optional[int] = None,
    db: Session = Depends(get_db),
    current_user: models.UserAccount = Depends(get_current_user),
):
    """Returns pending and reviewed requests for Department Heads across overseen departments."""
    if current_user.role not in ["Department Head", "HR Personnel"]:
        raise HTTPException(status_code=403, detail="Access denied.")

    overseeing_ids = get_overseeing_department_ids(current_user, db)
    query = db.query(models.LeaveRequest)
    if current_user.role == "Department Head":
        if department_id:
            if department_id not in overseeing_ids:
                raise HTTPException(status_code=403, detail="Cannot access department outside supervisory scope.")
            query = query.filter(models.LeaveRequest.department_id == department_id)
        else:
            query = query.filter(models.LeaveRequest.department_id.in_(overseeing_ids))
    elif department_id:
        query = query.filter(models.LeaveRequest.department_id == department_id)

    leaves = query.order_by(desc(models.LeaveRequest.created_at)).all()

    bal_cache = {}
    res = []
    for l in leaves:
        clean_reason, ot_hours = _parse_reason_and_hours(l.reason, getattr(l, "hours", None))
        kind = resolve_request_kind(l.leave_type, getattr(l, "request_kind", None))
        if l.user_id not in bal_cache:
            bal_cache[l.user_id] = compute_makeup_balance(l.user_id, db)
        res.append({
            "id": l.id,
            "employee_id": l.user_id,
            "employee_name": l.user.full_name if l.user else "Unknown Employee",
            "employee_id_number": l.user.employee_id_number if l.user else "—",
            "department": l.department.name if l.department else "Unassigned",
            "leave_type": l.leave_type,
            "request_kind": kind,
            "start_date": str(l.start_date),
            "end_date": str(l.end_date),
            "days_count": l.days_count,
            "hours": ot_hours,
            "multiplier": getattr(l, "multiplier", None),
            "credited_hours": float(getattr(l, "credited_hours", 0.0) or 0.0),
            "credited_at": _format_pht(getattr(l, "credited_at", None), "%b %d, %Y %I:%M %p"),
            "employee_available_balance": bal_cache[l.user_id]["approved_available_hours"],
            "reason": clean_reason,
            "status": l.status,
            "review_notes": l.review_notes,
            "reviewed_by": l.reviewer.full_name if l.reviewer else None,
            "created_at": _format_pht(l.created_at, "%b %d, %Y %I:%M %p"),
        })
    return res


@router.put("/leaves/{leave_id}/review")
def review_leave_request(
    leave_id: int,
    payload: LeaveReviewRequest,
    db: Session = Depends(get_db),
    current_user: models.UserAccount = Depends(get_current_user),
):
    """Allows Department Head (or HR) to approve or reject a subordinate's leave request."""
    if current_user.role not in ["Department Head", "HR Personnel"]:
        raise HTTPException(status_code=403, detail="Access restricted to supervisors and HR.")

    leave = db.query(models.LeaveRequest).filter(models.LeaveRequest.id == leave_id).first()
    if not leave:
        raise HTTPException(status_code=404, detail="Leave request not found.")

    # SEC-07: Department Head scoping check on leave review across overseen departments
    if current_user.role == "Department Head":
        overseeing_ids = get_overseeing_department_ids(current_user, db)
        leave_emp = db.query(models.UserAccount).filter(models.UserAccount.id == leave.user_id).first()
        if not leave_emp or leave_emp.department_id not in overseeing_ids:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Department Heads can only review leave requests for employees within their assigned departments.",
            )

    if payload.action not in ["APPROVE", "REJECT"]:
        raise HTTPException(status_code=400, detail="Action must be APPROVE or REJECT.")

    req_kind = resolve_request_kind(leave.leave_type, getattr(leave, "request_kind", None))
    new_status = "APPROVED" if payload.action == "APPROVE" else "REJECTED"

    leave.status = new_status
    leave.reviewed_by_id = current_user.id
    leave.review_notes = payload.review_notes
    leave.reviewed_at = datetime.datetime.utcnow()
    db.commit()

    # Notify employee
    req_label = format_request_label(req_kind, leave.leave_type)
    status_label = "Approved" if new_status == "APPROVED" else "Disapproved"
    date_span = f"{leave.start_date}" if leave.start_date == leave.end_date else f"{leave.start_date} to {leave.end_date}"
    notif = models.Notification(
        user_id=leave.user_id,
        target_role=None,
        title=f"{req_label} {status_label}",
        message=f"Your {leave.leave_type} request ({date_span}) was {status_label.lower()} by {current_user.full_name}. Notes: {payload.review_notes or 'None'}",
        category="leave_status",
        is_read=False,
        action_view="leave_filing",
        created_at=datetime.datetime.utcnow(),
    )
    db.add(notif)
    db.commit()

    log_audit(
        db=db,
        action=f"{req_kind}_{new_status}",
        target_scope=f"{leave.user.full_name if leave.user else 'Employee'} ({leave.leave_type})",
        operation_details=f"Decision: {new_status} by {current_user.full_name}. Notes: {payload.review_notes}",
        user=current_user,
    )

    return {
        "status": "success",
        "message": f"{req_label} #{leave_id} has been {status_label.lower()}.",
        "new_status": new_status,
    }


# ---------------------------------------------------------------------------
# Institutional Holidays & Executive Work Suspensions Management
# ---------------------------------------------------------------------------
@router.get("/holidays")
def get_institutional_holidays(
    year: Optional[int] = None,
    month: Optional[int] = None,
    date: Optional[str] = None,
    db: Session = Depends(get_db),
    current_user: models.UserAccount = Depends(get_current_user),
):
    """
    Returns the calendar of official Philippine national, regional,
    and EVSU institutional holidays and executive work suspensions.
    """
    query = db.query(models.InstitutionalHoliday)
    if date:
        target_d = datetime.date.fromisoformat(date)
        holiday = query.filter(models.InstitutionalHoliday.holiday_date == target_d).first()
        return {
            "date": date,
            "is_holiday": bool(holiday),
            "holiday": {
                "id": holiday.id,
                "name": holiday.name,
                "holiday_date": str(holiday.holiday_date),
                "holiday_type": holiday.holiday_type,
                "description": holiday.description,
                "is_work_suspended": holiday.is_work_suspended,
            } if holiday else None,
        }

    if year:
        if month:
            num_days = calendar.monthrange(year, month)[1]
            s_date = datetime.date(year, month, 1)
            e_date = datetime.date(year, month, num_days)
            query = query.filter(models.InstitutionalHoliday.holiday_date >= s_date, models.InstitutionalHoliday.holiday_date <= e_date)
        else:
            s_date = datetime.date(year, 1, 1)
            e_date = datetime.date(year, 12, 31)
            query = query.filter(models.InstitutionalHoliday.holiday_date >= s_date, models.InstitutionalHoliday.holiday_date <= e_date)

    holidays = query.order_by(models.InstitutionalHoliday.holiday_date.asc()).all()
    return [
        {
            "id": h.id,
            "name": h.name,
            "holiday_date": str(h.holiday_date),
            "holiday_type": h.holiday_type,
            "description": h.description,
            "is_work_suspended": h.is_work_suspended,
            "created_at": h.created_at.isoformat() if h.created_at else None,
        }
        for h in holidays
    ]


@router.post("/holidays")
def create_institutional_holiday(
    payload: HolidayCreateRequest,
    db: Session = Depends(get_db),
    current_user: models.UserAccount = Depends(get_current_user),
):
    """
    Declares an institutional holiday or executive work suspension (e.g. Typhoon/Weather emergency).
    Restricted to HR Personnel and Super Admin.
    """
    if current_user.role not in ["HR Personnel", "Super Admin"]:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access restricted to HR Personnel and Super Administrators.",
        )

    try:
        parsed_date = datetime.date.fromisoformat(payload.holiday_date)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid holiday_date format. Must be YYYY-MM-DD.")

    existing = (
        db.query(models.InstitutionalHoliday)
        .filter(models.InstitutionalHoliday.holiday_date == parsed_date)
        .first()
    )
    if existing:
        existing.name = payload.name
        existing.holiday_type = payload.holiday_type or "REGULAR"
        existing.description = payload.description
        existing.is_work_suspended = payload.is_work_suspended if payload.is_work_suspended is not None else True
        db.commit()
        db.refresh(existing)
        holiday_obj = existing
        action_name = "UPDATED"
    else:
        holiday_obj = models.InstitutionalHoliday(
            name=payload.name,
            holiday_date=parsed_date,
            holiday_type=payload.holiday_type or "REGULAR",
            description=payload.description,
            is_work_suspended=payload.is_work_suspended if payload.is_work_suspended is not None else True,
            created_by_id=current_user.id,
        )
        db.add(holiday_obj)
        db.commit()
        db.refresh(holiday_obj)
        action_name = "CREATED"

    log_audit(
        db=db,
        action=f"INSTITUTIONAL_HOLIDAY_{action_name}",
        target_scope=f"{holiday_obj.name} ({holiday_obj.holiday_date})",
        operation_details=f"Type: {holiday_obj.holiday_type}, Work Suspended: {holiday_obj.is_work_suspended}. Declared by {current_user.full_name}.",
        user=current_user,
    )

    return {
        "status": "success",
        "message": f"Institutional holiday '{holiday_obj.name}' successfully {action_name.lower()}.",
        "holiday": {
            "id": holiday_obj.id,
            "name": holiday_obj.name,
            "holiday_date": str(holiday_obj.holiday_date),
            "holiday_type": holiday_obj.holiday_type,
            "description": holiday_obj.description,
            "is_work_suspended": holiday_obj.is_work_suspended,
        },
    }


@router.delete("/holidays/{holiday_id}")
def delete_institutional_holiday(
    holiday_id: int,
    db: Session = Depends(get_db),
    current_user: models.UserAccount = Depends(get_current_user),
):
    """
    Revokes or removes an institutional holiday or declared suspension.
    Restricted to HR Personnel and Super Admin.
    """
    if current_user.role not in ["HR Personnel", "Super Admin"]:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access restricted to HR Personnel and Super Administrators.",
        )

    holiday = db.query(models.InstitutionalHoliday).filter(models.InstitutionalHoliday.id == holiday_id).first()
    if not holiday:
        raise HTTPException(status_code=404, detail="Institutional holiday record not found.")

    h_name = holiday.name
    h_date = str(holiday.holiday_date)
    db.delete(holiday)
    db.commit()

    log_audit(
        db=db,
        action="INSTITUTIONAL_HOLIDAY_DELETED",
        target_scope=f"{h_name} ({h_date})",
        operation_details=f"Revoked by {current_user.full_name}.",
        user=current_user,
    )

    return {
        "status": "success",
        "message": f"Institutional holiday '{h_name}' on {h_date} revoked successfully.",
    }
