import datetime
import unittest
from unittest.mock import patch

from fastapi import BackgroundTasks, HTTPException
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.ai_service import generate_fallback_synthesis
from app.database import Base
from app import models, schemas
from app.auth import assemble_full_name, normalize_existing_user_names, normalize_person_name
from app.main import get_mobile_app_version
from app.routers import attendance, users
from app.scheduler import finalize_daily_campus_presence


class PresenceMonitoringTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine(
            "sqlite://",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        Base.metadata.create_all(bind=self.engine)
        SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=self.engine)
        self.db = SessionLocal()

        self.dept_admin = models.Department(id=1, name="College of Engineering")
        self.dept_maint = models.Department(id=22, name="Maintenance and Janitorial Services")
        self.db.add_all([self.dept_admin, self.dept_maint])

        self.campus = models.CampusGeofence(
            id="evsu_ormoc_main",
            name="EVSU Main Campus",
            short_name="Main Campus",
            latitude=11.0065,
            longitude=124.6075,
            radius_meters=500.0,
            boundary_type="radius",
            enforce_geofence=True,
            is_primary=True,
        )
        self.db.add(self.campus)

        contract_start = datetime.date(2026, 1, 1)
        contract_end = datetime.date(2027, 12, 31)

        self.hr_user = models.UserAccount(
            id=1,
            employee_id_number="HR-001",
            full_name="HR Officer",
            email="hr@evsu.edu.ph",
            password_hash="x",
            role="HR Personnel",
            department_id=1,
            is_active=True,
        )
        self.emp_zara = models.UserAccount(
            id=2,
            employee_id_number="COS-002",
            full_name="Zara Mendoza",
            email="zara@evsu.edu.ph",
            password_hash="x",
            role="COS Employee",
            department_id=1,
            is_active=True,
            contract_start_date=contract_start,
            contract_end_date=contract_end,
        )
        self.emp_ana = models.UserAccount(
            id=3,
            employee_id_number="COS-003",
            full_name="Ana Cruz",
            email="ana@evsu.edu.ph",
            password_hash="x",
            role="COS Employee",
            department_id=22,
            is_active=True,
            contract_start_date=contract_start,
            contract_end_date=contract_end,
        )
        self.db.add_all([self.hr_user, self.emp_zara, self.emp_ana])
        self.db.commit()

    def tearDown(self):
        self.db.close()
        self.engine.dispose()

    def test_shift_aware_late_buffers_and_zero_audit_spam(self):
        # 8:18 AM on Monday -> on-time for Admin (8:20 AM buffer)
        with patch.object(attendance, "get_pht_now", return_value=datetime.datetime(2026, 11, 30, 8, 18)):
            res_admin = attendance.attendance_presence_ping(
                attendance.PresencePingRequest(latitude=11.0065, longitude=124.6075, accuracy=15.0, source="auto"),
                db=self.db,
                current_user=self.emp_zara,
            )
        self.assertEqual(res_admin["status"], "on_campus")
        self.assertFalse(res_admin["late_arrival"])
        self.assertEqual(res_admin["transition"], "entered_campus")

        # 7:22 AM on Monday -> Late for Maintenance (7:20 AM buffer)
        with patch.object(attendance, "get_pht_now", return_value=datetime.datetime(2026, 11, 30, 7, 22)):
            res_maint = attendance.attendance_presence_ping(
                attendance.PresencePingRequest(latitude=11.0065, longitude=124.6075, accuracy=15.0, source="auto"),
                db=self.db,
                current_user=self.emp_ana,
            )
        self.assertTrue(res_maint["late_arrival"])
        self.assertEqual(res_maint["minutes_late"], 22)

        # Routine pings must not spam audit_logs
        self.assertEqual(self.db.query(models.AuditLog).count(), 0)

    def test_ra10173_privacy_guard_wipes_off_campus_coords_and_roster_sorted_az(self):
        with patch.object(attendance, "get_pht_now", return_value=datetime.datetime(2026, 11, 30, 8, 10)):
            attendance.attendance_presence_ping(
                attendance.PresencePingRequest(latitude=11.0065, longitude=124.6075, accuracy=12.0, source="auto"),
                db=self.db,
                current_user=self.emp_zara,
            )
            attendance.attendance_presence_ping(
                attendance.PresencePingRequest(latitude=11.0065, longitude=124.6075, accuracy=12.0, source="auto"),
                db=self.db,
                current_user=self.emp_ana,
            )

        # Zara exits campus at lunch (12:05 PM) -> live GPS wiped
        with patch.object(attendance, "get_pht_now", return_value=datetime.datetime(2026, 11, 30, 12, 5)):
            exit_res = attendance.attendance_presence_ping(
                attendance.PresencePingRequest(latitude=11.2443, longitude=125.0039, accuracy=20.0, source="auto"),
                db=self.db,
                current_user=self.emp_zara,
            )
        self.assertEqual(exit_res["status"], "off_campus")

        zara_log = self.db.query(models.AttendanceLog).filter_by(user_id=self.emp_zara.id).first()
        self.assertEqual(zara_log.presence_state, "off_campus")
        self.assertIsNone(zara_log.last_latitude)
        self.assertIsNone(zara_log.last_longitude)
        self.assertEqual(zara_log.undertime_minutes, 0)

        # Roster checked at 08:25 AM (15m after 8:10 AM ping — within 20m Lost Signal threshold)
        with patch.object(attendance, "get_pht_now", return_value=datetime.datetime(2026, 11, 30, 8, 25)):
            mid_roster = attendance.get_department_attendance_roster(
                date="2026-11-30",
                db=self.db,
                current_user=self.hr_user,
            )
        ana_mid = next(r for r in mid_roster["roster"] if r["name"] == "Ana Cruz")
        self.assertFalse(ana_mid["signal_stale"])

        # Roster checked at 08:35 AM (Ana last seen 8:10 AM -> 25m > 20m -> Lost Signal!)
        with patch.object(attendance, "get_pht_now", return_value=datetime.datetime(2026, 11, 30, 8, 35)):
            roster_res = attendance.get_department_attendance_roster(
                date="2026-11-30",
                db=self.db,
                current_user=self.hr_user,
            )

        names = [r["name"] for r in roster_res["roster"]]
        self.assertEqual(names, ["Ana Cruz", "Zara Mendoza"])  # Strict A-Z sort
        ana_row, zara_row = roster_res["roster"]
        self.assertTrue(ana_row["signal_stale"])
        self.assertEqual(ana_row["status"], "Lost Signal")
        self.assertEqual(roster_res["on_campus_now_count"], 0)
        self.assertEqual(roster_res["stale_count"], 1)
        self.assertIsNotNone(ana_row["last_latitude"])
        self.assertEqual(zara_row["presence_state"], "off_campus")
        self.assertIsNone(zara_row["last_latitude"])
        self.assertIsNone(zara_row["last_longitude"])

    def test_evening_scheduler_finalizes_open_presence_logs(self):
        with patch.object(attendance, "get_pht_now", return_value=datetime.datetime(2026, 11, 30, 8, 5)):
            attendance.attendance_presence_ping(
                attendance.PresencePingRequest(latitude=11.0065, longitude=124.6075, source="auto"),
                db=self.db,
                current_user=self.emp_zara,
            )
        with patch.object(attendance, "get_pht_now", return_value=datetime.datetime(2026, 11, 30, 17, 15)):
            attendance.attendance_presence_ping(
                attendance.PresencePingRequest(latitude=11.0065, longitude=124.6075, source="auto"),
                db=self.db,
                current_user=self.emp_zara,
            )

        # Scheduler tick at 6:20 PM PHT closes open record using last_seen_at (5:15 PM)
        with patch.object(attendance, "get_pht_now", return_value=datetime.datetime(2026, 11, 30, 18, 20)):
            fin = finalize_daily_campus_presence(self.db)
        self.assertEqual(fin["finalized_count"], 1)

        log = self.db.query(models.AttendanceLog).filter_by(user_id=self.emp_zara.id).first()
        self.assertEqual(log.time_out, datetime.datetime(2026, 11, 30, 17, 15))
        self.assertEqual(log.presence_state, "off_campus")
        self.assertIsNone(log.last_latitude)
        self.assertEqual(log.undertime_minutes, 0)

    def test_mobile_version_endpoint_fields(self):
        res = get_mobile_app_version()
        self.assertEqual(res["latest_version"], "1.3.3")
        self.assertEqual(res["latest_build"], 17)
        self.assertTrue(res["apk_url"].endswith("/downloads/PerformaCOS.apk"))
        self.assertNotIn("localhost", res["apk_url"])

    def test_maintenance_lunch_break_and_first_time_contract_notification(self):
        maint_shift = attendance.get_user_shift_schedule(self.emp_ana, self.db)
        admin_shift = attendance.get_user_shift_schedule(self.emp_zara, self.db)
        self.assertEqual(maint_shift["lunch_break"], "11:00 AM - 1:00 PM (2 hrs)")
        self.assertEqual(maint_shift["lunch_hours"], 2.0)
        self.assertEqual(maint_shift["net_hours"], 8.0)
        self.assertEqual(admin_shift["lunch_break"], "12:00 PM - 1:00 PM (1 hr)")
        self.assertEqual(admin_shift["lunch_hours"], 1.0)

        new_emp = models.UserAccount(
            employee_id_number="COS-099",
            full_name="Pending Contract Staff",
            email="pending@evsu.edu.ph",
            password_hash="x",
            role="COS Employee",
            department_id=1,
            is_active=True,
        )
        self.db.add(new_emp)
        self.db.commit()
        self.db.refresh(new_emp)

        bg = BackgroundTasks()
        with patch.object(users, "log_audit"):
            users.admin_update_user(
                user_id=new_emp.id,
                payload=schemas.UserAdminUpdate(
                    contract_start_date=datetime.date(2026, 12, 1),
                    contract_end_date=datetime.date(2027, 5, 31),
                ),
                background_tasks=bg,
                db=self.db,
                current_user=self.hr_user,
            )

        notifs = self.db.query(models.Notification).filter_by(user_id=new_emp.id, category="contract_assigned").all()
        self.assertEqual(len(notifs), 1)
        self.assertEqual(len(bg.tasks), 1)

        # Updating an already-assigned contract later does not duplicate the first-time notice
        bg2 = BackgroundTasks()
        with patch.object(users, "log_audit"):
            users.admin_update_user(
                user_id=new_emp.id,
                payload=schemas.UserAdminUpdate(
                    contract_start_date=datetime.date(2026, 12, 2),
                    contract_end_date=datetime.date(2027, 6, 1),
                ),
                background_tasks=bg2,
                db=self.db,
                current_user=self.hr_user,
            )
        notifs_after = self.db.query(models.Notification).filter_by(user_id=new_emp.id, category="contract_assigned").all()
        self.assertEqual(len(notifs_after), 1)
        self.assertEqual(len(bg2.tasks), 0)

    def test_name_normalization_handles_google_autofill_caps_and_backfill(self):
        self.assertEqual(normalize_person_name("JOHN PAUL T. BOBES"), "John Paul T. Bobes")
        self.assertEqual(normalize_person_name("ROSE BELLE D. ESOLANA"), "Rose Belle D. Esolana")
        self.assertEqual(normalize_person_name("juan dela cruz jr"), "Juan Dela Cruz Jr.")
        self.assertEqual(normalize_person_name("PEDRO SANTOS-REYES III"), "Pedro Santos-Reyes III")
        self.assertEqual(normalize_person_name("LIAM O'BRIEN"), "Liam O'Brien")
        self.assertEqual(normalize_person_name("Ronald McDonald"), "Ronald McDonald")

        self.assertEqual(
            assemble_full_name(
                first_name="JOHN PAUL",
                middle_initial="t",
                last_name="BOBES",
                title="engr.",
            ),
            "Engr. John Paul T. Bobes",
        )

        # Startup backfill normalizes existing ALL-CAPS rows while leaving normal mixed-case untouched
        caps_user = models.UserAccount(
            employee_id_number="B11262026JPT",
            full_name="JOHN PAUL T. BOBES",
            email="johnpaul@evsu.edu.ph",
            password_hash="x",
            role="COS Employee",
            department_id=1,
            is_active=True,
            is_archived=False,
        )
        self.db.add(caps_user)
        self.db.commit()

        updated = normalize_existing_user_names(self.db)
        self.assertEqual(updated, 1)
        self.db.refresh(caps_user)
        self.assertEqual(caps_user.full_name, "John Paul T. Bobes")
        self.assertEqual(normalize_existing_user_names(self.db), 0)

    def test_wave2_leave_filing_and_ai_summarization_excuses(self):
        with patch.object(attendance, "get_pht_now", return_value=datetime.datetime(2026, 12, 1, 9, 0)), \
             patch.object(attendance, "log_audit"):
            # Retired Accreditation / Make-Up Duty is rejected
            with self.assertRaises(HTTPException) as ctx:
                attendance.apply_for_leave(
                    attendance.LeaveApplyRequest(
                        leave_type="Make-Up Duty",
                        start_date="2026-12-01",
                        end_date="2026-12-01",
                        reason="Extra work",
                    ),
                    db=self.db,
                    current_user=self.emp_zara,
                )
            self.assertEqual(ctx.exception.status_code, 400)

            # Retroactive Sick Leave (within 30 days) succeeds cleanly
            res = attendance.apply_for_leave(
                attendance.LeaveApplyRequest(
                    leave_type="Sick Leave",
                    start_date="2026-11-30",
                    end_date="2026-11-30",
                    reason="Fever and medical checkup",
                ),
                db=self.db,
                current_user=self.emp_zara,
            )
            leave_id = res["leave_id"]
            attendance.review_leave_request(
                leave_id=leave_id,
                payload=attendance.LeaveReviewRequest(action="APPROVE", review_notes="Approved, excused."),
                db=self.db,
                current_user=self.hr_user,
            )

        stats = attendance.get_employee_attendance_stats(
            employee_id=self.emp_zara.id,
            db=self.db,
            current_user=self.hr_user,
        )
        self.assertEqual(stats["sick_leave_days"], 1)
        self.assertEqual(stats["approved_leave_days"], 1)
        self.assertIn("1 verified Leave day(s)", stats["ai_attendance_summary"])

        ai = generate_fallback_synthesis(
            employee_name="Zara Mendoza",
            department_name="College of Engineering",
            tasks_count=10,
            top_categories=["System Administration"],
            attendance_stats=stats,
        )
        self.assertIn("1 supervisor-verified Leave day(s)", ai["narrative_summary"])
        self.assertIn("approved and excused", ai["narrative_summary"])

    def test_wave3_shift_windows_unlimited_overtime_and_weekend_accidental_bump(self):
        # 1. Shift-matched window bounds: Maintenance opens 6:45 AM, Admin opens 7:45 AM, standard closes 5:30 PM
        mon_early = datetime.datetime(2026, 11, 30, 6, 50)
        maint_win = attendance.resolve_monitoring_window(self.emp_ana, mon_early.date(), mon_early, self.db)
        admin_win = attendance.resolve_monitoring_window(self.emp_zara, mon_early.date(), mon_early, self.db)
        self.assertTrue(maint_win["is_active"])
        self.assertFalse(admin_win["is_active"])

        mon_after_cutoff = datetime.datetime(2026, 11, 30, 17, 30)
        zara_closed = attendance.resolve_monitoring_window(self.emp_zara, mon_after_cutoff.date(), mon_after_cutoff, self.db)
        self.assertFalse(zara_closed["is_active"])

        # 2. Overtime (5:15 PM prompt) removes evening hard cap and exits only when leaving campus
        with patch.object(attendance, "get_pht_now", return_value=datetime.datetime(2026, 11, 30, 8, 5)):
            attendance.attendance_presence_ping(
                attendance.PresencePingRequest(latitude=11.0065, longitude=124.6075, source="auto"),
                db=self.db,
                current_user=self.emp_zara,
            )
        with patch.object(attendance, "get_pht_now", return_value=datetime.datetime(2026, 11, 30, 17, 16)), \
             patch.object(attendance, "log_audit"):
            # Missing photo must fail
            with self.assertRaises(HTTPException):
                attendance.submit_after_hours_presence_log(
                    attendance.AfterHoursLogRequest(
                        mode="OVERTIME",
                        reason="Server upgrade",
                        latitude=11.0065,
                        longitude=124.6075,
                    ),
                    db=self.db,
                    current_user=self.emp_zara,
                )
            ot_res = attendance.submit_after_hours_presence_log(
                attendance.AfterHoursLogRequest(
                    mode="OVERTIME",
                    reason="Server upgrade & backup verification",
                    evidence_photo_url="/uploads/dar_photos/ot_proof.jpg",
                    latitude=11.0065,
                    longitude=124.6075,
                ),
                db=self.db,
                current_user=self.emp_zara,
            )
        self.assertEqual(ot_res["duty_mode"], "OVERTIME")

        # Past 5:30 PM & even at 10:45 PM, OT tracking remains active and scheduler leaves today's OT log open
        late_night = datetime.datetime(2026, 11, 30, 22, 45)
        ot_win = attendance.resolve_monitoring_window(self.emp_zara, late_night.date(), late_night, self.db)
        self.assertTrue(ot_win["is_active"])
        with patch.object(attendance, "get_pht_now", return_value=late_night):
            fin = finalize_daily_campus_presence(self.db)
            self.assertEqual(fin["finalized_count"], 0)
            # Stepping foot outside campus immediately stamps Left (time_out) and returns duty_completed=True
            exit_res = attendance.attendance_presence_ping(
                attendance.PresencePingRequest(latitude=11.0500, longitude=124.6500, source="auto"),
                db=self.db,
                current_user=self.emp_zara,
            )
        self.assertTrue(exit_res["duty_completed"])
        self.assertFalse(exit_res["monitoring_active"])
        self.assertEqual(exit_res["presence_state"], "off_campus")
        self.assertIsNotNone(exit_res["time_out"])

        # 3. Weekend accidental perimeter bump must NOT create AttendanceLog until user submits evidence
        sat_morning = datetime.datetime(2026, 12, 5, 9, 10)
        with patch.object(attendance, "get_pht_now", return_value=sat_morning):
            bump_res = attendance.attendance_presence_ping(
                attendance.PresencePingRequest(latitude=11.0065, longitude=124.6075, source="auto"),
                db=self.db,
                current_user=self.emp_ana,
            )
            self.assertEqual(bump_res["status"], "outside_monitoring_window")
            sat_log_before = (
                self.db.query(models.AttendanceLog)
                .filter_by(user_id=self.emp_ana.id, log_date=sat_morning.date())
                .first()
            )
            self.assertIsNone(sat_log_before)

            with patch.object(attendance, "log_audit"):
                wk_res = attendance.submit_after_hours_presence_log(
                    attendance.AfterHoursLogRequest(
                        mode="WEEKEND_HOLIDAY",
                        reason="Campus electrical panel inspection",
                        evidence_photo_url="/uploads/dar_photos/wk_proof.jpg",
                        latitude=11.0065,
                        longitude=124.6075,
                        detected_at_iso=sat_morning.isoformat(),
                    ),
                    db=self.db,
                    current_user=self.emp_ana,
                )
            self.assertEqual(wk_res["duty_mode"], "WEEKEND_HOLIDAY")
            sat_log_after = (
                self.db.query(models.AttendanceLog)
                .filter_by(user_id=self.emp_ana.id, log_date=sat_morning.date())
                .first()
            )
            self.assertIsNotNone(sat_log_after)
            self.assertEqual(sat_log_after.duty_mode, "WEEKEND_HOLIDAY")
            self.assertEqual(sat_log_after.after_hours_reason, "Campus electrical panel inspection")

            # Weekend exit stamps Left & completes duty
            sat_exit = datetime.datetime(2026, 12, 5, 13, 30)
            with patch.object(attendance, "get_pht_now", return_value=sat_exit):
                wk_exit_res = attendance.attendance_presence_ping(
                    attendance.PresencePingRequest(latitude=11.0500, longitude=124.6500, source="auto"),
                    db=self.db,
                    current_user=self.emp_ana,
                )
            self.assertTrue(wk_exit_res["duty_completed"])
            self.assertFalse(wk_exit_res["monitoring_active"])

    def test_non_ot_hard_cutoff_after_530pm_even_with_prior_exit_time(self):
        # Employee arrives in morning, briefly exits at 5:26 PM, then pings manually inside campus at 5:28 PM
        with patch.object(attendance, "get_pht_now", return_value=datetime.datetime(2026, 12, 2, 7, 45)):
            attendance.attendance_presence_ping(
                attendance.PresencePingRequest(latitude=11.0065, longitude=124.6075, source="auto"),
                db=self.db,
                current_user=self.emp_zara,
            )
        with patch.object(attendance, "get_pht_now", return_value=datetime.datetime(2026, 12, 2, 17, 26)):
            attendance.attendance_presence_ping(
                attendance.PresencePingRequest(latitude=11.0500, longitude=124.6500, source="auto"),
                db=self.db,
                current_user=self.emp_zara,
            )
        # Simulates stale row where presence_state became on_campus while time_out=05:26 PM remained set
        row = self.db.query(models.AttendanceLog).filter_by(user_id=self.emp_zara.id).first()
        row.presence_state = "on_campus"
        row.last_latitude = 11.0065
        row.last_longitude = 124.6075
        self.db.commit()

        # At 6:36 PM PHT (past 5:30 PM cutoff), roster must immediately treat non-OT employee as Off Campus & hide coords
        evening = datetime.datetime(2026, 12, 2, 18, 36)
        with patch.object(attendance, "get_pht_now", return_value=evening):
            roster_res = attendance.get_department_attendance_roster(
                date="2026-12-02",
                department_id=self.emp_zara.department_id,
                db=self.db,
                current_user=self.hr_user,
            )
            zara_row = next(r for r in roster_res["roster"] if r["id"] == self.emp_zara.id)
            self.assertEqual(zara_row["presence_state"], "off_campus")
            self.assertEqual(zara_row["status"], "Off Campus")
            self.assertIsNone(zara_row["last_latitude"])
            self.assertIsNone(zara_row["last_longitude"])

            # Scheduler also closes stale rows even when time_out was already populated
            fin = finalize_daily_campus_presence(self.db)
            self.assertEqual(fin["finalized_count"], 1)
            self.db.refresh(row)
            self.assertEqual(row.presence_state, "off_campus")
            self.assertIsNone(row.last_latitude)

            # Manual ping at 6:36 PM must NOT flip non-OT user back to on_campus
            late_ping = attendance.attendance_presence_ping(
                attendance.PresencePingRequest(latitude=11.0065, longitude=124.6075, source="manual"),
                db=self.db,
                current_user=self.emp_zara,
            )
            self.assertEqual(late_ping["status"], "outside_monitoring_window")

    def test_november_uat_auto_seed_on_past_contract_assignment(self):
        uat_emp = models.UserAccount(
            employee_id_number="U12032026TST",
            full_name="Upcoming Evaluator",
            email="upcoming.eval@evsu.edu.ph",
            password_hash="x",
            role="COS Employee",
            department_id=1,
            job_title="COS Staff",
            created_at=datetime.datetime(2026, 12, 3, 0, 30, 0),
            is_active=True,
            is_archived=False,
        )
        dec_hire = models.UserAccount(
            employee_id_number="D12032026TST",
            full_name="Future Hire",
            email="future.hire@evsu.edu.ph",
            password_hash="x",
            role="COS Employee",
            department_id=1,
            job_title="COS Staff",
            created_at=datetime.datetime(2026, 12, 3, 0, 30, 0),
            is_active=True,
            is_archived=False,
        )
        self.db.add_all([uat_emp, dec_hire])
        self.db.commit()
        self.db.refresh(uat_emp)
        self.db.refresh(dec_hire)

        bg = BackgroundTasks()
        with patch.object(users, "log_audit"):
            users.admin_update_user(
                user_id=uat_emp.id,
                payload=schemas.UserAdminUpdate(
                    contract_start_date=datetime.date(2026, 6, 30),
                    contract_end_date=datetime.date(2026, 12, 29),
                ),
                background_tasks=bg,
                db=self.db,
                current_user=self.hr_user,
            )
            users.admin_update_user(
                user_id=dec_hire.id,
                payload=schemas.UserAdminUpdate(
                    contract_start_date=datetime.date(2026, 12, 1),
                    contract_end_date=datetime.date(2027, 5, 31),
                ),
                background_tasks=bg,
                db=self.db,
                current_user=self.hr_user,
            )

        self.db.refresh(uat_emp)
        self.db.refresh(dec_hire)
        nov_start = datetime.date(2026, 11, 1)
        nov_end = datetime.date(2026, 11, 30)

        uat_att_count = (
            self.db.query(models.AttendanceLog)
            .filter(
                models.AttendanceLog.user_id == uat_emp.id,
                models.AttendanceLog.log_date >= nov_start,
                models.AttendanceLog.log_date <= nov_end,
            )
            .count()
        )
        uat_dar_count = (
            self.db.query(models.DailyAccomplishmentReport)
            .filter(
                models.DailyAccomplishmentReport.user_id == uat_emp.id,
                models.DailyAccomplishmentReport.log_date >= nov_start,
                models.DailyAccomplishmentReport.log_date <= nov_end,
            )
            .count()
        )
        self.assertGreater(uat_att_count, 0)
        self.assertEqual(uat_att_count, uat_dar_count)
        self.assertEqual(uat_emp.created_at, datetime.datetime(2026, 10, 31, 0, 0, 0))

        # Subsequent profile update must not duplicate November records
        with patch.object(users, "log_audit"):
            users.admin_update_user(
                user_id=uat_emp.id,
                payload=schemas.UserAdminUpdate(job_title="Senior COS Staff"),
                background_tasks=bg,
                db=self.db,
                current_user=self.hr_user,
            )
        uat_att_after = (
            self.db.query(models.AttendanceLog)
            .filter(
                models.AttendanceLog.user_id == uat_emp.id,
                models.AttendanceLog.log_date >= nov_start,
                models.AttendanceLog.log_date <= nov_end,
            )
            .count()
        )
        self.assertEqual(uat_att_after, uat_att_count)

        # Future contract starting in Dec must not be auto-seeded or backdated
        dec_att_count = self.db.query(models.AttendanceLog).filter_by(user_id=dec_hire.id).count()
        self.assertEqual(dec_att_count, 0)
        self.assertEqual(dec_hire.created_at, datetime.datetime(2026, 12, 3, 0, 30, 0))


if __name__ == "__main__":
    unittest.main()
