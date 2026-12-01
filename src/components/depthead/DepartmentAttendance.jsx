import React, { useState, useEffect } from 'react';
import {
  Users,
  Clock,
  Calendar,
  CheckCircle2,
  AlertCircle,
  Search,
  Check,
  X,
  ArrowLeft,
  History,
  MapPin,
  Building2,
} from 'lucide-react';
import api from '../../services/api';
import Toast from '../common/Toast';
import HistoricalAttendanceRoster from '../common/HistoricalAttendanceRoster';
import LivePresenceMapRoster from '../common/LivePresenceMapRoster';
import PredictiveTextarea from '../common/PredictiveTextarea';
import PunchLocationModal from '../common/PunchLocationModal';
import RequestTimelineFilterBar from '../common/RequestTimelineFilterBar';
import { getCachedData, setCachedData, invalidateCache } from '../../utils/swrCache';
import {
  formatRequestStatus,
  partitionRequestsByTimeline,
  REQUEST_BUCKET_META,
  getRequestBadgeStyle,
  formatRequestScope,
  resolveCosRequestKind,
} from '../../utils/requestHelpers';

export default function DepartmentAttendance({ currentUser, onBack = null, initialTab = 'radar' }) {
  const [activeTab, setActiveTab] = useState(initialTab || 'radar'); // 'radar' | 'leaves' | 'history'

  useEffect(() => {
    if (initialTab) {
      setActiveTab(initialTab);
    }
  }, [initialTab]);
  const [toast, setToast] = useState(null);
  const [selectedPunchMap, setSelectedPunchMap] = useState(null);

  // Safely extract department name string
  const userDept = typeof currentUser?.department === 'object' && currentUser?.department !== null
    ? (currentUser.department.name || 'Primary Department')
    : (currentUser?.department || 'Primary Department');

  // Resolve list of all departments this supervisor oversees
  const primaryDeptId =
    currentUser?.departmentId ||
    currentUser?.department_id ||
    (typeof currentUser?.department === 'object' ? currentUser?.department?.id : null);

  const buildDepts = (overseeing = null) => {
    const list = overseeing || currentUser?.overseeingDepartments || currentUser?.overseeing_departments || [];
    const map = new Map();
    if (primaryDeptId && userDept) {
      map.set(Number(primaryDeptId), { id: Number(primaryDeptId), name: userDept });
    } else if (userDept) {
      map.set(1, { id: 1, name: userDept });
    }
    list.forEach((d) => {
      if (typeof d === 'object' && d !== null && d.id) {
        map.set(Number(d.id), { id: Number(d.id), name: d.name });
      } else if (typeof d === 'number') {
        map.set(d, { id: d, name: `Department #${d}` });
      }
    });
    return Array.from(map.values());
  };

  const [supervisedDepts, setSupervisedDepts] = useState(() => buildDepts());

  useEffect(() => {
    setSupervisedDepts(buildDepts());
  }, [currentUser, primaryDeptId, userDept]);

  useEffect(() => {
    if (currentUser?.id && api?.users?.getDepartmentAssignments) {
      api.users.getDepartmentAssignments(currentUser.id).then((res) => {
        if (res && res.overseeing_departments) {
          setSupervisedDepts(buildDepts(res.overseeing_departments));
        }
      }).catch(() => {});
    }
  }, [currentUser?.id]);

  const [selectedDeptId, setSelectedDeptId] = useState('all');

  // SWR Instant Cache Keys
  const cacheKeyRoster = `dept_roster_${currentUser?.id || 'me'}_${selectedDeptId}`;
  const cacheKeyLeaves = `dept_leaves_${currentUser?.id || 'me'}_${selectedDeptId}`;

  // Radar State — Instant 0ms perceived load time from cache
  const [rosterData, setRosterData] = useState(() => getCachedData(cacheKeyRoster));
  const [isLoading, setIsLoading] = useState(!rosterData);
  const [searchQuery, setSearchQuery] = useState('');

  // Requests Queue State (Connected to Live Database API)
  const [leaveQueue, setLeaveQueue] = useState(() => getCachedData(cacheKeyLeaves) || []);
  const [isLoadingLeaves, setIsLoadingLeaves] = useState(!leaveQueue.length);
  const [requestTimelineFilter, setRequestTimelineFilter] = useState('pending');
  const [selectedLeave, setSelectedLeave] = useState(null);
  const [reviewNotes, setReviewNotes] = useState('');
  const [isSubmittingReview, setIsSubmittingReview] = useState(false);

  // Load Department Attendance Roster
  const loadRoster = async (silent = Boolean(rosterData)) => {
    try {
      if (!silent) setIsLoading(true);
      const params = selectedDeptId === 'all' ? {} : { department_id: Number(selectedDeptId) };
      const res = await api.attendance.getDepartmentRoster(null, params);
      setRosterData(res);
      setCachedData(cacheKeyRoster, res);
    } catch (err) {
      console.warn('Roster load warning:', err.message);
    } finally {
      if (!silent) setIsLoading(false);
    }
  };

  // Load Department Leave Queue
  const loadLeaveQueue = async (silent = Boolean(leaveQueue.length)) => {
    try {
      if (!silent) setIsLoadingLeaves(true);
      const deptParam = selectedDeptId === 'all' ? null : Number(selectedDeptId);
      const res = await api.leaves.getDepartmentQueue(deptParam);
      setLeaveQueue(res || []);
      setCachedData(cacheKeyLeaves, res || []);
    } catch (err) {
      console.warn('Leave queue load warning:', err.message);
    } finally {
      if (!silent) setIsLoadingLeaves(false);
    }
  };

  useEffect(() => {
    try {
      localStorage.removeItem('performa_subordinate_leave_queue');
    } catch (e) {
      // Ignore cleanup error
    }
    loadRoster();
    loadLeaveQueue();
  }, [selectedDeptId]);

  // Smart Window Focus Re-fetch: Silently syncs whenever supervisor returns to this browser tab
  useEffect(() => {
    const handleWindowFocus = () => {
      loadRoster(true);
      loadLeaveQueue(true);
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        loadRoster(true);
        loadLeaveQueue(true);
      }
    };

    window.addEventListener('focus', handleWindowFocus);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      window.removeEventListener('focus', handleWindowFocus);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  // Visible-only 60-second background sync while viewing the live map tab
  useEffect(() => {
    if (activeTab !== 'radar') return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') {
        loadRoster(true);
      }
    }, 60000);
    return () => clearInterval(timer);
  }, [activeTab, selectedDeptId]);

  // Handle Leave Review (Approve/Reject)
  const handleReviewLeave = async (action, e) => {
    if (e) e.preventDefault();
    if (!selectedLeave || !action) return;

    setIsSubmittingReview(true);
    try {
      const res = await api.leaves.review(selectedLeave.id, {
        action: action,
        review_notes: reviewNotes.trim() || undefined,
      });

      const statusText = action === 'APPROVE' ? 'approved' : 'disapproved';
      setToast({
        type: 'success',
        message: res?.message || `Leave request #${selectedLeave.id} for ${selectedLeave.employee_name} has been ${statusText} successfully.`,
      });

      setSelectedLeave(null);
      setReviewNotes('');
      // Action-Triggered Invalidation: update state & cache immediately
      invalidateCache('dept_leaves_');
      invalidateCache('dept_roster_');
      await loadLeaveQueue(false);
      await loadRoster(false);
    } catch (err) {
      setToast({ type: 'error', message: err.message || 'Failed to review leave request.' });
    } finally {
      setIsSubmittingReview(false);
    }
  };

  const filteredRoster = (rosterData?.roster || []).filter((r) => {
    const q = searchQuery.toLowerCase();
    return (
      r.name.toLowerCase().includes(q) ||
      r.employee_id_number.toLowerCase().includes(q) ||
      r.job_title.toLowerCase().includes(q)
    );
  });

  return (
    <div style={{ maxWidth: '1100px', margin: '0 auto' }}>
      {toast && <Toast type={toast.type} message={toast.message} onClose={() => setToast(null)} />}

      {/* Header */}
      <div className="flex-between" style={{ marginBottom: '22px' }}>
        <div>
          <h1 style={{ margin: '0 0 6px', display: 'flex', alignItems: 'center', gap: '10px' }}>
            <Users size={28} color="var(--brand-700)" /> Campus Presence Map
          </h1>
          {supervisedDepts.length > 1 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '6px' }}>
              <span style={{ fontSize: '12px', color: 'var(--ink-500)', fontWeight: 600 }}>Department:</span>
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
                value={selectedDeptId}
                onChange={(e) => setSelectedDeptId(e.target.value)}
              >
                <option value="all">All Supervised Departments ({supervisedDepts.length})</option>
                {supervisedDepts.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
        {onBack && (
          <button type="button" className="btn btn-sm" onClick={onBack} style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
            <ArrowLeft size={14} /> Back to Dashboard
          </button>
        )}
      </div>

      {/* Navigation Tabs */}
      <div style={{ display: 'flex', gap: '8px', borderBottom: '1px solid var(--line)', marginBottom: '22px' }}>
        <button
          type="button"
          onClick={() => setActiveTab('radar')}
          style={{
            padding: '10px 18px',
            border: 'none',
            borderBottom: activeTab === 'radar' ? '2px solid var(--brand-700)' : '2px solid transparent',
            background: 'none',
            color: activeTab === 'radar' ? 'var(--brand-700)' : 'var(--ink-500)',
            fontWeight: activeTab === 'radar' ? 700 : 500,
            cursor: 'pointer',
            fontSize: '13.5px',
            display: 'inline-flex',
            alignItems: 'center',
            gap: '8px',
          }}
        >
          <Clock size={16} /> Live Campus Presence Map
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('leaves')}
          style={{
            padding: '10px 18px',
            border: 'none',
            borderBottom: activeTab === 'leaves' ? '2px solid var(--brand-700)' : '2px solid transparent',
            background: 'none',
            color: activeTab === 'leaves' ? 'var(--brand-700)' : 'var(--ink-500)',
            fontWeight: activeTab === 'leaves' ? 700 : 500,
            cursor: 'pointer',
            fontSize: '13.5px',
            display: 'inline-flex',
            alignItems: 'center',
            gap: '8px',
          }}
        >
          <Calendar size={16} /> Request Approvals
          {leaveQueue.filter((l) => l.status === 'PENDING_DEPT_HEAD').length > 0 && (
            <span
              style={{
                background: 'var(--brand-700)',
                color: '#fff',
                fontSize: '11px',
                padding: '2px 7px',
                borderRadius: '12px',
                fontWeight: 700,
              }}
            >
              {leaveQueue.filter((l) => l.status === 'PENDING_DEPT_HEAD').length}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('history')}
          style={{
            padding: '10px 18px',
            border: 'none',
            borderBottom: activeTab === 'history' ? '2px solid var(--brand-700)' : '2px solid transparent',
            background: 'none',
            color: activeTab === 'history' ? 'var(--brand-700)' : 'var(--ink-500)',
            fontWeight: activeTab === 'history' ? 700 : 500,
            cursor: 'pointer',
            fontSize: '13.5px',
            display: 'inline-flex',
            alignItems: 'center',
            gap: '8px',
          }}
        >
          <History size={16} /> Historical Attendance Roster
        </button>
      </div>

      {/* TAB 1: LIVE CAMPUS PRESENCE MAP & ROSTER */}
      {activeTab === 'radar' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
          {rosterData?.is_holiday && (
            <div
              className="card"
              style={{
                padding: '12px 18px',
                background: '#fffbeb',
                border: '1px solid #fde68a',
                display: 'flex',
                alignItems: 'center',
                gap: '10px',
                fontSize: '13px',
                color: '#92400e',
              }}
            >
              <AlertCircle size={16} color="#d97706" style={{ flexShrink: 0 }} />
              <div>
                <span style={{ fontWeight: 700 }}>
                  Official Holiday / Work Suspension: {rosterData.holiday_name}
                </span>{' '}
                &bull; {rosterData.holiday_type?.replace(/_/g, ' ')}
                <span style={{ color: '#b45309', marginLeft: '6px' }}>
                  — {rosterData.holiday_description || 'Regular university office operations are suspended under CSC/SUC policy.'}
                </span>
              </div>
            </div>
          )}

          <LivePresenceMapRoster
            roster={rosterData?.roster || []}
            loading={isLoading}
          />
        </div>
      )}

      {/* TAB 2: REQUEST APPROVALS QUEUE */}
      {activeTab === 'leaves' && (() => {
        const partitionedRequests = partitionRequestsByTimeline(leaveQueue);
        const visibleItems = partitionedRequests.grouped[requestTimelineFilter] || [];

        return (
        <div>
          {/* Requests Queue Table */}
          <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
            <div
              style={{
                padding: '16px 20px',
                borderBottom: '1px solid var(--line)',
                background: '#fff',
                display: 'flex',
                flexDirection: 'column',
                gap: '12px',
              }}
            >
              <div className="card-title" style={{ margin: 0 }}>
                Staff Time &amp; Shift Requests
              </div>
              <RequestTimelineFilterBar
                value={requestTimelineFilter}
                onChange={setRequestTimelineFilter}
                counts={partitionedRequests.counts}
                includePending={true}
              />
            </div>

            <div style={{ overflowX: 'auto' }}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Employee</th>
                    <th>Category</th>
                    <th>Schedule / Scope</th>
                    <th>Reason &amp; Deliverables</th>
                    <th>Status</th>
                    <th style={{ textAlign: 'right' }}>Review Action</th>
                  </tr>
                </thead>
                <tbody>
                  {isLoadingLeaves ? (
                    <tr>
                      <td colSpan={6} style={{ textAlign: 'center', padding: '32px', color: '#64748b' }}>
                        Loading requests...
                      </td>
                    </tr>
                  ) : visibleItems.length === 0 ? (
                    <tr>
                      <td colSpan={6} style={{ textAlign: 'center', padding: '32px', color: '#64748b' }}>
                        {REQUEST_BUCKET_META[requestTimelineFilter]?.emptyText || 'No requests found.'}
                      </td>
                    </tr>
                  ) : (
                  visibleItems.map((l) => {
                      const badge = getRequestBadgeStyle(l);
                      const cleanReason = l.reason?.replace(/^\[[^\]]+\]\s*/, '') || l.reason;
                      const statusMeta = formatRequestStatus(l.status);
                      return (
                        <tr key={l.id}>
                          <td>
                            <div style={{ fontWeight: 600, fontSize: '13px' }}>{l.employee_name}</div>
                            <div className="muted" style={{ fontSize: '11.5px' }}>{l.employee_id_number}</div>
                          </td>
                          <td>
                            <span
                              style={{
                                display: 'inline-block',
                                padding: '3px 8px',
                                borderRadius: '6px',
                                fontSize: '12px',
                                fontWeight: 600,
                                background: badge.bg,
                                color: badge.color,
                                border: `1px solid ${badge.border}`,
                              }}
                            >
                              {l.leave_type}
                            </span>
                          </td>
                          <td style={{ fontSize: '12.5px' }}>
                            {l.start_date === l.end_date ? l.start_date : `${l.start_date} to ${l.end_date}`}
                            <div className="muted" style={{ fontSize: '11.5px', fontWeight: 600 }}>
                              {formatRequestScope(l)}
                            </div>
                          </td>
                          <td style={{ fontSize: '12px', maxWidth: '240px' }}>
                            {cleanReason}
                          </td>
                          <td>
                            <span className={`badge ${statusMeta.badgeClass}`} style={{ fontSize: '11.5px' }}>
                              {statusMeta.label}
                            </span>
                          </td>
                          <td style={{ textAlign: 'right' }}>
                            {l.status === 'PENDING_DEPT_HEAD' ? (
                              <button
                                type="button"
                                className="btn btn-sm btn-primary"
                                onClick={() => {
                                  setSelectedLeave(l);
                                  setReviewNotes(l.review_notes || '');
                                }}
                                style={{ fontSize: '12px', padding: '6px 14px' }}
                              >
                                Review Request
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="btn btn-sm"
                                onClick={() => {
                                  setSelectedLeave(l);
                                  setReviewNotes(l.review_notes || '');
                                }}
                                style={{ fontSize: '11.5px', padding: '4px 10px', background: '#f1f5f9', color: 'var(--ink-700)' }}
                              >
                                View Details
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
        );
      })()}

      {/* TAB 3: HISTORICAL ATTENDANCE ROSTER */}
      {activeTab === 'history' && (
        <HistoricalAttendanceRoster
          currentUser={currentUser}
          departmentId={selectedDeptId === 'all' ? null : Number(selectedDeptId)}
          departmentName={
            selectedDeptId !== 'all'
              ? supervisedDepts.find((d) => String(d.id) === String(selectedDeptId))?.name
              : (typeof currentUser?.department === 'object' ? currentUser?.department?.name : currentUser?.department)
          }
          isHR={false}
          initialTodayRoster={rosterData}
        />
      )}

      {/* Review / View Time & Shift Request Modal */}
      {selectedLeave && (() => {
        const reqKind = resolveCosRequestKind(selectedLeave);
        const isMakeup = reqKind === 'MAKEUP_DUTY';
        const isOffset = reqKind === 'USE_BANKED_HOURS';
        const isOb = reqKind === 'OFFICIAL_BUSINESS';
        const cleanReason = selectedLeave.reason?.replace(/^\[[^\]]+\]\s*/, '') || selectedLeave.reason;

        return (
          <div
            className="modal-overlay open"
            style={{ zIndex: 1100 }}
            onClick={(e) => {
              if (e.target === e.currentTarget) {
                setSelectedLeave(null);
                setReviewNotes('');
              }
            }}
          >
            <div className="modal-card" style={{ maxWidth: '640px', width: '92%' }}>
              <div className="modal-header">
                <div>
                  <div className="card-title" style={{ margin: 0, display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <Calendar size={18} color="var(--brand-700)" />
                    <span>
                      {selectedLeave.status === 'PENDING_DEPT_HEAD'
                        ? (isMakeup ? 'Review Make-Up Duty Request' : isOffset ? 'Review Banked Hours Offset' : 'Review Time & Shift Request')
                        : (isMakeup ? 'Make-Up Duty Request Details' : isOffset ? 'Banked Hours Offset Details' : 'Time & Shift Request Details')}
                    </span>
                  </div>
                  <div className="muted" style={{ fontSize: '12.5px', marginTop: '2px' }}>
                    {selectedLeave.employee_name} &bull; {selectedLeave.employee_id_number}
                  </div>
                </div>
                <button
                  type="button"
                  className="modal-close"
                  onClick={() => {
                    setSelectedLeave(null);
                    setReviewNotes('');
                  }}
                  aria-label="Close"
                >
                  <X size={18} />
                </button>
              </div>

              {/* Request Details Grid */}
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                  gap: '14px',
                  marginBottom: '18px',
                  padding: '14px 16px',
                  background: '#f8fafc',
                  borderRadius: '8px',
                  border: '1px solid var(--line)',
                }}
              >
                <div>
                  <span className="muted" style={{ fontSize: '11.5px', display: 'block', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                    Request Category
                  </span>
                  <strong style={{ fontSize: '14px', color: 'var(--ink-900)' }}>
                    {selectedLeave.leave_type}
                  </strong>
                  {isOffset && typeof selectedLeave.employee_available_balance === 'number' && (
                    <div style={{ fontSize: '11.5px', color: '#047857', fontWeight: 600, marginTop: '2px' }}>
                      Available Balance: {selectedLeave.employee_available_balance.toFixed(1)}h
                    </div>
                  )}
                </div>

                <div>
                  <span className="muted" style={{ fontSize: '11.5px', display: 'block', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                    Schedule &amp; Credit Scope
                  </span>
                  <strong style={{ fontSize: '14px', color: 'var(--ink-900)' }}>
                    {selectedLeave.start_date === selectedLeave.end_date
                      ? selectedLeave.start_date
                      : `${selectedLeave.start_date} to ${selectedLeave.end_date}`}
                  </strong>
                  <div
                    style={{
                      fontSize: '11.5px',
                      fontWeight: isMakeup || isOffset ? 600 : 400,
                      color: isMakeup ? '#6d28d9' : isOffset ? '#047857' : 'var(--ink-500)',
                    }}
                  >
                    {formatRequestScope(selectedLeave)}
                  </div>
                </div>

                <div>
                  <span className="muted" style={{ fontSize: '11.5px', display: 'block', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                    Department Assignment
                  </span>
                  <span style={{ fontSize: '13px', color: 'var(--ink-800)', fontWeight: 500 }}>
                    {selectedLeave.department || 'Computer Studies Department'}
                  </span>
                </div>

                <div>
                  <span className="muted" style={{ fontSize: '11.5px', display: 'block', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                    Date Filed
                  </span>
                  <span style={{ fontSize: '13px', color: 'var(--ink-800)', fontWeight: 500 }}>
                    {selectedLeave.created_at}
                  </span>
                </div>
              </div>

              {/* Employee Justification */}
              <div style={{ marginBottom: '18px' }}>
                <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 600, marginBottom: '6px', color: 'var(--ink-800)' }}>
                  {isMakeup ? 'Deliverables & Work Plan' : isOffset ? 'Offset Reason & Handover Notes' : 'Off-Campus Justification & Deliverables'}
                </label>
                <div
                  style={{
                    padding: '12px 14px',
                    background: '#ffffff',
                    borderRadius: '6px',
                    border: '1px solid var(--line)',
                    fontSize: '13px',
                    color: 'var(--ink-800)',
                    lineHeight: '1.5',
                  }}
                >
                  {cleanReason}
                </div>
              </div>

              {/* Past Decision Box if already decided */}
              {selectedLeave.status !== 'PENDING_DEPT_HEAD' && (
                <div
                  style={{
                    padding: '14px',
                    borderRadius: '6px',
                    marginBottom: '18px',
                    background: selectedLeave.status === 'APPROVED' ? '#f0fdf4' : '#fef2f2',
                    border: `1px solid ${selectedLeave.status === 'APPROVED' ? '#bbf7d0' : '#fecaca'}`,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '6px' }}>
                    <span
                      style={{
                        fontSize: '12px',
                        fontWeight: 700,
                        color: selectedLeave.status === 'APPROVED' ? 'var(--green-700, #15803d)' : 'var(--red-600)',
                      }}
                    >
                      Decision: {selectedLeave.status === 'APPROVED' ? 'Approved' : 'Disapproved'}
                    </span>
                    <span className="muted" style={{ fontSize: '11.5px' }}>
                      Reviewed by: {selectedLeave.reviewed_by || 'Supervisor'}
                    </span>
                  </div>
                  {selectedLeave.review_notes && (
                    <div style={{ fontSize: '12.5px', color: 'var(--ink-800)', fontStyle: 'italic' }}>
                      "{selectedLeave.review_notes}"
                    </div>
                  )}
                </div>
              )}

              {/* Supervisor Action Form for Pending Requests */}
              {selectedLeave.status === 'PENDING_DEPT_HEAD' ? (
                <form onSubmit={(e) => e.preventDefault()}>
                  <div style={{ marginBottom: '18px' }}>
                    <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 600, marginBottom: '6px', color: 'var(--ink-800)' }}>
                      Supervisor Endorsement Remarks (Optional)
                    </label>
                    <PredictiveTextarea
                      id="supervisorLeaveRemarksInput"
                      rows={3}
                      value={reviewNotes}
                      onChange={(e) => setReviewNotes(e.target.value)}
                      placeholder={
                        isMakeup
                          ? 'State Make-Up Duty endorsement notes or deliverable verification conditions...'
                          : isOffset
                          ? 'Confirm banked hour deduction approval and task handover coverage...'
                          : isOb
                          ? 'State official business endorsement notes or reporting requirements...'
                          : 'Provide notes, conditions, or recommendations...'
                      }
                      contextType={isMakeup ? 'makeup_review' : isOffset ? 'offset_review' : isOb ? 'ob_review' : 'leave_review'}
                      fieldName={isMakeup ? 'supervisorMakeupRemarks' : isOffset ? 'supervisorOffsetRemarks' : isOb ? 'supervisorObRemarks' : 'supervisorLeaveRemarks'}
                      role={currentUser?.job_title || 'Department Head'}
                      department={typeof currentUser?.department === 'object' ? (currentUser?.department?.name || selectedLeave?.department || 'Academic Department') : (currentUser?.department || selectedLeave?.department || 'Academic Department')}
                      itemContext={`Employee: ${selectedLeave.employee_name}. Category: ${selectedLeave.leave_type} (${formatRequestScope(selectedLeave)}). Date: ${selectedLeave.start_date}. Particulars: "${cleanReason}"`}
                      recentTasks={[cleanReason]}
                      autoFocus
                    />
                  </div>

                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'flex-end',
                      gap: '10px',
                      paddingTop: '16px',
                      borderTop: '1px solid var(--line, #e2e8f0)',
                    }}
                  >
                    <button
                      type="button"
                      disabled={isSubmittingReview}
                      onClick={(e) => handleReviewLeave('REJECT', e)}
                      className="btn btn-sm"
                      style={{
                        background: '#dc2626',
                        border: '1px solid #dc2626',
                        color: '#ffffff',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '6px',
                        fontSize: '13px',
                        fontWeight: 600,
                        padding: '8px 18px',
                        cursor: 'pointer',
                      }}
                    >
                      <X size={15} />{' '}
                      {isMakeup
                        ? 'Disapprove Make-Up'
                        : isOffset
                        ? 'Disapprove Offset'
                        : isOb
                        ? 'Disapprove OB'
                        : 'Disapprove Request'}
                    </button>

                    <button
                      type="button"
                      disabled={isSubmittingReview}
                      onClick={(e) => handleReviewLeave('APPROVE', e)}
                      className="btn btn-sm"
                      style={{
                        background: '#15803d',
                        border: '1px solid #15803d',
                        color: '#ffffff',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '6px',
                        fontSize: '13px',
                        fontWeight: 600,
                        padding: '8px 18px',
                        cursor: 'pointer',
                      }}
                    >
                      <Check size={15} />{' '}
                      {isMakeup
                        ? 'Approve Make-Up'
                        : isOffset
                        ? 'Approve Offset'
                        : isOb
                        ? 'Approve OB'
                        : 'Approve Request'}
                    </button>
                  </div>
                </form>
              ) : (
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'flex-end',
                    paddingTop: '14px',
                    borderTop: '1px solid var(--line)',
                  }}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedLeave(null);
                      setReviewNotes('');
                    }}
                    className="btn btn-sm btn-primary"
                    style={{ fontSize: '13px', padding: '8px 16px' }}
                  >
                    Close
                  </button>
                </div>
              )}
            </div>
          </div>
        );
      })()}

      {/* GPS Punch Location Map Modal */}
      <PunchLocationModal
        isOpen={Boolean(selectedPunchMap)}
        onClose={() => setSelectedPunchMap(null)}
        punchData={selectedPunchMap}
      />
    </div>
  );
}
