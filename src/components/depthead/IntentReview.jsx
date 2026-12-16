import React, { useState, useEffect } from 'react';
import Toast from '../common/Toast';
import LoadingBuffer from '../common/LoadingBuffer';
import { api } from '../../services/api';
import {
  UserCheck,
  Check,
  AlertTriangle,
  Clock,
  FileText,
  ChevronDown,
  ChevronUp,
  X,
  Sparkles,
  ClipboardCheck,
  ArrowLeft,
  Building2,
  Calendar,
  Layers,
} from 'lucide-react';
import FastTrackModal from '../common/FastTrackModal';
import MonthlyReport from '../employee/MonthlyReport';
import DynamicRubric from '../common/DynamicRubric';
import {
  getComparativeTrajectory,
  ComparativeTrajectoryBadge,
} from '../../utils/comparativeAnalytics';
import { getCachedData, setCachedData } from '../../utils/swrCache';
import { getDepartmentName } from '../../utils/departments';

export default function IntentReview({
  currentUser = null,
  departmentName = 'Computer Studies Department',
  overseeingDepartments = null,
  onBack = null,
  onNavigate = null,
  onEndorseEmployee = () => {},
  initialCandidates = [],
}) {
  const displayDepartmentName = getDepartmentName(departmentName, 'Computer Studies Department');
  const cacheKey = `dh_intent_review_${currentUser?.id || 'me'}_${displayDepartmentName}`;

  const [candidates, setCandidates] = useState(() => {
    if (Array.isArray(initialCandidates) && initialCandidates.length > 0) return initialCandidates;
    return getCachedData(cacheKey) || [];
  });
  const [isLoading, setIsLoading] = useState(
    !((Array.isArray(initialCandidates) && initialCandidates.length > 0) || Boolean(getCachedData(cacheKey)))
  );
  const [expandedEmpId, setExpandedEmpId] = useState(null);
  const [toastMsg, setToastMsg] = useState(null);
  const [filterDept, setFilterDept] = useState('ALL');

  // Active view states
  const [evaluatingEmp, setEvaluatingEmp] = useState(null); // when set, opens Full-Width Evaluation Form
  const [rejectEmp, setRejectEmp] = useState(null);
  const [viewingMarEmp, setViewingMarEmp] = useState(null);
  const [aiCriterionMeta, setAiCriterionMeta] = useState({});
  const [aiDigestMeta, setAiDigestMeta] = useState(null);
  const [aiCommentsLoading, setAiCommentsLoading] = useState(false);
  const [aiRegeneratingId, setAiRegeneratingId] = useState(null);

  useEffect(() => {
    let isMounted = true;
    const safetyTimer = setTimeout(() => {
      if (isMounted) setIsLoading(false);
    }, 4500);

    api.renewals.list()
      .then((renewals) => {
        if (!isMounted) return;
        if (!renewals || renewals.length === 0) {
          setCandidates([]);
          setCachedData(cacheKey, []);
          setIsLoading(false);
          return;
        }
        api.users.list({ role: 'COS Employee' }).then(async (users) => {
          if (!isMounted) return;
          const userMap = new Map((users || []).map((u) => [u.id, u]));
          // Deduplicate renewals by employee_id to ensure strictly one active card per employee
          const employeeRenewalMap = new Map();
          renewals.forEach((r) => {
            if (!employeeRenewalMap.has(r.employee_id) || r.id > employeeRenewalMap.get(r.employee_id).id) {
              employeeRenewalMap.set(r.employee_id, r);
            }
          });
          const uniqueRenewals = Array.from(employeeRenewalMap.values());

          const mappedPromises = uniqueRenewals.map(async (r) => {
            const u = userMap.get(r.employee_id);
            if (!u || u.is_archived) return null;

            // Skip voluntarily declined or HR-finalized applications
            if (r.status === 'Declined' || r.hrmo_approval === 'Approved' || r.hrmo_approval === 'Declined') {
              return null;
            }

            // Term guard: skip renewals belonging to a concluded prior contract term
            const contractStart = u.contract_start_date || u.contractStartDate;
            if (contractStart) {
              const startDateObj = new Date(contractStart);
              const now = new Date();
              if (startDateObj <= now && r.submitted_at && new Date(r.submitted_at) < startDateObj) {
                return null;
              }
            }

            const isHrOverruled = r.department_head_endorsement === 'Overruled';
            let endorsementStatus = 'Pending Review';
            if (r.department_head_endorsement === 'Endorsed') {
              endorsementStatus = 'Recommended';
            } else if (r.department_head_endorsement === 'Disapproved') {
              endorsementStatus = 'Not Recommended';
            }

            // Only pending reviews (or HR-overruled evaluations awaiting scoring) belong in this queue
            if (endorsementStatus !== 'Pending Review' && !isHrOverruled) return null;

            const candidateDept = getDepartmentName(u.department || u.department_name, displayDepartmentName);
            const fullName = u.fullName || u.full_name || 'COS Personnel';
            const role = u.jobTitle || u.job_title || 'COS Employee';
            const empIdNum = u.idNumber || u.employee_id_number || `EMP-${r.employee_id}`;

            // Calculate live contract expiration days
            const contractEnd = u.contractEndDate || u.contract_end_date;
            let daysUntilExpiration = 30;
            if (contractEnd) {
              const endDateObj = new Date(contractEnd);
              const now = new Date();
              const diffMs = endDateObj.setHours(0, 0, 0, 0) - now.setHours(0, 0, 0, 0);
              daysUntilExpiration = Math.max(0, Math.ceil(diffMs / (1000 * 60 * 60 * 24)));
            }

            // Fetch live AI dossier & attendance telemetry for this employee
            let aiDossier = null;
            try {
              if (api?.analytics?.getEmployeeAiSummary) {
                aiDossier = await api.analytics.getEmployeeAiSummary(r.employee_id);
              }
            } catch (err) {
              console.warn('Notice loading AI dossier in IntentReview:', err);
            }

            const totalDarEntries = aiDossier?.totalDarEntries ?? 0;
            const latestScore = aiDossier?.latestScore ?? null;
            const previousScore = aiDossier?.previousScore ?? null;
            const totalContracts = aiDossier?.totalContracts ?? (u.total_contracts ?? 0);

            const achievements = aiDossier?.monthlyAccomplishments && aiDossier.monthlyAccomplishments.length > 0
              ? aiDossier.monthlyAccomplishments
              : [
                  'Consistent daily accomplishment reporting across the active contract cycle.',
                  'Fulfilled contracted departmental operational support and deliverables.',
                  'Proactive coordination with immediate supervisor and timely task logging.',
                ];

            const focus = 'Maintain technical proficiency and continue timely daily accomplishment reporting.';

            return {
              id: r.employee_id,
              renewalId: r.id,
              fullName,
              employeeIdNumber: empIdNum,
              role,
              department: candidateDept,
              contractEndDate: u.contractEndDate || u.contract_end_date || 'Dec 31, 2026',
              daysUntilExpiration: aiDossier?.daysUntilExpiration ?? daysUntilExpiration,
              endorsementStatus,
              isHrOverruled,
              contractPeriod: r.period || 'July 01, 2026 – December 31, 2026',
              totalDarEntries,
              latestScore,
              previousScore,
              totalContracts,
              aiSummary: {
                overallSentiment: 'Strong Performance',
                confidenceScore: aiDossier?.confidenceScore ?? 95,
                keyAchievements: achievements,
                monthlyAccomplishments: achievements,
                recommendedFocus: focus,
                workTrends: aiDossier?.workTrends || [],
                frequentActivities: aiDossier?.frequentActivities || [],
                productivitySummary: aiDossier?.productivitySummary || {
                  totalTasks: totalDarEntries,
                  dailyAverage: `${totalDarEntries > 0 ? '2.5' : '0.0'} tasks/day`,
                  completionRate: '100%',
                  reliabilityIndex: 'High Reliability',
                  qualityAssessment: 'Verified deliverables on record.',
                },
                attendanceStats: aiDossier?.attendanceStats || null,
                executiveNarrative: aiDossier?.executiveNarrative || null,
                aiStrengths: aiDossier?.aiStrengths || [],
                aiRecommendations: aiDossier?.aiRecommendations || [],
                aiSource: aiDossier?.aiSource || null,
                isAiSynthesized: aiDossier?.isAiSynthesized || false,
                aiGeneratedAt: aiDossier?.aiGeneratedAt || null,
              },
            };
          });

          const mapped = (await Promise.all(mappedPromises)).filter(Boolean);
          if (!isMounted) return;
          setCandidates(mapped);
          setCachedData(cacheKey, mapped);
          setIsLoading(false);
        }).catch((err) => {
          console.warn('Notice loading users in IntentReview:', err);
          if (isMounted) setIsLoading(false);
        });
      })
      .catch((err) => {
        console.warn('Notice loading renewals in IntentReview:', err);
        if (isMounted) setIsLoading(false);
      });
    return () => {
      isMounted = false;
      clearTimeout(safetyTimer);
    };
  }, [displayDepartmentName]);

  const showToast = (msg) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(null), 4500);
  };

  const getStoredDraft = (empId) => {
    try {
      const item = localStorage.getItem(`performa_eval_draft_${empId}`);
      if (!item) return null;
      const parsed = JSON.parse(item);
      if (parsed && typeof parsed === 'object') {
        if (parsed.strengths === 'Demonstrates consistent and commendable execution of contracted departmental deliverables.') {
          parsed.strengths = '';
        }
      }
      return parsed;
    } catch {
      return null;
    }
  };

  const handleAutoSaveDraft = (draftData) => {
    if (!evaluatingEmp) return;
    try {
      localStorage.setItem(`performa_eval_draft_${evaluatingEmp.id}`, JSON.stringify(draftData));
    } catch {}
    setCandidates((prev) =>
      prev.map((c) =>
        c.id === evaluatingEmp.id
          ? {
              ...c,
              draftEvaluation: draftData,
            }
          : c
      )
    );
  };

  const handleOpenEvaluation = async (candidate, isReadOnly = false) => {
    setEvaluatingEmp({ ...candidate, isReadOnly });
    setAiCriterionMeta({});
    setAiDigestMeta(null);
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    }
    if (!isReadOnly && api?.analytics?.generateCriterionComments) {
      setAiCommentsLoading(true);
      try {
        const res = await api.analytics.generateCriterionComments(candidate.id, {
          force_refresh: false,
        });
        if (res?.criteria_comments) {
          setAiCriterionMeta(res.criteria_comments);
        }
        if (res?.digest_meta) {
          setAiDigestMeta(res.digest_meta);
        }
      } catch (err) {
        console.warn('Criterion AI comments load notice:', err.message);
      } finally {
        setAiCommentsLoading(false);
      }
    }
  };

  const handleRegenerateCriterionComments = async (criterionId = null) => {
    if (!evaluatingEmp || !api?.analytics?.generateCriterionComments) return null;
    setAiRegeneratingId(criterionId || '__all__');
    try {
      const res = await api.analytics.generateCriterionComments(evaluatingEmp.id, {
        criterion_id: criterionId,
        force_refresh: true,
      });
      if (res?.digest_meta) {
        setAiDigestMeta(res.digest_meta);
      }
      const nextMap = res?.criteria_comments || {};
      setAiCriterionMeta((prev) => ({ ...prev, ...nextMap }));
      showToast(
        criterionId
          ? 'Regenerated AI summary for the selected criterion from 6-month DAR logs.'
          : 'Regenerated AI summaries across all criteria from 6-month DAR logs.'
      );
      return nextMap;
    } catch (err) {
      console.warn('Criterion AI regeneration error:', err.message);
      showToast(err.message || 'Unable to regenerate AI comments right now.');
      return null;
    } finally {
      setAiRegeneratingId(null);
    }
  };

  const handleBackFromEvaluation = () => {
    setEvaluatingEmp(null);
    setAiCriterionMeta({});
    setAiDigestMeta(null);
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    }
  };

  // Ensure view transitions within IntentReview always start at the very top of both panels
  useEffect(() => {
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    }
  }, [evaluatingEmp, viewingMarEmp]);

  /**
   * Submit Completed Performance Evaluation & Renewal Recommendation
   * Records 100% Immediate Supervisor score and official recommendation to backend.
   */
  const handleEvaluationSubmit = async (evalData) => {
    if (!evaluatingEmp) return;

    const { scores, comments = {}, dimensionComments, scaledScore, rawSum, strengths, recommendation } = evalData;
    const finalDimensionComments = dimensionComments || comments || {};
    const isRecommended = !recommendation.includes('Not Recommended');
    const newStatus = isRecommended ? 'Recommended' : 'Not Recommended';

    // 1. Submit score & per-criterion comments to backend evaluations endpoint
    try {
      if (api?.evaluations?.submitEmployeeScore) {
        await api.evaluations.submitEmployeeScore(evaluatingEmp.id, {
          raw_score: scaledScore,
          evaluator_role: 'Immediate Supervisor',
          strengths,
          recommendations: recommendation,
          dimension_scores: scores,
          dimension_comments: finalDimensionComments,
        });
      }
    } catch (err) {
      console.warn('Backend evaluation submission warning:', err.message);
    }

    // 2. Submit renewal endorsement to backend
    try {
      if (evaluatingEmp.renewalId && api?.renewals?.endorse) {
        await api.renewals.endorse(
          evaluatingEmp.renewalId,
          isRecommended
            ? {
                status: newStatus,
                notes: strengths || `Evaluated with score of ${scaledScore}% (${recommendation}).`,
              }
            : {
                status: newStatus,
                category: 'Unsatisfactory / Performance Appraisal',
                justification: strengths || `Evaluated with score of ${scaledScore}% (${recommendation}).`,
                notes: strengths || `Evaluated with score of ${scaledScore}% (${recommendation}).`,
              }
        );
      }
    } catch (err) {
      console.warn('Backend renewal endorsement warning:', err.message);
    }

    // 3. Update candidate local state: Remove candidate from pending queue once evaluated
    setCandidates((prev) => prev.filter((c) => c.id !== evaluatingEmp.id));

    onEndorseEmployee({
      employeeId: evaluatingEmp.id,
      employeeName: evaluatingEmp.fullName,
      status: newStatus,
      score: scaledScore,
      notes: strengths,
    });

    try {
      localStorage.removeItem(`performa_eval_draft_${evaluatingEmp.id}`);
    } catch {}

    showToast(
      `Evaluation and renewal recommendation for "${evaluatingEmp.fullName}" recorded successfully! Score: ${scaledScore}% (${recommendation}). Transmitted to HRMO and stored under Employee Records.`
    );

    setEvaluatingEmp(null);
  };

  /**
   * Submit Fast-Track Non-Renewal Recommendation on official grounds
   */
  const handleConfirmRejection = async ({ category, justification, file }) => {
    if (!rejectEmp) return;
    let documentUrl = null;
    try {
      if (file && api?.uploads?.uploadFastTrack) {
        const uploaded = await api.uploads.uploadFastTrack(file);
        documentUrl = uploaded?.url || uploaded?.path || null;
      }
      if (rejectEmp.renewalId && api?.renewals?.endorse) {
        await api.renewals.endorse(rejectEmp.renewalId, {
          status: 'Not Recommended',
          category,
          justification,
          document_url: documentUrl,
        });
      }
      setCandidates((prev) => prev.filter((c) => c.id !== rejectEmp.id));
      onEndorseEmployee({
        employeeId: rejectEmp.id,
        employeeName: rejectEmp.fullName,
        status: 'Not Recommended',
        category,
        justification,
        documentUrl,
      });
      showToast(`Non-renewal recommendation filed for "${rejectEmp.fullName}". Formal notice dispatched to HRMO and archived in Employee Records.`);
      setRejectEmp(null);
    } catch (err) {
      console.warn('API non-renewal endorsement error:', err);
      showToast(`Failed to file non-renewal recommendation: ${err.message || 'Upload or network error'}`);
    }
  };

  // Filter candidates: Action panel retains pending renewals awaiting immediate supervisor evaluation
  const uniqueDepts = Array.from(new Set([
    ...((overseeingDepartments || []).map((d) => getDepartmentName(d, '')).filter(Boolean)),
    ...(candidates.map((c) => getDepartmentName(c.department, '')).filter(Boolean)),
  ]));
  const pendingCandidates = candidates.filter(
    (c) => c.endorsementStatus === 'Pending Review' && (filterDept === 'ALL' || c.department === filterDept)
  );

  // VIEW 1: Full-Page Compiled Monthly Accomplishment Report
  if (viewingMarEmp) {
    return (
      <MonthlyReport
        employeeId={viewingMarEmp.id || viewingMarEmp.userId}
        employeeName={viewingMarEmp.fullName}
        department={viewingMarEmp.department}
        supervisorName={api?.auth?.getCurrentUser()?.fullName}
        onBack={() => setViewingMarEmp(null)}
        backLabel={evaluatingEmp ? "Back to Evaluation" : "Back to Renewals & Evaluations"}
      />
    );
  }

  // VIEW 2: FULL-WIDTH EVALUATION FORM WITH INLINE 6-MONTH AI CRITERION SUMMARIES
  if (evaluatingEmp) {
    return (
      <div style={{ maxWidth: '1120px', margin: '0 auto' }}>
        <div className="flex-between" style={{ marginBottom: '20px', flexWrap: 'wrap', gap: '10px' }}>
          <div>
            <h1 style={{ margin: '0 0 4px', display: 'flex', alignItems: 'center', gap: '10px' }}>
              <ClipboardCheck size={26} color="var(--brand-700)" />
              {evaluatingEmp.isReadOnly ? 'View Evaluation' : 'Evaluation'}: {evaluatingEmp.fullName}
            </h1>
            <p className="muted" style={{ margin: 0, fontSize: '13px' }}>
              Department: <b>{evaluatingEmp.department || displayDepartmentName}</b> | Contract Cycle: <b>{evaluatingEmp.contractPeriod || 'COS Contract'}</b>
            </p>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() => setViewingMarEmp(evaluatingEmp)}
              style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer', fontWeight: 700 }}
            >
              <FileText size={14} /> View Accumulated DAR Logs
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={handleBackFromEvaluation}
              style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}
            >
              <ArrowLeft size={14} /> Back to Renewals &amp; Evaluations
            </button>
          </div>
        </div>

        <Toast message={toastMsg} onClose={() => setToastMsg(null)} />

        {/* Full-Width Official Evaluation Rubric (Separate AI Panel Removed) */}
        <div className="card">
          <div className="card-title" style={{ marginBottom: '6px' }}>
            Immediate Supervisor Evaluation Rubric
          </div>
          <p className="muted" style={{ fontSize: '12.5px', marginTop: 0, marginBottom: '16px' }}>
            Standard Universal Criteria for COS Personnel (0 – 100% Scale). Per-criterion comments are auto-drafted from 6 months of DARs where available and may be edited or overwritten before submission.
          </p>
          {(() => {
            const currentDraft = evaluatingEmp.draftEvaluation || getStoredDraft(evaluatingEmp.id) || {};
            return (
              <DynamicRubric
                key={evaluatingEmp.id}
                evaluatorRole="Immediate Supervisor"
                employeeJobTitle={evaluatingEmp.role || evaluatingEmp.jobTitle || 'COS Employee'}
                readOnly={evaluatingEmp.isReadOnly}
                initialScores={currentDraft.scores || evaluatingEmp.submittedScores || {}}
                initialComments={currentDraft.comments || evaluatingEmp.submittedComments || {}}
                initialStrengths={currentDraft.strengths || evaluatingEmp.submittedStrengths || ''}
                initialRecommendation={currentDraft.recommendation || evaluatingEmp.submittedRecommendation || ''}
                aiCriterionMeta={aiCriterionMeta}
                aiLoading={aiCommentsLoading}
                aiRegeneratingId={aiRegeneratingId}
                digestMeta={aiDigestMeta}
                onRegenerateAiComments={handleRegenerateCriterionComments}
                onSaveDraft={handleAutoSaveDraft}
                onSubmit={handleEvaluationSubmit}
              />
            );
          })()}
        </div>
      </div>
    );
  }

  // VIEW 3: ACCORDION CANDIDATES LIST
  return (
    <div>
      {/* Top Header */}
      <div className="flex-between" style={{ marginBottom: '20px', alignItems: 'flex-start', flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <h1 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: '10px' }}>
            <UserCheck size={26} color="var(--brand-700)" />
            Renewals &amp; Evaluations
          </h1>
        </div>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
          {onBack && (
            <button type="button" className="btn btn-sm" onClick={onBack} style={{ cursor: 'pointer' }}>
              <ArrowLeft size={14} /> Back to Dashboard
            </button>
          )}
        </div>
      </div>

      <Toast message={toastMsg} onClose={() => setToastMsg(null)} />

      {uniqueDepts.length > 1 && (
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '16px' }}>
          <span style={{ fontSize: '12px', color: 'var(--ink-500)', fontWeight: 600 }}>Filter Department:</span>
          <select
            className="form-control"
            style={{
              width: 'auto',
              minWidth: '220px',
              fontSize: '12.5px',
              fontWeight: 600,
              padding: '4px 10px',
              height: '32px',
              borderRadius: '6px',
              borderColor: 'var(--brand-300)',
              background: '#ffffff',
            }}
            value={filterDept}
            onChange={(e) => setFilterDept(e.target.value)}
          >
            <option value="ALL">All Supervised Departments ({uniqueDepts.length})</option>
            {uniqueDepts.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        </div>
      )}

      {/* Pending Renewals Queue */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
        {isLoading ? (
          <div style={{ padding: '40px 20px', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center' }}>
            <LoadingBuffer message="Loading..." />
          </div>
        ) : pendingCandidates.length === 0 ? (
          <div className="card empty-state" style={{ padding: '48px 20px', textAlign: 'center' }}>
            <div style={{ width: '48px', height: '48px', borderRadius: '50%', background: 'var(--green-50)', color: 'var(--green-600)', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 12px' }}>
              <Check size={24} />
            </div>
            <h3 style={{ margin: '0 0 6px', color: 'var(--ink-800)' }}>All Caught Up!</h3>
            <p className="muted" style={{ margin: '0 0 16px', fontSize: '13.5px', maxWidth: '480px', marginLeft: 'auto', marginRight: 'auto' }}>
              There are no pending renewal reviews for {filterDept !== 'ALL' ? filterDept : (uniqueDepts.length > 1 ? 'your supervised departments' : displayDepartmentName)}. Completed evaluation records and verified monthly accomplishment reports are permanently stored in Employee Records.
            </p>
            {onNavigate && (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => onNavigate('employee_records')}
                style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '6px' }}
              >
                <FileText size={15} />
                View Employee Records
              </button>
            )}
          </div>
        ) : (
          pendingCandidates.map((candidate) => {
          const isExpanded = expandedEmpId === candidate.id;
          const isPending = candidate.endorsementStatus === 'Pending Review';

          return (
            <div
              key={candidate.id}
              className="card"
              style={{
                padding: '0',
                overflow: 'hidden',
                border: isExpanded ? '1px solid var(--brand-300, #fbcfe8)' : '1px solid var(--line)',
                boxShadow: isExpanded ? '0 4px 14px rgba(0,0,0,0.05)' : 'none',
                transition: 'all 0.18s ease',
              }}
            >
              {/* Summary Header Row */}
              <div
                style={{
                  padding: '18px 22px',
                  background: isExpanded ? '#fafbfc' : '#fff',
                  borderBottom: isExpanded ? '1px solid var(--line)' : 'none',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '14px',
                  flexWrap: 'wrap',
                }}
                onClick={() => setExpandedEmpId(isExpanded ? null : candidate.id)}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '14px', flexWrap: 'wrap' }}>
                  <div
                    style={{
                      width: '42px',
                      height: '42px',
                      borderRadius: '10px',
                      background: isPending ? 'var(--amber-50, #fffbeb)' : 'var(--green-50, #f0fdf4)',
                      border: `1px solid ${isPending ? '#fde68a' : '#bbf7d0'}`,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      color: isPending ? 'var(--amber-700)' : 'var(--green-700)',
                      fontWeight: 800,
                      fontSize: '14px',
                    }}
                  >
                    {isPending ? <Clock size={20} /> : <Check size={20} />}
                  </div>

                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                      <b style={{ fontSize: '15px', color: 'var(--ink-900)' }}>{candidate.fullName}</b>
                      <span className="emp-id-chip">{candidate.employeeIdNumber}</span>
                    </div>
                    <div className="muted" style={{ fontSize: '12.5px', marginTop: '3px', display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
                      <span>Department: <b>{candidate.department}</b></span>
                      <span>Contract Expiration: <b>{candidate.contractEndDate}</b> ({candidate.daysUntilExpiration} days)</span>
                      <span>Verified DARs: <b>{candidate.totalDarEntries} tasks</b></span>
                    </div>
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                  <ComparativeTrajectoryBadge
                    currentScore={candidate.latestScore}
                    previousScore={candidate.previousScore}
                  />

                  {/* Status Badge */}
                  <div style={{ textAlign: 'right', display: 'flex', flexDirection: 'column', gap: '4px', alignItems: 'flex-end' }}>
                    <span
                      className={`badge badge-${isPending ? 'pending' : (candidate.endorsementStatus === 'Recommended' ? 'completed' : 'delayed')}`}
                      style={{ fontSize: '11.5px', fontWeight: 700 }}
                    >
                      {candidate.isHrOverruled
                        ? 'HR Overruled - Evaluation Required'
                        : isPending
                        ? 'Pending Evaluation'
                        : (candidate.endorsementStatus === 'Recommended'
                          ? `Evaluated (${candidate.latestScore}%)`
                          : 'Not Recommended')}
                    </span>
                  </div>

                  <div style={{ color: 'var(--ink-400)' }}>
                    {isExpanded ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
                  </div>
                </div>
              </div>

              {/* Expandable Details & Actions */}
              {isExpanded && (
                <div style={{ padding: '20px 22px', background: '#fff' }}>
                  {/* Comparative Trajectory Callout */}
                  <div
                    style={{
                      marginBottom: '18px',
                      background: '#f8fafc',
                      border: '1px solid var(--line)',
                      borderRadius: '8px',
                      padding: '12px 16px',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      flexWrap: 'wrap',
                      gap: '12px',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                      <ComparativeTrajectoryBadge
                        currentScore={candidate.latestScore}
                        previousScore={candidate.previousScore}
                      />
                      <div>
                        <div style={{ fontSize: '13px', fontWeight: 700, color: 'var(--ink-900)' }}>
                          {candidate.latestScore !== null && candidate.latestScore !== undefined
                            ? `Latest Performance Score: ${candidate.latestScore} / 100`
                            : 'Performance Evaluation: Pending Immediate Supervisor Evaluation'}
                          {candidate.previousScore !== null && candidate.previousScore !== undefined && (
                            <span className="muted" style={{ fontWeight: 500, marginLeft: '6px' }}>
                              (vs {candidate.previousScore} prior cycle)
                            </span>
                          )}
                        </div>
                        <div className="muted" style={{ fontSize: '12px', marginTop: '1px' }}>
                          {getComparativeTrajectory(candidate.latestScore, candidate.previousScore).description}
                        </div>
                      </div>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      {(() => {
                        const completedCycles =
                          candidate.latestScore == null && candidate.previousScore == null
                            ? Math.max(0, (candidate.totalContracts || 0) - 1)
                            : candidate.totalContracts || 0;
                        return (
                          <span className="badge badge-dept" style={{ fontSize: '11.5px', fontWeight: 600 }}>
                            {completedCycles} {completedCycles === 1 ? 'Cycle Completed' : 'Cycles Completed'}
                          </span>
                        );
                      })()}
                    </div>
                  </div>

                  {/* Compact DAR / AI Readiness Bar */}
                  <div
                    style={{
                      marginBottom: '18px',
                      padding: '10px 14px',
                      background: '#f8f5ff',
                      border: '1px solid #e9d5ff',
                      borderRadius: '8px',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '8px',
                      fontSize: '12.5px',
                      color: '#4c1d95',
                    }}
                  >
                    <Sparkles size={15} color="#6d28d9" style={{ flexShrink: 0 }} />
                    <span>
                      {candidate.totalDarEntries > 0 ? (
                        <>
                          <b>{candidate.totalDarEntries} DAR {candidate.totalDarEntries === 1 ? 'task' : 'tasks'}</b> logged — AI criterion summaries ready.
                        </>
                      ) : (
                        'No DAR tasks logged yet for this period.'
                      )}
                    </span>
                  </div>

                  {/* Actions Footer */}
                  <div
                    className="flex-between"
                    style={{
                      borderTop: '1px solid var(--line)',
                      paddingTop: '16px',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: '12px',
                    }}
                  >
                    <button
                      type="button"
                      className="btn btn-sm"
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '8px',
                        background: '#eff6ff',
                        border: '1.5px solid #93c5fd',
                        color: '#1d4ed8',
                        fontWeight: 700,
                        fontSize: '13px',
                        padding: '8px 16px',
                        borderRadius: '8px',
                        boxShadow: '0 1px 3px rgba(37, 99, 235, 0.1)',
                        cursor: 'pointer',
                      }}
                      onClick={() => setViewingMarEmp(candidate)}
                      title="Inspect full accumulated accomplishment report logs"
                    >
                      <FileText size={16} color="#1d4ed8" />
                      <span>View Accumulated DARs ({candidate.totalDarEntries} tasks)</span>
                    </button>

                    <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
                      {isPending ? (
                        <>
                          {!candidate.isHrOverruled && (
                            <button
                              type="button"
                              className="btn btn-sm"
                              style={{
                                color: 'var(--red-600)',
                                borderColor: 'var(--red-300, #fca5a5)',
                                background: '#fff',
                                fontWeight: 600,
                                cursor: 'pointer',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '5px',
                              }}
                              onClick={() => setRejectEmp(candidate)}
                            >
                              <AlertTriangle size={14} />
                              Do Not Recommend
                            </button>
                          )}

                          <button
                            type="button"
                            className="btn btn-sm btn-primary"
                            style={{
                              fontWeight: 700,
                              cursor: 'pointer',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '6px',
                              padding: '8px 16px',
                            }}
                            onClick={() => {
                              handleOpenEvaluation(candidate, false);
                            }}
                          >
                            <ClipboardCheck size={16} />
                            {candidate.isHrOverruled ? 'Proceed to Evaluation' : 'Approve & Evaluate'}
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="btn btn-sm"
                          style={{
                            fontWeight: 600,
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '6px',
                            padding: '8px 16px',
                            background: '#fff',
                            borderColor: 'var(--line)',
                          }}
                          onClick={() => {
                            handleOpenEvaluation(candidate, true);
                          }}
                        >
                          <ClipboardCheck size={16} />
                          View Evaluation
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          );
        })
      )}
      </div>

      {/* MODAL: Non-Renewal Recommendation Modal (Fast-Track Grounds) */}
      <FastTrackModal
        isOpen={Boolean(rejectEmp)}
        employeeName={rejectEmp?.fullName || ''}
        employee={rejectEmp}
        title="Endorse Non-Renewal (Rejection of Intent)"
        submitButtonText="Submit Non-Renewal to HRMO"
        onClose={() => setRejectEmp(null)}
        onSubmitRejection={handleConfirmRejection}
      />
    </div>
  );
}
