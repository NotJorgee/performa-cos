import html2canvas from 'html2canvas';
import {
  EVSU_SEAL_B64,
  BAGONG_PILIPINAS_B64,
  THE_IMPACT_B64,
  WURI_B64,
  PQA_B64,
  PRIME_HRM_B64,
} from './evsuLetterheadAssets';

/**
 * Build the official 2026 EVSU Ormoc Campus document header HTML.
 */
export function buildEvsuHeaderHtml() {
  return `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;width:100%;box-sizing:border-box;color:#221f1f;padding-bottom:6px;">
      <div style="flex:1 1 auto;min-width:0;text-align:left;line-height:1.2;">
        <div style="font-family:'Times New Roman',Times,serif;font-size:12.5px;color:#221f1f;">
          Republic of the Philippines
        </div>
        <div style="font-family:'Palatino Linotype','Book Antiqua',Palatino,Georgia,serif;font-size:16.5px;font-weight:700;color:#6f000c;letter-spacing:0.3px;margin-top:1px;">
          EASTERN VISAYAS STATE UNIVERSITY
        </div>
        <div style="height:1.5px;background:#800000;width:345px;max-width:100%;margin:3px 0 3px 0;"></div>
        <div style="font-family:'Times New Roman',Times,serif;font-size:12px;color:#221f1f;">
          Ormoc City
        </div>
        <div style="font-family:Arial,Helvetica,sans-serif;font-size:10.5px;color:#221f1f;margin-top:6px;letter-spacing:0.2px;">
          EVSU ORMOC CAMPUS
        </div>
      </div>
      <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">
        <img src="${EVSU_SEAL_B64}" alt="EVSU Seal" style="width:58px;height:58px;object-fit:contain;display:block;" />
        <img src="${BAGONG_PILIPINAS_B64}" alt="Bagong Pilipinas" style="width:64px;height:64px;object-fit:contain;display:block;" />
      </div>
    </div>
  `;
}

/**
 * Build the official 2026 EVSU Ormoc Campus document footer HTML.
 */
export function buildEvsuFooterHtml() {
  return `
    <div style="display:flex;align-items:flex-end;justify-content:space-between;gap:10px;width:100%;box-sizing:border-box;padding-top:6px;">
      <div style="flex:1 1 50%;min-width:0;text-align:left;line-height:1.25;">
        <div style="font-family:'EB Garamond',Georgia,'Times New Roman',serif;font-style:italic;font-size:13px;color:#70010c;white-space:nowrap;">
          &ldquo;Building Globally Competitive Professionals&rdquo;
        </div>
        <div style="height:1.5px;background:#C55A11;width:100%;margin:3px 0 4px 0;"></div>
        <div style="font-family:Arial,Helvetica,sans-serif;font-size:7.5px;color:#231f20;letter-spacing:0.15px;">
          BRGY. DON FELIPE LARRAZABAL 6541 ORMOC CITY, PHILIPPINES
        </div>
        <div style="font-family:Arial,Helvetica,sans-serif;font-size:7.5px;color:#231f20;margin-top:1px;">
          <span style="font-style:italic;">Email</span>: <span style="color:#0563c1;text-decoration:underline;">evsu.ormoc@evsu.edu.ph</span>
          &nbsp;|&nbsp;
          Website: <span style="color:#0563c1;text-decoration:underline;">https://ormoc.evsu.edu.ph/</span>
        </div>
      </div>
      <div style="display:flex;align-items:center;justify-content:flex-end;gap:6px;flex-shrink:0;">
        <img src="${THE_IMPACT_B64}" alt="THE Impact Rankings" style="height:22px;width:auto;object-fit:contain;display:block;" />
        <img src="${WURI_B64}" alt="WURI" style="height:20px;width:auto;object-fit:contain;display:block;" />
        <img src="${PQA_B64}" alt="Philippine Quality Award" style="height:36px;width:auto;object-fit:contain;display:block;" />
        <img src="${PRIME_HRM_B64}" alt="PRIME-HRM Bronze Award" style="height:34px;width:auto;object-fit:contain;display:block;" />
      </div>
    </div>
  `;
}

/**
 * React header component reusing the exact 2026 EVSU header template.
 */
export function EvsuDocumentHeader({ style = {} }) {
  return (
    <div
      style={{ marginBottom: '12px', ...style }}
      dangerouslySetInnerHTML={{ __html: buildEvsuHeaderHtml() }}
    />
  );
}

/**
 * React footer component reusing the exact 2026 EVSU footer template.
 */
export function EvsuDocumentFooter({ style = {} }) {
  return (
    <div
      style={{ marginTop: 'auto', paddingTop: '14px', ...style }}
      dangerouslySetInnerHTML={{ __html: buildEvsuFooterHtml() }}
    />
  );
}

/**
 * Capture standalone header and footer canvases for stamping across multi-page A4 PDFs.
 */
export async function captureEvsuLetterheadCanvases(contentWidthPx = 718) {
  const renderBlock = async (html) => {
    const el = document.createElement('div');
    el.style.position = 'fixed';
    el.style.left = '-9999px';
    el.style.top = '0';
    el.style.width = `${contentWidthPx}px`;
    el.style.backgroundColor = '#ffffff';
    el.innerHTML = html;
    document.body.appendChild(el);
    try {
      const canvas = await html2canvas(el, {
        scale: 2,
        useCORS: true,
        logging: false,
        backgroundColor: '#ffffff',
      });
      return {
        dataUrl: canvas.toDataURL('image/png'),
        width: canvas.width,
        height: canvas.height,
      };
    } finally {
      document.body.removeChild(el);
    }
  };

  const [header, footer] = await Promise.all([
    renderBlock(buildEvsuHeaderHtml()),
    renderBlock(buildEvsuFooterHtml()),
  ]);

  return { header, footer };
}
