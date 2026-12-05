import 'package:campfire_mobile/models/music.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('reads Music sections: the chart, albums, and full tracks', () {
    final chart = MusicSection.tryParse({
      'id': 'top-songs',
      'title': 'Top songs in India',
      'kind': 'tracks',
      'look': 'rank',
      'tracks': [
        {'id': '1', 'source': 'apple', 'title': 'Luxury', 'artist': 'Cheema Y', 'streamUrl': 'https://a/p.m4a', 'durationMs': 194000},
        {'id': 'bad'},
      ],
    })!;
    expect(chart.rank, isTrue);
    expect(chart.tracks.single.title, 'Luxury');
    expect(chart.tracks.single.full, isFalse);
    expect(chart.tracks.single.playable, isTrue);

    final albums = MusicSection.tryParse({
      'id': 'top-albums',
      'title': 'Top albums',
      'kind': 'albums',
      'albums': [
        {'id': '9', 'title': 'Area 51', 'artist': 'Cheema Y', 'year': 2026},
      ],
    })!;
    expect(albums.isAlbums, isTrue);
    expect(albums.albums.single.year, 2026);

    final full = MusicTrack.tryParse({'id': 'audius:x', 'source': 'audius', 'title': 'Song', 'full': true, 'streamUrl': 'https://s'})!;
    expect(full.full, isTrue);
    expect(MusicSection.tryParse({'id': 'empty', 'title': 'Empty', 'kind': 'tracks', 'tracks': []}), isNull);
  });

  test('formats a length and resizes Apple artwork', () {
    expect(trackTime(194000), '3:14');
    expect(trackTime(null), '');
    expect(
      artworkAt('https://is1-ssl.mzstatic.com/image/thumb/a/b.jpg/600x600bb.jpg', 200),
      'https://is1-ssl.mzstatic.com/image/thumb/a/b.jpg/200x200bb.jpg',
    );
  });
}
