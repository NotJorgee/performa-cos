import React, { useState, useEffect, useRef } from 'react';
import {
  User,
  Settings,
  Key,
  Lock,
  Shield,
  Bell,
  Laptop,
  Smartphone,
  Check,
  AlertTriangle,
  Eye,
  EyeOff,
  LogOut,
  Mail,
  Phone,
  Building2,
  MapPin,
  Calendar,
  RotateCcw,
  Camera,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import api from '../../services/api';
import Toast from '../common/Toast';
import ConfirmModal from '../common/ConfirmModal';
import AvatarCropModal from './AvatarCropModal';
import { splitEmergencyContact, combineEmergencyContact } from '../../utils/onboardingHelpers';

export default function ProfileSettings({
  currentUser = {
    fullName: 'Jorge Mikhael Gubantes',
    email: 'jorge.gubantes@evsu.edu.ph',
    role: 'COS Employee',
    department: 'Computer Studies Department',
    jobTitle: 'Admin Aide',
    employeeIdNumber: 'G10222026JMR',
    contactNumber: '',
    alternateEmail: '',
    emergencyContact: '',
    officeLocation: '',
    avatarUrl: null,
  },
  initialTab = 'profile',
  onBack = null,
  onUpdateProfile = () => {},
  onChangePassword = () => {},
}) {
  const [activeTab, setActiveTab] = useState('profile'); // 'profile' | 'security' | 'notifications' | 'sessions'

  const userDept = typeof currentUser.department === 'object' && currentUser.department !== null
    ? (currentUser.department.name || 'Computer Studies Department')
    : (currentUser.department || 'Computer Studies Department');

  // Editable Contact State (Authentic user data - zero mock defaults)
  const [contactNumber, setContactNumber] = useState(currentUser.contactNumber || '');
  const [alternateEmail, setAlternateEmail] = useState(currentUser.alternateEmail || '');
  const initialEmergency = splitEmergencyContact(currentUser.emergencyContact || '');
  const [emergencyPerson, setEmergencyPerson] = useState(initialEmergency.person);
  const [emergencyPhone, setEmergencyPhone] = useState(initialEmergency.phone);
  const [officeLocation, setOfficeLocation] = useState(currentUser.officeLocation || '');

  // Synchronize authentic saved contact info from backend API on mount
  useEffect(() => {
    let isMounted = true;
    async function loadFreshProfile() {
      try {
        const me = await api.auth.getMe();
        if (isMounted && me) {
          if (me.contactNumber !== undefined) setContactNumber(me.contactNumber || '');
          if (me.alternateEmail !== undefined) setAlternateEmail(me.alternateEmail || '');
          if (me.emergencyContact !== undefined) {
            const parsed = splitEmergencyContact(me.emergencyContact || '');
            setEmergencyPerson(parsed.person);
            setEmergencyPhone(parsed.phone);
          }
          if (me.officeLocation !== undefined) setOfficeLocation(me.officeLocation || '');
          if (me.avatarUrl) setAvatarPreview(me.avatarUrl);
        }
      } catch (err) {
        // Retain initial currentUser state if offline
      }
    }
    loadFreshProfile();
    return () => { isMounted = false; };
  }, []);
  const [avatarPreview, setAvatarPreview] = useState(currentUser.avatarUrl);
  const [cropModalOpen, setCropModalOpen] = useState(false);
  const [isPhotoModalOpen, setIsPhotoModalOpen] = useState(false);
  const avatarInputRef = useRef(null);
  const [rawImageSrc, setRawImageSrc] = useState(null);
  const [avatarBlob, setAvatarBlob] = useState(null);
  const [isPendingAvatarChange, setIsPendingAvatarChange] = useState(false);
  const [isSubmittingProfile, setIsSubmittingProfile] = useState(false);

  // Password Security State
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrentPw, setShowCurrentPw] = useState(false);
  const [showNewPw, setShowNewPw] = useState(false);
  const [showConfirmPw, setShowConfirmPw] = useState(false);
  const [isUpdatingPassword, setIsUpdatingPassword] = useState(false);

  // Notification Preferences State
  const [deadlineAlerts, setDeadlineAlerts] = useState(true);
  const [contractNotices, setContractNotices] = useState(true);
  const [approvalAlerts, setApprovalAlerts] = useState(true);
  const [isLoadingPrefs, setIsLoadingPrefs] = useState(false);
  const [isSavingPrefs, setIsSavingPrefs] = useState(false);

  // Session Revocation Confirmation Modal State
  const [revokeTarget, setRevokeTarget] = useState(null); // null | 'ALL' | session object
  const [isRevoking, setIsRevoking] = useState(false);

  // Load preferences from API
  useEffect(() => {
    const fetchPrefs = async () => {
      try {
        setIsLoadingPrefs(true);
        const prefs = await api.notifications.getPreferences();
        if (prefs) {
          if (typeof prefs.deadline_alerts === 'boolean') setDeadlineAlerts(prefs.deadline_alerts);
          if (typeof prefs.contract_notices === 'boolean') setContractNotices(prefs.contract_notices);
          if (typeof prefs.approval_alerts === 'boolean') setApprovalAlerts(prefs.approval_alerts);
        }
      } catch (err) {
        console.error('Failed to load notification preferences:', err);
      } finally {
        setIsLoadingPrefs(false);
      }
    };
    if (activeTab === 'notifications') {
      fetchPrefs();
    }
  }, [activeTab]);

  // Active Sessions State
  const [currentSessionInfo, setCurrentSessionInfo] = useState(null);
  const [otherSessions, setOtherSessions] = useState([]);

  useEffect(() => {
    const fetchSessions = async () => {
      try {
        const list = await api.sessions.list();
        if (Array.isArray(list)) {
          const current = list.find((s) => s.isCurrentSession) || list[0];
          const others = list.filter((s) => !s.isCurrentSession);
          if (current) {
            setCurrentSessionInfo({
              device: current.deviceDescription || 'Web Browser',
              network: `${current.networkInfo || 'Broadband'} (IP: ${current.ipAddress || '127.0.0.1'})`,
              lastActive: 'Active Now (This Device)',
              type: (current.deviceDescription || '').toLowerCase().includes('phone') ? 'mobile' : 'laptop',
            });
          }
          setOtherSessions(
            others.map((o) => ({
              id: o.id,
              device: o.deviceDescription || 'Web Browser',
              network: `${o.networkInfo || 'Broadband'} (IP: ${o.ipAddress || '127.0.0.1'})`,
              lastActive: o.lastActive ? new Date(o.lastActive).toLocaleString() : 'Recently Active',
              type: (o.deviceDescription || '').toLowerCase().includes('phone') ? 'mobile' : 'laptop',
            }))
          );
        }
      } catch (err) {
        console.error('Failed to load user sessions:', err);
      }
    };
    if (activeTab === 'sessions') {
      fetchSessions();
    }
  }, [activeTab]);

  // Flash Feedback
  const [toastMsg, setToastMsg] = useState(null);
  const [errorMsg, setErrorMsg] = useState(null);

  // Sync tab with initialTab prop
  useEffect(() => {
    if (initialTab === 'change_password' || initialTab === 'security') {
      setActiveTab('security');
    } else if (initialTab === 'notifications') {
      setActiveTab('notifications');
    } else if (initialTab === 'sessions') {
      setActiveTab('sessions');
    } else {
      setActiveTab('profile');
    }
  }, [initialTab]);

  // Password Strength Evaluation
  const hasLength = newPassword.length >= 8;
  const hasUpper = /[A-Z]/.test(newPassword);
  const hasNumber = /[0-9]/.test(newPassword);
  const hasSpecial = /[^A-Za-z0-9]/.test(newPassword);
  const strengthScore = [hasLength, hasUpper, hasNumber, hasSpecial].filter(Boolean).length;

  const getStrengthLabel = () => {
    if (!newPassword) return { text: 'Not entered', color: 'var(--muted)' };
    if (strengthScore <= 1) return { text: 'Weak', color: 'var(--red-600)' };
    if (strengthScore === 2) return { text: 'Fair', color: 'var(--amber-600)' };
    if (strengthScore === 3) return { text: 'Good', color: '#0284c7' };
    return { text: 'Strong', color: 'var(--green-700)' };
  };

  const handleProfileSubmit = async (e) => {
    if (e && e.preventDefault) e.preventDefault();
    setIsSubmittingProfile(true);
    setErrorMsg(null);
    setToastMsg(null);
    try {
      let finalAvatarUrl = avatarPreview;
      if (avatarBlob) {
        try {
          const uploadRes = await api.uploads.uploadAvatar(avatarBlob);
          if (uploadRes && uploadRes.url) {
            finalAvatarUrl = uploadRes.url;
            setAvatarPreview(finalAvatarUrl);
          }
        } catch (uploadErr) {
          console.warn('Avatar bucket upload fallback to local data URL:', uploadErr);
        }
      }

      const emergencyContact = combineEmergencyContact(emergencyPerson, emergencyPhone);
      if (currentUser?.id) {
        await api.users.updateContact(currentUser.id, {
          contact_number: contactNumber,
          alternate_email: alternateEmail,
          emergency_contact: emergencyContact,
          office_location: officeLocation,
          avatar_url: finalAvatarUrl,
        });
      }
      // Synchronize performa_user in localStorage
      const stored = api.auth.getCurrentUser();
      if (stored) {
        localStorage.setItem(
          'performa_user',
          JSON.stringify({
            ...stored,
            contactNumber,
            alternateEmail,
            emergencyContact,
            officeLocation,
            avatarUrl: finalAvatarUrl,
          })
        );
      }
      onUpdateProfile({
        contactNumber,
        alternateEmail,
        emergencyContact,
        officeLocation,
        avatarUrl: finalAvatarUrl,
      });
      setAvatarBlob(null);
      setIsPendingAvatarChange(false);
      setToastMsg('Profile and photo updated successfully.');
    } catch (err) {
      setErrorMsg(err.message || 'Failed to update contact information.');
    } finally {
      setIsSubmittingProfile(false);
      setTimeout(() => {
        setToastMsg(null);
        setErrorMsg(null);
      }, 3500);
    }
  };

  const handlePasswordSubmit = async (e) => {
    e.preventDefault();
    setErrorMsg(null);
    setToastMsg(null);

    if (newPassword.length < 8) {
      setErrorMsg('New password must be at least 8 characters long.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setErrorMsg('New password and confirmation do not match.');
      return;
    }
    if (strengthScore < 3) {
      setErrorMsg('Please choose a stronger password matching the security criteria (at least 3 criteria satisfied).');
      return;
    }

    setIsUpdatingPassword(true);
    try {
      const targetId = currentUser?.id || api?.auth?.getCurrentUser()?.id || 'me';
      await api.users.changePassword(targetId, currentPassword, newPassword);

      if (typeof onChangePassword === 'function') {
        onChangePassword({ currentPassword, newPassword });
      }

      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setToastMsg('Password successfully updated.');
      setTimeout(() => setToastMsg(null), 4000);
    } catch (err) {
      setErrorMsg(err.message || 'Failed to update password.');
    } finally {
      setIsUpdatingPassword(false);
    }
  };

  const handleNotificationSubmit = async (e) => {
    e.preventDefault();
    setIsSavingPrefs(true);
    try {
      await api.notifications.updatePreferences({
        deadline_alerts: deadlineAlerts,
        contract_notices: contractNotices,
        approval_alerts: approvalAlerts,
      });
      setToastMsg('Notification & communication preferences saved successfully.');
    } catch (err) {
      setErrorMsg(err.message || 'Failed to save notification preferences.');
    } finally {
      setIsSavingPrefs(false);
      setTimeout(() => {
        setToastMsg(null);
        setErrorMsg(null);
      }, 3500);
    }
  };

  const handleConfirmRevoke = async () => {
    if (!revokeTarget) return;
    setIsRevoking(true);
    try {
      if (revokeTarget === 'ALL') {
        await api.sessions.revokeAllOthers();
        setOtherSessions([]);
        setToastMsg('All other device sessions have been terminated. You remain active on this computer.');
      } else {
        await api.sessions.revoke(revokeTarget.id);
        setOtherSessions((prev) => prev.filter((s) => s.id !== revokeTarget.id));
        setToastMsg(`Device session for "${revokeTarget.device}" was revoked successfully.`);
      }
      setRevokeTarget(null);
    } catch (err) {
      setErrorMsg(err.message || 'Failed to revoke session.');
    } finally {
      setIsRevoking(false);
      setTimeout(() => setToastMsg(null), 3500);
    }
  };

  const saveAvatar = async (targetAvatarUrl, targetAvatarBlob) => {
    setIsSubmittingProfile(true);
    setErrorMsg(null);
    setToastMsg(null);
    try {
      let finalAvatarUrl = targetAvatarUrl;
      if (targetAvatarBlob) {
        try {
          const uploadRes = await api.uploads.uploadAvatar(targetAvatarBlob);
          if (uploadRes && uploadRes.url) {
            finalAvatarUrl = uploadRes.url;
          }
        } catch (uploadErr) {
          console.warn('Avatar bucket upload fallback to local data URL:', uploadErr);
        }
      }

      const emergencyContact = combineEmergencyContact(emergencyPerson, emergencyPhone);
      const targetUserId = currentUser?.id || api?.auth?.getCurrentUser()?.id;
      if (targetUserId) {
        try {
          await api.users.updateContact(targetUserId, {
            contact_number: contactNumber,
            alternate_email: alternateEmail,
            emergency_contact: emergencyContact,
            office_location: officeLocation,
            avatar_url: finalAvatarUrl,
          });
        } catch (contactErr) {
          console.warn('Could not persist avatar to server:', contactErr);
        }
      }

      // Synchronize performa_user in localStorage
      const stored = api.auth.getCurrentUser();
      if (stored) {
        localStorage.setItem(
          'performa_user',
          JSON.stringify({
            ...stored,
            contactNumber,
            alternateEmail,
            emergencyContact,
            officeLocation,
            avatarUrl: finalAvatarUrl,
          })
        );
      }

      onUpdateProfile({
        contactNumber,
        alternateEmail,
        emergencyContact,
        officeLocation,
        avatarUrl: finalAvatarUrl,
      });

      setAvatarPreview(finalAvatarUrl);
      setAvatarBlob(null);
      setIsPendingAvatarChange(false);
      setToastMsg(finalAvatarUrl ? 'Profile photo updated successfully.' : 'Profile photo removed successfully.');
    } catch (err) {
      setErrorMsg(err.message || 'Failed to update profile photo.');
    } finally {
      setIsSubmittingProfile(false);
      setTimeout(() => {
        setToastMsg(null);
        setErrorMsg(null);
      }, 3500);
    }
  };

  const handleAvatarSelect = (e) => {
    const file = e.target.files && e.target.files[0];
    if (file) {
      if (!file.type.startsWith('image/')) {
        setErrorMsg('Please select a valid image file (JPEG, PNG, or WebP).');
        setTimeout(() => setErrorMsg(null), 3500);
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        setRawImageSrc(reader.result);
        setIsPhotoModalOpen(false);
        setCropModalOpen(true);
      };
      reader.readAsDataURL(file);
    }
    e.target.value = '';
  };

  const handleCropComplete = async ({ dataUrl, blob }) => {
    setCropModalOpen(false);
    setRawImageSrc(null);
    setAvatarPreview(dataUrl);
    setAvatarBlob(blob);
    await saveAvatar(dataUrl, blob);
  };

  const handleRemovePhoto = async () => {
    setIsPhotoModalOpen(false);
    setAvatarPreview(null);
    setAvatarBlob(null);
    await saveAvatar(null, null);
  };

  const getRoleBadge = (role) => {
    switch (role) {
      case 'Department Head':
        return { label: 'Department Head', badgeClass: 'badge-confirmed', icon: Building2 };
      case 'HR Personnel':
        return { label: 'HRMO Administrator', badgeClass: 'badge-dept', icon: Shield };
      case 'COS Employee':
      default:
        return { label: 'COS Personnel', badgeClass: 'badge-completed', icon: User };
    }
  };

  const roleInfo = getRoleBadge(currentUser.role);
  const RoleIcon = roleInfo.icon;

  return (
    <div style={{ maxWidth: '860px', margin: '0 auto', paddingBottom: '32px' }}>
      {/* Top Header */}
      <div className="flex-between" style={{ marginBottom: '20px', alignItems: 'flex-start', flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <h1 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: '10px' }}>
            <User size={26} color="var(--brand-700)" />
            Personal Profile &amp; Security
          </h1>
        </div>
        {onBack && (
          <button type="button" className="btn btn-sm" onClick={onBack} style={{ cursor: 'pointer' }}>
            ← Back to Dashboard
          </button>
        )}
      </div>

      <Toast
        message={errorMsg || toastMsg}
        type={errorMsg ? 'error' : 'success'}
        onClose={() => {
          setToastMsg(null);
          setErrorMsg(null);
        }}
      />

      {/* Universal 4-Tab Navigation (Responsive Horizontal Touch Strip for Mobile) */}
      <div className="responsive-tab-strip">
        <button
          type="button"
          className={`btn ${activeTab === 'profile' ? 'btn-primary' : ''}`}
          onClick={() => setActiveTab('profile')}
        >
          <User size={15} /> Profile Overview
        </button>
        <button
          type="button"
          className={`btn ${activeTab === 'security' ? 'btn-primary' : ''}`}
          onClick={() => setActiveTab('security')}
        >
          <Key size={15} /> Security &amp; Credentials
        </button>
        <button
          type="button"
          className={`btn ${activeTab === 'notifications' ? 'btn-primary' : ''}`}
          onClick={() => setActiveTab('notifications')}
        >
          <Bell size={15} /> Notifications &amp; Alerts
        </button>
        <button
          type="button"
          className={`btn ${activeTab === 'sessions' ? 'btn-primary' : ''}`}
          onClick={() => setActiveTab('sessions')}
        >
          <Laptop size={15} /> Active Sessions
        </button>
      </div>

      {/* TAB 1: PROFILE OVERVIEW (Universal) */}
      {activeTab === 'profile' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '22px' }}>
          {/* Identity Hero Banner Card */}
          <div className="card" style={{ padding: '24px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '20px', flexWrap: 'wrap' }}>
              <div
                role="button"
                tabIndex={0}
                onClick={() => setIsPhotoModalOpen(true)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setIsPhotoModalOpen(true);
                  }
                }}
                title="Click to view, change, or remove photo"
                aria-label="Manage profile picture"
                style={{
                  position: 'relative',
                  width: '84px',
                  height: '84px',
                  borderRadius: '50%',
                  cursor: 'pointer',
                  flexShrink: 0,
                  outline: 'none',
                }}
              >
                <div
                  style={{
                    width: '100%',
                    height: '100%',
                    borderRadius: '50%',
                    background: 'linear-gradient(135deg, var(--brand-700), var(--brand-500))',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: '28px',
                    color: '#fff',
                    fontWeight: 800,
                    overflow: 'hidden',
                    border: '3px solid #fff',
                    boxShadow: '0 2px 8px rgba(0,0,0,0.12)',
                    transition: 'transform 0.15s ease, box-shadow 0.15s ease',
                  }}
                >
                  {avatarPreview ? (
                    <img src={avatarPreview} alt="Avatar" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                  ) : (
                    currentUser.fullName
                      .split(' ')
                      .map((n) => n[0])
                      .slice(0, 2)
                      .join('')
                  )}
                </div>

                {/* Camera badge overlay */}
                <div
                  style={{
                    position: 'absolute',
                    bottom: '1px',
                    right: '1px',
                    width: '26px',
                    height: '26px',
                    borderRadius: '50%',
                    background: 'var(--brand-700)',
                    color: '#ffffff',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    border: '2px solid #ffffff',
                    boxShadow: '0 2px 5px rgba(0,0,0,0.25)',
                    pointerEvents: 'none',
                  }}
                  title="Change photo"
                >
                  <Camera size={13} />
                </div>
              </div>

              <div style={{ flex: 1, minWidth: '240px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '4px' }}>
                  <span className="emp-id-chip" style={{ margin: 0 }}>
                    {currentUser.employeeIdNumber || 'G10222026JMR'}
                  </span>
                  <span
                    className={`badge ${roleInfo.badgeClass}`}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '3px 8px' }}
                  >
                    <RoleIcon size={12} /> {roleInfo.label}
                  </span>
                </div>
                <h2 style={{ margin: '0 0 4px', fontSize: '22px', color: 'var(--ink-900)' }}>
                  {currentUser.fullName}
                </h2>
                <div className="muted" style={{ fontSize: '13px', display: 'flex', gap: '14px', flexWrap: 'wrap' }}>
                  <span>{currentUser.jobTitle || (currentUser.role === 'COS Employee' ? 'Admin Aide' : currentUser.role)}</span>
                  <span>•</span>
                  <span>{userDept}</span>
                  <span>•</span>
                  <span>EVSU — Ormoc Campus</span>
                </div>
              </div>
            </div>
          </div>

          {/* Section A: Institutional Identity (HRMO-Locked) */}
          <div className="card" style={{ padding: '22px 24px' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '6px', flexWrap: 'wrap', gap: '8px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Lock size={16} color="var(--ink-600)" />
                <h3 style={{ margin: 0, fontSize: '16px', fontWeight: 700, color: 'var(--ink-900)' }}>
                  Official Institutional Identity
                </h3>
              </div>
              <span className="badge badge-dept" style={{ fontSize: '11px', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                <Lock size={11} /> HRMDO Managed Records
              </span>
            </div>
            <p className="muted" style={{ margin: '0 0 16px', fontSize: '12.5px', lineHeight: 1.45 }}>
              Official university personnel records are maintained by the Human Resource Management Office. For legal name or primary assignment adjustments, please contact the HR office.
            </p>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '12px' }}>
              <div style={{ background: '#f8fafc', padding: '12px 14px', borderRadius: '8px', border: '1px solid var(--line)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span className="muted" style={{ fontSize: '11px', textTransform: 'uppercase', fontWeight: 700 }}>
                    Employee ID
                  </span>
                  <Lock size={12} color="var(--ink-400)" />
                </div>
                <div style={{ fontWeight: 700, fontSize: '14px', marginTop: '3px', color: 'var(--ink-900)' }}>
                  {currentUser.employeeIdNumber || 'G10222026JMR'}
                </div>
              </div>

              <div style={{ background: '#f8fafc', padding: '12px 14px', borderRadius: '8px', border: '1px solid var(--line)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span className="muted" style={{ fontSize: '11px', textTransform: 'uppercase', fontWeight: 700 }}>
                    Employee Job Title
                  </span>
                  <Lock size={12} color="var(--ink-400)" />
                </div>
                <div style={{ fontWeight: 700, fontSize: '14px', marginTop: '3px', color: 'var(--ink-900)' }}>
                  {currentUser.jobTitle || (currentUser.role === 'COS Employee' ? 'Admin Aide' : currentUser.role)}
                </div>
              </div>

              <div style={{ background: '#f8fafc', padding: '12px 14px', borderRadius: '8px', border: '1px solid var(--line)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span className="muted" style={{ fontSize: '11px', textTransform: 'uppercase', fontWeight: 700 }}>
                    Institutional Email
                  </span>
                  <Lock size={12} color="var(--ink-400)" />
                </div>
                <div style={{ fontWeight: 700, fontSize: '14px', marginTop: '3px', color: 'var(--ink-900)', wordBreak: 'break-all' }}>
                  {currentUser.email || 'jorge.gubantes@evsu.edu.ph'}
                </div>
              </div>

              <div style={{ background: '#f8fafc', padding: '12px 14px', borderRadius: '8px', border: '1px solid var(--line)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span className="muted" style={{ fontSize: '11px', textTransform: 'uppercase', fontWeight: 700 }}>
                    Assigned Department
                  </span>
                  <Lock size={12} color="var(--ink-400)" />
                </div>
                <div style={{ fontWeight: 700, fontSize: '14px', marginTop: '3px', color: 'var(--ink-900)' }}>
                  {userDept}
                </div>
              </div>

              <div style={{ background: '#f8fafc', padding: '12px 14px', borderRadius: '8px', border: '1px solid var(--line)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span className="muted" style={{ fontSize: '11px', textTransform: 'uppercase', fontWeight: 700 }}>
                    System Role &amp; Access Tier
                  </span>
                  <Lock size={12} color="var(--ink-400)" />
                </div>
                <div style={{ fontWeight: 700, fontSize: '14px', marginTop: '3px', color: 'var(--ink-900)' }}>
                  {currentUser.role}
                </div>
              </div>
            </div>
          </div>

          {/* Section B: Personal Contact & Details (Editable) */}
          <div className="card" style={{ padding: '22px 24px' }}>
            <h3 style={{ margin: '0 0 6px', fontSize: '16px', fontWeight: 700, color: 'var(--ink-900)' }}>
              Personal Contact &amp; Operational Info
            </h3>
            <p className="muted" style={{ margin: '0 0 16px', fontSize: '12.5px', lineHeight: 1.45 }}>
              Self-service contact information utilized for operational routing, deadline reminders, and emergency communications.
            </p>

            <form onSubmit={handleProfileSubmit}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '14px', marginBottom: '14px' }}>
                <div className="form-group" style={{ margin: 0 }}>
                  <label style={{ fontSize: '11.5px', fontWeight: 700, textTransform: 'uppercase' }}>
                    Mobile Contact Number <span style={{ color: 'var(--red-600)' }}>*</span>
                  </label>
                  <input
                    className="form-control"
                    type="text"
                    required
                    style={{ fontSize: '13.5px' }}
                    placeholder="Enter mobile number"
                    value={contactNumber}
                    onChange={(e) => setContactNumber(e.target.value)}
                  />
                </div>

                <div className="form-group" style={{ margin: 0 }}>
                  <label style={{ fontSize: '11.5px', fontWeight: 700, textTransform: 'uppercase' }}>
                    Alternate Recovery Email
                  </label>
                  <input
                    className="form-control"
                    type="email"
                    style={{ fontSize: '13.5px' }}
                    placeholder="Enter alternate email"
                    value={alternateEmail}
                    onChange={(e) => setAlternateEmail(e.target.value)}
                  />
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '14px', marginBottom: '14px' }}>
                <div className="form-group" style={{ margin: 0 }}>
                  <label style={{ fontSize: '11.5px', fontWeight: 700, textTransform: 'uppercase' }}>
                    Emergency Contact Person
                  </label>
                  <input
                    className="form-control"
                    type="text"
                    style={{ fontSize: '13.5px' }}
                    placeholder="e.g. Juan Dela Cruz (Spouse)"
                    value={emergencyPerson}
                    onChange={(e) => setEmergencyPerson(e.target.value)}
                  />
                </div>

                <div className="form-group" style={{ margin: 0 }}>
                  <label style={{ fontSize: '11.5px', fontWeight: 700, textTransform: 'uppercase' }}>
                    Emergency Contact Number
                  </label>
                  <input
                    className="form-control"
                    type="tel"
                    style={{ fontSize: '13.5px' }}
                    placeholder="e.g. 0917 123 4567"
                    value={emergencyPhone}
                    onChange={(e) => setEmergencyPhone(e.target.value)}
                  />
                </div>
              </div>

              <div style={{ marginBottom: '18px' }}>
                <div className="form-group" style={{ margin: 0 }}>
                  <label style={{ fontSize: '11.5px', fontWeight: 700, textTransform: 'uppercase' }}>
                    Office Station / Room Location
                  </label>
                  <input
                    className="form-control"
                    type="text"
                    style={{ fontSize: '13.5px' }}
                    placeholder="Enter office / room location"
                    value={officeLocation}
                    onChange={(e) => setOfficeLocation(e.target.value)}
                  />
                </div>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                {isPendingAvatarChange && (
                  <span style={{ fontSize: '12px', color: 'var(--brand-700)', fontWeight: 600 }}>
                    Unsaved cropped photo ready
                  </span>
                )}
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={isSubmittingProfile}
                  style={{ cursor: 'pointer', fontWeight: 700 }}
                >
                  {isSubmittingProfile ? 'Saving Changes...' : 'Save Profile Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* TAB 2: SECURITY & CREDENTIALS (Universal) */}
      {activeTab === 'security' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '22px' }}>
          {/* Change Account Password Card */}
          <div className="card" style={{ padding: '22px 24px' }}>
            <h3 style={{ margin: '0 0 6px', fontSize: '16px', fontWeight: 700, color: 'var(--ink-900)' }}>
              Change Account Password
            </h3>
            <p className="muted" style={{ margin: '0 0 16px', fontSize: '12.5px' }}>
              Ensure your new password meets the security requirements below. Your password is encrypted and stored securely.
            </p>

            {errorMsg && activeTab === 'security' && (
              <div className="flash flash-danger" style={{ marginBottom: '16px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <AlertTriangle size={16} />
                <span>{errorMsg}</span>
              </div>
            )}

            <form onSubmit={handlePasswordSubmit}>
              <div className="form-group" style={{ marginBottom: '14px' }}>
                <label style={{ fontSize: '11.5px', fontWeight: 700, textTransform: 'uppercase' }}>
                  Current Password <span style={{ color: 'var(--red-600)' }}>*</span>
                </label>
                <div style={{ position: 'relative' }}>
                  <input
                    className="form-control"
                    type={showCurrentPw ? 'text' : 'password'}
                    required
                    placeholder="••••••••••••"
                    style={{ paddingRight: '40px', fontSize: '13.5px' }}
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                  />
                  <button
                    type="button"
                    onClick={() => setShowCurrentPw(!showCurrentPw)}
                    style={{
                      position: 'absolute',
                      right: '10px',
                      top: '50%',
                      transform: 'translateY(-50%)',
                      background: 'none',
                      border: 'none',
                      cursor: 'pointer',
                      color: 'var(--ink-400)',
                    }}
                  >
                    {showCurrentPw ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
              </div>

              <div className="form-group" style={{ marginBottom: '14px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <label style={{ fontSize: '11.5px', fontWeight: 700, textTransform: 'uppercase' }}>
                    New Password <span style={{ color: 'var(--red-600)' }}>*</span>
                  </label>
                  {newPassword && (
                    <span style={{ fontSize: '11.5px', fontWeight: 700, color: getStrengthLabel().color }}>
                      Strength: {getStrengthLabel().text}
                    </span>
                  )}
                </div>
                <div style={{ position: 'relative' }}>
                  <input
                    className="form-control"
                    type={showNewPw ? 'text' : 'password'}
                    required
                    placeholder="••••••••••••"
                    style={{ paddingRight: '40px', fontSize: '13.5px' }}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                  />
                  <button
                    type="button"
                    onClick={() => setShowNewPw(!showNewPw)}
                    style={{
                      position: 'absolute',
                      right: '10px',
                      top: '50%',
                      transform: 'translateY(-50%)',
                      background: 'none',
                      border: 'none',
                      cursor: 'pointer',
                      color: 'var(--ink-400)',
                    }}
                  >
                    {showNewPw ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>

                {/* Password Strength Checklist */}
                <div style={{ marginTop: '10px', background: '#f8fafc', padding: '10px 12px', borderRadius: '6px', border: '1px solid var(--line)' }}>
                  <span className="muted" style={{ fontSize: '11px', textTransform: 'uppercase', fontWeight: 700, display: 'block', marginBottom: '6px' }}>
                    Password Security Criteria:
                  </span>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '6px', fontSize: '12px' }}>
                    <span style={{ color: hasLength ? 'var(--green-700)' : 'var(--ink-500)', display: 'flex', alignItems: 'center', gap: '5px' }}>
                      {hasLength ? '✓' : '○'} At least 8 characters
                    </span>
                    <span style={{ color: hasUpper ? 'var(--green-700)' : 'var(--ink-500)', display: 'flex', alignItems: 'center', gap: '5px' }}>
                      {hasUpper ? '✓' : '○'} Contains uppercase letter
                    </span>
                    <span style={{ color: hasNumber ? 'var(--green-700)' : 'var(--ink-500)', display: 'flex', alignItems: 'center', gap: '5px' }}>
                      {hasNumber ? '✓' : '○'} Contains a number
                    </span>
                    <span style={{ color: hasSpecial ? 'var(--green-700)' : 'var(--ink-500)', display: 'flex', alignItems: 'center', gap: '5px' }}>
                      {hasSpecial ? '✓' : '○'} Contains special symbol
                    </span>
                  </div>
                </div>
              </div>

              <div className="form-group" style={{ marginBottom: '18px' }}>
                <label style={{ fontSize: '11.5px', fontWeight: 700, textTransform: 'uppercase' }}>
                  Confirm New Password <span style={{ color: 'var(--red-600)' }}>*</span>
                </label>
                <div style={{ position: 'relative' }}>
                  <input
                    className="form-control"
                    type={showConfirmPw ? 'text' : 'password'}
                    required
                    placeholder="••••••••••••"
                    style={{ paddingRight: '40px', fontSize: '13.5px' }}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirmPw(!showConfirmPw)}
                    style={{
                      position: 'absolute',
                      right: '10px',
                      top: '50%',
                      transform: 'translateY(-50%)',
                      background: 'none',
                      border: 'none',
                      cursor: 'pointer',
                      color: 'var(--ink-400)',
                    }}
                  >
                    {showConfirmPw ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
                {confirmPassword && newPassword !== confirmPassword && (
                  <span style={{ fontSize: '11.5px', color: 'var(--red-600)', marginTop: '4px', display: 'block' }}>
                    Passwords do not match.
                  </span>
                )}
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={isUpdatingPassword}
                  style={{ cursor: isUpdatingPassword ? 'not-allowed' : 'pointer', fontWeight: 700 }}
                >
                  {isUpdatingPassword ? 'Updating Password...' : 'Update Password'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* TAB 3: NOTIFICATIONS & ALERTS (Universal) */}
      {activeTab === 'notifications' && (
        <div className="card" style={{ padding: '22px 24px' }}>
          <div className="flex-between" style={{ marginBottom: '16px', alignItems: 'flex-start', flexWrap: 'wrap', gap: '10px' }}>
            <div>
              <h3 style={{ margin: '0 0 6px', fontSize: '16px', fontWeight: 700, color: 'var(--ink-900)' }}>
                Notification &amp; Communication Preferences
              </h3>
              <p className="muted" style={{ margin: 0, fontSize: '12.5px' }}>
                {currentUser.role === 'COS Employee'
                  ? 'Official notification delivery standards enforced under Eastern Visayas State University guidelines.'
                  : 'Manage operational alert routing and review notification batch preferences.'}
              </p>
            </div>
            {currentUser.role === 'COS Employee' ? (
              <span className="badge badge-confirmed" style={{ fontSize: '11px', padding: '4px 8px' }}>
                Policy Enforced
              </span>
            ) : (
              <span className="badge badge-dept" style={{ fontSize: '11px', padding: '4px 8px' }}>
                Administrator Mode
              </span>
            )}
          </div>

          {/* Role-Specific Institutional Guidance Banner (COS Employee Only) */}
          {currentUser.role === 'COS Employee' && (
            <div
              style={{
                marginBottom: '20px',
                padding: '14px 16px',
                background: 'var(--brand-50, #fdf2f4)',
                border: '1px solid var(--brand-200, #fbcfe8)',
                borderRadius: '8px',
                display: 'flex',
                alignItems: 'flex-start',
                gap: '12px',
              }}
            >
              <Shield size={20} color="var(--brand-700)" style={{ flexShrink: 0, marginTop: '2px' }} />
              <div style={{ fontSize: '12.5px', lineHeight: 1.5, color: 'var(--ink-800)' }}>
                <b style={{ color: 'var(--brand-800)', display: 'block', marginBottom: '2px' }}>
                  Mandatory University Compliance Policy
                </b>
                In accordance with EVSU HRMO Contract of Service (COS) guidelines, institutional alerts for contract expiration, renewal intent windows, monthly report cut-offs, and evaluation milestones are statutory requirements and cannot be disabled by personnel.
              </div>
            </div>
          )}

          <form onSubmit={handleNotificationSubmit}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '14px', marginBottom: '24px' }}>
              <label
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: '12px',
                  cursor: currentUser.role === 'COS Employee' ? 'not-allowed' : 'pointer',
                  opacity: currentUser.role === 'COS Employee' ? 0.9 : 1,
                }}
              >
                <input
                  type="checkbox"
                  disabled={currentUser.role === 'COS Employee'}
                  checked={currentUser.role === 'COS Employee' ? true : deadlineAlerts}
                  onChange={(e) => setDeadlineAlerts(e.target.checked)}
                  style={{ marginTop: '3px', width: '16px', height: '16px' }}
                />
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <b style={{ fontSize: '13.5px', color: 'var(--ink-900)' }}>Evaluation &amp; Monthly Report Deadlines</b>
                    {currentUser.role === 'COS Employee' && (
                      <span className="badge badge-confirmed" style={{ fontSize: '10px', padding: '1px 6px' }}>
                        Mandatory
                      </span>
                    )}
                  </div>
                  <div className="muted" style={{ fontSize: '12px', marginTop: '2px' }}>
                    Receive email &amp; in-app alerts 72 hours and 24 hours prior to MAR cut-offs and evaluation cycles.
                  </div>
                </div>
              </label>

              <label
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: '12px',
                  cursor: currentUser.role === 'COS Employee' ? 'not-allowed' : 'pointer',
                  opacity: currentUser.role === 'COS Employee' ? 0.9 : 1,
                }}
              >
                <input
                  type="checkbox"
                  disabled={currentUser.role === 'COS Employee'}
                  checked={currentUser.role === 'COS Employee' ? true : contractNotices}
                  onChange={(e) => setContractNotices(e.target.checked)}
                  style={{ marginTop: '3px', width: '16px', height: '16px' }}
                />
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <b style={{ fontSize: '13.5px', color: 'var(--ink-900)' }}>Contract Renewal &amp; Expiration Warnings</b>
                    {currentUser.role === 'COS Employee' && (
                      <span className="badge badge-confirmed" style={{ fontSize: '10px', padding: '1px 6px' }}>
                        Mandatory
                      </span>
                    )}
                  </div>
                  <div className="muted" style={{ fontSize: '12px', marginTop: '2px' }}>
                    Notifications when a contract enters the 60-day or 30-day renewal intent window.
                  </div>
                </div>
              </label>

              <label
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: '12px',
                  cursor: currentUser.role === 'COS Employee' ? 'not-allowed' : 'pointer',
                  opacity: currentUser.role === 'COS Employee' ? 0.9 : 1,
                }}
              >
                <input
                  type="checkbox"
                  disabled={currentUser.role === 'COS Employee'}
                  checked={currentUser.role === 'COS Employee' ? true : approvalAlerts}
                  onChange={(e) => setApprovalAlerts(e.target.checked)}
                  style={{ marginTop: '3px', width: '16px', height: '16px' }}
                />
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <b style={{ fontSize: '13.5px', color: 'var(--ink-900)' }}>Review Confirmations &amp; Feedback Updates</b>
                    {currentUser.role === 'COS Employee' && (
                      <span className="badge badge-confirmed" style={{ fontSize: '10px', padding: '1px 6px' }}>
                        Mandatory
                      </span>
                    )}
                  </div>
                  <div className="muted" style={{ fontSize: '12px', marginTop: '2px' }}>
                    Immediate alerts when a supervisor signs a monthly report or releases performance evaluation results.
                  </div>
                </div>
              </label>

            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              {currentUser.role === 'COS Employee' ? (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled
                  style={{ cursor: 'not-allowed', opacity: 0.7, fontWeight: 700 }}
                >
                  Preferences Enforced by University Policy
                </button>
              ) : (
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={isSavingPrefs || isLoadingPrefs}
                  style={{ cursor: isSavingPrefs ? 'wait' : 'pointer', fontWeight: 700 }}
                >
                  {isSavingPrefs ? 'Saving Preferences...' : 'Save Notification Preferences'}
                </button>
              )}
            </div>
          </form>
        </div>
      )}

      {/* TAB 4: ACTIVE SESSIONS & DEVICES (Universal) */}
      {activeTab === 'sessions' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
          <div className="card" style={{ padding: '22px 24px' }}>
            <div className="flex-between" style={{ marginBottom: '16px', alignItems: 'flex-start', flexWrap: 'wrap', gap: '12px' }}>
              <div>
                <h3 style={{ margin: '0 0 4px', fontSize: '16px', fontWeight: 700, color: 'var(--ink-900)' }}>
                  Active Web Sessions &amp; Devices
                </h3>
                <p className="muted" style={{ margin: 0, fontSize: '12.5px' }}>
                  Review all active logins across campus desktop workstations, home computers, and mobile devices.
                </p>
              </div>
              {otherSessions.length > 0 && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setRevokeTarget('ALL')}
                  style={{
                    color: 'var(--red-600)',
                    borderColor: '#fecaca',
                    background: 'var(--red-50)',
                    fontWeight: 700,
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                  }}
                >
                  <LogOut size={14} /> Sign Out of All Other Devices
                </button>
              )}
            </div>

            {/* Current Session */}
            <div
              style={{
                background: '#f0fdf4',
                border: '1px solid #bbf7d0',
                borderRadius: '8px',
                padding: '14px 16px',
                marginBottom: '16px',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: '12px',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <div style={{ padding: '8px', background: '#fff', borderRadius: '8px', color: 'var(--green-700)', border: '1px solid #bbf7d0' }}>
                  <Laptop size={20} />
                </div>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <b style={{ fontSize: '14px', color: 'var(--ink-900)' }}>
                      {currentSessionInfo?.device || 'This Device · Web Browser'}
                    </b>
                    <span className="badge badge-active" style={{ fontSize: '10.5px', padding: '2px 6px' }}>
                      Current Session
                    </span>
                  </div>
                  <div className="muted" style={{ fontSize: '12px', marginTop: '2px' }}>
                    {currentSessionInfo?.network || 'Active Connection'} • {currentSessionInfo?.lastActive || 'Active Now (This Device)'}
                  </div>
                </div>
              </div>
              <span style={{ fontSize: '12px', fontWeight: 700, color: 'var(--green-700)' }}>
                Active
              </span>
            </div>

            {/* Secondary Active Sessions */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              {otherSessions.map((session) => (
                <div
                  key={session.id}
                  style={{
                    background: '#fafbfc',
                    border: '1px solid var(--line)',
                    borderRadius: '8px',
                    padding: '12px 16px',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: '12px',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                    <div style={{ padding: '8px', background: '#fff', borderRadius: '8px', color: 'var(--ink-600)', border: '1px solid var(--line)' }}>
                      {session.type === 'mobile' ? <Smartphone size={20} /> : <Laptop size={20} />}
                    </div>
                    <div>
                      <b style={{ fontSize: '13.5px', color: 'var(--ink-900)' }}>{session.device}</b>
                      <div className="muted" style={{ fontSize: '12px', marginTop: '2px' }}>
                        {session.network} • Last active: {session.lastActive}
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setRevokeTarget(session)}
                    style={{ fontSize: '12px', color: 'var(--red-600)', cursor: 'pointer' }}
                  >
                    Revoke Session
                  </button>
                </div>
              ))}

              {otherSessions.length === 0 && (
                <div style={{ padding: '18px', textAlign: 'center', background: '#fafbfc', borderRadius: '8px', border: '1px dashed var(--line)' }}>
                  <p className="muted" style={{ margin: 0, fontSize: '13px' }}>
                    No other active sessions. You are only signed in on this current browser.
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      {/* Hidden File Input for Avatar Selection */}
      <input
        ref={avatarInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/jpg"
        style={{ display: 'none' }}
        onChange={handleAvatarSelect}
      />

      {/* Profile Picture Management Modal */}
      {isPhotoModalOpen && (
        <div
          className="modal-backdrop"
          onClick={() => !isSubmittingProfile && setIsPhotoModalOpen(false)}
        >
          <div
            className="modal-card"
            style={{ maxWidth: '420px', textAlign: 'center' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header" style={{ marginBottom: '16px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 700, fontSize: '16px', color: 'var(--ink-900)' }}>
                <Camera size={18} color="var(--brand-700)" /> Profile Photo
              </div>
              <button
                type="button"
                className="modal-close"
                onClick={() => !isSubmittingProfile && setIsPhotoModalOpen(false)}
                aria-label="Close"
              >
                <X size={18} />
              </button>
            </div>

            {/* Centered Large Avatar preview */}
            <div
              style={{
                width: '124px',
                height: '124px',
                borderRadius: '50%',
                background: 'linear-gradient(135deg, var(--brand-700), var(--brand-500))',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: '42px',
                color: '#fff',
                fontWeight: 800,
                overflow: 'hidden',
                margin: '4px auto 14px',
                border: '4px solid #fff',
                boxShadow: '0 4px 16px rgba(0,0,0,0.12)',
              }}
            >
              {avatarPreview ? (
                <img
                  src={avatarPreview}
                  alt="Profile Avatar"
                  style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                />
              ) : (
                currentUser.fullName
                  .split(' ')
                  .map((n) => n[0])
                  .slice(0, 2)
                  .join('')
              )}
            </div>

            <h3 style={{ margin: '0 0 4px', fontSize: '18px', fontWeight: 700, color: 'var(--ink-900)' }}>
              {currentUser.fullName}
            </h3>
            <div className="muted" style={{ fontSize: '12.5px', marginBottom: '14px' }}>
              <span>{currentUser.employeeIdNumber || 'G10222026JMR'}</span>
              <span style={{ margin: '0 6px' }}>•</span>
              <span>{roleInfo.label}</span>
            </div>

            <p className="muted" style={{ fontSize: '12.5px', lineHeight: 1.45, margin: '0 0 20px', padding: '0 8px' }}>
              Personalize your institutional account with a professional portrait. Photos are visible across attendance logs, approvals, and reports.
            </p>

            {/* Action Buttons */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <button
                type="button"
                className="btn btn-primary"
                disabled={isSubmittingProfile}
                onClick={() => avatarInputRef.current?.click()}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px',
                  padding: '10px 16px',
                  fontWeight: 600,
                  fontSize: '13.5px',
                  cursor: 'pointer',
                  width: '100%',
                }}
              >
                <Camera size={16} />
                {avatarPreview ? 'Change Photo' : 'Upload Photo'}
              </button>

              {avatarPreview && (
                <button
                  type="button"
                  className="btn"
                  disabled={isSubmittingProfile}
                  onClick={handleRemovePhoto}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '8px',
                    padding: '10px 16px',
                    fontWeight: 600,
                    fontSize: '13.5px',
                    cursor: 'pointer',
                    color: 'var(--red-600)',
                    borderColor: 'var(--red-200)',
                    width: '100%',
                  }}
                >
                  <Trash2 size={16} />
                  Remove Photo
                </button>
              )}

              <button
                type="button"
                className="btn"
                disabled={isSubmittingProfile}
                onClick={() => setIsPhotoModalOpen(false)}
                style={{
                  padding: '8px 16px',
                  fontSize: '13px',
                  cursor: 'pointer',
                  width: '100%',
                  marginTop: '4px',
                }}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Interactive Avatar Crop Modal */}
      <AvatarCropModal
        isOpen={cropModalOpen}
        imageSrc={rawImageSrc}
        onClose={() => {
          setCropModalOpen(false);
          setRawImageSrc(null);
        }}
        onCropComplete={handleCropComplete}
      />

      {/* Session Revocation Confirmation Modal */}
      <ConfirmModal
        isOpen={Boolean(revokeTarget)}
        title={revokeTarget === 'ALL' ? 'Sign Out All Other Devices?' : 'Revoke Device Session?'}
        message={
          revokeTarget === 'ALL'
            ? 'Are you sure you want to terminate all other active web sessions? Anyone using those devices will be immediately signed out. You will remain logged in on this computer.'
            : `Are you sure you want to sign out "${revokeTarget?.device}"? This device session will be terminated immediately.`
        }
        confirmText={revokeTarget === 'ALL' ? 'Sign Out All Devices' : 'Revoke Session'}
        cancelText="Cancel"
        variant="danger"
        icon={LogOut}
        isLoading={isRevoking}
        onConfirm={handleConfirmRevoke}
        onClose={() => !isRevoking && setRevokeTarget(null)}
      />
    </div>
  );
}
