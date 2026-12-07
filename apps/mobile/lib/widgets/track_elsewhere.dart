import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';
import '../models/browse.dart';
import '../services/api_client.dart';
import '../services/opinion_store.dart';
import '../services/tracking_store.dart';
import '../theme/app_theme.dart';

/// "Watching it somewhere else?" under a title's buttons (web components/TrackElsewhere.tsx): says
/// which service, then for a series keeps count of episodes with one press each. Campfire can't see
/// into Netflix and the rest, so this is the viewer's own note of where they are.
class TrackElsewhere extends StatefulWidget {
  final String type; // "movie" | "tv"
  final String id;

  const TrackElsewhere({super.key, required this.type, required this.id});

  @override
  State<TrackElsewhere> createState() => _TrackElsewhereState();
}

class _TrackElsewhereState extends State<TrackElsewhere> {
  final _other = TextEditingController();
  final _season = TextEditingController();
  final _episode = TextEditingController();
  bool _picking = false;
  bool _editing = false;
  bool _busy = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) context.read<TrackingStore>().ensureLoaded();
    });
  }

  @override
  void dispose() {
    _other.dispose();
    _season.dispose();
    _episode.dispose();
    super.dispose();
  }

  Future<void> _run(Future<void> Function() work, {VoidCallback? then}) async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await work();
      if (mounted && then != null) setState(then);
    } catch (e) {
      if (mounted) setState(() => _error = e is ApiException ? e.message : "That wasn't saved. Try again.");
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Widget _chip(String label, VoidCallback onTap, {bool strong = false}) => OutlinedButton(
        onPressed: _busy ? null : onTap,
        style: OutlinedButton.styleFrom(
          minimumSize: const Size(0, 40),
          padding: const EdgeInsets.symmetric(horizontal: 14),
          foregroundColor: strong ? AppColors.amber : AppColors.foreground,
          backgroundColor: strong ? AppColors.amber.withValues(alpha: 0.15) : Colors.transparent,
          side: BorderSide(color: strong ? AppColors.amber : AppColors.dividerStrong),
          shape: const StadiumBorder(),
          textStyle: const TextStyle(fontWeight: FontWeight.w600, fontSize: 13.5),
        ),
        child: Text(label),
      );

  Widget _box(List<Widget> children) => Container(
        width: double.infinity,
        padding: const EdgeInsets.all(14),
        decoration: BoxDecoration(
          color: AppColors.surface,
          borderRadius: BorderRadius.circular(AppRadius.md),
          border: Border.all(color: AppColors.divider),
        ),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: children),
      );

  Widget? get _errorLine => _error == null
      ? null
      : Padding(
          padding: const EdgeInsets.only(top: 8),
          child: Text(_error!, style: const TextStyle(color: AppColors.danger, fontSize: 12.5)),
        );

  @override
  Widget build(BuildContext context) {
    final store = context.watch<TrackingStore>();
    if (!store.available) return const SizedBox.shrink();
    final type = widget.type;
    final id = widget.id;
    final tracked = store.of(type, id);

    if (tracked == null) {
      if (!_picking) {
        return Align(
          alignment: Alignment.centerLeft,
          child: TextButton(
            onPressed: () => setState(() => _picking = true),
            style: TextButton.styleFrom(padding: EdgeInsets.zero, foregroundColor: AppColors.textSecondary),
            child: const Text('Watching it somewhere else?'),
          ),
        );
      }
      void start(String service) => _run(() => store.set(type, id, service: service), then: () => _picking = false);
      return _box([
        const Text('Where are you watching it? Campfire will keep your place.', style: TextStyle(color: AppColors.textSecondary, fontSize: 13)),
        const SizedBox(height: 10),
        Wrap(spacing: 8, runSpacing: 8, children: [for (final s in tasteServices) _chip(s.label, () => start(s.label))]),
        const SizedBox(height: 10),
        Row(
          children: [
            Expanded(
              child: TextField(
                controller: _other,
                maxLength: 40,
                textInputAction: TextInputAction.done,
                onSubmitted: (v) => v.trim().isEmpty ? null : start(v.trim()),
                style: const TextStyle(color: AppColors.foreground, fontSize: 14),
                decoration: const InputDecoration(labelText: 'Somewhere else', counterText: '', isDense: true),
              ),
            ),
            const SizedBox(width: 8),
            _chip('Track it', () {
              if (_other.text.trim().isNotEmpty) start(_other.text.trim());
            }),
            TextButton(
              onPressed: () => setState(() => _picking = false),
              child: const Text('Cancel', style: TextStyle(color: AppColors.textSecondary)),
            ),
          ],
        ),
        ?_errorLine,
      ]);
    }

    final isSeries = tracked.item.isSeries;
    final next = tracked.next;
    final watchedTo = isSeries && tracked.season != null && tracked.episode != null ? spotLabel(tracked.season!, tracked.episode!) : null;
    return _box([
      Text.rich(
        TextSpan(
          children: [
            TextSpan(text: tracked.line, style: const TextStyle(color: AppColors.foreground, fontWeight: FontWeight.w700)),
            if (tracked.service != null) TextSpan(text: ' · on ${tracked.service}', style: const TextStyle(color: AppColors.textSecondary)),
            if (watchedTo != null) TextSpan(text: ' · watched up to $watchedTo', style: const TextStyle(color: AppColors.textTertiary)),
          ],
        ),
        style: const TextStyle(fontSize: 13.5),
      ),
      const SizedBox(height: 10),
      Wrap(
        spacing: 8,
        runSpacing: 8,
        crossAxisAlignment: WrapCrossAlignment.center,
        children: [
          if (isSeries && next != null) _chip('Watched ${spotLabel(next.season, next.episode)}', () => _run(() => store.watchedNext(id)), strong: true),
          if (isSeries)
            _chip('Set episode', () {
              setState(() {
                _season.text = '${tracked.season ?? 1}';
                _episode.text = tracked.episode == null ? '' : '${tracked.episode}';
                _editing = !_editing;
              });
            }),
          if (!isSeries || tracked.caughtUp)
            _chip('Finished it', () {
              final opinions = context.read<OpinionStore>();
              _run(() async {
                await opinions.set(type, id, watched: true);
                await store.stop(type, id);
              });
            }),
          TextButton(
            onPressed: _busy ? null : () => _run(() => store.stop(type, id)),
            child: const Text('Stop tracking', style: TextStyle(color: AppColors.textSecondary)),
          ),
        ],
      ),
      if (_editing) ...[
        const SizedBox(height: 10),
        Row(
          crossAxisAlignment: CrossAxisAlignment.end,
          children: [
            SizedBox(width: 90, child: _number(_season, 'Season')),
            const SizedBox(width: 8),
            SizedBox(width: 150, child: _number(_episode, 'Last episode watched')),
            const SizedBox(width: 8),
            _chip('Save', () {
              final season = int.tryParse(_season.text);
              if (season == null || season < 1) {
                setState(() => _error = 'Enter the season.');
                return;
              }
              _run(() => store.set(type, id, spot: true, season: season, episode: int.tryParse(_episode.text)), then: () => _editing = false);
            }),
          ],
        ),
      ],
      ?_errorLine,
    ]);
  }

  Widget _number(TextEditingController controller, String label) => TextField(
        controller: controller,
        keyboardType: TextInputType.number,
        inputFormatters: [FilteringTextInputFormatter.digitsOnly, LengthLimitingTextInputFormatter(4)],
        style: const TextStyle(color: AppColors.foreground, fontSize: 14),
        decoration: InputDecoration(labelText: label, isDense: true),
      );
}
