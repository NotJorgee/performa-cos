// Centralized API client for PerformaCOS 3-Tier Architecture
// Communicates strictly with the FastAPI backend over HTTP

const getApiBaseUrl = () => {
  const envUrl = import.meta.env.VITE_API_URL;
  if (envUrl && envUrl.trim().length > 0) {
    const trimmed = envUrl.trim().replace(/\/+$/, '');
    return trimmed.endsWith('/api') ? trimmed : `${trimmed}/api`;
  }
  if (typeof window !== 'undefined' && window.location.hostname.includes('onrender.com')) {
    return 'https://performacos-api.onrender.com/api';
  }
  return '/api';
};

const API_BASE_URL = getApiBaseUrl();

async function request(endpoint, options = {}) {
  const token = localStorage.getItem('performa_token');
  const isFormData = options.body instanceof FormData;

  const headers = {
    ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...options.headers,
  };

  const config = {
    ...options,
    headers,
  };

  const response = await fetch(`${API_BASE_URL}${endpoint}`, config);

  if (!response.ok) {
    let errorDetail = 'An unexpected server error occurred.';
    try {
      const errJson = await response.json();
      if (typeof errJson.detail === 'string') {
        errorDetail = errJson.detail;
      } else if (Array.isArray(errJson.detail)) {
        errorDetail = errJson.detail
          .map((d) => (typeof d === 'string' ? d : d.msg || JSON.stringify(d)))
          .join(', ');
      } else if (errJson.detail && typeof errJson.detail === 'object') {
        errorDetail = errJson.detail.message || errJson.detail.msg || JSON.stringify(errJson.detail);
      } else if (errJson.message) {
        errorDetail = errJson.message;
      }
    } catch (e) {
      errorDetail = response.statusText || errorDetail;
    }
    throw new Error(errorDetail);
  }

  return response.json();
}

export const api = {
  // System Health
  checkHealth: () => request('/health'),

  // Auth Endpoints
  auth: {
    login: async (email, password) => {
      const res = await request('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      if (res.access_token) {
        localStorage.setItem('performa_token', res.access_token);
        localStorage.setItem('performa_user', JSON.stringify(res.user));
      }
      return res;
    },
    register: async (payload) => {
      const res = await request('/auth/register', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (res.access_token) {
        localStorage.setItem('performa_token', res.access_token);
        localStorage.setItem('performa_user', JSON.stringify(res.user));
      }
      return res;
    },
    getMe: () => request('/auth/me'),
    forgotPassword: (email) =>
      request('/auth/forgot-password', {
        method: 'POST',
        body: JSON.stringify({ email }),
      }),
    verifyOtp: (email, otp_code) =>
      request('/auth/verify-otp', {
        method: 'POST',
        body: JSON.stringify({ email, otp_code }),
      }),
    resetPassword: (reset_token, new_password) =>
      request('/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({ reset_token, new_password }),
      }),
    logout: async () => {
      try {
        await request('/auth/logout', { method: 'POST' });
      } catch (err) {
        // Silent fallback in case of offline state or expired token
      } finally {
        localStorage.removeItem('performa_token');
        localStorage.removeItem('performa_user');
      }
    },
    getCurrentUser: () => {
      try {
        return JSON.parse(localStorage.getItem('performa_user'));
      } catch (e) {
        return null;
      }
    },
  },

  // Department Management (UC-10, FR-23)
  departments: {
    list: () => request('/departments'),
    create: (data) =>
      request('/departments', {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    update: (deptId, data) =>
      request(`/departments/${deptId}`, {
        method: 'PATCH',
        body: JSON.stringify(data),
      }),
    delete: (deptId) =>
      request(`/departments/${deptId}`, {
        method: 'DELETE',
      }),
  },

  // Users & Personnel (UC-07)
  users: {
    list: (params = {}) => {
      const query = new URLSearchParams();
      if (params.role) query.append('role', params.role);
      if (params.department_id) query.append('department_id', params.department_id);
      if (params.is_active !== undefined && params.is_active !== null && params.is_active !== '') {
        query.append('is_active', params.is_active);
      }
      if (params.is_archived !== undefined && params.is_archived !== null && params.is_archived !== '') {
        query.append('is_archived', params.is_archived);
      }
      if (params.search) query.append('search', params.search);
      const qs = query.toString();
      return request(`/users${qs ? `?${qs}` : ''}`);
    },
    get: (userId) => request(`/users/${userId}`),
    create: (data) =>
      request('/users', {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    updateContact: (userId, data) =>
      request(`/users/${userId}`, {
        method: 'PATCH',
        body: JSON.stringify(data),
      }),
    adminUpdate: (userId, data) =>
      request(`/users/${userId}/admin-update`, {
        method: 'PATCH',
        body: JSON.stringify(data),
      }),
    transferDepartment: (userId, departmentId) =>
      request(`/users/${userId}/department`, {
        method: 'PATCH',
        body: JSON.stringify({ department_id: departmentId }),
      }),
    getDepartmentAssignments: (userId) => request(`/users/${userId}/department-assignments`),
    updateDepartmentAssignments: (userId, data) =>
      request(`/users/${userId}/department-assignments`, {
        method: 'PUT',
        body: JSON.stringify(data),
      }),
    archive: (userId) =>
      request(`/users/${userId}/archive`, {
        method: 'PATCH',
      }),
    restore: (userId) =>
      request(`/users/${userId}/restore`, {
        method: 'PATCH',
      }),
    changePassword: (userId, current_password, new_password) => {
      const endpoint = userId && userId !== 'me' ? `/users/${userId}/password` : '/users/me/password';
      return request(endpoint, {
        method: 'PATCH',
        body: JSON.stringify({ current_password, new_password }),
      });
    },
  },

  // Invitation Management
  invitations: {
    create: (data) =>
      request('/invitations', {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    list: () => request('/invitations'),
    revoke: (id) =>
      request(`/invitations/${id}`, {
        method: 'DELETE',
      }),
    validate: (token) => request(`/invitations/validate?token=${encodeURIComponent(token)}`),
  },

  // Daily Accomplishment Reports (DAR) & Geofencing (UC-13, FR-29, FR-30)
  dar: {
    list: (userId = null, month = null, year = null) => {
      const query = new URLSearchParams();
      if (userId) query.append('user_id', userId);
      if (month) query.append('month', month);
      if (year) query.append('year', year);
      const qs = query.toString();
      return request(`/dar${qs ? `?${qs}` : ''}`);
    },
    monthly: (userId = null, monthName = null, year = null, cutoff = null) => {
      const query = new URLSearchParams();
      if (userId) query.append('user_id', userId);
      if (monthName) query.append('month_name', monthName);
      if (year) query.append('year', year);
      if (cutoff && cutoff !== 'all') query.append('cutoff', cutoff);
      const qs = query.toString();
      return request(`/dar/monthly${qs ? `?${qs}` : ''}`);
    },
    submit: (data) =>
      request('/dar', {
        method: 'POST',
        body: JSON.stringify(data),
      }),
  },

  // File Uploads (Supabase Storage via FastAPI)
  uploads: {
    uploadDarPhoto: async (file) => {
      const formData = new FormData();
      formData.append('file', file);
      return request('/uploads/dar-photo', {
        method: 'POST',
        body: formData,
      });
    },
    uploadAvatar: async (file) => {
      const formData = new FormData();
      formData.append('file', file);
      return request('/uploads/avatar', {
        method: 'POST',
        body: formData,
      });
    },
    uploadLoi: async (file) => {
      const formData = new FormData();
      formData.append('file', file);
      return request('/uploads/loi', {
        method: 'POST',
        body: formData,
      });
    },
    uploadFastTrack: async (file) => {
      const formData = new FormData();
      formData.append('file', file);
      return request('/uploads/fast-track', {
        method: 'POST',
        body: formData,
      });
    },
  },

  // Multi-Level Evaluation (50/20/30) (UC-01, UC-04, UC-05, UC-06)
  evaluations: {
    list: () => request('/evaluations'),
    start: (empId) =>
      request(`/evaluations/employee/${empId}/start`, {
        method: 'POST',
      }),
    submitScore: (evalId, scoreData) =>
      request(`/evaluations/${evalId}/score`, {
        method: 'POST',
        body: JSON.stringify(scoreData),
      }),
    submitEmployeeScore: (empId, scoreData) =>
      request(`/evaluations/employee/${empId}/score`, {
        method: 'POST',
        body: JSON.stringify(scoreData),
      }),
    fastTrackReject: (evalId, rejectionData) =>
      request(`/evaluations/${evalId}/fast-track-reject`, {
        method: 'POST',
        body: JSON.stringify(rejectionData),
      }),
  },

  // Evaluation Rubric Templates (Phase 5)
  evaluationTemplates: {
    getActive: () => request('/evaluation-templates/active'),
    publish: (data) =>
      request('/evaluation-templates', {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    resetToDefault: () =>
      request('/evaluation-templates/reset', {
        method: 'POST',
      }),
  },

  // Contract Renewals & LOI (UC-02)
  renewals: {
    list: () => request('/renewals'),
    submit: (data) =>
      request('/renewals', {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    endorse: (id, data) =>
      request(`/renewals/${id}/endorse`, {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    mediate: (id, data) =>
      request(`/renewals/${id}/mediate`, {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    finalizeContract: (id, data) =>
      request(`/renewals/${id}/finalize-contract`, {
        method: 'POST',
        body: JSON.stringify(data),
      }),
  },

  // Automated Deadline Scheduler (Phase 5)
  scheduler: {
    checkDeadlines: () =>
      request('/scheduler/check-deadlines', {
        method: 'POST',
      }),
  },

  // Audit Logs & Security Trail (Phase 4)
  audit: {
    list: (params = {}) => {
      const query = new URLSearchParams();
      if (params.page) query.append('page', params.page);
      if (params.limit) query.append('limit', params.limit);
      if (params.action) query.append('action', params.action);
      if (params.role) query.append('role', params.role);
      if (params.search) query.append('search', params.search);
      if (params.start_date) query.append('start_date', params.start_date);
      if (params.end_date) query.append('end_date', params.end_date);
      const qs = query.toString();
      return request(`/audit-logs${qs ? `?${qs}` : ''}`);
    },
  },

  // Dashboard Analytics (Phase 4)
  analytics: {
    getHRDashboard: () => request('/analytics/hr-dashboard'),
    getDeptHeadDashboard: (departmentId = null) =>
      request(`/analytics/depthead-dashboard${departmentId ? `?department_id=${departmentId}` : ''}`),
    getEmployeeDashboard: () => request('/analytics/employee-dashboard'),
    getExecutiveAnalytics: (year = '2026') => request(`/analytics/executive?year=${year}`),
    getEmployeeAiSummary: (empId) => request(`/analytics/employee/${empId}/ai-summary`),
    synthesizeEmployeeAi: (empId) =>
      request(`/analytics/employee/${empId}/synthesize-ai`, {
        method: 'POST',
      }),
    generateCriterionComments: (empId, payload = {}) =>
      request(`/analytics/employee/${empId}/criterion-comments`, {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
  },

  // In-App Notifications (Phase 4)
  notifications: {
    list: (unreadOnly = false) =>
      request(`/notifications${unreadOnly ? '?unread_only=true' : ''}`),
    getPreferences: () => request('/notifications/preferences'),
    updatePreferences: (data) =>
      request('/notifications/preferences', {
        method: 'PATCH',
        body: JSON.stringify(data),
      }),
    markAsRead: (id) =>
      request(`/notifications/${id}/read`, {
        method: 'PATCH',
      }),
    markAllAsRead: () =>
      request('/notifications/read-all', {
        method: 'PATCH',
      }),
    delete: (id) =>
      request(`/notifications/${id}`, {
        method: 'DELETE',
      }),
  },

  // Concurrent User Sessions & Device Security (Phase 4)
  sessions: {
    list: () => request('/sessions'),
    revoke: (id) =>
      request(`/sessions/${id}`, {
        method: 'DELETE',
      }),
    revokeAllOthers: () =>
      request('/sessions/all/others', {
        method: 'DELETE',
      }),
  },

  // Multi-Campus Geofencing Engine & GIS Configuration
  geofences: {
    list: () => request('/geofences'),
    updateBatch: (campuses) =>
      request('/geofences/batch', {
        method: 'PUT',
        body: JSON.stringify(campuses),
      }),
    updateSingle: (campusId, data) =>
      request(`/geofences/${campusId}`, {
        method: 'PUT',
        body: JSON.stringify(data),
      }),
    delete: (campusId) =>
      request(`/geofences/${campusId}`, {
        method: 'DELETE',
      }),
    getVerifications: (campusId = null) => {
      const q = campusId ? `?campus_id=${encodeURIComponent(campusId)}` : '';
      return request(`/geofences/verifications${q}`);
    },
  },

  // Institutional Database Backup & Export Engine
  backup: {
    getStats: () => request('/backup/stats'),
    getHistory: () => request('/backup/history'),
    downloadCsv: async () => {
      const token = localStorage.getItem('performa_token');
      const res = await fetch(`${API_BASE_URL}/backup/export/csv`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error(`Backup export failed: ${res.statusText}`);
      const blob = await res.blob();
      const contentDisp = res.headers.get('content-disposition');
      let filename = 'evsu_performa_records_archive.csv';
      if (contentDisp && contentDisp.includes('filename=')) {
        const match = contentDisp.match(/filename="?([^"]+)"?/);
        if (match && match[1]) filename = match[1];
      }
      return { blob, filename };
    },
    downloadSql: async () => {
      const token = localStorage.getItem('performa_token');
      const res = await fetch(`${API_BASE_URL}/backup/export/sql`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error(`Database dump failed: ${res.statusText}`);
      const blob = await res.blob();
      const contentDisp = res.headers.get('content-disposition');
      let filename = 'evsu_performa_database_dump.sql';
      if (contentDisp && contentDisp.includes('filename=')) {
        const match = contentDisp.match(/filename="?([^"]+)"?/);
        if (match && match[1]) filename = match[1];
      }
      return { blob, filename };
    },
  },

  attendance: {
    getTodayStatus: () => request('/attendance/today'),
    presencePing: (data) => request('/attendance/presence-ping', { method: 'POST', body: JSON.stringify(data) }),
    afterHoursLog: (data) => request('/attendance/after-hours-log', { method: 'POST', body: JSON.stringify(data) }),
    timeIn: (data) => request('/attendance/time-in', { method: 'POST', body: JSON.stringify(data) }),
    timeOut: (data) => request('/attendance/time-out', { method: 'POST', body: JSON.stringify(data) }),
    getDepartmentRoster: (date = null, params = {}) => {
      const q = new URLSearchParams();
      if (date) q.append('date', date);
      if (typeof params === 'object') {
        if (params.department_id) q.append('department_id', params.department_id);
        if (params.department_name) q.append('department_name', params.department_name);
      } else if (typeof params === 'number') {
        q.append('department_id', params);
      }
      const qs = q.toString();
      return request(`/attendance/department-roster${qs ? `?${qs}` : ''}`);
    },
    getCampusOverview: (date = null) => request(`/attendance/campus-overview${date ? `?date=${date}` : ''}`),
    getEmployeeStats: (empId) => request(`/attendance/employee/${empId}/stats`),
    getPayrollPacket: (params = {}) => {
      const qs = new URLSearchParams(params).toString();
      return request(`/attendance/payroll-packet${qs ? `?${qs}` : ''}`);
    },
    getHolidays: (params = {}) => {
      const q = new URLSearchParams();
      if (params.year) q.append('year', params.year);
      if (params.month) q.append('month', params.month);
      if (params.date) q.append('date', params.date);
      const qs = q.toString();
      return request(`/attendance/holidays${qs ? `?${qs}` : ''}`);
    },
    getMakeupBalance: (params = {}) => {
      const q = new URLSearchParams();
      if (params.employee_id) q.append('employee_id', params.employee_id);
      if (params.month) q.append('month', params.month);
      if (params.year) q.append('year', params.year);
      const qs = q.toString();
      return request(`/attendance/makeup-balance${qs ? `?${qs}` : ''}`);
    },
    createHoliday: (data) => request('/attendance/holidays', { method: 'POST', body: JSON.stringify(data) }),
    deleteHoliday: (holidayId) => request(`/attendance/holidays/${holidayId}`, { method: 'DELETE' }),
  },

  leaves: {
    apply: (data) => request('/attendance/leaves/apply', { method: 'POST', body: JSON.stringify(data) }),
    getMyRequests: () => request('/attendance/leaves/my-requests'),
    getDepartmentQueue: (departmentId = null) =>
      request(`/attendance/leaves/department-queue${departmentId ? `?department_id=${departmentId}` : ''}`),
    review: (leaveId, data) => request(`/attendance/leaves/${leaveId}/review`, { method: 'PUT', body: JSON.stringify(data) }),
  },

  // AI Services & Predictive Text Autocomplete
  ai: {
    predictText: (payload, signal) =>
      request('/ai/predictive-text', {
        method: 'POST',
        body: JSON.stringify(payload),
        ...(signal ? { signal } : {}),
      }),
  },

  // Institutional System Settings & Contract Policy
  systemSettings: {
    getContractPolicy: () => request('/system-settings/contract-policy'),
    updateContractPolicy: (data) =>
      request('/system-settings/contract-policy', {
        method: 'POST',
        body: JSON.stringify(data),
      }),
  },
};

export default api;
