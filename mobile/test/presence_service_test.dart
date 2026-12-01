import 'package:flutter_test/flutter_test.dart';
import 'package:performa_cos/services/presence_service.dart';

void main() {
  group('PresenceService schedule window (6 AM - 6 PM PHT; 10 PM Make-Up)', () {
    test('allows regular weekday 6:00 AM to 5:59 PM PHT', () {
      final monMorning = DateTime(2026, 11, 30, 6, 0); // Monday 6:00 AM
      final monClose = DateTime(2026, 11, 30, 17, 59);
      final monStopped = DateTime(2026, 11, 30, 18, 0);

      expect(
        isWithinMonitoringWindow(
          phtNow: monMorning,
          hasApprovedMakeupToday: false,
          isHolidaySuspendedToday: false,
          contractInactive: false,
        ),
        isTrue,
      );
      expect(
        isWithinMonitoringWindow(
          phtNow: monClose,
          hasApprovedMakeupToday: false,
          isHolidaySuspendedToday: false,
          contractInactive: false,
        ),
        isTrue,
      );
      expect(
        isWithinMonitoringWindow(
          phtNow: monStopped,
          hasApprovedMakeupToday: false,
          isHolidaySuspendedToday: false,
          contractInactive: false,
        ),
        isFalse,
      );
    });

    test('extends to 10:00 PM PHT and unlocks weekends only when Make-Up Duty is approved', () {
      final satNoon = DateTime(2026, 12, 5, 12, 0); // Saturday
      final monEvening = DateTime(2026, 11, 30, 20, 30);

      expect(
        isWithinMonitoringWindow(
          phtNow: satNoon,
          hasApprovedMakeupToday: false,
          isHolidaySuspendedToday: false,
          contractInactive: false,
        ),
        isFalse,
      );
      expect(
        isWithinMonitoringWindow(
          phtNow: satNoon,
          hasApprovedMakeupToday: true,
          isHolidaySuspendedToday: false,
          contractInactive: false,
        ),
        isTrue,
      );
      expect(
        isWithinMonitoringWindow(
          phtNow: monEvening,
          hasApprovedMakeupToday: true,
          isHolidaySuspendedToday: false,
          contractInactive: false,
        ),
        isTrue,
      );
    });

    test('pauses when COS contract is inactive', () {
      expect(
        isWithinMonitoringWindow(
          phtNow: DateTime(2026, 11, 30, 9, 0),
          hasApprovedMakeupToday: false,
          isHolidaySuspendedToday: false,
          contractInactive: true,
        ),
        isFalse,
      );
    });
  });

  group('Smart diffing to protect Render & Supabase Free Tiers', () {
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

    test('throttles steady on-campus pings to 15-minute heartbeat with jitter margin', () {
      expect(
        shouldDispatchPresencePing(
          previousState: 'on_campus',
          nextState: 'on_campus',
          lastPingUtc: now.subtract(const Duration(minutes: 10)),
          nowUtc: now,
        ),
        isFalse,
      );
      expect(
        shouldDispatchPresencePing(
          previousState: 'on_campus',
          nextState: 'on_campus',
          lastPingUtc: now.subtract(const Duration(minutes: 14, seconds: 20)),
          nowUtc: now,
        ),
        isTrue,
      );
      expect(
        shouldDispatchPresencePing(
          previousState: 'on_campus',
          nextState: 'on_campus',
          lastPingUtc: now.subtract(const Duration(minutes: 15)),
          nowUtc: now,
        ),
        isTrue,
      );
    });
  });
}
