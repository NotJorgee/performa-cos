import 'package:flutter_test/flutter_test.dart';
import 'package:performa_cos/services/presence_service.dart';

void main() {
  group('PresenceService shift-matched schedule window (Wave 3)', () {
    test('Regular shift starts 7:45 AM and Maintenance starts 6:45 AM, ending at 5:30 PM', () {
      final regularBefore = DateTime(2026, 11, 30, 7, 44);
      final regularStart = DateTime(2026, 11, 30, 7, 45);
      final regularActive = DateTime(2026, 11, 30, 17, 29);
      final regularStop = DateTime(2026, 11, 30, 17, 30);
      final maintBefore = DateTime(2026, 11, 30, 6, 44);
      final maintStart = DateTime(2026, 11, 30, 6, 45);

      expect(
        isWithinMonitoringWindow(
          phtNow: regularBefore,
          isHolidaySuspendedToday: false,
          contractInactive: false,
          isMaintenance: false,
        ),
        isFalse,
      );
      expect(
        isWithinMonitoringWindow(
          phtNow: regularStart,
          isHolidaySuspendedToday: false,
          contractInactive: false,
          isMaintenance: false,
        ),
        isTrue,
      );
      expect(
        isWithinMonitoringWindow(
          phtNow: regularActive,
          isHolidaySuspendedToday: false,
          contractInactive: false,
          isMaintenance: false,
        ),
        isTrue,
      );
      expect(
        isWithinMonitoringWindow(
          phtNow: regularStop,
          isHolidaySuspendedToday: false,
          contractInactive: false,
          isMaintenance: false,
        ),
        isFalse,
      );
      expect(
        isWithinMonitoringWindow(
          phtNow: maintBefore,
          isHolidaySuspendedToday: false,
          contractInactive: false,
          isMaintenance: true,
        ),
        isFalse,
      );
      expect(
        isWithinMonitoringWindow(
          phtNow: maintStart,
          isHolidaySuspendedToday: false,
          contractInactive: false,
          isMaintenance: true,
        ),
        isTrue,
      );
    });

    test('Overtime / Weekend Duty has unlimited exit window without time hard cap', () {
      final satNoon = DateTime(2026, 12, 5, 12, 0); // Saturday
      final monLateNight = DateTime(2026, 11, 30, 23, 15);

      expect(
        isWithinMonitoringWindow(
          phtNow: satNoon,
          isHolidaySuspendedToday: false,
          contractInactive: false,
          hasActiveOvertimeToday: false,
        ),
        isFalse,
      );
      expect(
        isWithinMonitoringWindow(
          phtNow: satNoon,
          isHolidaySuspendedToday: false,
          contractInactive: false,
          hasActiveOvertimeToday: true,
        ),
        isTrue,
      );
      expect(
        isWithinMonitoringWindow(
          phtNow: monLateNight,
          isHolidaySuspendedToday: false,
          contractInactive: false,
          hasActiveOvertimeToday: true,
        ),
        isTrue,
      );
      expect(
        shouldWatchWeekendEntry(
          phtNow: satNoon,
          isHolidaySuspendedToday: false,
          contractInactive: false,
          hasActiveOvertimeToday: false,
          hasDismissedWeekendToday: false,
        ),
        isTrue,
      );
      expect(
        shouldWatchWeekendEntry(
          phtNow: satNoon,
          isHolidaySuspendedToday: false,
          contractInactive: false,
          hasActiveOvertimeToday: false,
          hasDismissedWeekendToday: true,
        ),
        isFalse,
      );
    });

    test('triggers 5:15 PM Overtime prompt only while still on campus before 5:30 PM', () {
      expect(
        shouldTriggerOvertimePrompt(
          phtNow: DateTime(2026, 11, 30, 17, 14),
          currentState: 'on_campus',
          isHolidaySuspendedToday: false,
          contractInactive: false,
          hasActiveOvertimeToday: false,
          alreadyAnsweredToday: false,
        ),
        isFalse,
      );
      expect(
        shouldTriggerOvertimePrompt(
          phtNow: DateTime(2026, 11, 30, 17, 15),
          currentState: 'on_campus',
          isHolidaySuspendedToday: false,
          contractInactive: false,
          hasActiveOvertimeToday: false,
          alreadyAnsweredToday: false,
        ),
        isTrue,
      );
      expect(
        shouldTriggerOvertimePrompt(
          phtNow: DateTime(2026, 11, 30, 17, 20),
          currentState: 'off_campus',
          isHolidaySuspendedToday: false,
          contractInactive: false,
          hasActiveOvertimeToday: false,
          alreadyAnsweredToday: false,
        ),
        isFalse,
      );
    });

    test('pauses when COS contract is inactive', () {
      expect(
        isWithinMonitoringWindow(
          phtNow: DateTime(2026, 11, 30, 9, 0),
          isHolidaySuspendedToday: false,
          contractInactive: true,
        ),
        isFalse,
      );
    });
  });

  group('Movement-first smart diffing (30m distanceFilter + 15m stationary keep-alive)', () {
    final now = DateTime.utc(2026, 11, 30, 1, 0);

    test('skips pinging when user remains untouched off-campus', () {
      expect(
        shouldDispatchPresencePing(
          previousState: 'not_detected',
          nextState: 'off_campus',
          lastPingUtc: null,
          nowUtc: now,
        ),
        isFalse,
      );
      expect(
        shouldDispatchPresencePing(
          previousState: 'off_campus',
          nextState: 'off_campus',
          lastPingUtc: now.subtract(const Duration(minutes: 60)),
          nowUtc: now,
        ),
        isFalse,
      );
    });

    test('pings immediately on entry and exit transitions', () {
      expect(
        shouldDispatchPresencePing(
          previousState: 'off_campus',
          nextState: 'on_campus',
          lastPingUtc: now.subtract(const Duration(minutes: 5)),
          nowUtc: now,
        ),
        isTrue,
      );
      expect(
        shouldDispatchPresencePing(
          previousState: 'on_campus',
          nextState: 'off_campus',
          lastPingUtc: now.subtract(const Duration(minutes: 5)),
          nowUtc: now,
        ),
        isTrue,
      );
    });

    test('pings immediately inside campus after >= 30m movement (post 15s debounce), throttles stationary to 15m', () {
      // Stationary (same coords, only 2m elapsed) -> skip
      expect(
        shouldDispatchPresencePing(
          previousState: 'on_campus',
          nextState: 'on_campus',
          lastPingUtc: now.subtract(const Duration(minutes: 2)),
          nowUtc: now,
          lastPingLat: 11.0065,
          lastPingLng: 124.6075,
          currentLat: 11.00652,
          currentLng: 124.60752,
        ),
        isFalse,
      );
      // Moved ~55m across campus after 2m -> immediate movement ping
      expect(
        shouldDispatchPresencePing(
          previousState: 'on_campus',
          nextState: 'on_campus',
          lastPingUtc: now.subtract(const Duration(minutes: 2)),
          nowUtc: now,
          lastPingLat: 11.0065,
          lastPingLng: 124.6075,
          currentLat: 11.0070,
          currentLng: 124.6075,
        ),
        isTrue,
      );
      // Stationary keep-alive at 14m20s -> ping before 20m Lost Signal threshold
      expect(
        shouldDispatchPresencePing(
          previousState: 'on_campus',
          nextState: 'on_campus',
          lastPingUtc: now.subtract(const Duration(minutes: 14, seconds: 20)),
          nowUtc: now,
        ),
        isTrue,
      );
    });
  });
}
