import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';
import '../models/music.dart';
import '../services/music_player.dart';
import '../services/music_service.dart';
import '../theme/app_theme.dart';
import '../widgets/music_parts.dart';
import '../widgets/ui_kit.dart';

/// An album and an artist (web routes/MusicAlbumPage.tsx, MusicArtistPage.tsx), opened over Music.

Widget _header(BuildContext context, {required String? artwork, required bool round, required String eyebrow, required String title, required String line, required List<MusicTrack> tracks, String? url, String urlLabel = 'Listen on Apple Music'}) {
  final width = MediaQuery.sizeOf(context).width;
  final gutter = AppLayout.gutter(width);
  final size = width >= 700 ? 220.0 : 150.0;
  final playable = tracks.indexWhere((t) => t.playable);
  return Padding(
    padding: EdgeInsets.fromLTRB(gutter, 8, gutter, 12),
    child: Wrap(
      spacing: 22,
      runSpacing: 16,
      crossAxisAlignment: WrapCrossAlignment.end,
      children: [
        ClipRRect(
          borderRadius: BorderRadius.circular(round ? size : AppRadius.lg),
          child: Container(
            width: size,
            height: size,
            color: AppColors.surface,
            child: artworkAt(artwork, 600) == null ? null : Image.network(artworkAt(artwork, 600)!, fit: BoxFit.cover, errorBuilder: (_, _, _) => const SizedBox()),
          ),
        ),
        ConstrainedBox(
          constraints: BoxConstraints(maxWidth: width - gutter * 2 - (width >= 700 ? size + 22 : 0)),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(eyebrow.toUpperCase(), style: const TextStyle(color: AppColors.textTertiary, fontSize: 11, fontWeight: FontWeight.w700, letterSpacing: 1.4)),
              Text(title, maxLines: 3, overflow: TextOverflow.ellipsis, style: AppTheme.display(fontSize: width >= 700 ? 44 : 32)),
              const SizedBox(height: 6),
              Text(line, style: const TextStyle(color: AppColors.textSecondary, fontSize: 13)),
              const SizedBox(height: 14),
              Wrap(
                spacing: 10,
                runSpacing: 8,
                children: [
                  FilledButton.icon(
                    onPressed: playable < 0 ? null : () => context.read<MusicPlayer>().play(tracks, playable),
                    icon: const Icon(Icons.play_arrow),
                    label: const Text('Play previews'),
                  ),
                  if (url != null)
                    OutlinedButton(
                      onPressed: () => launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication),
                      child: Text(urlLabel),
                    ),
                ],
              ),
            ],
          ),
        ),
      ],
    ),
  );
}

Widget _back(BuildContext context) => Align(
      alignment: Alignment.centerLeft,
      child: Padding(
        padding: const EdgeInsets.only(left: 4, top: 4),
        child: IconButton(
          tooltip: 'Back',
          icon: const Icon(Icons.arrow_back, color: AppColors.foreground),
          onPressed: () => context.canPop() ? context.pop() : context.go('/music'),
        ),
      ),
    );

class MusicAlbumScreen extends StatefulWidget {
  final String albumId;

  const MusicAlbumScreen({super.key, required this.albumId});

  @override
  State<MusicAlbumScreen> createState() => _MusicAlbumScreenState();
}

class _MusicAlbumScreenState extends State<MusicAlbumScreen> {
  late Future<({MusicAlbum album, List<MusicTrack> tracks})> _future = MusicService.album(widget.albumId);

  @override
  Widget build(BuildContext context) {
    final gutter = AppLayout.gutter(MediaQuery.sizeOf(context).width);
    return SafeArea(
      bottom: false,
      child: FutureBuilder(
        future: _future,
        builder: (context, snapshot) {
          if (snapshot.connectionState != ConnectionState.done) {
            return ListView(padding: EdgeInsets.all(gutter), children: const [Shimmer(height: 220, radius: AppRadius.lg)]);
          }
          final data = snapshot.data;
          if (data == null) {
            return ListView(children: [
              _back(context),
              ErrorRetry(title: "This album didn't load", error: snapshot.error, onRetry: () => setState(() => _future = MusicService.album(widget.albumId))),
            ]);
          }
          final album = data.album;
          final total = data.tracks.fold<int>(0, (sum, t) => sum + (t.durationMs ?? 0));
          return ListView(
            padding: const EdgeInsets.only(bottom: 24),
            children: [
              _back(context),
              _header(
                context,
                artwork: album.artworkUrl,
                round: false,
                eyebrow: 'Album',
                title: album.title,
                line: [album.artist, if (album.year != null) '${album.year}', ?album.genre, '${data.tracks.length} songs', trackTime(total)].where((s) => s.isNotEmpty).join(' · '),
                tracks: data.tracks,
                url: album.url,
              ),
              if (album.artistId != null)
                Padding(
                  padding: EdgeInsets.symmetric(horizontal: gutter - 8),
                  child: Align(
                    alignment: Alignment.centerLeft,
                    child: TextButton.icon(
                      onPressed: () => context.push('/music/artist/${album.artistId}'),
                      icon: const Icon(Icons.person_outline, size: 18),
                      label: Text('More from ${album.artist}'),
                    ),
                  ),
                ),
              for (var i = 0; i < data.tracks.length; i++)
                Padding(padding: EdgeInsets.symmetric(horizontal: gutter - 6), child: TrackTile(tracks: data.tracks, index: i)),
              const MusicCredits(),
            ],
          );
        },
      ),
    );
  }
}

class MusicArtistScreen extends StatefulWidget {
  final String artistId;

  const MusicArtistScreen({super.key, required this.artistId});

  @override
  State<MusicArtistScreen> createState() => _MusicArtistScreenState();
}

class _MusicArtistScreenState extends State<MusicArtistScreen> {
  late Future<({MusicArtist artist, List<MusicTrack> tracks, List<MusicAlbum> albums})> _future = MusicService.artist(widget.artistId);

  @override
  Widget build(BuildContext context) {
    final gutter = AppLayout.gutter(MediaQuery.sizeOf(context).width);
    return SafeArea(
      bottom: false,
      child: FutureBuilder(
        future: _future,
        builder: (context, snapshot) {
          if (snapshot.connectionState != ConnectionState.done) {
            return ListView(padding: EdgeInsets.all(gutter), children: const [Shimmer(height: 220, radius: AppRadius.lg)]);
          }
          final data = snapshot.data;
          if (data == null) {
            return ListView(children: [
              _back(context),
              ErrorRetry(title: "This artist didn't load", error: snapshot.error, onRetry: () => setState(() => _future = MusicService.artist(widget.artistId))),
            ]);
          }
          return ListView(
            padding: const EdgeInsets.only(bottom: 24),
            children: [
              _back(context),
              _header(
                context,
                artwork: data.artist.artworkUrl,
                round: true,
                eyebrow: data.artist.genre ?? 'Artist',
                title: data.artist.name,
                line: '${data.tracks.length} songs · ${data.albums.length} albums',
                tracks: data.tracks,
                url: data.artist.url,
                urlLabel: 'Apple Music',
              ),
              if (data.tracks.isNotEmpty) SectionHeader(title: 'Songs', padding: EdgeInsets.fromLTRB(gutter, 10, gutter, 6)),
              for (var i = 0; i < data.tracks.length; i++)
                Padding(padding: EdgeInsets.symmetric(horizontal: gutter - 6), child: TrackTile(tracks: data.tracks, index: i)),
              MusicRail(
                title: 'Albums',
                count: data.albums.length,
                cardWidth: 138,
                height: 190,
                itemBuilder: (context, i, w) => AlbumCard(album: data.albums[i], width: w),
              ),
              const MusicCredits(),
            ],
          );
        },
      ),
    );
  }
}
