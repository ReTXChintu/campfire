import 'package:flutter/foundation.dart';
import '../models/catalog.dart';
import 'api_client.dart';
import 'catalog_service.dart';
import 'watch_events.dart';

/// Every saved place the library's answer carries, by file. A film in several versions goes by the
/// one played last, whose own `fileId` is what to carry on with (web lib/progress.ts).
Map<String, WatchProgress> libraryProgress(LibraryResponse data) {
  final map = {
    for (final p in data.progress) p.fileId: p,
    for (final entry in data.continueWatching) entry.progress.fileId: entry.progress,
  };
  final never = DateTime.fromMillisecondsSinceEpoch(0);
  for (final item in data.videos) {
    if (item is! CatalogVideoItem || item.versions.isEmpty) continue;
    WatchProgress? last;
    for (final v in item.versions) {
      final p = map[v.id];
      if (p != null && (last == null || (p.updatedAt ?? never).isAfter(last.updatedAt ?? never))) last = p;
    }
    if (last != null) map[item.id] = last;
  }
  return map;
}

/// One in-memory copy of `GET /api/library`, shared by Home, Search and Browse.
///
/// Those three screens are separate navigation branches that all read the same library payload,
/// and there is **no search endpoint on the backend** — search and the browse grid filter this
/// list client-side. Fetching it once and notifying, rather than once per screen, is both the
/// cheaper and the more consistent option (a pull-to-refresh on Home updates search results too).
class LibraryStore extends ChangeNotifier {
  LibraryStore() {
    WatchEvents.playerClosed.addListener(_onPlayerClosed);
  }

  @override
  void dispose() {
    WatchEvents.playerClosed.removeListener(_onPlayerClosed);
    super.dispose();
  }

  void _onPlayerClosed() {
    if (_data != null) refreshQuietly();
  }

  LibraryResponse? _data;
  Object? _error;
  bool _loading = false;

  LibraryResponse? get data => _data;
  Object? get error => _error;
  bool get loading => _loading;
  bool get hasData => _data != null;

  /// Every published folder and video in one list — what Search and Browse filter over.
  List<CatalogListItem> get allItems {
    final data = _data;
    if (data == null) return const [];
    return [...data.folders, ...data.videos];
  }

  Map<String, WatchProgress> get progressByFileId {
    final data = _data;
    return data == null ? const {} : libraryProgress(data);
  }

  /// Loads once; a second caller while a load is in flight (or after one succeeded) is a no-op.
  Future<void> ensureLoaded() async {
    if (_loading || _data != null) return;
    await refresh();
  }

  /// Videos taken off Continue watching that the server's answer may still list, until it's asked again.
  final Set<String> _removedFromContinue = {};

  /// Continue watching as the viewer should see it: without what they've just removed.
  List<ContinueWatchingEntry> get continueWatching => [
        for (final e in _data?.continueWatching ?? const <ContinueWatchingEntry>[])
          if (!_removedFromContinue.contains(e.progress.fileId)) e,
      ];

  /// Takes a video off Continue watching: its saved place goes (backend DELETE /api/progress). Gone
  /// from the row at once; it comes back if the server says no.
  Future<void> removeFromContinueWatching(String fileId) async {
    _removedFromContinue.add(fileId);
    notifyListeners();
    try {
      await ApiClient.delete('/api/progress/${Uri.encodeComponent(fileId)}');
      await refreshQuietly();
    } catch (_) {
      _removedFromContinue.remove(fileId);
      notifyListeners();
      rethrow;
    }
  }

  /// Re-fetches without the loading flicker — what runs when the player closes, so the progress
  /// you just made is on the cards you land back on. Keeps the old data if the fetch fails.
  Future<void> refreshQuietly() async {
    if (_loading) return;
    try {
      _data = await CatalogService.fetchLibrary();
      _error = null;
      notifyListeners();
    } catch (_) {
      // The data on screen is still valid, just slightly stale.
    }
  }

  Future<void> refresh() async {
    _loading = true;
    _error = null;
    notifyListeners();
    try {
      _data = await CatalogService.fetchLibrary();
    } catch (error) {
      _error = error;
    }
    _loading = false;
    notifyListeners();
  }
}
