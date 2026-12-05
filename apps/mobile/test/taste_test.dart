import 'package:campfire_mobile/models/browse.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('reads a saved taste and ignores what it does not know', () {
    final taste = Taste.tryParse({
      'genres': ['thriller', 3, 'scifi'],
      'languages': ['korean'],
      'services': [8, 119.0, 'x'],
      'at': '2026-12-06T10:00:00.000Z',
    })!;
    expect(taste.genres, ['thriller', 'scifi']);
    expect(taste.languages, ['korean']);
    expect(taste.services, [8, 119]);
    expect(taste.at, isNotNull);
    expect(Taste.tryParse(null), isNull);
    expect(Taste.none.isEmpty, isTrue);
  });

  test('sums itself up for a settings row', () {
    expect(Taste.none.summary(), 'Nothing picked yet');
    expect(const Taste(genres: ['thriller'], services: [8]).summary(), 'Thriller, Netflix');
    expect(
      const Taste(genres: ['thriller', 'scifi'], languages: ['korean', 'hindi'], services: [8]).summary(),
      'Thriller, Sci-fi & fantasy, Korean and 2 more',
    );
  });

  test('sends only what it was given', () {
    expect(const Taste(genres: ['drama']).toJson(), {
      'genres': ['drama'],
      'languages': <String>[],
      'services': <int>[],
    });
  });
}
