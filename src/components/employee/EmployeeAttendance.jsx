import React, { useState, useEffect, useRef } from 'react';
import {
  Clock,
  Calendar,
  CheckCircle2,
  AlertCircle,
  FileText,
  Send,
  Download,
  ArrowLeft,
  ArrowRight,
  Building2,
  Check,
  X,
  MapPin,
  Camera,
  ShieldCheck,
} from 'lucide-react';
import api from '../../services/api';
import Toast from '../common/Toast';
import AfterHoursModal from './AfterHoursModal';
import PredictiveTextarea from '../common/PredictiveTextarea';
import RequestTimelineFilterBar from '../common/RequestTimelineFilterBar';
import { getCachedData, setCachedData, invalidateCache } from '../../utils/swrCache';
import {
  formatRequestStatus,
  partitionRequestsByTimeline,
  REQUEST_BUCKET_META,
  getRequestBadgeStyle,
  formatRequestScope,
  resolveCosRequestKind,
  getTodayPhtIso,
} from '../../utils/requestHelpers';

export default function EmployeeAttendance({ currentUser, onBack = null, onNavigate = null, initialTab = 'dtr' }) {
  const [activeTab, setActiveTab] = useState(initialTab || 'dtr'); // 'dtr' | 'leaves'

  useEffect(() => {
    if (initialTab) {
      setActiveTab(initialTab);
    }
  }, [initialTab]);
  const [toast, setToast] = useState(null);
  const [isPunching, setIsPunching] = useState(false);
  const [punchAction, setPunchAction] = useState(null); // 'locating_in' | 'saving_in' | 'locating_out' | 'saving_out' | null

  // Real-Time Running Clock
  const [currentDateTime, setCurrentDateTime] = useState(new Date());

  useEffect(() => {
    const timer = setInterval(() => {
      setCurrentDateTime(new Date());
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  const formattedDate =
    currentDateTime.toLocaleDateString('en-US', {
      month: 'long',
      day: '2-digit',
      year: 'numeric',
    }) + ` (${currentDateTime.toLocaleDateString('en-US', { weekday: 'long' })})`;

  const formattedTime = currentDateTime.toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  });

  // SWR Instant Cache Keys
  const cacheKeyToday = `emp_att_today_${currentUser?.id || 'me'}`;
  const cacheKeyLeaves = `emp_leaves_${currentUser?.id || 'me'}`;

  // Today's Status State — SWR immediate 0ms initialization from cache
  const [todayData, setTodayData] = useState(() => getCachedData(cacheKeyToday));
  const [isLoading, setIsLoading] = useState(!todayData);

  // GPS Location State (Cached from on-demand button tap)
  const [gpsLocation, setGpsLocation] = useState(null);
  const [afterHoursModalType, setAfterHoursModalType] = useState(null); // null | 'overtime' | 'weekend_holiday'
  const [evidenceModalUrl, setEvidenceModalUrl] = useState(null);

  // Semi-Monthly DTR State
  const [cutoffPeriod, setCutoffPeriod] = useState('1st_half'); // '1st_half' | '2nd_half'
  const now = new Date();
  const [dtrMonth, setDtrMonth] = useState(now.getMonth() + 1);
  const [dtrYear, setDtrYear] = useState(now.getFullYear());
  const cacheKeyDtr = `emp_dtr_${currentUser?.id || 'me'}_${dtrYear}_${dtrMonth}_${cutoffPeriod}`;
  const [dtrPacket, setDtrPacket] = useState(() => getCachedData(cacheKeyDtr));
  const [isLoadingDtr, setIsLoadingDtr] = useState(!dtrPacket);

  // COS Leave & Official Business Request State
  const [leaveType, setLeaveType] = useState('Sick Leave');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [leaveReason, setLeaveReason] = useState('');
  const [leaveRequests, setLeaveRequests] = useState(() => getCachedData(cacheKeyLeaves) || []);
  const [isLoadingLeaves, setIsLoadingLeaves] = useState(!getCachedData(cacheKeyLeaves));
  const [requestTimelineFilter, setRequestTimelineFilter] = useState('pending');
  const [isSubmittingLeave, setIsSubmittingLeave] = useState(false);

  const countWorkingDays = (sIso, eIso) => {
    if (!sIso) return 0;
    const eUse = eIso && eIso >= sIso ? eIso : sIso;
    const s = new Date(sIso + 'T00:00:00');
    const e = new Date(eUse + 'T00:00:00');
    let count = 0;
    const cur = new Date(s);
    while (cur <= e && count < 60) {
      const dow = cur.getDay();
      if (dow !== 0 && dow !== 6) count += 1;
      cur.setDate(cur.getDate() + 1);
    }
    return count;
  };
  const leaveWorkingDaysCount = countWorkingDays(startDate, endDate || startDate);
  const retroactiveMinIso = (() => {
    const phtMs = Date.now() + 8 * 60 * 60 * 1000 - 30 * 24 * 60 * 60 * 1000;
    return new Date(phtMs).toISOString().slice(0, 10);
  })();

  // Load Today's Status (Silent background revalidation when cached)
  const loadTodayStatus = async (silent = Boolean(todayData)) => {
    try {
      if (!silent) setIsLoading(true);
      const res = await api.attendance.getTodayStatus();
      setTodayData(res);
      setCachedData(cacheKeyToday, res);
    } catch (err) {
      console.warn('Attendance load warning:', err.message);
    } finally {
      if (!silent) setIsLoading(false);
    }
  };

  const watchIdRef = useRef(null);
  const timeoutIdRef = useRef(null);

  // Acquire Fresh High-Accuracy Satellite GPS Position with Cross-Browser Fallback
  const acquireFreshLocation = () => {
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation) {
        return reject(new Error('Geolocation is not supported by your device or browser.'));
      }

      if (watchIdRef.current !== null) {
        navigator.geolocation.clearWatch(watchIdRef.current);
        watchIdRef.current = null;
      }
      if (timeoutIdRef.current !== null) {
        clearTimeout(timeoutIdRef.current);
        timeoutIdRef.current = null;
      }

      let bestPos = null;
      let completed = false;

      const finish = (finalPos = null) => {
        if (completed) return;
        completed = true;
        if (watchIdRef.current !== null) {
          navigator.geolocation.clearWatch(watchIdRef.current);
          watchIdRef.current = null;
        }
        if (timeoutIdRef.current !== null) {
          clearTimeout(timeoutIdRef.current);
          timeoutIdRef.current = null;
        }

        const target = finalPos || bestPos;
        if (target) {
          const loc = {
            latitude: target.coords.latitude,
            longitude: target.coords.longitude,
            accuracy: target.coords.accuracy,
          };
          setGpsLocation(loc);
          resolve(loc);
        } else {
          reject(new Error('Unable to acquire GPS position. Please ensure location services are enabled on your device and try again.'));
        }
      };

      // Stage 2: Standard-Accuracy Wi-Fi / Cell Triangulation Fallback (for Safari, Firefox, Samsung Internet)
      const attemptStandardFallback = () => {
        if (completed) return;
        try {
          navigator.geolocation.getCurrentPosition(
            (pos) => finish(pos),
            (secondErr) => {
              console.warn('Standard GPS fallback error:', secondErr.message);
              if (secondErr.code === 1) {
                completed = true;
                return reject(new Error('Location access permission was denied. Please allow location access in your browser settings.'));
              }
              finish();
            },
            { enableHighAccuracy: false, timeout: 5000, maximumAge: 30000 }
          );
        } catch (e) {
          finish();
        }
      };

      // Stage 1: High-Accuracy Satellite GPS (5 seconds maximum)
      timeoutIdRef.current = setTimeout(() => {
        if (!bestPos) {
          attemptStandardFallback();
        } else {
          finish();
        }
      }, 5000);

      try {
        watchIdRef.current = navigator.geolocation.watchPosition(
          (pos) => {
            if (!bestPos || pos.coords.accuracy < bestPos.coords.accuracy) {
              bestPos = pos;
            }
            if (pos.coords.accuracy && pos.coords.accuracy <= 25) {
              finish(pos);
            }
          },
          (err) => {
            console.warn('High-accuracy GPS lock warning:', err.message);
            if (err.code === 1) {
              if (timeoutIdRef.current) clearTimeout(timeoutIdRef.current);
              completed = true;
              return reject(new Error('Location access permission was denied. Please allow location access in your browser settings.'));
            }
            attemptStandardFallback();
          },
          { enableHighAccuracy: true, timeout: 5000, maximumAge: 0 }
        );
      } catch (err) {
        attemptStandardFallback();
      }
    });
  };

  useEffect(() => {
    return () => {
      if (watchIdRef.current !== null) {
        navigator.geolocation.clearWatch(watchIdRef.current);
      }
      if (timeoutIdRef.current !== null) {
        clearTimeout(timeoutIdRef.current);
      }
    };
  }, []);

  // Load Semi-Monthly DTR Packet
  const loadDtrPacket = async (silent = Boolean(dtrPacket)) => {
    try {
      if (!silent) setIsLoadingDtr(true);
      const res = await api.attendance.getPayrollPacket({
        cutoff: cutoffPeriod,
        month: dtrMonth,
        year: dtrYear,
      });
      setDtrPacket(res);
      setCachedData(cacheKeyDtr, res);
    } catch (err) {
      console.warn('DTR load warning:', err.message);
    } finally {
      if (!silent) setIsLoadingDtr(false);
    }
  };

  // Load User's Submitted Leave & OB Requests
  const loadMyLeaves = async (silent = Boolean(getCachedData(cacheKeyLeaves))) => {
    try {
      if (!silent) setIsLoadingLeaves(true);
      const res = await api.leaves.getMyRequests();
      setLeaveRequests(res || []);
      setCachedData(cacheKeyLeaves, res || []);
    } catch (err) {
      console.warn('Leaves load warning:', err.message);
    } finally {
      if (!silent) setIsLoadingLeaves(false);
    }
  };

  useEffect(() => {
    loadTodayStatus();
    loadDtrPacket();
    const onPresenceUpdated = () => {
      invalidateCache('emp_att_today_');
      loadTodayStatus(false);
    };
    window.addEventListener('performa:presence-updated', onPresenceUpdated);
    return () => window.removeEventListener('performa:presence-updated', onPresenceUpdated);
  }, []);

  // Auto-open 5:15 PM Overtime prompt if employee stays On Campus on a weekday without Overtime logged
  useEffect(() => {
    if (!todayData) return;
    const phtNow = new Date(Date.now() + 8 * 3600 * 1000);
    const phtMins = phtNow.getUTCHours() * 60 + phtNow.getUTCMinutes();
    const todayIso = getTodayPhtIso();
    const promptKey = `performa_web_ot_prompt_${todayIso}`;
    const isWeekendOrHoliday = Boolean(todayData.is_weekend || todayData.is_work_suspended);
    const dutyMode = (todayData.duty_mode || todayData.monitoring_window?.duty_mode || '').toUpperCase();
    const hasExtendedDuty = dutyMode === 'OVERTIME' || dutyMode === 'WEEKEND_HOLIDAY' || dutyMode === 'FINISHING_SHIFT';

    if (
      !isWeekendOrHoliday &&
      !hasExtendedDuty &&
      todayData.is_contract_active !== false &&
      todayData.presence_state === 'on_campus' &&
      phtMins >= 17 * 60 + 15 &&
      phtMins < 17 * 60 + 30
    ) {
      try {
        if (sessionStorage.getItem(promptKey) !== '1') {
          sessionStorage.setItem(promptKey, '1');
          setAfterHoursModalType('overtime');
        }
      } catch {}
    }
  }, [todayData]);

  useEffect(() => {
    if (activeTab === 'dtr') {
      loadDtrPacket();
    } else if (activeTab === 'leaves') {
      loadMyLeaves();
    }
  }, [activeTab, cutoffPeriod, dtrMonth, dtrYear]);

  // Verify Campus Presence on Demand via /attendance/presence-ping
  const handleVerifyPresence = async () => {
    if (isPunching) return;
    setIsPunching(true);
    setPunchAction('locating_in');

    try {
      let coords = null;
      try {
        coords = await acquireFreshLocation();
      } catch (locErr) {
        if (gpsLocation) {
          coords = gpsLocation;
        } else {
          throw locErr;
        }
      }

      setPunchAction('saving_in');

      const res = await api.attendance.presencePing({
        latitude: coords.latitude,
        longitude: coords.longitude,
        accuracy: coords.accuracy,
        source: 'manual',
      });

      const site = res?.geofence_site || 'EVSU Campus';
      const dist = res?.distance_meters;
      const msg =
        res?.status === 'on_campus'
          ? `Presence verified On Campus (${site}).`
          : res?.message || `Checked: currently Off Campus (${dist ?? ''}m from ${site}).`;
      setToast({ type: 'success', message: msg });

      invalidateCache('emp_att_today_');
      invalidateCache('emp_dtr_');
      invalidateCache('dtr_logs_');
      invalidateCache('dept_roster_');
      await loadTodayStatus(false);
      await loadDtrPacket(false);
    } catch (err) {
      setToast({ type: 'error', message: err.message || 'Failed to verify campus presence.' });
    } finally {
      setIsPunching(false);
      setPunchAction(null);
    }
  };

  // Handle Leave / Official Business Submission
  const handleSubmitLeave = async (e) => {
    e.preventDefault();
    if (!startDate || !endDate || !leaveReason.trim()) {
      setToast({ type: 'error', message: 'Please complete Start Date, End Date, and Reason.' });
      return;
    }
    if (endDate < startDate) {
      setToast({ type: 'error', message: 'End Date cannot be earlier than Start Date.' });
      return;
    }

    setIsSubmittingLeave(true);
    try {
      const payload = {
        leave_type: leaveType,
        start_date: startDate,
        end_date: endDate,
        reason: leaveReason.trim(),
      };
      const res = await api.leaves.apply(payload);
      setToast({ type: 'success', message: res.message || `${leaveType} request submitted to Department Head!` });
      setStartDate('');
      setEndDate('');
      setLeaveReason('');
      // Action-Triggered Invalidation: update state & cache immediately
      invalidateCache('emp_leaves_');
      invalidateCache('dept_leaves_');
      invalidateCache('emp_att_today_');
      await loadMyLeaves(false);
      await loadTodayStatus(false);
    } catch (err) {
      setToast({ type: 'error', message: err.message || 'Failed to submit leave request.' });
    } finally {
      setIsSubmittingLeave(false);
    }
  };

  return (
    <div style={{ maxWidth: '1100px', margin: '0 auto' }}>
      {toast && <Toast type={toast.type} message={toast.message} onClose={() => setToast(null)} />}

      {/* Header with Navigation */}
      <div className="flex-between" style={{ marginBottom: '22px', flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <h1 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: '10px' }}>
            {activeTab === 'leaves' ? (
              <>
                <FileText size={28} color="var(--brand-700)" /> Leave &amp; Official Business Requests
              </>
            ) : (
              <>
                <MapPin size={28} color="var(--brand-700)" /> Campus Presence Monitor
              </>
            )}
          </h1>
        </div>
        {activeTab === 'leaves' ? (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setActiveTab('dtr')}
            style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}
          >
            <ArrowLeft size={14} /> Back to Campus Presence
          </button>
        ) : (
          onBack && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={onBack}
              style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}
            >
              <ArrowLeft size={14} /> Back to Dashboard
            </button>
          )
        )}
      </div>

      {/* TAB 1: COMBINED DAILY TIME RECORD (DTR) & CAMPUS PUNCH */}
      {activeTab === 'dtr' && (
        <div>
          {/* Today's Campus Presence Card */}
          {(() => {
            const pState = todayData?.presence_state || 'not_detected';
            const onLeave = Boolean(todayData?.on_approved_leave);
            const monWin = todayData?.monitoring_window;
            const winLabel = monWin?.window_label || todayData?.shift?.monitor_window || '7:45 AM – 5:30 PM';
            const monActive = Boolean(monWin?.is_active);
            const dutyMode = (todayData?.duty_mode || monWin?.duty_mode || '').toUpperCase();
            const isWeekendOrHoliday = Boolean(todayData?.is_weekend || todayData?.is_work_suspended);
            const hasExtendedDuty = dutyMode === 'OVERTIME' || dutyMode === 'WEEKEND_HOLIDAY';
            const phtNow = new Date(Date.now() + 8 * 3600 * 1000);
            const phtMins = phtNow.getUTCHours() * 60 + phtNow.getUTCMinutes();
            const canLogOvertime =
              todayData?.is_contract_active !== false &&
              !isWeekendOrHoliday &&
              !hasExtendedDuty &&
              pState === 'on_campus' &&
              phtMins >= 17 * 60 + 15;
            const canLogWeekend =
              todayData?.is_contract_active !== false &&
              isWeekendOrHoliday &&
              !hasExtendedDuty;

            const displayBadge = onLeave
              ? (todayData?.status || 'EXCUSED')
              : pState === 'on_campus'
              ? (todayData?.signal_stale ? 'LOST SIGNAL' : 'ON CAMPUS')
              : pState === 'off_campus'
              ? 'OFF CAMPUS'
              : todayData?.is_work_suspended
              ? (todayData?.status || 'HOLIDAY')
              : 'NOT DETECTED';

            const badgeClass =
              displayBadge === 'ON CAMPUS'
                ? 'badge-completed'
                : displayBadge === 'LOST SIGNAL'
                ? 'badge-archived'
                : displayBadge === 'OFF CAMPUS'
                ? 'badge-inactive'
                : onLeave
                ? 'badge-active'
                : 'badge-pending';

            return (
              <div className="card" style={{ padding: '24px', marginBottom: '22px' }}>
                <div className="flex-between" style={{ marginBottom: '16px', flexWrap: 'wrap', gap: '12px', alignItems: 'flex-start' }}>
                  <div style={{ flex: '1 1 240px', minWidth: 0 }}>
                    <h3 style={{ margin: '0 0 8px', fontSize: '19px', display: 'flex', alignItems: 'center', gap: '9px' }}>
                      <MapPin size={22} color="var(--brand-700)" style={{ flexShrink: 0 }} />
                      <span>Today's Campus Presence</span>
                    </h3>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                      <span style={{ fontSize: '16.5px', fontWeight: 700, color: 'var(--ink-900)' }}>
                        {formattedDate}
                      </span>
                      <span style={{ color: 'var(--ink-300)', fontSize: '16px' }}>&bull;</span>
                      <span style={{ fontSize: '15px', color: 'var(--ink-700)' }}>
                        Server Time: <strong style={{ color: 'var(--brand-700)', fontFamily: 'monospace', fontSize: '18px', fontWeight: 800 }}>{formattedTime}</strong>
                      </span>
                    </div>
                    <div style={{ marginTop: '6px', fontSize: '13px', color: 'var(--ink-600)' }}>
                      Monitor Window:{' '}
                      <strong style={{ color: monActive ? 'var(--green-700)' : 'var(--ink-800)' }}>
                        {winLabel} PHT ({monActive ? 'Active · 15m foreground tab check' : 'Standby'})
                      </strong>
                    </div>
                  </div>
                  <span
                    className={`badge ${badgeClass}`}
                    style={{
                      fontSize: '12.5px',
                      padding: '5px 12px',
                      fontWeight: 700,
                      maxWidth: '100%',
                      whiteSpace: 'normal',
                      lineHeight: 1.35,
                      textAlign: 'left',
                    }}
                  >
                    {displayBadge}
                  </span>
                </div>

                {/* Browser / iOS Foreground Note */}
                <div
                  style={{
                    marginBottom: '16px',
                    padding: '10px 14px',
                    borderRadius: '10px',
                    background: '#eff6ff',
                    border: '1px solid #bfdbfe',
                    fontSize: '12.5px',
                    color: '#1e40af',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                  }}
                >
                  <ShieldCheck size={16} style={{ flexShrink: 0 }} />
                  <span>
                    Browser mode checks presence when you tap <strong>Verify Presence Now</strong> and sends a 15-minute keep-alive while this tab remains open on screen.
                  </span>
                </div>

            {/* Contract Lock Notice (Pending / Not Started / Expired) */}
            {todayData?.is_contract_active === false && (
              <div
                style={{
                  marginBottom: '18px',
                  padding: '14px 18px',
                  background: todayData?.contract_state === 'EXPIRED' ? '#fef2f2' : '#fffbeb',
                  border: `1px solid ${todayData?.contract_state === 'EXPIRED' ? '#fecaca' : '#fde68a'}`,
                  borderRadius: '10px',
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: '12px',
                }}
              >
                <AlertCircle
                  size={20}
                  color={todayData?.contract_state === 'EXPIRED' ? '#dc2626' : '#d97706'}
                  style={{ flexShrink: 0, marginTop: '2px' }}
                />
                <div style={{ flex: 1 }}>
                  <div
                    style={{
                      fontWeight: 700,
                      fontSize: '14px',
                      color: todayData?.contract_state === 'EXPIRED' ? '#991b1b' : '#92400e',
                    }}
                  >
                    {todayData?.contract_state === 'EXPIRED'
                      ? 'Contract Expired - Attendance Paused'
                      : todayData?.contract_state === 'NOT_STARTED'
                      ? 'Contract Term Has Not Started Yet'
                      : 'Pending Contract Assignment - Attendance Locked'}
                  </div>
                  <div
                    style={{
                      fontSize: '12.5px',
                      color: todayData?.contract_state === 'EXPIRED' ? '#b91c1c' : '#b45309',
                      marginTop: '3px',
                      lineHeight: 1.5,
                    }}
                  >
                    {todayData?.contract_gate_message}
                  </div>
                </div>
              </div>
            )}

            {/* Institutional Holiday Notice */}
            {todayData?.is_holiday && (
              <div
                style={{
                  marginBottom: '18px',
                  padding: '14px 18px',
                  background: '#fffbeb',
                  border: '1px solid #fde68a',
                  borderRadius: '10px',
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: '12px',
                }}
              >
                <AlertCircle size={20} color="#d97706" style={{ flexShrink: 0, marginTop: '2px' }} />
                <div>
                  <div style={{ fontWeight: 700, fontSize: '14px', color: '#92400e' }}>
                    Official Holiday / Work Suspension: {todayData.holiday_name}
                  </div>
                  <div style={{ fontSize: '12.5px', color: '#b45309', marginTop: '2px' }}>
                    {todayData.holiday_type?.replace(/_/g, ' ')} &bull; {todayData.holiday_description || 'Regular university office operations are suspended under CSC and SUC policies.'}
                  </div>
                  <div style={{ fontSize: '12px', color: '#78350f', marginTop: '4px' }}>
                    Contract of Service personnel who do not report today are officially designated as <strong>Official Holiday</strong> (no absent penalty on Form 48). Personnel rendering scheduled emergency or institutional duty may log <strong>Weekend / Holiday Duty &amp; Photo</strong> below.
                  </div>
                </div>
              </div>
            )}

            {/* Time In / Time Out Display */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
                gap: '16px',
                padding: '16px',
                borderRadius: '10px',
                background: todayData?.has_timed_in ? 'var(--green-50)' : '#f8fafc',
                border: todayData?.has_timed_in ? '1px solid var(--green-200)' : '1px solid var(--line)',
                marginBottom: '18px',
              }}
            >
              <div>
                <div className="muted" style={{ fontSize: '11.5px', fontWeight: 700, letterSpacing: '0.04em' }}>ARRIVED</div>
                <div style={{ fontSize: '20px', fontWeight: 700, color: 'var(--ink-900)', marginTop: '4px' }}>
                  {todayData?.time_in || '—'}
                </div>
                {todayData?.is_early && (
                  <div style={{ fontSize: '11.5px', color: 'var(--brand-700)', fontWeight: 600, marginTop: '2px' }}>
                    Credited: {todayData.credited_time_in} (Early Arrival)
                  </div>
                )}
                {todayData?.minutes_late > 0 && (
                  <span style={{ fontSize: '11.5px', color: 'var(--red-600)', fontWeight: 600 }}>
                    Late by {todayData.minutes_late} min(s)
                  </span>
                )}
              </div>

              <div>
                <div className="muted" style={{ fontSize: '11.5px', fontWeight: 700, letterSpacing: '0.04em' }}>
                  {todayData?.has_timed_out ? 'LEFT' : 'LAST SIGNAL'}
                </div>
                <div style={{ fontSize: '20px', fontWeight: 700, color: 'var(--ink-900)', marginTop: '4px' }}>
                  {todayData?.has_timed_out ? (todayData?.time_out || '—') : (todayData?.last_seen_at || '—')}
                </div>
                {todayData?.has_timed_out && (
                  <span style={{ fontSize: '11.5px', color: 'var(--ink-500)', fontWeight: 600 }}>
                    Left EVSU campus
                  </span>
                )}
                {todayData?.overtime_hours > 0 && (
                  <span style={{ display: 'block', fontSize: '11.5px', color: 'var(--green-600)', fontWeight: 600 }}>
                    Overtime / Extended Duty: {todayData.overtime_hours} hr(s)
                  </span>
                )}
              </div>

              <div>
                <div className="muted" style={{ fontSize: '11.5px', fontWeight: 700, letterSpacing: '0.04em' }}>CAMPUS SITE</div>
                <div style={{ fontSize: '18px', fontWeight: 700, color: 'var(--ink-900)', marginTop: '4px' }}>
                  {todayData?.has_timed_in
                    ? (todayData?.geofence_site || 'EVSU Campus Perimeter')
                    : '—'}
                </div>
                <div className="muted" style={{ fontSize: '11.5px', marginTop: '2px' }}>
                  {pState === 'off_campus'
                    ? 'Off-campus GPS hidden (RA 10173)'
                    : 'Supplementary presence radar (not biometric DTR)'}
                </div>
              </div>
            </div>

            {/* Primary Presence Verification & After-Hours / Weekend Buttons */}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', marginTop: '16px' }}>
              <button
                type="button"
                className="btn"
                disabled={isPunching || todayData?.is_contract_active === false}
                onClick={handleVerifyPresence}
                style={{
                  flex: '1 1 220px',
                  padding: '13px 20px',
                  fontWeight: 700,
                  fontSize: '14px',
                  background: todayData?.is_contract_active === false ? '#e2e8f0' : 'var(--brand-700)',
                  color: todayData?.is_contract_active === false ? '#94a3b8' : '#ffffff',
                  border: 'none',
                  cursor: todayData?.is_contract_active === false ? 'not-allowed' : 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px',
                  borderRadius: '10px',
                }}
              >
                <MapPin size={16} />
                {todayData?.is_contract_active === false
                  ? (todayData?.contract_state === 'EXPIRED' ? 'Contract Expired' : 'Awaiting Contract')
                  : punchAction === 'locating_in'
                  ? 'Acquiring GPS...'
                  : punchAction === 'saving_in'
                  ? 'Verifying...'
                  : 'Verify Presence Now'}
              </button>

              {canLogOvertime && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => setAfterHoursModalType('overtime')}
                  style={{
                    flex: '1 1 220px',
                    padding: '13px 18px',
                    fontWeight: 700,
                    fontSize: '13.5px',
                    background: '#fffbeb',
                    color: '#b45309',
                    border: '1.5px solid #fcd34d',
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '8px',
                    borderRadius: '10px',
                  }}
                >
                  <Camera size={16} /> Working Overtime / Leaving?
                </button>
              )}

              {canLogWeekend && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => setAfterHoursModalType('weekend_holiday')}
                  style={{
                    flex: '1 1 220px',
                    padding: '13px 18px',
                    fontWeight: 700,
                    fontSize: '13.5px',
                    background: '#fff',
                    color: 'var(--brand-700)',
                    border: '1.5px solid var(--brand-700)',
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '8px',
                    borderRadius: '10px',
                  }}
                >
                  <Camera size={16} /> Log Weekend / Holiday Duty &amp; Photo
                </button>
              )}
            </div>

            {hasExtendedDuty && (todayData?.after_hours_reason || todayData?.evidence_photo_url) && (
              <div
                style={{
                  marginTop: '14px',
                  padding: '12px 14px',
                  borderRadius: '10px',
                  background: '#fffbeb',
                  border: '1px solid #fde68a',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                  <strong style={{ fontSize: '12.5px', color: '#b45309' }}>
                    {dutyMode === 'WEEKEND_HOLIDAY'
                      ? 'Weekend / Holiday Duty Logged'
                      : 'Overtime Duty Active (Ends on Exit)'}
                  </strong>
                  {todayData?.evidence_photo_url && (
                    <button
                      type="button"
                      onClick={() => setEvidenceModalUrl(todayData.evidence_photo_url)}
                      style={{
                        background: 'none',
                        border: 'none',
                        padding: 0,
                        color: '#1d4ed8',
                        fontSize: '12px',
                        fontWeight: 700,
                        textDecoration: 'underline',
                        cursor: 'pointer',
                      }}
                    >
                      View Photo
                    </button>
                  )}
                </div>
                {todayData?.after_hours_reason && (
                  <div style={{ marginTop: '4px', fontSize: '12.5px', color: 'var(--ink-900)' }}>
                    {todayData.after_hours_reason}
                  </div>
                )}
              </div>
            )}
          </div>
            );
          })()}
          {/* Action Cards: Apply for Leave (Left) & Attendance Logs (Right) */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
              gap: '16px',
              marginBottom: '20px',
            }}
          >
            {/* Left Button: Leave & Official Business */}
            <div
              className="card stat-card-clickable"
              onClick={() => setActiveTab('leaves')}
              style={{
                padding: '18px 22px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                cursor: 'pointer',
                background: '#fff',
                border: '1px solid var(--line)',
                borderRadius: '12px',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
                <div
                  style={{
                    width: '42px',
                    height: '42px',
                    borderRadius: '10px',
                    background: 'var(--brand-50)',
                    color: 'var(--brand-700)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                  }}
                >
                  <FileText size={22} />
                </div>
                <div style={{ fontWeight: 700, fontSize: '15px', color: 'var(--ink-900)' }}>
                  Leave &amp; Official Business
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--brand-700)', fontWeight: 700, fontSize: '13.5px' }}>
                <span>Manage</span>
                <ArrowRight size={16} />
              </div>
            </div>

            {/* Right Button: View Full Attendance Logs */}
            <div
              className="card stat-card-clickable"
              onClick={() => onNavigate && onNavigate('attendance_logs')}
              style={{
                padding: '18px 22px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                cursor: 'pointer',
                background: '#fff',
                border: '1px solid var(--line)',
                borderRadius: '12px',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
                <div
                  style={{
                    width: '42px',
                    height: '42px',
                    borderRadius: '10px',
                    background: 'var(--brand-50)',
                    color: 'var(--brand-700)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                  }}
                >
                  <Calendar size={22} />
                </div>
                <div style={{ fontWeight: 700, fontSize: '15px', color: 'var(--ink-900)' }}>
                  View Full Attendance Records
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--brand-700)', fontWeight: 700, fontSize: '13.5px' }}>
                <span>Open Records</span>
                <ArrowRight size={16} />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: LEAVE & OFFICIAL BUSINESS REQUESTS */}
      {activeTab === 'leaves' && (
        <div>
          <div className="leave-management-grid">
          {/* File a Leave / OB Request Form */}
          <div className="card" style={{ padding: '24px' }}>
            <h3 style={{ margin: '0 0 16px', fontSize: '17px' }}>File Leave / Official Business Request</h3>
            {todayData?.is_contract_active === false && (
              <div
                style={{
                  marginBottom: '16px',
                  padding: '12px 14px',
                  background: todayData?.contract_state === 'EXPIRED' ? '#fef2f2' : '#fffbeb',
                  border: `1px solid ${todayData?.contract_state === 'EXPIRED' ? '#fecaca' : '#fde68a'}`,
                  borderRadius: '8px',
                  fontSize: '12.5px',
                  color: todayData?.contract_state === 'EXPIRED' ? '#991b1b' : '#92400e',
                  lineHeight: 1.45,
                }}
              >
                {todayData?.contract_gate_message}
              </div>
            )}
            <form onSubmit={handleSubmitLeave}>
              <div style={{ marginBottom: '14px' }}>
                <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 600, marginBottom: '6px' }}>
                  Leave / Request Category
                </label>
                <select
                  value={leaveType}
                  onChange={(e) => setLeaveType(e.target.value)}
                  className="form-control"
                  style={{ width: '100%', padding: '9px 12px' }}
                >
                  <option value="Sick Leave">Sick Leave</option>
                  <option value="Vacation Leave">Vacation Leave</option>
                  <option value="Emergency Leave">Emergency Leave</option>
                  <option value="Official Business (OB)">Official Business (OB)</option>
                </select>
              </div>

              <div className="leave-dates-row">
                <div>
                  <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 600, marginBottom: '6px' }}>
                    Start Date
                  </label>
                  <input
                    type="date"
                    value={startDate}
                    min={retroactiveMinIso}
                    onChange={(e) => {
                      const v = e.target.value;
                      setStartDate(v);
                      if (!endDate || endDate < v) setEndDate(v);
                    }}
                    className="form-control"
                    style={{ width: '100%', padding: '9px 12px' }}
                    required
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 600, marginBottom: '6px' }}>
                    End Date
                  </label>
                  <input
                    type="date"
                    value={endDate}
                    min={startDate || retroactiveMinIso}
                    onChange={(e) => setEndDate(e.target.value)}
                    className="form-control"
                    style={{ width: '100%', padding: '9px 12px' }}
                    required
                  />
                </div>
              </div>

              <div style={{ marginBottom: '12px', padding: '9px 12px', borderRadius: '8px', background: '#f8fafc', border: '1px solid var(--line)', fontSize: '11.5px', color: 'var(--ink-600)', lineHeight: 1.45 }}>
                {startDate ? (
                  <span>
                    Covers <strong>{leaveWorkingDaysCount || 1}</strong> working day(s). Approved requests notify your supervisor and excuse covered dates in AI Summarization (retroactive filing allowed up to 30 days).
                  </span>
                ) : (
                  <span>
                    Serves as a verified companion record to official biometrics so supervisors and AI Summarization recognize excused absences or official travel (retroactive filing allowed up to 30 days).
                  </span>
                )}
              </div>

              <div style={{ marginBottom: '18px' }}>
                <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 600, marginBottom: '6px' }}>
                  {leaveType === 'Official Business (OB)' ? 'Off-Campus Assignment & Justification' : 'Reason for Leave'}
                </label>
                <PredictiveTextarea
                  id="leaveReasonInput"
                  rows={4}
                  value={leaveReason}
                  onChange={(e) => setLeaveReason(e.target.value)}
                  placeholder={
                    leaveType === 'Official Business (OB)'
                      ? 'Detail the official off-campus assignment, venue, and purpose...'
                      : `Briefly explain your ${leaveType.toLowerCase()} details and any handover arrangements...`
                  }
                  contextType={
                    leaveType === 'Official Business (OB)'
                      ? 'official_business'
                      : leaveType === 'Sick Leave'
                      ? 'sick_leave'
                      : leaveType === 'Emergency Leave'
                      ? 'emergency_leave'
                      : 'vacation_leave'
                  }
                  fieldName={`leaveReason (${leaveType})`}
                  role={currentUser?.job_title || currentUser?.jobTitle || 'COS Personnel'}
                  department={typeof currentUser?.department === 'object' ? (currentUser?.department?.name || 'Computer Studies Department') : (currentUser?.department || 'Computer Studies Department')}
                  itemContext={`${leaveType} from ${startDate || 'start'} to ${endDate || 'end'}.`}
                  required
                />
              </div>

              <button
                type="submit"
                disabled={isSubmittingLeave || todayData?.is_contract_active === false}
                className="btn btn-primary"
                style={{
                  width: '100%',
                  padding: '11px',
                  fontWeight: 600,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px',
                  opacity: todayData?.is_contract_active === false ? 0.55 : 1,
                  cursor: todayData?.is_contract_active === false ? 'not-allowed' : 'pointer',
                }}
              >
                <Send size={15} />
                {isSubmittingLeave ? 'Submitting Request...' : `Submit ${leaveType}`}
              </button>
            </form>
          </div>

          {/* Past Requests History */}
          {(() => {
            const partitionedRequests = partitionRequestsByTimeline(leaveRequests);
            const visibleItems = partitionedRequests.grouped[requestTimelineFilter] || [];

            return (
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
                My Submitted Requests
              </div>
              <RequestTimelineFilterBar
                value={requestTimelineFilter}
                onChange={setRequestTimelineFilter}
                counts={partitionedRequests.counts}
                includePending={true}
              />
            </div>

            <div style={{ overflowX: 'auto', WebkitOverflowScrolling: 'touch', width: '100%' }}>
              <table className="data-table" style={{ width: '100%', minWidth: '460px' }}>
              <thead>
                <tr>
                  <th>Leave / Request</th>
                  <th>Schedule</th>
                  <th>Duration</th>
                  <th>Status</th>
                  <th>Notes</th>
                </tr>
              </thead>
              <tbody>
                {isLoadingLeaves ? (
                  <tr>
                    <td colSpan={5} style={{ textAlign: 'center', padding: '32px', color: '#64748b' }}>
                      Loading submitted requests...
                    </td>
                  </tr>
                ) : visibleItems.length === 0 ? (
                  <tr>
                    <td colSpan={5} style={{ textAlign: 'center', padding: '32px', color: '#64748b' }}>
                      {REQUEST_BUCKET_META[requestTimelineFilter]?.emptyText || 'No requests submitted yet.'}
                    </td>
                  </tr>
                ) : (
                  visibleItems.map((l) => {
                    const badge = getRequestBadgeStyle(l);
                    const statusMeta = formatRequestStatus(l.status);
                    return (
                      <tr key={l.id}>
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
                        </td>
                        <td style={{ fontSize: '12.5px' }}>
                          {formatRequestScope(l)}
                        </td>
                        <td>
                          <span className={`badge ${statusMeta.badgeClass}`} style={{ fontSize: '11.5px' }}>
                            {statusMeta.label}
                          </span>
                        </td>
                        <td style={{ fontSize: '12px', color: 'var(--ink-700)' }}>
                          {l.review_notes || '—'}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
              </table>
            </div>
          </div>
            );
          })()}
        </div>
      </div>
      )}

      <AfterHoursModal
        isOpen={Boolean(afterHoursModalType)}
        modeType={afterHoursModalType || 'overtime'}
        siteName={todayData?.geofence_site || 'EVSU Campus'}
        onAcquireLocation={acquireFreshLocation}
        onClose={() => setAfterHoursModalType(null)}
        onDismissAccidental={() => setToast({ type: 'success', message: 'Dismissed — no weekend/holiday attendance was recorded.' })}
        onSubmitted={async (_mode, msg) => {
          setToast({ type: 'success', message: msg || 'Saved.' });
          invalidateCache('emp_att_today_');
          invalidateCache('emp_dtr_');
          await loadTodayStatus(false);
          await loadDtrPacket(false);
        }}
      />

      {evidenceModalUrl && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={() => setEvidenceModalUrl(null)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1200,
            background: 'rgba(15, 23, 42, 0.72)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '20px',
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              background: '#fff',
              borderRadius: '14px',
              maxWidth: '540px',
              width: '100%',
              padding: '16px',
              boxShadow: '0 20px 50px rgba(0, 0, 0, 0.25)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '12px' }}>
              <div style={{ fontWeight: 700, fontSize: '14px', color: 'var(--ink-900)' }}>Duty Photo Evidence</div>
              <button
                type="button"
                className="btn btn-sm btn-outline"
                onClick={() => setEvidenceModalUrl(null)}
              >
                Close
              </button>
            </div>
            <img
              src={evidenceModalUrl}
              alt="Duty photo evidence"
              style={{
                width: '100%',
                maxHeight: '70vh',
                objectFit: 'contain',
                borderRadius: '10px',
                border: '1px solid var(--border-1)',
                background: 'var(--bg-subtle)',
              }}
            />
          </div>
        </div>
      )}
    </div>
  );
}
