import html2canvas from 'html2canvas';
import { jsPDF } from 'jspdf';
import {
  EVSU_PERFORMANCE_CRITERIA,
  getPerformanceInterpretation,
  getActiveEvaluationTemplate,
} from '../components/common/DynamicRubric';
import { buildEvsuFooterHtml, buildEvsuHeaderHtml } from './evsuLetterhead';
import { getDepartmentSupervisor, isGenericSupervisorPlaceholder } from './departments';
import { escapeHtml } from './htmlEscape';

/**
 * Distribute a percentage score (0-100) across 6 rubric criteria using valid discrete scale values (2, 4, 6, 8, 10, totaling max 60 pts)
 */
function generateCriteriaScores(scorePercent) {
  const rawScaled = Math.min(60, Math.max(12, Math.round(((Number(scorePercent) || 85) / 100) * 60)));
  const scaled = Math.round(rawScaled / 2) * 2;
  const baseEven = Math.min(10, Math.max(2, Math.floor(scaled / 12) * 2));
  let rem = scaled - baseEven * 6;
  const keys = ['job_knowledge', 'work_quality', 'attendance', 'work_attitude', 'initiative', 'dependability'];
  const res = {};
  keys.forEach((k) => { res[k] = baseEven; });
  for (let i = 0; i < keys.length && rem > 0; i++) {
    if (res[keys[i]] < 10) {
      res[keys[i]] += 2;
      rem -= 2;
    }
  }
  return res;
}

/**
 * Add a rendered canvas cleanly onto a single A4 PDF page, scaling proportionally if taller than A4.
 */
function addCanvasFittedToPage(pdf, canvas) {
  const pdfWidth = pdf.internal.pageSize.getWidth();
  const pdfHeight = pdf.internal.pageSize.getHeight();
  const imgData = canvas.toDataURL('image/png');
  let drawWidth = pdfWidth;
  let drawHeight = (canvas.height * pdfWidth) / canvas.width;

  if (drawHeight > pdfHeight) {
    const ratio = pdfHeight / drawHeight;
    drawHeight = pdfHeight;
    drawWidth = pdfWidth * ratio;
  }

  const offsetX = (pdfWidth - drawWidth) / 2;
  pdf.addImage(imgData, 'PNG', offsetX, 0, drawWidth, drawHeight);
}

/**
 * Export any existing DOM element (like OfficialRatingSheetModal's printArea) directly to a downloadable PDF.
 * When multiple `.printable-sheet-page` sheets are present, each sheet is placed cleanly on its own A4 page.
 */
export async function exportElementToPdf(element, filename = 'document.pdf') {
  if (!element) return;

  const pdf = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
  });

  const sheetPages = Array.from(element.querySelectorAll('.printable-sheet-page'));
  const ignoreNoPrint = (el) => Boolean(el?.classList?.contains('no-print'));

  if (sheetPages.length > 0) {
    for (let i = 0; i < sheetPages.length; i++) {
      if (i > 0) pdf.addPage();
      const canvas = await html2canvas(sheetPages[i], {
        scale: 2,
        useCORS: true,
        logging: false,
        backgroundColor: '#ffffff',
        ignoreElements: ignoreNoPrint,
      });
      addCanvasFittedToPage(pdf, canvas);
    }
    pdf.save(filename);
    return filename;
  }

  const canvas = await html2canvas(element, {
    scale: 2,
    useCORS: true,
    logging: false,
    backgroundColor: '#ffffff',
    ignoreElements: ignoreNoPrint,
  });

  const imgData = canvas.toDataURL('image/png');
  const pdfWidth = pdf.internal.pageSize.getWidth();
  const pdfHeight = pdf.internal.pageSize.getHeight();
  const imgHeight = (canvas.height * pdfWidth) / canvas.width;

  if (imgHeight <= pdfHeight) {
    pdf.addImage(imgData, 'PNG', 0, 0, pdfWidth, imgHeight);
  } else {
    let heightLeft = imgHeight;
    let position = 0;
    pdf.addImage(imgData, 'PNG', 0, position, pdfWidth, imgHeight);
    heightLeft -= pdfHeight;

    while (heightLeft > 0) {
      position = heightLeft - imgHeight;
      pdf.addPage();
      pdf.addImage(imgData, 'PNG', 0, position, pdfWidth, imgHeight);
      heightLeft -= pdfHeight;
    }
  }

  pdf.save(filename);
  return filename;
}

/**
 * Generate and automatically trigger download of an official EVSU Performance Rating PDF
 */
export async function generateEvaluationPdf({
  employee = {},
  cycle = {},
  supervisorName = '',
  qualitativeStrengths = '',
  qualitativeRecommendations = '',
  dimensionComments = null,
}) {
  const activeTemplate = getActiveEvaluationTemplate();
  const criteria =
    activeTemplate?.criteria?.length > 0
      ? activeTemplate.criteria
      : EVSU_PERFORMANCE_CRITERIA;
  const maxRawScore = criteria.length > 0 ? criteria.length * 10 : 60;

  const resolvedSupervisor =
    supervisorName && !isGenericSupervisorPlaceholder(supervisorName)
      ? supervisorName
      : getDepartmentSupervisor(employee?.department);

  const scoreVal = Number(cycle.supervisorScore ?? cycle.finalGrade ?? employee?.latestScore ?? 85);
  const rawSum =
    cycle.rawScore !== undefined && cycle.rawScore !== null
      ? Number(cycle.rawScore)
      : Math.round((scoreVal / 100) * maxRawScore);
  const scaledScore = Number(cycle.scaledScore ?? scoreVal);
  const interpretation =
    cycle.interpretation || getPerformanceInterpretation(scaledScore)?.interpretation || 'Satisfactory';

  const defaultScores = generateCriteriaScores(scoreVal);
  const scores = cycle.dimensionScores || defaultScores;
  const commentsMap = dimensionComments || cycle.dimensionComments || cycle.comments || {};
  const hasPerCriterionComments = Object.values(commentsMap).some((v) => Boolean(String(v || '').trim()));

  const strengths = cycle.strengths || qualitativeStrengths || '';
  const recommendation =
    cycle.recommendation ||
    qualitativeRecommendations ||
    'Recommended for Renewal';

  const periodLabel = cycle.periodDates || employee?.contractPeriod || 'Contract Evaluation Cycle';
  const cleanPeriod = periodLabel.replace(/[^a-zA-Z0-9]/g, '_');
  const safeEmpId = employee.idNumber || employee.fullName || 'Personnel';
  const filename = `EVSU_COS_Evaluation_${safeEmpId}_${cleanPeriod}.pdf`;

  const deptName =
    typeof employee.department === 'object' && employee.department !== null
      ? employee.department.name || '—'
      : employee.department || '—';

  // Construct printable A4-proportioned DOM node with pinned 2026 header & footer
  const container = document.createElement('div');
  container.style.position = 'fixed';
  container.style.left = '-9999px';
  container.style.top = '0';
  container.style.width = '794px'; // A4 width at 96 DPI
  container.style.minHeight = '1122px'; // A4 height at 96 DPI
  container.style.padding = '28px 38px';
  container.style.boxSizing = 'border-box';
  container.style.backgroundColor = '#ffffff';
  container.style.color = '#000000';
  container.style.fontFamily = '"Times New Roman", Times, serif';
  container.style.fontSize = '12px';
  container.style.lineHeight = '1.35';
  container.style.display = 'flex';
  container.style.flexDirection = 'column';
  container.style.justifyContent = 'space-between';

  container.innerHTML = `
    <div>
      <!-- Official 2026 EVSU Header -->
      <div style="margin-bottom: 10px;">
        ${buildEvsuHeaderHtml()}
      </div>

      <div style="text-align: center; margin-bottom: 12px;">
        <div style="font-size: 13.5px; font-weight: bold; letter-spacing: 1px;">EMPLOYEE PERFORMANCE RATING</div>
      </div>

      <!-- Employee Information -->
      <div style="border: 2px solid #000; margin-bottom: 12px;">
        <div style="border-bottom: 1px solid #000; padding: 4px 8px; font-weight: bold; font-size: 11.5px; text-transform: uppercase; background: #f8fafc;">
          EMPLOYEE INFORMATION
        </div>
        <table style="width: 100%; border-collapse: collapse; font-size: 12px;">
          <tbody>
            <tr>
              <td style="width: 50%; padding: 5px 8px; border-right: 1px solid #000; border-bottom: 1px solid #000;">
                <b>Name:</b> ${escapeHtml(employee.fullName || '—')}
              </td>
              <td style="width: 50%; padding: 5px 8px; border-bottom: 1px solid #000;">
                <b>Employee Job Title:</b> ${escapeHtml(employee.jobTitle || 'Admin Aide')}
              </td>
            </tr>
            <tr>
              <td colspan="2" style="padding: 5px 8px; border-bottom: 1px solid #000;">
                <b>Department:</b> ${escapeHtml(deptName)}
              </td>
            </tr>
            <tr>
              <td style="width: 50%; padding: 5px 8px; border-right: 1px solid #000;">
                <b>Supervisor:</b> ${escapeHtml(resolvedSupervisor)}
              </td>
              <td style="width: 50%; padding: 5px 8px;">
                <b>Period:</b> ${escapeHtml(periodLabel)}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- Performance Criteria Table -->
      <table style="width: 100%; border-collapse: collapse; border: 2px solid #000; margin-bottom: 12px; font-size: 11.5px;">
        <thead>
          <tr style="background: #f8fafc; border-bottom: 2px solid #000;">
            <th style="padding: 5px 8px; text-align: left; width: 60%; border-right: 1px solid #000; font-weight: bold;">
              Rating
            </th>
            <th style="width: 8%; text-align: center; padding: 5px 4px; border-right: 1px solid #000; font-weight: bold;">2</th>
            <th style="width: 8%; text-align: center; padding: 5px 4px; border-right: 1px solid #000; font-weight: bold;">4</th>
            <th style="width: 8%; text-align: center; padding: 5px 4px; border-right: 1px solid #000; font-weight: bold;">6</th>
            <th style="width: 8%; text-align: center; padding: 5px 4px; border-right: 1px solid #000; font-weight: bold;">8</th>
            <th style="width: 8%; text-align: center; padding: 5px 4px; font-weight: bold;">10</th>
          </tr>
        </thead>
        <tbody>
          ${criteria.map((item) => {
            const itemScore = Number(scores[item.id]) || 0;
            const itemComment = commentsMap[item.id] ? String(commentsMap[item.id]).trim() : '';
            return `
              <tr style="border-bottom: 1px solid #000;">
                <td style="padding: 6px 8px; border-right: 1px solid #000; vertical-align: top;">
                  <div style="font-weight: bold;">${escapeHtml(item.title)} – <span style="font-weight: normal;">${escapeHtml(item.description)}</span></div>
                  <div style="margin-top: 5px; font-size: 11px; line-height: 1.35;">
                    <b>Comments:</b> <span style="font-weight: normal;">${itemComment ? escapeHtml(itemComment) : '—'}</span>
                  </div>
                </td>
                ${[2, 4, 6, 8, 10]
                  .map(
                    (val) => `
                  <td style="text-align: center; vertical-align: middle; border-right: ${val === 10 ? 'none' : '1px solid #000'}; padding: 4px;">
                    <div style="width: 18px; height: 18px; border: 1.5px solid #000; margin: 0 auto; display: flex; align-items: center; justify-content: center; font-weight: bold; font-size: 12px; background: ${itemScore === val ? '#f1f5f9' : '#fff'};">
                      ${itemScore === val ? '✓' : ''}
                    </div>
                  </td>
                `
                  )
                  .join('')}
              </tr>
            `;
          }).join('')}
          <tr style="background: #f8fafc;">
            <td style="padding: 6px 8px; text-align: center; font-weight: bold; font-size: 12px; border-right: 1px solid #000;">
              Overall rating
            </td>
            <td colspan="5" style="padding: 6px; text-align: center; font-weight: bold; font-size: 12px;">
              <div style="border: 1.5px solid #000; padding: 3px 10px; display: inline-block; min-width: 120px; background: #fff;">
                ${scaledScore.toFixed(1)}% (${escapeHtml(interpretation)})
              </div>
              <div style="font-size: 10.5px; font-weight: normal; margin-top: 2px;">
                Raw Score: ${rawSum} / ${maxRawScore}
              </div>
            </td>
          </tr>
        </tbody>
      </table>

      <!-- Recommendation (Per-criterion Comments appear inside each criterion row above) -->
      <div style="border: 2px solid #000; margin-bottom: 14px; padding: 8px 10px; font-size: 11.5px;">
        <div style="font-weight: bold; font-size: 12px; margin-bottom: 6px;">RECOMMENDATION</div>
        ${!hasPerCriterionComments && strengths ? `
        <div style="margin-bottom: 8px;">
          <div style="font-weight: bold; margin-bottom: 3px;">Supervisory Remarks (Legacy Record):</div>
          <div style="min-height: 22px; padding: 2px 4px; border-bottom: 1px solid #555; font-size: 11px; line-height: 1.35;">
            ${escapeHtml(strengths)}
          </div>
        </div>
        ` : ''}
        <div>
          <div style="font-weight: bold; margin-bottom: 4px;">Recommendation:</div>
          <div style="display: flex; flex-direction: column; gap: 4px; margin-left: 6px;">
            ${['Recommended for Renewal', 'Recommended with Conditions', 'Not Recommended for Renewal']
              .map((recOption) => {
                const isChecked = recommendation === recOption;
                return `
                <div style="display: flex; align-items: center; gap: 6px;">
                  <div style="width: 14px; height: 14px; border: 1.5px solid #000; display: flex; align-items: center; justify-content: center; font-weight: bold; font-size: 10px;">
                    ${isChecked ? '✓' : ''}
                  </div>
                  <span>${escapeHtml(recOption)}</span>
                </div>
              `;
              })
              .join('')}
          </div>
        </div>
      </div>

      <!-- Sign-Off Block -->
      <div style="font-size: 11.5px; line-height: 1.7;">
        <div style="width: 100%;">
          <div><b>Rated by:</b> <span style="border-bottom: 1px solid #000; display: inline-block; min-width: 220px;">${escapeHtml(resolvedSupervisor)}</span></div>
          <div><b>Position:</b> <span style="border-bottom: 1px solid #000; display: inline-block; min-width: 220px;">Immediate Supervisor (Dept Head)</span></div>
          <div><b>Date:</b> <span style="border-bottom: 1px solid #000; display: inline-block; min-width: 220px;">${escapeHtml(cycle.evaluationDate || 'Dec 18, 2026')}</span></div>
          <div><b>Signature:</b> <span style="border-bottom: 1px solid #000; display: inline-block; min-width: 220px;">&nbsp;</span></div>
        </div>
      </div>
    </div>

    <!-- Official 2026 EVSU Footer -->
    <div style="margin-top: 14px;">
      ${buildEvsuFooterHtml()}
    </div>
  `;

  document.body.appendChild(container);

  try {
    const canvas = await html2canvas(container, {
      scale: 2,
      useCORS: true,
      logging: false,
      backgroundColor: '#ffffff',
    });

    const pdf = new jsPDF({
      orientation: 'portrait',
      unit: 'mm',
      format: 'a4',
    });
    addCanvasFittedToPage(pdf, canvas);
    pdf.save(filename);
    return filename;
  } finally {
    document.body.removeChild(container);
  }
}
