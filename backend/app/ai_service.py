import json
import logging
import urllib.request
import urllib.error
from typing import Dict, Any, List, Optional
from datetime import datetime, date, timedelta

from .config import settings
from . import models

logger = logging.getLogger("ai_service")

UNLOGGED_CRITERION_PLACEHOLDER = (
    "AI could not summarize this criterion because it was not part of the compiled DARs — "
    "please type your supervisory comment."
)

# Candidate models ranked by speed, quota efficiency, and availability
CANDIDATE_MODELS = [
    "gemini-flash-lite-latest",
    "gemini-3.1-flash-lite-preview",
    "gemini-3.1-flash-lite",
]


def _infer_criterion_ai_source(criterion: Dict[str, Any]) -> str:
    """
    Resolve which evidence stream informs a criterion's AI-drafted comment.
    Supports explicit `ai_source` set in the Evaluation Form Editor
    ('dar_tasks', 'attendance_dtr', 'manual', 'auto') and automatically infers
    the safest source for custom/legacy criteria when 'auto' or omitted.
    """
    explicit = str(criterion.get("ai_source") or "").strip().lower()
    if explicit in ("dar_tasks", "attendance_dtr", "manual"):
        return explicit

    combined = " ".join(
        [
            str(criterion.get("id") or ""),
            str(criterion.get("title") or ""),
            str(criterion.get("description") or ""),
        ]
    ).lower()

    if any(
        kw in combined
        for kw in (
            "attendance",
            "punctuality",
            "tardiness",
            "dtr",
            "report to work",
            "reports to work",
            "work schedule",
            "breaks",
        )
    ):
        return "attendance_dtr"

    if any(
        kw in combined
        for kw in (
            "attitude",
            "cooperation",
            "courtesy",
            "interpersonal",
            "teamwork",
            "demeanor",
            "behavior",
            "conduct",
            "ethics",
            "morale",
            "peer",
            "positive attitude",
        )
    ):
        return "manual"

    return "dar_tasks"


def build_six_month_dar_digest(
    dars: List[Any],
    today: Optional[date] = None,
) -> Dict[str, Any]:
    """
    Aggregates up to 6 months (183 days) of Daily Accomplishment Reports into a
    structured month-by-month digest so the entire 6-month contract period is
    represented fairly without dropping earlier months.
    """
    ref_today = today or datetime.utcnow().date()
    cutoff_date = ref_today - timedelta(days=183)

    in_window = [d for d in dars if getattr(d, "log_date", None) and d.log_date >= cutoff_date]
    used_all_fallback = False
    selected_dars = in_window
    if not selected_dars and dars:
        selected_dars = list(dars)
        used_all_fallback = True

    monthly_buckets: Dict[str, Dict[str, Any]] = {}
    total_tasks = 0
    total_hours = 0.0
    distinct_dates = set()
    category_counts: Dict[str, int] = {}

    # Sort ascending by log_date so chronological progression across the 6 months is clear
    sorted_dars = sorted(
        selected_dars,
        key=lambda d: getattr(d, "log_date", date.min) or date.min,
    )

    for d in sorted_dars:
        log_date = getattr(d, "log_date", None)
        if not log_date:
            continue
        distinct_dates.add(log_date)
        ym_key = log_date.strftime("%Y-%m")
        month_label = log_date.strftime("%b %Y")
        bucket = monthly_buckets.setdefault(
            ym_key,
            {
                "month_key": ym_key,
                "month_label": month_label,
                "days": set(),
                "task_count": 0,
                "hours": 0.0,
                "categories": {},
                "highlights": [],
                "_seen_highlights": set(),
            },
        )
        bucket["days"].add(log_date)

        raw_tasks = getattr(d, "tasks", None) or []
        if isinstance(raw_tasks, list):
            for t in raw_tasks:
                if not isinstance(t, dict):
                    continue
                total_tasks += 1
                hrs = float(t.get("hours") or 8.0)
                total_hours += hrs
                title = (t.get("title") or t.get("job_description") or "Assigned Duty").strip()
                work = (t.get("workAccomplished") or t.get("work_accomplished") or "").strip()
                cat = (t.get("category") or title or "General Support").strip()
                qty = (t.get("quantity") or "").strip()

                bucket["task_count"] += 1
                bucket["hours"] += hrs
                bucket["categories"][cat] = bucket["categories"].get(cat, 0) + 1
                category_counts[cat] = category_counts.get(cat, 0) + 1

                summary_piece = work if work else title
                if title and work and title.lower() not in work.lower():
                    summary_piece = f"{title} — {work}"
                if qty and qty.lower() not in summary_piece.lower():
                    summary_piece = f"{summary_piece} ({qty})"
                summary_piece = summary_piece[:160]
                norm = summary_piece.lower()
                if norm and norm not in bucket["_seen_highlights"] and len(bucket["highlights"]) < 5:
                    bucket["_seen_highlights"].add(norm)
                    bucket["highlights"].append(summary_piece)

    months_output = []
    for ym_key in sorted(monthly_buckets.keys()):
        b = monthly_buckets[ym_key]
        top_cats = [
            c for c, _ in sorted(b["categories"].items(), key=lambda x: x[1], reverse=True)[:3]
        ]
        months_output.append(
            {
                "month_key": b["month_key"],
                "month_label": b["month_label"],
                "active_days": len(b["days"]),
                "task_count": b["task_count"],
                "hours": round(b["hours"], 1),
                "top_categories": top_cats,
                "highlights": b["highlights"],
            }
        )

    top_overall_categories = [
        c for c, _ in sorted(category_counts.items(), key=lambda x: x[1], reverse=True)[:5]
    ]

    span_label = (
        f"{months_output[0]['month_label']} to {months_output[-1]['month_label']}"
        if len(months_output) >= 2
        else (months_output[0]["month_label"] if len(months_output) == 1 else "No logged months")
    )

    return {
        "window_days": 183,
        "used_all_fallback": used_all_fallback,
        "months_covered": len(months_output),
        "span_label": span_label,
        "total_dar_days": len(distinct_dates),
        "total_tasks": total_tasks,
        "total_hours": round(total_hours, 1),
        "top_categories": top_overall_categories,
        "months": months_output,
    }


def _build_attendance_criterion_comment(
    employee_name: str,
    attendance_stats: Optional[Dict[str, Any]],
) -> Dict[str, Any]:
    """Deterministic factual Attendance/DTR summary grounded in 6-month attendance logs."""
    if not attendance_stats:
        return {
            "comment": "",
            "status": "no_dar_data",
            "placeholder": UNLOGGED_CRITERION_PLACEHOLDER,
            "source": "no_attendance_data",
        }

    days_logged = int(attendance_stats.get("total_days_logged") or 0)
    punctuality_rate = attendance_stats.get("punctuality_rate", 100)
    late_days = int(attendance_stats.get("late_days") or 0)
    approved_leave = int(attendance_stats.get("approved_leave_days") or 0)
    ob_days = int(attendance_stats.get("ob_days") or 0)

    if days_logged == 0 and approved_leave == 0 and ob_days == 0:
        return {
            "comment": "",
            "status": "no_dar_data",
            "placeholder": UNLOGGED_CRITERION_PLACEHOLDER,
            "source": "no_attendance_data",
        }

    parts = []
    if days_logged > 0:
        late_phrase = (
            "with zero late arrivals recorded"
            if late_days == 0
            else f"with {late_days} recorded late arrival(s)"
        )
        parts.append(
            f"Logged {days_logged} attendance day(s) over the review period with a "
            f"{punctuality_rate}% on-time arrival rate ({late_phrase})."
        )
    if approved_leave > 0 or ob_days > 0:
        excused = []
        if approved_leave > 0:
            excused.append(f"{approved_leave} supervisor-approved leave day(s)")
        if ob_days > 0:
            excused.append(f"{ob_days} official business day(s)")
        parts.append(f"Recorded {' and '.join(excused)} with proper prior notice.")

    return {
        "comment": " ".join(parts).strip(),
        "status": "generated",
        "placeholder": None,
        "source": "attendance_dtr",
    }


def _build_fallback_dar_criterion_comment(
    criterion: Dict[str, Any],
    employee_name: str,
    department_name: str,
    monthly_digest: Dict[str, Any],
) -> str:
    """Criterion-specific deterministic fallback grounded strictly in the 6-month DAR digest."""
    cid = str(criterion.get("id") or "").lower()
    title = str(criterion.get("title") or "Criterion").strip()
    total_tasks = monthly_digest.get("total_tasks", 0)
    total_days = monthly_digest.get("total_dar_days", 0)
    span_label = monthly_digest.get("span_label", "the rating period")
    months_covered = monthly_digest.get("months_covered", 0)
    top_cats = monthly_digest.get("top_categories") or []
    cats_text = ", ".join(top_cats[:3]) if top_cats else f"{department_name} operational duties"

    sample_highlights = []
    for m in monthly_digest.get("months", []):
        for h in m.get("highlights", []):
            if h not in sample_highlights:
                sample_highlights.append(h)
            if len(sample_highlights) >= 2:
                break
        if len(sample_highlights) >= 2:
            break
    highlight_clause = (
        f" Key logged outputs include {'; '.join(sample_highlights)}."
        if sample_highlights
        else ""
    )

    if "knowledge" in cid or "knowledge" in title.lower():
        return (
            f"Demonstrated solid functional command of assigned duties across {months_covered} logged month(s) "
            f"({span_label}), completing {total_tasks} documented task(s) primarily in {cats_text}.{highlight_clause}"
        )
    if "quality" in cid or "quality" in title.lower():
        return (
            f"Maintained consistent work quality across {total_tasks} verified DAR deliverables spanning {total_days} "
            f"reporting day(s) ({span_label}), documenting tangible outputs in {cats_text}.{highlight_clause}"
        )
    if "initiative" in cid or "initiative" in title.lower():
        return (
            f"Demonstrated proactive engagement across {months_covered} month(s) ({span_label}) by executing "
            f"{total_tasks} documented task(s) covering {cats_text} in support of {department_name} operations."
        )
    if "dependab" in cid or "dependab" in title.lower():
        return (
            f"Consistently fulfilled assigned responsibilities across {total_days} active DAR reporting day(s) "
            f"({span_label}), reliably delivering {total_tasks} logged output(s) in {cats_text}."
        )
    return (
        f"Based on {total_tasks} compiled DAR task(s) across {total_days} reporting day(s) ({span_label}), "
        f"{employee_name} demonstrated relevant performance under {title} through documented outputs in {cats_text}."
    )


def generate_criterion_comments(
    employee_name: str,
    department_name: str,
    position: str,
    period: str,
    criteria: List[Dict[str, Any]],
    monthly_digest: Dict[str, Any],
    attendance_stats: Optional[Dict[str, Any]] = None,
    target_criterion_id: Optional[str] = None,
) -> Dict[str, Dict[str, Any]]:
    """
    Drafts editable per-criterion 'Comments:' grounded in 6 months of DARs and attendance records
    for any active EvaluationTemplate criteria array (including custom HR-edited criteria).
    Never fabricates comments for interpersonal/unlogged criteria — leaves them blank with placeholder.
    """
    results: Dict[str, Dict[str, Any]] = {}
    dar_criteria_to_draft: List[Dict[str, Any]] = []

    selected_criteria = [
        c for c in criteria
        if isinstance(c, dict) and c.get("id") and (not target_criterion_id or c.get("id") == target_criterion_id)
    ]

    for c in selected_criteria:
        cid = str(c["id"])
        source = _infer_criterion_ai_source(c)

        if source == "manual":
            results[cid] = {
                "comment": "",
                "status": "not_in_dar",
                "placeholder": UNLOGGED_CRITERION_PLACEHOLDER,
                "source": "manual_required",
            }
        elif source == "attendance_dtr":
            results[cid] = _build_attendance_criterion_comment(employee_name, attendance_stats)
        else:
            if monthly_digest.get("total_tasks", 0) == 0:
                results[cid] = {
                    "comment": "",
                    "status": "no_dar_data",
                    "placeholder": UNLOGGED_CRITERION_PLACEHOLDER,
                    "source": "no_dar_data",
                }
            else:
                dar_criteria_to_draft.append(c)

    if not dar_criteria_to_draft:
        return results

    api_key = settings.GEMINI_API_KEY.strip() if settings.GEMINI_API_KEY else ""
    if api_key:
        # Build concise 6-month chronological digest text
        month_lines = []
        for m in monthly_digest.get("months", []):
            cats = ", ".join(m.get("top_categories") or []) or "General"
            hl = " | ".join(m.get("highlights") or []) or "Standard logged tasks"
            month_lines.append(
                f"- {m['month_label']}: {m['task_count']} tasks across {m['active_days']} day(s) "
                f"({m['hours']} hrs) | Focus: {cats} | Deliverables: {hl}"
            )
        digest_text = "\n".join(month_lines)

        criteria_spec = [
            {
                "id": str(c["id"]),
                "title": str(c.get("title") or c["id"]),
                "description": str(c.get("description") or ""),
            }
            for c in dar_criteria_to_draft
        ]

        prompt = f"""
You are an evaluation assistant for Eastern Visayas State University (EVSU) helping a Department Head draft the "Comments:" line inside each criterion box of the official Employee Performance Rating form.

Employee: {employee_name} ({position or 'COS Personnel'})
Department: {department_name}
Evaluation Period: {period}
6-Month Compiled DAR Overview: {monthly_digest['total_tasks']} total tasks across {monthly_digest['total_dar_days']} reporting day(s), spanning {monthly_digest['span_label']}.

Month-by-Month 6-Month DAR Digest:
{digest_text}

Criteria to Summarize (JSON list):
{json.dumps(criteria_spec, ensure_ascii=False)}

Strict Rules:
1. For EACH criterion in the list above, write a concise 1 to 2 sentence formal, objective supervisory comment summarizing the employee's 6-month DAR performance specifically through the lens of that criterion's title and description.
2. Reference actual work patterns, recurring duties, or concrete deliverables from the 6-month digest above. Make each criterion's comment distinct and directly relevant to that criterion (do not repeat the exact same sentence across criteria).
3. NEVER invent facts, metrics, or interpersonal observations not supported by the DAR digest. If a criterion asks about something completely absent from the compiled DARs (e.g., personal demeanor, peer cooperation, or an unrelated specialty with zero matching tasks), set "supported": false and "comment": "".
4. Do NOT mention GPS, geotagging, or campus presence tracking.

Return strictly valid JSON with NO markdown formatting and NO backticks:
{{
  "comments": {{
    "<criterion_id>": {{
      "supported": true,
      "comment": "1-2 formal objective sentences..."
    }}
  }}
}}
"""
        payload = {
            "contents": [{"parts": [{"text": prompt}]}],
            "generationConfig": {
                "responseMimeType": "application/json",
                "temperature": 0.2,
            },
        }
        encoded_payload = json.dumps(payload).encode("utf-8")

        for model_name in CANDIDATE_MODELS:
            url = f"https://generativelanguage.googleapis.com/v1beta/models/{model_name}:generateContent?key={api_key}"
            req = urllib.request.Request(
                url,
                data=encoded_payload,
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            try:
                with urllib.request.urlopen(req, timeout=15) as resp:
                    result_raw = json.loads(resp.read().decode("utf-8"))
                    text_content = result_raw["candidates"][0]["content"]["parts"][0]["text"].strip()
                    parsed = json.loads(text_content)
                    comment_map = parsed.get("comments") if isinstance(parsed, dict) else None
                    if isinstance(comment_map, dict):
                        for c in dar_criteria_to_draft:
                            cid = str(c["id"])
                            entry = comment_map.get(cid)
                            if isinstance(entry, dict):
                                supported = entry.get("supported", True)
                                text_val = str(entry.get("comment") or "").strip()
                                if supported and text_val:
                                    results[cid] = {
                                        "comment": text_val,
                                        "status": "generated",
                                        "placeholder": None,
                                        "source": f"gemini_{model_name}",
                                    }
                                else:
                                    results[cid] = {
                                        "comment": "",
                                        "status": "not_in_dar",
                                        "placeholder": UNLOGGED_CRITERION_PLACEHOLDER,
                                        "source": f"gemini_{model_name}_not_in_dar",
                                    }
                            elif isinstance(entry, str) and entry.strip():
                                results[cid] = {
                                    "comment": entry.strip(),
                                    "status": "generated",
                                    "placeholder": None,
                                    "source": f"gemini_{model_name}",
                                }
                        # Ensure every requested DAR criterion got an entry
                        if all(str(c["id"]) in results for c in dar_criteria_to_draft):
                            logger.info(
                                f"Generated per-criterion AI comments via {model_name} for {employee_name} "
                                f"({len(dar_criteria_to_draft)} DAR criteria)."
                            )
                            return results
            except urllib.error.HTTPError as e:
                err_body = e.read().decode("utf-8", errors="ignore")[:200]
                logger.warning(f"Gemini criterion comments model {model_name} HTTP {e.code}: {err_body}")
                continue
            except Exception as e:
                logger.warning(f"Gemini criterion comments failed for {model_name}: {e}")
                continue

    # Deterministic fallback for any DAR criteria not populated by Gemini
    for c in dar_criteria_to_draft:
        cid = str(c["id"])
        if cid not in results:
            results[cid] = {
                "comment": _build_fallback_dar_criterion_comment(
                    c, employee_name, department_name, monthly_digest
                ),
                "status": "generated",
                "placeholder": None,
                "source": "deterministic_dar_digest",
            }

    return results


def generate_fallback_synthesis(
    employee_name: str,
    department_name: str,
    tasks_count: int,
    top_categories: List[str],
    attendance_stats: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """
    Deterministic institutional performance appraisal generator.
    Serves as an offline or quota fallback guaranteeing high-quality executive synthesis.
    """
    presence_rate = attendance_stats.get("campus_presence_rate", attendance_stats.get("punctuality_rate", 100)) if attendance_stats else 100
    arrival_rate = attendance_stats.get("punctuality_rate", 100) if attendance_stats else 100
    approved_leave_days = attendance_stats.get("approved_leave_days", 0) if attendance_stats else 0
    ob_days = attendance_stats.get("ob_days", 0) if attendance_stats else 0
    top_domains = ", ".join(top_categories[:3]) if top_categories else "institutional operational duties"

    leave_clause = ""
    if approved_leave_days > 0 or ob_days > 0:
        parts = []
        if approved_leave_days > 0:
            parts.append(f"{approved_leave_days} supervisor-verified Leave day(s)")
        if ob_days > 0:
            parts.append(f"{ob_days} Official Business day(s)")
        leave_clause = f" All missed campus days covered by {' and '.join(parts)} were duly approved and excused."

    narrative = (
        f"{employee_name} has delivered consistent, documented operational contributions to the {department_name} "
        f"at Eastern Visayas State University throughout the contracted service cycle. "
        f"With {tasks_count} verified daily accomplishment task records focused in {top_domains}, "
        f"a {presence_rate}% campus presence rate, and a {arrival_rate}% on-time arrival record, the employee demonstrates "
        f"high reliability, adherence to institutional standards, and strong support for university operations.{leave_clause}"
    )

    strengths = [
        f"Consistent task execution across {top_domains}",
        f"Demonstrated operational reliability with {presence_rate}% verified campus presence and {arrival_rate}% on-time arrival compliance",
        "Diligent adherence to daily accomplishment logging and photographic verification protocols",
    ]

    recommendations = [
        f"Continue expanding technical domain proficiencies within {department_name} operational workflows",
        "Maintain proactive coordination with immediate supervisor and peer personnel for cross-functional initiatives",
    ]

    return {
        "narrative_summary": narrative,
        "key_strengths": strengths,
        "recommendations": recommendations,
        "source": "deterministic_synthesis",
        "generated_at": datetime.utcnow().isoformat(),
    }


def generate_gemini_synthesis(
    employee_name: str,
    department_name: str,
    period: str,
    tasks: List[Dict[str, Any]],
    attendance_stats: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """
    Generates an executive narrative appraisal using the Google Gemini Flash API.
    Uses zero extra dependencies (standard library urllib) and requests structured JSON output.
    Falls back to deterministic synthesis upon error or missing API key.
    """
    api_key = settings.GEMINI_API_KEY.strip() if settings.GEMINI_API_KEY else ""

    # Aggregate categories for fallback or prompt context
    category_counts: Dict[str, int] = {}
    for t in tasks:
        cat = (t.get("category") or t.get("title") or "General Duty").strip()
        category_counts[cat] = category_counts.get(cat, 0) + 1
    sorted_cats = [c for c, _ in sorted(category_counts.items(), key=lambda x: x[1], reverse=True)]

    if not api_key:
        logger.info("GEMINI_API_KEY not configured. Using deterministic synthesis.")
        return generate_fallback_synthesis(
            employee_name=employee_name,
            department_name=department_name,
            tasks_count=len(tasks),
            top_categories=sorted_cats,
            attendance_stats=attendance_stats,
        )

    # Format sample of up to 15 distinct tasks for token efficiency
    sampled_tasks_desc = []
    seen = set()
    for t in tasks:
        title = t.get("title") or t.get("job_description") or "Operational Duty"
        work = t.get("work") or t.get("workAccomplished") or ""
        qty = t.get("quantity") or ""
        line = f"- {title}: {work} ({qty})" if qty else f"- {title}: {work}"
        if line not in seen:
            seen.add(line)
            sampled_tasks_desc.append(line)
        if len(sampled_tasks_desc) >= 15:
            break

    tasks_text = "\n".join(sampled_tasks_desc) if sampled_tasks_desc else "Standard campus operational assignments fulfilled."

    presence_rate = attendance_stats.get("campus_presence_rate", attendance_stats.get("punctuality_rate", 100)) if attendance_stats else 100
    punctuality_rate = attendance_stats.get("punctuality_rate", 100) if attendance_stats else 100
    late_days = attendance_stats.get("late_days", 0) if attendance_stats else 0
    days_logged = attendance_stats.get("total_days_logged", len(tasks)) if attendance_stats else len(tasks)
    approved_leave_days = attendance_stats.get("approved_leave_days", 0) if attendance_stats else 0
    sick_days = attendance_stats.get("sick_leave_days", 0) if attendance_stats else 0
    vacation_days = attendance_stats.get("vacation_leave_days", 0) if attendance_stats else 0
    emergency_days = attendance_stats.get("emergency_leave_days", 0) if attendance_stats else 0
    ob_days = attendance_stats.get("ob_days", 0) if attendance_stats else 0

    prompt = f"""
You are an executive evaluator for Eastern Visayas State University (EVSU).
Review the following Contract of Service (COS) personnel performance records for the term: {period}.

Employee Name: {employee_name}
Department / Office: {department_name}
Total Verified Daily Accomplishment Reports (DAR): {len(tasks)} logged tasks
Supplementary Campus Presence Monitoring: {presence_rate}% verified campus presence, {punctuality_rate}% after-grace on-time arrival rate, {days_logged} campus day(s) logged, {late_days} late arrival(s).
Supervisor-Verified Excused Days (Do NOT treat these as unexcused absences): {approved_leave_days} Approved Leave day(s) (Sick: {sick_days}d, Vacation: {vacation_days}d, Emergency: {emergency_days}d), {ob_days} Official Business day(s).

Sample Accomplished Tasks & Deliverables:
{tasks_text}

Instructions:
1. Formulate a 2 to 3 sentence formal, professional Executive Performance Appraisal summarizing the employee's demonstrated competency, work output, and dedication to university service.
2. Extract 3 specific Key Demonstrated Competencies / Strengths based directly on their completed tasks.
3. Formulate 2 constructive Growth Recommendations for their upcoming contract renewal term.

You MUST return strictly valid JSON matching this exact structure with NO markdown formatting, NO backticks:
{{
  "narrative_summary": "2-3 formal sentences providing the executive appraisal.",
  "key_strengths": ["Competency 1", "Competency 2", "Competency 3"],
  "recommendations": ["Recommendation 1", "Recommendation 2"]
}}
"""

    payload = {
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": {
            "responseMimeType": "application/json",
            "temperature": 0.2,
        },
    }
    encoded_payload = json.dumps(payload).encode("utf-8")

    for model_name in CANDIDATE_MODELS:
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model_name}:generateContent?key={api_key}"
        req = urllib.request.Request(
            url,
            data=encoded_payload,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=12) as resp:
                result_raw = json.loads(resp.read().decode("utf-8"))
                text_content = result_raw["candidates"][0]["content"]["parts"][0]["text"].strip()
                parsed = json.loads(text_content)

                if "narrative_summary" in parsed and "key_strengths" in parsed:
                    parsed["source"] = f"gemini_{model_name}"
                    parsed["generated_at"] = datetime.utcnow().isoformat()
                    logger.info(f"Successfully generated Gemini synthesis via {model_name} for employee {employee_name}.")
                    return parsed
        except urllib.error.HTTPError as e:
            err_body = e.read().decode("utf-8", errors="ignore")[:200]
            logger.warning(f"Gemini API model {model_name} returned HTTP {e.code}: {err_body}")
            continue
        except Exception as e:
            logger.warning(f"Gemini API request failed for {model_name}: {e}")
            continue

    logger.warning("All Gemini candidate models failed or returned non-JSON. Falling back to deterministic synthesis.")
    return generate_fallback_synthesis(
        employee_name=employee_name,
        department_name=department_name,
        tasks_count=len(tasks),
        top_categories=sorted_cats,
        attendance_stats=attendance_stats,
    )


def synthesize_and_cache_renewal_dar(
    db_session_factory,
    employee_id: int,
    renewal_id: int,
) -> None:
    """
    Background worker task executed once when an employee confirms their renewal intent.
    Synthesizes DAR portfolio with Google Gemini and writes the result to RenewalApplication.ai_synthesis.
    Ensures 0 recurring token consumption on subsequent views.
    """
    db = db_session_factory()
    try:
        emp = db.query(models.UserAccount).filter(models.UserAccount.id == employee_id).first()
        renewal = db.query(models.RenewalApplication).filter(models.RenewalApplication.id == renewal_id).first()

        if not emp or not renewal:
            logger.error(f"Cannot synthesize DAR: Employee #{employee_id} or Renewal #{renewal_id} not found.")
            return

        # Fetch DARs for this employee
        dars = (
            db.query(models.DailyAccomplishmentReport)
            .filter(models.DailyAccomplishmentReport.user_id == employee_id)
            .order_by(models.DailyAccomplishmentReport.log_date.desc())
            .all()
        )

        tasks_list = []
        for d in dars:
            raw_tasks = d.tasks or []
            if isinstance(raw_tasks, list):
                for t in raw_tasks:
                    if isinstance(t, dict):
                        title = (t.get("title") or t.get("job_description") or "Assigned Task").strip()
                        work = (t.get("workAccomplished") or t.get("work_accomplished") or "").strip()
                        cat = (t.get("category") or "General Support").strip()
                        qty = (t.get("quantity") or "").strip()
                        tasks_list.append({
                            "title": title,
                            "work": work,
                            "category": cat,
                            "quantity": qty,
                            "date": str(d.log_date),
                        })

        # Fetch attendance stats
        from .routers.attendance import get_employee_attendance_stats
        att_stats = None
        try:
            att_stats = get_employee_attendance_stats(employee_id=employee_id, db=db, current_user=emp)
        except Exception as e:
            logger.warning(f"Could not compute attendance stats for employee #{employee_id}: {e}")

        dept_name = emp.department.name if emp.department else "Academic / Administrative Unit"
        period = renewal.period or "Current Term"

        # Generate synthesis (Gemini with automatic fallback)
        synthesis = generate_gemini_synthesis(
            employee_name=emp.full_name,
            department_name=dept_name,
            period=period,
            tasks=tasks_list,
            attendance_stats=att_stats,
        )

        # Cache permanently in RenewalApplication
        renewal.ai_synthesis = synthesis
        db.add(renewal)
        db.commit()
        logger.info(f"Cached AI DAR synthesis for Renewal #{renewal_id} (Employee #{employee_id}).")

    except Exception as e:
        logger.error(f"Error during background DAR synthesis for employee #{employee_id}: {e}", exc_info=True)
        db.rollback()
    finally:
        db.close()


def generate_fallback_prediction(
    context_type: str = "evaluation",
    current_text: str = "",
    field_name: str = "strengths",
    employee_role: str = "COS Personnel",
    department: str = "Academic Affairs",
    dimension_scores: Optional[Dict[str, Any]] = None,
    item_context: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Deterministic predictive text generator when API is offline or latency threshold is reached.
    Guarantees formal civil-service phrased completions and contextual suggestion chips.
    """
    text_lower = current_text.lower().strip()
    role_lower = (employee_role or "").lower()
    
    if context_type == "dar":
        ctx_lower = (item_context or "").lower()
        chips = [
            "conducted routine maintenance and operational verification",
            "assisted campus personnel with technical requirements",
            "prepared official documentation and verified deliverables",
            "updated institutional records and digital filing systems",
        ]
        if len(text_lower) < 3:
            ghost = ""
        elif "notification" in text_lower or "notification" in ctx_lower:
            if text_lower.endswith("to") or text_lower.endswith("and"):
                ghost = " ensure reliable real-time delivery and system alert responsiveness."
            elif text_lower.endswith("in"):
                ghost = " dispatching urgent campus advisories and system notices."
            else:
                ghost = " and verified alert delivery across all designated user groups."
        elif "test" in text_lower or "test" in ctx_lower:
            if text_lower.endswith("to") or text_lower.endswith("and"):
                ghost = " validate all software execution workflows and log defect resolutions."
            elif text_lower.endswith("in"):
                ghost = " executing comprehensive system regression and integration test runs."
            else:
                ghost = " and documented all test scenarios and resolution logs."
        elif "system" in text_lower or "module" in text_lower or "system" in ctx_lower or "software" in ctx_lower:
            if text_lower.endswith("to") or text_lower.endswith("and"):
                ghost = " optimize operational performance and ensure integration stability."
            elif text_lower.endswith("in"):
                ghost = " coordinating feature enhancements with departmental requirements."
            else:
                ghost = " and verified seamless integration with existing institutional databases."
        elif "report" in text_lower or "document" in text_lower or "file" in text_lower:
            if text_lower.endswith("to") or text_lower.endswith("and"):
                ghost = " prepare complete records for supervisory endorsement and archiving."
            else:
                ghost = " and compiled all supporting attachments for official review."
        elif "instructor" in role_lower or "faculty" in role_lower or "teacher" in role_lower:
            if text_lower.endswith("completed") or text_lower.endswith("prepared"):
                ghost = " instructional modules and conducted student academic assessments."
            elif text_lower.endswith("and"):
                ghost = " updated student grading records and course learning materials."
            else:
                ghost = " in preparation for upcoming departmental class sessions and laboratory activities."
        elif "lab" in role_lower or "custodian" in role_lower or "technician" in role_lower or "it" in role_lower:
            if text_lower.endswith("completed") or text_lower.endswith("performed"):
                ghost = " workstation diagnostics, software installations, and laboratory cable checks."
            elif text_lower.endswith("and"):
                ghost = " secured all departmental hardware and laboratory inventory before checkout."
            else:
                ghost = " to maintain operational readiness across computer laboratory terminals."
        elif text_lower.endswith("completed") or text_lower.endswith("performed"):
            ghost = " routine maintenance and inspection of assigned departmental facilities."
        elif text_lower.endswith("assisted") or text_lower.endswith("coordinated with"):
            ghost = " faculty members and colleagues regarding operational task requirements."
        elif text_lower.endswith("and"):
            ghost = " verified task deliverables for compliance with institutional standards."
        elif text_lower.endswith("in"):
            ghost = " executing daily operational responsibilities and assigned targets."
        elif text_lower.endswith("to"):
            ghost = " support departmental operational requirements in a timely manner."
        else:
            ghost = " and verified task deliverables for compliance with departmental targets."
    elif context_type in ("sick_leave", "emergency_leave", "vacation_leave", "leave"):
        chips = [
            "unable to report for duty due to medical consultation and recovery",
            "attending to an urgent family matter with pending deliverables turned over",
            "scheduled personal leave with department head coordination",
        ]
        if len(text_lower) < 3:
            ghost = ""
        elif "medical" in text_lower or "fever" in text_lower or "doctor" in text_lower or "sick" in text_lower:
            ghost = " and will submit a medical certificate upon return to campus."
        elif "family" in text_lower or "emergency" in text_lower:
            ghost = " with urgent tasks endorsed to departmental colleagues during absence."
        elif text_lower.endswith("and"):
            ghost = " confirm task coverage with the immediate supervisor."
        elif text_lower.endswith("to"):
            ghost = " recover and resume regular assigned campus duties promptly."
        else:
            ghost = " with supervisor notice and handover of time-sensitive tasks."
    elif context_type == "leave_review":
        chips = [
            "approved; verified as an excused absence with supervisor acknowledgement",
            "endorsed; supporting documentation noted in attendance records",
            "disapproved due to insufficient documentation or overlapping schedule",
        ]
        if len(text_lower) < 3:
            ghost = ""
        elif "approved" in text_lower or "endorsed" in text_lower:
            ghost = " and recorded as a supervisor-verified excused absence."
        elif "disapproved" in text_lower or "reject" in text_lower:
            ghost = " due to insufficient supporting justification or scheduling conflict."
        else:
            ghost = " and noted in the employee's verified attendance record."
    elif context_type == "official_business":
        chips = [
            "represent university in designated official capacity",
            "attend official campus coordination conference",
            "submit Certificate of Appearance upon return",
        ]
        if len(text_lower) < 3:
            ghost = ""
        elif text_lower.endswith("and"):
            ghost = " submit Certificate of Appearance along with post-activity documentation."
        elif text_lower.endswith("to"):
            ghost = " represent the university in the designated official capacity and proceedings."
        else:
            ghost = " with official travel order endorsed for administrative filing."
    elif context_type == "ob_review":
        chips = [
            "endorsed subject to Certificate of Appearance submission",
            "approved with designated academic class coverage",
        ]
        if len(text_lower) < 3:
            ghost = ""
        elif "approved" in text_lower or "endorsed" in text_lower:
            ghost = " subject to class coverage coordination and submission of Certificate of Appearance."
        elif text_lower.endswith("and"):
            ghost = " ensure all off-campus proceedings are fully documented in the travel report."
        elif text_lower.endswith("to"):
            ghost = " participate in the designated official institutional engagement."
        else:
            ghost = " endorsed for official business travel in accordance with university policy."
    elif context_type == "leave":
        chips = []
        if len(text_lower) < 3:
            ghost = ""
        elif "medical" in text_lower or "doctor" in text_lower or "clinic" in text_lower:
            ghost = " consultation and prescribed medical rest as advised by physician."
        elif "family" in text_lower or "emergency" in text_lower:
            ghost = " emergency requiring personal presence and immediate attention."
        elif "personal" in text_lower or "official" in text_lower:
            ghost = " administrative appointments with prior notice to immediate supervisor."
        elif text_lower.endswith("and"):
            ghost = " will resume all contracted duties promptly upon completion."
        elif text_lower.endswith("to"):
            ghost = " attend to urgent personal obligations with supervisor notice."
        else:
            ghost = " with formal notice submitted to Department Head for official review."
    elif context_type == "fast_track":
        chips = []
        if len(text_lower) < 3:
            ghost = ""
        elif "incompetence" in text_lower or "poor" in text_lower:
            ghost = " and persistent inability to meet contracted departmental deliverables."
        elif "deliverables" in text_lower or "abandonment" in text_lower:
            ghost = " and failure to fulfill required daily accomplishment deliverables on time."
        elif "insubordination" in text_lower or "conduct" in text_lower:
            ghost = " in violation of established institutional service codes and guidelines."
        elif "attendance" in text_lower or "absence" in text_lower or "tardiness" in text_lower:
            ghost = " due to repeated unauthorized absences and tardiness across rating cycle."
        elif text_lower.endswith("and"):
            ghost = " documented failure to improve despite prior supervisory counsel."
        elif text_lower.endswith("to"):
            ghost = " fulfill essential contractual duties and departmental operational standards."
        else:
            ghost = " substantiated by verifiable departmental documentation and supervisory review."
    elif context_type == "leave_review":
        chips = []
        if len(text_lower) < 3:
            ghost = ""
        elif "approved" in text_lower or "favorable" in text_lower or "endorsed" in text_lower:
            ghost = " subject to submission of supporting documentation and operational task handover."
        elif "coverage" in text_lower or "substitute" in text_lower:
            ghost = " provided class coverage and duties are coordinated with designated departmental personnel."
        elif "disapproved" in text_lower or "reject" in text_lower or "denied" in text_lower:
            ghost = " due to critical departmental operational schedule and pending university deliverables."
        elif text_lower.endswith("and"):
            ghost = " endorsed for administrative filing in official departmental attendance records."
        elif text_lower.endswith("to"):
            ghost = " ensure uninterrupted departmental services during the specified absence window."
        else:
            ghost = " with verified operational coverage and compliance with university attendance policies."
    elif context_type == "hr_renewal":
        chips = []
        if len(text_lower) < 3:
            ghost = ""
        elif "renew" in text_lower or "approved" in text_lower or "endorsed" in text_lower:
            ghost = " based on verified satisfactory performance rating and department head endorsement."
        elif "non-renewal" in text_lower or "conclude" in text_lower or "offboard" in text_lower:
            ghost = " finalized; university clearance checklist and separation workflow initiated in HR records."
        elif "condition" in text_lower or "subject to" in text_lower:
            ghost = " fulfillment of updated institutional requirements and supervisory compliance review."
        elif text_lower.endswith("and"):
            ghost = " official contract resolution forwarded for administrative sign-off and archival."
        elif text_lower.endswith("to"):
            ghost = " facilitate seamless contract continuity for the upcoming operational cycle."
        else:
            ghost = " in accordance with Eastern Visayas State University contract-of-service guidelines."
    elif context_type == "exit_reason":
        chips = []
        if len(text_lower) < 3:
            ghost = ""
        elif "graduate" in text_lower or "study" in text_lower or "studies" in text_lower or "master" in text_lower:
            ghost = " commitments and academic advancement requiring full-time personal focus."
        elif "career" in text_lower or "opportunity" in text_lower or "industry" in text_lower or "transition" in text_lower:
            ghost = " and professional growth opportunities in an external institutional sector."
        elif "relocat" in text_lower or "family" in text_lower:
            ghost = " and family obligations outside the campus geographic service area."
        elif "health" in text_lower or "medical" in text_lower or "personal" in text_lower:
            ghost = " considerations requiring an extended hiatus from regular contracted service."
        elif text_lower.endswith("and"):
            ghost = " expressing sincere appreciation for the professional service opportunity with EVSU."
        elif text_lower.endswith("to"):
            ghost = " pursue external professional development and advanced career objectives."
        else:
            ghost = " to pursue external opportunities with formal gratitude to the university."
    else:
        # Evaluation mode (Supervisor rubric qualitative comments)
        chips = [
            "consistently delivers high quality operational outputs",
            "demonstrates proactive initiative in assigned tasks",
            "adheres strictly to institutional procedures and deadlines",
            "maintains effective collaboration with faculty and peers",
        ]
        
        # Check scores context if provided
        scores = dimension_scores or {}
        attendance_score = scores.get("attendance", 6)
        has_negative_cue = any(
            w in text_lower
            for w in (
                "not ",
                "never",
                "lazy",
                "poor",
                "slow",
                "lack",
                "late",
                "absent",
                "fail",
                "weak",
                "needs improvement",
                "inconsistent",
                "uncooperative",
                "missed",
                "delay",
            )
        )
        has_condition_cue = any(
            w in text_lower
            for w in ("condition", "however", "provided", "subject to", "must improve", "needs to")
        )

        if len(text_lower) < 3:
            ghost = ""
        elif has_negative_cue:
            if text_lower.endswith("not") or text_lower.endswith("never"):
                ghost = " consistently meeting assigned deadlines and departmental quality standards."
            elif text_lower.endswith("in") or text_lower.endswith("on"):
                ghost = " fulfilling scheduled deliverables and requires closer supervisory monitoring."
            elif text_lower.endswith("to"):
                ghost = " correct recurring workflow delays and follow institutional service standards."
            elif text_lower.endswith("and"):
                ghost = " requires documented corrective action to meet expected performance benchmarks."
            else:
                ghost = " and requires closer supervisory follow-up to meet departmental targets."
        elif has_condition_cue:
            if text_lower.endswith("to"):
                ghost = " consistently submit verified accomplishment logs on schedule next cycle."
            elif text_lower.endswith("and"):
                ghost = " maintain strict compliance with attendance and deliverable cutoffs."
            else:
                ghost = " contingent upon timely submission of daily outputs and punctuality improvement."
        elif "initiative" in text_lower or text_lower.endswith("initiative in"):
            ghost = " proactively solving departmental challenges and supporting team goals."
        elif "dependability" in text_lower or text_lower.endswith("dependable in"):
            ghost = " carrying out instructions and completing assignments on schedule."
        elif "attendance" in text_lower or text_lower.endswith("attendance"):
            if attendance_score <= 4:
                ghost = " with opportunities for focused improvement in punctuality and time management."
            else:
                ghost = " with commendable punctuality and consistent schedule adherence."
        elif text_lower.endswith("and"):
            ghost = " maintaining positive professional collaboration across all assignments."
        elif text_lower.endswith("in"):
            ghost = " delivering high-quality task outputs within required turnaround windows."
        elif text_lower.endswith("to"):
            ghost = " uphold institutional operational excellence and departmental support."
        else:
            ghost = " with reliable task execution and consistent adherence to office standards."

    return {
        "ghost_text": ghost,
        "suggestion_chips": chips[:3],
        "source": "deterministic_rules",
    }


def _strip_typed_overlap(current_text: str, raw_ghost: str) -> str:
    """Remove echoed typed prefix or trailing word overlap from model completions."""
    ghost = (raw_ghost or "").strip()
    if not ghost:
        return ""

    cur_trimmed = (current_text or "").strip()
    if cur_trimmed:
        if ghost.lower().startswith(cur_trimmed.lower()):
            ghost = ghost[len(cur_trimmed) :].lstrip(" ,")
        else:
            cur_words = cur_trimmed.split()
            ghost_words = ghost.split()
            max_k = min(4, len(cur_words), len(ghost_words))
            for k in range(max_k, 0, -1):
                if [w.lower() for w in cur_words[-k:]] == [w.lower() for w in ghost_words[:k]]:
                    ghost = " ".join(ghost_words[k:]).strip()
                    break

    if not ghost:
        return ""
    if current_text.endswith((" ", "\n")) or ghost[0] in ",.;:":
        return ghost
    return " " + ghost


def generate_predictive_completion(
    context_type: str = "evaluation",
    current_text: str = "",
    field_name: str = "strengths",
    employee_role: str = "COS Personnel",
    department: str = "Academic Affairs",
    dimension_scores: Optional[Dict[str, Any]] = None,
    recent_tasks: Optional[List[str]] = None,
    item_context: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Predictive text autocomplete and chip generator using Gemini Flash Lite with instant deterministic fallback.
    """
    api_key = settings.GEMINI_API_KEY.strip() if settings.GEMINI_API_KEY else ""
    fallback = generate_fallback_prediction(
        context_type=context_type,
        current_text=current_text,
        field_name=field_name,
        employee_role=employee_role,
        department=department,
        dimension_scores=dimension_scores,
        item_context=item_context,
    )

    if not current_text or len(current_text.strip()) < 3:
        return {
            "ghost_text": "",
            "suggestion_chips": [],
            "source": "empty_input",
        }

    if not api_key:
        return fallback

    scores_str = json.dumps(dimension_scores) if dimension_scores else "Standard Universal Criteria"
    tasks_str = ", ".join(recent_tasks[:5]) if recent_tasks else "Standard campus operational assignments"

    context_descriptions = {
        "evaluation": "Official Performance Appraisal Qualitative Evaluation (Strengths / Areas for Improvement)",
        "dar": "Employee Daily Accomplishment Report (DAR) Work Deliverables Entry",
        "sick_leave": "COS Employee Sick Leave Justification (Medical / Health Absence Verification)",
        "vacation_leave": "COS Employee Vacation Leave Request Justification",
        "emergency_leave": "COS Employee Emergency Leave Justification (Urgent Personal / Family Matter)",
        "leave": "COS Employee Leave or Official Business Request Justification",
        "leave_review": "Department Head Supervisory Leave Verification and Acknowledgement Notes",
        "official_business": "Employee Official Business (OB) Slip / Local Campus Travel Justification (COA Res. No. 2021-044)",
        "ob_review": "Department Head Supervisory Official Business (OB) Endorsement",
        "fast_track": "Official Supervisory Recommendation for Contract Non-Renewal / Performance Non-Compliance Justification",
        "hr_renewal": "HRMO Administrative Contract Finalization and Renewal Resolution Official Remarks",
        "exit_reason": "COS Employee Voluntary Non-Renewal of Contract Statement / Exit Reason",
    }
    ctx_desc = context_descriptions.get(context_type, context_descriptions["evaluation"])

    prompt = f"""
You are an AI inline predictive text engine for Eastern Visayas State University (EVSU).
Predict ONLY the immediate continuation words that follow AFTER the user's current text.

Context: {ctx_desc}
Field Name: {field_name}
Employee Role: {employee_role}
Department: {department}
Evaluation Criteria Scores: {scores_str}
Recent Accomplishment Deliverables: {tasks_str}
Specific Request / Case Details: {item_context or 'None specified'}

Current Text Typed By User:
"{current_text}"

Rules:
1. "ghost_text": Predict ONLY the immediate next 5 to 10 words that naturally continue the exact ending of Current Text.
   - Maintain a formal, objective Philippine Civil Service / State University tone that matches the sentiment of Current Text (positive, conditional, or negative/constructive).
   - Strictly honor the specific context:
     * For Overtime / Overtime Review: Focus on the specific stated deliverables (e.g. testing, laboratory setups, student support), evening or weekend duty tasks, campus night safety, and checkout protocols. NEVER suggest absence, leave of absence, or medical phrases.
     * For Leave / Leave Review: Focus on absence handover, coverage arrangements, medical consultation, and return to duty.
     * For Official Business: Focus on off-campus university representation, seminars, conferences, and travel documentation.
     * For DAR: Align with the employee's specific role (instructional tasks, IT laboratory maintenance, clerical filing, utility work).
   - NEVER repeat or echo any words from Current Text inside "ghost_text". Start directly with the continuation word (or punctuation).

Return strictly valid JSON:
{{
  "ghost_text": "..."
}}
"""

    payload = {
        "contents": [{"role": "user", "parts": [{"text": prompt}]}],
        "generationConfig": {
            "response_mime_type": "application/json",
            "temperature": 0.25,
            "max_output_tokens": 60,
        },
    }

    req_data = json.dumps(payload).encode("utf-8")
    for idx, model_name in enumerate(CANDIDATE_MODELS):
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model_name}:generateContent?key={api_key}"
        req = urllib.request.Request(
            url,
            data=req_data,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            timeout_sec = 2.5 if idx == 0 else 3.0
            with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
                data = json.loads(resp.read().decode("utf-8"))
                text_part = data["candidates"][0]["content"]["parts"][0]["text"]
                parsed = json.loads(text_part.strip())
                ghost = _strip_typed_overlap(current_text, parsed.get("ghost_text", ""))
                chips = parsed.get("suggestion_chips", [])
                if not isinstance(chips, list) or len(chips) == 0:
                    chips = fallback["suggestion_chips"]
                return {
                    "ghost_text": ghost or fallback["ghost_text"],
                    "suggestion_chips": [str(c).strip() for c in chips[:3]],
                    "source": model_name if ghost else "deterministic_rules",
                }
        except Exception as e:
            logger.debug(f"Predictive text call failed for model {model_name}: {e}")
            continue

    return fallback
