import 'package:campfire_mobile/widgets/recap_sheet.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('time reads as the web writes it', () {
    expect(recapDuration(45), '45 min');
    expect(recapDuration(120), '2 h');
    expect(recapDuration(195), '3 h 15 min');
    expect(recapDuration(0), '0 min');
  });

  test('a review is read from what the server sends', () {
    final recap = Recap.fromJson({
      'period': 'month',
      'label': 'December 2026',
      'minutes': 195,
      'films': 2,
      'series': 1,
      'episodes': 2,
      'genres': [
        {'name': 'Drama', 'minutes': 120},
        {'minutes': 5},
      ],
      'titles': [
        {'title': 'Space Show', 'kind': 'tv', 'posterUrl': null, 'episodes': 2, 'minutes': 120, 'target': {'kind': 'folder', 'id': 'show'}},
        {'title': 'No target'},
      ],
    });
    expect(recap.label, 'December 2026');
    expect(recap.minutes, 195);
    expect(recap.genres.single.name, 'Drama');
    expect(recap.titles.single.episodes, 2);
    expect(recap.titles.single.target['id'], 'show');
  });

  test('an empty answer is an empty review', () {
    final recap = Recap.fromJson(const {});
    expect(recap.titles, isEmpty);
    expect(recap.minutes, 0);
  });
}
