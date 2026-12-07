import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import '../services/api_client.dart';
import '../theme/app_theme.dart';
import 'explore_detail.dart';
import 'ui_kit.dart';

/// One title in a recap (backend lib/recap.ts).
class RecapTitle {
  final String title;
  final String? posterUrl;
  final int? episodes;
  final int minutes;
  final Map<String, dynamic> target;

  const RecapTitle({required this.title, required this.minutes, required this.target, this.posterUrl, this.episodes});

  static RecapTitle? tryParse(Object? json) {
    if (json is! Map<String, dynamic> || json['title'] is! String || json['target'] is! Map<String, dynamic>) return null;
    return RecapTitle(
      title: json['title'] as String,
      posterUrl: json['posterUrl'] as String?,
      episodes: (json['episodes'] as num?)?.toInt(),
      minutes: (json['minutes'] as num?)?.toInt() ?? 0,
      target: json['target'] as Map<String, dynamic>,
    );
  }
}

/// A viewer's month or year in review, from their own watch history.
class Recap {
  final String label;
  final int minutes;
  final int films;
  final int series;
  final int episodes;
  final List<({String name, int minutes})> genres;
  final List<RecapTitle> titles;

  const Recap({required this.label, this.minutes = 0, this.films = 0, this.series = 0, this.episodes = 0, this.genres = const [], this.titles = const []});

  factory Recap.fromJson(Map<String, dynamic> json) => Recap(
        label: json['label'] as String? ?? '',
        minutes: (json['minutes'] as num?)?.toInt() ?? 0,
        films: (json['films'] as num?)?.toInt() ?? 0,
        series: (json['series'] as num?)?.toInt() ?? 0,
        episodes: (json['episodes'] as num?)?.toInt() ?? 0,
        genres: [
          for (final g in (json['genres'] as List? ?? const []))
            if (g is Map<String, dynamic> && g['name'] is String) (name: g['name'] as String, minutes: (g['minutes'] as num?)?.toInt() ?? 0),
        ],
        titles: [for (final t in (json['titles'] as List? ?? const [])) ?RecapTitle.tryParse(t)],
      );
}

/// "3 h 15 min", "45 min" (web RecapPage.tsx).
String recapDuration(int minutes) {
  final h = minutes ~/ 60;
  final m = minutes % 60;
  return h == 0 ? '$m min' : (m == 0 ? '$h h' : '$h h $m min');
}

/// The month or year in review, opened from Profile (web routes/RecapPage.tsx).
Future<void> showRecapSheet(BuildContext context) {
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    backgroundColor: AppColors.bgElevated,
    shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(AppRadius.lg))),
    builder: (sheet) => _RecapSheet(host: context),
  );
}

class _RecapSheet extends StatefulWidget {
  /// The screen under the sheet: a title is opened from there once the sheet has closed.
  final BuildContext host;

  const _RecapSheet({required this.host});

  @override
  State<_RecapSheet> createState() => _RecapSheetState();
}

class _RecapSheetState extends State<_RecapSheet> {
  String _period = 'month';
  late Future<Recap> _future = _load();

  Future<Recap> _load() async => Recap.fromJson(await ApiClient.get('/api/recap?period=$_period') as Map<String, dynamic>);

  void _setPeriod(String period) => setState(() {
        _period = period;
        _future = _load();
      });

  void _open(RecapTitle title) {
    Navigator.of(context).pop();
    final host = widget.host;
    final id = title.target['id'];
    if (id is! String || !host.mounted) return;
    switch (title.target['kind']) {
      case 'folder':
        host.push('/folder/$id');
      case 'video':
        host.push('/watch/$id');
      case 'title':
        final type = title.target['type'];
        if (type is String) showExploreDetail(host, tmdbType: type, tmdbId: id);
    }
  }

  Widget _tile(String label, String value) => Expanded(
        child: Container(
          padding: const EdgeInsets.all(12),
          decoration: BoxDecoration(color: AppColors.surface, borderRadius: BorderRadius.circular(AppRadius.md), border: Border.all(color: AppColors.divider)),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(label.toUpperCase(), style: const TextStyle(color: AppColors.textTertiary, fontSize: 10.5, fontWeight: FontWeight.w700, letterSpacing: 0.8)),
              const SizedBox(height: 2),
              FittedBox(fit: BoxFit.scaleDown, alignment: Alignment.centerLeft, child: Text(value, style: AppTheme.display(fontSize: 26))),
            ],
          ),
        ),
      );

  @override
  Widget build(BuildContext context) {
    return SafeArea(
      child: ConstrainedBox(
        constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(context).height * 0.88),
        child: FutureBuilder<Recap>(
          future: _future,
          builder: (context, snapshot) {
            final data = snapshot.data;
            final loading = snapshot.connectionState != ConnectionState.done;
            final most = data == null || data.genres.isEmpty ? 0 : data.genres.first.minutes;
            return ListView(
              shrinkWrap: true,
              padding: const EdgeInsets.fromLTRB(20, 20, 20, 24),
              children: [
                const Text('IN REVIEW', style: TextStyle(color: AppColors.textTertiary, fontSize: 11, fontWeight: FontWeight.w700, letterSpacing: 1.4)),
                Text(data == null ? 'Your watching' : 'Your ${data.label}', style: AppTheme.display(fontSize: 30)),
                const SizedBox(height: 10),
                Wrap(
                  spacing: 8,
                  children: [
                    for (final p in const [('month', 'This month'), ('year', 'This year')])
                      ChoiceChip(label: Text(p.$2), selected: _period == p.$1, onSelected: (_) => _setPeriod(p.$1)),
                  ],
                ),
                const SizedBox(height: 14),
                if (loading)
                  const Shimmer(height: 120, radius: AppRadius.md)
                else if (data == null)
                  ErrorRetry(title: "Your review didn't load", error: snapshot.error, onRetry: () => _setPeriod(_period))
                else if (data.titles.isEmpty)
                  Padding(
                    padding: const EdgeInsets.symmetric(vertical: 28),
                    child: Text(
                      'Nothing watched ${_period == 'month' ? 'this month' : 'this year'} yet. What you play in Campfire shows up here.',
                      textAlign: TextAlign.center,
                      style: const TextStyle(color: AppColors.textSecondary, fontSize: 13.5, height: 1.4),
                    ),
                  )
                else ...[
                  Row(children: [_tile('Time watched, about', recapDuration(data.minutes)), const SizedBox(width: 8), _tile(data.films == 1 ? 'Film' : 'Films', '${data.films}')]),
                  const SizedBox(height: 8),
                  Row(children: [_tile('Series', '${data.series}'), const SizedBox(width: 8), _tile(data.episodes == 1 ? 'Episode' : 'Episodes', '${data.episodes}')]),
                  if (data.genres.isNotEmpty) ...[
                    const SizedBox(height: 20),
                    Text('What you were in the mood for', style: AppTheme.display(fontSize: 19)),
                    const SizedBox(height: 10),
                    for (final g in data.genres)
                      Padding(
                        padding: const EdgeInsets.only(bottom: 10),
                        child: Column(
                          children: [
                            Row(
                              children: [
                                Expanded(child: Text(g.name, style: const TextStyle(color: AppColors.foreground, fontWeight: FontWeight.w600, fontSize: 13.5))),
                                Text(recapDuration(g.minutes), style: const TextStyle(color: AppColors.textTertiary, fontSize: 12.5)),
                              ],
                            ),
                            const SizedBox(height: 5),
                            ClipRRect(
                              borderRadius: BorderRadius.circular(4),
                              child: LinearProgressIndicator(
                                value: most == 0 ? 0 : (g.minutes / most).clamp(0.04, 1.0),
                                minHeight: 7,
                                backgroundColor: AppColors.background,
                                color: AppColors.accent,
                              ),
                            ),
                          ],
                        ),
                      ),
                  ],
                  const SizedBox(height: 14),
                  Text('What you watched most', style: AppTheme.display(fontSize: 19)),
                  const SizedBox(height: 6),
                  for (final t in data.titles)
                    InkWell(
                      onTap: () => _open(t),
                      child: Padding(
                        padding: const EdgeInsets.symmetric(vertical: 6),
                        child: Row(
                          children: [
                            ClipRRect(
                              borderRadius: BorderRadius.circular(6),
                              child: Container(
                                width: 40,
                                height: 58,
                                color: AppColors.surface,
                                child: t.posterUrl == null ? null : Image.network(t.posterUrl!, fit: BoxFit.cover, errorBuilder: (_, _, _) => const SizedBox()),
                              ),
                            ),
                            const SizedBox(width: 12),
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(t.title, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(color: AppColors.foreground, fontWeight: FontWeight.w600, fontSize: 14)),
                                  Text(
                                    [recapDuration(t.minutes), if ((t.episodes ?? 0) > 0) '${t.episodes} ${t.episodes == 1 ? 'episode' : 'episodes'}'].join(' · '),
                                    style: const TextStyle(color: AppColors.textTertiary, fontSize: 12),
                                  ),
                                ],
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                  const SizedBox(height: 10),
                  const Text(
                    'Counted from where each title was left when last played, so the time is approximate.',
                    style: TextStyle(color: AppColors.textTertiary, fontSize: 11),
                  ),
                ],
              ],
            );
          },
        ),
      ),
    );
  }
}
