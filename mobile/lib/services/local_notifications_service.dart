import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:shared_preferences/shared_preferences.dart';

const _kNotifSeededUserKey = 'local_notif_seeded_user_v1';
const _kNotifSeenIdsKey = 'local_notif_seen_ids_v1';
const _kArrivedNotifDateKey = 'local_notif_arrived_date_v1';
const _kLeftNotifDateKey = 'local_notif_left_date_v1';
const _kDarReminderDateKey = 'local_notif_dar_date_v1';
const _kUpdateNotifBuildKey = 'local_notif_update_build_v1';

/// Pure rule: triggers the daily DAR reminder between 4:45 PM and 5:20 PM PHT on active workdays
/// if the employee arrived on campus today and has not yet submitted a DAR.
bool shouldTriggerDarReminder({
  required DateTime phtNow,
  required bool hasTimedInToday,
  required bool darSubmittedToday,
  required bool alreadySentToday,
  required bool isHolidaySuspendedToday,
  required bool contractInactive,
}) {
  if (contractInactive || isHolidaySuspendedToday) return false;
  final isWeekend = phtNow.weekday == DateTime.saturday || phtNow.weekday == DateTime.sunday;
  if (isWeekend) return false;
  if (!hasTimedInToday || darSubmittedToday || alreadySentToday) return false;

  final mins = phtNow.hour * 60 + phtNow.minute;
  const startMins = 16 * 60 + 45; // 4:45 PM
  const endMins = 17 * 60 + 20; // 5:20 PM
  return mins >= startMins && mins < endMins;
}

/// Filters `/api/notifications` rows down to newly arrived unread notifications.
/// On initial seed for a user, ignores historical items older than 2 hours so users aren't spammed
/// with weeks of old unread notices when updating or logging in.
List<Map<String, dynamic>> selectNewUnreadNotifications({
  required List<Map<String, dynamic>> items,
  required Set<int> seenIds,
  required bool isFirstSeedForUser,
  required DateTime nowUtc,
}) {
  final fresh = <Map<String, dynamic>>[];
  for (final item in items) {
    final rawId = item['id'];
    final id = rawId is num ? rawId.toInt() : int.tryParse('$rawId');
    if (id == null || seenIds.contains(id)) continue;
    if (item['unread'] != true) continue;

    if (isFirstSeedForUser) {
      final rawTs = item['createdAt']?.toString();
      final created = rawTs != null ? DateTime.tryParse(rawTs)?.toUtc() : null;
      if (created == null || nowUtc.difference(created) > const Duration(hours: 2)) {
        continue;
      }
    }
    fresh.add(item);
  }
  return fresh.reversed.toList();
}

/// Maps backend `actionView` strings (which may carry query params) into mobile screen names.
String normalizeNotificationRoute(String? rawView) {
  if (rawView == null || rawView.trim().isEmpty) return 'dashboard';
  final base = rawView.trim().split('?').first;
  return base.isEmpty ? 'dashboard' : base;
}

class LocalNotificationsService {
  LocalNotificationsService._();
  static final LocalNotificationsService instance = LocalNotificationsService._();

  static const String alertsChannelId = 'performacos_general_alerts';
  static const String alertsChannelName = 'Approvals, Contracts & Announcements';
  static const String presenceChannelId = 'performacos_presence_events';
  static const String presenceChannelName = 'Campus Arrival & Daily Reminders';

  static const int arrivedNotifId = 8820;
  static const int leftNotifId = 8821;
  static const int darReminderNotifId = 8822;
  static const int updateReadyNotifId = 8823;

  final FlutterLocalNotificationsPlugin _plugin = FlutterLocalNotificationsPlugin();
  final StreamController<String> _tapController = StreamController<String>.broadcast();
  bool _initialized = false;
  String? _pendingLaunchPayload;

  bool get _isAndroid => !kIsWeb && defaultTargetPlatform == TargetPlatform.android;

  Stream<String> get onNotificationTap => _tapController.stream;

  String? consumePendingLaunchPayload() {
    final p = _pendingLaunchPayload;
    _pendingLaunchPayload = null;
    return p;
  }

  Future<void> init({bool backgroundIsolate = false}) async {
    if (!_isAndroid || _initialized) return;
    const androidInit = AndroidInitializationSettings('@drawable/ic_bg_service_small');
    const initSettings = InitializationSettings(android: androidInit);
    await _plugin.initialize(
      initSettings,
      onDidReceiveNotificationResponse: (resp) {
        final payload = (resp.payload ?? '').trim();
        if (payload.isNotEmpty) {
          _tapController.add(payload);
        }
      },
    );
    if (!backgroundIsolate) {
      final details = await _plugin.getNotificationAppLaunchDetails();
      final payload = (details?.notificationResponse?.payload ?? '').trim();
      if ((details?.didNotificationLaunchApp ?? false) && payload.isNotEmpty) {
        _pendingLaunchPayload = payload;
        Future<void>.delayed(const Duration(milliseconds: 350), () {
          _tapController.add(payload);
        });
      }
    }
    _initialized = true;
  }

  Future<void> showAlert({
    required int id,
    required String channelId,
    required String channelName,
    String? channelDescription,
    required String title,
    required String body,
    String? payload,
    Importance importance = Importance.defaultImportance,
    Priority priority = Priority.defaultPriority,
  }) async {
    if (!_isAndroid) return;
    await init(backgroundIsolate: true);
    final androidDetails = AndroidNotificationDetails(
      channelId,
      channelName,
      channelDescription: channelDescription,
      importance: importance,
      priority: priority,
      icon: '@drawable/ic_bg_service_small',
      styleInformation: BigTextStyleInformation(body),
    );
    await _plugin.show(
      id,
      title,
      body,
      NotificationDetails(android: androidDetails),
      payload: payload,
    );
  }

  Future<void> cancel(int id) async {
    if (!_isAndroid) return;
    try {
      await _plugin.cancel(id);
    } catch (_) {}
  }

  Future<void> syncBackendNotifications(
    List<Map<String, dynamic>> items, {
    required int userId,
  }) async {
    if (!_isAndroid || items.isEmpty) return;
    final prefs = await SharedPreferences.getInstance();
    await prefs.reload();

    final seededUser = prefs.getInt(_kNotifSeededUserKey);
    final isFirstSeed = seededUser != userId;
    final rawSeen = prefs.getStringList(_kNotifSeenIdsKey) ?? const <String>[];
    final seenIds = isFirstSeed
        ? <int>{}
        : rawSeen.map((e) => int.tryParse(e)).whereType<int>().toSet();

    final toNotify = selectNewUnreadNotifications(
      items: items,
      seenIds: seenIds,
      isFirstSeedForUser: isFirstSeed,
      nowUtc: DateTime.now().toUtc(),
    );

    // Record all fetched IDs in seenIds (keep most recent 250) so older/read alerts never re-fire
    final nextSeen = <int>{
      ...seenIds,
      for (final item in items)
        if (item['id'] is num) (item['id'] as num).toInt(),
    }.toList();
    nextSeen.sort((a, b) => b.compareTo(a));
    if (nextSeen.length > 250) {
      nextSeen.removeRange(250, nextSeen.length);
    }

    await prefs.setInt(_kNotifSeededUserKey, userId);
    await prefs.setStringList(_kNotifSeenIdsKey, nextSeen.map((e) => '$e').toList());

    for (final n in toNotify) {
      final id = (n['id'] as num).toInt();
      final title = (n['title'] ?? 'PerformaCOS Notice').toString().trim();
      final message = (n['message'] ?? '').toString().trim();
      final route = normalizeNotificationRoute(n['actionView']?.toString());
      final category = (n['category'] ?? '').toString();
      final isUrgent = category == 'contract_window_14' ||
          category == 'contract_window_7' ||
          category == 'contract_window_final' ||
          category == 'contract_window_final_hr' ||
          category == 'leave_status';

      await showAlert(
        id: 10000 + (id % 50000),
        channelId: alertsChannelId,
        channelName: alertsChannelName,
        channelDescription: 'Leave approvals, contract notices, evaluations, and system announcements.',
        title: title.isNotEmpty ? title : 'PerformaCOS Notice',
        body: message.isNotEmpty ? message : 'Tap to view inside PerformaCOS.',
        payload: jsonEncode({'kind': 'backend', 'id': id, 'view': route}),
        importance: isUrgent ? Importance.high : Importance.defaultImportance,
        priority: isUrgent ? Priority.high : Priority.defaultPriority,
      );
    }
  }

  Future<void> notifyArrivalOnce({
    required String todayIso,
    required String siteName,
    String? detectedTime,
  }) async {
    if (!_isAndroid) return;
    final prefs = await SharedPreferences.getInstance();
    await prefs.reload();
    if (prefs.getString(_kArrivedNotifDateKey) == todayIso) return;
    await prefs.setString(_kArrivedNotifDateKey, todayIso);

    final when = (detectedTime ?? '').trim().isNotEmpty ? ' at $detectedTime' : '';
    await showAlert(
      id: arrivedNotifId,
      channelId: presenceChannelId,
      channelName: presenceChannelName,
      channelDescription: 'Campus arrival/departure confirmations and daily report reminders.',
      title: 'Arrived at $siteName',
      body: 'Campus presence recorded$when.',
      payload: jsonEncode({'kind': 'nav', 'view': 'employee_attendance'}),
    );
  }

  Future<void> notifyDepartureOnce({
    required String todayIso,
    required String siteName,
    String? leftTime,
  }) async {
    if (!_isAndroid) return;
    final prefs = await SharedPreferences.getInstance();
    await prefs.reload();
    if (prefs.getString(_kLeftNotifDateKey) == todayIso) return;
    await prefs.setString(_kLeftNotifDateKey, todayIso);

    final when = (leftTime ?? '').trim().isNotEmpty ? ' at $leftTime' : '';
    await showAlert(
      id: leftNotifId,
      channelId: presenceChannelId,
      channelName: presenceChannelName,
      channelDescription: 'Campus arrival/departure confirmations and daily report reminders.',
      title: 'Left $siteName',
      body: 'Departure recorded$when. Location tracking has paused for the day.',
      payload: jsonEncode({'kind': 'nav', 'view': 'employee_attendance'}),
    );
  }

  Future<void> notifyDarReminderIfDue({
    required DateTime phtNow,
    required String todayIso,
    required bool hasTimedInToday,
    required bool darSubmittedToday,
    required bool isHolidaySuspendedToday,
    required bool contractInactive,
  }) async {
    if (!_isAndroid) return;
    final prefs = await SharedPreferences.getInstance();
    await prefs.reload();
    final alreadySent = prefs.getString(_kDarReminderDateKey) == todayIso;
    if (!shouldTriggerDarReminder(
      phtNow: phtNow,
      hasTimedInToday: hasTimedInToday,
      darSubmittedToday: darSubmittedToday,
      alreadySentToday: alreadySent,
      isHolidaySuspendedToday: isHolidaySuspendedToday,
      contractInactive: contractInactive,
    )) {
      return;
    }

    await prefs.setString(_kDarReminderDateKey, todayIso);
    await showAlert(
      id: darReminderNotifId,
      channelId: presenceChannelId,
      channelName: presenceChannelName,
      channelDescription: 'Campus arrival/departure confirmations and daily report reminders.',
      title: "Don't forget your Daily Report",
      body: 'You checked in on campus today. Tap here to submit your Daily Accomplishment Report before heading out.',
      payload: jsonEncode({'kind': 'nav', 'view': 'daily_report'}),
      importance: Importance.high,
      priority: Priority.high,
    );
  }

  Future<void> notifyUpdateAvailableOnce({
    required int latestBuild,
    required String latestVersion,
  }) async {
    if (!_isAndroid || latestBuild <= 0) return;
    final prefs = await SharedPreferences.getInstance();
    await prefs.reload();
    if ((prefs.getInt(_kUpdateNotifBuildKey) ?? 0) >= latestBuild) return;
    await prefs.setInt(_kUpdateNotifBuildKey, latestBuild);

    await showAlert(
      id: updateReadyNotifId,
      channelId: alertsChannelId,
      channelName: alertsChannelName,
      title: 'PerformaCOS Update Available (v$latestVersion)',
      body: 'A newer version of PerformaCOS is ready. Tap to open the app and update.',
      payload: jsonEncode({'kind': 'nav', 'view': 'dashboard'}),
    );
  }
}
