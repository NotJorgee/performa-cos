import React, { useState, useEffect, useMemo } from 'react';
import {
  FileText,
  Camera,
  X,
  Printer,
  FileDown,
  ArrowLeft,
  Calendar,
  ExternalLink,
  ShieldCheck,
  RefreshCw,
} from 'lucide-react';
import { api } from '../../services/api';
import evsuSeal from '../../assets/images/evsu-seal.png';
import Toast from '../common/Toast';
import { generateDarPdf } from '../../utils/darPdf';
import { getDepartmentSupervisor, isGenericSupervisorPlaceholder } from '../../utils/departments';
import { getCachedData, setCachedData } from '../../utils/swrCache';

export default function MonthlyReport({
  employeeId = null,
  employeeIdNumber = null,
  employeeName = 'Jorge Mikhael Gubantes',
  department = 'Computer Studies Department',
  supervisorName = null,
  onBack = null,
  backLabel = 'Back to Renewals & Evaluations',
  onNavigate = null,
  onDownload = null,
  downloadLabel = 'Download DAR Report (PDF)',
  cyclePeriod = null,
  initialRecords = null,
}) {
  const safeDeptName = typeof department === 'object' && department !== null
    ? (department.name || 'Computer Studies Department')
    : (department || 'Computer Studies Department');

  const resolvedSupervisor =
    (supervisorName && !isGenericSupervisorPlaceholder(supervisorName) ? supervisorName : null) ||
    (typeof department === 'object' && department?.supervisor?.full_name ? department.supervisor.full_name : null) ||
    getDepartmentSupervisor(department);

  // Month & Filter States (Full Month view by default; specific dates chosen in Download Modal)
  const now = new Date();
  const currentMonthName = now.toLocaleString('en-US', { month: 'long' });
  const currentYearStr = String(now.getFullYear());

  const [selectedMonth, setSelectedMonth] = useState(currentMonthName);
  const [selectedYear, setSelectedYear] = useState(currentYearStr);
  const [previewPhoto, setPreviewPhoto] = useState(null);

  // Download Date Picker Modal State
  const [showDownloadModal, setShowDownloadModal] = useState(false);
  const [pdfStartDate, setPdfStartDate] = useState('');
  const [pdfEndDate, setPdfEndDate] = useState('');
  const [excludedPdfDates, setExcludedPdfDates] = useState(() => new Set());

  const targetUserId = employeeId || api?.auth?.getCurrentUser()?.id || null;
  const getMonthlyCacheKey = (m, y) => `monthly_dar_${targetUserId || 'me'}_${m}_${y}_full_month`;

  const [records, setRecords] = useState(() => {
    if (Array.isArray(initialRecords)) return initialRecords;
    return getCachedData(getMonthlyCacheKey(currentMonthName, currentYearStr)) || [];
  });
  const [isLoading, setIsLoading] = useState(() => {
    if (Array.isArray(initialRecords)) return false;
    return !getCachedData(getMonthlyCacheKey(currentMonthName, currentYearStr));
  });
  const [fetchError, setFetchError] = useState(null);
  const [toastMsg, setToastMsg] = useState(null);
  const [toastType, setToastType] = useState('success');

  // Standard Calendar Months
  const months = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
  ];

  // Fetch full-month accumulated DAR records from backend database (SWR cached per month/year)
  useEffect(() => {
    // If initialRecords was explicitly passed and valid, use that
    if (Array.isArray(initialRecords) && initialRecords.length > 0) {
      setRecords(initialRecords);
      setIsLoading(false);
      return;
    }

    let isMounted = true;
    const cacheKey = getMonthlyCacheKey(selectedMonth, selectedYear);
    const cached = getCachedData(cacheKey);
    if (Array.isArray(cached)) {
      setRecords(cached);
      setIsLoading(false);
    } else {
      setIsLoading(true);
    }
    setFetchError(null);

    api.dar
      .monthly(targetUserId, selectedMonth === 'All Months' ? null : selectedMonth, Number(selectedYear), 'full_month')
      .then((data) => {
        if (!isMounted) return;
        if (Array.isArray(data)) {
          setRecords(data);
          setCachedData(cacheKey, data);
        } else {
          setRecords([]);
        }
        setIsLoading(false);
      })
      .catch((err) => {
        if (!isMounted) return;
        console.warn('Unable to load accumulated DAR records:', err.message);
        if (!cached) {
          setFetchError('Failed to fetch accumulated logs: ' + (err.message || 'Server error'));
          setRecords([]);
        }
        setIsLoading(false);
      });

    return () => {
      isMounted = false;
    };
  }, [employeeId, initialRecords, selectedMonth, selectedYear]);

  // Generous years list (past 5 years through next year, plus any from data)
  const availableYears = useMemo(() => {
    const yearsSet = new Set(records.map((r) => r.year).filter(Boolean));
    const currentNum = now.getFullYear();
    for (let y = currentNum - 4; y <= currentNum + 1; y++) {
      yearsSet.add(String(y));
    }
    return Array.from(yearsSet).sort().reverse();
  }, [records]);

  const monthBounds = useMemo(() => {
    const monthIdx = months.indexOf(selectedMonth);
    const yrNum = Number(selectedYear) || now.getFullYear();
    if (monthIdx < 0) {
      return { startIso: `${yrNum}-01-01`, endIso: `${yrNum}-12-31`, daysInMonth: 31 };
    }
    const mm = String(monthIdx + 1).padStart(2, '0');
    const daysInMonth = new Date(yrNum, monthIdx + 1, 0).getDate();
    return {
      startIso: `${yrNum}-${mm}-01`,
      endIso: `${yrNum}-${mm}-${String(daysInMonth).padStart(2, '0')}`,
      daysInMonth,
    };
  }, [selectedMonth, selectedYear, months]);

  // Dynamic Coverage Label for current month selection (no fixed quincena suffix)
  const cutoffLabel = useMemo(() => {
    if (selectedMonth === 'All Months') {
      return `Annual Accomplishment Records (${selectedYear})`;
    }
    return `${selectedMonth} 01–${String(monthBounds.daysInMonth).padStart(2, '0')}, ${selectedYear}`;
  }, [selectedMonth, selectedYear, monthBounds.daysInMonth]);

  // Check if the selected month hasn't started yet relative to today
  const isPeriodFuture = useMemo(() => {
    const currentYear = now.getFullYear();
    const currentMonthIdx = now.getMonth();

    const selYear = Number(selectedYear);
    const selMonthIdx = months.indexOf(selectedMonth);

    if (selYear > currentYear) return true;
    if (selYear < currentYear) return false;
    return selMonthIdx > currentMonthIdx;
  }, [now, selectedYear, selectedMonth, months]);

  const resolveRecordIsoDate = (rec) => {
    if (rec?.logDate && /^\d{4}-\d{2}-\d{2}/.test(String(rec.logDate))) {
      return String(rec.logDate).slice(0, 10);
    }
    const yr = rec?.year || selectedYear;
    const mIdx = months.indexOf(rec?.month || selectedMonth);
    if (mIdx >= 0 && rec?.day != null) {
      return `${yr}-${String(mIdx + 1).padStart(2, '0')}-${String(rec.day).padStart(2, '0')}`;
    }
    if (rec?.dateSubmitted) {
      const m = String(rec.dateSubmitted).match(/\b([A-Za-z]{3})\s+(\d{1,2}),\s+(\d{4})/);
      if (m) {
        const shortIdx = months.findIndex((mo) => mo.toLowerCase().startsWith(m[1].toLowerCase()));
        if (shortIdx >= 0) {
          return `${m[3]}-${String(shortIdx + 1).padStart(2, '0')}-${String(parseInt(m[2], 10)).padStart(2, '0')}`;
        }
      }
    }
    return '';
  };

  // Filter records by selected Month and Year (full month display)
  const filteredRecords = useMemo(() => {
    return records.filter((rec) => {
      const matchesMonth = selectedMonth === 'All Months' || rec.month === selectedMonth;
      const matchesYear = !selectedYear || String(rec.year) === String(selectedYear);
      return matchesMonth && matchesYear;
    });
  }, [records, selectedMonth, selectedYear]);

  // Logged dates inside the active month for quick per-date selection in the modal
  const loggedDatesInMonth = useMemo(() => {
    const counts = new Map();
    filteredRecords.forEach((rec) => {
      const iso = resolveRecordIsoDate(rec);
      if (iso) counts.set(iso, (counts.get(iso) || 0) + 1);
    });
    return Array.from(counts.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([iso, count]) => ({ iso, count }));
  }, [filteredRecords]);

  const pdfSelectedRecords = useMemo(() => {
    if (!pdfStartDate && !pdfEndDate) return filteredRecords;
    return filteredRecords.filter((rec) => {
      const iso = resolveRecordIsoDate(rec);
      if (!iso) return true;
      if (pdfStartDate && iso < pdfStartDate) return false;
      if (pdfEndDate && iso > pdfEndDate) return false;
      if (excludedPdfDates.has(iso)) return false;
      return true;
    });
  }, [filteredRecords, pdfStartDate, pdfEndDate, excludedPdfDates]);

  const pdfCoverageLabel = useMemo(() => {
    const s = pdfStartDate || monthBounds.startIso;
    const e = pdfEndDate || monthBounds.endIso;
    if (s === monthBounds.startIso && e === monthBounds.endIso && excludedPdfDates.size === 0) {
      return cutoffLabel;
    }
    const fmt = (iso) => {
      const [y, m, d] = iso.split('-').map(Number);
      if (!y || !m || !d) return iso;
      return `${months[m - 1]} ${String(d).padStart(2, '0')}, ${y}`;
    };
    if (s === e) return fmt(s);
    const [sy, sm, sd] = s.split('-');
    const [ey, em, ed] = e.split('-');
    if (sy === ey && sm === em) {
      return `${months[Number(sm) - 1]} ${sd}–${ed}, ${sy}`;
    }
    return `${fmt(s)} – ${fmt(e)}`;
  }, [pdfStartDate, pdfEndDate, monthBounds, excludedPdfDates, cutoffLabel, months]);

  const openDownloadModal = () => {
    setPdfStartDate(monthBounds.startIso);
    setPdfEndDate(monthBounds.endIso);
    setExcludedPdfDates(new Set());
    setShowDownloadModal(true);
  };

  const [isExportingPdf, setIsExportingPdf] = useState(false);

  // Handle Print / PDF Export for selected dates
  const handlePrint = async () => {
    if (isExportingPdf) return;
    const targetRecords = showDownloadModal ? pdfSelectedRecords : filteredRecords;
    const targetLabel = showDownloadModal ? pdfCoverageLabel : cutoffLabel;
    if (targetRecords.length === 0) {
      setToastType('warning');
      setToastMsg('No accomplishment records fall inside the selected dates.');
      return;
    }
    try {
      setIsExportingPdf(true);
      setToastType('info');
      setToastMsg('Generating official DAR report PDF...');
      let savedFilename = 'EVSU_COS_DAR.pdf';
      if (onDownload) {
        const res = await onDownload(targetRecords, targetLabel);
        if (typeof res === 'string') savedFilename = res;
      } else {
        savedFilename = await generateDarPdf({
          employee: { idNumber: employeeIdNumber },
          employeeName,
          employeeIdNumber,
          department: safeDeptName,
          cutoffLabel: targetLabel,
          records: targetRecords,
          supervisorName: resolvedSupervisor,
        });
      }
      setShowDownloadModal(false);
      setToastType('success');
      setToastMsg(`Successfully generated and downloaded DAR PDF: ${savedFilename}`);
    } catch (err) {
      console.error('Failed to export DAR PDF:', err);
      setToastType('error');
      setToastMsg('Failed to generate DAR PDF. Opening print dialog...');
      window.print();
    } finally {
      setIsExportingPdf(false);
      setTimeout(() => setToastMsg(null), 4500);
    }
  };

  return (
    <div className="mar-container">
      {/* Institutional Floating Toast Notification */}
      <Toast message={toastMsg} type={toastType} onClose={() => setToastMsg(null)} />

      {/* Printable Letterhead Header (Always rendered for @media print, hidden on screen) */}
      <div className="mar-print-header" style={{ display: 'none' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '14px', marginBottom: '8px' }}>
          <img src={evsuSeal} alt="EVSU Seal" style={{ width: '60px', height: '60px', objectFit: 'contain' }} />
          <div style={{ textAlign: 'center' }}>
            <div style={{ fontSize: '11pt', fontWeight: 700, textTransform: 'uppercase' }}>Republic of the Philippines</div>
            <div style={{ fontSize: '13pt', fontWeight: 800, textTransform: 'uppercase', color: '#8b0000' }}>
              Eastern Visayas State University
            </div>
            <div style={{ fontSize: '10pt', fontWeight: 600 }}>Ormoc City Campus — Ormoc City, Leyte</div>
          </div>
        </div>
        <div style={{ textAlign: 'center', marginTop: '10px', borderTop: '2px solid #000', paddingTop: '8px' }}>
          <div style={{ fontSize: '12pt', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.5px' }}>
            Individual Accomplishment Report (DAR)
          </div>
          <div style={{ fontSize: '10pt', color: '#333', marginTop: '3px' }}>
            Coverage Period: <b>{cutoffLabel}</b>
          </div>
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: '12px', fontSize: '10pt', borderBottom: '1px solid #000', paddingBottom: '6px' }}>
          <div><strong>Employee:</strong> {employeeName}</div>
          <div><strong>Department:</strong> {safeDeptName}</div>
        </div>
      </div>

      {/* Screen Page Header (Hidden when printing) */}
      <div className="flex-between no-print" style={{ marginBottom: '20px', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <h1 style={{ margin: 0, fontSize: '24px' }}>
            Accumulated DAR Records{employeeName ? `: ${employeeName}` : ''}
          </h1>
        </div>
        <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={openDownloadModal}
            disabled={isExportingPdf || filteredRecords.length === 0}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              cursor: isExportingPdf || filteredRecords.length === 0 ? 'not-allowed' : 'pointer',
              opacity: isExportingPdf || filteredRecords.length === 0 ? 0.65 : 1,
            }}
            title="Select dates and download official Daily Accomplishment Report as PDF"
          >
            <FileDown size={15} />
            <span>{isExportingPdf ? 'Generating PDF...' : downloadLabel}</span>
          </button>

          {onBack && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={onBack}
              style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}
            >
              <ArrowLeft size={14} />
              <span>{backLabel}</span>
            </button>
          )}
        </div>
      </div>

      {/* Month & Year Filter Bar (Hidden when printing) */}
      <div className="card no-print" style={{ marginBottom: '20px', padding: '14px 20px' }}>
        <div className="flex-between" style={{ gap: '16px', flexWrap: 'wrap', alignItems: 'center' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
            <Calendar size={16} color="var(--brand-700)" />
            <span style={{ fontWeight: 700, fontSize: '13.5px', color: 'var(--ink-800)' }}>
              Showing Full Month: {selectedMonth} {selectedYear}
            </span>
          </div>

          {/* Month & Year Selectors */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <span style={{ fontWeight: 700, fontSize: '13px' }}>Month:</span>
            <select
              className="form-control"
              style={{ minWidth: '150px', width: 'auto', padding: '6px 12px', fontSize: '13px', cursor: 'pointer' }}
              value={selectedMonth}
              onChange={(e) => setSelectedMonth(e.target.value)}
            >
              {months.map((m) => (
                <option key={m} value={m}>{m}</option>
              ))}
            </select>

            <select
              className="form-control"
              style={{ minWidth: '95px', width: 'auto', padding: '6px 12px', fontSize: '13px', cursor: 'pointer' }}
              value={selectedYear}
              onChange={(e) => setSelectedYear(e.target.value)}
            >
              {availableYears.map((y) => (
                <option key={y} value={y}>{y}</option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {fetchError && (
        <div className="flash flash-danger no-print" style={{ marginBottom: '16px' }}>
          {fetchError}
        </div>
      )}

      {/* Compiled Accomplishment Table Card */}
      <div className="card mar-table-card" style={{ padding: 0, overflow: 'hidden' }}>
        <div className="flex-between no-print" style={{ padding: '16px 20px', borderBottom: '1px solid var(--line)', background: '#fff' }}>
          <div>
            <div className="card-title" style={{ margin: 0, fontSize: '16px' }}>
              Daily Accomplishment Records ({cutoffLabel})
            </div>
            <span className="muted" style={{ fontSize: '12.5px' }}>
              Showing {filteredRecords.length} verified task accomplishment record(s)
            </span>
          </div>
        </div>

        <div style={{ overflowX: 'auto' }}>
          <table className="data-table" style={{ margin: 0, width: '100%' }}>
            <thead>
              <tr>
                <th style={{ width: '15%' }}>Date &amp; Time</th>
                <th style={{ width: '25%' }}>Job Description / Task</th>
                <th style={{ width: '28%' }}>Specific Work Accomplished</th>
                <th style={{ width: '10%' }}>Quantity</th>
                <th style={{ width: '10%', textAlign: 'center' }} className="no-print">Photo Evidence</th>
                <th style={{ width: '12%' }}>Verification &amp; Remarks</th>
              </tr>
            </thead>
            <tbody>
              {isLoading ? (
                <tr>
                  <td colSpan="6" style={{ textAlign: 'center', padding: '48px 20px', color: 'var(--ink-500)' }}>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                      <RefreshCw size={18} className="spin" />
                      <span>Loading accumulated accomplishment reports...</span>
                    </div>
                  </td>
                </tr>
              ) : filteredRecords.length > 0 ? (
                filteredRecords.map((row) => (
                  <tr key={row.id}>
                    <td style={{ fontSize: '13px', whiteSpace: 'nowrap' }}>
                      <b>{row.dateSubmitted.split(',')[0]}</b>
                      <div className="muted" style={{ fontSize: '11.5px' }}>
                        {row.dateSubmitted.split(',').slice(1).join(',')}
                      </div>
                    </td>
                    <td>
                      <b style={{ fontSize: '13.5px', color: 'var(--ink-900)' }}>{row.jobDescription}</b>
                    </td>
                    <td style={{ fontSize: '13px', lineHeight: 1.45 }}>
                      {row.workAccomplished}
                    </td>
                    <td>
                      <span className="badge badge-dept" style={{ fontWeight: 600 }}>
                        {row.quantity || '1 task'}
                      </span>
                    </td>
                    <td style={{ textAlign: 'center' }} className="no-print">
                      {row.photoEvidenceUrl ? (
                        <button
                          type="button"
                          style={{ border: 'none', background: 'none', cursor: 'pointer', padding: 0 }}
                          onClick={() => setPreviewPhoto(row)}
                          title="Click to view full geotagged photo proof"
                        >
                          <img
                            src={row.photoEvidenceUrl}
                            alt="Evidence"
                            style={{
                              width: '44px',
                              height: '44px',
                              objectFit: 'cover',
                              borderRadius: '6px',
                              border: '1px solid var(--line)',
                              boxShadow: '0 1px 3px rgba(0,0,0,0.1)',
                            }}
                          />
                        </button>
                      ) : (
                        <span className="muted" style={{ fontSize: '12px' }}>&mdash;</span>
                      )}
                    </td>
                    <td style={{ fontSize: '12.5px', color: 'var(--ink-700)' }}>
                      {row.isGeofenceValid && (
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', color: '#15803d', fontWeight: 600, fontSize: '11.5px', marginBottom: '2px' }}>
                          <ShieldCheck size={13} />
                          <span>Geotag Verified</span>
                        </div>
                      )}
                      <div>{row.remarks || '—'}</div>
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan="6" style={{ textAlign: 'center', padding: '48px 20px', color: 'var(--ink-500)' }}>
                    {isPeriodFuture ? (
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '8px' }}>
                        <Calendar size={32} color="#94a3b8" />
                        <div style={{ fontWeight: 600, fontSize: '14.5px', color: 'var(--ink-800)' }}>
                          Period Has Not Started Yet
                        </div>
                        <div style={{ fontSize: '13px', color: 'var(--ink-500)', maxWidth: '440px', lineHeight: 1.5 }}>
                          This month ({cutoffLabel}) has not started yet. Accomplishments can be logged once this period begins.
                        </div>
                      </div>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '8px' }}>
                        <FileText size={32} color="#94a3b8" />
                        <div style={{ fontWeight: 600, fontSize: '14.5px', color: 'var(--ink-800)' }}>
                          No Accomplishment Records Logged
                        </div>
                        <div style={{ fontSize: '13px', color: 'var(--ink-500)', maxWidth: '440px', lineHeight: 1.5 }}>
                          No daily accomplishment reports were submitted for this period ({cutoffLabel}).
                        </div>
                      </div>
                    )}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Table Footer with Summary Counter (Hidden when printing) */}
        {!isLoading && filteredRecords.length > 0 && (
          <div className="flex-between no-print" style={{ padding: '12px 20px', borderTop: '1px solid var(--line)', background: '#fafbfc' }}>
            <span className="muted" style={{ fontSize: '12px' }}>
              Total entries displayed: <b>{filteredRecords.length}</b> verified logs
            </span>
            <div style={{ fontSize: '12px', color: 'var(--ink-500)' }}>
              Period: <b>{cutoffLabel}</b>
            </div>
          </div>
        )}
      </div>

      {/* Official Signatures Section (Rendered for Print) */}
      <div className="mar-print-signatures" style={{ display: 'none', marginTop: '40px', justifyContent: 'space-around' }}>
        <div style={{ width: '42%', textAlign: 'center' }}>
          <div style={{ fontSize: '10pt', marginBottom: '40px', fontWeight: 600 }}>Prepared By:</div>
          <div style={{ borderTop: '1px solid #000', paddingTop: '4px', fontWeight: 700, fontSize: '10pt' }}>
            {employeeName.toUpperCase()}
          </div>
          <div style={{ fontSize: '9pt', color: '#444' }}>COS Employee / Personnel</div>
        </div>

        <div style={{ width: '42%', textAlign: 'center' }}>
          <div style={{ fontSize: '10pt', marginBottom: '40px', fontWeight: 600 }}>Noted &amp; Verified By:</div>
          <div style={{ borderTop: '1px solid #000', paddingTop: '4px', fontWeight: 700, fontSize: '10pt', whiteSpace: 'nowrap' }}>
            {resolvedSupervisor.toUpperCase()}
          </div>
          <div style={{ fontSize: '9pt', color: '#444' }}>Immediate Supervisor (Dept Head)</div>
        </div>
      </div>

      {/* Photo Evidence Modal Popup */}
      {previewPhoto && (
        <div className="modal-overlay open" onClick={() => setPreviewPhoto(null)}>
          <div
            className="modal-card"
            style={{ maxWidth: '640px', textAlign: 'center' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <div className="card-title" style={{ margin: 0, display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Camera size={18} color="var(--brand-700)" />
                <span>Verified DAR Photo Evidence</span>
              </div>
              <button
                type="button"
                className="modal-close"
                onClick={() => setPreviewPhoto(null)}
                aria-label="Close modal"
              >
                <X size={18} />
              </button>
            </div>

            <div style={{ marginTop: '14px', background: '#0f172a', borderRadius: '8px', overflow: 'hidden', padding: '6px' }}>
              <img
                src={previewPhoto.photoEvidenceUrl}
                alt="Full Evidence"
                style={{ width: '100%', maxHeight: '440px', objectFit: 'contain', display: 'block' }}
              />
            </div>

            <div
              style={{
                marginTop: '12px',
                textAlign: 'left',
                background: 'var(--surface-50)',
                padding: '10px 14px',
                borderRadius: '6px',
                border: '1px solid var(--line)',
                fontSize: '12px',
              }}
            >
              <div><strong>Task:</strong> {previewPhoto.jobDescription}</div>
              <div style={{ marginTop: '3px' }}><strong>Accomplishment:</strong> {previewPhoto.workAccomplished}</div>
              <div style={{ marginTop: '3px' }}><strong>Date Submitted:</strong> {previewPhoto.dateSubmitted}</div>
              <div style={{ marginTop: '3px', color: '#059669', fontWeight: 600 }}>
                {previewPhoto.campusSite || 'EVSU Ormoc Campus'} &bull; Tamper-Proof Geotag Badge Active
              </div>
            </div>

            <div style={{ marginTop: '12px', display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
              <a
                href={previewPhoto.photoEvidenceUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-sm"
                style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}
              >
                <ExternalLink size={13} />
                <span>Open High-Res Original</span>
              </a>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => setPreviewPhoto(null)}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
      {showDownloadModal && (
        <div
          className="mar-no-print"
          onClick={() => setShowDownloadModal(false)}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.55)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 9999,
            padding: '20px',
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              background: '#fff',
              borderRadius: '14px',
              width: '100%',
              maxWidth: '540px',
              boxShadow: '0 20px 45px rgba(0,0,0,0.22)',
              overflow: 'hidden',
              border: '1px solid var(--border, #e2e8f0)',
            }}
          >
            <div style={{ padding: '18px 22px', borderBottom: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <div style={{ fontSize: '16px', fontWeight: 700, color: 'var(--ink-900, #0f172a)' }}>
                  Select Dates for DAR PDF
                </div>
                <div style={{ fontSize: '12px', color: 'var(--ink-500, #64748b)', marginTop: '2px' }}>
                  {cutoffLabel}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowDownloadModal(false)}
                style={{
                  background: 'transparent',
                  border: 'none',
                  fontSize: '20px',
                  lineHeight: 1,
                  cursor: 'pointer',
                  color: '#64748b',
                  padding: '4px 8px',
                }}
                aria-label="Close modal"
              >
                ×
              </button>
            </div>

            <div style={{ padding: '20px 22px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#475569', marginBottom: '6px' }}>
                    From Date
                  </label>
                  <input
                    type="date"
                    value={pdfStartDate}
                    min={monthBounds.startIso}
                    max={pdfEndDate || monthBounds.endIso}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (!val) return;
                      setPdfStartDate(val);
                      if (pdfEndDate && val > pdfEndDate) {
                        setPdfEndDate(val);
                      }
                    }}
                    style={{
                      width: '100%',
                      padding: '8px 10px',
                      borderRadius: '8px',
                      border: '1px solid #cbd5e1',
                      fontSize: '13px',
                    }}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#475569', marginBottom: '6px' }}>
                    To Date
                  </label>
                  <input
                    type="date"
                    value={pdfEndDate}
                    min={pdfStartDate || monthBounds.startIso}
                    max={monthBounds.endIso}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (!val) return;
                      setPdfEndDate(val);
                      if (pdfStartDate && val < pdfStartDate) {
                        setPdfStartDate(val);
                      }
                    }}
                    style={{
                      width: '100%',
                      padding: '8px 10px',
                      borderRadius: '8px',
                      border: '1px solid #cbd5e1',
                      fontSize: '13px',
                    }}
                  />
                </div>
              </div>

              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                  <span style={{ fontSize: '12px', fontWeight: 600, color: '#475569' }}>
                    Logged Dates in Range (click to include/exclude)
                  </span>
                  {excludedPdfDates.size > 0 && (
                    <button
                      type="button"
                      onClick={() => setExcludedPdfDates(new Set())}
                      style={{
                        background: 'transparent',
                        border: 'none',
                        color: 'var(--brand, #6d1d26)',
                        fontSize: '12px',
                        fontWeight: 600,
                        cursor: 'pointer',
                        padding: 0,
                      }}
                    >
                      Include All
                    </button>
                  )}
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', maxHeight: '180px', overflowY: 'auto', padding: '2px' }}>
                  {loggedDatesInMonth.filter(({ iso }) => (!pdfStartDate || iso >= pdfStartDate) && (!pdfEndDate || iso <= pdfEndDate)).length === 0 ? (
                    <div style={{ fontSize: '12px', color: '#64748b', fontStyle: 'italic' }}>
                      No accomplishment records logged in this date range.
                    </div>
                  ) : (
                    loggedDatesInMonth
                      .filter(({ iso }) => (!pdfStartDate || iso >= pdfStartDate) && (!pdfEndDate || iso <= pdfEndDate))
                      .map(({ iso, count }) => {
                        const isIncluded = !excludedPdfDates.has(iso);
                        const label = new Date(`${iso}T00:00:00`).toLocaleDateString('en-US', {
                          month: 'short',
                          day: 'numeric',
                        });
                        return (
                          <button
                            key={iso}
                            type="button"
                            onClick={() => {
                              setExcludedPdfDates((prev) => {
                                const next = new Set(prev);
                                if (next.has(iso)) next.delete(iso);
                                else next.add(iso);
                                return next;
                              });
                            }}
                            style={{
                              padding: '6px 11px',
                              borderRadius: '999px',
                              fontSize: '12px',
                              fontWeight: 600,
                              cursor: 'pointer',
                              border: isIncluded ? '1px solid var(--brand, #6d1d26)' : '1px solid #cbd5e1',
                              background: isIncluded ? 'var(--brand, #6d1d26)' : '#f8fafc',
                              color: isIncluded ? '#fff' : '#64748b',
                            }}
                          >
                            {label} ({count})
                          </button>
                        );
                      })
                  )}
                </div>
              </div>

              <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '10px 12px', fontSize: '12px', color: '#334155', display: 'flex', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' }}>
                <span><strong>Coverage:</strong> {pdfCoverageLabel}</span>
                <span><strong>Selected:</strong> {pdfSelectedRecords.length} record(s)</span>
              </div>
            </div>

            <div style={{ padding: '14px 22px', borderTop: '1px solid #e2e8f0', display: 'flex', justifyContent: 'flex-end', gap: '10px', background: '#f8fafc' }}>
              <button
                type="button"
                className="btn-outline"
                onClick={() => setShowDownloadModal(false)}
                disabled={isExportingPdf}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn-primary"
                disabled={isExportingPdf || pdfSelectedRecords.length === 0}
                onClick={async () => {
                  await handlePrint();
                  setShowDownloadModal(false);
                }}
              >
                {isExportingPdf ? 'Generating PDF...' : `Download PDF (${pdfSelectedRecords.length})`}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
