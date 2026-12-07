import 'package:campfire_mobile/widgets/trakt_sheet.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('a sync is summed up as the web does', () {
    expect(
      traktSummary({
        'fromTrakt': {'films': 3, 'series': 1, 'ratings': 0, 'watchlist': 2},
        'toTrakt': {'films': 1, 'episodes': 4},
      }),
      'From Trakt: 3 films, 1 series, 2 for My list. To Trakt: 1 film, 4 episodes.',
    );
    expect(
      traktSummary({
        'fromTrakt': {'films': 0, 'series': 0, 'ratings': 1, 'watchlist': 0},
        'toTrakt': {'films': 0, 'episodes': 0},
      }),
      'From Trakt: 1 rating.',
    );
  });

  test('a sync that changed nothing says so', () {
    expect(traktSummary({'fromTrakt': <String, dynamic>{}, 'toTrakt': <String, dynamic>{}}), 'Everything was already in step.');
    expect(traktSummary(const {}), 'Everything was already in step.');
  });

  test('status is read from what the server sends', () {
    final status = TraktStatus.fromJson({'available': true, 'linked': true, 'username': 'asha', 'lastSyncAt': '2026-12-07T10:00:00.000Z', 'lastSync': null, 'lastError': null});
    expect(status.available && status.linked, isTrue);
    expect(status.username, 'asha');
    expect(status.lastSyncAt, isNotNull);
    expect(const TraktStatus().available, isFalse);
  });
}
