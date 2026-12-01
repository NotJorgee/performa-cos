import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:shared_preferences/shared_preferences.dart';

const kAfterHoursPromptDateKey = 'after_hours_prompt_date_v1';
const kAfterHoursPromptTypeKey = 'after_hours_prompt_type_v1'; // 'overtime' | 'weekend_holiday'
const kAfterHoursPromptSiteKey = 'after_hours_prompt_site_v1';
const kAfterHoursPromptDetectedIsoKey = 'after_hours_prompt_detected_iso_v1';
const kAfterHoursPromptLatKey = 'after_hours_prompt_lat_v1';
const kAfterHoursPromptLngKey = 'after_hours_prompt_lng_v1';
const kAfterHoursPromptAccKey = 'after_hours_prompt_acc_v1';
const kAfterHoursAnsweredDateKey = 'after_hours_answered_date_v1';
const kAfterHoursNotifiedDateKey = 'after_hours_notified_date_v1';

class AfterHoursPromptData {
  const AfterHoursPromptData({
    required this.dateIso,
    required this.type,
    required this.siteName,
    required this.detectedAtIso,
    this.latitude,
    this.longitude,
    this.accuracy,
  });

  final String dateIso;
  final String type; // 'overtime' | 'weekend_holiday'
  final String siteName;
  final String detectedAtIso;
  final double? latitude;
  final double? longitude;
  final double? accuracy;
}

class AfterHoursService {
  AfterHoursService._();
  static final AfterHoursService instance = AfterHoursService._();

  static const int _notificationId = 8815;
  static const String _channelId = 'performacos_after_hours';
  static const String _channelName = 'After-Hours & Weekend Campus Verification';

  final FlutterLocalNotificationsPlugin _plugin = FlutterLocalNotificationsPlugin();
  final StreamController<String> _tapController = StreamController<String>.broadcast();
  bool _initialized = false;

  bool get _isAndroid => !kIsWeb && defaultTargetPlatform == TargetPlatform.android;

  Stream<String> get onNotificationTap => _tapController.stream;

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
        Future<void>.delayed(const Duration(milliseconds: 350), () {
          _tapController.add(payload);
        });
      }
    }
    _initialized = true;
  }

  Future<void> triggerLocalPrompt({
    required String dateIso,
    required String type,
    required String siteName,
    required String detectedAtIso,
    required double latitude,
    required double longitude,
    required double accuracy,
  }) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.reload();
    if (prefs.getString(kAfterHoursAnsweredDateKey) == dateIso) return;
    if (prefs.getString(kAfterHoursNotifiedDateKey) == dateIso &&
        prefs.getString(kAfterHoursPromptTypeKey) == type) {
      return;
    }

    await prefs.setString(kAfterHoursPromptDateKey, dateIso);
    await prefs.setString(kAfterHoursPromptTypeKey, type);
    await prefs.setString(kAfterHoursPromptSiteKey, siteName);
    await prefs.setString(kAfterHoursPromptDetectedIsoKey, detectedAtIso);
    await prefs.setDouble(kAfterHoursPromptLatKey, latitude);
    await prefs.setDouble(kAfterHoursPromptLngKey, longitude);
    await prefs.setDouble(kAfterHoursPromptAccKey, accuracy);
    await prefs.setString(kAfterHoursNotifiedDateKey, dateIso);

    if (!_isAndroid) return;
    await init(backgroundIsolate: true);

    final isWeekend = type == 'weekend_holiday';
    final title = isWeekend
        ? 'Detected at $siteName (Weekend / Holiday)'
        : 'Still at $siteName past 5:00 PM';
    final body = isWeekend
        ? 'Tap to confirm if you are intentionally on campus for duty or just passing by.'
        : 'Tap to let PerformaCOS know if you are working Overtime or just finishing your shift.';

    const androidDetails = AndroidNotificationDetails(
      _channelId,
      _channelName,
      channelDescription: 'Prompts for post-shift Overtime or Weekend/Holiday campus verification.',
      importance: Importance.high,
      priority: Priority.high,
      icon: '@drawable/ic_bg_service_small',
    );
    await _plugin.show(
      _notificationId,
      title,
      body,
      const NotificationDetails(android: androidDetails),
      payload: type,
    );
  }

  Future<AfterHoursPromptData?> getPendingPrompt(String todayPhtIso) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.reload();
    final dateIso = prefs.getString(kAfterHoursPromptDateKey);
    final type = prefs.getString(kAfterHoursPromptTypeKey);
    if (dateIso != todayPhtIso || type == null || type.isEmpty) return null;
    if (prefs.getString(kAfterHoursAnsweredDateKey) == todayPhtIso) return null;

    return AfterHoursPromptData(
      dateIso: dateIso!,
      type: type,
      siteName: prefs.getString(kAfterHoursPromptSiteKey) ?? 'EVSU Campus',
      detectedAtIso: prefs.getString(kAfterHoursPromptDetectedIsoKey) ?? '',
      latitude: prefs.getDouble(kAfterHoursPromptLatKey),
      longitude: prefs.getDouble(kAfterHoursPromptLngKey),
      accuracy: prefs.getDouble(kAfterHoursPromptAccKey),
    );
  }

  Future<void> markAnsweredToday(String todayPhtIso) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(kAfterHoursAnsweredDateKey, todayPhtIso);
    await prefs.remove(kAfterHoursPromptDateKey);
    await prefs.remove(kAfterHoursPromptTypeKey);
    if (_isAndroid) {
      try {
        await _plugin.cancel(_notificationId);
      } catch (_) {}
    }
  }
}
