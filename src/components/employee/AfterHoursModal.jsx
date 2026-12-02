import React, { useState, useEffect } from 'react';
import { X, Camera, CheckCircle2, Clock, Upload, AlertCircle } from 'lucide-react';
import api from '../../services/api';

/**
 * Web counterpart to mobile/lib/widgets/after_hours_dialog.dart:
 * - Weekday 5:15 PM+ prompt: "Working Overtime (Add Reason & Photo)" vs "Just finishing my shift"
 * - Weekend / Suspended Holiday 2-step guard: "Yes, I'm here on duty" vs "No, accidental / passing by"
 */
export default function AfterHoursModal({
  isOpen,
  modeType = 'overtime', // 'overtime' | 'weekend_holiday'
  siteName = 'EVSU Campus',
  onAcquireLocation,
  onClose,
  onSubmitted,
  onDismissAccidental,
}) {
  const isWeekend = modeType === 'weekend_holiday';
  const [step, setStep] = useState('choose'); // 'choose' | 'evidence'
  const [reason, setReason] = useState('');
  const [photoFile, setPhotoFile] = useState(null);
  const [photoPreview, setPhotoPreview] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (isOpen) {
      setStep('choose');
      setReason('');
      setPhotoFile(null);
      setPhotoPreview(null);
      setError(null);
      setSubmitting(false);
    }
  }, [isOpen, modeType]);

  useEffect(() => {
    return () => {
      if (photoPreview) URL.revokeObjectURL(photoPreview);
    };
  }, [photoPreview]);

  if (!isOpen) return null;

  const resolveCoords = async () => {
    if (typeof onAcquireLocation === 'function') {
      try {
        const loc = await onAcquireLocation();
        if (loc?.latitude && loc?.longitude) return loc;
      } catch {}
    }
    return { latitude: 11.010466, longitude: 124.605469, accuracy: 25 };
  };

  const handlePhotoChange = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (photoPreview) URL.revokeObjectURL(photoPreview);
    setPhotoFile(file);
    setPhotoPreview(URL.createObjectURL(file));
    setError(null);
  };

  const handleFinishingShift = async () => {
    setSubmitting(true);
    setError(null);
    try {
      const coords = await resolveCoords();
      const res = await api.attendance.afterHoursLog({
        mode: 'FINISHING_SHIFT',
        latitude: coords.latitude,
        longitude: coords.longitude,
        accuracy: coords.accuracy,
      });
      if (typeof onSubmitted === 'function') {
        await onSubmitted('FINISHING_SHIFT', res?.message);
      }
      onClose();
    } catch (err) {
      setError(err.message || 'Failed to record response.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitEvidence = async (e) => {
    e.preventDefault();
    const cleanReason = reason.trim();
    if (!cleanReason) {
      setError('Please describe what you are working on.');
      return;
    }
    if (!photoFile) {
      setError('Please attach a photo as verification evidence.');
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const uploadRes = await api.uploads.uploadDarPhoto(photoFile);
      const url = uploadRes?.url || '';
      if (!url) throw new Error('Photo upload did not return a URL.');

      const coords = await resolveCoords();
      const mode = isWeekend ? 'WEEKEND_HOLIDAY' : 'OVERTIME';
      const res = await api.attendance.afterHoursLog({
        mode,
        reason: cleanReason,
        evidence_photo_url: url,
        latitude: coords.latitude,
        longitude: coords.longitude,
        accuracy: coords.accuracy,
      });
      if (typeof onSubmitted === 'function') {
        await onSubmitted(mode, res?.message);
      }
      onClose();
    } catch (err) {
      setError(err.message || 'Failed to submit duty evidence.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9999,
        background: 'rgba(15, 23, 42, 0.6)',
        backdropFilter: 'blur(3px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '16px',
      }}
    >
      <div
        className="card"
        style={{
          width: '100%',
          maxWidth: '460px',
          background: '#ffffff',
          borderRadius: '14px',
          padding: '22px',
          boxShadow: '0 20px 45px rgba(15, 23, 42, 0.25)',
          maxHeight: '90vh',
          overflowY: 'auto',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: '12px', marginBottom: '14px' }}>
          <div
            style={{
              width: '40px',
              height: '40px',
              borderRadius: '10px',
              background: '#fef3c7',
              color: '#b45309',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            }}
          >
            <Clock size={20} />
          </div>
          <div style={{ flex: 1 }}>
            <h3 style={{ margin: 0, fontSize: '16.5px', fontWeight: 800, color: 'var(--ink-900)' }}>
              {step === 'choose'
                ? (isWeekend ? 'Weekend / Holiday Campus Check' : 'Still at EVSU Past 5:00 PM')
                : (isWeekend ? 'Log Weekend / Holiday Duty' : 'Log Overtime Details & Photo')}
            </h3>
            <p className="muted" style={{ margin: '4px 0 0', fontSize: '12.5px', lineHeight: 1.45 }}>
              {step === 'choose'
                ? (isWeekend
                    ? `Detected near ${siteName}. Did you enter EVSU campus intentionally for official duty?`
                    : `You are still detected inside ${siteName}. Are you working Overtime or just finishing your shift?`)
                : 'Describe what you are working on and attach photo evidence for read-only supervisor review.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--ink-400)', padding: '2px' }}
            aria-label="Close"
          >
            <X size={18} />
          </button>
        </div>

        {error && (
          <div
            style={{
              marginBottom: '12px',
              padding: '10px 12px',
              borderRadius: '8px',
              background: '#fef2f2',
              border: '1px solid #fecaca',
              color: '#b91c1c',
              fontSize: '12.5px',
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
            }}
          >
            <AlertCircle size={16} style={{ flexShrink: 0 }} />
            <span>{error}</span>
          </div>
        )}

        {step === 'choose' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            {isWeekend ? (
              <>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={submitting}
                  onClick={() => setStep('evidence')}
                  style={{ width: '100%', padding: '11px 16px', fontWeight: 700, justifyContent: 'center' }}
                >
                  <CheckCircle2 size={16} /> Yes, I'm here on duty
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={submitting}
                  onClick={() => {
                    if (typeof onDismissAccidental === 'function') onDismissAccidental();
                    onClose();
                  }}
                  style={{ width: '100%', padding: '10px 16px', fontWeight: 600, justifyContent: 'center' }}
                >
                  No, accidental / passing by
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={submitting}
                  onClick={() => setStep('evidence')}
                  style={{ width: '100%', padding: '11px 16px', fontWeight: 700, justifyContent: 'center' }}
                >
                  <Camera size={16} /> Working Overtime (Add Reason &amp; Photo)
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={submitting}
                  onClick={handleFinishingShift}
                  style={{ width: '100%', padding: '10px 16px', fontWeight: 600, justifyContent: 'center' }}
                >
                  {submitting ? 'Saving...' : 'Just finishing my shift'}
                </button>
              </>
            )}
          </div>
        ) : (
          <form onSubmit={handleSubmitEvidence} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <div>
              <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 700, marginBottom: '5px' }}>
                What are you doing on campus? <span style={{ color: 'var(--red-600)' }}>*</span>
              </label>
              <textarea
                rows={3}
                className="form-control"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="e.g. Completing equipment inventory / encoding department reports..."
                required
              />
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 700, marginBottom: '6px' }}>
                Photo Evidence <span style={{ color: 'var(--red-600)' }}>*</span>
              </label>
              {photoPreview && (
                <img
                  src={photoPreview}
                  alt="Evidence preview"
                  style={{
                    width: '100%',
                    maxHeight: '190px',
                    objectFit: 'cover',
                    borderRadius: '10px',
                    border: '1px solid var(--line)',
                    marginBottom: '8px',
                  }}
                />
              )}
              <label
                className="btn"
                style={{
                  width: '100%',
                  justifyContent: 'center',
                  cursor: submitting ? 'not-allowed' : 'pointer',
                  fontWeight: 600,
                  gap: '8px',
                }}
              >
                <Upload size={16} />
                {photoFile ? `Selected: ${photoFile.name}` : 'Take or Choose Photo'}
                <input
                  type="file"
                  accept="image/*"
                  capture="environment"
                  onChange={handlePhotoChange}
                  disabled={submitting}
                  style={{ display: 'none' }}
                />
              </label>
            </div>

            <div style={{ display: 'flex', gap: '10px', marginTop: '4px' }}>
              <button
                type="button"
                className="btn"
                disabled={submitting}
                onClick={() => setStep('choose')}
                style={{ flex: 1, justifyContent: 'center' }}
              >
                Back
              </button>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={submitting}
                style={{ flex: 2, justifyContent: 'center', fontWeight: 700 }}
              >
                {submitting ? 'Uploading & Saving...' : 'Submit Reason & Evidence'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
