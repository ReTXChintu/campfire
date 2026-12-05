import '../models/music.dart';
import 'api_client.dart';

/// Music's endpoints (backend routes/music.ts).
class MusicService {
  /// Music's home; [building] says a fresher copy is on its way (sections land as it's made).
  static Future<({List<MusicSection> sections, bool building})> home() async {
    final data = await ApiClient.get('/api/music') as Map<String, dynamic>;
    return (
      sections: [for (final s in (data['sections'] as List? ?? const [])) ?MusicSection.tryParse(s)],
      building: data['building'] == true,
    );
  }

  static Future<({List<MusicTrack> tracks, List<MusicAlbum> albums, List<MusicArtist> artists, List<MusicTrack> full, bool failed})>
      search(String query) async {
    final data = await ApiClient.get('/api/music/search?q=${Uri.encodeQueryComponent(query)}') as Map<String, dynamic>;
    return (
      tracks: MusicTrack.listOf(data['tracks']),
      albums: MusicAlbum.listOf(data['albums']),
      artists: MusicArtist.listOf(data['artists']),
      full: MusicTrack.listOf(data['full']),
      failed: data['failed'] == true,
    );
  }

  static Future<({MusicAlbum album, List<MusicTrack> tracks})> album(String id) async {
    final data = await ApiClient.get('/api/music/album/$id') as Map<String, dynamic>;
    final album = MusicAlbum.tryParse(data['album']);
    if (album == null) throw StateError('No such album');
    return (album: album, tracks: MusicTrack.listOf(data['tracks']));
  }

  static Future<({MusicArtist artist, List<MusicTrack> tracks, List<MusicAlbum> albums})> artist(String id) async {
    final data = await ApiClient.get('/api/music/artist/$id') as Map<String, dynamic>;
    final artist = MusicArtist.tryParse(data['artist']);
    if (artist == null) throw StateError('No such artist');
    return (artist: artist, tracks: MusicTrack.listOf(data['tracks']), albums: MusicAlbum.listOf(data['albums']));
  }
}
