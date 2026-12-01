import 'dart:async';
import 'dart:convert';
import 'dart:ui';

import 'package:flutter/foundation.dart';
import 'package:flutter_background_service/flutter_background_service.dart';
import 'package:geolocator/geolocator.dart';
import 'package:permission_handler/permission_handler.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../utils/geofence.dart';
import 'api.dart';

const _kCachedCampusesKey = 'presence_cached_campuses_v1';
const _kCachedCampusesTsKey = 'presence_cached_campuses_ts_v1';
const _kLastStateKey = 'presence_last_state_v1';
const _kLastPingIsoKey = 'presence_last_ping_iso_v1';
const _kMakeupDateKey = 'presence_makeup_date_v1';
const _kHolidaySuspendedDateKey = 'presence_holiday_suspended_date_v1';
const _kContractInactiveKey = 'presence_contract_inactive_v1';
const _kLastNotifSignatureKey = 'presence_last_notif_sig_v1';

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

const int monitorStartHourPht = 6;
const int monitorEndHourPht = 18;
const int monitorMakeupEndHourPht = 22;
const Duration presenceCheckInterval = Duration(minutes: 5);
const Duration insideCampusHeartbeat = Duration(minutes: 15);
const Duration _heartbeatJitterMargin = Duration(seconds: 45);

bool get _isAndroidNative => !kIsWeb && defaultTargetPlatform == TargetPlatform.android;

DateTime currentPhtNow() => DateTime.now().toUtc().add(const Duration(hours: 8));

String phtIsoDate(DateTime pht) =>
    '${pht.year.toString().padLeft(4, '0')}-${pht.month.toString().padLeft(2, '0')}-${pht.day.toString().padLeft(2, '0')}';

/// Pure schedule check so unit tests and the background isolate share identical window rules.
bool isWithinMonitoringWindow({
  required DateTime phtNow,
  required bool hasApprovedMakeupToday,
  required bool isHolidaySuspendedToday,
  required bool contractInactive,
}) {
  if (contractInactive) return false;
  final isWeekend = phtNow.weekday == DateTime.saturday || phtNow.weekday == DateTime.sunday;
  if ((isWeekend || isHolidaySuspendedToday) && !hasApprovedMakeupToday) {
    return false;
  }
  final mins = phtNow.hour * 60 + phtNow.minute;
  final startMins = monitorStartHourPht * 60;
  final endMins = (hasApprovedMakeupToday ? monitorMakeupEndHourPht : monitorEndHourPht) * 60;
  return mins >= startMins && mins < endMins;
}

/// Pure network-saving diff decision:
/// - Ping immediately on transitions (`off_campus <-> on_campus`, or initial campus entry).
/// - Avoid pinging when untouched `not_detected -> off_campus` so off-campus mornings don't waste server calls.
/// - Ping every 15 minutes while remaining inside campus boundaries (with a 45s jitter margin so 5m ticks never miss the 20m Lost Signal window).
bool shouldDispatchPresencePing({
  required String previousState,
  required String nextState,
  required DateTime? lastPingUtc,
  required DateTime nowUtc,
}) {
  if (nextState == 'on_campus') {
    if (previousState != 'on_campus') return true;
    if (lastPingUtc == null) return true;
    return nowUtc.difference(lastPingUtc) >= (insideCampusHeartbeat - _heartbeatJitterMargin);
  }
  // Exited campus after previously being detected on campus -> transition ping (wipes live GPS on backend)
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

Future<void> _executeBackgroundCheck(ServiceInstance service) async {
  final prefs = await SharedPreferences.getInstance();
  await prefs.reload();
  await Api.instance.loadSession();

  final user = Api.instance.storedUser;
  if (Api.instance.token == null || user == null || user['role'] != cosEmployeeRole) {
    if (service is AndroidServiceInstance) {
      await service.stopSelf();
    }
    return;
  }

  final pht = currentPhtNow();
  final todayIso = phtIsoDate(pht);
  final hasMakeup = prefs.getString(_kMakeupDateKey) == todayIso;
  final isHolidaySuspended = prefs.getString(_kHolidaySuspendedDateKey) == todayIso;
  final contractInactive = prefs.getBool(_kContractInactiveKey) ?? false;

  if (!isWithinMonitoringWindow(
    phtNow: pht,
    hasApprovedMakeupToday: hasMakeup,
    isHolidaySuspendedToday: isHolidaySuspended,
    contractInactive: contractInactive,
  )) {
    final prevState = prefs.getString(_kLastStateKey) ?? 'not_detected';
    if (prevState == 'on_campus') {
      await prefs.setString(_kLastStateKey, 'off_campus');
    }
    await _setForegroundNoticeIfChanged(
      service,
      prefs,
      title: 'Performa-COS Presence Monitor',
      content: contractInactive
          ? 'Off duty — inactive COS contract term'
          : 'Off duty — paused until next workday',
    );
    return;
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
    return;
  }

  // Acquire GPS position and cached geofences in parallel so indoor Wi-Fi fixes & custom polygons resolve fast
  final results = await Future.wait<dynamic>([
    _acquireBackgroundPosition(),
    _loadCachedCampuses(prefs),
  ]);
  final pos = results[0] as Position?;
  final campuses = results[1] as List<Campus>;

  if (pos == null) return;

  final geo = verifyCoordinatesAgainstCampuses(pos.latitude, pos.longitude, campuses);
  final nextState = geo.isValid ? 'on_campus' : 'off_campus';
  final prevState = prefs.getString(_kLastStateKey) ?? 'not_detected';
  final lastPingStr = prefs.getString(_kLastPingIsoKey);
  final lastPingUtc = lastPingStr != null ? DateTime.tryParse(lastPingStr) : null;
  final nowUtc = DateTime.now().toUtc();

  if (shouldDispatchPresencePing(
    previousState: prevState,
    nextState: nextState,
    lastPingUtc: lastPingUtc,
    nowUtc: nowUtc,
  )) {
    try {
      await Api.instance.presencePing(
        pos.latitude,
        pos.longitude,
        accuracy: pos.accuracy,
        source: 'auto',
      );
      await prefs.setString(_kLastStateKey, nextState);
      await prefs.setString(_kLastPingIsoKey, nowUtc.toIso8601String());
      service.invoke('presenceUpdated', {
        'presence_state': nextState,
        'geofence_site': geo.verifiedCampus?.name,
      });
    } catch (_) {
      // Retain previous state so transition retries cleanly on the next 5-minute check
    }
  }

  final siteLabel = geo.verifiedCampus?.name ?? 'EVSU Campus';
  await _setForegroundNoticeIfChanged(
    service,
    prefs,
    title: 'Performa-COS Presence Monitor Active',
    content: geo.isValid
        ? 'On Campus ($siteLabel)'
        : 'Off Campus · RA 10173 Privacy Guard Active',
  );
}

@pragma('vm:entry-point')
Future<void> onPresenceServiceStart(ServiceInstance service) async {
  DartPluginRegistrant.ensureInitialized();
  final prefs = await SharedPreferences.getInstance();
  await prefs.remove(_kLastNotifSignatureKey);

  Timer? periodic;
  bool checking = false;

  Future<void> runTick() async {
    if (checking) return;
    checking = true;
    try {
      await _executeBackgroundCheck(service);
    } finally {
      checking = false;
    }
  }

  service.on('stopService').listen((_) async {
    periodic?.cancel();
    await service.stopSelf();
  });

  service.on('checkNow').listen((_) {
    unawaited(runTick());
  });

  // Immediate check shortly after start, then every 5 minutes
  unawaited(runTick());
  periodic = Timer.periodic(presenceCheckInterval, (_) {
    unawaited(runTick());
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

  bool _configured = false;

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
        initialNotificationContent: 'Monitoring campus presence (6:00 AM – 6:00 PM PHT)',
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

    final stateStr = (today['presence_state'] ?? '').toString();
    if (stateStr == 'on_campus' || stateStr == 'off_campus' || stateStr == 'not_detected') {
      await prefs.setString(_kLastStateKey, stateStr);
    }
  }

  Future<void> recordManualPingOutcome(Map<String, dynamic> pingResponse) async {
    final prefs = await SharedPreferences.getInstance();
    final stateStr = (pingResponse['presence_state'] ?? '').toString();
    if (stateStr == 'on_campus' || stateStr == 'off_campus' || stateStr == 'not_detected') {
      await prefs.setString(_kLastStateKey, stateStr);
    }
    await prefs.setString(_kLastPingIsoKey, DateTime.now().toUtc().toIso8601String());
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
  }

  Future<void> pauseForUpdate() async {
    if (!_isAndroidNative) return;
    final service = FlutterBackgroundService();
    if (await service.isRunning()) {
      service.invoke('stopService');
    }
  }

  Future<void> stopMonitoring() async {
    await pauseForUpdate();
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove(_kLastStateKey);
    await prefs.remove(_kLastPingIsoKey);
  }
}
