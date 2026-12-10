import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:path_provider/path_provider.dart';

import '../../config.dart';
import '../api_client.dart';
import '../device_id_service.dart';
import '../token_store.dart';

/// Videos downloaded for watching offline (backend lib/downloads.ts). Only the library's own files,
/// on Android and Windows. Nothing here is a plain video file: each download is kept as it arrives,
/// encrypted with its own key (AES-256-CTR, the server does it), under a name that says nothing,
/// in the app's private folder; the key is in the app's secure storage (Android's Keystore, Windows'
/// credential store), and only Campfire's own player decrypts it, through [OfflineServer].
///
/// Like Netflix's, each comes with a licence the server renews whenever the app can reach it
/// ([renew]); one that has run out, or a device clock put back past the last renewal, doesn't play
/// until it's renewed. One the library no longer has is deleted. Downloads run one at a time while
/// the app is open; a stopped one carries on from where it was.
class DownloadStore extends ChangeNotifier {
  static const _keyPrefix = 'campfire_dl_';
  static const _storage = FlutterSecureStorage();

  Directory? _dir;
  List<DownloadItem> _items = [];
  bool _loaded = false;
  bool _available = true;
  _Running? _running;
  DateTime _lastIndexWrite = DateTime.fromMillisecondsSinceEpoch(0);
  DateTime _lastNotify = DateTime.fromMillisecondsSinceEpoch(0);

  /// Said once to whoever is looking (a download that was removed, say); cleared by [takeMessage].
  String? _message;

  static bool get supported => !kIsWeb && (Platform.isAndroid || Platform.isWindows);

  List<DownloadItem> get items => List.unmodifiable(_items);
  bool get loaded => _loaded;

  /// False against a server without downloads: the buttons are left out.
  bool get available => _available;

  String? takeMessage() {
    final m = _message;
    _message = null;
    return m;
  }

  DownloadItem? byFileId(String fileId) => _items.where((d) => d.fileId == fileId).firstOrNull;

  /// Reads what's downloaded, carries on with anything unfinished, and renews the licences.
  Future<void> init() async {
    if (!supported || _loaded) return;
    try {
      _dir = await _folder();
      final index = File('${_dir!.path}${Platform.pathSeparator}index.json');
      if (await index.exists()) {
        final raw = jsonDecode(await index.readAsString());
        if (raw is List) _items = [for (final e in raw) ?DownloadItem.tryParse(e)];
      }
      for (final d in _items) {
        if (d.state == DownloadState.downloading) d.state = DownloadState.queued;
        // What's on disk is what counts.
        final file = fileFor(d);
        d.bytesDone = await file.exists() ? await file.length() : 0;
      }
    } catch (_) {
      _items = [];
    }
    _loaded = true;
    notifyListeners();
    _pump();
    unawaited(renew());
  }

  /// Android: the app's own storage, which no other app can read. Windows: under the user's local
  /// app data (not the roaming profile, which these files are far too big for).
  static Future<Directory> _folder() async {
    final String base;
    if (Platform.isWindows) {
      final local = Platform.environment['LOCALAPPDATA'];
      base = local != null ? '$local\\io.iboon\\Campfire' : (await getApplicationSupportDirectory()).path;
    } else {
      base = (await getApplicationSupportDirectory()).path;
    }
    final dir = Directory('$base${Platform.pathSeparator}downloads');
    await dir.create(recursive: true);
    return dir;
  }

  File fileFor(DownloadItem d) => File('${_dir!.path}${Platform.pathSeparator}${d.id}.cfv');
  File thumbFor(DownloadItem d) => File('${_dir!.path}${Platform.pathSeparator}${d.id}.jpg');

  Future<void> _writeIndex() async {
    final dir = _dir;
    if (dir == null) return;
    _lastIndexWrite = DateTime.now();
    final tmp = File('${dir.path}${Platform.pathSeparator}index.json.tmp');
    await tmp.writeAsString(jsonEncode([for (final d in _items) d.toJson()]));
    await tmp.rename('${dir.path}${Platform.pathSeparator}index.json');
  }

  /// The versions of a library video that can be downloaded. Empty when it can't be.
  Future<List<DownloadOption>> options(String fileId) async {
    try {
      final data = await ApiClient.get('/api/downloads/options/${Uri.encodeComponent(fileId)}') as Map<String, dynamic>;
      _available = true;
      return [for (final o in (data['options'] as List? ?? const [])) ?DownloadOption.tryParse(o)];
    } on ApiException catch (e) {
      // A server from before downloads answers with no reason of its own.
      if (e.status == 404 && e.message == 'Not Found') {
        _available = false;
        notifyListeners();
      }
      rethrow;
    }
  }

  /// Starts downloading a library video. Throws [ApiException] with the server's reason (the
  /// device's limit, an age limit) when it's refused.
  Future<void> start(String fileId, DownloadOption option, {required String title, String? subtitle}) async {
    if (!_loaded) await init();
    final existing = byFileId(fileId);
    if (existing != null) {
      if (existing.state == DownloadState.paused || existing.state == DownloadState.failed) resume(existing.id);
      return;
    }
    final deviceId = await DeviceIdService.getDeviceId();
    final grant = await ApiClient.post('/api/downloads', {'fileId': fileId, 'quality': option.quality, 'deviceId': deviceId})
        as Map<String, dynamic>;
    final id = grant['id'] as String;
    await _storage.write(key: '$_keyPrefix$id', value: '${grant['key']}:${grant['iv']}');
    // What the player needs to know about the video, kept so it plays with no network: its title,
    // tracks, the subtitles uploaded for it (their text is in this answer). Going to another episode
    // needs the network, so offline the player has nowhere to go next.
    final video = Map<String, dynamic>.from(await ApiClient.get('/api/video/${Uri.encodeComponent(fileId)}') as Map);
    final now = DateTime.now();
    final item = DownloadItem(
      id: id,
      fileId: fileId,
      quality: option.quality,
      qualityLabel: option.label,
      title: title,
      subtitle: subtitle,
      video: video,
      bytesTotal: (grant['bytes'] as num?)?.toInt() ?? option.bytes ?? 0,
      licensedUntil: DateTime.tryParse(grant['licensedUntil'] as String? ?? '') ?? now,
      renewedAt: now,
      createdAt: now,
    );
    _items = [item, ..._items];
    await _writeIndex();
    notifyListeners();
    unawaited(_saveThumbnail(item));
    _pump();
  }

  Future<void> _saveThumbnail(DownloadItem d) async {
    try {
      final token = await TokenStore.read();
      final client = HttpClient();
      final req = await client.getUrl(Uri.parse('$apiBaseUrl/api/thumbnail/${Uri.encodeComponent(d.fileId)}'));
      if (token != null) req.headers.set('Authorization', 'Bearer $token');
      final res = await req.close();
      if (res.statusCode == 200) {
        await res.pipe(thumbFor(d).openWrite());
        notifyListeners();
      } else {
        await res.drain<void>();
      }
      client.close();
    } catch (_) {
      // The list shows a plain tile instead.
    }
  }

  void pause(String id) {
    final d = _items.where((x) => x.id == id).firstOrNull;
    if (d == null) return;
    if (_running?.id == id) _running!.stop();
    if (d.state != DownloadState.done) d.state = DownloadState.paused;
    unawaited(_writeIndex());
    notifyListeners();
    _pump();
  }

  void resume(String id) {
    final d = _items.where((x) => x.id == id).firstOrNull;
    if (d == null || d.state == DownloadState.done) return;
    d.state = DownloadState.queued;
    d.error = null;
    unawaited(_writeIndex());
    notifyListeners();
    _pump();
  }

  /// Takes a download off this device: its file, its key, and the server's record of it.
  Future<void> delete(String id, {bool tellServer = true}) async {
    final d = _items.where((x) => x.id == id).firstOrNull;
    if (d == null) return;
    if (_running?.id == id) _running!.stop();
    _items = _items.where((x) => x.id != id).toList();
    notifyListeners();
    await _writeIndex();
    await _storage.delete(key: '$_keyPrefix$id');
    for (final f in [fileFor(d), thumbFor(d)]) {
      try {
        if (await f.exists()) await f.delete();
      } catch (_) {}
    }
    if (tellServer) ApiClient.delete('/api/downloads/$id').catchError((_) {});
    _pump();
  }

  /// Renews every download's licence. Ones the server says are gone are deleted. Does nothing
  /// without the network.
  Future<void> renew() async {
    if (_items.isEmpty) return;
    try {
      final deviceId = await DeviceIdService.getDeviceId();
      final data = await ApiClient.post('/api/downloads/renew', {
        'deviceId': deviceId,
        'ids': [for (final d in _items) d.id],
      }) as Map<String, dynamic>;
      final now = DateTime.now();
      for (final l in (data['licenses'] as List? ?? const [])) {
        if (l is! Map) continue;
        final d = _items.where((x) => x.id == l['id']).firstOrNull;
        final until = DateTime.tryParse(l['licensedUntil'] as String? ?? '');
        if (d != null && until != null) {
          d.licensedUntil = until;
          d.renewedAt = now;
        }
      }
      final gone = [for (final g in (data['gone'] as List? ?? const [])) if (g is Map) g];
      for (final g in gone) {
        final d = _items.where((x) => x.id == g['id']).firstOrNull;
        if (d == null) continue;
        _message = switch (g['reason']) {
          'ageLimited' => '${d.title} was removed from your downloads: this account\'s age limit doesn\'t allow it.',
          'removed' => '${d.title} was removed from your downloads: it\'s no longer in the library.',
          _ => '${d.title} was removed from your downloads.',
        };
        await delete(d.id, tellServer: false);
      }
      await _writeIndex();
      notifyListeners();
    } catch (_) {
      // Offline, or signed out: the licences stay as they were until next time.
    }
  }

  /// Whether a finished download may be played now, and if not, why.
  String? whyNotPlayable(DownloadItem d, {DateTime? now}) {
    final at = now ?? DateTime.now();
    if (d.state != DownloadState.done) return 'Still downloading';
    // A clock put back can't stretch a licence.
    if (at.isBefore(d.renewedAt.subtract(const Duration(hours: 1)))) return "This device's clock looks wrong. Connect to the internet to check it.";
    if (at.isAfter(d.licensedUntil)) return 'Its licence has run out. Connect to the internet to renew it.';
    return null;
  }

  /// The key and starting counter a download was encrypted with; null when the key is gone.
  Future<({Uint8List key, Uint8List iv})?> keyFor(DownloadItem d) async {
    final stored = await _storage.read(key: '$_keyPrefix${d.id}');
    final parts = stored?.split(':');
    if (parts == null || parts.length != 2) return null;
    try {
      return (key: base64Decode(parts[0]), iv: base64Decode(parts[1]));
    } catch (_) {
      return null;
    }
  }

  /// Where the viewer got to, kept on the device so offline viewing carries on too.
  void savePosition(String id, double positionSeconds, double durationSeconds) {
    final d = _items.where((x) => x.id == id).firstOrNull;
    if (d == null || positionSeconds < 0) return;
    d.positionSeconds = positionSeconds;
    if (durationSeconds > 0) d.durationSeconds = durationSeconds;
    if (DateTime.now().difference(_lastIndexWrite) > const Duration(seconds: 10)) unawaited(_writeIndex());
  }

  // ---------------------------------------------------------------------------------------------
  // Downloading, one at a time

  void _pump() {
    if (_running != null) return;
    final next = _items.where((d) => d.state == DownloadState.queued).lastOrNull;
    if (next == null) return;
    unawaited(_download(next));
  }

  Future<void> _download(DownloadItem d) async {
    final running = _Running(d.id);
    _running = running;
    d.state = DownloadState.downloading;
    d.error = null;
    notifyListeners();
    IOSink? sink;
    try {
      final file = fileFor(d);
      var from = await file.exists() ? await file.length() : 0;
      final token = await TokenStore.read();
      final req = await running.client.getUrl(Uri.parse('$apiBaseUrl/api/downloads/${d.id}/file'));
      if (token != null) req.headers.set('Authorization', 'Bearer $token');
      if (from > 0) req.headers.set('Range', 'bytes=$from-');
      final res = await req.close();
      if (res.statusCode == 416) {
        await res.drain<void>();
        d.bytesTotal = from;
      } else if (res.statusCode == 404) {
        await res.drain<void>();
        throw const _DownloadFailure("Its licence ran out before it finished. Connect and try again.");
      } else if (res.statusCode == 200 || res.statusCode == 206) {
        // Asked to resume but sent from the start: start over.
        if (res.statusCode == 200 && from > 0) from = 0;
        final total = res.headers.value('content-range')?.split('/').last;
        final length = res.contentLength;
        d.bytesTotal = int.tryParse(total ?? '') ?? (length >= 0 ? from + length : d.bytesTotal);
        sink = file.openWrite(mode: from > 0 ? FileMode.append : FileMode.write);
        d.bytesDone = from;
        await for (final chunk in res) {
          if (running.stopped) break;
          sink.add(chunk);
          d.bytesDone += chunk.length;
          _progress();
        }
        await sink.flush();
        await sink.close();
        sink = null;
      } else {
        await res.drain<void>();
        throw _DownloadFailure('The server answered ${res.statusCode}. Try again.');
      }
      if (!running.stopped) {
        final complete = d.bytesTotal <= 0 || d.bytesDone >= d.bytesTotal;
        d.state = complete ? DownloadState.done : DownloadState.paused;
        if (!complete) d.error = 'Stopped before the end. Resume to carry on.';
      }
    } on _DownloadFailure catch (e) {
      d.state = DownloadState.failed;
      d.error = e.message;
    } on FileSystemException {
      d.state = DownloadState.failed;
      d.error = 'There isn\'t room for it on this device.';
    } catch (_) {
      if (!running.stopped) {
        d.state = DownloadState.failed;
        d.error = "Couldn't reach Campfire. It will carry on from here when you resume.";
      }
    } finally {
      await sink?.close().catchError((_) {});
      running.client.close(force: true);
      if (_running == running) _running = null;
      await _writeIndex().catchError((_) {});
      notifyListeners();
      _pump();
    }
  }

  void _progress() {
    final now = DateTime.now();
    if (now.difference(_lastNotify) < const Duration(milliseconds: 400)) return;
    _lastNotify = now;
    notifyListeners();
    if (now.difference(_lastIndexWrite) > const Duration(seconds: 5)) unawaited(_writeIndex());
  }

  /// For tests: a list in place, without the device's storage.
  @visibleForTesting
  void debugSet(List<DownloadItem> items) {
    _items = items;
    _loaded = true;
    notifyListeners();
  }
}

class _Running {
  final String id;
  final HttpClient client = HttpClient();
  bool stopped = false;
  _Running(this.id);

  void stop() {
    stopped = true;
    client.close(force: true);
  }
}

class _DownloadFailure implements Exception {
  final String message;
  const _DownloadFailure(this.message);
}

enum DownloadState { queued, downloading, paused, done, failed }

class DownloadOption {
  final String quality;
  final String label;
  final int? bytes;
  const DownloadOption({required this.quality, required this.label, this.bytes});

  static DownloadOption? tryParse(Object? json) {
    if (json is! Map || json['quality'] is! String || json['label'] is! String) return null;
    return DownloadOption(quality: json['quality'] as String, label: json['label'] as String, bytes: (json['bytes'] as num?)?.toInt());
  }
}

class DownloadItem {
  final String id;
  final String fileId;
  final String quality;
  final String qualityLabel;
  final String title;
  final String? subtitle;

  /// The video's /api/video answer when it was downloaded.
  final Map<String, dynamic> video;
  int bytesTotal;
  int bytesDone;
  DownloadState state;
  String? error;
  DateTime licensedUntil;
  DateTime renewedAt;
  double positionSeconds;
  double durationSeconds;
  final DateTime createdAt;

  DownloadItem({
    required this.id,
    required this.fileId,
    required this.quality,
    required this.qualityLabel,
    required this.title,
    this.subtitle,
    required this.video,
    this.bytesTotal = 0,
    this.bytesDone = 0,
    this.state = DownloadState.queued,
    this.error,
    required this.licensedUntil,
    required this.renewedAt,
    this.positionSeconds = 0,
    this.durationSeconds = 0,
    required this.createdAt,
  });

  double get fraction => bytesTotal > 0 ? (bytesDone / bytesTotal).clamp(0, 1).toDouble() : 0;

  Map<String, dynamic> toJson() => {
        'id': id,
        'fileId': fileId,
        'quality': quality,
        'qualityLabel': qualityLabel,
        'title': title,
        'subtitle': subtitle,
        'video': video,
        'bytesTotal': bytesTotal,
        'bytesDone': bytesDone,
        'state': state.name,
        'error': error,
        'licensedUntil': licensedUntil.toIso8601String(),
        'renewedAt': renewedAt.toIso8601String(),
        'positionSeconds': positionSeconds,
        'durationSeconds': durationSeconds,
        'createdAt': createdAt.toIso8601String(),
      };

  static DownloadItem? tryParse(Object? json) {
    if (json is! Map || json['id'] is! String || json['fileId'] is! String || json['video'] is! Map) return null;
    DateTime at(String key) => DateTime.tryParse(json[key] as String? ?? '') ?? DateTime.fromMillisecondsSinceEpoch(0);
    return DownloadItem(
      id: json['id'] as String,
      fileId: json['fileId'] as String,
      quality: json['quality'] as String? ?? 'original',
      qualityLabel: json['qualityLabel'] as String? ?? 'Original',
      title: json['title'] as String? ?? 'Video',
      subtitle: json['subtitle'] as String?,
      video: Map<String, dynamic>.from(json['video'] as Map),
      bytesTotal: (json['bytesTotal'] as num?)?.toInt() ?? 0,
      bytesDone: (json['bytesDone'] as num?)?.toInt() ?? 0,
      state: DownloadState.values.where((s) => s.name == json['state']).firstOrNull ?? DownloadState.queued,
      error: json['error'] as String?,
      licensedUntil: at('licensedUntil'),
      renewedAt: at('renewedAt'),
      positionSeconds: (json['positionSeconds'] as num?)?.toDouble() ?? 0,
      durationSeconds: (json['durationSeconds'] as num?)?.toDouble() ?? 0,
      createdAt: at('createdAt'),
    );
  }
}

/// 1_536_000_000 → "1.4 GB".
String sizeLabel(int bytes) {
  if (bytes <= 0) return '';
  const gb = 1024 * 1024 * 1024;
  const mb = 1024 * 1024;
  return bytes >= gb ? '${(bytes / gb).toStringAsFixed(1)} GB' : '${(bytes / mb).round()} MB';
}
