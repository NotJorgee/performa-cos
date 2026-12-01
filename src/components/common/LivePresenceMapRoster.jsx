import React, { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {
  MapPin,
  Search,
  Layers,
  AlertTriangle,
  ShieldCheck,
  Navigation,
  Users,
  Clock,
} from 'lucide-react';
import { api } from '../../services/api';

const DEFAULT_CENTER = [11.010466, 124.605469];

const escapeHtml = (str) =>
  String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const getInitials = (name) => {
  const parts = String(name || 'COS')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return 'CS';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
};

const getMarkerColor = (emp) => {
  if (emp.signal_stale || emp.badge_type === 'stale') return '#d97706';
  if (emp.badge_type === 'late') return '#e11d48';
  if (emp.badge_type === 'overtime' || emp.badge_type === 'holiday_duty') return '#2563eb';
  return '#15803d';
};

const getStatusBadgeStyle = (emp) => {
  if (emp.signal_stale || emp.badge_type === 'stale') {
    return { bg: '#fef3c7', color: '#b45309', border: '#fcd34d', label: 'Lost Signal' };
  }
  if (emp.badge_type === 'leave') {
    return { bg: '#e0f2fe', color: '#0369a1', border: '#7dd3fc', label: emp.status || 'Excused' };
  }
  if (emp.presence_state === 'off_campus' || emp.badge_type === 'off_campus') {
    return { bg: '#f1f5f9', color: '#475569', border: '#cbd5e1', label: emp.status || 'Off Campus' };
  }
  if (emp.badge_type === 'late') {
    return { bg: '#fee2e2', color: '#be123c', border: '#fda4af', label: emp.status || 'Late' };
  }
  if (emp.badge_type === 'overtime' || emp.badge_type === 'holiday_duty') {
    return { bg: '#dbeafe', color: '#1d4ed8', border: '#93c5fd', label: emp.status || 'Make-Up Duty' };
  }
  if (emp.presence_state === 'on_campus' || emp.badge_type === 'on_time') {
    return { bg: '#dcfce7', color: '#15803d', border: '#86efac', label: emp.status || 'On Campus' };
  }
  if (emp.badge_type === 'holiday') {
    return { bg: '#ede9fe', color: '#6d28d9', border: '#c4b5fd', label: emp.status || 'Holiday' };
  }
  if (emp.badge_type === 'na') {
    return { bg: '#f8fafc', color: '#94a3b8', border: '#e2e8f0', label: emp.status || 'N/A' };
  }
  return { bg: '#fffbeb', color: '#b45309', border: '#fde68a', label: emp.status || 'Not Yet Detected' };
};

/**
 * Shared read-only 1.4fr : 1fr split-panel Live Campus Presence Map & Alphabetical Roster
 * modeled on CampusGeofence.jsx for Department Heads and HR Personnel.
 */
export default function LivePresenceMapRoster({
  roster = [],
  loading = false,
  showDepartmentFilter = false,
  departments = [],
  selectedDepartment = 'ALL',
  onSelectDepartment = null,
  onRefresh = null,
  lastSyncedLabel = '',
}) {
  const mapContainerRef = useRef(null);
  const mapRef = useRef(null);
  const tileLayerRef = useRef(null);
  const fenceLayerRef = useRef(null);
  const markerLayerRef = useRef(null);
  const markerByIdRef = useRef(new Map());
  const hasCenteredRef = useRef(false);

  const [campuses, setCampuses] = useState([]);
  const [tileMode, setTileMode] = useState('streets');
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [selectedEmpId, setSelectedEmpId] = useState(null);

  // Fetch campus boundaries once for read-only overlay & quick-jump pills
  useEffect(() => {
    let active = true;
    api.geofences
      .list()
      .then((res) => {
        if (active && Array.isArray(res)) setCampuses(res);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  // Initialize Leaflet map once
  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;

    const map = L.map(mapContainerRef.current, {
      center: DEFAULT_CENTER,
      zoom: 17,
      zoomControl: true,
      attributionControl: false,
    });
    mapRef.current = map;

    fenceLayerRef.current = L.layerGroup().addTo(map);
    markerLayerRef.current = L.layerGroup().addTo(map);

    return () => {
      map.remove();
      mapRef.current = null;
      tileLayerRef.current = null;
      fenceLayerRef.current = null;
      markerLayerRef.current = null;
      markerByIdRef.current.clear();
    };
  }, []);

  // Update tile layer when Streets/Satellite switches
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (tileLayerRef.current) {
      map.removeLayer(tileLayerRef.current);
      tileLayerRef.current = null;
    }

    const url =
      tileMode === 'satellite'
        ? 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'
        : 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png';

    tileLayerRef.current = L.tileLayer(url, {
      maxZoom: 19,
      attribution:
        tileMode === 'satellite'
          ? 'Tiles &copy; Esri'
          : '&copy; OpenStreetMap contributors',
    }).addTo(map);
  }, [tileMode]);

  // Draw read-only campus geofence polygons / circles
  useEffect(() => {
    const layer = fenceLayerRef.current;
    const map = mapRef.current;
    if (!layer || !map) return;

    layer.clearLayers();

    campuses.forEach((site) => {
      if (site.enforceGeofence === false) return;
      if (site.boundaryType === 'polygon' && Array.isArray(site.polygonCoords) && site.polygonCoords.length >= 3) {
        L.polygon(site.polygonCoords, {
          color: '#8a1538',
          weight: 2,
          dashArray: '6 4',
          fillColor: '#8a1538',
          fillOpacity: 0.07,
        })
          .bindTooltip(escapeHtml(site.name), { sticky: false })
          .addTo(layer);
      } else if (site.latitude != null && site.longitude != null) {
        L.circle([site.latitude, site.longitude], {
          radius: site.radiusM || 300,
          color: '#8a1538',
          weight: 2,
          dashArray: '6 4',
          fillColor: '#8a1538',
          fillOpacity: 0.07,
        })
          .bindTooltip(escapeHtml(site.name), { sticky: false })
          .addTo(layer);
      }
    });

    if (!hasCenteredRef.current && campuses.length > 0) {
      hasCenteredRef.current = true;
      const primary = campuses.find((c) => c.isPrimary) || campuses[0];
      try {
        if (primary.boundaryType === 'polygon' && Array.isArray(primary.polygonCoords) && primary.polygonCoords.length >= 3) {
          map.fitBounds(L.latLngBounds(primary.polygonCoords), { padding: [32, 32], maxZoom: 17 });
        } else if (primary.latitude != null && primary.longitude != null) {
          map.setView([primary.latitude, primary.longitude], 17);
        }
      } catch (_) {}
    }
  }, [campuses]);

  const sortedFilteredRoster = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return [...roster]
      .filter((emp) => {
        if (showDepartmentFilter && selectedDepartment !== 'ALL' && emp.department !== selectedDepartment) {
          return false;
        }
        if (q) {
          const hay = `${emp.name || ''} ${emp.employee_id_number || ''} ${emp.department || ''} ${emp.job_title || ''} ${emp.geofence_site || ''}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        if (statusFilter === 'ON_CAMPUS') return emp.presence_state === 'on_campus';
        if (statusFilter === 'OFF_CAMPUS') return emp.presence_state === 'off_campus';
        if (statusFilter === 'STALE') return Boolean(emp.signal_stale || emp.badge_type === 'stale');
        if (statusFilter === 'EXCUSED') {
          return emp.badge_type === 'leave' || emp.badge_type === 'overtime' || emp.badge_type === 'holiday_duty';
        }
        if (statusFilter === 'PENDING') {
          return emp.presence_state === 'not_detected' && emp.badge_type === 'pending';
        }
        return true;
      })
      .sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
  }, [roster, searchQuery, statusFilter, showDepartmentFilter, selectedDepartment]);

  const onCampusMarkers = useMemo(
    () =>
      sortedFilteredRoster.filter(
        (emp) =>
          emp.presence_state === 'on_campus' &&
          emp.last_latitude != null &&
          emp.last_longitude != null
      ),
    [sortedFilteredRoster]
  );

  // Plot strictly ON-CAMPUS pins on Leaflet map (RA 10173 Privacy Guard)
  useEffect(() => {
    const layer = markerLayerRef.current;
    const map = mapRef.current;
    if (!layer || !map) return;

    layer.clearLayers();
    markerByIdRef.current.clear();

    onCampusMarkers.forEach((emp) => {
      const color = getMarkerColor(emp);
      const isSelected = emp.id === selectedEmpId;
      const isStale = Boolean(emp.signal_stale);
      const initials = escapeHtml(getInitials(emp.name));
      const pinSize = isSelected ? 28 : 22;
      const pinHalf = Math.round(pinSize / 2);

      const icon = L.divIcon({
        className: 'performa-presence-pin',
        html: `
          <div style="
            width:${pinSize}px;
            height:${pinSize}px;
            border-radius:999px;
            background:${color};
            color:#ffffff;
            opacity:${isStale ? (isSelected ? 0.72 : 0.45) : 1};
            border:${isSelected ? '2.5px solid #0f172a' : isStale ? '2px dashed #ffffff' : '1.5px solid #ffffff'};
            box-shadow:${isStale ? '0 1px 4px rgba(15,23,42,0.18)' : '0 2px 7px rgba(15,23,42,0.28)'};
            display:flex;
            align-items:center;
            justify-content:center;
            font-size:${isSelected ? 10.5 : 9}px;
            font-weight:800;
            letter-spacing:0.01em;
          ">${initials}</div>
        `,
        iconSize: [pinSize, pinSize],
        iconAnchor: [pinHalf, pinHalf],
        popupAnchor: [0, -pinHalf - 2],
      });

      const accMeters = Math.min(Math.max(Number(emp.last_accuracy) || 25, 12), 150);
      L.circle([emp.last_latitude, emp.last_longitude], {
        radius: accMeters,
        color,
        weight: 1,
        opacity: isStale ? 0.18 : 0.32,
        dashArray: isStale ? '4 4' : null,
        fillColor: color,
        fillOpacity: isStale ? 0.06 : 0.12,
      }).addTo(layer);

      const staleLine = isStale
        ? `<div style="margin-top:4px;color:#b45309;font-weight:700;font-size:11px;">Lost Signal (&gt;20 mins since ping) &bull; Last Known Location</div>`
        : '';

      const popupHtml = `
        <div style="min-width:210px;font-family:inherit;line-height:1.4;">
          <div style="font-weight:800;font-size:13.5px;color:#0f172a;">${escapeHtml(emp.name)}</div>
          <div style="font-size:11.5px;color:#64748b;margin-bottom:6px;">${escapeHtml(emp.department)} &bull; ${escapeHtml(emp.job_title)}</div>
          <div style="font-size:12px;"><strong>Status:</strong> ${escapeHtml(emp.status)}</div>
          <div style="font-size:12px;"><strong>Campus Site:</strong> ${escapeHtml(emp.geofence_site)}</div>
          <div style="font-size:12px;"><strong>Arrived:</strong> ${escapeHtml(emp.time_in)}</div>
          <div style="font-size:12px;"><strong>${emp.time_out && emp.time_out !== '—' ? 'Left' : 'Last Signal'}:</strong> ${escapeHtml(emp.time_out && emp.time_out !== '—' ? emp.time_out : emp.last_seen_at)}</div>
          ${staleLine}
        </div>
      `;

      const marker = L.marker([emp.last_latitude, emp.last_longitude], { icon })
        .bindPopup(popupHtml)
        .on('click', () => setSelectedEmpId(emp.id))
        .addTo(layer);

      markerByIdRef.current.set(emp.id, marker);
    });
  }, [onCampusMarkers, selectedEmpId]);

  const handleFocusEmployee = (emp) => {
    setSelectedEmpId(emp.id);
    if (
      emp.presence_state === 'on_campus' &&
      emp.last_latitude != null &&
      emp.last_longitude != null &&
      mapRef.current
    ) {
      mapRef.current.flyTo([emp.last_latitude, emp.last_longitude], 18, { duration: 0.55 });
      const m = markerByIdRef.current.get(emp.id);
      if (m) setTimeout(() => m.openPopup(), 250);
    }
  };

  const handleJumpCampus = (site) => {
    if (!mapRef.current) return;
    if (site.boundaryType === 'polygon' && Array.isArray(site.polygonCoords) && site.polygonCoords.length >= 3) {
      mapRef.current.fitBounds(L.latLngBounds(site.polygonCoords), { padding: [26, 26], maxZoom: 18 });
    } else if (site.latitude != null && site.longitude != null) {
      mapRef.current.flyTo([site.latitude, site.longitude], 17, { duration: 0.5 });
    }
  };

  const onCampusCount = roster.filter((r) => r.presence_state === 'on_campus' && !r.signal_stale).length;

  return (
    <div
      style={{
        background: '#ffffff',
        border: '1px solid var(--line, #e2e8f0)',
        borderRadius: '14px',
        overflow: 'hidden',
        boxShadow: '0 2px 10px rgba(15, 23, 42, 0.04)',
      }}
    >
      <style>{`
        .live-presence-split-grid {
          display: grid;
          grid-template-columns: minmax(0, 1.4fr) minmax(320px, 1fr);
        }
        @media (max-width: 980px) {
          .live-presence-split-grid {
            grid-template-columns: 1fr;
          }
        }
      `}</style>

      {/* Top Radar Toolbar */}
      <div
        style={{
          padding: '12px 16px',
          borderBottom: '1px solid var(--line, #e2e8f0)',
          background: '#f8fafc',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '10px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <MapPin size={17} color="#8a1538" />
          <span style={{ fontWeight: 800, fontSize: '14px', color: 'var(--ink-900, #0f172a)' }}>
            Live EVSU Campus Presence Map
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          {campuses.slice(0, 4).map((site) => (
            <button
              key={site.id || site.name}
              type="button"
              onClick={() => handleJumpCampus(site)}
              style={{
                padding: '5px 10px',
                fontSize: '12px',
                fontWeight: 600,
                borderRadius: '8px',
                border: '1px solid #cbd5e1',
                background: '#ffffff',
                color: '#334155',
                cursor: 'pointer',
              }}
            >
              {site.shortName || site.name}
            </button>
          ))}

          <button
            type="button"
            onClick={() => setTileMode((prev) => (prev === 'streets' ? 'satellite' : 'streets'))}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '5px',
              padding: '5px 10px',
              fontSize: '12px',
              fontWeight: 600,
              borderRadius: '8px',
              border: '1px solid #cbd5e1',
              background: '#ffffff',
              color: '#334155',
              cursor: 'pointer',
            }}
          >
            <Layers size={13} />
            {tileMode === 'streets' ? 'Satellite' : 'Streets'}
          </button>
        </div>
      </div>

      {/* 1.4fr : 1fr Split Panel */}
      <div className="live-presence-split-grid">
        {/* Left: Non-editable Campus Map */}
        <div
          style={{
            position: 'relative',
            zIndex: 1,
            isolation: 'isolate',
            minHeight: '500px',
            borderRight: '1px solid var(--line, #e2e8f0)',
          }}
        >
          <div ref={mapContainerRef} style={{ width: '100%', height: '100%', minHeight: '500px' }} />

          {/* Floating Privacy / Legend Badge */}
          <div
            style={{
              position: 'absolute',
              bottom: '12px',
              left: '12px',
              zIndex: 400,
              background: 'rgba(255, 255, 255, 0.94)',
              backdropFilter: 'blur(4px)',
              border: '1px solid #e2e8f0',
              borderRadius: '10px',
              padding: '7px 11px',
              fontSize: '11.5px',
              color: '#334155',
              display: 'flex',
              alignItems: 'center',
              gap: '7px',
              boxShadow: '0 2px 8px rgba(15,23,42,0.1)',
              maxWidth: 'calc(100% - 24px)',
            }}
          >
            <ShieldCheck size={14} color="#15803d" style={{ flexShrink: 0 }} />
            <span>
              RA 10173 Privacy Guard: Only active <strong>On-Campus</strong> pins are displayed.
            </span>
          </div>
        </div>

        {/* Right: Alphabetical Roster */}
        <div style={{ display: 'flex', flexDirection: 'column', maxHeight: '560px', background: '#ffffff' }}>
          {/* Roster Controls */}
          <div style={{ padding: '12px 14px', borderBottom: '1px solid var(--line, #e2e8f0)', display: 'flex', flexDirection: 'column', gap: '9px' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', fontSize: '13px', fontWeight: 800, color: '#0f172a' }}>
                <Users size={15} color="#8a1538" />
                <span>Employee Roster</span>
                <span
                  style={{
                    fontSize: '11.5px',
                    fontWeight: 700,
                    padding: '2px 9px',
                    borderRadius: '999px',
                    background: '#dcfce7',
                    color: '#166534',
                  }}
                >
                  {onCampusCount} On Campus Now
                </span>
              </div>
              {lastSyncedLabel && (
                <span style={{ fontSize: '11px', color: '#64748b' }}>Updated {lastSyncedLabel}</span>
              )}
            </div>

            <div style={{ position: 'relative' }}>
              <Search
                size={14}
                color="#64748b"
                style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)' }}
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search name, ID, role, or campus site..."
                style={{
                  width: '100%',
                  padding: '8px 10px 8px 31px',
                  borderRadius: '8px',
                  border: '1px solid #cbd5e1',
                  fontSize: '12.5px',
                  boxSizing: 'border-box',
                }}
              />
            </div>

            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              {showDepartmentFilter && onSelectDepartment && (
                <select
                  value={selectedDepartment}
                  onChange={(e) => onSelectDepartment(e.target.value)}
                  style={{
                    flex: '1 1 140px',
                    padding: '6px 8px',
                    borderRadius: '8px',
                    border: '1px solid #cbd5e1',
                    fontSize: '12px',
                    background: '#ffffff',
                  }}
                >
                  <option value="ALL">All Departments</option>
                  {departments.map((dept) => (
                    <option key={dept} value={dept}>
                      {dept}
                    </option>
                  ))}
                </select>
              )}

              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                style={{
                  flex: '1 1 130px',
                  padding: '6px 8px',
                  borderRadius: '8px',
                  border: '1px solid #cbd5e1',
                  fontSize: '12px',
                  background: '#ffffff',
                }}
              >
                <option value="ALL">All Statuses</option>
                <option value="ON_CAMPUS">On Campus Now</option>
                <option value="OFF_CAMPUS">Off Campus</option>
                <option value="STALE">Lost Signal (&gt;20m)</option>
                <option value="EXCUSED">On Leave / Official Business</option>
                <option value="PENDING">Not Yet Detected</option>
              </select>
            </div>
          </div>

          {/* Scrollable Roster Cards */}
          <div style={{ overflowY: 'auto', flex: 1 }}>
            {loading && sortedFilteredRoster.length === 0 ? (
              <div style={{ padding: '32px 16px', textAlign: 'center', fontSize: '13px', color: '#64748b' }}>
                Loading live campus presence roster...
              </div>
            ) : sortedFilteredRoster.length === 0 ? (
              <div style={{ padding: '32px 16px', textAlign: 'center', fontSize: '13px', color: '#64748b' }}>
                No COS employees match the active search/filter.
              </div>
            ) : (
              sortedFilteredRoster.map((emp) => {
                const badge = getStatusBadgeStyle(emp);
                const canLocate =
                  emp.presence_state === 'on_campus' &&
                  emp.last_latitude != null &&
                  emp.last_longitude != null;
                const isSelected = emp.id === selectedEmpId;

                return (
                  <div
                    key={emp.id}
                    onClick={() => handleFocusEmployee(emp)}
                    style={{
                      padding: '11px 14px',
                      borderBottom: '1px solid #f1f5f9',
                      background: isSelected ? '#fdf2f4' : '#ffffff',
                      cursor: canLocate ? 'pointer' : 'default',
                      transition: 'background 0.15s ease',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px' }}>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: '13.5px', fontWeight: 700, color: '#0f172a' }}>
                          {emp.name}
                        </div>
                        <div style={{ fontSize: '11.5px', color: '#64748b', marginTop: '1px' }}>
                          {emp.employee_id_number} &bull; {emp.department}
                        </div>
                      </div>

                      <span
                        style={{
                          fontSize: '11px',
                          fontWeight: 700,
                          padding: '3px 8px',
                          borderRadius: '999px',
                          background: badge.bg,
                          color: badge.color,
                          border: `1px solid ${badge.border}`,
                          whiteSpace: 'nowrap',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '4px',
                        }}
                      >
                        {emp.signal_stale && <AlertTriangle size={11} />}
                        {badge.label}
                      </span>
                    </div>

                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '8px',
                        marginTop: '7px',
                        fontSize: '11.5px',
                        color: '#475569',
                        flexWrap: 'wrap',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                          <Clock size={12} color="#64748b" />
                          Arrived: <strong>{emp.time_in || '—'}</strong>
                        </span>
                        <span>
                          {emp.time_out && emp.time_out !== '—' ? 'Left:' : 'Last Ping:'}{' '}
                          <strong>{emp.time_out && emp.time_out !== '—' ? emp.time_out : (emp.last_seen_at || '—')}</strong>
                        </span>
                        {emp.geofence_site && emp.geofence_site !== '—' && (
                          <span style={{ color: '#0f172a', fontWeight: 600 }}>{emp.geofence_site}</span>
                        )}
                      </div>
                      {emp.after_hours_reason && (
                        <div style={{ width: '100%', fontSize: '11px', color: '#1e40af', marginTop: '2px' }}>
                          <strong>{emp.duty_mode === 'WEEKEND_HOLIDAY' ? 'Duty:' : 'OT:'}</strong> {emp.after_hours_reason}
                          {emp.evidence_photo_url && (
                            <a
                              href={emp.evidence_photo_url}
                              target="_blank"
                              rel="noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              style={{ marginLeft: '6px', color: '#1d4ed8', fontWeight: 700, textDecoration: 'underline' }}
                            >
                              Photo
                            </a>
                          )}
                        </div>
                      )}

                      {canLocate && (
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '4px',
                            color: '#8a1538',
                            fontWeight: 700,
                            fontSize: '11px',
                          }}
                        >
                          <Navigation size={11} /> Locate
                        </span>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
