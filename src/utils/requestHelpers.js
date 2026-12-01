/**
 * Shared helpers for normalizing COS attendance/time/leave request statuses
 * and separating requests into Pending, In Progress, Upcoming, and Past buckets.
 */

export function getTodayPhtIso() {
  const phtMs = Date.now() + 8 * 60 * 60 * 1000;
  return new Date(phtMs).toISOString().slice(0, 10);
}

export function formatRequestStatus(status) {
  switch (status) {
    case 'APPROVED':
      return { label: 'Approved', badgeClass: 'badge-completed' };
    case 'REJECTED':
      return { label: 'Disapproved', badgeClass: 'badge-reject' };
    case 'CANCELLED':
      return { label: 'Cancelled', badgeClass: 'badge-inactive' };
    default:
      return { label: 'Pending Review', badgeClass: 'badge-pending' };
  }
}

export const REQUEST_BUCKET_ORDER = ['pending', 'in_progress', 'upcoming', 'past'];

export const REQUEST_BUCKET_META = {
  pending: {
    key: 'pending',
    label: 'Pending Review',
    sectionTitle: 'Pending Supervisory Review',
    emptyText: 'No pending requests awaiting supervisory review.',
    bg: '#fef3c7',
    text: '#b45309',
    border: '#fde68a',
  },
  in_progress: {
    key: 'in_progress',
    label: 'In Progress',
    sectionTitle: 'Currently In Progress',
    emptyText: 'No approved requests are currently in progress today.',
    bg: '#dcfce7',
    text: '#15803d',
    border: '#86efac',
  },
  upcoming: {
    key: 'upcoming',
    label: 'Upcoming',
    sectionTitle: 'Upcoming Approved Schedules',
    emptyText: 'No upcoming approved requests scheduled.',
    bg: '#e0e7ff',
    text: '#4338ca',
    border: '#c7d2fe',
  },
  past: {
    key: 'past',
    label: 'Past Records',
    sectionTitle: 'Past & Concluded Records',
    emptyText: 'No past or concluded request records found.',
    bg: '#f1f5f9',
    text: '#475569',
    border: '#cbd5e1',
  },
};

export function classifyRequestBucket(req, todayIso = getTodayPhtIso()) {
  const start = String(req?.start_date || '').slice(0, 10);
  const end = String(req?.end_date || start || '').slice(0, 10);
  const status = req?.status;

  if (status === 'APPROVED') {
    if (start && end && start <= todayIso && todayIso <= end) return 'in_progress';
    if (start && start > todayIso) return 'upcoming';
    return 'past';
  }
  if (status === 'PENDING_DEPT_HEAD') {
    if (!end || end >= todayIso) return 'pending';
    return 'past';
  }
  return 'past';
}

export function partitionRequestsByTimeline(items = [], todayIso = getTodayPhtIso()) {
  const grouped = {
    pending: [],
    in_progress: [],
    upcoming: [],
    past: [],
  };

  (items || []).forEach((item) => {
    const bucket = classifyRequestBucket(item, todayIso);
    grouped[bucket].push({ ...item, _timelineBucket: bucket });
  });

  grouped.pending.sort((a, b) => String(a.start_date || '').localeCompare(String(b.start_date || '')));
  grouped.in_progress.sort((a, b) => String(a.start_date || '').localeCompare(String(b.start_date || '')));
  grouped.upcoming.sort((a, b) => String(a.start_date || '').localeCompare(String(b.start_date || '')));
  grouped.past.sort(
    (a, b) =>
      String(b.end_date || b.start_date || '').localeCompare(String(a.end_date || a.start_date || '')) ||
      (b.id || 0) - (a.id || 0)
  );

  const counts = {
    all: (items || []).length,
    pending: grouped.pending.length,
    in_progress: grouped.in_progress.length,
    upcoming: grouped.upcoming.length,
    past: grouped.past.length,
  };

  const orderedGroups = REQUEST_BUCKET_ORDER
    .map((key) => ({ ...REQUEST_BUCKET_META[key], items: grouped[key] }))
    .filter((grp) => grp.items.length > 0);

  return { grouped, counts, orderedGroups };
}

export function resolveCosRequestKind(req) {
  const kind = req?.request_kind;
  if (
    kind === 'SICK_LEAVE' ||
    kind === 'VACATION_LEAVE' ||
    kind === 'EMERGENCY_LEAVE' ||
    kind === 'OFFICIAL_BUSINESS' ||
    kind === 'MAKEUP_DUTY' ||
    kind === 'USE_BANKED_HOURS'
  ) {
    return kind;
  }
  const low = String(req?.leave_type || '').toLowerCase();
  if (low.includes('sick')) return 'SICK_LEAVE';
  if (low.includes('vacation')) return 'VACATION_LEAVE';
  if (low.includes('emergency')) return 'EMERGENCY_LEAVE';
  if (low.includes('official business') || low.includes('(ob)') || low === 'ob') return 'OFFICIAL_BUSINESS';
  if (low.includes('make-up') || low.includes('makeup') || low.includes('overtime')) return 'MAKEUP_DUTY';
  if (low.includes('banked') || low.includes('offset')) return 'USE_BANKED_HOURS';
  return 'LEGACY_LEAVE';
}

export function getRequestBadgeStyle(req) {
  const kind = resolveCosRequestKind(req);
  if (kind === 'SICK_LEAVE') {
    return { kind, bg: '#fef2f2', color: '#b91c1c', border: '#fecaca' };
  }
  if (kind === 'VACATION_LEAVE') {
    return { kind, bg: '#ecfdf5', color: '#047857', border: '#a7f3d0' };
  }
  if (kind === 'EMERGENCY_LEAVE') {
    return { kind, bg: '#fffbeb', color: '#b45309', border: '#fde68a' };
  }
  if (kind === 'OFFICIAL_BUSINESS') {
    return { kind, bg: '#eff6ff', color: '#1d4ed8', border: '#bfdbfe' };
  }
  if (kind === 'MAKEUP_DUTY') {
    return { kind, bg: '#f5f3ff', color: '#6d28d9', border: '#ddd6fe' };
  }
  if (kind === 'USE_BANKED_HOURS') {
    return { kind, bg: '#ecfdf5', color: '#047857', border: '#a7f3d0' };
  }
  return { kind, bg: '#f8fafc', color: '#334155', border: '#e2e8f0' };
}

export function formatRequestScope(req, { compact = false } = {}) {
  const kind = resolveCosRequestKind(req);
  const hours = req?.hours ?? req?.reason?.match(/\[(?:Weekend OT · )?([0-9.]+)\s*hr\(s\)/)?.[1];
  const days = req?.days_count || 1;
  if (kind === 'MAKEUP_DUTY') {
    const rate = req?.multiplier ? ` × ${req.multiplier}x` : '';
    const credited = Number(req?.credited_hours || 0);
    const base = hours ? `${hours} hr(s)${compact ? '' : rate}` : 'Make-Up Duty';
    if (req?.status === 'APPROVED' && credited > 0) {
      return compact ? `${base} (+${credited}h)` : `${base} • Credited: ${credited}h`;
    }
    return base;
  }
  if (kind === 'USE_BANKED_HOURS') {
    const hrs = Number(hours || days * 8);
    return compact ? `-${hrs}h (${days}d)` : `${hrs} hr(s) Offset (${days} day${days > 1 ? 's' : ''})`;
  }
  return compact ? `${days}d` : `${days} working day${days > 1 ? 's' : ''}`;
}
