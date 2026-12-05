/// Music (backend lib/music.ts; web lib/music.ts): Apple's charts and catalogue in India with
/// 30-second previews, and full tracks from independent artists on Audius.
library;

String? _str(Object? v) => v is String ? v : null;
int? _int(Object? v) => v is num ? v.toInt() : null;

class MusicTrack {
  final String id;
  final String source; // "apple" | "audius"
  final String title;
  final String artist;
  final String? artistId;
  final String? album;
  final String? albumId;
  final String? artworkUrl;

  /// What plays: Apple's preview or Audius' stream. Null when there's nothing to play.
  final String? streamUrl;

  /// A whole track (Audius); otherwise a 30-second preview.
  final bool full;
  final int? durationMs;
  final int? year;
  final String? genre;
  final bool explicit;

  /// Where it's listened to in full: Apple Music, or its Audius page.
  final String? url;

  const MusicTrack({
    required this.id,
    required this.source,
    required this.title,
    required this.artist,
    this.artistId,
    this.album,
    this.albumId,
    this.artworkUrl,
    this.streamUrl,
    this.full = false,
    this.durationMs,
    this.year,
    this.genre,
    this.explicit = false,
    this.url,
  });

  bool get playable => streamUrl != null;

  static MusicTrack? tryParse(Object? json) {
    if (json is! Map) return null;
    final id = _str(json['id']);
    final title = _str(json['title']);
    if (id == null || title == null) return null;
    return MusicTrack(
      id: id,
      source: _str(json['source']) ?? 'apple',
      title: title,
      artist: _str(json['artist']) ?? '',
      artistId: _str(json['artistId']),
      album: _str(json['album']),
      albumId: _str(json['albumId']),
      artworkUrl: _str(json['artworkUrl']),
      streamUrl: _str(json['streamUrl']),
      full: json['full'] == true,
      durationMs: _int(json['durationMs']),
      year: _int(json['year']),
      genre: _str(json['genre']),
      explicit: json['explicit'] == true,
      url: _str(json['url']),
    );
  }

  static List<MusicTrack> listOf(Object? json) => [for (final e in (json is List ? json : const [])) ?tryParse(e)];
}

class MusicAlbum {
  final String id;
  final String title;
  final String artist;
  final String? artistId;
  final String? artworkUrl;
  final int? year;
  final int? trackCount;
  final String? genre;
  final String? url;

  const MusicAlbum({
    required this.id,
    required this.title,
    required this.artist,
    this.artistId,
    this.artworkUrl,
    this.year,
    this.trackCount,
    this.genre,
    this.url,
  });

  static MusicAlbum? tryParse(Object? json) {
    if (json is! Map) return null;
    final id = _str(json['id']);
    final title = _str(json['title']);
    if (id == null || title == null) return null;
    return MusicAlbum(
      id: id,
      title: title,
      artist: _str(json['artist']) ?? '',
      artistId: _str(json['artistId']),
      artworkUrl: _str(json['artworkUrl']),
      year: _int(json['year']),
      trackCount: _int(json['trackCount']),
      genre: _str(json['genre']),
      url: _str(json['url']),
    );
  }

  static List<MusicAlbum> listOf(Object? json) => [for (final e in (json is List ? json : const [])) ?tryParse(e)];
}

class MusicArtist {
  final String id;
  final String name;
  final String? genre;
  final String? artworkUrl;
  final String? url;

  const MusicArtist({required this.id, required this.name, this.genre, this.artworkUrl, this.url});

  static MusicArtist? tryParse(Object? json) {
    if (json is! Map) return null;
    final id = _str(json['id']);
    final name = _str(json['name']);
    if (id == null || name == null) return null;
    return MusicArtist(
      id: id,
      name: name,
      genre: _str(json['genre']),
      artworkUrl: _str(json['artworkUrl']),
      url: _str(json['url']),
    );
  }

  static List<MusicArtist> listOf(Object? json) => [for (final e in (json is List ? json : const [])) ?tryParse(e)];
}

/// One row of Music's home: songs (the chart, `rank`, or cards) or albums.
class MusicSection {
  final String id;
  final String title;
  final bool rank;
  final List<MusicTrack> tracks;
  final List<MusicAlbum> albums;

  const MusicSection({required this.id, required this.title, this.rank = false, this.tracks = const [], this.albums = const []});

  bool get isAlbums => albums.isNotEmpty;

  static MusicSection? tryParse(Object? json) {
    if (json is! Map) return null;
    final id = _str(json['id']);
    final title = _str(json['title']);
    if (id == null || title == null) return null;
    final section = MusicSection(
      id: id,
      title: title,
      rank: json['look'] == 'rank',
      tracks: json['kind'] == 'tracks' ? MusicTrack.listOf(json['tracks']) : const [],
      albums: json['kind'] == 'albums' ? MusicAlbum.listOf(json['albums']) : const [],
    );
    return section.tracks.isEmpty && section.albums.isEmpty ? null : section;
  }
}

/// 3:41
String trackTime(int? ms) {
  if (ms == null || ms <= 0) return '';
  final s = (ms / 1000).round();
  return '${s ~/ 60}:${(s % 60).toString().padLeft(2, '0')}';
}

/// Apple's artwork in another size (its addresses take any).
String? artworkAt(String? url, int size) => url?.replaceFirst(RegExp(r'/\d+x\d+bb\.'), '/${size}x${size}bb.');
