import html2canvas from 'html2canvas';
import { jsPDF } from 'jspdf';
import { captureEvsuLetterheadCanvases } from './evsuLetterhead';
import { getDepartmentSupervisor, isGenericSupervisorPlaceholder } from './departments';
import { escapeHtml } from './htmlEscape';

const CONTENT_WIDTH_PX = 718;
const PDF_MARGIN_X_MM = 10;
const PDF_CONTENT_W_MM = 190; // 210mm A4 - 2*10mm margins
const PDF_MARGIN_TOP_MM = 8;
const PDF_MARGIN_BOTTOM_MM = 8;
const PDF_GAP_MM = 4;

/**
 * Formats a DAR record's submission date as date-only (e.g., "Nov 16, 2026").
 */
export function formatDarDateOnly(row) {
  const parts = String(row?.dateSubmitted || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length >= 2 && /^\d{4}$/.test(parts[1])) {
    return `${parts[0]}, ${parts[1]}`;
  }
  const logDate = String(row?.logDate || '');
  const m = logDate.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) {
    const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return dt.toLocaleDateString('en-US', { month: 'short', day: '2-digit', year: 'numeric' });
  }
  return parts[0] || '—';
}

/**
 * Strips any leading bracketed campus/site tag (e.g., "[EVSU Ormoc — Main Campus] ") from DAR remarks.
 */
export function formatDarRemarks(raw) {
  const cleaned = String(raw || '').replace(/^\s*\[[^\]]+\]\s*/, '').trim();
  return cleaned || '—';
}

function buildTitleAndPersonnelHtml(empName, deptName, period) {
  return `
    <div style="text-align: center; margin-bottom: 10px;">
      <div style="font-size: 13.5px; font-weight: bold; letter-spacing: 0.8px;">
        INDIVIDUAL DAILY ACCOMPLISHMENT REPORT (DAR)
      </div>
    </div>
    <div style="border: 2px solid #000; margin-bottom: 12px;">
      <div style="border-bottom: 1px solid #000; padding: 4px 8px; font-weight: bold; font-size: 11px; text-transform: uppercase; background: #f8fafc;">
        PERSONNEL &amp; COVERAGE INFORMATION
      </div>
      <table style="width: 100%; border-collapse: collapse; font-size: 11.5px;">
        <tbody>
          <tr>
            <td style="width: 50%; padding: 5px 8px; border-right: 1px solid #000; border-bottom: 1px solid #000;">
              <b>Personnel Name:</b> ${escapeHtml(empName)}
            </td>
            <td style="width: 50%; padding: 5px 8px; border-bottom: 1px solid #000;">
              <b>Department:</b> ${escapeHtml(deptName)}
            </td>
          </tr>
          <tr>
            <td colspan="2" style="padding: 5px 8px;">
              <b>Coverage Period:</b> ${escapeHtml(period)}
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  `;
}

function buildDarRowHtml(row) {
  const dateOnly = formatDarDateOnly(row);
  const cleanRemarks = formatDarRemarks(row.remarks);
  return `
    <tr style="border-bottom: 1px solid #000;">
      <td style="padding: 5px 8px; border-right: 1px solid #000; vertical-align: top; white-space: nowrap;">
        <b>${escapeHtml(dateOnly)}</b>
      </td>
      <td style="padding: 5px 8px; border-right: 1px solid #000; vertical-align: top;">
        <b>${escapeHtml(row.jobDescription || '—')}</b>
      </td>
      <td style="padding: 5px 8px; border-right: 1px solid #000; vertical-align: top; line-height: 1.35;">
        ${escapeHtml(row.workAccomplished || '—')}
      </td>
      <td style="padding: 5px 8px; border-right: 1px solid #000; vertical-align: top; text-align: center;">
        ${escapeHtml(row.quantity || '1 task')}
      </td>
      <td style="padding: 5px 8px; vertical-align: top; font-size: 10.5px; line-height: 1.3;">
        ${escapeHtml(cleanRemarks)}
      </td>
    </tr>
  `;
}

function buildDarTableHtml(rowsHtml) {
  return `
    <table style="width: 100%; border-collapse: collapse; border: 2px solid #000; margin-bottom: 12px; font-size: 11px;">
      <thead>
        <tr style="background: #f8fafc; border-bottom: 2px solid #000;">
          <th style="padding: 6px 8px; text-align: left; width: 17%; border-right: 1px solid #000; font-weight: bold;">Date</th>
          <th style="padding: 6px 8px; text-align: left; width: 23%; border-right: 1px solid #000; font-weight: bold;">Job Description / Task</th>
          <th style="padding: 6px 8px; text-align: left; width: 35%; border-right: 1px solid #000; font-weight: bold;">Specific Work Accomplished</th>
          <th style="padding: 6px 8px; text-align: center; width: 10%; border-right: 1px solid #000; font-weight: bold;">Quantity</th>
          <th style="padding: 6px 8px; text-align: left; width: 15%; font-weight: bold;">Remarks</th>
        </tr>
      </thead>
      <tbody>
        ${rowsHtml}
      </tbody>
    </table>
  `;
}

function buildSignaturesHtml(empName, resolvedSupervisor) {
  return `
    <div style="display: flex; justify-content: space-around; margin-top: 22px; font-size: 11px; line-height: 1.6;">
      <div style="width: 40%; text-align: center;">
        <div style="font-weight: bold; margin-bottom: 36px;">Prepared By:</div>
        <div style="border-top: 1px solid #000; padding-top: 4px; font-weight: bold; font-size: 11.5px; white-space: nowrap;">
          ${escapeHtml(empName.toUpperCase())}
        </div>
        <div style="font-size: 10px; color: #333;">COS Employee / Personnel</div>
      </div>

      <div style="width: 40%; text-align: center;">
        <div style="font-weight: bold; margin-bottom: 36px;">Noted &amp; Verified By:</div>
        <div style="border-top: 1px solid #000; padding-top: 4px; font-weight: bold; font-size: 11.5px; white-space: nowrap;">
          ${escapeHtml(resolvedSupervisor.toUpperCase())}
        </div>
        <div style="font-size: 10px; color: #333;">Immediate Supervisor</div>
      </div>
    </div>
  `;
}

function createOffscreenPageNode(innerHtml) {
  const el = document.createElement('div');
  el.style.position = 'fixed';
  el.style.left = '-9999px';
  el.style.top = '0';
  el.style.width = `${CONTENT_WIDTH_PX}px`;
  el.style.boxSizing = 'border-box';
  el.style.backgroundColor = '#ffffff';
  el.style.color = '#000000';
  el.style.fontFamily = '"Times New Roman", Times, serif';
  el.style.fontSize = '12px';
  el.style.lineHeight = '1.35';
  el.innerHTML = innerHtml;
  document.body.appendChild(el);
  return el;
}

/**
 * Generate and automatically trigger download of an official EVSU Daily Accomplishment Report (DAR) PDF
 * with official 2026 EVSU headers and footers on every page.
 */
export async function generateDarPdf({
  employee = {},
  employeeName = '',
  employeeIdNumber = '',
  department = '',
  cutoffLabel = '',
  records = [],
  supervisorName = '',
}) {
  const empName = employeeName || employee?.fullName || 'COS Personnel';
  const deptName =
    typeof department === 'object' && department !== null
      ? department.name || '—'
      : department || employee?.department || '—';
  const period = cutoffLabel || 'Accumulated DAR Logs';

  const resolvedSupervisor =
    supervisorName && !isGenericSupervisorPlaceholder(supervisorName)
      ? supervisorName
      : getDepartmentSupervisor(department || employee?.department);

  const cleanPeriod = period.replace(/[^a-zA-Z0-9]/g, '_');
  const safeEmp = (employee?.idNumber || employeeIdNumber || empName).replace(/[^a-zA-Z0-9]/g, '_');
  const filename = `EVSU_COS_DAR_${safeEmp}_${cleanPeriod}.pdf`;

  const { header, footer } = await captureEvsuLetterheadCanvases(CONTENT_WIDTH_PX);

  const pdf = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
  });
  const pdfHeightMm = pdf.internal.pageSize.getHeight();
  const headerMm = (header.height * PDF_CONTENT_W_MM) / header.width;
  const footerMm = (footer.height * PDF_CONTENT_W_MM) / footer.width;
  const bodyTopMm = PDF_MARGIN_TOP_MM + headerMm + PDF_GAP_MM;
  const footerTopMm = pdfHeightMm - PDF_MARGIN_BOTTOM_MM - footerMm;
  const bodyMaxMm = footerTopMm - PDF_GAP_MM - bodyTopMm;
  const maxBodyPx = Math.floor((bodyMaxMm / PDF_CONTENT_W_MM) * CONTENT_WIDTH_PX);

  const titleAndInfoHtml = buildTitleAndPersonnelHtml(empName, deptName, period);
  const signaturesHtml = buildSignaturesHtml(empName, resolvedSupervisor);
  const emptyRowHtml = `
    <tr>
      <td colspan="5" style="padding: 24px; text-align: center; font-style: italic; color: #555;">
        No daily accomplishment records logged for this period.
      </td>
    </tr>
  `;

  // Measure blocks to split rows cleanly across A4 pages without cutting any row mid-text
  const measurer = createOffscreenPageNode(`
    <div id="m-intro">${titleAndInfoHtml}</div>
    <div id="m-thead">${buildDarTableHtml('')}</div>
    <div id="m-rows">${buildDarTableHtml(records.map(buildDarRowHtml).join(''))}</div>
    <div id="m-sigs">${signaturesHtml}</div>
  `);

  const pageBodies = [];
  try {
    const introHeight = measurer.querySelector('#m-intro').getBoundingClientRect().height;
    const theadHeight = measurer.querySelector('#m-thead thead').getBoundingClientRect().height + 16;
    const sigsHeight = measurer.querySelector('#m-sigs').getBoundingClientRect().height + 10;
    const rowNodes = Array.from(measurer.querySelectorAll('#m-rows tbody tr'));

    if (records.length === 0) {
      pageBodies.push(`${titleAndInfoHtml}${buildDarTableHtml(emptyRowHtml)}${signaturesHtml}`);
    } else {
      let currentRows = [];
      let currentHeight = introHeight + theadHeight;
      let isFirstPage = true;

      records.forEach((row, idx) => {
        const rowH = rowNodes[idx]?.getBoundingClientRect().height || 42;
        if (currentRows.length > 0 && currentHeight + rowH > maxBodyPx) {
          const rowsMarkup = currentRows.map(buildDarRowHtml).join('');
          pageBodies.push(`${isFirstPage ? titleAndInfoHtml : ''}${buildDarTableHtml(rowsMarkup)}`);
          isFirstPage = false;
          currentRows = [row];
          currentHeight = theadHeight + rowH;
        } else {
          currentRows.push(row);
          currentHeight += rowH;
        }
      });

      const lastRowsMarkup = currentRows.map(buildDarRowHtml).join('');
      const lastBaseHtml = `${isFirstPage ? titleAndInfoHtml : ''}${buildDarTableHtml(lastRowsMarkup)}`;
      if (currentHeight + sigsHeight <= maxBodyPx) {
        pageBodies.push(`${lastBaseHtml}${signaturesHtml}`);
      } else {
        pageBodies.push(lastBaseHtml);
        pageBodies.push(signaturesHtml);
      }
    }
  } finally {
    document.body.removeChild(measurer);
  }

  for (let i = 0; i < pageBodies.length; i++) {
    if (i > 0) pdf.addPage();

    // Stamp official 2026 EVSU header and footer on every page
    pdf.addImage(header.dataUrl, 'PNG', PDF_MARGIN_X_MM, PDF_MARGIN_TOP_MM, PDF_CONTENT_W_MM, headerMm);

    const pageNode = createOffscreenPageNode(pageBodies[i]);
    try {
      const canvas = await html2canvas(pageNode, {
        scale: 2,
        useCORS: true,
        logging: false,
        backgroundColor: '#ffffff',
      });
      const bodyDataUrl = canvas.toDataURL('image/png');
      const bodyMm = (canvas.height * PDF_CONTENT_W_MM) / canvas.width;
      pdf.addImage(
        bodyDataUrl,
        'PNG',
        PDF_MARGIN_X_MM,
        bodyTopMm,
        PDF_CONTENT_W_MM,
        Math.min(bodyMm, bodyMaxMm)
      );
    } finally {
      document.body.removeChild(pageNode);
    }

    pdf.addImage(footer.dataUrl, 'PNG', PDF_MARGIN_X_MM, footerTopMm, PDF_CONTENT_W_MM, footerMm);
  }

  pdf.save(filename);
  return filename;
}
