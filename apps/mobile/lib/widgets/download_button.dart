import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../services/api_client.dart';
import '../services/downloads/download_store.dart';
import '../screens/downloads_screen.dart';
import '../theme/app_theme.dart';

/// How a download button looks where it's put: a plain icon (the player's top bar, an episode row),
/// a tile with a label (the player's row of actions on a phone), or a full button (a film's panel).
enum DownloadButtonStyle { icon, tile, button }

/// Downloads a library video for watching offline (services/downloads/download_store.dart), and
/// shows how that's going: a ring while it downloads (press to pause), a tick when it's done. Only
/// on Android and Windows, and only against a server that has downloads.
class DownloadButton extends StatelessWidget {
  final String fileId;
  final String title;
  final String? subtitle;
  final DownloadButtonStyle style;

  /// White on the player, the theme's colours elsewhere.
  final Color? color;

  const DownloadButton({
    super.key,
    required this.fileId,
    required this.title,
    this.subtitle,
    this.style = DownloadButtonStyle.icon,
    this.color,
  });

  @override
  Widget build(BuildContext context) {
    if (!DownloadStore.supported) return const SizedBox.shrink();
    final store = context.watch<DownloadStore>();
    if (!store.available) return const SizedBox.shrink();
    final item = store.byFileId(fileId);
    final ink = color ?? AppColors.foreground;

    final (IconData icon, String label, String hint) = switch (item?.state) {
      null => (Icons.download_outlined, 'Download', 'Download to watch offline'),
      DownloadState.done => (Icons.download_done, 'Downloaded', 'Downloaded. Open your downloads'),
      DownloadState.queued => (Icons.schedule, 'Waiting', 'Waiting to download. Press to pause'),
      DownloadState.downloading => (Icons.pause, '${(item!.fraction * 100).round()}%', 'Downloading. Press to pause'),
      DownloadState.paused => (Icons.download_outlined, 'Paused', 'Paused. Press to carry on'),
      DownloadState.failed => (Icons.refresh, 'Retry', item!.error ?? 'It stopped. Press to try again'),
    };
    final done = item?.state == DownloadState.done;
    final busy = item != null && (item.state == DownloadState.downloading || item.state == DownloadState.queued);
    final tint = done ? AppColors.live : ink;

    Widget glyph({double size = 22}) => busy
        ? SizedBox(
            width: size + 4,
            height: size + 4,
            child: Stack(
              alignment: Alignment.center,
              children: [
                CircularProgressIndicator(
                  value: item.state == DownloadState.queued ? null : item.fraction,
                  strokeWidth: 2.4,
                  color: AppColors.accent,
                  backgroundColor: ink.withValues(alpha: 0.2),
                ),
                Icon(icon, size: size * 0.62, color: ink),
              ],
            ),
          )
        : Icon(icon, size: size, color: tint);

    void onTap() => _pressed(context, store, item);

    return switch (style) {
      DownloadButtonStyle.icon => IconButton(tooltip: hint, onPressed: onTap, icon: glyph()),
      DownloadButtonStyle.tile => Semantics(
          button: true,
          label: hint,
          excludeSemantics: true,
          child: InkWell(
            borderRadius: BorderRadius.circular(AppRadius.md),
            onTap: onTap,
            child: ConstrainedBox(
              constraints: const BoxConstraints(minHeight: 60),
              child: Column(
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  glyph(size: 23),
                  const SizedBox(height: 6),
                  Text(label, style: TextStyle(color: done ? AppColors.live : AppColors.textSecondary, fontSize: 11, fontWeight: FontWeight.w600)),
                ],
              ),
            ),
          ),
        ),
      DownloadButtonStyle.button => Tooltip(
          message: hint,
          child: OutlinedButton.icon(
            onPressed: onTap,
            icon: glyph(size: 20),
            label: Text(item == null ? 'Download' : label),
            style: OutlinedButton.styleFrom(
              minimumSize: const Size(0, 48),
              foregroundColor: tint,
              side: const BorderSide(color: AppColors.dividerStrong),
            ),
          ),
        ),
    };
  }

  Future<void> _pressed(BuildContext context, DownloadStore store, DownloadItem? item) async {
    final messenger = ScaffoldMessenger.maybeOf(context);
    switch (item?.state) {
      case DownloadState.done:
        await openDownloads(context);
        return;
      case DownloadState.downloading || DownloadState.queued:
        store.pause(item!.id);
        return;
      case DownloadState.paused || DownloadState.failed:
        store.resume(item!.id);
        return;
      case null:
        break;
    }
    try {
      final options = await store.options(fileId);
      if (options.isEmpty || !context.mounted) {
        messenger?.showSnackBar(const SnackBar(content: Text("This video can't be downloaded.")));
        return;
      }
      final picked = options.length == 1 ? options.first : await _pickQuality(context, options);
      if (picked == null) return;
      await store.start(fileId, picked, title: title, subtitle: subtitle);
      messenger?.showSnackBar(SnackBar(content: Text('Downloading $title. Find it in your downloads.')));
    } on ApiException catch (e) {
      messenger?.showSnackBar(SnackBar(content: Text(e.message)));
    } catch (_) {
      messenger?.showSnackBar(const SnackBar(content: Text("Couldn't start the download. Check your connection.")));
    }
  }

  static Future<DownloadOption?> _pickQuality(BuildContext context, List<DownloadOption> options) {
    return showModalBottomSheet<DownloadOption>(
      context: context,
      backgroundColor: AppColors.bgElevated,
      showDragHandle: true,
      builder: (sheet) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Padding(
              padding: EdgeInsets.fromLTRB(20, 0, 20, 8),
              child: Text('Download quality', style: TextStyle(color: AppColors.foreground, fontSize: 17, fontWeight: FontWeight.w700)),
            ),
            for (final o in options)
              ListTile(
                leading: Icon(o.quality == 'original' ? Icons.high_quality_outlined : Icons.sd_outlined, color: AppColors.textSecondary),
                title: Text(o.quality == 'original' ? 'Original (best)' : o.label, style: const TextStyle(color: AppColors.foreground)),
                subtitle: o.bytes == null ? null : Text(sizeLabel(o.bytes!), style: const TextStyle(color: AppColors.textTertiary)),
                onTap: () => Navigator.of(sheet).pop(o),
              ),
            const SizedBox(height: 8),
          ],
        ),
      ),
    );
  }
}
