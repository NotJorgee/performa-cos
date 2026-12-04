import React, { useState, useEffect, useCallback, useRef } from 'react';
import './styles/style.css';
import {
  AppLayout,
  Login,
  TokenizedSignUp,
  ForgotPassword,
  VerifyOtp,
  ResetNewPassword,
  ProfileSettings,
  CampusGeofence,
  CosMobileRequiredCover,
  LoadingBuffer,
  // COS Employee GUI Modules (SRS Section 8.1)
  EmployeeDashboard,
  DailyReporting,
  MonthlyReport,
  ContractStatus,
  PeerEvaluations,
  EmployeeAttendance,
  AttendanceLogs,
  // Department Head GUI Modules (SRS Section 8.1)
  DeptHeadDashboard,
  IntentReview,
  DepartmentAttendance,
  // HR Personnel GUI Modules (SRS Section 8.1)
  HRDashboard,
  ExecutiveAnalytics,
  EvaluationManagement,
  EvaluationSettings,
  CampusAttendance,
  HREvaluationsProxy,
  UserManagement,
  ReportGenerator,
  AuditTrail,
  BackupData,
  NotificationHistory,
} from './components';
import { getInitialNotifications } from './utils/notificationsData';
import { api } from './services/api';
import { getDepartmentName } from './utils/departments';
import { clearAllPerformaCache } from './utils/swrCache';

// Helper to parse active route from URL hash
const parseHashView = () => {
  if (typeof window === 'undefined') return 'dashboard';
  const raw = window.location.hash.replace(/^#\/?/, '').trim();
  const clean = raw.split('?')[0];
  if (!clean || ['login', 'signup', 'forgot', 'otp', 'reset_pw'].includes(clean)) {
    return 'dashboard';
  }
  return clean;
};

// Helper to extract invitation token from URL search query or hash query (?token=... or ?invite=...)
const getInviteTokenFromUrl = () => {
  if (typeof window === 'undefined') return '';
  const searchParams = new URLSearchParams(window.location.search);
  const tokenFromSearch = searchParams.get('token') || searchParams.get('invite');
  if (tokenFromSearch) return tokenFromSearch.trim();

  const hashQuery = window.location.hash.split('?')[1] || '';
  if (hashQuery) {
    const hashParams = new URLSearchParams(hashQuery);
    const tokenFromHash = hashParams.get('token') || hashParams.get('invite');
    if (tokenFromHash) return tokenFromHash.trim();
  }
  return '';
};

const COS_WEB_BYPASS_KEY = 'performa_cos_web_bypass';

// Apple mobile browsers (iOS / iPadOS including desktop-mode Safari) remember web access persistently;
// Android & desktop browsers remember it only for the active browser session.
const isAppleMobileDevice = () => {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && (navigator.maxTouchPoints || 0) > 1);
};

const readCosWebBypass = () => {
  if (typeof window === 'undefined') return false;
  try {
    if (isAppleMobileDevice()) {
      return localStorage.getItem(COS_WEB_BYPASS_KEY) === '1';
    }
    return sessionStorage.getItem(COS_WEB_BYPASS_KEY) === '1';
  } catch {
    return false;
  }
};

export default function App() {
  const initialInviteToken = getInviteTokenFromUrl();
  const hasInviteLink = Boolean(initialInviteToken);

  // Initialize auth state from existing localStorage token/user if present.
  // Note: Opening an invitation link does not wipe localStorage globally so that
  // administrative tabs issuing invites in the same browser remain safely authenticated.
  const storedUser = api.auth.getCurrentUser();
  const hasToken = Boolean(localStorage.getItem('performa_token'));

  const [isAuthenticated, setIsAuthenticated] = useState(Boolean(hasToken && storedUser));
  const [allowCosWeb, setAllowCosWeb] = useState(() => readCosWebBypass());
  const lastForegroundPingAtRef = useRef(0);
  const [currentUser, setCurrentUser] = useState(() => {
    if (storedUser) {
      return {
        ...storedUser,
        id: storedUser.id,
        fullName: storedUser.fullName || 'User',
        role: storedUser.role || storedUser.roleLabel || 'COS Employee',
        department: getDepartmentName(storedUser.department, 'Unassigned'),
        departmentId:
          storedUser.departmentId ||
          storedUser.department_id ||
          (typeof storedUser.department === 'object' ? storedUser.department?.id : null),
        department_id:
          storedUser.department_id ||
          storedUser.departmentId ||
          (typeof storedUser.department === 'object' ? storedUser.department?.id : null),
        secondaryDepartments: storedUser.secondaryDepartments || storedUser.secondary_departments || [],
        overseeingDepartments: storedUser.overseeingDepartments || storedUser.overseeing_departments || [],
        secondary_departments: storedUser.secondary_departments || storedUser.secondaryDepartments || [],
        overseeing_departments: storedUser.overseeing_departments || storedUser.overseeingDepartments || [],
        secondaryDepartmentIds: storedUser.secondaryDepartmentIds || storedUser.secondary_department_ids || [],
        overseeingDepartmentIds: storedUser.overseeingDepartmentIds || storedUser.overseeing_department_ids || [],
        initials: (storedUser.fullName || 'U')
          .replace(/^(Dr\.|Engr\.|Prof\.)\s*/i, '')
          .split(' ')
          .map((n) => n[0])
          .filter(Boolean)
          .slice(0, 2)
          .join(''),
        employeeIdNumber: storedUser.employeeIdNumber || '',
        jobTitle: storedUser.jobTitle || storedUser.role,
        avatarUrl: storedUser.avatarUrl || null,
        dateAppointed: storedUser.dateAppointed || null,
        contractStartDate: storedUser.contractStartDate || null,
        contractEndDate: storedUser.contractEndDate || null,
        contactNumber: storedUser.contactNumber || '',
        alternateEmail: storedUser.alternateEmail || '',
        emergencyContact: storedUser.emergencyContact || '',
        officeLocation: storedUser.officeLocation || '',
      };
    }
    return {
      fullName: 'Jorge Mikhael Gubantes',
      role: 'HR Personnel',
      department: 'HRMDO Office',
      initials: 'JG',
      employeeIdNumber: 'G11032026JMR',
      jobTitle: 'System Administrator',
      avatarUrl: null,
    };
  });

  // Check for invitation token in URL query parameter (?token=... or ?invite=...)
  const [inviteToken, setInviteToken] = useState(initialInviteToken);

  const [authView, setAuthView] = useState(() => {
    if (hasInviteLink) {
      return 'signup';
    }
    return 'login';
  }); // 'login' | 'signup' | 'forgot' | 'otp' | 'reset_pw'

  // Explicit ?token= / ?invite= onboarding links must open signup even if a previous session exists in localStorage
  const isInviteSignup = Boolean(inviteToken);

  const [currentView, setCurrentView] = useState(() => parseHashView());
  const [routeQuery, setRouteQuery] = useState(() =>
    typeof window !== 'undefined' ? (window.location.hash.split('?')[1] || '') : ''
  );
  const [isModuleTransitioning, setIsModuleTransitioning] = useState(false);
  const hasMountedRef = useRef(false);

  // Centralized navigation handler syncing React state with browser history & URL hash
  const navigateTo = useCallback((viewPath, replace = false) => {
    const rawTarget = viewPath || 'dashboard';
    const [cleanTarget, queryPart = ''] = rawTarget.split('?');
    setCurrentView((prev) => (prev !== cleanTarget ? cleanTarget : prev));
    setRouteQuery(queryPart);

    if (typeof window !== 'undefined') {
      const targetHash = `#/${rawTarget}`;
      if (window.location.hash !== targetHash) {
        if (replace) {
          window.history.replaceState(null, '', targetHash);
        } else {
          window.history.pushState(null, '', targetHash);
        }
      }
    }
  }, []);

  // Universal Module Transition Buffer: smoothly triggers on module changes
  useEffect(() => {
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    }

    if (!hasMountedRef.current) {
      hasMountedRef.current = true;
      return;
    }

    setIsModuleTransitioning(true);
    const timer = setTimeout(() => {
      setIsModuleTransitioning(false);
    }, 220);

    return () => {
      clearTimeout(timer);
    };
  }, [currentView]);

  // Silently sync fresh user profile and department assignments from live database on load
  useEffect(() => {
    if (isAuthenticated && hasToken && api?.auth?.getMe) {
      api.auth.getMe().then((freshUser) => {
        if (freshUser && freshUser.id) {
          localStorage.setItem('performa_user', JSON.stringify(freshUser));
          setCurrentUser((prev) => ({
            ...prev,
            ...freshUser,
            department: getDepartmentName(freshUser.department, prev?.department || 'Unassigned'),
            departmentId:
              freshUser.departmentId ||
              freshUser.department_id ||
              (typeof freshUser.department === 'object' ? freshUser.department?.id : prev?.departmentId),
            department_id:
              freshUser.department_id ||
              freshUser.departmentId ||
              (typeof freshUser.department === 'object' ? freshUser.department?.id : prev?.department_id),
            secondaryDepartments: freshUser.secondaryDepartments || freshUser.secondary_departments || [],
            overseeingDepartments: freshUser.overseeingDepartments || freshUser.overseeing_departments || [],
            secondary_departments: freshUser.secondary_departments || freshUser.secondaryDepartments || [],
            overseeing_departments: freshUser.overseeing_departments || freshUser.overseeingDepartments || [],
            secondaryDepartmentIds: freshUser.secondaryDepartmentIds || freshUser.secondary_department_ids || [],
            overseeingDepartmentIds: freshUser.overseeingDepartmentIds || freshUser.overseeing_department_ids || [],
          }));
        }
      }).catch((err) => {
        console.warn('Notice syncing fresh profile in App:', err);
      });
    }
  }, [isAuthenticated, hasToken]);

  // Browser Back (←) and Forward (→) history synchronization
  useEffect(() => {
    if (!isAuthenticated) return;

    const handleHashSync = () => {
      const activeHash = window.location.hash.replace(/^#\/?/, '').trim().split('?')[0];
      const hasTokenInUrl = Boolean(getInviteTokenFromUrl());
      if (hasTokenInUrl) {
        // Do not force dashboard if an invitation token is present
        return;
      }
      if (['login', 'signup', 'forgot', 'otp', 'reset_pw'].includes(activeHash)) {
        // Prevent reverting to unauthenticated auth views once logged in
        window.history.replaceState(null, '', '#/dashboard');
        setCurrentView('dashboard');
        return;
      }
      const targetView = parseHashView();
      const queryPart = window.location.hash.split('?')[1] || '';
      setCurrentView((prev) => (prev !== targetView ? targetView : prev));
      setRouteQuery(queryPart);
    };

    window.addEventListener('hashchange', handleHashSync);
    window.addEventListener('popstate', handleHashSync);

    // Ensure valid URL hash on initial authenticated mount
    if (typeof window !== 'undefined') {
      const activeHash = window.location.hash.replace(/^#\/?/, '').trim().split('?')[0];
      if (!activeHash || ['login', 'signup', 'forgot', 'otp', 'reset_pw'].includes(activeHash)) {
        window.history.replaceState(null, '', `#/${currentView}`);
      }
    }

    return () => {
      window.removeEventListener('hashchange', handleHashSync);
      window.removeEventListener('popstate', handleHashSync);
    };
  }, [isAuthenticated, currentView]);

  // Dynamic URL token detector: catches invitation links opened while the app session is running
  useEffect(() => {
    const handleUrlTokenCheck = () => {
      const token = getInviteTokenFromUrl();
      if (token && token !== inviteToken) {
        setInviteToken(token);
        setAuthView('signup');
      }
    };

    window.addEventListener('popstate', handleUrlTokenCheck);
    window.addEventListener('hashchange', handleUrlTokenCheck);
    return () => {
      window.removeEventListener('popstate', handleUrlTokenCheck);
      window.removeEventListener('hashchange', handleUrlTokenCheck);
    };
  }, [inviteToken]);

  // Password recovery flow states
  const [recoveryEmail, setRecoveryEmail] = useState('');
  const [recoveryResetToken, setRecoveryResetToken] = useState('');
  const [recoveryError, setRecoveryError] = useState(null);
  const [recoveryStatusMsg, setRecoveryStatusMsg] = useState(null);

  // Dynamic role-aware notifications
  const [notifications, setNotifications] = useState(() =>
    getInitialNotifications(currentUser.role)
  );

  // Live in-app notifications from API (initial load + 30s background cycle + window focus)
  const refreshNotifications = useCallback(async () => {
    if (!currentUser || !currentUser.id) return;
    try {
      const data = await api.notifications.list();
      if (Array.isArray(data)) {
        setNotifications(data);
      }
    } catch (err) {
      console.warn('Notification sync notice:', err.message);
    }
  }, [currentUser?.id, currentUser?.role]);

  useEffect(() => {
    if (!isAuthenticated || isInviteSignup || !currentUser || !currentUser.id) return;
    refreshNotifications();

    const intervalId = setInterval(refreshNotifications, 30000);

    const onFocus = () => refreshNotifications();
    window.addEventListener('focus', onFocus);

    return () => {
      clearInterval(intervalId);
      window.removeEventListener('focus', onFocus);
    };
  }, [isAuthenticated, isInviteSignup, currentUser?.id, currentUser?.role, refreshNotifications]);

  // Visible-tab 15-minute foreground presence keep-alive for COS web users (iOS / desktop).
  // Placed before unauthenticated early returns so hook order stays invariant across login/logout.
  useEffect(() => {
    if (!isAuthenticated || isInviteSignup || currentUser?.role !== 'COS Employee' || !allowCosWeb) return;
    if (typeof navigator === 'undefined' || !navigator.geolocation) return;

    const PING_INTERVAL_MS = 15 * 60 * 1000;
    let cancelled = false;

    const runForegroundPing = async () => {
      if (cancelled || document.visibilityState !== 'visible') return;
      const nowMs = Date.now();
      if (nowMs - lastForegroundPingAtRef.current < PING_INTERVAL_MS - 30000) return;

      try {
        const today = await api.attendance.getTodayStatus();
        if (cancelled || today?.is_contract_active === false || !today?.monitoring_window?.is_active) {
          return;
        }
        navigator.geolocation.getCurrentPosition(
          async (pos) => {
            if (cancelled) return;
            try {
              lastForegroundPingAtRef.current = Date.now();
              await api.attendance.presencePing({
                latitude: pos.coords.latitude,
                longitude: pos.coords.longitude,
                accuracy: pos.coords.accuracy,
                source: 'auto',
              });
              window.dispatchEvent(new Event('performa:presence-updated'));
            } catch {}
          },
          () => {},
          { enableHighAccuracy: false, timeout: 8000, maximumAge: 60000 }
        );
      } catch {}
    };

    const timer = setInterval(runForegroundPing, PING_INTERVAL_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') runForegroundPing();
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      cancelled = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [isAuthenticated, isInviteSignup, currentUser?.role, allowCosWeb]);

  const handleContinueCosWeb = () => {
    try {
      if (isAppleMobileDevice()) {
        localStorage.setItem(COS_WEB_BYPASS_KEY, '1');
      } else {
        sessionStorage.setItem(COS_WEB_BYPASS_KEY, '1');
      }
    } catch {}
    setAllowCosWeb(true);
    setCurrentView('dashboard');
    if (typeof window !== 'undefined') {
      window.history.replaceState(null, '', '#/dashboard');
    }
  };

  const handleMarkAsRead = async (id, readState = false) => {
    setNotifications((prev) =>
      prev.map((n) => (n.id === id ? { ...n, unread: readState } : n))
    );
    if (!readState) {
      try {
        await api.notifications.markAsRead(id);
      } catch (err) {
        console.error('Failed to mark notification read on API:', err);
      }
    }
  };

  const handleMarkAllAsRead = async () => {
    setNotifications((prev) => prev.map((n) => ({ ...n, unread: false })));
    try {
      await api.notifications.markAllAsRead();
    } catch (err) {
      console.error('Failed to mark all notifications read on API:', err);
    }
  };

  const handleDeleteNotification = async (id) => {
    setNotifications((prev) => prev.filter((n) => n.id !== id));
    try {
      await api.notifications.delete(id);
    } catch (err) {
      console.error('Failed to delete notification on API:', err);
    }
  };

  const handleLogin = (userAccount) => {
    if (userAccount) {
      const roleStr = userAccount.role || userAccount.roleLabel || 'COS Employee';
      setCurrentUser({
        ...userAccount,
        id: userAccount.id,
        fullName: userAccount.fullName,
        role: roleStr,
        department: getDepartmentName(userAccount.department, 'Unassigned'),
        departmentId:
          userAccount.departmentId ||
          userAccount.department_id ||
          (typeof userAccount.department === 'object' ? userAccount.department?.id : null),
        department_id:
          userAccount.department_id ||
          userAccount.departmentId ||
          (typeof userAccount.department === 'object' ? userAccount.department?.id : null),
        secondaryDepartments: userAccount.secondaryDepartments || userAccount.secondary_departments || [],
        overseeingDepartments: userAccount.overseeingDepartments || userAccount.overseeing_departments || [],
        secondary_departments: userAccount.secondary_departments || userAccount.secondaryDepartments || [],
        overseeing_departments: userAccount.overseeing_departments || userAccount.overseeingDepartments || [],
        secondaryDepartmentIds: userAccount.secondaryDepartmentIds || userAccount.secondary_department_ids || [],
        overseeingDepartmentIds: userAccount.overseeingDepartmentIds || userAccount.overseeing_department_ids || [],
        initials: userAccount.initials || 'U',
        employeeIdNumber: userAccount.employeeIdNumber,
        jobTitle:
          userAccount.jobTitle ||
          (roleStr === 'COS Employee'
            ? 'Admin Aide'
            : roleStr === 'Department Head'
            ? 'Department Head'
            : 'HRMO Officer'),
        avatarUrl: userAccount.avatarUrl || null,
        dateAppointed: userAccount.dateAppointed || null,
        contractStartDate: userAccount.contractStartDate || null,
        contractEndDate: userAccount.contractEndDate || null,
      });
      setNotifications(getInitialNotifications(roleStr));
    }
    setIsAuthenticated(true);
    const initialView = parseHashView();
    setCurrentView(initialView);
    // Replace login in browser history with authenticated dashboard/view (prevents Back to login)
    if (typeof window !== 'undefined') {
      window.history.replaceState(null, '', `#/${initialView}`);
    }
  };

  const handleLogout = async () => {
    try {
      await api.auth.logout();
    } catch {
      // Fallback
    }
    clearAllPerformaCache();
    try {
      sessionStorage.removeItem(COS_WEB_BYPASS_KEY);
    } catch {}
    setAllowCosWeb(readCosWebBypass());
    setIsAuthenticated(false);
    setAuthView('login');
    // Security Boundary: replace URL with login so Back button cannot reopen session
    if (typeof window !== 'undefined') {
      window.history.replaceState(null, '', '#/login');
    }
  };

  const handleForgotSubmit = async (email) => {
    setRecoveryError(null);
    try {
      await api.auth.forgotPassword(email);
      setRecoveryEmail(email);
      setRecoveryStatusMsg(`An OTP code was dispatched to ${email}. Check your inbox.`);
      setAuthView('otp');
    } catch (err) {
      setRecoveryError(err.message || 'Failed to dispatch OTP. Please verify email.');
    }
  };

  const handleVerifyOtp = async (otpCode) => {
    setRecoveryError(null);
    try {
      const res = await api.auth.verifyOtp(recoveryEmail, otpCode);
      setRecoveryResetToken(res.reset_token);
      setAuthView('reset_pw');
    } catch (err) {
      setRecoveryError(err.message || 'Invalid or expired OTP code.');
    }
  };

  const handleResetPassword = async ({ newPassword }) => {
    setRecoveryError(null);
    try {
      await api.auth.resetPassword(recoveryResetToken, newPassword);
      setAuthView('login');
    } catch (err) {
      setRecoveryError(err.message || 'Failed to reset password.');
    }
  };

  // 1. Tokenized Invitation Onboarding & Unauthenticated Flows (UC-08, UC-07)
  if (isInviteSignup || (!isAuthenticated && authView === 'signup')) {
    return (
      <TokenizedSignUp
        initialToken={inviteToken}
        onBackToLogin={() => {
          api.auth.logout();
          clearAllPerformaCache();
          setIsAuthenticated(false);
          setAuthView('login');
          setInviteToken('');
          if (typeof window !== 'undefined' && window.history?.replaceState) {
            window.history.replaceState({}, '', window.location.pathname + '#/login');
          }
        }}
        onLoginAsNewUser={(newUser) => {
          clearAllPerformaCache();
          setInviteToken('');
          setAuthView('login');
          if (typeof window !== 'undefined' && window.history?.replaceState) {
            window.history.replaceState({}, '', window.location.pathname + '#/dashboard');
          }
          handleLogin(newUser);
        }}
      />
    );
  }

  if (!isAuthenticated) {
    if (authView === 'login') {
      return (
        <Login
          onLogin={handleLogin}
          onForgotPassword={() => {
            setRecoveryError(null);
            setRecoveryStatusMsg(null);
            setAuthView('forgot');
          }}
        />
      );
    }
    if (authView === 'forgot') {
      return (
        <ForgotPassword
          statusMessage={recoveryStatusMsg}
          errorMessage={recoveryError}
          onSubmitEmail={handleForgotSubmit}
          onBackToLogin={() => setAuthView('login')}
        />
      );
    }
    if (authView === 'otp') {
      return (
        <VerifyOtp
          emailHint={recoveryEmail}
          errorMessage={recoveryError}
          onVerifyOtp={handleVerifyOtp}
          onResendOtp={() => handleForgotSubmit(recoveryEmail)}
          onBack={() => setAuthView('forgot')}
        />
      );
    }
    if (authView === 'reset_pw') {
      return (
        <ResetNewPassword
          errorMessage={recoveryError}
          onResetPassword={handleResetPassword}
        />
      );
    }
  }

  // 2. Authenticated System Shell (SRS Section 8.1)
  // Show Android APK cover for COS Employees unless they opted to continue on the website (iOS / Desktop)
  if (currentUser?.role === 'COS Employee' && !allowCosWeb) {
    return (
      <CosMobileRequiredCover
        currentUser={currentUser}
        onLogout={handleLogout}
        onContinueWeb={handleContinueCosWeb}
      />
    );
  }

  return (
    <AppLayout
      currentUser={currentUser}
      currentPath={currentView}
      notifications={notifications}
      onMarkAsRead={handleMarkAsRead}
      onMarkAllAsRead={handleMarkAllAsRead}
      onNavigate={(path) => navigateTo(path)}
      onLogout={handleLogout}
    >
      {isModuleTransitioning ? (
        <LoadingBuffer message="Loading..." />
      ) : (
        <div key={currentView} className="module-transition-enter">
          {/* ========================================================
              ROLE-SPECIFIC SCREEN ROUTING (SRS Section 8.1)
             ======================================================== */}

      {/* Universal Dashboard */}
      {currentView === 'dashboard' && currentUser.role === 'COS Employee' && (
        <EmployeeDashboard
          currentUser={currentUser}
          onNavigate={navigateTo}
          onUpdateCurrentUser={(updated) => {
            setCurrentUser((prev) => ({
              ...prev,
              ...updated,
              department: getDepartmentName(updated.department, prev.department),
              contactNumber: updated.contact_number || updated.contactNumber || prev.contactNumber,
              jobTitle: updated.job_title || updated.jobTitle || prev.jobTitle,
              emergencyContact: updated.emergency_contact || updated.emergencyContact || prev.emergencyContact,
              officeLocation: updated.office_location || updated.officeLocation || prev.officeLocation,
            }));
            if (api?.auth?.getMe) {
              api.auth.getMe().then((fresh) => {
                if (fresh) {
                  setCurrentUser((prev) => ({
                    ...prev,
                    ...fresh,
                    department: getDepartmentName(fresh.department, prev.department),
                  }));
                }
              }).catch(() => {});
            }
          }}
        />
      )}
      {currentView === 'dashboard' && currentUser.role === 'Department Head' && (
        <DeptHeadDashboard
          currentUser={currentUser}
          onNavigate={navigateTo}
          onUpdateCurrentUser={(updated) => {
            setCurrentUser((prev) => ({
              ...prev,
              ...updated,
              department: getDepartmentName(updated.department, prev.department),
              contactNumber: updated.contact_number || updated.contactNumber || prev.contactNumber,
              jobTitle: updated.job_title || updated.jobTitle || prev.jobTitle,
              emergencyContact: updated.emergency_contact || updated.emergencyContact || prev.emergencyContact,
              officeLocation: updated.office_location || updated.officeLocation || prev.officeLocation,
            }));
            if (api?.auth?.getMe) {
              api.auth.getMe().then((fresh) => {
                if (fresh) {
                  setCurrentUser((prev) => ({
                    ...prev,
                    ...fresh,
                    department: getDepartmentName(fresh.department, prev.department),
                  }));
                }
              }).catch(() => {});
            }
          }}
        />
      )}
      {currentView === 'dashboard' && currentUser.role === 'HR Personnel' && (
        <HRDashboard currentUser={currentUser} onNavigate={navigateTo} />
      )}

      {/* COS Employee Modules (SRS Section 8.1) */}
      {currentUser.role === 'COS Employee' && (
        <>
          {currentView === 'daily_report' && (
            <DailyReporting
              currentUser={currentUser}
              onNavigate={navigateTo}
              onBack={() => navigateTo('dashboard')}
            />
          )}
          {currentView === 'monthly_report' && (
            <MonthlyReport
              employeeId={currentUser.id}
              employeeName={currentUser.fullName}
              department={currentUser.department}
              onNavigate={navigateTo}
              onBack={() => navigateTo('dashboard')}
              backLabel="Back to Dashboard"
            />
          )}
          {currentView === 'contract_status' && (
            <ContractStatus
              currentUser={currentUser}
              onNavigate={navigateTo}
              onBack={() => navigateTo('dashboard')}
            />
          )}
          {currentView === 'peer_evaluations' && (
            <PeerEvaluations
              departmentName={currentUser.department}
              onNavigate={navigateTo}
              onBack={() => navigateTo('dashboard')}
            />
          )}
          {(currentView === 'employee_attendance' ||
            currentView === 'my_attendance' ||
            currentView === 'leave_filing' ||
            currentView === 'my_leaves') && (
            <EmployeeAttendance
              currentUser={currentUser}
              onBack={() => navigateTo('dashboard')}
              onNavigate={navigateTo}
              initialTab={
                currentView === 'leave_filing' ||
                currentView === 'my_leaves' ||
                currentView === 'my_attendance'
                  ? 'leaves'
                  : 'dtr'
              }
            />
          )}
          {currentView === 'attendance_logs' && (
            <AttendanceLogs
              currentUser={currentUser}
              onBack={() => navigateTo('employee_attendance')}
              onNavigate={navigateTo}
              backLabel="Back to Campus Presence"
            />
          )}
        </>
      )}

      {/* Department Head Modules (SRS Section 8.1) */}
      {currentUser.role === 'Department Head' && (
        <>
          {(currentView === 'pending_evaluations' || currentView === 'intent_review') && (
            <IntentReview
              currentUser={currentUser}
              departmentName={currentUser.department}
              overseeingDepartments={currentUser.overseeingDepartments || currentUser.overseeing_departments}
              onBack={() => navigateTo('dashboard')}
              onNavigate={navigateTo}
            />
          )}
          {(currentView === 'department_attendance' ||
            currentView === 'department_leaves' ||
            currentView === 'subordinate_leaves') && (
            <DepartmentAttendance
              currentUser={currentUser}
              onBack={() => navigateTo('dashboard')}
              initialTab={
                currentView === 'department_leaves' || currentView === 'subordinate_leaves'
                  ? 'leaves'
                  : 'radar'
              }
            />
          )}
          {(currentView === 'employee_records' ||
            currentView === 'report_generator' ||
            currentView === 'department_records') && (
            <ReportGenerator
              restrictDepartment={currentUser.department}
              overseeingDepartments={currentUser.overseeingDepartments || currentUser.overseeing_departments}
              departmentName={currentUser.department}
              onNavigate={navigateTo}
              onBack={() => navigateTo('dashboard')}
            />
          )}
        </>
      )}

      {/* HR Personnel Modules (SRS Section 8.1) */}
      {currentUser.role === 'HR Personnel' && (
        <>
          {currentView === 'evaluation_management' && (
            <EvaluationManagement
              onNavigate={navigateTo}
              onBack={() => navigateTo('dashboard')}
            />
          )}
          {(currentView === 'evaluation_settings' ||
            currentView === 'evaluation_form_editor' ||
            currentView === 'contract_adjuster' ||
            currentView === 'contract_length') && (
            <EvaluationSettings
              currentUser={currentUser}
              initialTab={
                currentView === 'contract_adjuster' || currentView === 'contract_length'
                  ? 'contract_length'
                  : 'form_editor'
              }
              onNavigate={navigateTo}
              onBack={() => navigateTo('dashboard')}
            />
          )}
          {(currentView === 'campus_attendance' || currentView === 'campus_leaves') && (
            <CampusAttendance
              currentUser={currentUser}
              onBack={() => navigateTo('dashboard')}
              initialTab={currentView === 'campus_leaves' ? 'leaves' : 'overview'}
            />
          )}
          {currentView === 'hr_evaluations_proxy' && (
            <HREvaluationsProxy
              onNavigate={navigateTo}
              onBack={() => navigateTo('dashboard')}
            />
          )}
          {(currentView === 'user_management' ||
            currentView === 'employee_management' ||
            currentView === 'administrator_management' ||
            currentView === 'department_management') && (
            <UserManagement
              currentUser={currentUser}
              routeQuery={routeQuery}
              onClearRouteQuery={() => {
                setRouteQuery('');
                if (typeof window !== 'undefined') {
                  window.history.replaceState(null, '', `#/${currentView}`);
                }
              }}
              onNavigate={navigateTo}
              onBack={() => navigateTo('dashboard')}
            />
          )}
          {currentView === 'executive_analytics' && (
            <ExecutiveAnalytics
              onNavigate={navigateTo}
              onBack={() => navigateTo('dashboard')}
            />
          )}
          {(currentView === 'report_generator' || currentView === 'employee_records') && (
            <ReportGenerator
              onNavigate={navigateTo}
              onBack={() => navigateTo('dashboard')}
            />
          )}
          {currentView === 'audit_trail' && (
            <AuditTrail
              onNavigate={navigateTo}
              onBack={() => navigateTo('dashboard')}
            />
          )}
          {currentView === 'backup_data' && (
            <BackupData
              onNavigate={navigateTo}
              onBack={() => navigateTo('dashboard')}
            />
          )}
        </>
      )}

      {/* Institutional Campus Geofence Page (Universal for HR & Dept Heads) */}
      {currentView === 'campus_geofence' && (
        <CampusGeofence
          currentUser={currentUser}
          onBack={() => navigateTo('dashboard')}
        />
      )}

      {/* Universal Profile, Account Settings & Security (UC-11) */}
      {(currentView === 'profile_settings' ||
        currentView === 'view_profile' ||
        currentView === 'account_settings' ||
        currentView === 'change_password') && (
        <ProfileSettings
          currentUser={currentUser}
          initialTab={currentView}
          onBack={() => navigateTo('dashboard')}
          onUpdateProfile={(updated) => {
            setCurrentUser((prev) => ({
              ...prev,
              ...updated,
              department: getDepartmentName(updated.department, prev.department),
              avatarUrl: updated.avatarUrl !== undefined ? updated.avatarUrl : prev.avatarUrl,
            }));
          }}
        />
      )}

          {/* Universal Notification Center & History (UC-09, SRS Section 8.1) */}
          {(currentView === 'notifications' || currentView === 'notification_history') && (
            <NotificationHistory
              notifications={notifications}
              currentUser={currentUser}
              onMarkAsRead={handleMarkAsRead}
              onMarkAllAsRead={handleMarkAllAsRead}
              onDeleteNotification={handleDeleteNotification}
              onRefreshNotifications={refreshNotifications}
              onNavigate={navigateTo}
              onBack={() => navigateTo('dashboard')}
            />
          )}
        </div>
      )}
    </AppLayout>
  );
}
