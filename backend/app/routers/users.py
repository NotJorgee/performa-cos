"""
routers/users.py — User account management & profile endpoints for PerformaCOS.
"""
import datetime
from typing import List, Optional
from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Request, status
from sqlalchemy.orm import Session
from sqlalchemy import func, or_

from ..database import get_db
from .. import models, schemas
from ..auth import (
    get_current_user,
    hash_password,
    verify_password,
    validate_password_complexity,
    resolve_onboarding_department_id,
    normalize_person_name,
    assemble_full_name,
)
from .auth import _add_six_months
from ..email_service import send_welcome_email, send_contract_assigned_email
from ..id_generator import generate_evsu_employee_id
from .audit import log_audit
from ..department_helpers import (
    get_overseeing_department_ids,
    get_secondary_department_ids,
    get_user_department_details,
)
from ..uat_seed_service import (
    is_eligible_for_november_auto_seed,
    seed_november_uat_for_user,
)

router = APIRouter(prefix="/api/users", tags=["Users"])


def _maybe_auto_seed_november_uat(db: Session, user: models.UserAccount) -> None:
    """Auto-seed November 2026 UAT data when HR assigns a contract covering Nov 2026 to an empty COS account."""
    if not is_eligible_for_november_auto_seed(user):
        return
    res = seed_november_uat_for_user(db=db, user=user, backdate_created=True, commit=True)
    if res.get("seeded"):
        db.refresh(user)


@router.get("", response_model=List[schemas.UserAccountOut])
def list_users(
    role: Optional[str] = None,
    department_id: Optional[int] = None,
    is_archived: Optional[bool] = None,
    is_active: Optional[bool] = None,
    search: Optional[str] = None,
    db: Session = Depends(get_db),
    current_user: models.UserAccount = Depends(get_current_user),
):
    """
    List user accounts with filters.
    HR can view all. Dept Heads view their own department. COS employees view themselves.
    """
    query = db.query(models.UserAccount)

    if current_user.role == "Department Head":
        overseeing_ids = get_overseeing_department_ids(current_user, db)
        if department_id:
            if department_id not in overseeing_ids:
                raise HTTPException(status_code=403, detail="Cannot access department outside your supervisory scope.")
            query = query.filter(models.UserAccount.department_id == department_id)
        else:
            query = query.filter(models.UserAccount.department_id.in_(overseeing_ids))
    elif current_user.role == "COS Employee":
        query = query.filter(models.UserAccount.id == current_user.id)
    else:
        if department_id:
            query = query.filter(models.UserAccount.department_id == department_id)

    if role:
        query = query.filter(models.UserAccount.role == role)
    if is_archived is not None:
        query = query.filter(models.UserAccount.is_archived == is_archived)
    if is_active is not None:
        query = query.filter(models.UserAccount.is_active == is_active)
    if search:
        search_filter = f"%{search}%"
        query = query.filter(
            or_(
                models.UserAccount.full_name.ilike(search_filter),
                models.UserAccount.email.ilike(search_filter),
                models.UserAccount.employee_id_number.ilike(search_filter),
                models.UserAccount.job_title.ilike(search_filter),
            )
        )

    return query.order_by(models.UserAccount.full_name.asc()).all()


@router.get("/{user_id}", response_model=schemas.UserAccountOut)
def get_user_detail(
    user_id: int,
    db: Session = Depends(get_db),
    current_user: models.UserAccount = Depends(get_current_user),
):
    """Get single user profile."""
    # Authorization: self, HR, or their department head
    if current_user.role == "COS Employee" and current_user.id != user_id:
        raise HTTPException(status_code=403, detail="Not authorized to view other user profiles.")

    user = db.query(models.UserAccount).filter(models.UserAccount.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="User account not found.")

    if current_user.role == "Department Head":
        overseeing_ids = get_overseeing_department_ids(current_user, db)
        if user.department_id not in overseeing_ids and user.id != current_user.id:
            raise HTTPException(status_code=403, detail="Not authorized to view users outside your department.")

    return user


def _assemble_full_name(payload: schemas.UserAccountCreate) -> str:
    """Assemble and normalize full legal name from structured parts or fall back to payload.full_name."""
    return assemble_full_name(
        full_name=payload.full_name,
        first_name=payload.first_name,
        middle_initial=payload.middle_initial,
        last_name=payload.last_name,
        title=payload.title,
    )


@router.post("", response_model=schemas.UserAccountOut, status_code=status.HTTP_201_CREATED)
def create_user_manual(
    payload: schemas.UserAccountCreate,
    background_tasks: BackgroundTasks,
    request: Request,
    db: Session = Depends(get_db),
    current_user: models.UserAccount = Depends(get_current_user),
):
    """
    Manually creates an employee or administrator account without an invitation token (HR only).
    Supports structured onboarding fields (title, first/M.I./last name, password complexity,
    starting & contract dates, optional custom ID override, active status, and welcome email).
    """
    if current_user.role != "HR Personnel":
        raise HTTPException(status_code=403, detail="Only HR Personnel can manually create accounts.")

    if payload.role not in {"COS Employee", "Department Head", "HR Personnel"}:
        raise HTTPException(status_code=400, detail="Unsupported account role.")

    clean_email = payload.email.strip()
    existing = (
        db.query(models.UserAccount)
        .filter(func.lower(models.UserAccount.email) == clean_email.lower())
        .first()
    )
    if existing:
        raise HTTPException(status_code=400, detail="Institutional email is already registered.")

    validate_password_complexity(payload.password)

    full_name = _assemble_full_name(payload)
    if not full_name:
        raise HTTPException(status_code=400, detail="Full name is required.")

    starting_date = payload.starting_date or payload.date_appointed or payload.contract_start_date or datetime.date.today()
    contract_start_date = payload.contract_start_date if payload.role == "COS Employee" else None
    contract_end_date = payload.contract_end_date
    if payload.role == "COS Employee" and contract_start_date:
        if not contract_end_date:
            from .system_settings import get_system_setting, calculate_contract_end_date
            policy_val = get_system_setting(db, "cos_contract_duration_months", default="6")
            try:
                policy_months = int(policy_val)
            except ValueError:
                policy_months = 6
            contract_end_date = calculate_contract_end_date(contract_start_date, policy_months)
        total_contracts = 1
    else:
        contract_start_date = None
        contract_end_date = None
        total_contracts = 0

    emp_id = (payload.employee_id_number or "").strip()
    if emp_id:
        existing_id = (
            db.query(models.UserAccount)
            .filter(models.UserAccount.employee_id_number == emp_id)
            .first()
        )
        if existing_id:
            raise HTTPException(status_code=400, detail=f"Employee ID '{emp_id}' is already assigned.")
    else:
        emp_id = generate_evsu_employee_id(
            db=db,
            full_name=full_name,
            contract_start_date=starting_date,
            first_name=payload.first_name,
            middle_name=payload.middle_initial,
            last_name=payload.last_name,
        )

    dept_id = resolve_onboarding_department_id(
        db=db,
        role=payload.role,
        department_id=payload.department_id,
        department_name=payload.department_name,
    )

    # Enforce single Department Head per department constraint (LOG-02)
    if payload.role == "Department Head" and dept_id:
        existing_dh = (
            db.query(models.UserAccount)
            .filter(
                models.UserAccount.department_id == dept_id,
                models.UserAccount.role == "Department Head",
                models.UserAccount.is_active == True,
                models.UserAccount.is_archived == False,
            )
            .first()
        )
        if existing_dh:
            raise HTTPException(
                status_code=400,
                detail=f"Cannot assign Department Head: {existing_dh.full_name} is already the active Department Head for this department. The incumbent must be reassigned or archived first.",
            )

    new_user = models.UserAccount(
        employee_id_number=emp_id,
        full_name=full_name,
        email=clean_email,
        password_hash=hash_password(payload.password),
        role=payload.role,
        department_id=dept_id,
        job_title=(payload.job_title or "").strip() or None,
        contact_number=(payload.contact_number or "").strip() or None,
        date_appointed=starting_date,
        contract_start_date=contract_start_date,
        contract_end_date=contract_end_date,
        is_active=payload.is_active,
        is_archived=False,
        total_contracts=total_contracts,
    )
    db.add(new_user)
    db.flush()

    # Create default notification preference
    db.add(models.NotificationPreference(user_id=new_user.id))
    db.commit()
    db.refresh(new_user)

    log_audit(
        db=db,
        action="USER_CREATED_MANUAL",
        target_scope=f"User #{new_user.id} ({new_user.email})",
        operation_details=(
            f"Manually provisioned {new_user.role} account {new_user.employee_id_number} "
            f"for {new_user.full_name} by {current_user.full_name}."
        ),
        user=current_user,
        request=request,
    )

    if payload.send_welcome_email:
        background_tasks.add_task(send_welcome_email, new_user.email, new_user.full_name, new_user.role)

    if new_user.role == "COS Employee" and new_user.contract_start_date and new_user.contract_end_date:
        db.add(
            models.Notification(
                user_id=new_user.id,
                title="Official Contract Term Assigned",
                message=(
                    f"Your Contract of Service period ({new_user.contract_start_date} to "
                    f"{new_user.contract_end_date}) has been set by HRMO."
                ),
                category="contract_assigned",
                is_read=False,
                action_view="contract_status",
            )
        )
        db.commit()
        if new_user.email:
            background_tasks.add_task(
                send_contract_assigned_email,
                new_user.email,
                new_user.full_name,
                str(new_user.contract_start_date),
                str(new_user.contract_end_date),
                current_user.full_name,
            )

    _maybe_auto_seed_november_uat(db, new_user)

    return new_user


@router.patch("/{user_id}", response_model=schemas.UserAccountOut)
def update_user_contact(
    user_id: int,
    payload: schemas.UserUpdateContact,
    db: Session = Depends(get_db),
    current_user: models.UserAccount = Depends(get_current_user),
):
    """Update contact information and avatar for a user profile (Self or HR)."""
    if current_user.role != "HR Personnel" and current_user.id != user_id:
        raise HTTPException(status_code=403, detail="Cannot edit another user's profile.")

    user = db.query(models.UserAccount).filter(models.UserAccount.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found.")

    if payload.contact_number is not None:
        user.contact_number = payload.contact_number
    if payload.job_title is not None:
        user.job_title = payload.job_title
    if payload.alternate_email is not None:
        user.alternate_email = payload.alternate_email
    if payload.emergency_contact is not None:
        user.emergency_contact = payload.emergency_contact
    if payload.office_location is not None:
        user.office_location = payload.office_location
    if payload.avatar_url is not None:
        user.avatar_url = payload.avatar_url

    db.commit()
    db.refresh(user)

    log_audit(
        db=db,
        action="PROFILE_UPDATED",
        target_scope=f"User #{user.id} ({user.full_name})",
        operation_details="Updated personal contact, emergency phone, or office station details.",
        user=current_user,
    )

    return user


@router.patch("/{user_id}/admin-update", response_model=schemas.UserAccountOut)
def admin_update_user(
    user_id: int,
    payload: schemas.UserAdminUpdate,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: models.UserAccount = Depends(get_current_user),
):
    """Update employee official records: title, name, role, department (HR only)."""
    if current_user.role != "HR Personnel":
        raise HTTPException(status_code=403, detail="Only HR Personnel can update official records.")

    user = db.query(models.UserAccount).filter(models.UserAccount.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found.")

    had_contract_before = bool(user.contract_start_date and user.contract_end_date)

    target_role = payload.role if payload.role is not None else user.role
    target_dept_id = payload.department_id if payload.department_id is not None else user.department_id
    if target_role == "Department Head" and target_dept_id:
        existing_dh = (
            db.query(models.UserAccount)
            .filter(
                models.UserAccount.id != user_id,
                models.UserAccount.department_id == target_dept_id,
                models.UserAccount.role == "Department Head",
                models.UserAccount.is_active == True,
                models.UserAccount.is_archived == False,
            )
            .first()
        )
        if existing_dh:
            raise HTTPException(
                status_code=400,
                detail=f"Cannot assign Department Head: {existing_dh.full_name} is already the active Department Head for this department. The incumbent must be reassigned or archived first.",
            )

    if payload.full_name is not None:
        user.full_name = normalize_person_name(payload.full_name)
    if payload.email is not None:
        clean_new_email = payload.email.strip().lower()
        if clean_new_email:
            existing_email_user = (
                db.query(models.UserAccount)
                .filter(
                    models.UserAccount.id != user_id,
                    func.lower(models.UserAccount.email) == clean_new_email,
                )
                .first()
            )
            if existing_email_user:
                raise HTTPException(
                    status_code=400,
                    detail=f"Institutional email '{payload.email.strip()}' is already assigned to {existing_email_user.full_name} ({existing_email_user.role}).",
                )
            user.email = payload.email.strip()
    if payload.employee_id_number is not None:
        user.employee_id_number = payload.employee_id_number
    if payload.job_title is not None:
        user.job_title = payload.job_title
    if payload.role is not None:
        user.role = payload.role
    if payload.department_id is not None:
        user.department_id = payload.department_id
    if payload.contract_start_date is not None:
        user.contract_start_date = payload.contract_start_date
    if payload.contract_end_date is not None:
        user.contract_end_date = payload.contract_end_date

    db.commit()
    db.refresh(user)

    if (
        not had_contract_before
        and user.role == "COS Employee"
        and user.contract_start_date
        and user.contract_end_date
    ):
        db.add(
            models.Notification(
                user_id=user.id,
                title="Official Contract Term Assigned",
                message=(
                    f"HRMO assigned your Contract of Service dates: "
                    f"{user.contract_start_date} to {user.contract_end_date}."
                ),
                category="contract_assigned",
                is_read=False,
                action_view="contract_status",
            )
        )
        db.commit()
        if user.email:
            background_tasks.add_task(
                send_contract_assigned_email,
                user.email,
                user.full_name,
                str(user.contract_start_date),
                str(user.contract_end_date),
                current_user.full_name,
            )

    _maybe_auto_seed_november_uat(db, user)

    log_audit(
        db=db,
        action="ADMIN_PROFILE_UPDATE",
        target_scope=f"User #{user.id} ({user.full_name})",
        operation_details=f"Administrative profile updated (Role: {user.role}, Dept ID: {user.department_id}, Title: {user.job_title}, Contract: {user.contract_start_date} to {user.contract_end_date}).",
        user=current_user,
    )

    return user


@router.patch("/{user_id}/department", response_model=schemas.UserAccountOut)
def transfer_department(
    user_id: int,
    payload: schemas.UserTransferDepartment,
    db: Session = Depends(get_db),
    current_user: models.UserAccount = Depends(get_current_user),
):
    """Department transfer (HR Personnel only)."""
    if current_user.role != "HR Personnel":
        raise HTTPException(status_code=403, detail="Only HR Personnel can transfer employee departments.")

    user = db.query(models.UserAccount).filter(models.UserAccount.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found.")

    dept = db.query(models.Department).filter(models.Department.id == payload.department_id).first()
    if not dept:
        raise HTTPException(status_code=404, detail="Target department not found.")

    if user.role == "Department Head":
        existing_dh = (
            db.query(models.UserAccount)
            .filter(
                models.UserAccount.id != user_id,
                models.UserAccount.department_id == payload.department_id,
                models.UserAccount.role == "Department Head",
                models.UserAccount.is_active == True,
                models.UserAccount.is_archived == False,
            )
            .first()
        )
        if existing_dh:
            raise HTTPException(
                status_code=400,
                detail=f"Cannot transfer Department Head: {existing_dh.full_name} is already the active Department Head for {dept.name}. The incumbent must be reassigned or archived first.",
            )

    old_dept_id = user.department_id
    user.department_id = payload.department_id
    db.commit()
    db.refresh(user)

    log_audit(
        db=db,
        action="DEPARTMENT_TRANSFER",
        target_scope=f"User #{user.id} ({user.full_name})",
        operation_details=f"Transferred employee assignment from Dept #{old_dept_id} to Dept #{payload.department_id} ({dept.name}).",
        user=current_user,
    )

    return user


@router.get("/{user_id}/department-assignments")
def get_user_department_assignments(
    user_id: int,
    db: Session = Depends(get_db),
    current_user: models.UserAccount = Depends(get_current_user),
):
    """Get assigned secondary and overseeing departments for a user."""
    if current_user.role != "HR Personnel" and current_user.id != user_id:
        raise HTTPException(status_code=403, detail="Not authorized to view department assignments.")

    user = db.query(models.UserAccount).filter(models.UserAccount.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found.")

    return get_user_department_details(user, db)


@router.put("/{user_id}/department-assignments")
def update_user_department_assignments(
    user_id: int,
    payload: schemas.UserDepartmentAssignmentsUpdate,
    db: Session = Depends(get_db),
    current_user: models.UserAccount = Depends(get_current_user),
):
    """
    Updates secondary operational department assignments (for COS employees)
    or additional overseeing departments (for Department Heads).
    HR Personnel only.
    """
    if current_user.role != "HR Personnel":
        raise HTTPException(status_code=403, detail="Only HR Personnel can update department assignments.")

    target_user = db.query(models.UserAccount).filter(models.UserAccount.id == user_id).first()
    if not target_user:
        raise HTTPException(status_code=404, detail="User not found.")

    if payload.secondary_department_ids is not None:
        db.query(models.UserDepartmentAssignment).filter(
            models.UserDepartmentAssignment.user_id == user_id,
            models.UserDepartmentAssignment.assignment_type == "secondary",
        ).delete(synchronize_session=False)

        for dept_id in payload.secondary_department_ids:
            if dept_id != target_user.department_id:
                dept_exists = db.query(models.Department).filter(models.Department.id == dept_id).first()
                if dept_exists:
                    db.add(models.UserDepartmentAssignment(
                        user_id=user_id,
                        department_id=dept_id,
                        assignment_type="secondary",
                    ))

    if payload.overseeing_department_ids is not None:
        valid_overseeing_ids = [did for did in payload.overseeing_department_ids if did]
        if valid_overseeing_ids:
            if target_user.department_id not in valid_overseeing_ids:
                target_user.department_id = valid_overseeing_ids[0]

        db.query(models.UserDepartmentAssignment).filter(
            models.UserDepartmentAssignment.user_id == user_id,
            models.UserDepartmentAssignment.assignment_type == "overseeing",
        ).delete(synchronize_session=False)

        for dept_id in valid_overseeing_ids:
            if dept_id != target_user.department_id:
                dept_exists = db.query(models.Department).filter(models.Department.id == dept_id).first()
                if dept_exists:
                    db.add(models.UserDepartmentAssignment(
                        user_id=user_id,
                        department_id=dept_id,
                        assignment_type="overseeing",
                    ))

    db.commit()
    db.refresh(target_user)

    log_audit(
        db=db,
        action="DEPARTMENT_ASSIGNMENTS_UPDATED",
        target_scope=f"User #{target_user.id} ({target_user.full_name})",
        operation_details=f"Updated secondary/overseeing department assignments for {target_user.full_name}.",
        user=current_user,
    )

    return {
        "success": True,
        "message": f"Department assignments updated for {target_user.full_name}.",
        "user_id": target_user.id,
        "primary_department_id": target_user.department_id,
        "secondary_departments": [{"id": d.id, "name": d.name} for d in target_user.secondary_departments],
        "overseeing_departments": [{"id": d.id, "name": d.name} for d in target_user.overseeing_departments],
    }


@router.patch("/{user_id}/archive")
def archive_user(
    user_id: int,
    db: Session = Depends(get_db),
    current_user: models.UserAccount = Depends(get_current_user),
):
    """Archive an employee account (HR Personnel only)."""
    if current_user.role != "HR Personnel":
        raise HTTPException(status_code=403, detail="Only HR Personnel can archive accounts.")

    if current_user.id == user_id:
        raise HTTPException(status_code=400, detail="You cannot archive your own account.")

    user = db.query(models.UserAccount).filter(models.UserAccount.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found.")

    user.is_archived = True
    user.is_active = False
    db.commit()

    log_audit(
        db=db,
        action="USER_ARCHIVED",
        target_scope=f"User #{user.id} ({user.full_name})",
        operation_details=f"Deactivated and archived user account ({user.email}).",
        user=current_user,
    )

    return {"message": f"User '{user.full_name}' archived successfully.", "user_id": user_id}


@router.patch("/{user_id}/restore")
def restore_user(
    user_id: int,
    db: Session = Depends(get_db),
    current_user: models.UserAccount = Depends(get_current_user),
):
    """Restore an archived employee account (HR Personnel only)."""
    if current_user.role != "HR Personnel":
        raise HTTPException(status_code=403, detail="Only HR Personnel can restore accounts.")

    user = db.query(models.UserAccount).filter(models.UserAccount.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found.")

    # Enforce single Department Head constraint when restoring an archived account (LOG-03)
    if user.role == "Department Head" and user.department_id:
        existing_dh = (
            db.query(models.UserAccount)
            .filter(
                models.UserAccount.id != user_id,
                models.UserAccount.department_id == user.department_id,
                models.UserAccount.role == "Department Head",
                models.UserAccount.is_active == True,
                models.UserAccount.is_archived == False,
            )
            .first()
        )
        if existing_dh:
            raise HTTPException(
                status_code=400,
                detail=f"Cannot restore Department Head: {existing_dh.full_name} is currently the active Department Head for this department. Reassign or archive the current incumbent before restoring this account.",
            )

    user.is_archived = False
    user.is_active = True
    db.commit()

    log_audit(
        db=db,
        action="USER_RESTORED",
        target_scope=f"User #{user.id} ({user.full_name})",
        operation_details=f"Reactivated and restored user account ({user.email}).",
        user=current_user,
    )

    return {"message": f"User '{user.full_name}' restored successfully.", "user_id": user_id}


@router.patch("/me/password")
def change_own_password(
    payload: schemas.UserChangePassword,
    db: Session = Depends(get_db),
    current_user: models.UserAccount = Depends(get_current_user),
):
    """Change currently authenticated user's own password."""
    if not verify_password(payload.current_password, current_user.password_hash):
        raise HTTPException(status_code=400, detail="Current password does not match.")

    # SEC-06: Enforce full password complexity policy
    validate_password_complexity(payload.new_password)

    current_user.password_hash = hash_password(payload.new_password)
    db.commit()

    log_audit(
        db=db,
        action="PASSWORD_RESET_COMPLETED",
        target_scope=f"User #{current_user.id} ({current_user.email})",
        operation_details="Account credentials updated via authenticated profile security settings.",
        user=current_user,
    )

    return {"message": "Password updated successfully."}


@router.patch("/{user_id}/password")
def change_password(
    user_id: int,
    payload: schemas.UserChangePassword,
    db: Session = Depends(get_db),
    current_user: models.UserAccount = Depends(get_current_user),
):
    """Change authenticated user password."""
    if current_user.id != user_id and current_user.role != "HR Personnel":
        raise HTTPException(status_code=403, detail="Not authorized to change another user's password.")

    user = db.query(models.UserAccount).filter(models.UserAccount.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found.")

    if current_user.id == user_id:
        if not verify_password(payload.current_password, user.password_hash):
            raise HTTPException(status_code=400, detail="Current password does not match.")

    # SEC-06: Enforce full password complexity policy
    validate_password_complexity(payload.new_password)

    user.password_hash = hash_password(payload.new_password)
    db.commit()

    log_audit(
        db=db,
        action="PASSWORD_RESET_COMPLETED",
        target_scope=f"User #{user.id} ({user.email})",
        operation_details="Account credentials updated via authenticated profile security settings.",
        user=current_user,
    )

    return {"message": "Password updated successfully."}
