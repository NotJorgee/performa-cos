import React from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { Smartphone, Download, LogOut, ShieldCheck, MapPin, CheckCircle2 } from 'lucide-react';
import { getDepartmentName } from '../../utils/departments';

/**
 * CosMobileRequiredCover
 * Shown in place of the COS Employee web dashboard/views so COS staff use the Android mobile app
 * for automatic campus presence monitoring, DAR filing, and time/shift requests.
 */
export default function CosMobileRequiredCover({ currentUser, onLogout, onContinueWeb = null }) {
  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://performacos.onrender.com';
  const apkUrl = `${origin}/downloads/PerformaCOS.apk`;

  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '24px 16px',
        background: 'linear-gradient(155deg, #f8fafc 0%, #f1f5f9 55%, #fdf2f4 100%)',
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: '720px',
          background: '#ffffff',
          border: '1px solid var(--line, #e2e8f0)',
          borderRadius: '18px',
          boxShadow: '0 18px 48px rgba(15, 23, 42, 0.08)',
          overflow: 'hidden',
        }}
      >
        {/* Top institutional banner */}
        <div
          style={{
            background: 'linear-gradient(135deg, #7a0c2e 0%, #991b3b 100%)',
            color: '#ffffff',
            padding: '22px 26px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '16px',
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <div
              style={{
                width: '44px',
                height: '44px',
                borderRadius: '12px',
                background: 'rgba(255, 255, 255, 0.16)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              <Smartphone size={22} color="#ffffff" />
            </div>
            <div>
              <div style={{ fontSize: '12px', fontWeight: 700, letterSpacing: '0.06em', opacity: 0.9, textTransform: 'uppercase' }}>
                Eastern Visayas State University · Performa-COS
              </div>
              <h1 style={{ margin: '2px 0 0', fontSize: '20px', fontWeight: 800, color: '#ffffff' }}>
                COS Employee Mobile App Required
              </h1>
            </div>
          </div>

          <button
            type="button"
            onClick={onLogout}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '7px',
              padding: '9px 14px',
              borderRadius: '10px',
              border: '1px solid rgba(255,255,255,0.35)',
              background: 'rgba(255,255,255,0.12)',
              color: '#ffffff',
              fontSize: '13px',
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            <LogOut size={15} />
            Sign Out
          </button>
        </div>

        {/* Body */}
        <div style={{ padding: '26px' }}>
          {/* Signed-in identity pill */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: '10px',
              padding: '12px 16px',
              borderRadius: '12px',
              background: '#f8fafc',
              border: '1px solid #e2e8f0',
              marginBottom: '22px',
            }}
          >
            <div>
              <div style={{ fontSize: '14px', fontWeight: 700, color: 'var(--ink-900, #0f172a)' }}>
                Signed in as {currentUser?.fullName || currentUser?.email || 'COS Employee'}
              </div>
              <div style={{ fontSize: '12.5px', color: 'var(--ink-500, #64748b)' }}>
                {getDepartmentName(currentUser?.department, 'EVSU COS Personnel')} &bull; Account Ready for Mobile Sign-In
              </div>
            </div>
            <span
              style={{
                fontSize: '11.5px',
                fontWeight: 700,
                padding: '4px 10px',
                borderRadius: '999px',
                background: '#dcfce7',
                color: '#166534',
              }}
            >
              Android APK Available
            </span>
          </div>

          {/* 2-Column QR + Steps */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
              gap: '24px',
              alignItems: 'center',
            }}
          >
            {/* Left: Scannable QR Card */}
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                padding: '20px',
                borderRadius: '14px',
                border: '1px dashed #cbd5e1',
                background: '#fafafa',
                textAlign: 'center',
              }}
            >
              <div
                style={{
                  background: '#ffffff',
                  padding: '12px',
                  borderRadius: '12px',
                  border: '1px solid #e2e8f0',
                  boxShadow: '0 4px 12px rgba(15,23,42,0.05)',
                  marginBottom: '12px',
                }}
              >
                <QRCodeSVG value={apkUrl} size={168} level="M" includeMargin={false} />
              </div>
              <div style={{ fontSize: '13px', fontWeight: 700, color: '#0f172a' }}>
                Scan with Your Android Phone
              </div>
              <div style={{ fontSize: '11.5px', color: '#64748b', marginTop: '4px', wordBreak: 'break-all' }}>
                {apkUrl}
              </div>
            </div>

            {/* Right: Instructions + Download Button */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <p style={{ margin: 0, fontSize: '14px', lineHeight: 1.55, color: '#334155' }}>
                To protect your location privacy and ensure automatic campus geofence detection,{' '}
                <strong>COS Employee</strong> accounts are recommended to use the{' '}
                <strong>Performa-COS Android App</strong> for attendance, DAR reporting, and Leave / OB requests.
              </p>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '9px', fontSize: '13px', color: '#334155' }}>
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: '8px' }}>
                  <CheckCircle2 size={16} color="#16a34a" style={{ marginTop: '2px', flexShrink: 0 }} />
                  <span>
                    <strong>Shift-Matched Monitoring (6:45 / 7:45 AM – 5:30 PM):</strong> Detects campus arrival and departure automatically on Android.
                  </span>
                </div>
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: '8px' }}>
                  <ShieldCheck size={16} color="#2563eb" style={{ marginTop: '2px', flexShrink: 0 }} />
                  <span>
                    <strong>RA 10173 Privacy Guard:</strong> Off-campus GPS coordinates are never stored or mapped.
                  </span>
                </div>
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: '8px' }}>
                  <MapPin size={16} color="#8a1538" style={{ marginTop: '2px', flexShrink: 0 }} />
                  <span>
                    Grant <strong>Allow all the time</strong> location permission after installing so campus monitoring works seamlessly.
                  </span>
                </div>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '10px', marginTop: '4px' }}>
                <a
                  href="/downloads/PerformaCOS.apk"
                  download="PerformaCOS.apk"
                  className="btn btn-primary"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '8px',
                    textDecoration: 'none',
                    padding: '11px 18px',
                    borderRadius: '10px',
                    fontWeight: 700,
                    fontSize: '14px',
                  }}
                >
                  <Download size={17} />
                  Download PerformaCOS.apk
                </a>

                {typeof onContinueWeb === 'function' && (
                  <button
                    type="button"
                    onClick={onContinueWeb}
                    style={{
                      background: 'none',
                      border: 'none',
                      padding: '2px 0',
                      color: '#8a1538',
                      fontSize: '13px',
                      fontWeight: 600,
                      textDecoration: 'underline',
                      cursor: 'pointer',
                      textAlign: 'left',
                    }}
                  >
                    Not an Android user (iOS / Desktop)? Continue with the website &rarr;
                  </button>
                )}
              </div>
              <div style={{ fontSize: '11.5px', color: '#64748b' }}>
                On Android? Download the APK above or scan the QR code. iPhone and desktop users can continue directly in the browser (keep the tab open for foreground checks).
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
