import 'package:flutter_test/flutter_test.dart';
import 'package:performa_cos/services/local_notifications_service.dart';

void main() {
  group('Daily DAR reminder schedule (4:45 PM - 5:20 PM PHT weekdays)', () {
    test('triggers on active weekday when checked in and DAR not yet submitted', () {
      expect(
        shouldTriggerDarReminder(
          phtNow: DateTime(2026, 12, 2, 16, 44), // Wednesday 4:44 PM
          hasTimedInToday: true,
          darSubmittedToday: false,
          alreadySentToday: false,
          isHolidaySuspendedToday: false,
          contractInactive: false,
        ),
        isFalse,
      );
      expect(
        shouldTriggerDarReminder(
          phtNow: DateTime(2026, 12, 2, 16, 45), // Wednesday 4:45 PM
          hasTimedInToday: true,
          darSubmittedToday: false,
          alreadySentToday: false,
          isHolidaySuspendedToday: false,
          contractInactive: false,
        ),
        isTrue,
      );
      expect(
        shouldTriggerDarReminder(
          phtNow: DateTime(2026, 12, 2, 17, 20), // Wednesday 5:20 PM
          hasTimedInToday: true,
          darSubmittedToday: false,
          alreadySentToday: false,
          isHolidaySuspendedToday: false,
          contractInactive: false,
        ),
        isFalse,
      );
    });

    test('skips when DAR is already submitted, user never arrived, or already reminded', () {
      expect(
        shouldTriggerDarReminder(
          phtNow: DateTime(2026, 12, 2, 16, 50),
          hasTimedInToday: true,
          darSubmittedToday: true,
          alreadySentToday: false,
          isHolidaySuspendedToday: false,
          contractInactive: false,
        ),
        isFalse,
      );
      expect(
        shouldTriggerDarReminder(
          phtNow: DateTime(2026, 12, 2, 16, 50),
          hasTimedInToday: false,
          darSubmittedToday: false,
          alreadySentToday: false,
          isHolidaySuspendedToday: false,
          contractInactive: false,
        ),
        isFalse,
      );
      expect(
        shouldTriggerDarReminder(
          phtNow: DateTime(2026, 12, 2, 16, 50),
          hasTimedInToday: true,
          darSubmittedToday: false,
          alreadySentToday: true,
          isHolidaySuspendedToday: false,
          contractInactive: false,
        ),
        isFalse,
      );
    });
  });

  group('Backend alert deduplication and route normalization', () {
    final nowUtc = DateTime.utc(2026, 12, 2, 4, 30);

    test('suppresses old historical backlog on initial seed while firing recent and new alerts', () {
      final items = [
        {
          'id': 103,
          'title': 'Leave Approved',
          'unread': true,
          'createdAt': nowUtc.subtract(const Duration(minutes: 10)).toIso8601String(),
        },
        {
          'id': 102,
          'title': 'Old Notice',
          'unread': true,
          'createdAt': nowUtc.subtract(const Duration(hours: 6)).toIso8601String(),
        },
        {
          'id': 101,
          'title': 'Already Read',
          'unread': false,
          'createdAt': nowUtc.subtract(const Duration(minutes: 2)).toIso8601String(),
        },
      ];

      final firstSeed = selectNewUnreadNotifications(
        items: items,
        seenIds: <int>{},
        isFirstSeedForUser: true,
        nowUtc: nowUtc,
      );
      expect(firstSeed.map((e) => e['id']).toList(), [103]);

      final nextPoll = selectNewUnreadNotifications(
        items: [
          {
            'id': 104,
            'title': 'Contract Updated',
            'unread': true,
            'createdAt': nowUtc.toIso8601String(),
          },
          ...items,
        ],
        seenIds: {101, 102, 103},
        isFirstSeedForUser: false,
        nowUtc: nowUtc,
      );
      expect(nextPoll.map((e) => e['id']).toList(), [104]);
    });

    test('strips query params when resolving notification route', () {
      expect(normalizeNotificationRoute('employee_attendance?tab=leaves'), 'employee_attendance');
      expect(normalizeNotificationRoute('contract_status'), 'contract_status');
      expect(normalizeNotificationRoute(null), 'dashboard');
    });
  });
}
