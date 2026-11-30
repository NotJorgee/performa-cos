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
} from 'lucide-react';
import api from '../../services/api';
import Toast from '../common/Toast';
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

  // Semi-Monthly DTR State
  const [cutoffPeriod, setCutoffPeriod] = useState('1st_half'); // '1st_half' | '2nd_half'
  const now = new Date();
  const [dtrMonth, setDtrMonth] = useState(now.getMonth() + 1);
  const [dtrYear, setDtrYear] = useState(now.getFullYear());
  const cacheKeyDtr = `emp_dtr_${currentUser?.id || 'me'}_${dtrYear}_${dtrMonth}_${cutoffPeriod}`;
  const [dtrPacket, setDtrPacket] = useState(() => getCachedData(cacheKeyDtr));
  const [isLoadingDtr, setIsLoadingDtr] = useState(!dtrPacket);

  // Time & Shift Request State (COS Policy: Make-Up Duty, Use Banked Hours, Official Business)
  const [leaveType, setLeaveType] = useState('Make-Up Duty');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [overtimeHours, setOvertimeHours] = useState('8');
  const [offsetBlockHours, setOffsetBlockHours] = useState('8'); // '4' (Half-Day) | '8' (Full-Day) for single-day Use Banked Hours
  const [selectedDateHoliday, setSelectedDateHoliday] = useState(null);
  const [makeupBalance, setMakeupBalance] = useState(() => todayData?.makeup_balance || null);
  const [leaveReason, setLeaveReason] = useState('');
  const [leaveRequests, setLeaveRequests] = useState(() => getCachedData(cacheKeyLeaves) || []);
  const [isLoadingLeaves, setIsLoadingLeaves] = useState(!getCachedData(cacheKeyLeaves));
  const [requestTimelineFilter, setRequestTimelineFilter] = useState('pending');
  const [isSubmittingLeave, setIsSubmittingLeave] = useState(false);

  // Check if selected Make-Up Duty date is a weekend or Institutional Holiday (1.5x vs 1.0x)
  const selectedDateObj = startDate ? new Date(startDate + 'T00:00:00') : null;
  const isWeekendOt = selectedDateObj ? (selectedDateObj.getDay() === 0 || selectedDateObj.getDay() === 6) : false;
  const weekendDayLabel = selectedDateObj ? selectedDateObj.toLocaleDateString('en-US', { weekday: 'long' }) : '';
  const isNonWorkingMakeup = isWeekendOt || Boolean(selectedDateHoliday?.is_work_suspended);
  const makeupRate = isNonWorkingMakeup ? 1.5 : 1.0;

  useEffect(() => {
    let active = true;
    if (leaveType !== 'Make-Up Duty' || !startDate) {
      setSelectedDateHoliday(null);
      return;
    }
    api.attendance
      .getHolidays({ date: startDate })
      .then((res) => {
        if (active) setSelectedDateHoliday(res?.is_holiday ? res.holiday : null);
      })
      .catch(() => {
        if (active) setSelectedDateHoliday(null);
      });
    return () => {
      active = false;
    };
  }, [leaveType, startDate]);

  // Clamp weekday extended Make-Up Duty hours to 5.0h (5:00 PM to 10:00 PM campus closing)
  useEffect(() => {
    if (leaveType === 'Make-Up Duty' && startDate && !isNonWorkingMakeup && parseFloat(overtimeHours) > 5) {
      setOvertimeHours('5');
    }
  }, [leaveType, startDate, isNonWorkingMakeup, overtimeHours]);

  // Helper to count weekday workdays in [startDate..endDate] for Use Banked Hours preview
  const computeOffsetWorkdaysCount = (sIso, eIso) => {
    if (!sIso) return 0;
    const eUse = eIso && eIso >= sIso ? eIso : sIso;
    const s = new Date(sIso + 'T00:00:00');
    const e = new Date(eUse + 'T00:00:00');
    let count = 0;
    const cur = new Date(s);
    while (cur <= e && count < 15) {
      const dow = cur.getDay();
      if (dow !== 0 && dow !== 6) count += 1;
      cur.setDate(cur.getDate() + 1);
    }
    return count;
  };
  const offsetWorkdaysCount = computeOffsetWorkdaysCount(startDate, endDate || startDate);
  const requestedOffsetHours =
    offsetWorkdaysCount <= 1
      ? Number(offsetBlockHours || 8)
      : offsetWorkdaysCount * 8;
  const availableBankedHours = Number(makeupBalance?.available_hours ?? todayData?.makeup_balance?.available_hours ?? 0);
  const currentMonthStartIso = `${getTodayPhtIso().slice(0, 7)}-01`;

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

  // Load User's Submitted Requests & Make-Up Balance
  const loadMyLeaves = async (silent = Boolean(getCachedData(cacheKeyLeaves))) => {
    try {
      if (!silent) setIsLoadingLeaves(true);
      const [res, bal] = await Promise.all([
        api.leaves.getMyRequests(),
        api.attendance.getMakeupBalance().catch(() => null),
      ]);
      setLeaveRequests(res || []);
      setCachedData(cacheKeyLeaves, res || []);
      if (bal) setMakeupBalance(bal);
    } catch (err) {
      console.warn('Leaves load warning:', err.message);
    } finally {
      if (!silent) setIsLoadingLeaves(false);
    }
  };

  useEffect(() => {
    loadTodayStatus();
    loadDtrPacket();
  }, []);

  useEffect(() => {
    if (activeTab === 'dtr') {
      loadDtrPacket();
    } else if (activeTab === 'leaves') {
      loadMyLeaves();
    }
  }, [activeTab, cutoffPeriod, dtrMonth, dtrYear]);

  // Handle Punch (Time-In or Time-Out) with Integrated On-Demand Satellite GPS Acquisition
  const handlePunch = async (type) => {
    if (isPunching) return;
    setIsPunching(true);
    setPunchAction(type === 'time_in' ? 'locating_in' : 'locating_out');

    try {
      // 1. Automatically acquire fresh GPS satellite coordinates on button tap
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

      setPunchAction(type === 'time_in' ? 'saving_in' : 'saving_out');

      // 2. Submit punch with verified coordinates and accuracy
      const payload = {
        latitude: coords.latitude,
        longitude: coords.longitude,
        accuracy: coords.accuracy,
      };

      let res;
      if (type === 'time_in') {
        res = await api.attendance.timeIn(payload);
      } else {
        res = await api.attendance.timeOut(payload);
      }

      setToast({ type: 'success', message: res.message || 'Punch recorded successfully!' });
      // Action-Triggered Invalidation: update state & cache immediately
      invalidateCache('emp_att_today_');
      invalidateCache('emp_dtr_');
      invalidateCache('dtr_logs_');
      invalidateCache('dept_roster_');
      await loadTodayStatus(false);
      await loadDtrPacket(false);
    } catch (err) {
      setToast({ type: 'error', message: err.message || 'Failed to record attendance punch.' });
    } finally {
      setIsPunching(false);
      setPunchAction(null);
    }
  };

  // Handle Time & Shift Request Submission
  const handleSubmitLeave = async (e) => {
    e.preventDefault();
    const isMakeup = leaveType === 'Make-Up Duty';
    const isOffset = leaveType === 'Use Banked Hours';

    if (!startDate || (!isMakeup && !endDate) || !leaveReason.trim()) {
      setToast({ type: 'error', message: 'Please complete all required fields.' });
      return;
    }

    if (isOffset) {
      if (offsetWorkdaysCount === 0) {
        setToast({ type: 'error', message: 'Selected date(s) fall entirely on weekends. Please select regular workday(s).' });
        return;
      }
      if (offsetWorkdaysCount > 5) {
        setToast({ type: 'error', message: 'Banked hours can only cover up to 5 consecutive working days per request.' });
        return;
      }
      if (availableBankedHours < requestedOffsetHours) {
        setToast({
          type: 'error',
          message: `Insufficient banked hours (${availableBankedHours}h available, ${requestedOffsetHours}h required).`,
        });
        return;
      }
    }

    setIsSubmittingLeave(true);
    try {
      const payload = {
        leave_type: leaveType,
        start_date: startDate,
        end_date: isMakeup ? startDate : (endDate || startDate),
        reason: leaveReason.trim(),
        hours: isMakeup ? (parseFloat(overtimeHours) || 4.0) : isOffset ? requestedOffsetHours : null,
      };
      const res = await api.leaves.apply(payload);
      setToast({ type: 'success', message: res.message || `${leaveType} request submitted to Department Head!` });
      setStartDate('');
      setEndDate('');
      setOvertimeHours('8');
      setOffsetBlockHours('8');
      setLeaveReason('');
      // Action-Triggered Invalidation: update state & cache immediately
      invalidateCache('emp_leaves_');
      invalidateCache('dept_leaves_');
      invalidateCache('emp_att_today_');
      await loadMyLeaves(false);
      await loadTodayStatus(false);
    } catch (err) {
      setToast({ type: 'error', message: err.message || 'Failed to submit request.' });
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
                <FileText size={28} color="var(--brand-700)" /> Time &amp; Shift Requests
              </>
            ) : (
              <>
                <Clock size={28} color="var(--brand-700)" /> Daily Attendance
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
            <ArrowLeft size={14} /> Back to Attendance Clock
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
          {/* Today's Punch Action Card */}
          <div className="card" style={{ padding: '24px', marginBottom: '22px' }}>
            <div className="flex-between" style={{ marginBottom: '18px', flexWrap: 'wrap', gap: '14px', alignItems: 'center' }}>
              <div>
                <h3 style={{ margin: '0 0 8px', fontSize: '19px', display: 'flex', alignItems: 'center', gap: '9px' }}>
                  <Clock size={22} color="var(--brand-700)" /> Today's Attendance Status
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
              </div>
              <span
                className={`badge ${
                  todayData?.status?.toLowerCase().includes('holiday duty')
                    ? 'badge-active'
                    : todayData?.status?.toLowerCase().includes('holiday')
                    ? 'badge-pending'
                    : todayData?.status === 'ON_TIME'
                    ? 'badge-completed'
                    : todayData?.status === 'LATE'
                    ? 'badge-archived'
                    : todayData?.status === 'UNDERTIME'
                    ? 'badge-pending'
                    : todayData?.status === 'OVERTIME' || todayData?.status === 'Make-Up Duty'
                    ? 'badge-active'
                    : todayData?.on_approved_leave
                    ? 'badge-active'
                    : 'badge-inactive'
                }`}
                style={{
                  fontSize: '12.5px',
                  padding: '5px 12px',
                  fontWeight: 700,
                  ...(todayData?.status?.toLowerCase().includes('holiday duty')
                    ? { background: '#ede9fe', color: '#6d28d9', border: '1px solid #ddd6fe' }
                    : todayData?.status?.toLowerCase().includes('holiday')
                    ? { background: '#fef3c7', color: '#92400e', border: '1px solid #fde68a' }
                    : {}),
                }}
              >
                {todayData?.status || 'PENDING PUNCH'}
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
                    Contract of Service personnel who do not report today are officially designated as <strong>Official Holiday</strong> (no absent penalty on Form 48). Personnel rendering scheduled emergency or institutional duty may clock in below for <strong>Holiday Duty / Overtime</strong>.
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
                <div className="muted" style={{ fontSize: '11.5px', fontWeight: 700, letterSpacing: '0.04em' }}>TIME IN</div>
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
                <div className="muted" style={{ fontSize: '11.5px', fontWeight: 700, letterSpacing: '0.04em' }}>TIME OUT</div>
                <div style={{ fontSize: '20px', fontWeight: 700, color: 'var(--ink-900)', marginTop: '4px' }}>
                  {todayData?.time_out || '—'}
                </div>
                {todayData?.undertime_minutes > 0 && (
                  <span style={{ fontSize: '11.5px', color: 'var(--amber-600)', fontWeight: 600 }}>
                    Undertime: {todayData.undertime_minutes} min(s)
                  </span>
                )}
                {todayData?.overtime_hours > 0 && (
                  <span style={{ fontSize: '11.5px', color: 'var(--green-600)', fontWeight: 600 }}>
                    Extra / Make-Up: {todayData.overtime_hours} hr(s)
                    {todayData?.makeup_credited_hours > 0 ? ` (+${todayData.makeup_credited_hours}h banked at ${todayData.makeup_rate || 1}x)` : ''}
                  </span>
                )}
              </div>

              <div>
                <div className="muted" style={{ fontSize: '11.5px', fontWeight: 700, letterSpacing: '0.04em' }}>GEOFENCE PERIMETER</div>
                <div style={{ fontSize: '18px', fontWeight: 700, color: 'var(--ink-900)', marginTop: '4px' }}>
                  {todayData?.has_timed_in
                    ? (todayData?.geofence_site || 'EVSU Campus Perimeter')
                    : '—'}
                </div>
                {todayData?.has_timed_in && todayData?.in_latitude && (
                  <div className="muted" style={{ fontSize: '11.5px', marginTop: '2px' }}>
                    {todayData.in_latitude.toFixed(4)}, {todayData.in_longitude.toFixed(4)}
                  </div>
                )}
              </div>
            </div>

            {/* Punch Action Buttons with Integrated On-Demand Satellite GPS */}
            <div style={{ display: 'flex', gap: '14px', marginTop: '16px' }}>
              <button
                type="button"
                className="btn"
                disabled={isPunching || todayData?.has_timed_in || todayData?.is_contract_active === false}
                onClick={() => handlePunch('time_in')}
                style={{
                  flex: 1,
                  padding: '13px 20px',
                  fontWeight: 700,
                  fontSize: '14px',
                  background: (todayData?.has_timed_in || todayData?.is_contract_active === false) ? '#e2e8f0' : 'var(--brand-700)',
                  color: (todayData?.has_timed_in || todayData?.is_contract_active === false) ? '#94a3b8' : '#ffffff',
                  border: 'none',
                  cursor: (todayData?.has_timed_in || todayData?.is_contract_active === false) ? 'not-allowed' : 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px',
                  borderRadius: '10px',
                }}
              >
                <CheckCircle2 size={16} />
                {todayData?.has_timed_in
                  ? 'Timed In'
                  : todayData?.is_contract_active === false
                  ? (todayData?.contract_state === 'EXPIRED' ? 'Contract Expired' : 'Awaiting Contract')
                  : punchAction === 'locating_in'
                  ? 'Acquiring GPS...'
                  : punchAction === 'saving_in'
                  ? 'Recording Punch...'
                  : todayData?.is_holiday
                  ? 'Holiday Duty Clock-In'
                  : 'Clock In'}
              </button>

              <button
                type="button"
                className="btn"
                disabled={isPunching || !todayData?.has_timed_in || todayData?.has_timed_out}
                onClick={() => handlePunch('time_out')}
                style={{
                  flex: 1,
                  padding: '13px 20px',
                  fontWeight: 700,
                  fontSize: '14px',
                  background: (!todayData?.has_timed_in || todayData?.has_timed_out) ? '#e2e8f0' : 'var(--ink-800, #1e293b)',
                  color: (!todayData?.has_timed_in || todayData?.has_timed_out) ? '#94a3b8' : '#ffffff',
                  border: 'none',
                  cursor: (!todayData?.has_timed_in || todayData?.has_timed_out) ? 'not-allowed' : 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px',
                  borderRadius: '10px',
                }}
              >
                <Clock size={16} />
                {todayData?.has_timed_out
                  ? 'Timed Out'
                  : punchAction === 'locating_out'
                  ? 'Acquiring GPS...'
                  : punchAction === 'saving_out'
                  ? 'Recording Punch...'
                  : 'Clock Out'}
              </button>
            </div>
          </div>
          {/* Action Cards: Apply for Leave (Left) & Attendance Logs (Right) */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
              gap: '16px',
              marginBottom: '20px',
            }}
          >
            {/* Left Button: Time & Shift Requests */}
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
                  Time &amp; Shift Requests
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

      {/* TAB 2: TIME & SHIFT REQUESTS */}
      {activeTab === 'leaves' && (
        <div>
          {/* Make-Up Duty Banked Hours Ledger Banner (CSC-DBM JC No. 2, s. 2004 Caps) */}
          {(() => {
            const bal = makeupBalance || todayData?.makeup_balance || {
              available_hours: 0,
              earned_hours: 0,
              spent_hours: 0,
              pending_deduction_hours: 0,
              month_earned_hours: 0,
              monthly_cap: 40,
              balance_cap: 120,
            };
            return (
              <div
                className="card"
                style={{
                  padding: '16px 20px',
                  marginBottom: '18px',
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))',
                  gap: '14px',
                  alignItems: 'center',
                  background: '#fafbfc',
                }}
              >
                <div>
                  <div className="muted" style={{ fontSize: '11px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                    Banked Make-Up Hours
                  </div>
                  <div style={{ fontSize: '22px', fontWeight: 800, color: 'var(--brand-700)', marginTop: '2px' }}>
                    {Number(bal.available_hours || 0).toFixed(1)} hrs
                    <span className="muted" style={{ fontSize: '12px', fontWeight: 500 }}> / {bal.balance_cap || 120}h cap</span>
                  </div>
                </div>

                <div>
                  <div className="muted" style={{ fontSize: '11px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                    Earned This Month
                  </div>
                  <div style={{ fontSize: '16px', fontWeight: 700, color: 'var(--ink-900)', marginTop: '3px' }}>
                    {Number(bal.month_earned_hours || 0).toFixed(1)} hrs
                    <span className="muted" style={{ fontSize: '12px', fontWeight: 500 }}> / {bal.monthly_cap || 40}h cap</span>
                  </div>
                </div>

                <div>
                  <div className="muted" style={{ fontSize: '11px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                    Lifetime Earned / Used
                  </div>
                  <div style={{ fontSize: '14px', fontWeight: 600, color: 'var(--ink-800)', marginTop: '4px' }}>
                    +{Number(bal.earned_hours || 0).toFixed(1)}h earned &bull; -{Number(bal.spent_hours || 0).toFixed(1)}h used
                    {Number(bal.pending_deduction_hours || 0) > 0 && (
                      <span style={{ color: 'var(--amber-600)' }}> ({Number(bal.pending_deduction_hours).toFixed(1)}h pending)</span>
                    )}
                  </div>
                </div>

                <div style={{ fontSize: '11.5px', color: 'var(--ink-600)', lineHeight: 1.45 }}>
                  <strong>CSC–DBM JC No. 2 Rates:</strong> Weekdays <strong>1.0x</strong> &bull; Weekends/Holidays <strong>1.5x</strong>. Banked after verified Time-In &amp; Time-Out.
                </div>
              </div>
            );
          })()}

          <div className="leave-management-grid">
          {/* File a Request Form */}
          <div className="card" style={{ padding: '24px' }}>
            <h3 style={{ margin: '0 0 16px', fontSize: '17px' }}>New Time &amp; Shift Request</h3>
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
                  Request Category
                </label>
                <select
                  value={leaveType}
                  onChange={(e) => {
                    const nextType = e.target.value;
                    setLeaveType(nextType);
                    if (nextType === 'Make-Up Duty' && startDate) {
                      setEndDate(startDate);
                    }
                  }}
                  className="form-control"
                  style={{ width: '100%', padding: '9px 12px' }}
                >
                  <option value="Make-Up Duty">Make-Up Duty (Earn / Bank Hours)</option>
                  <option value="Use Banked Hours">Use Banked Hours (Make-Up Offset)</option>
                  <option value="Official Business (OB)">Official Business (OB) — Local Off-Campus</option>
                </select>
              </div>

              {leaveType === 'Make-Up Duty' ? (
                <div>
                  {startDate && (
                    <div style={{ marginBottom: '10px', display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
                      <span
                        style={{
                          display: 'inline-block',
                          fontSize: '11.5px',
                          fontWeight: 700,
                          padding: '3px 8px',
                          borderRadius: '6px',
                          backgroundColor: isNonWorkingMakeup ? '#f3e8ff' : '#f1f5f9',
                          color: isNonWorkingMakeup ? '#7e22ce' : '#334155',
                          border: `1px solid ${isNonWorkingMakeup ? '#d8b4fe' : '#cbd5e1'}`,
                        }}
                      >
                        {selectedDateHoliday?.is_work_suspended
                          ? `Holiday Duty (${selectedDateHoliday.name}) • 1.5x Rate`
                          : isWeekendOt
                          ? `Non-Working Day (${weekendDayLabel}) • 1.5x Rate`
                          : 'Weekday Extended Shift (After 5:00 PM) • 1.0x Rate'}
                      </span>
                      <span style={{ fontSize: '12px', color: 'var(--ink-600)', fontWeight: 600 }}>
                        Est. Credit: +{((parseFloat(overtimeHours) || 0) * makeupRate).toFixed(1)}h banked
                      </span>
                    </div>
                  )}

                  <div className="leave-dates-row" style={{ marginBottom: '10px' }}>
                    <div style={{ flex: 1 }}>
                      <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 600, marginBottom: '6px' }}>
                        Target Duty Date
                      </label>
                      <input
                        type="date"
                        value={startDate}
                        onChange={(e) => {
                          setStartDate(e.target.value);
                          setEndDate(e.target.value);
                        }}
                        className="form-control"
                        style={{ width: '100%', padding: '9px 12px' }}
                        required
                      />
                    </div>
                    <div style={{ flex: 1 }}>
                      <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 600, marginBottom: '6px' }}>
                        Requested Duty Hours
                      </label>
                      <select
                        value={overtimeHours}
                        onChange={(e) => setOvertimeHours(e.target.value)}
                        className="form-control"
                        style={{ width: '100%', padding: '9px 12px' }}
                      >
                        {(isNonWorkingMakeup || !startDate
                          ? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
                          : [1, 2, 3, 4, 5]
                        ).map((h) => (
                          <option key={h} value={h}>
                            {h}.0 {h === 1 ? 'Hour' : 'Hours'} ({(h * makeupRate).toFixed(1)}h @ {makeupRate}x)
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div style={{ marginBottom: '12px', padding: '9px 12px', borderRadius: '8px', background: '#f8fafc', border: '1px solid var(--line)', fontSize: '11.5px', color: 'var(--ink-600)', lineHeight: 1.45 }}>
                    Strict COA rule: Hours are banked only after verified Time-In and Time-Out on the scheduled date (1h lunch deducted for spans over 5h on non-working days; capped at approved hours).
                  </div>
                </div>
              ) : leaveType === 'Use Banked Hours' ? (
                <div>
                  <div className="leave-dates-row">
                    <div>
                      <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 600, marginBottom: '6px' }}>
                        Start Date
                      </label>
                      <input
                        type="date"
                        value={startDate}
                        min={currentMonthStartIso}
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
                        min={startDate || currentMonthStartIso}
                        onChange={(e) => setEndDate(e.target.value)}
                        className="form-control"
                        style={{ width: '100%', padding: '9px 12px' }}
                        required
                      />
                    </div>
                  </div>

                  {offsetWorkdaysCount <= 1 && (
                    <div style={{ marginBottom: '12px' }}>
                      <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 600, marginBottom: '6px' }}>
                        Time-Off Block (CSC–DBM JC No. 2, s. 2004)
                      </label>
                      <select
                        value={offsetBlockHours}
                        onChange={(e) => setOffsetBlockHours(e.target.value)}
                        className="form-control"
                        style={{ width: '100%', padding: '9px 12px' }}
                      >
                        <option value="8">Full Day Offset (8.0 Hours)</option>
                        <option value="4">Half-Day Offset (4.0 Hours)</option>
                      </select>
                    </div>
                  )}

                  {startDate && (
                    <div
                      style={{
                        marginBottom: '12px',
                        padding: '10px 12px',
                        borderRadius: '8px',
                        fontSize: '12px',
                        lineHeight: 1.45,
                        background: availableBankedHours < requestedOffsetHours || offsetWorkdaysCount > 5 || offsetWorkdaysCount === 0 ? '#fef2f2' : '#ecfdf5',
                        border: `1px solid ${availableBankedHours < requestedOffsetHours || offsetWorkdaysCount > 5 || offsetWorkdaysCount === 0 ? '#fecaca' : '#a7f3d0'}`,
                        color: availableBankedHours < requestedOffsetHours || offsetWorkdaysCount > 5 || offsetWorkdaysCount === 0 ? '#991b1b' : '#065f46',
                      }}
                    >
                      {offsetWorkdaysCount === 0 ? (
                        <span>Selected dates fall only on weekends. Choose at least 1 workday.</span>
                      ) : offsetWorkdaysCount > 5 ? (
                        <span>Exceeds 5 consecutive working day limit ({offsetWorkdaysCount} workdays selected).</span>
                      ) : availableBankedHours < requestedOffsetHours ? (
                        <span>
                          Insufficient balance: requires <strong>{requestedOffsetHours}h</strong> for {offsetWorkdaysCount} workday(s), but only <strong>{availableBankedHours.toFixed(1)}h</strong> available.
                        </span>
                      ) : (
                        <span>
                          Covers <strong>{offsetWorkdaysCount}</strong> workday(s) &bull; Deducts <strong>{requestedOffsetHours}h</strong> &bull; Remaining after approval: <strong>{(availableBankedHours - requestedOffsetHours).toFixed(1)}h</strong>
                        </span>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <div>
                  <div className="leave-dates-row">
                    <div>
                      <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 600, marginBottom: '6px' }}>
                        Start Date
                      </label>
                      <input
                        type="date"
                        value={startDate}
                        onChange={(e) => {
                          setStartDate(e.target.value);
                          if (!endDate || endDate < e.target.value) setEndDate(e.target.value);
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
                        min={startDate || undefined}
                        onChange={(e) => setEndDate(e.target.value)}
                        className="form-control"
                        style={{ width: '100%', padding: '9px 12px' }}
                        required
                      />
                    </div>
                  </div>
                  <div style={{ marginBottom: '12px', padding: '9px 12px', borderRadius: '8px', background: '#eff6ff', border: '1px solid #bfdbfe', fontSize: '11.5px', color: '#1e40af', lineHeight: 1.45 }}>
                    Local off-campus university travel/deliverables per COA Resolution No. 2021-044 &amp; EO No. 77, s. 2019.
                  </div>
                </div>
              )}

              <div style={{ marginBottom: '18px' }}>
                <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 600, marginBottom: '6px' }}>
                  {leaveType === 'Make-Up Duty'
                    ? 'Deliverables & Work Plan'
                    : leaveType === 'Use Banked Hours'
                    ? 'Reason / Handover Notes'
                    : 'Off-Campus Assignment & Deliverables'}
                </label>
                <PredictiveTextarea
                  id="leaveReasonInput"
                  rows={4}
                  value={leaveReason}
                  onChange={(e) => setLeaveReason(e.target.value)}
                  placeholder={
                    leaveType === 'Make-Up Duty'
                      ? 'Detail the specific deliverables, laboratory maintenance, or office outputs to accomplish during Make-Up Duty...'
                      : leaveType === 'Use Banked Hours'
                      ? 'State the reason for using banked hours and confirm handover/coverage of urgent tasks...'
                      : 'Detail the official local off-campus assignment, venue, and contract deliverables...'
                  }
                  contextType={
                    leaveType === 'Make-Up Duty'
                      ? 'makeup_duty'
                      : leaveType === 'Use Banked Hours'
                      ? 'use_banked_hours'
                      : 'official_business'
                  }
                  fieldName={
                    leaveType === 'Make-Up Duty'
                      ? `makeupDeliverables (${overtimeHours} hrs)`
                      : `requestReason (${leaveType})`
                  }
                  role={currentUser?.job_title || currentUser?.jobTitle || 'COS Personnel'}
                  department={typeof currentUser?.department === 'object' ? (currentUser?.department?.name || 'Computer Studies Department') : (currentUser?.department || 'Computer Studies Department')}
                  itemContext={
                    leaveType === 'Make-Up Duty'
                      ? `Make-Up Duty Request for ${startDate || 'target date'} (${overtimeHours} hrs at ${makeupRate}x rate).`
                      : leaveType === 'Use Banked Hours'
                      ? `Use Banked Hours Offset for ${startDate || 'date'} to ${endDate || 'date'} (${requestedOffsetHours} hrs).`
                      : `Official Business (OB) Slip for ${startDate || 'date'} to ${endDate || 'date'}. Local off-campus assignment.`
                  }
                  required
                />
              </div>

              <button
                type="submit"
                disabled={
                  isSubmittingLeave ||
                  todayData?.is_contract_active === false ||
                  (leaveType === 'Use Banked Hours' &&
                    startDate &&
                    (availableBankedHours < requestedOffsetHours || offsetWorkdaysCount === 0 || offsetWorkdaysCount > 5))
                }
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
                {isSubmittingLeave
                  ? 'Submitting Request...'
                  : leaveType === 'Make-Up Duty'
                  ? 'Submit Make-Up Duty Request'
                  : leaveType === 'Use Banked Hours'
                  ? 'Submit Banked Hours Offset'
                  : 'Submit Official Business Slip'}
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
                  <th>Category</th>
                  <th>Schedule</th>
                  <th>Scope &amp; Credits</th>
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
    </div>
  );
}
