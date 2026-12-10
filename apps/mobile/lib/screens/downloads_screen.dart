import 'dart:io';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../models/catalog.dart';
import '../services/downloads/ctr.dart';
import '../services/downloads/download_store.dart';
import '../services/downloads/offline_server.dart';
import '../theme/app_theme.dart';
import '../widgets/media_kit_video_player.dart';
import '../widgets/ui_kit.dart';

/// Opens the downloads list. Plain navigation, not the router: it's also reached from the "Can't
/// reach Campfire" screen, which has no router, so that downloads play with no network at all.
Future<void> openDownloads(BuildContext context) =>
    Navigator.of(context, rootNavigator: true).push(MaterialPageRoute(builder: (_) => const DownloadsScreen()));

/// What's downloaded on this device (services/downloads/download_store.dart): play, pause, carry
/// on, delete. Grid on a wide screen, list on a phone.
class DownloadsScreen extends StatefulWidget {
  const DownloadsScreen({super.key});

  @override
  State<DownloadsScreen> createState() => _DownloadsScreenState();
}

class _DownloadsScreenState extends State<DownloadsScreen> {
  @override
  void initState() {
    super.initState();
    final store = context.read<DownloadStore>();
    store.init().then((_) => store.renew()).then((_) {
      final message = store.takeMessage();
      if (message != null && mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(message)));
    });
  }

  @override
  Widget build(BuildContext context) {
    final store = context.watch<DownloadStore>();
    final items = store.items;
    final width = MediaQuery.sizeOf(context).width;
    final gutter = AppLayout.gutter(width);
    final columns = width >= 1100 ? 3 : width >= 720 ? 2 : 1;
    final used = items.fold<int>(0, (sum, d) => sum + d.bytesDone);

    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(
        backgroundColor: AppColors.background,
        title: Text('Downloads', style: AppTheme.display(fontSize: 24)),
      ),
      body: !store.loaded
          ? const Center(child: CircularProgressIndicator())
          : items.isEmpty
              ? const EmptyState(
                  icon: Icons.download_outlined,
                  title: 'Nothing downloaded yet',
                  body: 'Press Download on a film or an episode from the library to watch it here with no '
                      'internet. Downloads are kept inside Campfire, and play only here.',
                )
              : ListView(
                  padding: EdgeInsets.fromLTRB(gutter, 4, gutter, 28),
                  children: [
                    Padding(
                      padding: const EdgeInsets.only(bottom: 12),
                      child: Text(
                        '${items.length} on this device · ${sizeLabel(used)}. Each stays playable for 30 days '
                        'after Campfire last reached the internet.',
                        style: const TextStyle(color: AppColors.textTertiary, fontSize: 12.5),
                      ),
                    ),
                    GridView.count(
                      crossAxisCount: columns,
                      shrinkWrap: true,
                      physics: const NeverScrollableScrollPhysics(),
                      mainAxisSpacing: 12,
                      crossAxisSpacing: 12,
                      childAspectRatio: columns == 1 ? 3.2 : 2.6,
                      children: [for (final d in items) _DownloadTile(item: d, store: store)],
                    ),
                  ],
                ),
    );
  }
}

class _DownloadTile extends StatelessWidget {
  final DownloadItem item;
  final DownloadStore store;
  const _DownloadTile({required this.item, required this.store});

  @override
  Widget build(BuildContext context) {
    final blocked = store.whyNotPlayable(item);
    final playable = blocked == null;
    final status = switch (item.state) {
      DownloadState.done => playable ? _left(item) : blocked,
      DownloadState.downloading => 'Downloading · ${(item.fraction * 100).round()}% of ${sizeLabel(item.bytesTotal)}',
      DownloadState.queued => 'Waiting to download',
      DownloadState.paused => item.error ?? 'Paused · ${(item.fraction * 100).round()}%',
      DownloadState.failed => item.error ?? 'Stopped',
    };
    final thumb = store.thumbFor(item);

    return Material(
      color: AppColors.surface,
      borderRadius: BorderRadius.circular(AppRadius.md),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: playable ? () => _play(context) : null,
        child: Row(
          children: [
            AspectRatio(
              aspectRatio: 16 / 9,
              child: Stack(
                fit: StackFit.expand,
                children: [
                  thumb.existsSync()
                      ? Image.file(thumb, fit: BoxFit.cover, errorBuilder: (_, _, _) => const _Blank())
                      : const _Blank(),
                  if (playable)
                    const Center(child: Icon(Icons.play_circle_fill, color: Colors.white, size: 38)),
                  if (item.state != DownloadState.done)
                    Positioned(
                      left: 0,
                      right: 0,
                      bottom: 0,
                      child: LinearProgressIndicator(
                        value: item.state == DownloadState.queued ? null : item.fraction,
                        minHeight: 3,
                        color: AppColors.accent,
                        backgroundColor: Colors.black45,
                      ),
                    ),
                ],
              ),
            ),
            Expanded(
              child: Padding(
                padding: const EdgeInsets.fromLTRB(12, 8, 4, 8),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisAlignment: MainAxisAlignment.center,
                  children: [
                    Text(item.title, maxLines: 2, overflow: TextOverflow.ellipsis,
                        style: const TextStyle(color: AppColors.foreground, fontWeight: FontWeight.w700, fontSize: 14.5)),
                    if (item.subtitle != null)
                      Text(item.subtitle!, maxLines: 1, overflow: TextOverflow.ellipsis,
                          style: const TextStyle(color: AppColors.textSecondary, fontSize: 12.5)),
                    const SizedBox(height: 4),
                    Text(
                      '${item.qualityLabel} · ${sizeLabel(item.bytesTotal)}',
                      style: const TextStyle(color: AppColors.textTertiary, fontSize: 12),
                    ),
                    Text(status ?? '', maxLines: 2, overflow: TextOverflow.ellipsis,
                        style: TextStyle(color: playable ? AppColors.textTertiary : AppColors.amber, fontSize: 12)),
                  ],
                ),
              ),
            ),
            Column(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                if (item.state == DownloadState.downloading || item.state == DownloadState.queued)
                  IconButton(tooltip: 'Pause', icon: const Icon(Icons.pause, color: AppColors.foreground), onPressed: () => store.pause(item.id))
                else if (item.state == DownloadState.paused || item.state == DownloadState.failed)
                  IconButton(tooltip: 'Carry on', icon: const Icon(Icons.download_outlined, color: AppColors.foreground), onPressed: () => store.resume(item.id)),
                IconButton(
                  tooltip: 'Delete download',
                  icon: const Icon(Icons.delete_outline, color: AppColors.textSecondary),
                  onPressed: () => _confirmDelete(context),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }

  static String? _left(DownloadItem d) {
    final days = d.licensedUntil.difference(DateTime.now()).inDays;
    final watched = d.durationSeconds > 0 && d.positionSeconds > 10
        ? '${((d.positionSeconds / d.durationSeconds) * 100).clamp(0, 100).round()}% watched · '
        : '';
    return days <= 3 ? '${watched}Renews when online · ${days < 1 ? 'today' : '$days days left'}' : '${watched}Ready to watch offline';
  }

  Future<void> _confirmDelete(BuildContext context) async {
    final yes = await showDialog<bool>(
      context: context,
      builder: (dialog) => AlertDialog(
        title: const Text('Delete download?'),
        content: Text('${item.title} will be taken off this device. You can download it again any time.'),
        actions: [
          TextButton(onPressed: () => Navigator.of(dialog).pop(false), child: const Text('Keep')),
          FilledButton(onPressed: () => Navigator.of(dialog).pop(true), child: const Text('Delete')),
        ],
      ),
    );
    if (yes == true) await store.delete(item.id);
  }

  void _play(BuildContext context) {
    Navigator.of(context, rootNavigator: true).push(MaterialPageRoute(builder: (_) => OfflinePlayerScreen(item: item)));
  }
}

class _Blank extends StatelessWidget {
  const _Blank();

  @override
  Widget build(BuildContext context) =>
      const ColoredBox(color: AppColors.bgElevated, child: Icon(Icons.movie_outlined, color: AppColors.textTertiary));
}

/// Plays a download in Campfire's own player, decrypting it as it's read ([OfflineServer]). Works
/// with no network: the video's details were kept when it was downloaded. Where the viewer got to is
/// kept on the device, and sent to the server too whenever it can be reached.
class OfflinePlayerScreen extends StatefulWidget {
  final DownloadItem item;
  const OfflinePlayerScreen({super.key, required this.item});

  @override
  State<OfflinePlayerScreen> createState() => _OfflinePlayerScreenState();
}

class _OfflinePlayerScreenState extends State<OfflinePlayerScreen> {
  Uri? _url;
  String? _problem;

  /// The video as the player wants it, with nowhere to go next: the next episode or a suggestion
  /// would need the network.
  late final VideoResponse _video = VideoResponse.fromJson({
    ...widget.item.video,
    'upNext': null,
    'suggestions': const [],
    'nextFileId': null,
    'previousFileId': null,
    'episodes': const [],
    'initialPositionSeconds': 0,
    'initialCompleted': false,
  });

  @override
  void initState() {
    super.initState();
    _open();
  }

  Future<void> _open() async {
    final store = context.read<DownloadStore>();
    final blocked = store.whyNotPlayable(widget.item);
    if (blocked != null) {
      setState(() => _problem = blocked);
      return;
    }
    final key = await store.keyFor(widget.item);
    final file = store.fileFor(widget.item);
    if (key == null || !await file.exists()) {
      if (mounted) setState(() => _problem = "This download can't be opened on this device any more. Delete it and download it again.");
      return;
    }
    final url = await OfflineServer.serve(file, CtrCipher(key.key, key.iv));
    if (mounted) {
      setState(() => _url = url);
    } else {
      OfflineServer.release(url);
    }
  }

  @override
  void dispose() {
    final url = _url;
    if (url != null) OfflineServer.release(url);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final url = _url;
    if (url == null) {
      return Scaffold(
        backgroundColor: Colors.black,
        appBar: AppBar(backgroundColor: Colors.black),
        body: Center(
          child: _problem == null
              ? const CircularProgressIndicator(color: Colors.white70)
              : Padding(
                  padding: const EdgeInsets.all(24),
                  child: Text(_problem!, textAlign: TextAlign.center, style: const TextStyle(color: Colors.white70, fontSize: 15)),
                ),
        ),
      );
    }
    final store = context.read<DownloadStore>();
    final item = widget.item;
    return Scaffold(
      backgroundColor: Colors.black,
      body: MediaKitVideoPlayer(
        video: _video,
        stream: SourceStream(url: url.toString()),
        startAt: item.durationSeconds > 0 && item.positionSeconds >= item.durationSeconds - 30 ? 0 : item.positionSeconds,
        onProgress: (position, duration) => store.savePosition(item.id, position, duration),
        onExit: () => Navigator.of(context).maybePop(),
      ),
    );
  }
}

/// The downloads entry in the platform's terms, for the Profile list.
String get downloadsHint => Platform.isWindows
    ? 'Watch with no internet. Kept inside Campfire on this PC'
    : 'Watch with no internet. Kept inside Campfire on this phone';
