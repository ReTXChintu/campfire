import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';
import '../models/music.dart';
import '../services/music_player.dart';
import '../theme/app_theme.dart';
import 'tv_focusable.dart';
import 'ui_kit.dart';

/// Music's pieces (web components/music/): song tiles and cards, album and artist cards, a row of
/// them, and the mini player the app shell keeps along the bottom.

Widget _art(String? url, double size, {double radius = AppRadius.sm, bool round = false}) {
  final src = artworkAt(url, size > 200 ? 600 : 200);
  return ClipRRect(
    borderRadius: BorderRadius.circular(round ? size : radius),
    child: Container(
      width: size,
      height: size,
      color: AppColors.surface,
      child: src == null ? null : Image.network(src, fit: BoxFit.cover, errorBuilder: (_, _, _) => const SizedBox()),
    ),
  );
}

/// "Preview" or "Full": what a viewer is about to hear.
class LengthBadge extends StatelessWidget {
  final MusicTrack track;

  const LengthBadge({super.key, required this.track});

  @override
  Widget build(BuildContext context) {
    final full = track.full;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 2),
      decoration: BoxDecoration(
        color: full ? AppColors.live.withValues(alpha: 0.18) : Colors.white.withValues(alpha: 0.12),
        borderRadius: BorderRadius.circular(4),
      ),
      child: Text(
        full ? 'FULL' : 'PREVIEW',
        style: TextStyle(
          color: full ? AppColors.live : AppColors.textSecondary,
          fontSize: 9,
          fontWeight: FontWeight.w800,
          letterSpacing: 0.8,
        ),
      ),
    );
  }
}

/// One song in a list: number (bars while it plays), cover, title and artist, length. Plays it with
/// the list as the queue.
class TrackTile extends StatelessWidget {
  final List<MusicTrack> tracks;
  final int index;
  final bool numbered;

  const TrackTile({super.key, required this.tracks, required this.index, this.numbered = true});

  @override
  Widget build(BuildContext context) {
    final track = tracks[index];
    final isCurrent = context.select<MusicPlayer, bool>((p) => p.current?.id == track.id);
    final playing = isCurrent && context.select<MusicPlayer, bool>((p) => p.playing);
    return Opacity(
      opacity: track.playable ? 1 : 0.5,
      child: TvFocusable(
        borderRadius: BorderRadius.circular(AppRadius.sm),
        onTap: () {
          if (track.playable) context.read<MusicPlayer>().play(tracks, index);
        },
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 6),
          decoration: BoxDecoration(
            color: isCurrent ? AppColors.surface : Colors.transparent,
            borderRadius: BorderRadius.circular(AppRadius.sm),
          ),
          child: Row(
            children: [
              SizedBox(
                width: 28,
                child: Center(
                  child: isCurrent
                      ? Icon(playing ? Icons.graphic_eq : Icons.pause, size: 18, color: AppColors.accent)
                      : Text(
                          numbered ? '${index + 1}' : '',
                          style: const TextStyle(color: AppColors.textTertiary, fontSize: 13, fontFeatures: [FontFeature.tabularFigures()]),
                        ),
                ),
              ),
              const SizedBox(width: 8),
              _art(track.artworkUrl, 46),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      track.title,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        color: isCurrent ? AppColors.accent : AppColors.foreground,
                        fontWeight: FontWeight.w600,
                        fontSize: 14,
                      ),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      track.artist,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(color: AppColors.textTertiary, fontSize: 12),
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 10),
              LengthBadge(track: track),
              const SizedBox(width: 10),
              SizedBox(
                width: 36,
                child: Text(
                  trackTime(track.durationMs),
                  textAlign: TextAlign.right,
                  style: const TextStyle(color: AppColors.textTertiary, fontSize: 12),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// A song as a cover with a play button; under it the title and artist.
class TrackCard extends StatelessWidget {
  final List<MusicTrack> tracks;
  final int index;
  final double width;

  const TrackCard({super.key, required this.tracks, required this.index, required this.width});

  @override
  Widget build(BuildContext context) {
    final track = tracks[index];
    final isCurrent = context.select<MusicPlayer, bool>((p) => p.current?.id == track.id);
    final playing = isCurrent && context.select<MusicPlayer, bool>((p) => p.playing);
    return SizedBox(
      width: width,
      child: TvFocusable(
        borderRadius: BorderRadius.circular(AppRadius.md),
        onTap: () {
          if (track.playable) context.read<MusicPlayer>().play(tracks, index);
        },
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Stack(
              children: [
                _art(track.artworkUrl, width, radius: AppRadius.md),
                Positioned(top: 8, left: 8, child: LengthBadge(track: track)),
                Positioned(
                  right: 8,
                  bottom: 8,
                  child: Container(
                    width: 38,
                    height: 38,
                    decoration: BoxDecoration(
                      color: isCurrent ? AppColors.accent : Colors.black.withValues(alpha: 0.6),
                      shape: BoxShape.circle,
                    ),
                    child: Icon(playing ? Icons.pause : Icons.play_arrow, color: isCurrent ? AppColors.onAccent : Colors.white),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 8),
            Text(
              track.title,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(color: isCurrent ? AppColors.accent : AppColors.foreground, fontWeight: FontWeight.w600, fontSize: 13.5),
            ),
            Text(track.artist, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(color: AppColors.textTertiary, fontSize: 12)),
          ],
        ),
      ),
    );
  }
}

class AlbumCard extends StatelessWidget {
  final MusicAlbum album;
  final double width;

  const AlbumCard({super.key, required this.album, required this.width});

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      width: width,
      child: TvFocusable(
        borderRadius: BorderRadius.circular(AppRadius.md),
        onTap: () => context.push('/music/album/${album.id}'),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            _art(album.artworkUrl, width, radius: AppRadius.md),
            const SizedBox(height: 8),
            Text(album.title, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(color: AppColors.foreground, fontWeight: FontWeight.w600, fontSize: 13.5)),
            Text(
              [album.artist, if (album.year != null) '${album.year}'].join(' · '),
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(color: AppColors.textTertiary, fontSize: 12),
            ),
          ],
        ),
      ),
    );
  }
}

class ArtistCard extends StatelessWidget {
  final MusicArtist artist;
  final double width;

  const ArtistCard({super.key, required this.artist, required this.width});

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      width: width,
      child: TvFocusable(
        borderRadius: BorderRadius.circular(width),
        onTap: () => context.push('/music/artist/${artist.id}'),
        child: Column(
          children: [
            _art(artist.artworkUrl, width, round: true),
            const SizedBox(height: 8),
            Text(artist.name, maxLines: 1, overflow: TextOverflow.ellipsis, textAlign: TextAlign.center, style: const TextStyle(color: AppColors.foreground, fontWeight: FontWeight.w600, fontSize: 13.5)),
            Text(artist.genre ?? 'Artist', maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(color: AppColors.textTertiary, fontSize: 12)),
          ],
        ),
      ),
    );
  }
}

/// A heading and a sideways row of cards.
class MusicRail extends StatelessWidget {
  final String title;
  final String? eyebrow;
  final int count;
  final double cardWidth;
  final double height;
  final Widget Function(BuildContext context, int index, double width) itemBuilder;

  const MusicRail({
    super.key,
    required this.title,
    this.eyebrow,
    required this.count,
    required this.cardWidth,
    required this.height,
    required this.itemBuilder,
  });

  @override
  Widget build(BuildContext context) {
    if (count == 0) return const SizedBox.shrink();
    final gutter = AppLayout.gutter(MediaQuery.sizeOf(context).width);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        if (eyebrow != null)
          Padding(
            padding: EdgeInsets.fromLTRB(gutter, 22, gutter, 0),
            child: Text(eyebrow!.toUpperCase(), style: const TextStyle(color: AppColors.textTertiary, fontSize: 10.5, fontWeight: FontWeight.w700, letterSpacing: 1.3)),
          ),
        SectionHeader(title: title, padding: EdgeInsets.fromLTRB(gutter, eyebrow == null ? 22 : 2, gutter, 10)),
        SizedBox(
          height: height,
          child: ListView.separated(
            scrollDirection: Axis.horizontal,
            padding: EdgeInsets.symmetric(horizontal: gutter),
            itemCount: count,
            separatorBuilder: (_, _) => const SizedBox(width: 14),
            itemBuilder: (context, i) => itemBuilder(context, i, cardWidth),
          ),
        ),
      ],
    );
  }
}

/// Where the data comes from, as Apple's and Audius' terms ask.
class MusicCredits extends StatelessWidget {
  const MusicCredits({super.key});

  @override
  Widget build(BuildContext context) {
    final gutter = AppLayout.gutter(MediaQuery.sizeOf(context).width);
    return Padding(
      padding: EdgeInsets.fromLTRB(gutter, 26, gutter, 12),
      child: const Text(
        'Charts, artwork and 30-second previews from Apple Music; "Listen on Apple Music" plays the whole song there. '
        'Full tracks from independent artists on Audius.',
        style: TextStyle(color: AppColors.textTertiary, fontSize: 11.5),
      ),
    );
  }
}

String _clock(Duration d) => '${d.inMinutes}:${(d.inSeconds % 60).toString().padLeft(2, '0')}';

/// The song playing, kept along the bottom of the app (above the phone's tabs): cover, title, play
/// and next, a thin progress line, and on a wide window the seek bar, volume and where to listen in
/// full.
class MiniPlayer extends StatelessWidget {
  const MiniPlayer({super.key});

  @override
  Widget build(BuildContext context) {
    final player = context.watch<MusicPlayer>();
    final track = player.current;
    if (track == null) return const SizedBox.shrink();
    final wide = AppLayout.usesSidebar(MediaQuery.sizeOf(context).width);
    final total = player.duration;
    return Material(
      color: AppColors.bgElevated,
      child: Container(
        decoration: const BoxDecoration(border: Border(top: BorderSide(color: AppColors.dividerStrong))),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (!wide)
              ValueListenableBuilder<Duration>(
                valueListenable: player.position,
                builder: (context, at, _) => LinearProgressIndicator(
                  value: total.inMilliseconds > 0 ? (at.inMilliseconds / total.inMilliseconds).clamp(0, 1).toDouble() : 0,
                  minHeight: 2,
                  backgroundColor: Colors.white12,
                  valueColor: const AlwaysStoppedAnimation(AppColors.accent),
                ),
              ),
            Padding(
              padding: EdgeInsets.symmetric(horizontal: wide ? 20 : 10, vertical: 8),
              child: Row(
                children: [
                  _art(track.artworkUrl, 46),
                  const SizedBox(width: 12),
                  Expanded(
                    flex: 3,
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Row(
                          children: [
                            Flexible(
                              child: Text(track.title, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(color: AppColors.foreground, fontWeight: FontWeight.w700, fontSize: 13.5)),
                            ),
                            const SizedBox(width: 8),
                            LengthBadge(track: track),
                          ],
                        ),
                        Text(
                          player.failed ? "This one won't play. Try the next." : track.artist,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(color: player.failed ? AppColors.danger : AppColors.textTertiary, fontSize: 12),
                        ),
                      ],
                    ),
                  ),
                  if (wide)
                    IconButton(
                      tooltip: 'Previous',
                      onPressed: player.hasPrevious ? player.previous : null,
                      icon: const Icon(Icons.skip_previous, color: AppColors.foreground),
                    ),
                  IconButton(
                    tooltip: player.playing ? 'Pause' : 'Play',
                    onPressed: player.toggle,
                    icon: player.loading && player.playing
                        ? const SizedBox.square(dimension: 22, child: CircularProgressIndicator(strokeWidth: 2.5, color: AppColors.foreground))
                        : Icon(player.playing ? Icons.pause_circle_filled : Icons.play_circle_fill, size: 38, color: AppColors.foreground),
                  ),
                  IconButton(
                    tooltip: 'Next',
                    onPressed: player.hasNext ? player.next : null,
                    icon: const Icon(Icons.skip_next, color: AppColors.foreground),
                  ),
                  if (wide) ...[
                    const SizedBox(width: 12),
                    Expanded(
                      flex: 4,
                      child: ValueListenableBuilder<Duration>(
                        valueListenable: player.position,
                        builder: (context, at, _) => Row(
                          children: [
                            Text(_clock(at), style: const TextStyle(color: AppColors.textTertiary, fontSize: 11)),
                            Expanded(
                              child: SliderTheme(
                                data: SliderTheme.of(context).copyWith(
                                  trackHeight: 3,
                                  thumbShape: const RoundSliderThumbShape(enabledThumbRadius: 6),
                                  activeTrackColor: AppColors.accent,
                                  inactiveTrackColor: Colors.white24,
                                  thumbColor: AppColors.accent,
                                ),
                                child: Slider(
                                  value: at.inMilliseconds.clamp(0, total.inMilliseconds.clamp(1, 1 << 31)).toDouble(),
                                  max: total.inMilliseconds.clamp(1, 1 << 31).toDouble(),
                                  onChanged: (v) => player.seek(Duration(milliseconds: v.round())),
                                ),
                              ),
                            ),
                            Text(_clock(total), style: const TextStyle(color: AppColors.textTertiary, fontSize: 11)),
                          ],
                        ),
                      ),
                    ),
                    const SizedBox(width: 12),
                    if (track.url != null)
                      TextButton(
                        onPressed: () => launchUrl(Uri.parse(track.url!), mode: LaunchMode.externalApplication),
                        child: Text(track.source == 'apple' ? 'Listen on Apple Music' : 'Open on Audius'),
                      ),
                    SizedBox(
                      width: 110,
                      child: Slider(
                        value: player.volume,
                        max: 100,
                        onChanged: player.setVolume,
                        activeColor: AppColors.foreground,
                        inactiveColor: Colors.white24,
                      ),
                    ),
                  ],
                  IconButton(
                    tooltip: 'Close the player',
                    onPressed: player.close,
                    icon: const Icon(Icons.close, color: AppColors.textSecondary, size: 20),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}
