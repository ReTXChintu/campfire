import 'dart:async';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import '../models/music.dart';
import '../services/music_player.dart';
import '../services/music_service.dart';
import '../theme/app_theme.dart';
import '../widgets/app_shell.dart';
import '../widgets/music_parts.dart';
import '../widgets/ui_kit.dart';

/// Music (web routes/MusicPage.tsx): India's top songs led by the number one, top albums, genre
/// rows and full tracks from independent artists; or, with something typed, songs, artists and
/// albums by that name. While the server is still making Music's home, it asks again every few
/// seconds and rows appear as they land.
class MusicScreen extends StatefulWidget {
  const MusicScreen({super.key});

  @override
  State<MusicScreen> createState() => _MusicScreenState();
}

class _MusicScreenState extends State<MusicScreen> {
  final _controller = TextEditingController();
  List<MusicSection> _sections = const [];
  bool _building = false;
  bool _loading = true;
  Object? _error;
  Timer? _poll;

  Timer? _debounce;
  String _query = '';
  ({List<MusicTrack> tracks, List<MusicAlbum> albums, List<MusicArtist> artists, List<MusicTrack> full, bool failed})? _found;
  bool _searching = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _poll?.cancel();
    _debounce?.cancel();
    _controller.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final home = await MusicService.home();
      if (!mounted) return;
      setState(() {
        _sections = home.sections;
        _building = home.building;
        _loading = false;
        _error = null;
      });
      _poll?.cancel();
      if (home.building) _poll = Timer(const Duration(seconds: 8), _load);
    } catch (e) {
      if (mounted) {
        setState(() {
          _loading = false;
          _error = e;
        });
      }
    }
  }

  void _onTyped(String text) {
    _debounce?.cancel();
    final q = text.trim();
    if (q.length < 2) {
      setState(() {
        _query = '';
        _found = null;
        _searching = false;
      });
      return;
    }
    setState(() => _searching = true);
    _debounce = Timer(const Duration(milliseconds: 400), () => _search(q));
  }

  Future<void> _search(String q) async {
    _query = q;
    try {
      final found = await MusicService.search(q);
      if (!mounted || _query != q) return;
      setState(() {
        _found = found;
        _searching = false;
      });
    } catch (_) {
      if (!mounted || _query != q) return;
      setState(() {
        _found = (tracks: const [], albums: const [], artists: const [], full: const [], failed: true);
        _searching = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final width = MediaQuery.sizeOf(context).width;
    final gutter = AppLayout.gutter(width);
    final typed = _controller.text.trim().length >= 2;
    return Column(
      children: [
        PaneHeader(
          title: 'Music',
          bottom: Padding(padding: EdgeInsets.fromLTRB(gutter, 0, gutter, 12), child: _field()),
        ),
        Expanded(
          child: typed
              ? _results(gutter)
              : _loading
                  ? ListView(
                      padding: EdgeInsets.all(gutter),
                      children: const [Shimmer(height: 220, radius: AppRadius.lg), SizedBox(height: 16), Shimmer(height: 160, radius: AppRadius.md)],
                    )
                  : _error != null && _sections.isEmpty
                      ? ListView(children: [ErrorRetry(title: "Music didn't load", error: _error, onRetry: _load)])
                      : _home(gutter, width),
        ),
      ],
    );
  }

  Widget _field() => Container(
        height: 48,
        padding: const EdgeInsets.symmetric(horizontal: 12),
        decoration: BoxDecoration(
          color: AppColors.surface,
          borderRadius: BorderRadius.circular(AppRadius.pill),
          border: Border.all(color: AppColors.dividerStrong),
        ),
        child: Row(
          children: [
            const Icon(Icons.search, size: 19, color: AppColors.textTertiary),
            const SizedBox(width: 9),
            Expanded(
              child: TextField(
                controller: _controller,
                textInputAction: TextInputAction.search,
                style: const TextStyle(color: AppColors.foreground, fontSize: 15),
                decoration: const InputDecoration(
                  isDense: true,
                  filled: false,
                  border: InputBorder.none,
                  enabledBorder: InputBorder.none,
                  focusedBorder: InputBorder.none,
                  hintText: 'Songs, artists, albums',
                  hintStyle: TextStyle(color: AppColors.textTertiary),
                  contentPadding: EdgeInsets.zero,
                ),
                onChanged: _onTyped,
              ),
            ),
            if (_controller.text.isNotEmpty)
              IconButton(
                tooltip: 'Clear search',
                icon: const Icon(Icons.close, size: 18, color: AppColors.textSecondary),
                onPressed: () {
                  _controller.clear();
                  _onTyped('');
                },
              ),
          ],
        ),
      );

  Widget _home(double gutter, double width) {
    if (_sections.isEmpty) {
      return ListView(
        padding: EdgeInsets.all(gutter),
        children: [
          if (_building)
            const Padding(
              padding: EdgeInsets.only(bottom: 16),
              child: Text(
                "Putting Music together for the first time. It takes a couple of minutes, and rows appear as they're ready.",
                style: TextStyle(color: AppColors.textSecondary),
              ),
            ),
          const Shimmer(height: 200, radius: AppRadius.lg),
        ],
      );
    }
    final chart = _sections.where((s) => s.rank).firstOrNull;
    final wide = width >= 900;
    final card = wide ? 168.0 : 138.0;
    return RefreshIndicator(
      onRefresh: _load,
      child: ListView(
        padding: const EdgeInsets.only(bottom: 24),
        children: [
          if (chart != null) _ChartHero(section: chart, gutter: gutter, wide: wide),
          for (final s in _sections.where((s) => s != chart))
            s.isAlbums
                ? MusicRail(
                    title: s.title,
                    count: s.albums.length,
                    cardWidth: card,
                    height: card + 52,
                    itemBuilder: (context, i, w) => AlbumCard(album: s.albums[i], width: w),
                  )
                : MusicRail(
                    title: s.title,
                    eyebrow: s.tracks.first.full ? 'Whole songs, free to play' : null,
                    count: s.tracks.length,
                    cardWidth: card,
                    height: card + 52,
                    itemBuilder: (context, i, w) => TrackCard(tracks: s.tracks, index: i, width: w),
                  ),
          const MusicCredits(),
        ],
      ),
    );
  }

  Widget _results(double gutter) {
    final found = _found;
    if (found == null || (_searching && found.tracks.isEmpty)) {
      return ListView(
        padding: EdgeInsets.all(gutter),
        children: [for (var i = 0; i < 6; i++) const Padding(padding: EdgeInsets.only(bottom: 8), child: Shimmer(height: 58, radius: AppRadius.sm))],
      );
    }
    if (found.failed) {
      return ListView(children: [ErrorRetry(title: "Search didn't answer", onRetry: () => _search(_controller.text.trim()))]);
    }
    if (found.tracks.isEmpty && found.albums.isEmpty && found.full.isEmpty) {
      return EmptyState(icon: Icons.music_off_outlined, title: 'Nothing for "${_controller.text.trim()}"', body: 'Try an artist, a song or an album name.');
    }
    return ListView(
      padding: const EdgeInsets.only(bottom: 24),
      children: [
        if (found.tracks.isNotEmpty) ...[
          SectionHeader(title: 'Songs', padding: EdgeInsets.fromLTRB(gutter, 16, gutter, 6)),
          for (var i = 0; i < found.tracks.length; i++)
            Padding(padding: EdgeInsets.symmetric(horizontal: gutter - 6), child: TrackTile(tracks: found.tracks, index: i, numbered: false)),
        ],
        MusicRail(
          title: 'Artists',
          count: found.artists.length,
          cardWidth: 120,
          height: 168,
          itemBuilder: (context, i, w) => ArtistCard(artist: found.artists[i], width: w),
        ),
        MusicRail(
          title: 'Albums',
          count: found.albums.length,
          cardWidth: 138,
          height: 190,
          itemBuilder: (context, i, w) => AlbumCard(album: found.albums[i], width: w),
        ),
        if (found.full.isNotEmpty) ...[
          SectionHeader(title: 'Full tracks on Audius', padding: EdgeInsets.fromLTRB(gutter, 22, gutter, 6)),
          for (var i = 0; i < found.full.length; i++)
            Padding(padding: EdgeInsets.symmetric(horizontal: gutter - 6), child: TrackTile(tracks: found.full, index: i, numbered: false)),
        ],
        const MusicCredits(),
      ],
    );
  }
}

/// The top songs, led by the number one: its cover with Play, and the first ten.
class _ChartHero extends StatelessWidget {
  final MusicSection section;
  final double gutter;
  final bool wide;

  const _ChartHero({required this.section, required this.gutter, required this.wide});

  @override
  Widget build(BuildContext context) {
    final first = section.tracks.first;
    final cover = ClipRRect(
      borderRadius: BorderRadius.circular(AppRadius.lg),
      child: AspectRatio(
        aspectRatio: wide ? 1 : 16 / 10,
        child: Stack(
          fit: StackFit.expand,
          children: [
            if (artworkAt(first.artworkUrl, 600) case final url?) Image.network(url, fit: BoxFit.cover, errorBuilder: (_, _, _) => const SizedBox()),
            const DecoratedBox(
              decoration: BoxDecoration(
                gradient: LinearGradient(begin: Alignment.bottomCenter, end: Alignment.center, colors: [Color(0xE6000000), Color(0x00000000)]),
              ),
            ),
            Positioned(
              left: 18,
              right: 18,
              bottom: 16,
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text('NUMBER ONE IN INDIA', style: TextStyle(color: AppColors.accent, fontSize: 11, fontWeight: FontWeight.w800, letterSpacing: 1.6)),
                  Text(first.title, maxLines: 2, overflow: TextOverflow.ellipsis, style: AppTheme.display(fontSize: 32)),
                  Text(first.artist, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(color: AppColors.textSecondary)),
                  const SizedBox(height: 10),
                  FilledButton.icon(
                    onPressed: () => context.read<MusicPlayer>().play(section.tracks, 0),
                    icon: const Icon(Icons.play_arrow),
                    label: Text('Play the top ${section.tracks.length}'),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
    final list = Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        SectionHeader(title: section.title, padding: const EdgeInsets.fromLTRB(6, 4, 6, 6)),
        for (var i = 0; i < section.tracks.length && i < 10; i++) TrackTile(tracks: section.tracks, index: i),
      ],
    );
    return Padding(
      padding: EdgeInsets.fromLTRB(gutter, 16, gutter, 8),
      child: wide
          ? Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [SizedBox(width: 360, child: cover), const SizedBox(width: 24), Expanded(child: list)],
            )
          : Column(crossAxisAlignment: CrossAxisAlignment.start, children: [cover, const SizedBox(height: 12), list]),
    );
  }
}
