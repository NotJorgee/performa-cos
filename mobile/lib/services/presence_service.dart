import 'dart:async';
import 'dart:convert';
import 'dart:ui';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_background_service/flutter_background_service.dart';
import 'package:geolocator/geolocator.dart';
import 'package:permission_handler/permission_handler.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../utils/geofence.dart';
import 'after_hours_service.dart';
import 'api.dart';
import 'local_notifications_service.dart';

const _kCachedCampusesKey = 'presence_cached_campuses_v1';
const _kCachedCampusesTsKey = 'presence_cached_campuses_ts_v1';
const _kLastStateKey = 'presence_last_state_v1';
const _kLastPingIsoKey = 'presence_last_ping_iso_v1';
const _kLastPingLatKey = 'presence_last_ping_lat_v1';
const _kLastPingLngKey = 'presence_last_ping_lng_v1';
const _kMakeupDateKey = 'presence_makeup_date_v1';
const _kActiveOvertimeDateKey = 'presence_active_overtime_date_v1';
const _kWeekendDismissedDateKey = 'presence_weekend_dismissed_date_v1';
const _kHolidaySuspendedDateKey = 'presence_holiday_suspended_date_v1';
const _kContractInactiveKey = 'presence_contract_inactive_v1';
const _kIsMaintenanceKey = 'presence_is_maintenance_v1';
const _kLastNotifSignatureKey = 'presence_last_notif_sig_v1';
const _kHasTimedInDateKey = 'presence_has_timed_in_date_v1';
const _kDarSubmittedDateKey = 'presence_dar_submitted_date_v1';
const _kLastBgAlertSyncIsoKey = 'presence_last_bg_alert_sync_iso_v1';
const kInstalledBuildPrefKey = 'presence_installed_build_v1';

Future<void> _setForegroundNoticeIfChanged(
  ServiceInstance service,
  SharedPreferences prefs, {
  required String title,
  required String content,
}) async {
  if (service is! AndroidServiceInstance || !await service.isForegroundService()) return;
  final sig = '$title|$content';
  if (prefs.getString(_kLastNotifSignatureKey) == sig) return;
  await prefs.setString(_kLastNotifSignatureKey, sig);
  await service.setForegroundNotificationInfo(title: title, content: content);
}

const int monitorStartHourMaintPht = 6;
const int monitorStartMinuteMaintPht = 45;
const int monitorStartHourRegularPht = 7;
const int monitorStartMinuteRegularPht = 45;
const int monitorEndHourPht = 17;
const int monitorEndMinutePht = 30;
const int overtimePromptHourPht = 17;
const int overtimePromptMinutePht = 15;
const double movementDistanceFilterMeters = 30.0;
const Duration insideCampusHeartbeat = Duration(minutes: 15);
const Duration _heartbeatJitterMargin = Duration(seconds: 45);
const Duration _minMovementPingGap = Duration(seconds: 15);

bool get _isAndroidNative => !kIsWeb && defaultTargetPlatform == TargetPlatform.android;

DateTime currentPhtNow() => DateTime.now().toUtc().add(const Duration(hours: 8));

String phtIsoDate(DateTime pht) =>
    '${pht.year.toString().padLeft(4, '0')}-${pht.month.toString().padLeft(2, '0')}-${pht.day.toString().padLeft(2, '0')}';

/// Shift-matched presence window:
/// - Maintenance: starts at 6:45 AM PHT; Regular/Admin: starts at 7:45 AM PHT.
/// - Non-OT weekdays stop at 5:30 PM PHT hard cap.
/// - Confirmed Overtime or Weekend/Holiday Duty has no time cap and runs until campus exit.
bool isWithinMonitoringWindow({
  required DateTime phtNow,
  required bool isHolidaySuspendedToday,
  required bool contractInactive,
  bool isMaintenance = false,
  bool hasActiveOvertimeToday = false,
  bool hasApprovedMakeupToday = false,
}) {
  if (contractInactive) return false;
  final hasExtendedDuty = hasActiveOvertimeToday || hasApprovedMakeupToday;
  final isWeekend = phtNow.weekday == DateTime.saturday || phtNow.weekday == DateTime.sunday;
  if (isWeekend || isHolidaySuspendedToday) {
    return hasExtendedDuty;
  }
  final mins = phtNow.hour * 60 + phtNow.minute;
  final startMins = isMaintenance
      ? (monitorStartHourMaintPht * 60 + monitorStartMinuteMaintPht)
      : (monitorStartHourRegularPht * 60 + monitorStartMinuteRegularPht);
  if (hasExtendedDuty) {
    return mins >= startMins;
  }
  const endMins = monitorEndHourPht * 60 + monitorEndMinutePht;
  return mins >= startMins && mins < endMins;
}

/// Daytime local standby on weekends/holidays so perimeter entry prompts the 2-step confirmation modal
/// without creating attendance or uploading off-campus GPS coordinates.
bool shouldWatchWeekendEntry({
  required DateTime phtNow,
  required bool isHolidaySuspendedToday,
  required bool contractInactive,
  required bool hasActiveOvertimeToday,
  required bool hasDismissedWeekendToday,
}) {
  if (contractInactive || hasActiveOvertimeToday || hasDismissedWeekendToday) return false;
  final isWeekend = phtNow.weekday == DateTime.saturday || phtNow.weekday == DateTime.sunday;
  if (!isWeekend && !isHolidaySuspendedToday) return false;
  final mins = phtNow.hour * 60 + phtNow.minute;
  const startMins = monitorStartHourMaintPht * 60 + monitorStartMinuteMaintPht;
  const endMins = monitorEndHourPht * 60 + monitorEndMinutePht;
  return mins >= startMins && mins < endMins;
}

/// Fires the 5:15 PM Overtime prompt if an employee is still detected inside campus on a regular workday.
bool shouldTriggerOvertimePrompt({
  required DateTime phtNow,
  required String currentState,
  required bool isHolidaySuspendedToday,
  required bool contractInactive,
  required bool hasActiveOvertimeToday,
  required bool alreadyAnsweredToday,
}) {
  if (contractInactive || hasActiveOvertimeToday || alreadyAnsweredToday) return false;
  final isWeekend = phtNow.weekday == DateTime.saturday || phtNow.weekday == DateTime.sunday;
  if (isWeekend || isHolidaySuspendedToday) return false;
  if (currentState != 'on_campus') return false;
  final mins = phtNow.hour * 60 + phtNow.minute;
  const promptMins = overtimePromptHourPht * 60 + overtimePromptMinutePht;
  const cutoffMins = monitorEndHourPht * 60 + monitorEndMinutePht;
  return mins >= promptMins && mins < cutoffMins;
}

/// Movement-first & battery-friendly ping diff:
/// - Immediate ping on entry (`off_campus -> on_campus`) or exit (`on_campus -> off_campus`).
/// - Skip pinging when untouched `not_detected -> off_campus`.
/// - Ping immediately inside campus if employee moved >= 30m since last ping (debounced by 45s).
/// - Ping every 15 minutes when stationary inside campus so Lost Signal stays green.
bool shouldDispatchPresencePing({
  required String previousState,
  required String nextState,
  required DateTime? lastPingUtc,
  required DateTime nowUtc,
  double? lastPingLat,
  double? lastPingLng,
  double? currentLat,
  double? currentLng,
}) {
  if (nextState == 'on_campus') {
    if (previousState != 'on_campus') return true;
    if (lastPingUtc == null) return true;
    final elapsed = nowUtc.difference(lastPingUtc);
    if (elapsed >= (insideCampusHeartbeat - _heartbeatJitterMargin)) return true;
    if (elapsed >= _minMovementPingGap &&
        lastPingLat != null &&
        lastPingLng != null &&
        currentLat != null &&
        currentLng != null) {
      final moved = haversineMeters(lastPingLat, lastPingLng, currentLat, currentLng);
      if (moved >= movementDistanceFilterMeters) return true;
    }
    return false;
  }
  return previousState == 'on_campus';
}

Future<List<Campus>> _loadCachedCampuses(SharedPreferences prefs) async {
  final tsMs = prefs.getInt(_kCachedCampusesTsKey) ?? 0;
  final nowMs = DateTime.now().millisecondsSinceEpoch;
  final raw = prefs.getString(_kCachedCampusesKey);

  // Refresh geofence polygons at most once every 6 hours with a quick timeout so cold starts never block GPS pings
  if (raw == null || (nowMs - tsMs) > const Duration(hours: 6).inMilliseconds) {
    try {
      final list = await Api.instance.geofences().timeout(const Duration(seconds: 8));
      if (list.isNotEmpty) {
        await prefs.setString(_kCachedCampusesKey, jsonEncode(list));
        await prefs.setInt(_kCachedCampusesTsKey, nowMs);
        return list.map((e) => Campus.fromJson(Map<String, dynamic>.from(e as Map))).toList();
      }
    } catch (_) {
      // Offline or cold-start fallback to cached/default polygons below
    }
  }

  if (raw != null) {
    try {
      final decoded = jsonDecode(raw) as List<dynamic>;
      if (decoded.isNotEmpty) {
        return decoded.map((e) => Campus.fromJson(Map<String, dynamic>.from(e as Map))).toList();
      }
    } catch (_) {}
  }

  return defaultCampuses;
}

Future<Position?> _acquireBackgroundPosition() async {
  // High/balanced first (8s), then Wi-Fi/cell triangulation fallback (8s), then last known fix
  try {
    return await Geolocator.getCurrentPosition(
      locationSettings: const LocationSettings(
        accuracy: LocationAccuracy.medium,
        timeLimit: Duration(seconds: 8),
      ),
    );
  } catch (_) {
    try {
      return await Geolocator.getCurrentPosition(
        locationSettings: const LocationSettings(
          accuracy: LocationAccuracy.low,
          timeLimit: Duration(seconds: 8),
        ),
      );
    } catch (_) {
      try {
        return await Geolocator.getLastKnownPosition();
      } catch (_) {
        return null;
      }
    }
  }
}

Future<Position?> _acquireHighAccuracyRecheck() async {
  try {
    return await Geolocator.getCurrentPosition(
      locationSettings: const LocationSettings(
        accuracy: LocationAccuracy.high,
        timeLimit: Duration(seconds: 6),
      ),
    );
  } catch (_) {
    return null;
  }
}

/// Evaluates geofence state for [streamPos] (or acquires a fresh fix).
/// Returns `true` if background tracking stream should stay active, `false` if outside duty hours or completed OT exit.
Future<bool> _executeBackgroundCheck(
  ServiceInstance service, {
  Position? streamPos,
}) async {
  final prefs = await SharedPreferences.getInstance();
  await prefs.reload();
  await Api.instance.loadSession();

  final user = Api.instance.storedUser;
  if (Api.instance.token == null || user == null || user['role'] != cosEmployeeRole) {
    if (service is AndroidServiceInstance) {
      await service.stopSelf();
    }
    return false;
  }

  final pht = currentPhtNow();
  final todayIso = phtIsoDate(pht);
  final isMaintenance = prefs.getBool(_kIsMaintenanceKey) ?? false;
  final hasActiveOvertime = prefs.getString(_kActiveOvertimeDateKey) == todayIso ||
      prefs.getString(_kMakeupDateKey) == todayIso;
  final hasDismissedWeekend = prefs.getString(_kWeekendDismissedDateKey) == todayIso;
  final isHolidaySuspended = prefs.getString(_kHolidaySuspendedDateKey) == todayIso;
  final contractInactive = prefs.getBool(_kContractInactiveKey) ?? false;
  final alreadyAnsweredToday = prefs.getString(kAfterHoursAnsweredDateKey) == todayIso;

  final inActiveWindow = isWithinMonitoringWindow(
    phtNow: pht,
    hasActiveOvertimeToday: hasActiveOvertime,
    isHolidaySuspendedToday: isHolidaySuspended,
    contractInactive: contractInactive,
    isMaintenance: isMaintenance,
  );
  final inWeekendWatch = shouldWatchWeekendEntry(
    phtNow: pht,
    isHolidaySuspendedToday: isHolidaySuspended,
    contractInactive: contractInactive,
    hasActiveOvertimeToday: hasActiveOvertime,
    hasDismissedWeekendToday: hasDismissedWeekend,
  );

  if (!inActiveWindow && !inWeekendWatch) {
    final prevState = prefs.getString(_kLastStateKey) ?? 'not_detected';
    if (prevState == 'on_campus') {
      await prefs.setString(_kLastStateKey, 'off_campus');
    }
    await prefs.remove(_kLastPingLatKey);
    await prefs.remove(_kLastPingLngKey);
    await _setForegroundNoticeIfChanged(
      service,
      prefs,
      title: 'Performa-COS Presence Monitor',
      content: contractInactive
          ? 'Off duty — inactive COS contract term'
          : 'Off duty — paused until next shift',
    );
    return false;
  }

  final locationOn = await Geolocator.isLocationServiceEnabled();
  final perm = await Geolocator.checkPermission();
  if (!locationOn ||
      perm == LocationPermission.denied ||
      perm == LocationPermission.deniedForever) {
    await _setForegroundNoticeIfChanged(
      service,
      prefs,
      title: 'Performa-COS Presence Monitor',
      content: !locationOn
          ? 'Turn on device GPS so campus presence can be verified'
          : 'Grant Always Allow location permission inside the app',
    );
    return true;
  }

  late final Position? pos0;
  late final List<Campus> campuses;
  if (streamPos != null) {
    pos0 = streamPos;
    campuses = await _loadCachedCampuses(prefs);
  } else {
    final results = await Future.wait<dynamic>([
      _acquireBackgroundPosition(),
      _loadCachedCampuses(prefs),
    ]);
    pos0 = results[0] as Position?;
    campuses = results[1] as List<Campus>;
  }

  if (pos0 == null) return true;
  var pos = pos0;
  var geo = verifyCoordinatesAgainstCampuses(pos.latitude, pos.longitude, campuses);
  final prevState = prefs.getString(_kLastStateKey) ?? 'not_detected';

  // Anti-flicker guard: confirm apparent exits with a fast high-accuracy fix before stamping Left
  if (!geo.isValid && prevState == 'on_campus' && inActiveWindow) {
    final confirmedPos = await _acquireHighAccuracyRecheck();
    if (confirmedPos != null) {
      pos = confirmedPos;
      geo = verifyCoordinatesAgainstCampuses(
        confirmedPos.latitude,
        confirmedPos.longitude,
        campuses,
      );
    }
  }

  // Weekend / Suspended Holiday daytime standby: zero backend pings, local 2-step prompt only
  if (inWeekendWatch && !inActiveWindow) {
    if (geo.isValid) {
      await AfterHoursService.instance.triggerLocalPrompt(
        dateIso: todayIso,
        type: 'weekend_holiday',
        siteName: geo.verifiedCampus?.name ?? 'EVSU Campus',
        detectedAtIso: pht.toIso8601String(),
        latitude: pos.latitude,
        longitude: pos.longitude,
        accuracy: pos.accuracy,
      );
      await _setForegroundNoticeIfChanged(
        service,
        prefs,
        title: 'Weekend / Holiday Campus Entry',
        content: 'Tap notification to confirm duty or dismiss',
      );
    } else {
      await _setForegroundNoticeIfChanged(
        service,
        prefs,
        title: 'Performa-COS Presence Monitor',
        content: 'Weekend / Holiday — Standby (Off Campus)',
      );
    }
    return true;
  }

  final nextState = geo.isValid ? 'on_campus' : 'off_campus';
  final lastPingStr = prefs.getString(_kLastPingIsoKey);
  final lastPingUtc = lastPingStr != null ? DateTime.tryParse(lastPingStr) : null;
  final lastLat = prefs.getDouble(_kLastPingLatKey);
  final lastLng = prefs.getDouble(_kLastPingLngKey);
  final nowUtc = DateTime.now().toUtc();

  var effectiveState = prevState;
  if (shouldDispatchPresencePing(
    previousState: prevState,
    nextState: nextState,
    lastPingUtc: lastPingUtc,
    nowUtc: nowUtc,
    lastPingLat: lastLat,
    lastPingLng: lastLng,
    currentLat: pos.latitude,
    currentLng: pos.longitude,
  )) {
    try {
      final resp = await Api.instance.presencePing(
        pos.latitude,
        pos.longitude,
        accuracy: pos.accuracy,
        source: 'auto',
      );
      effectiveState = nextState;
      await prefs.setString(_kLastStateKey, nextState);
      await prefs.setString(_kLastPingIsoKey, nowUtc.toIso8601String());
      if (nextState == 'on_campus') {
        await prefs.setDouble(_kLastPingLatKey, pos.latitude);
        await prefs.setDouble(_kLastPingLngKey, pos.longitude);
      } else {
        await prefs.remove(_kLastPingLatKey);
        await prefs.remove(_kLastPingLngKey);
      }
      final dutyCompleted = resp['duty_completed'] == true;
      final transition = (resp['transition'] ?? '').toString();
      final siteName = (resp['geofence_site'] ?? geo.verifiedCampus?.name ?? 'EVSU Campus').toString();

      if (transition == 'entered_campus' && nextState == 'on_campus') {
        await prefs.setString(_kHasTimedInDateKey, todayIso);
        await LocalNotificationsService.instance.notifyArrivalOnce(
          todayIso: todayIso,
          siteName: siteName,
          detectedTime: resp['first_detected_at']?.toString(),
        );
      } else if (transition == 'exited_campus' && resp['time_out'] != null) {
        await LocalNotificationsService.instance.notifyDepartureOnce(
          todayIso: todayIso,
          siteName: siteName,
          leftTime: resp['time_out']?.toString(),
        );
      }

      service.invoke('presenceUpdated', {
        'presence_state': nextState,
        'geofence_site': geo.verifiedCampus?.name,
        'duty_completed': dutyCompleted,
      });

      if (dutyCompleted) {
        await prefs.remove(_kActiveOvertimeDateKey);
        await prefs.remove(_kMakeupDateKey);
        final isWeekendOrHoliday =
            pht.weekday == DateTime.saturday || pht.weekday == DateTime.sunday || isHolidaySuspended;
        if (isWeekendOrHoliday) {
          await prefs.setString(_kWeekendDismissedDateKey, todayIso);
        }
        await _setForegroundNoticeIfChanged(
          service,
          prefs,
          title: 'Performa-COS Duty Completed',
          content: 'Left EVSU campus — tracking paused until next shift',
        );
        return false;
      }
    } catch (_) {
      // Retain previous state so transition retries cleanly on next movement/heartbeat
    }
  } else if (nextState == 'on_campus') {
    effectiveState = 'on_campus';
  }

  // Daily 4:45 PM weekday reminder if checked in today without a submitted DAR
  await LocalNotificationsService.instance.notifyDarReminderIfDue(
    phtNow: pht,
    todayIso: todayIso,
    hasTimedInToday: prefs.getString(_kHasTimedInDateKey) == todayIso || effectiveState == 'on_campus',
    darSubmittedToday: prefs.getString(_kDarSubmittedDateKey) == todayIso,
    isHolidaySuspendedToday: isHolidaySuspended,
    contractInactive: contractInactive,
  );

  // Piggyback backend alert sync & update check every 15 minutes during active daytime window
  unawaited(_syncBackgroundAlertsIfDue(prefs, user, pht, todayIso, isHolidaySuspended, contractInactive));

  // Weekday 5:15 PM Overtime notification if still inside campus without answered prompt
  if (shouldTriggerOvertimePrompt(
    phtNow: pht,
    currentState: effectiveState,
    isHolidaySuspendedToday: isHolidaySuspended,
    contractInactive: contractInactive,
    hasActiveOvertimeToday: hasActiveOvertime,
    alreadyAnsweredToday: alreadyAnsweredToday,
  )) {
    await AfterHoursService.instance.triggerLocalPrompt(
      dateIso: todayIso,
      type: 'overtime',
      siteName: geo.verifiedCampus?.name ?? 'EVSU Campus',
      detectedAtIso: pht.toIso8601String(),
      latitude: pos.latitude,
      longitude: pos.longitude,
      accuracy: pos.accuracy,
    );
  }

  final siteLabel = geo.verifiedCampus?.name ?? 'EVSU Campus';
  await _setForegroundNoticeIfChanged(
    service,
    prefs,
    title: 'Performa-COS Presence Monitor Active',
    content: geo.isValid
        ? (hasActiveOvertime ? 'Overtime / Extended Duty ($siteLabel)' : 'On Campus ($siteLabel)')
        : 'Off Campus · RA 10173 Privacy Guard Active',
  );
  return true;
}

Future<void> _syncBackgroundAlertsIfDue(
  SharedPreferences prefs,
  Map<String, dynamic> user,
  DateTime pht,
  String todayIso,
  bool isHolidaySuspended,
  bool contractInactive,
) async {
  final lastIso = prefs.getString(_kLastBgAlertSyncIsoKey);
  final lastUtc = lastIso != null ? DateTime.tryParse(lastIso) : null;
  final nowUtc = DateTime.now().toUtc();
  if (lastUtc != null && nowUtc.difference(lastUtc) < const Duration(minutes: 15)) {
    return;
  }
  await prefs.setString(_kLastBgAlertSyncIsoKey, nowUtc.toIso8601String());

  final rawId = user['id'];
  final userId = rawId is num ? rawId.toInt() : int.tryParse('$rawId');
  if (userId != null) {
    try {
      final list = await Api.instance.notifications().timeout(const Duration(seconds: 10));
      final items = list.map((e) => Map<String, dynamic>.from(e as Map)).toList();
      await LocalNotificationsService.instance.syncBackendNotifications(items, userId: userId);
    } catch (_) {}
  }

  try {
    final today = await Api.instance.attendanceToday().timeout(const Duration(seconds: 10));
    final hasTimedIn = today['has_timed_in'] == true;
    final darSubmitted = today['dar_submitted'] == true;
    if (hasTimedIn) await prefs.setString(_kHasTimedInDateKey, todayIso);
    if (darSubmitted) await prefs.setString(_kDarSubmittedDateKey, todayIso);

    await LocalNotificationsService.instance.notifyDarReminderIfDue(
      phtNow: pht,
      todayIso: todayIso,
      hasTimedInToday: hasTimedIn,
      darSubmittedToday: darSubmitted,
      isHolidaySuspendedToday: isHolidaySuspended,
      contractInactive: contractInactive,
    );
  } catch (_) {}

  final installedBuild = prefs.getInt(kInstalledBuildPrefKey) ?? 0;
  if (installedBuild > 0) {
    try {
      final remote = await Api.instance.mobileVersion().timeout(const Duration(seconds: 10));
      final latestBuild = (remote['latest_build'] as num?)?.toInt() ?? 0;
      final latestVersion = (remote['latest_version'] ?? '').toString();
      if (latestBuild > installedBuild && latestVersion.isNotEmpty) {
        await LocalNotificationsService.instance.notifyUpdateAvailableOnce(
          latestBuild: latestBuild,
          latestVersion: latestVersion,
        );
      }
    } catch (_) {}
  }
}

@pragma('vm:entry-point')
Future<void> onPresenceServiceStart(ServiceInstance service) async {
  DartPluginRegistrant.ensureInitialized();
  final prefs = await SharedPreferences.getInstance();
  await prefs.remove(_kLastNotifSignatureKey);

  StreamSubscription<Position>? posSub;
  Timer? boundaryTimer;
  bool checking = false;
  bool offDutyNoticeApplied = false;

  Future<void> stopPositionStream() async {
    await posSub?.cancel();
    posSub = null;
  }

  Future<void> runCheck({Position? streamPos}) async {
    if (checking) return;
    checking = true;
    try {
      final keepStreaming = await _executeBackgroundCheck(service, streamPos: streamPos);
      if (!keepStreaming) {
        offDutyNoticeApplied = true;
        await stopPositionStream();
      } else {
        offDutyNoticeApplied = false;
      }
    } finally {
      checking = false;
    }
  }

  Future<void> ensureMovementStreamStarted() async {
    if (posSub != null) return;
    final locationOn = await Geolocator.isLocationServiceEnabled();
    final perm = await Geolocator.checkPermission();
    if (!locationOn ||
        perm == LocationPermission.denied ||
        perm == LocationPermission.deniedForever) {
      return;
    }
    posSub = Geolocator.getPositionStream(
      locationSettings: AndroidSettings(
        accuracy: LocationAccuracy.medium,
        distanceFilter: movementDistanceFilterMeters.toInt(),
        intervalDuration: const Duration(seconds: 15),
      ),
    ).listen(
      (pos) => unawaited(runCheck(streamPos: pos)),
      onError: (_) {},
    );
  }

  Future<void> syncScheduleAndTick({bool forceCheck = false}) async {
    await prefs.reload();
    final pht = currentPhtNow();
    final todayIso = phtIsoDate(pht);
    final isMaintenance = prefs.getBool(_kIsMaintenanceKey) ?? false;
    final hasActiveOvertime = prefs.getString(_kActiveOvertimeDateKey) == todayIso ||
        prefs.getString(_kMakeupDateKey) == todayIso;
    final hasDismissedWeekend = prefs.getString(_kWeekendDismissedDateKey) == todayIso;
    final isHolidaySuspended = prefs.getString(_kHolidaySuspendedDateKey) == todayIso;
    final contractInactive = prefs.getBool(_kContractInactiveKey) ?? false;
    final alreadyAnsweredToday = prefs.getString(kAfterHoursAnsweredDateKey) == todayIso;

    final inActive = isWithinMonitoringWindow(
      phtNow: pht,
      hasActiveOvertimeToday: hasActiveOvertime,
      isHolidaySuspendedToday: isHolidaySuspended,
      contractInactive: contractInactive,
      isMaintenance: isMaintenance,
    );
    final inWeekend = shouldWatchWeekendEntry(
      phtNow: pht,
      isHolidaySuspendedToday: isHolidaySuspended,
      contractInactive: contractInactive,
      hasActiveOvertimeToday: hasActiveOvertime,
      hasDismissedWeekendToday: hasDismissedWeekend,
    );

    if (!inActive && !inWeekend) {
      await stopPositionStream();
      if (!offDutyNoticeApplied || forceCheck) {
        await runCheck();
      }
      return;
    }

    final justOpenedStream = posSub == null;
    await ensureMovementStreamStarted();

    if (forceCheck || justOpenedStream) {
      await runCheck();
      return;
    }

    // Stationary 15-minute keep-alive + 5:15 PM Overtime prompt trigger even if distanceFilter=30m has not fired
    final lastState = prefs.getString(_kLastStateKey) ?? 'not_detected';
    final lastPingUtc = DateTime.tryParse(prefs.getString(_kLastPingIsoKey) ?? '');
    final nowUtc = DateTime.now().toUtc();
    final heartbeatDue = lastState == 'on_campus' &&
        (lastPingUtc == null ||
            nowUtc.difference(lastPingUtc) >= (insideCampusHeartbeat - _heartbeatJitterMargin));
    final otPromptDue = shouldTriggerOvertimePrompt(
      phtNow: pht,
      currentState: lastState,
      isHolidaySuspendedToday: isHolidaySuspended,
      contractInactive: contractInactive,
      hasActiveOvertimeToday: hasActiveOvertime,
      alreadyAnsweredToday: alreadyAnsweredToday,
    );
    final darReminderDue = shouldTriggerDarReminder(
      phtNow: pht,
      hasTimedInToday: prefs.getString(_kHasTimedInDateKey) == todayIso || lastState == 'on_campus',
      darSubmittedToday: prefs.getString(_kDarSubmittedDateKey) == todayIso,
      alreadySentToday: false,
      isHolidaySuspendedToday: isHolidaySuspended,
      contractInactive: contractInactive,
    );
    final lastBgIso = prefs.getString(_kLastBgAlertSyncIsoKey);
    final lastBgUtc = lastBgIso != null ? DateTime.tryParse(lastBgIso) : null;
    final bgAlertsDue = lastBgUtc == null || nowUtc.difference(lastBgUtc) >= const Duration(minutes: 15);
    if (heartbeatDue || otPromptDue || darReminderDue || bgAlertsDue) {
      await runCheck();
    }
  }

  service.on('stopService').listen((_) async {
    boundaryTimer?.cancel();
    await stopPositionStream();
    await service.stopSelf();
  });

  service.on('checkNow').listen((_) {
    unawaited(syncScheduleAndTick(forceCheck: true));
  });

  unawaited(syncScheduleAndTick(forceCheck: true));
  boundaryTimer = Timer.periodic(const Duration(minutes: 1), (_) {
    unawaited(syncScheduleAndTick());
  });
}

class PresencePermissionStatus {
  const PresencePermissionStatus({
    required this.locationEnabled,
    required this.foregroundGranted,
    required this.backgroundGranted,
    required this.notificationsGranted,
    required this.batteryOptimizationIgnored,
  });

  final bool locationEnabled;
  final bool foregroundGranted;
  final bool backgroundGranted;
  final bool notificationsGranted;
  final bool batteryOptimizationIgnored;

  bool get isFullyReady =>
      locationEnabled && foregroundGranted && backgroundGranted && batteryOptimizationIgnored;
}

class PresenceService {
  PresenceService._();
  static final PresenceService instance = PresenceService._();
  static const MethodChannel _watchdogChannel = MethodChannel('ph.edu.evsu.performa_cos/updater');

  bool _configured = false;

  Future<void> _armNativeWatchdog() async {
    if (!_isAndroidNative) return;
    try {
      await _watchdogChannel.invokeMethod('armPresenceWatchdog');
    } catch (_) {}
  }

  Future<void> _cancelNativeWatchdog() async {
    if (!_isAndroidNative) return;
    try {
      await _watchdogChannel.invokeMethod('cancelPresenceWatchdog');
    } catch (_) {}
  }

  Stream<Map<String, dynamic>?> get onPresenceUpdated {
    if (!_isAndroidNative) return const Stream.empty();
    return FlutterBackgroundService().on('presenceUpdated');
  }

  Future<void> ensureConfigured() async {
    if (!_isAndroidNative || _configured) return;
    final service = FlutterBackgroundService();
    await service.configure(
      androidConfiguration: AndroidConfiguration(
        onStart: onPresenceServiceStart,
        autoStart: false,
        autoStartOnBoot: true,
        isForegroundMode: true,
        initialNotificationTitle: 'Performa-COS Presence Monitor',
        initialNotificationContent: 'Movement-aware campus monitoring (Shift start – 5:30 PM PHT)',
        foregroundServiceNotificationId: 8814,
        foregroundServiceTypes: [AndroidForegroundType.location],
      ),
      iosConfiguration: IosConfiguration(autoStart: false),
    );
    _configured = true;
  }

  Future<void> syncTodayStatus(Map<String, dynamic>? today) async {
    if (today == null) return;
    final prefs = await SharedPreferences.getInstance();
    final todayIso = phtIsoDate(currentPhtNow());

    final shiftMap = today['shift'] is Map ? Map<String, dynamic>.from(today['shift'] as Map) : null;
    final isMaint = (shiftMap?['shift_type'] ?? '').toString().toUpperCase() == 'MAINTENANCE';
    await prefs.setBool(_kIsMaintenanceKey, isMaint);

    final monWin = today['monitoring_window'] is Map
        ? Map<String, dynamic>.from(today['monitoring_window'] as Map)
        : null;
    final dutyMode = (today['duty_mode'] ?? monWin?['duty_mode'] ?? '').toString().toUpperCase();
    final timedOut = today['has_timed_out'] == true;
    final activeOt = !timedOut &&
        (monWin?['has_active_overtime'] == true ||
            dutyMode == 'OVERTIME' ||
            dutyMode == 'WEEKEND_HOLIDAY');

    if (activeOt) {
      await prefs.setString(_kActiveOvertimeDateKey, todayIso);
    } else if (prefs.getString(_kActiveOvertimeDateKey) == todayIso) {
      await prefs.remove(_kActiveOvertimeDateKey);
    }

    if (today['has_approved_makeup_duty'] == true) {
      await prefs.setString(_kMakeupDateKey, todayIso);
    } else if (prefs.getString(_kMakeupDateKey) == todayIso) {
      await prefs.remove(_kMakeupDateKey);
    }
    if (today['is_work_suspended'] == true) {
      await prefs.setString(_kHolidaySuspendedDateKey, todayIso);
    } else if (prefs.getString(_kHolidaySuspendedDateKey) == todayIso) {
      await prefs.remove(_kHolidaySuspendedDateKey);
    }
    await prefs.setBool(_kContractInactiveKey, today['is_contract_active'] == false);
    if (today['has_timed_in'] == true) {
      await prefs.setString(_kHasTimedInDateKey, todayIso);
    }
    if (today['dar_submitted'] == true) {
      await prefs.setString(_kDarSubmittedDateKey, todayIso);
    } else if (prefs.getString(_kDarSubmittedDateKey) == todayIso) {
      await prefs.remove(_kDarSubmittedDateKey);
    }

    final stateStr = (today['presence_state'] ?? '').toString();
    if (stateStr == 'on_campus' || stateStr == 'off_campus' || stateStr == 'not_detected') {
      await prefs.setString(_kLastStateKey, stateStr);
    }
  }

  Future<void> markDarSubmittedToday() async {
    final prefs = await SharedPreferences.getInstance();
    final todayIso = phtIsoDate(currentPhtNow());
    await prefs.setString(_kDarSubmittedDateKey, todayIso);
    if (_isAndroidNative) {
      await LocalNotificationsService.instance.cancel(LocalNotificationsService.darReminderNotifId);
    }
  }

  Future<void> activateOvertimeTrackingToday(String todayIso) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_kActiveOvertimeDateKey, todayIso);
    await prefs.setString(_kLastStateKey, 'on_campus');
    if (_isAndroidNative) {
      final service = FlutterBackgroundService();
      if (await service.isRunning()) {
        service.invoke('checkNow');
      } else {
        await startIfEligible(triggerCheckIfRunning: true);
      }
    }
  }

  Future<void> recordWeekendDismissedToday(String todayIso) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_kWeekendDismissedDateKey, todayIso);
  }

  Future<void> recordManualPingOutcome(Map<String, dynamic> pingResponse) async {
    final prefs = await SharedPreferences.getInstance();
    final stateStr = (pingResponse['presence_state'] ?? '').toString();
    if (stateStr == 'on_campus' || stateStr == 'off_campus' || stateStr == 'not_detected') {
      await prefs.setString(_kLastStateKey, stateStr);
    }
    await prefs.setString(_kLastPingIsoKey, DateTime.now().toUtc().toIso8601String());
    if (stateStr != 'on_campus') {
      await prefs.remove(_kLastPingLatKey);
      await prefs.remove(_kLastPingLngKey);
    }
    if (pingResponse['duty_completed'] == true) {
      await prefs.remove(_kActiveOvertimeDateKey);
      await prefs.remove(_kMakeupDateKey);
    }
  }

  Future<PresencePermissionStatus> checkPermissions() async {
    if (!_isAndroidNative) {
      return const PresencePermissionStatus(
        locationEnabled: true,
        foregroundGranted: true,
        backgroundGranted: true,
        notificationsGranted: true,
        batteryOptimizationIgnored: true,
      );
    }
    final locEnabled = await Geolocator.isLocationServiceEnabled();
    final fg = await Permission.locationWhenInUse.status;
    final bg = await Permission.locationAlways.status;
    final notif = await Permission.notification.status;
    final batt = await Permission.ignoreBatteryOptimizations.status;
    return PresencePermissionStatus(
      locationEnabled: locEnabled,
      foregroundGranted: fg.isGranted,
      backgroundGranted: bg.isGranted,
      notificationsGranted: notif.isGranted,
      batteryOptimizationIgnored: batt.isGranted,
    );
  }

  Future<PresencePermissionStatus> requestPermissionsAndStart() async {
    if (!_isAndroidNative) return checkPermissions();

    await Permission.notification.request();
    final fg = await Permission.locationWhenInUse.request();
    if (fg.isGranted) {
      await Permission.locationAlways.request();
    }
    await Permission.ignoreBatteryOptimizations.request();

    final status = await checkPermissions();
    if (status.foregroundGranted) {
      await startIfEligible(triggerCheckIfRunning: true);
    }
    return status;
  }

  Future<void> startIfEligible({bool triggerCheckIfRunning = false}) async {
    if (!_isAndroidNative) return;
    await ensureConfigured();
    final fg = await Permission.locationWhenInUse.status;
    if (!fg.isGranted) return;
    final service = FlutterBackgroundService();
    final running = await service.isRunning();
    if (!running) {
      await service.startService();
    } else if (triggerCheckIfRunning) {
      service.invoke('checkNow');
    }
    await _armNativeWatchdog();
  }

  Future<void> pauseForUpdate() async {
    if (!_isAndroidNative) return;
    final service = FlutterBackgroundService();
    if (await service.isRunning()) {
      service.invoke('stopService');
    }
  }

  Future<void> stopMonitoring() async {
    await _cancelNativeWatchdog();
    await pauseForUpdate();
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove(_kLastStateKey);
    await prefs.remove(_kLastPingIsoKey);
    await prefs.remove(_kLastPingLatKey);
    await prefs.remove(_kLastPingLngKey);
    await prefs.remove(_kActiveOvertimeDateKey);
  }
}
