import 'package:campfire_mobile/services/notification_store.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  group('timeAgo', () {
    final now = DateTime.utc(2026, 12, 7, 12);
    String ago(Duration d) => timeAgo(now.subtract(d), now: now);

    test('reads like the web does', () {
      expect(ago(const Duration(seconds: 20)), 'Just now');
      expect(ago(const Duration(minutes: 12)), '12 min ago');
      expect(ago(const Duration(hours: 3)), '3 h ago');
      expect(ago(const Duration(days: 1)), '1 day ago');
      expect(ago(const Duration(days: 4)), '4 days ago');
    });

    test('a week or more is the date', () {
      expect(timeAgo(DateTime(2026, 11, 20, 9), now: DateTime(2026, 12, 7, 12)), '20 Nov');
    });
  });

  group('AppNotification.tryParse', () {
    test('takes what the server sends', () {
      final n = AppNotification.tryParse({
        'id': 'abc',
        'kind': 'new-episode',
        'title': 'New episode of Space Show',
        'body': 'Season 1, episode 2',
        'imageUrl': null,
        'target': {'kind': 'title', 'type': 'tv', 'id': '500'},
        'createdAt': '2026-12-07T10:00:00.000Z',
        'read': false,
      });
      expect(n?.title, 'New episode of Space Show');
      expect(n?.target['id'], '500');
      expect(n?.read, isFalse);
    });

    test('drops one it can not show or open', () {
      expect(AppNotification.tryParse({'id': 'a', 'title': 'x', 'createdAt': '2026-12-07T10:00:00.000Z'}), isNull);
      expect(AppNotification.tryParse({'id': 'a', 'title': 'x', 'target': {'kind': 'video', 'id': '1'}, 'createdAt': 'soon'}), isNull);
      expect(AppNotification.tryParse('nope'), isNull);
    });
  });
}
