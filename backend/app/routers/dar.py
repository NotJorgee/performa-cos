"""
routers/dar.py — Daily Accomplishment Reports (DAR) & MAR aggregation for PerformaCOS.
"""
import math
import datetime
from typing import List, Optional
from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.orm import Session

from ..config import settings
from ..database import get_db
from .. import models, schemas
from ..auth import get_current_user
from ..department_helpers import get_overseeing_department_ids
from .attendance import resolve_cos_contract_gate

router = APIRouter(prefix="/api/dar", tags=["Daily Accomplishment Reports"])


def calculate_haversine_distance_meters(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Calculates distance in meters between two GPS coordinates."""
    R = 6371000  # Earth radius in meters
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    delta_phi = math.radians(lat2 - lat1)
    delta_lambda = math.radians(lon2 - lon1)
    a = (
        math.sin(delta_phi / 2) ** 2
        + math.cos(phi1) * math.cos(phi2) * math.sin(delta_lambda / 2) ** 2
    )
    c = 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a))
    return R * c


@router.post("", response_model=schemas.DailyReportOut, status_code=status.HTTP_201_CREATED)
def submit_dar(
    report: schemas.DailyReportCreate,
    db: Session = Depends(get_db),
    current_user: models.UserAccount = Depends(get_current_user),
):
    """
    Submits a Daily Accomplishment Report for the current PHT calendar date.
    Location- and hour-unrestricted (geofencing & geotagging removed), while enforcing
    active contract gating and strict same-day PHT date locking (until 11:59 PM PHT).
    """
    pht_now = datetime.datetime.utcnow() + datetime.timedelta(hours=8)
    today_date = pht_now.date()

    # 0. Active Contract Gate (Pending / Not Started / Expired)
    contract_gate = resolve_cos_contract_gate(current_user, today_date)
    if not contract_gate["is_active_contract"]:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=contract_gate["reason"],
        )

    # 1. Strict Server-Side PHT Date Locking (same calendar day only; no backdating or future logging)
    if report.log_date is not None and report.log_date != today_date:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=(
                f"Date locked: Daily Accomplishment Reports can only be submitted for today "
                f"({today_date.strftime('%B %d, %Y')} PHT). Past and future dates are locked."
            ),
        )

    # 2. Duplicate photo hash check (anti-replay)
    if report.photo_hash:
        existing = (
            db.query(models.DailyAccomplishmentReport)
            .filter(
                models.DailyAccomplishmentReport.user_id == current_user.id,
                models.DailyAccomplishmentReport.photo_hash == report.photo_hash,
            )
            .first()
        )
        if existing:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Duplicate photo evidence detected: This exact photo was already submitted for a previous accomplishment report. Please capture or choose a different photo for each task.",
            )

    # Normalize tasks structure:
    tasks_data = []
    if report.tasks and len(report.tasks) > 0:
        tasks_data = [t.model_dump() for t in report.tasks]
    elif report.job_description:
        tasks_data = [
            {
                "title": report.job_description,
                "workAccomplished": report.work_accomplished or "",
                "category": "General",
                "hours": 8.0,
                "quantity": report.quantity or "1 task",
                "requiresPhoto": bool(report.photo_evidence_url),
                "photos": [report.photo_evidence_url] if report.photo_evidence_url else [],
            }
        ]

    new_dar = models.DailyAccomplishmentReport(
        user_id=current_user.id,
        log_date=today_date,
        status="Submitted",
        is_geofence_verified=False,
        latitude=None,
        longitude=None,
        photo_hash=report.photo_hash,
        remarks=report.remarks,
        tasks=tasks_data,
    )
    db.add(new_dar)
    db.commit()
    db.refresh(new_dar)
    return new_dar


@router.get("", response_model=List[schemas.DailyReportOut])
def list_dars(
    user_id: Optional[int] = None,
    month: Optional[int] = None,
    year: Optional[int] = None,
    db: Session = Depends(get_db),
    current_user: models.UserAccount = Depends(get_current_user),
):
    """
    List DAR logs. Employees see only their own. Dept Head and HR can view subordinate logs.
    """
    target_user_id = user_id or current_user.id
    if current_user.role == "COS Employee" and target_user_id != current_user.id:
        raise HTTPException(status_code=403, detail="Cannot view another employee's DAR logs.")

    # Department Head scoping: verify target employee belongs to an overseen department (LOG-04)
    if current_user.role == "Department Head" and target_user_id != current_user.id:
        overseeing = get_overseeing_department_ids(current_user, db)
        target_emp = db.query(models.UserAccount).filter(models.UserAccount.id == target_user_id).first()
        if not target_emp or target_emp.department_id not in overseeing:
            raise HTTPException(
                status_code=403,
                detail="Department Heads can only view accomplishment reports for personnel within their assigned departments.",
            )

    query = db.query(models.DailyAccomplishmentReport).filter(
        models.DailyAccomplishmentReport.user_id == target_user_id
    )

    if year:
        query = query.filter(models.DailyAccomplishmentReport.log_date >= datetime.date(year, 1, 1))
        query = query.filter(models.DailyAccomplishmentReport.log_date <= datetime.date(year, 12, 31))
    if month and year:
        import calendar
        _, last_day = calendar.monthrange(year, month)
        query = query.filter(models.DailyAccomplishmentReport.log_date >= datetime.date(year, month, 1))
        query = query.filter(models.DailyAccomplishmentReport.log_date <= datetime.date(year, month, last_day))

    return query.order_by(models.DailyAccomplishmentReport.log_date.desc()).all()


@router.get("/monthly", response_model=List[schemas.MonthlyReportRecordOut])
def get_monthly_accomplishment_report(
    user_id: Optional[int] = None,
    month_name: Optional[str] = None,
    year: Optional[int] = None,
    cutoff: Optional[str] = Query("all", pattern="^(1st_half|2nd_half|full_month|all)$"),
    db: Session = Depends(get_db),
    current_user: models.UserAccount = Depends(get_current_user),
):
    """
    Returns aggregated DAR accomplishment records matching the exact format required by Accumulated DAR logs.
    Supports quincena cutoff filtering:
    - 1st_half: Days 1 to 15
    - 2nd_half: Days 16 to end of month
    - full_month / all: All days of target month/year
    """
    target_user_id = user_id or current_user.id
    if current_user.role == "COS Employee" and target_user_id != current_user.id:
        raise HTTPException(status_code=403, detail="Not authorized.")

    # Department Head scoping: verify target employee belongs to an overseen department (LOG-04)
    if current_user.role == "Department Head" and target_user_id != current_user.id:
        overseeing = get_overseeing_department_ids(current_user, db)
        target_emp = db.query(models.UserAccount).filter(models.UserAccount.id == target_user_id).first()
        if not target_emp or target_emp.department_id not in overseeing:
            raise HTTPException(
                status_code=403,
                detail="Department Heads can only view monthly accomplishment reports for personnel within their assigned departments.",
            )

    query = db.query(models.DailyAccomplishmentReport).filter(
        models.DailyAccomplishmentReport.user_id == target_user_id
    )

    if year:
        query = query.filter(models.DailyAccomplishmentReport.log_date >= datetime.date(year, 1, 1))
        query = query.filter(models.DailyAccomplishmentReport.log_date <= datetime.date(year, 12, 31))

    records = query.order_by(models.DailyAccomplishmentReport.log_date.desc()).all()

    mar_items: List[schemas.MonthlyReportRecordOut] = []
    month_names = [
        "January", "February", "March", "April", "May", "June",
        "July", "August", "September", "October", "November", "December"
    ]

    for r in records:
        rec_month = month_names[r.log_date.month - 1]
        rec_year = str(r.log_date.year)
        rec_day = r.log_date.day
        rec_cutoff = "1st_half" if rec_day <= 15 else "2nd_half"

        if month_name and month_name != "All Months" and rec_month.lower() != month_name.lower():
            continue

        if cutoff == "1st_half" and rec_day > 15:
            continue
        if cutoff == "2nd_half" and rec_day < 16:
            continue

        date_str = r.created_at.strftime("%b %d, %Y, %I:%M %p") if r.created_at else r.log_date.strftime("%b %d, %Y")
        log_date_str = r.log_date.strftime("%Y-%m-%d")
        tasks = r.tasks or []

        if tasks:
            for idx, t in enumerate(tasks):
                photo_url = None
                if t.get("photos") and len(t.get("photos")) > 0:
                    photo_url = t.get("photos")[0]
                elif t.get("photoEvidenceUrl"):
                    photo_url = t.get("photoEvidenceUrl")

                mar_items.append(
                    schemas.MonthlyReportRecordOut(
                        id=r.id * 100 + idx,
                        dateSubmitted=date_str,
                        month=rec_month,
                        year=rec_year,
                        logDate=log_date_str,
                        day=rec_day,
                        cutoff=rec_cutoff,
                        jobDescription=t.get("title") or t.get("jobDescription") or "Task Log",
                        workAccomplished=t.get("workAccomplished") or "",
                        quantity=t.get("quantity") or "1 unit",
                        remarks=r.remarks,
                        photoEvidenceUrl=photo_url,
                        campusSite="EVSU Ormoc Campus",
                        isGeofenceValid=r.is_geofence_verified,
                    )
                )
        else:
            mar_items.append(
                schemas.MonthlyReportRecordOut(
                    id=r.id,
                    dateSubmitted=date_str,
                    month=rec_month,
                    year=rec_year,
                    logDate=log_date_str,
                    day=rec_day,
                    cutoff=rec_cutoff,
                    jobDescription="Daily Log",
                    workAccomplished=r.remarks or "",
                    quantity="1 day",
                    remarks=r.remarks,
                    photoEvidenceUrl=None,
                    campusSite="EVSU Ormoc Campus",
                    isGeofenceValid=r.is_geofence_verified,
                )
            )

    return mar_items
