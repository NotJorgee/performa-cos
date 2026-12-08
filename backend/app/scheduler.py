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
    Scans all active COS Employee accounts and evaluates escalating contract expiration milestones:
    - 25–30 days remaining: 30-day window opened (once per 15 days)
    - 10–14 days remaining: 14-day urgent warning (once per 10 days)
    - 4–7 days remaining: 7-day critical reminder (every 2 days)
    - 0–3 days remaining: final daily countdown (every day + daily HR escalation notice)
    Guarantees idempotency (no duplicate spam within each cadence window).
    """
    now = datetime.datetime.utcnow()
    today = (now + datetime.timedelta(hours=8)).date()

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

            # Check if employee has already submitted a renewal intent/decision for this cycle
            latest_renewal = (
                db.query(models.RenewalApplication)
                .filter(
                    models.RenewalApplication.employee_id == emp.id,
                    models.RenewalApplication.status.in_([
                        "Submitted",
                        "Under Review",
                        "Approved",
                        "In Progress",
                        "Pending HRMO",
                        "Pending HR Mediation",
                        "Declined",
                    ]),
                )
                .order_by(models.RenewalApplication.id.desc())
                .first()
            )
            if latest_renewal:
                sub_date = latest_renewal.submitted_at.date() if latest_renewal.submitted_at else None
                is_prior_term = bool(
                    emp.contract_start_date
                    and emp.contract_start_date <= today
                    and sub_date
                    and sub_date < emp.contract_start_date
                )
                if not is_prior_term:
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

            # 3. 7-Day Critical Window (4–7 days remaining; fires every 2 days)
            elif 4 <= days_remaining <= 7:
                already_notified_7 = (
                    db.query(models.Notification)
                    .filter(
                        models.Notification.user_id == emp.id,
                        models.Notification.category == "contract_window_7",
                        models.Notification.created_at >= now - datetime.timedelta(hours=44),
                    )
                    .first()
                )
                if not already_notified_7:
                    db.add(
                        models.Notification(
                            user_id=emp.id,
                            title=f"Critical: Contract Expiring in {days_remaining} Days",
                            message=f"Critical Reminder: Your Contract of Service ends on {emp.contract_end_date} ({days_remaining} days left). Please submit your renewal decision immediately.",
                            category="contract_window_7",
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
                        "type": "7_day_critical",
                        "days_remaining": days_remaining,
                    })

            # 4. Final 3-Day Daily Countdown (0–3 days remaining; fires daily + alerts HR)
            elif 0 <= days_remaining <= 3:
                already_notified_final = (
                    db.query(models.Notification)
                    .filter(
                        models.Notification.user_id == emp.id,
                        models.Notification.category == "contract_window_final",
                        models.Notification.created_at >= now - datetime.timedelta(hours=20),
                    )
                    .first()
                )
                if not already_notified_final:
                    day_label = "Today" if days_remaining == 0 else f"in {days_remaining} {'Day' if days_remaining == 1 else 'Days'}"
                    db.add(
                        models.Notification(
                            user_id=emp.id,
                            title=f"Final Notice: Contract Expires {day_label}",
                            message=(
                                f"Immediate Action Required: Your Contract of Service expires {'today' if days_remaining == 0 else day_label} ({emp.contract_end_date}). "
                                "Submit your renewal declaration now to prevent service interruption."
                            ),
                            category="contract_window_final",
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
                    hr_title = f"Contract Expiring {day_label}: {emp.full_name}"
                    hr_already = (
                        db.query(models.Notification)
                        .filter(
                            models.Notification.target_role == "HR Personnel",
                            models.Notification.category == "contract_window_final_hr",
                            models.Notification.title == hr_title,
                            models.Notification.created_at >= now - datetime.timedelta(hours=20),
                        )
                        .first()
                    )
                    if not hr_already:
                        db.add(
                            models.Notification(
                                target_role="HR Personnel",
                                title=hr_title,
                                message=f"{emp.full_name} has not yet submitted a renewal intent and their contract expires {day_label.lower()} ({emp.contract_end_date}).",
                                category="contract_window_final_hr",
                                is_read=False,
                                action_view="evaluation_management",
                                created_at=now,
                            )
                        )
                    alerts_dispatched += 1
                    alert_details.append({
                        "employee_id": emp.id,
                        "name": emp.full_name,
                        "type": "final_daily_countdown",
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
    - Today PHT: closed after 5:30 PM PHT for regular shifts; employees in active OVERTIME
      or WEEKEND_HOLIDAY mode remain open without a hard time cap until they exit campus.
    Clears live coordinates on close (RA 10173 compliance).
    """
    from .routers.attendance import get_pht_now

    pht_now = get_pht_now()
    today_date = pht_now.date()
    now_mins = pht_now.hour * 60 + pht_now.minute

    from sqlalchemy import or_

    open_logs = (
        db.query(models.AttendanceLog)
        .filter(
            models.AttendanceLog.time_in.isnot(None),
            or_(
                models.AttendanceLog.time_out.is_(None),
                models.AttendanceLog.presence_state == "on_campus",
            ),
            models.AttendanceLog.log_date <= today_date,
        )
        .all()
    )

    finalized_count = 0
    for log in open_logs:
        if log.log_date == today_date:
            if getattr(log, "duty_mode", None) in ("OVERTIME", "WEEKEND_HOLIDAY") and log.time_out is None:
                # Overtime & Weekend/Holiday tracking has no time hard cap; closes on campus exit
                continue
            cutoff_mins = 17 * 60 + 30
            if now_mins < cutoff_mins:
                continue

        final_ts = log.last_seen_at or log.time_in
        if log.time_out is None:
            log.time_out = final_ts
        log.presence_state = "off_campus"
        log.last_latitude = None
        log.last_longitude = None
        log.last_accuracy = None
        log.undertime_minutes = 0
        if log.is_overtime and log.time_in and (log.time_out or final_ts):
            out_ts = log.time_out or final_ts
            log.overtime_hours = max(0.0, round((out_ts - log.time_in).total_seconds() / 3600.0, 2))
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
