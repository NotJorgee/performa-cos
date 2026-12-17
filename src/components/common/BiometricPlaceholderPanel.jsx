import React from 'react';
import { Fingerprint, Clock } from 'lucide-react';

export default function BiometricPlaceholderPanel({
  title = 'Biometric DTR Integration Pending',
  subtitle = 'Campus Presence and GPS Geofencing have been retired.',
  description = 'This module is reserved for the upcoming EVSU Biometric DTR integration. Once the biometric attendance workflow is finalized, attendance records and controls will appear here.',
  badgeText = 'Reserved Module · Coming Soon',
}) {
  return (
    <div
      className="card"
      style={{
        padding: '44px 28px',
        textAlign: 'center',
        border: '1px dashed var(--line)',
        background: '#fafbfc',
      }}
    >
      <div
        style={{
          width: '56px',
          height: '56px',
          borderRadius: '14px',
          background: 'var(--brand-50)',
          color: 'var(--brand-700)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          margin: '0 auto 14px',
        }}
      >
        <Fingerprint size={28} />
      </div>

      <span
        className="badge badge-dept"
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: '5px',
          fontSize: '11.5px',
          fontWeight: 700,
          marginBottom: '12px',
        }}
      >
        <Clock size={12} /> {badgeText}
      </span>

      <h3 style={{ margin: '0 0 8px', fontSize: '18px', fontWeight: 800, color: 'var(--ink-900)' }}>
        {title}
      </h3>
      <p style={{ margin: '0 auto 6px', maxWidth: '520px', fontSize: '13.5px', fontWeight: 600, color: 'var(--ink-700)' }}>
        {subtitle}
      </p>
      <p className="muted" style={{ margin: '0 auto', maxWidth: '540px', fontSize: '13px', lineHeight: 1.6 }}>
        {description}
      </p>
    </div>
  );
}
