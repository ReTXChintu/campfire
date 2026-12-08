import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../services/came_back.dart';
import '../services/opinion_store.dart';
import '../services/tracking_store.dart';
import '../theme/app_theme.dart';

/// "How far did you get?" — asked when the viewer comes back to the app after leaving to watch
/// something on a streaming service (services/came_back.dart; web CameBackPrompt.tsx). One press
/// counts an episode, or marks a film finished; the place is kept under Watching elsewhere. Wraps
/// the whole app (main.dart), so it shows wherever they come back to.
class CameBackWatcher extends StatefulWidget {
  final Widget child;
  const CameBackWatcher({super.key, required this.child});

  @override
  State<CameBackWatcher> createState() => _CameBackWatcherState();
}

class _CameBackWatcherState extends State<CameBackWatcher> with WidgetsBindingObserver {
  OpenedElsewhere? _left;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _look();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) _look();
  }

  Future<void> _look() async {
    final left = await CameBack.toAsk().catchError((_) => null);
    if (!mounted) return;
    if (left != null) context.read<TrackingStore>().refresh().catchError((_) {});
    setState(() => _left = left);
  }

  void _done() {
    CameBack.clear().catchError((_) {});
    if (mounted) setState(() => _left = null);
  }

  @override
  Widget build(BuildContext context) {
    final left = _left;
    return Stack(
      children: [
        widget.child,
        if (left != null)
          Positioned(
            left: 0,
            right: 0,
            bottom: 0,
            child: SafeArea(
              minimum: const EdgeInsets.all(14),
              child: Align(
                alignment: Alignment.bottomRight,
                child: ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 400),
                  child: CameBackCard(key: ValueKey('${left.type}:${left.id}:${left.at}'), left: left, onDone: _done),
                ),
              ),
            ),
          ),
      ],
    );
  }
}

/// The question itself, for the title they left to watch.
class CameBackCard extends StatefulWidget {
  final OpenedElsewhere left;
  final VoidCallback onDone;
  const CameBackCard({super.key, required this.left, required this.onDone});

  @override
  State<CameBackCard> createState() => _CameBackCardState();
}

class _CameBackCardState extends State<CameBackCard> {
  int _counted = 0;
  bool _busy = false;

  Future<void> _run(Future<void> Function() work, {bool thenDone = false}) async {
    if (_busy) return;
    setState(() => _busy = true);
    try {
      await work();
      if (mounted && !thenDone) setState(() => _counted++);
    } catch (_) {
      // Not saved: the question stays, to press again.
    }
    if (!mounted) return;
    setState(() => _busy = false);
    if (thenDone) widget.onDone();
  }

  @override
  Widget build(BuildContext context) {
    final left = widget.left;
    final tracking = context.watch<TrackingStore>();
    final tracked = tracking.of(left.type, left.id);
    // Not known yet, or they stopped tracking it since: nothing to ask.
    if (tracked == null) return const SizedBox.shrink();

    final film = left.type == 'movie';
    final next = tracked.next;
    final title = tracked.item.title;
    final question = film
        ? 'Did you finish $title?'
        : _counted > 0
            ? (next != null ? 'Noted. And ${spotLabel(next.season, next.episode)} of $title?' : "Noted. You're caught up on $title.")
            : 'How far did you get with $title?';

    return Material(
      color: AppColors.bgElevated,
      elevation: 12,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(16),
        side: const BorderSide(color: AppColors.dividerStrong),
      ),
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              'BACK FROM ${left.service.toUpperCase()}',
              style: const TextStyle(color: AppColors.textTertiary, fontSize: 11, fontWeight: FontWeight.w700, letterSpacing: 1.4),
            ),
            const SizedBox(height: 6),
            Semantics(
              liveRegion: true,
              child: Text(question, style: const TextStyle(color: AppColors.foreground, fontSize: 16, fontWeight: FontWeight.w700)),
            ),
            const SizedBox(height: 12),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                if (film)
                  FilledButton(
                    onPressed: _busy
                        ? null
                        : () => _run(() async {
                              await context.read<OpinionStore>().set('movie', left.id, watched: true);
                              // A film that's finished isn't being watched anywhere any more.
                              await tracking.stop('movie', left.id);
                            }, thenDone: true),
                    child: const Text('Finished it'),
                  )
                else if (next != null)
                  FilledButton(
                    onPressed: _busy ? null : () => _run(() => tracking.watchedNext(left.id)),
                    child: Text('Watched ${spotLabel(next.season, next.episode)}'),
                  ),
                OutlinedButton(onPressed: widget.onDone, child: Text(_counted > 0 ? 'Done' : 'Not yet')),
              ],
            ),
          ],
        ),
      ),
    );
  }
}
