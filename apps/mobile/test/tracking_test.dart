import 'package:campfire_mobile/services/tracking_store.dart';
import 'package:flutter_test/flutter_test.dart';

Map<String, dynamic> _json(Map<String, dynamic> extra) => {
      'tmdbType': 'tv',
      'tmdbId': '500',
      'title': 'Space Show',
      'year': 2020,
      'rating': null,
      'genres': <String>[],
      'overview': null,
      'posterUrl': null,
      'backdropUrl': null,
      'inLibrary': null,
      'service': 'Netflix',
      'season': null,
      'episode': null,
      'next': null,
      'caughtUp': false,
      ...extra,
    };

void main() {
  test('says where a series is up to, as the web does', () {
    expect(TrackedTitle.tryParse(_json({'next': {'season': 1, 'episode': 1}}))?.line, 'Start with S1 E1');
    expect(TrackedTitle.tryParse(_json({'season': 2, 'episode': 3, 'next': {'season': 2, 'episode': 4}}))?.line, 'Next: S2 E4');
    expect(TrackedTitle.tryParse(_json({'season': 2, 'episode': 9, 'caughtUp': true}))?.line, 'Caught up');
    expect(TrackedTitle.tryParse(_json({'season': 3}))?.line, 'In season 3');
  });

  test('a film is just being watched', () {
    final film = TrackedTitle.tryParse(_json({'tmdbType': 'movie', 'service': 'Prime Video'}));
    expect(film?.line, 'Watching');
    expect(film?.service, 'Prime Video');
    expect(film?.key, 'movie:500');
  });

  test('something that is not a title is dropped', () {
    expect(TrackedTitle.tryParse({'service': 'Netflix'}), isNull);
    expect(TrackedTitle.tryParse('nope'), isNull);
  });
}
