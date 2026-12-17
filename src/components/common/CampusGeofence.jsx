import React from 'react';
import { ArrowLeft, Fingerprint } from 'lucide-react';
import BiometricPlaceholderPanel from './BiometricPlaceholderPanel';

export default function CampusGeofence({ onBack = null }) {
  return (
    <div style={{ maxWidth: '1040px', margin: '0 auto' }}>
      <div className="flex-between" style={{ marginBottom: '22px', flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <h1 style={{ margin: '0 0 4px', display: 'flex', alignItems: 'center', gap: '10px' }}>
            <Fingerprint size={28} color="var(--brand-700)" /> Biometric DTR Import &amp; Settings
          </h1>
          <div className="muted" style={{ fontSize: '13px' }}>
            Campus Geofence settings have been retired in preparation for Biometric DTR integration.
          </div>
        </div>
        {onBack && (
          <button
            type="button"
            className="btn btn-sm"
            onClick={onBack}
            style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}
          >
            <ArrowLeft size={14} /> Back to Dashboard
          </button>
        )}
      </div>

      <BiometricPlaceholderPanel
        title="Biometric DTR Import &amp; Mapping"
        subtitle="Campus Geofencing has been removed from PerformaCOS."
        description="This panel is reserved for HR biometric USB file imports, employee Biometric ID mapping, and attendance sync controls once the official biometric export format is finalized."
        badgeText="Placeholder · Ready for Future Implementation"
      />
    </div>
  );
}
