import 'package:campfire_mobile/models/catalog.dart';
import 'package:campfire_mobile/models/explore.dart';
import 'package:campfire_mobile/services/library_store.dart';
import 'package:flutter_test/flutter_test.dart';

/// Versions of one film (backend lib/versions.ts): one card, each version a choice of where to play
/// it from, each with its own saved place. The web does the same (apps/frontend/src/lib/versions.ts).
Map<String, dynamic> _progress(String fileId, int position, String at, {bool completed = false}) => {
      'fileId': fileId,
      'parentFolderId': 'root',
      'positionSeconds': position,
      'durationSeconds': 100,
      'completed': completed,
      'updatedAt': at,
    };

void main() {
  final sources = ViewerSource.listOf([
    {'id': 'drive:plain', 'name': 'Drive · Original', 'fileId': 'plain'},
    {'id': 'drive', 'name': 'Drive · Extended', 'fileId': 'ext'},
    {'id': 'abc', 'name': 'Bunny'},
  ]);

  test('another version is another file; the one on, and other sources, are not', () {
    expect(otherVersion(sources, 'drive:plain', 'ext'), 'plain');
    expect(otherVersion(sources, 'drive', 'ext'), isNull);
    expect(otherVersion(sources, 'abc', 'ext'), isNull);
    expect(otherVersion(sources, 'gone', 'ext'), isNull);
    expect(versionRoute('plain'), '/watch/plain?source=drive');
  });

  test('versions are offered among the sources, so a film in two always asks', () {
    final choices = playChoices(const [], sources);
    expect(choices.map((c) => c.name), ['Drive · Original', 'Drive · Extended', 'Bunny']);
    expect(pickSource(inParty: false, choices: choices.take(2).toList()), isNull);
  });

  test('a title says its version once', () {
    expect(titleWithVersion('Weapons', 'Extended'), 'Weapons (Extended)');
    expect(titleWithVersion('Weapons', null), 'Weapons');
    expect(titleWithVersion("Gargi - Director's Cut", "Director's Cut"), "Gargi - Director's Cut");
  });

  test('a library card goes by the version played last', () {
    final library = LibraryResponse.fromJson({
      'empty': false,
      'spotlight': const [],
      'hero': null,
      'continueWatching': const [],
      'folders': const [],
      'videos': [
        {
          'kind': 'video',
          'id': 'plain',
          'name': 'Weapons',
          'mimeType': 'video/mp4',
          'versions': [
            {'id': 'plain', 'label': 'Original'},
            {'id': 'ext', 'label': 'Extended'},
          ],
        },
        {'kind': 'video', 'id': 'one', 'name': 'Gargi', 'mimeType': 'video/mp4'},
      ],
      'progress': [
        _progress('plain', 20, '2026-12-01T00:00:00.000Z', completed: true),
        _progress('ext', 40, '2026-12-02T00:00:00.000Z'),
        _progress('one', 10, '2026-12-01T00:00:00.000Z'),
      ],
    });
    final film = library.videos.first as CatalogVideoItem;
    expect(film.versions.map((v) => v.label), ['Original', 'Extended']);
    expect((library.videos.last as CatalogVideoItem).versions, isEmpty);
    final places = libraryProgress(library);
    expect(places['plain']!.fileId, 'ext');
    expect(places['plain']!.positionSeconds, 40);
    expect(places['one']!.fileId, 'one');
  });

  test("a title's details list its versions; an older server's have none", () {
    Map<String, dynamic> detail(Object? versions) => {
          'title': {
            'tmdbType': 'movie',
            'tmdbId': '1',
            'title': 'Weapons',
            'link': 'https://www.themoviedb.org/movie/1',
            'inLibrary': {'kind': 'video', 'id': 'plain'},
            'versions': ?versions,
          },
        };
    final d = ExploreDetail.fromJson(detail([
      {'id': 'plain', 'label': 'Original'},
      {'id': 'ext', 'label': 'Extended'},
    ])['title'] as Map<String, dynamic>);
    expect(d.versions.map((v) => v.id), ['plain', 'ext']);
    expect(ExploreDetail.fromJson(detail(null)['title'] as Map<String, dynamic>).versions, isEmpty);
  });
}
