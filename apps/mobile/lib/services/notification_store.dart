import 'dart:async';

import 'package:flutter/foundation.dart';
import 'api_client.dart';

/// One entry in the viewer's inbox (backend lib/notifications.ts; web lib/notifications.ts).
class AppNotification {
  final String id;
  final String kind; // request-added | request-declined | new-episode | list-arrived
  final String title;
  final String? body;
  final String? imageUrl;

  /// Where pressing it goes: {kind: folder|video, id} · {kind: title, type, id} · {kind: requests, id}.
  final Map<String, dynamic> target;
  final DateTime createdAt;
  final bool read;

  const AppNotification({
    required this.id,
    required this.kind,
    required this.title,
    required this.target,
    required this.createdAt,
    this.body,
    this.imageUrl,
    this.read = false,
  });

  static AppNotification? tryParse(Object? json) {
    if (json is! Map<String, dynamic>) return null;
    final id = json['id'];
    final title = json['title'];
    final target = json['target'];
    final at = DateTime.tryParse(json['createdAt'] as String? ?? '');
    if (id is! String || title is! String || target is! Map<String, dynamic> || at == null) return null;
    return AppNotification(
      id: id,
      kind: json['kind'] as String? ?? '',
      title: title,
      body: json['body'] as String?,
      imageUrl: json['imageUrl'] as String?,
      target: target,
      createdAt: at,
      read: json['read'] == true,
    );
  }
}

/// "5 min ago", "3 h ago", "2 days ago", then the date (web lib/notifications.ts `timeAgo`).
String timeAgo(DateTime at, {DateTime? now}) {
  final minutes = (now ?? DateTime.now()).difference(at).inMinutes;
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return '$minutes min ago';
  final hours = (minutes / 60).round();
  if (hours < 24) return '$hours h ago';
  final days = (hours / 24).round();
  if (days < 7) return '$days day${days == 1 ? '' : 's'} ago';
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  final local = at.toLocal();
  return '${local.day} ${months[local.month - 1]}';
}

/// The inbox, asked for every two minutes while the app is open (nothing is pushed to a device).
class NotificationStore extends ChangeNotifier {
  List<AppNotification> _items = const [];
  int _unread = 0;
  bool _available = true;
  Timer? _timer;

  List<AppNotification> get items => _items;
  int get unread => _unread;

  /// False against a server from before notifications: the bell is left out.
  bool get available => _available;

  /// Starts asking; safe to call again.
  void start() {
    if (_timer != null) return;
    refresh();
    _timer = Timer.periodic(const Duration(minutes: 2), (_) => refresh());
  }

  Future<void> refresh() async {
    try {
      final data = await ApiClient.get('/api/notifications') as Map<String, dynamic>;
      _items = [for (final e in (data['items'] as List? ?? const [])) ?AppNotification.tryParse(e)];
      _unread = (data['unread'] as num?)?.toInt() ?? 0;
      _available = true;
      notifyListeners();
    } on ApiException catch (e) {
      if (e.status == 404 && _available) {
        _available = false;
        notifyListeners();
      }
    } catch (_) {
      // Offline, or signed out: the next ask tries again.
    }
  }

  /// Marks everything read; the count goes at once, the entries keep their look until reloaded.
  Future<void> markAllRead() async {
    if (_unread == 0) return;
    _unread = 0;
    notifyListeners();
    try {
      await ApiClient.post('/api/notifications/read', const <String, dynamic>{});
    } catch (_) {
      // The next refresh says what's still unread.
    }
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }
}
