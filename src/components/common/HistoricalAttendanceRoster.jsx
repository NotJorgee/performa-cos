import React, { useState, useEffect } from 'react';
import {
  Calendar,
  Search,
  Download,
  MapPin,
  Building2,
  Camera,
  X,
} from 'lucide-react';
import api from '../../services/api';
import Toast from './Toast';
import PunchLocationModal from './PunchLocationModal';
import { EVSU_DEPARTMENTS, groupDepartmentsByDomain } from '../../utils/departments';
import { exportToExcel } from '../../utils/excelExport';
import { getCachedData, setCachedData } from '../../utils/swrCache';

export default function HistoricalAttendanceRoster({
  currentUser,
  departmentId = null,
  departmentName = '',
  isHR = false,
  initialTodayRoster = null,
}) {
  // Format today as YYYY-MM-DD
  const getTodayISO = () => {
    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  };

  const getRosterCacheKey = (dateStr, dept) =>
    `hist_roster_${isHR ? 'hr' : (currentUser?.id || 'dh')}_${!isHR && departmentId ? departmentId : (dept || 'ALL')}_${dateStr}`;
  const [selectedEvidence, setSelectedEvidence] = useState(null);

  const resolveSeededRoster = (dateStr, dept) => {
    const cached = getCachedData(getRosterCacheKey(dateStr, dept));
    if (cached) return cached;
    if (
      dateStr === getTodayISO() &&
      initialTodayRoster &&
      Array.isArray(initialTodayRoster.roster) &&
      (!isHR || !dept || dept === 'ALL')
    ) {
      return initialTodayRoster;
    }
    return null;
  };

  const [selectedDate, setSelectedDate] = useState(() => getTodayISO());
  const [selectedDept, setSelectedDept] = useState(isHR ? 'ALL' : (departmentName || 'ALL'));
  const [departmentsList, setDepartmentsList] = useState(() => {
    const cachedDepts = getCachedData('departments_list');
    return Array.isArray(cachedDepts) && cachedDepts.length > 0 ? cachedDepts : EVSU_DEPARTMENTS;
  });
  const [rosterData, setRosterData] = useState(() =>
    resolveSeededRoster(getTodayISO(), isHR ? 'ALL' : (departmentName || 'ALL'))
  );
  const [isLoading, setIsLoading] = useState(() => !resolveSeededRoster(getTodayISO(), isHR ? 'ALL' : (departmentName || 'ALL')));
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [toast, setToast] = useState(null);
  const [selectedPunchMap, setSelectedPunchMap] = useState(null);

  useEffect(() => {
    if (!isHR) return;
    let cancelled = false;
    api.departments
      .list()
      .then((res) => {
        if (!cancelled && Array.isArray(res) && res.length > 0) {
          setDepartmentsList(res);
          setCachedData('departments_list', res);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isHR]);

  // Fetch roster for selected date and department (SWR silent revalidation when cached/seeded)
  const fetchRoster = async (dateStr, dept) => {
    const seeded = resolveSeededRoster(dateStr, dept);
    if (seeded) {
      setRosterData(seeded);
      setIsLoading(false);
    } else {
      setIsLoading(true);
    }
    try {
      const params = {};
      if (!isHR && departmentId) {
        params.department_id = departmentId;
      } else if (isHR && dept && dept !== 'ALL') {
        params.department_name = dept;
      }
      const res = await api.attendance.getDepartmentRoster(dateStr, params);
      if (res) {
        setRosterData(res);
        setCachedData(getRosterCacheKey(dateStr, dept), res);
      }
    } catch (err) {
      console.warn('Historical roster fetch warning:', err.message);
      if (!seeded) {
        setToast({ type: 'error', message: err.message || 'Failed to load historical attendance roster.' });
      }
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchRoster(selectedDate, selectedDept);
  }, [selectedDate, selectedDept, departmentId]);

  // Export Data (Excel .xlsx)
  const handleExportData = () => {
    const list = rosterData?.roster || [];
    if (list.length === 0) {
      setToast({ type: 'warning', message: 'No records available to export for this date.' });
      return;
    }

    setToast({ type: 'info', message: 'Generating Excel attendance roster...' });
    setTimeout(() => {
      try {
        const headers = [
          'Employee ID',
          'Personnel Name',
          'Department',
          'Shift Schedule',
          'Arrived',
          'Left',
          'Presence Status',
          'Campus Site',
          'DAR Accomplishment',
          'Tasks Count',
        ];

        const rows = list.map((item) => [
          item.employee_id_number || '',
          item.name || '',
          item.department || '',
          item.official_time || '8:00 AM - 5:00 PM',
          item.time_in || '—',
          item.time_out || '—',
          item.status || 'Not Timed In',
          item.geofence_site || '—',
          item.dar_submitted ? 'Submitted' : 'Not submitted',
          item.dar_tasks_count || 0,
        ]);

        const safeDept = (selectedDept === 'ALL' ? (departmentName || 'All_Departments') : selectedDept).replace(/[^a-zA-Z0-9_-]/g, '_');
        exportToExcel({
          filename: `EVSU_Department_Attendance_Roster_${safeDept}_${selectedDate}.xlsx`,
          sheetName: 'Attendance Roster',
          headers,
          rows,
        });

        setToast({
          type: 'success',
          message: `Roster for ${rosterData?.date || selectedDate} exported successfully as Excel (.xlsx).`,
        });
      } catch (err) {
        console.error('Failed to export roster:', err);
        setToast({ type: 'error', message: 'Failed to export roster. Please try again.' });
      }
    }, 250);
  };

  // Filter roster by search and presence status
  const filteredRoster = (rosterData?.roster || []).filter((item) => {
    const q = searchQuery.toLowerCase();
    const matchesSearch =
      (item.name || '').toLowerCase().includes(q) ||
      (item.employee_id_number || '').toLowerCase().includes(q) ||
      (item.job_title || '').toLowerCase().includes(q) ||
      (item.department || '').toLowerCase().includes(q);

    if (!matchesSearch) return false;

    if (statusFilter === 'ALL') return true;
    if (statusFilter === 'on_time') return item.badge_type === 'on_time' || item.badge_type === 'off_campus';
    if (statusFilter === 'late') return item.badge_type === 'late';
    if (statusFilter === 'leave') return item.badge_type === 'leave';
    if (statusFilter === 'holiday') return item.badge_type === 'holiday';
    if (statusFilter === 'holiday_duty') return item.badge_type === 'holiday_duty' || item.badge_type === 'overtime';
    if (statusFilter === 'pending') return item.badge_type === 'pending';
    return true;
  });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
      {toast && <Toast type={toast.type} message={toast.message} onClose={() => setToast(null)} />}

      {/* Date & Filter Control Bar */}
      <div
        className="card no-print"
        style={{
          padding: '18px 22px',
          background: 'linear-gradient(180deg, #ffffff 0%, #fafbfc 100%)',
          border: '1px solid var(--line)',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '16px',
          }}
        >
          {/* Left: Date Picker & Scope Selectors */}
          <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '16px' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
              <label style={{ fontSize: '12px', fontWeight: 700, color: 'var(--ink-700)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                Select Roster Date:
              </label>
              <input
                type="date"
                value={selectedDate}
                max={getTodayISO()}
                onChange={(e) => setSelectedDate(e.target.value)}
                className="form-control"
                style={{
                  padding: '7px 12px',
                  fontSize: '13.5px',
                  fontWeight: 600,
                  borderRadius: '7px',
                  border: '1px solid var(--line)',
                  background: '#fff',
                  color: 'var(--ink-900)',
                  cursor: 'pointer',
                  width: '180px',
                }}
              />
            </div>

            {/* HR Department Filter Dropdown */}
            {isHR && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                <label style={{ fontSize: '12px', fontWeight: 700, color: 'var(--ink-700)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                  Department Scope:
                </label>
                <select
                  value={selectedDept}
                  onChange={(e) => setSelectedDept(e.target.value)}
                  className="form-control"
                  style={{
                    padding: '7px 12px',
                    fontSize: '13px',
                    fontWeight: 600,
                    borderRadius: '7px',
                    border: '1px solid var(--line)',
                    background: '#fff',
                    color: 'var(--ink-900)',
                    cursor: 'pointer',
                    minWidth: '220px',
                  }}
                >
                  <option value="ALL">All University Departments</option>
                  {groupDepartmentsByDomain(departmentsList).map((grp) => (
                    <optgroup key={grp.key} label={grp.label}>
                      {grp.items.map((dept) => {
                        const dName = typeof dept === 'object' && dept !== null ? dept.name : dept;
                        return (
                          <option key={dName} value={dName}>
                            {dName}
                          </option>
                        );
                      })}
                    </optgroup>
                  ))}
                </select>
              </div>
            )}
          </div>

          {/* Right: Download Action Button */}
          <div style={{ display: 'flex', alignItems: 'center' }}>
            <button
              type="button"
              className="btn btn-sm"
              onClick={handleExportData}
              disabled={isLoading || !rosterData?.roster?.length}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                background: '#15803d',
                color: '#ffffff',
                borderColor: '#15803d',
                fontWeight: 700,
                fontSize: '13px',
                padding: '8px 16px',
                borderRadius: '7px',
                cursor: isLoading || !rosterData?.roster?.length ? 'not-allowed' : 'pointer',
                boxShadow: '0 1px 2px rgba(0,0,0,0.05)',
              }}
              title="Download historical attendance roster as Excel workbook"
            >
              <Download size={15} /> Export Data
            </button>
          </div>
        </div>
      </div>

      {/* Roster Table Card */}
      <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
        {/* Table Header Strip */}
        <div
          style={{
            padding: '16px 20px',
            borderBottom: '1px solid var(--line)',
            background: '#ffffff',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '14px',
          }}
        >
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <Calendar size={18} color="var(--brand-700)" />
              <h2 style={{ fontSize: '16.5px', fontWeight: 800, margin: 0, color: 'var(--ink-900)' }}>
                Department Campus Presence Log — {rosterData?.date || selectedDate}
              </h2>
              {rosterData?.is_holiday && (
                <span
                  className="badge"
                  style={{
                    background: '#fef3c7',
                    color: '#92400e',
                    border: '1px solid #fde68a',
                    fontSize: '11px',
                    fontWeight: 700,
                  }}
                >
                  {rosterData.holiday_name}
                </span>
              )}
            </div>
          </div>

          {/* Search & Filter Inputs */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'nowrap' }} className="no-print">
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="form-control"
              style={{ width: '150px', height: '34px', padding: '0 10px', fontSize: '12.5px', cursor: 'pointer', flexShrink: 0 }}
            >
              <option value="ALL">All Statuses</option>
              <option value="on_time">Present / On-Time</option>
              <option value="late">Late Arrivals</option>
              <option value="leave">Leave / Official Business</option>
              <option value="holiday">Official Holiday</option>
              <option value="pending">Not Detected</option>
            </select>

            <div style={{ position: 'relative', width: '220px', flexShrink: 0 }}>
              <Search
                size={14}
                color="#94a3b8"
                style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)' }}
              />
              <input
                type="text"
                placeholder="Search subordinate..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="form-control"
                style={{ width: '100%', paddingLeft: '32px', fontSize: '12.5px', height: '34px' }}
              />
            </div>
          </div>
        </div>

        {/* Institutional Holiday Notice */}
        {rosterData?.is_holiday && (
          <div
            style={{
              padding: '12px 20px',
              background: '#fffbeb',
              borderBottom: '1px solid #fef3c7',
              display: 'flex',
              alignItems: 'center',
              gap: '10px',
              fontSize: '13px',
              color: '#92400e',
            }}
          >
            <div style={{ fontWeight: 700, color: '#d97706' }}>Notice:</div>
            <div>
              <span style={{ fontWeight: 700 }}>Official Holiday / Work Suspension: {rosterData.holiday_name}</span>{' '}
              &bull; {rosterData.holiday_type?.replace(/_/g, ' ')}
              <span style={{ color: '#b45309', marginLeft: '6px' }}>
                — {rosterData.holiday_description || 'Regular university office operations are suspended under CSC/SUC policy.'}
              </span>
            </div>
          </div>
        )}

        {/* Table Content */}
        <div style={{ overflowX: 'auto' }}>
          <table className="data-table">
            <thead>
              <tr>
                <th>Employee Name</th>
                {isHR && <th>Department</th>}
                <th>Arrived</th>
                <th>Left</th>
                <th>Presence Status</th>
                <th>Campus Site</th>
                <th>DAR Accomplishment</th>
              </tr>
            </thead>
            <tbody>
              {isLoading ? (
                <tr>
                  <td colSpan={isHR ? 7 : 6} style={{ textAlign: 'center', padding: '36px', color: 'var(--ink-600)' }}>
                    Loading attendance roster for {selectedDate}...
                  </td>
                </tr>
              ) : filteredRoster.length === 0 ? (
                <tr>
                  <td colSpan={isHR ? 7 : 6} style={{ textAlign: 'center', padding: '36px', color: '#64748b' }}>
                    No attendance records logged for {rosterData?.date || selectedDate}.
                  </td>
                </tr>
              ) : (
                filteredRoster.map((sub) => (
                  <tr key={sub.id}>
                    <td>
                      <div style={{ fontWeight: 600, fontSize: '13.5px', color: 'var(--ink-900)' }}>
                        {sub.name}
                      </div>
                      <div className="muted" style={{ fontSize: '11.5px' }}>
                        {sub.employee_id_number} &bull; {sub.job_title}
                      </div>
                    </td>

                    {isHR && (
                      <td style={{ fontSize: '12.5px', color: 'var(--ink-700)' }}>
                        {sub.department || '—'}
                      </td>
                    )}

                    <td>
                      {sub.time_in !== '—' ? (
                        <button
                          type="button"
                          onClick={() =>
                            setSelectedPunchMap({
                              punchType: 'time_in',
                              employeeName: sub.name,
                              employeeId: sub.employee_id_number,
                              jobTitle: sub.job_title,
                              department: sub.department || departmentName,
                              time: sub.time_in,
                              date: rosterData?.date || selectedDate,
                              latitude: sub.in_latitude,
                              longitude: sub.in_longitude,
                              geofenceSite: sub.geofence_site,
                            })
                          }
                          title="Click to view Arrival GPS location on map"
                          style={{
                            background: 'none',
                            border: 'none',
                            padding: 0,
                            margin: 0,
                            cursor: 'pointer',
                            textAlign: 'left',
                            fontFamily: 'inherit',
                            color: 'inherit',
                          }}
                        >
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '13px', fontWeight: 700, color: '#15803d' }}>
                            <MapPin size={13} style={{ flexShrink: 0 }} />
                            <span>{sub.time_in}</span>
                          </div>
                          {sub.is_early && (
                            <div style={{ fontSize: '11px', color: 'var(--brand-700)', fontWeight: 600 }}>
                              Credited: {sub.credited_time_in}
                            </div>
                          )}
                        </button>
                      ) : (
                        <span style={{ fontSize: '13px', color: 'var(--ink-400)' }}>—</span>
                      )}
                    </td>

                    <td>
                      {sub.time_out !== '—' ? (
                        <button
                          type="button"
                          onClick={() =>
                            setSelectedPunchMap({
                              punchType: 'time_out',
                              employeeName: sub.name,
                              employeeId: sub.employee_id_number,
                              jobTitle: sub.job_title,
                              department: sub.department || departmentName,
                              time: sub.time_out,
                              date: rosterData?.date || selectedDate,
                              latitude: sub.out_latitude,
                              longitude: sub.out_longitude,
                              geofenceSite: sub.geofence_site,
                            })
                          }
                          title="Click to view Departure GPS location on map"
                          style={{
                            background: 'none',
                            border: 'none',
                            padding: 0,
                            margin: 0,
                            cursor: 'pointer',
                            textAlign: 'left',
                            fontFamily: 'inherit',
                            color: 'inherit',
                          }}
                        >
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '13px', fontWeight: 700, color: 'var(--brand-700)' }}>
                            <MapPin size={13} style={{ flexShrink: 0 }} />
                            <span>{sub.time_out}</span>
                          </div>
                        </button>
                      ) : (
                        <span style={{ fontSize: '13px', color: 'var(--ink-400)' }}>—</span>
                      )}
                    </td>

                    <td>
                      <span
                        className={`badge ${
                          sub.badge_type === 'on_time' || sub.badge_type === 'off_campus'
                            ? 'badge-completed'
                            : sub.badge_type === 'late'
                            ? 'badge-archived'
                            : sub.badge_type === 'leave'
                            ? 'badge-active'
                            : sub.badge_type === 'holiday'
                            ? 'badge-pending'
                            : sub.badge_type === 'holiday_duty' || sub.badge_type === 'overtime'
                            ? 'badge-active'
                            : 'badge-inactive'
                        }`}
                        style={{
                          fontSize: '11.5px',
                          ...(sub.badge_type === 'holiday'
                            ? { background: '#fef3c7', color: '#92400e', border: '1px solid #fde68a', fontWeight: 600 }
                            : sub.badge_type === 'holiday_duty'
                            ? { background: '#ede9fe', color: '#6d28d9', border: '1px solid #ddd6fe', fontWeight: 700 }
                            : {}),
                        }}
                      >
                        {sub.status}
                      </span>
                      {sub.after_hours_reason && (
                        <div style={{ marginTop: '4px', fontSize: '11px', color: 'var(--ink-700)', maxWidth: '220px' }}>
                          {sub.after_hours_reason}
                          {sub.evidence_photo_url && (
                            <button
                              type="button"
                              onClick={() => setSelectedEvidence(sub)}
                              style={{
                                marginLeft: '6px',
                                background: '#eff6ff',
                                color: '#1d4ed8',
                                border: '1px solid #bfdbfe',
                                borderRadius: '4px',
                                padding: '1px 6px',
                                fontSize: '10.5px',
                                fontWeight: 700,
                                cursor: 'pointer',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '3px',
                              }}
                            >
                              <Camera size={11} /> View Photo
                            </button>
                          )}
                        </div>
                      )}
                    </td>

                    <td style={{ fontSize: '12.5px' }}>
                      {sub.geofence_site && sub.geofence_site !== '—' && (sub.time_in !== '—' || sub.time_out !== '—') ? (
                        <button
                          type="button"
                          onClick={() =>
                            setSelectedPunchMap({
                              punchType: sub.time_in !== '—' ? 'time_in' : 'time_out',
                              employeeName: sub.name,
                              employeeId: sub.employee_id_number,
                              jobTitle: sub.job_title,
                              department: sub.department || departmentName,
                              time: sub.time_in !== '—' ? sub.time_in : sub.time_out,
                              date: rosterData?.date || selectedDate,
                              latitude: sub.time_in !== '—' ? sub.in_latitude : sub.out_latitude,
                              longitude: sub.time_in !== '—' ? sub.in_longitude : sub.out_longitude,
                              geofenceSite: sub.geofence_site,
                            })
                          }
                          title="Click to view Geofence Perimeter on map"
                          style={{
                            background: 'none',
                            border: 'none',
                            padding: 0,
                            margin: 0,
                            cursor: 'pointer',
                            textAlign: 'left',
                            fontFamily: 'inherit',
                            color: 'var(--brand-700)',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '4px',
                            fontWeight: 600,
                          }}
                        >
                          <Building2 size={12} style={{ flexShrink: 0 }} />
                          <span>{sub.geofence_site}</span>
                        </button>
                      ) : (
                        <span style={{ color: 'var(--ink-500)' }}>{sub.geofence_site}</span>
                      )}
                    </td>

                    <td>
                      {sub.dar_submitted ? (
                        <span style={{ fontSize: '12px', color: 'var(--green-700, #15803d)', fontWeight: 600 }}>
                          {sub.dar_tasks_count} task(s) logged
                        </span>
                      ) : (
                        <span className="muted" style={{ fontSize: '12px' }}>
                          Not submitted
                        </span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* GPS Punch Location Map Modal */}
      <PunchLocationModal
        isOpen={Boolean(selectedPunchMap)}
        onClose={() => setSelectedPunchMap(null)}
        punchData={selectedPunchMap}
      />

      {/* Read-Only Overtime / Weekend Duty Evidence Viewer */}
      {selectedEvidence && (
        <div
          className="modal-overlay open"
          style={{ zIndex: 1150 }}
          onClick={(e) => {
            if (e.target === e.currentTarget) setSelectedEvidence(null);
          }}
        >
          <div className="modal-card" style={{ maxWidth: '520px', width: '92%' }}>
            <div className="modal-header">
              <div>
                <div className="card-title" style={{ margin: 0 }}>
                  {selectedEvidence.duty_mode === 'WEEKEND_HOLIDAY' ? 'Weekend / Holiday Duty Evidence' : 'Overtime Evidence'}
                </div>
                <div className="muted" style={{ fontSize: '12px', marginTop: '2px' }}>
                  {selectedEvidence.name} &bull; {selectedEvidence.employee_id_number}
                  {selectedEvidence.evidence_submitted_at ? ` • Logged ${selectedEvidence.evidence_submitted_at}` : ''}
                </div>
              </div>
              <button type="button" className="modal-close" onClick={() => setSelectedEvidence(null)} aria-label="Close">
                <X size={18} />
              </button>
            </div>
            <div style={{ marginBottom: '12px', fontSize: '13px', color: 'var(--ink-800)', lineHeight: 1.5 }}>
              <strong>Activity / Purpose:</strong> {selectedEvidence.after_hours_reason}
            </div>
            {selectedEvidence.evidence_photo_url && (
              <div style={{ borderRadius: '8px', overflow: 'hidden', border: '1px solid var(--line)', background: '#f8fafc' }}>
                <img
                  src={selectedEvidence.evidence_photo_url}
                  alt="Overtime / Weekend Duty Evidence"
                  style={{ width: '100%', maxHeight: '360px', objectFit: 'contain', display: 'block' }}
                />
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
