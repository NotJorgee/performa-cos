"""
scheduler.py — Autonomous Background Scheduler & Milestone Automation for PerformaCOS.
Evaluates Contract of Service 30-day and 14-day renewal intent windows based on contract_end_date,
generating in-app notifications and dispatching official SMTP emails.
"""
import asyncio
import datetime
from typing import Optional, Dict, Any
from sqlalchemy.orm import Session

from .database import SessionLocal
from . import models
from .email_service import send_contract_window_alert_email
from .routers.audit import log_audit


def evaluate_contract_deadlines(db: Session) -> Dict[str, Any]:
    """
    Scans all active COS Employee accounts and evaluates contract expiration milestones.
    Dispatches in-app notifications and SMTP emails for the 30-day and 14-day renewal windows.
    Guarantees idempotency (no duplicate spam per cycle).
    """
    today = datetime.date.today()
    now = datetime.datetime.utcnow()

    # Scan active, non-archived COS Employees with valid contract_end_date
    employees = (
        db.query(models.UserAccount)
        .filter(
            models.UserAccount.role == "COS Employee",
            models.UserAccount.is_archived == False,
            models.UserAccount.is_active == True,
            models.UserAccount.contract_end_date.isnot(None),
        )
        .all()
    )

    total_evaluated = len(employees)
    alerts_dispatched = 0
    alert_details = []

    for emp in employees:
        try:
            days_remaining = (emp.contract_end_date - today).days

            # Skip if contract already expired or more than 30 days away
            if days_remaining < 0 or days_remaining > 30:
                continue

            # Check if employee has already submitted their renewal intent
            has_submitted_intent = (
                db.query(models.RenewalApplication)
                .filter(
                    models.RenewalApplication.employee_id == emp.id,
                    models.RenewalApplication.status.in_(["Submitted", "Approved", "In Progress", "Pending HRMO"]),
                )
                .first()
            )
            if has_submitted_intent:
                continue

            # Check user notification preference
            prefs = (
                db.query(models.NotificationPreference)
                .filter(models.NotificationPreference.user_id == emp.id)
                .first()
            )
            if prefs and prefs.contract_notices is False:
                continue

            # 1. 30-Day Window Reminder (between 25 and 30 days)
            if 25 <= days_remaining <= 30:
                # Idempotency check: don't re-alert if notified in the last 15 days
                already_notified = (
                    db.query(models.Notification)
                    .filter(
                        models.Notification.user_id == emp.id,
                        models.Notification.category == "contract_window_30",
                        models.Notification.created_at >= now - datetime.timedelta(days=15),
                    )
                    .first()
                )
                if not already_notified:
                    db.add(
                        models.Notification(
                            user_id=emp.id,
                            title="Contract Renewal Window Open (30 Days Remaining)",
                            message=f"Your Contract of Service concludes on {emp.contract_end_date} ({days_remaining} days remaining). Please log in to submit your renewal declaration.",
                            category="contract_window_30",
                            is_read=False,
                            action_view="contract_status",
                            created_at=now,
                        )
                    )
                    if emp.email:
                        send_contract_window_alert_email(
                            to=emp.email,
                            emp_name=emp.full_name,
                            days_left=days_remaining,
                            end_date=str(emp.contract_end_date),
                        )
                    alerts_dispatched += 1
                    alert_details.append({
                        "employee_id": emp.id,
                        "name": emp.full_name,
                        "type": "30_day_window",
                        "days_remaining": days_remaining,
                    })

            # 2. 14-Day Urgent Reminder (between 10 and 14 days)
            elif 10 <= days_remaining <= 14:
                # Idempotency check: don't re-alert if notified in the last 10 days
                already_notified_14 = (
                    db.query(models.Notification)
                    .filter(
                        models.Notification.user_id == emp.id,
                        models.Notification.category == "contract_window_14",
                        models.Notification.created_at >= now - datetime.timedelta(days=10),
                    )
                    .first()
                )
                if not already_notified_14:
                    db.add(
                        models.Notification(
                            user_id=emp.id,
                            title="Urgent: Contract Renewal Window Closing (14 Days Remaining)",
                            message=f"Urgent Notice: Only {days_remaining} days remain on your Contract of Service (ending {emp.contract_end_date}). Action is required to avoid contract expiration without renewal endorsement.",
                            category="contract_window_14",
                            is_read=False,
                            action_view="contract_status",
                            created_at=now,
                        )
                    )
                    if emp.email:
                        send_contract_window_alert_email(
                            to=emp.email,
                            emp_name=emp.full_name,
                            days_left=days_remaining,
                            end_date=str(emp.contract_end_date),
                        )
                    alerts_dispatched += 1
                    alert_details.append({
                        "employee_id": emp.id,
                        "name": emp.full_name,
                        "type": "14_day_urgent",
                        "days_remaining": days_remaining,
                    })

        except Exception as e:
            print(f"[Scheduler] Error evaluating employee #{emp.id} ({emp.full_name}): {e}")

    if alerts_dispatched > 0:
        db.commit()

    return {
        "status": "completed",
        "evaluated_at": now.isoformat(),
        "total_evaluated": total_evaluated,
        "alerts_dispatched": alerts_dispatched,
        "alert_details": alert_details,
    }


def finalize_daily_campus_presence(db: Session) -> dict:
    """
    Finalizes open AttendanceLog records after evening cutoff without requiring manual Clock Out.
    - Past dates (< today PHT): closed immediately using last_seen_at (or time_in).
    - Today PHT: closed after 6:15 PM PHT on normal weekdays, or 10:15 PM PHT if approved Make-Up Duty exists.
    Clears live coordinates on close (RA 10173 compliance) and credits approved Make-Up Duty hours.
    """
    from .routers.attendance import (
        get_pht_now,
        get_user_shift_schedule,
        resolve_request_kind,
        credit_makeup_duty_on_timeout,
    )

    pht_now = get_pht_now()
    today_date = pht_now.date()
    now_mins = pht_now.hour * 60 + pht_now.minute

    open_logs = (
        db.query(models.AttendanceLog)
        .filter(
            models.AttendanceLog.time_in.isnot(None),
            models.AttendanceLog.time_out.is_(None),
            models.AttendanceLog.log_date <= today_date,
        )
        .all()
    )

    finalized_count = 0
    for log in open_logs:
        user = db.query(models.UserAccount).filter(models.UserAccount.id == log.user_id).first()
        if not user:
            continue

        has_makeup = False
        reqs = (
            db.query(models.LeaveRequest)
            .filter(
                models.LeaveRequest.user_id == log.user_id,
                models.LeaveRequest.status == "APPROVED",
                models.LeaveRequest.start_date <= log.log_date,
                models.LeaveRequest.end_date >= log.log_date,
            )
            .all()
        )
        has_makeup = any(
            resolve_request_kind(r.leave_type, getattr(r, "request_kind", None)) == "MAKEUP_DUTY"
            for r in reqs
        )

        if log.log_date == today_date:
            cutoff_mins = (22 * 60 + 15) if has_makeup else (18 * 60 + 15)
            if now_mins < cutoff_mins:
                continue

        final_ts = log.last_seen_at or log.time_in
        shift = get_user_shift_schedule(user, db)
        log.time_out = final_ts
        log.presence_state = "off_campus"
        log.last_latitude = None
        log.last_longitude = None
        log.last_accuracy = None
        log.undertime_minutes = 0
        if log.is_overtime and log.time_in and final_ts:
            log.overtime_hours = max(0.0, round((final_ts - log.time_in).total_seconds() / 3600.0, 2))
        credit_makeup_duty_on_timeout(log, final_ts, shift, db)
        finalized_count += 1

    if finalized_count > 0:
        db.commit()

    return {"finalized_count": finalized_count, "checked_at_pht": pht_now.isoformat()}


async def start_deadline_scheduler():
    """
    Continuous background daemon running inside the FastAPI lifecycle.
    Wakes every 30 minutes to finalize evening campus presence logs and runs
    the contract deadline evaluation once per PHT calendar day.
    """
    print("[Scheduler Daemon] Automated Deadline & Campus Presence Daemon initialized.")
    last_deadline_pht_date = None
    while True:
        try:
            await asyncio.sleep(60)
            pht_today = (datetime.datetime.utcnow() + datetime.timedelta(hours=8)).date()
            with SessionLocal() as db:
                if last_deadline_pht_date != pht_today:
                    result = evaluate_contract_deadlines(db)
                    last_deadline_pht_date = pht_today
                    if result.get("alerts_dispatched", 0) > 0:
                        print(f"[Scheduler Daemon] Dispatched {result['alerts_dispatched']} deadline alerts.")
                pres_res = finalize_daily_campus_presence(db)
                if pres_res.get("finalized_count", 0) > 0:
                    print(f"[Scheduler Daemon] Finalized {pres_res['finalized_count']} daily presence logs.")
        except asyncio.CancelledError:
            print("[Scheduler Daemon] Background daemon shutting down.")
            break
        except Exception as err:
            print(f"[Scheduler Daemon] Error during cycle: {err}")

        # Sleep 30 minutes (1,800 seconds) for timely post-6:15 PM / 10:15 PM finalization
        await asyncio.sleep(1800)
