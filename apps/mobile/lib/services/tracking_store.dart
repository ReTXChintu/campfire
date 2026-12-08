import 'package:flutter/foundation.dart';
import '../models/feed.dart';
import 'api_client.dart';

/// A title the viewer is watching on another service (backend lib/tracking.ts; web lib/tracking.ts).
class TrackedTitle {
  final TitleItem item;
  final String? service;

  /// The last episode watched; both null when not started, episode alone null for "in season N".
  final int? season;
  final int? episode;

  /// The next episode to watch, when there is one and it's known.
  final ({int season, int episode})? next;
  final bool caughtUp;

  /// Where they stopped partway, when that's known (from Trakt): the episode — nulls for a film —
  /// and how far through it, in percent.
  final ({int? season, int? episode, int percent})? paused;

  const TrackedTitle({required this.item, this.service, this.season, this.episode, this.next, this.caughtUp = false, this.paused});

  String get key => '${item.tmdbType}:${item.tmdbId}';

  static TrackedTitle? tryParse(Object? json) {
    final item = TitleItem.tryParse(json);
    if (item == null || json is! Map<String, dynamic>) return null;
    final next = json['next'];
    final paused = json['paused'];
    return TrackedTitle(
      item: item,
      service: json['service'] as String?,
      season: (json['season'] as num?)?.toInt(),
      episode: (json['episode'] as num?)?.toInt(),
      next: next is Map<String, dynamic> && next['season'] is num && next['episode'] is num
          ? (season: (next['season'] as num).toInt(), episode: (next['episode'] as num).toInt())
          : null,
      caughtUp: json['caughtUp'] == true,
      paused: paused is Map<String, dynamic> && paused['percent'] is num
          ? (
              season: (paused['season'] as num?)?.toInt(),
              episode: (paused['episode'] as num?)?.toInt(),
              percent: (paused['percent'] as num).round(),
            )
          : null,
    );
  }

  /// Where it's up to, in a few words (web `trackedLine`).
  String get line {
    // Stopped partway through something: that's where to carry on.
    final p = paused;
    if (p != null) {
      final through = '${p.percent}% through';
      return p.season != null && p.episode != null ? '${spotLabel(p.season!, p.episode!)}, $through' : through;
    }
    if (!item.isSeries) return 'Watching';
    if (caughtUp) return 'Caught up';
    final n = next;
    if (n != null) return season == null ? 'Start with ${spotLabel(n.season, n.episode)}' : 'Next: ${spotLabel(n.season, n.episode)}';
    return season != null ? 'In season $season' : 'Watching';
  }
}

String spotLabel(int season, int episode) => 'S$season E$episode';

/// Everything the viewer is watching elsewhere, read whole so a title's panel can look itself up.
class TrackingStore extends ChangeNotifier {
  List<TrackedTitle> _items = const [];
  bool _loaded = false;
  bool _loading = false;
  bool _available = true;

  List<TrackedTitle> get items => _items;

  /// False against a server from before tracking: its control and row are left out.
  bool get available => _available;

  /// Puts a list in place without asking the server, for tests.
  @visibleForTesting
  void debugSet(List<TrackedTitle> items) {
    _items = items;
    _loaded = true;
    notifyListeners();
  }

  TrackedTitle? of(String type, String id) {
    for (final t in _items) {
      if (t.key == '$type:$id') return t;
    }
    return null;
  }

  Future<void> ensureLoaded() async {
    if (_loaded || _loading) return;
    await refresh();
  }

  Future<void> refresh() async {
    _loading = true;
    try {
      final data = await ApiClient.get('/api/tracking') as Map<String, dynamic>;
      _items = [for (final e in (data['items'] as List? ?? const [])) ?TrackedTitle.tryParse(e)];
      _loaded = true;
      _available = true;
      notifyListeners();
    } on ApiException catch (e) {
      if (e.status == 404) {
        _available = false;
        notifyListeners();
      }
    } catch (_) {
      // The row just isn't there; the next change rereads.
    } finally {
      _loading = false;
    }
  }

  /// Starts tracking, or moves where it's up to. Throws [ApiException] when refused.
  Future<void> set(String type, String id, {String? service, int? season, int? episode, bool spot = false}) async {
    await ApiClient.put('/api/tracking/$type/$id', {
      'service': ?service,
      if (spot) 'season': season,
      if (spot) 'episode': episode,
    });
    await refresh();
  }

  /// One more episode watched.
  Future<void> watchedNext(String id) async {
    await ApiClient.post('/api/tracking/tv/$id/next');
    await refresh();
  }

  Future<void> stop(String type, String id) async {
    await ApiClient.delete('/api/tracking/$type/$id');
    await refresh();
  }
}
