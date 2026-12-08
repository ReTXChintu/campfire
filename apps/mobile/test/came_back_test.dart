import 'dart:convert';

import 'package:campfire_mobile/services/came_back.dart';
import 'package:campfire_mobile/services/opinion_store.dart';
import 'package:campfire_mobile/services/tracking_store.dart';
import 'package:campfire_mobile/widgets/came_back_prompt.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';

/// Keeping in step with what's watched on other services: the note of having left for one, the
/// question asked on coming back, and a position Trakt passed on.
void main() {
  final left = DateTime(2026, 12, 8, 20);
  String note({String type = 'tv', Object? at}) =>
      jsonEncode({'type': type, 'id': '1399', 'service': 'JioHotstar', 'at': at ?? left.millisecondsSinceEpoch});

  group('having left for a service', () {
    test('is asked about once they have been away long enough to watch something', () {
      expect(CameBack.read(note(), left.add(const Duration(minutes: 2))), isNull);
      final back = CameBack.read(note(), left.add(const Duration(minutes: 45)));
      expect((back?.type, back?.id, back?.service), ('tv', '1399', 'JioHotstar'));
    });

    test('is let go after a day', () {
      var cleared = false;
      expect(CameBack.read(note(), left.add(const Duration(hours: 30)), onStale: () => cleared = true), isNull);
      expect(cleared, isTrue);
    });

    test('is nothing when what is kept makes no sense', () {
      final later = left.add(const Duration(hours: 1));
      expect(CameBack.read(null, later), isNull);
      expect(CameBack.read('not json', later), isNull);
      expect(CameBack.read(note(type: 'person'), later), isNull);
      expect(CameBack.read(note(at: 'yesterday'), later), isNull);
    });
  });

  TrackedTitle tracked(Map<String, dynamic> extra) => TrackedTitle.tryParse({
        'tmdbType': 'tv',
        'tmdbId': '1399',
        'title': 'Game of Thrones',
        'posterPath': '/p.jpg',
        'service': 'JioHotstar',
        'season': 2,
        'episode': 1,
        'next': {'season': 2, 'episode': 2},
        ...extra,
      })!;

  test('a position stopped at partway is where to carry on', () {
    expect(tracked({}).line, 'Next: S2 E2');
    expect(tracked({'paused': {'season': 2, 'episode': 2, 'percent': 60, 'at': '2026-12-01T11:00:00.000Z'}}).line, 'S2 E2, 60% through');
    expect(
      tracked({'tmdbType': 'movie', 'next': null, 'paused': {'season': null, 'episode': null, 'percent': 43.2, 'at': 'x'}}).line,
      '43% through',
    );
    // A server from before this, or nothing known: as it was.
    expect(tracked({'paused': null}).line, 'Next: S2 E2');
  });

  group('the question on coming back', () {
    Future<VoidCallback> show(WidgetTester tester, OpenedElsewhere opened, List<TrackedTitle> items) async {
      var done = false;
      final store = TrackingStore()..debugSet(items);
      await tester.pumpWidget(MultiProvider(
        providers: [
          ChangeNotifierProvider.value(value: store),
          ChangeNotifierProvider(create: (_) => OpinionStore()),
        ],
        child: MaterialApp(
          home: Scaffold(body: CameBackCard(left: opened, onDone: () => done = true)),
        ),
      ));
      return () => expect(done, isTrue);
    }

    testWidgets('offers the next episode of a series', (tester) async {
      final wasDone = await show(
        tester,
        OpenedElsewhere(type: 'tv', id: '1399', service: 'JioHotstar', at: left),
        [tracked({})],
      );
      expect(find.text('BACK FROM JIOHOTSTAR'), findsOneWidget);
      expect(find.text('How far did you get with Game of Thrones?'), findsOneWidget);
      expect(find.text('Watched S2 E2'), findsOneWidget);
      await tester.tap(find.text('Not yet'));
      wasDone();
      expect(tester.takeException(), isNull);
    });

    testWidgets('asks whether a film was finished', (tester) async {
      await show(
        tester,
        OpenedElsewhere(type: 'movie', id: '603', service: 'Netflix', at: left),
        [TrackedTitle.tryParse({'tmdbType': 'movie', 'tmdbId': '603', 'title': 'The Matrix', 'posterPath': '/p.jpg', 'service': 'Netflix'})!],
      );
      expect(find.text('Did you finish The Matrix?'), findsOneWidget);
      expect(find.text('Finished it'), findsOneWidget);
      expect(find.textContaining('Watched S'), findsNothing);
    });

    testWidgets('says nothing about a title that is no longer tracked', (tester) async {
      await show(tester, OpenedElsewhere(type: 'tv', id: '1399', service: 'JioHotstar', at: left), const []);
      expect(find.textContaining('How far'), findsNothing);
      expect(find.byType(FilledButton), findsNothing);
    });
  });
}
