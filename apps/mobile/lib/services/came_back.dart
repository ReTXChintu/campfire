import 'dart:convert';

import 'package:shared_preferences/shared_preferences.dart';

/// What the viewer last left Campfire to watch on a streaming service ("Watch on Netflix"), kept
/// on this device so that when they come back they can be asked how far they got
/// (widgets/came_back_prompt.dart). None of those services tells anyone what was watched, so asking
/// is the one way of knowing that works everywhere. The web keeps the same in `lib/cameBack.ts`.
class OpenedElsewhere {
  final String type;
  final String id;
  final String service;
  final DateTime at;
  const OpenedElsewhere({required this.type, required this.id, required this.service, required this.at});
}

class CameBack {
  CameBack._();

  static const _key = 'campfire_opened_elsewhere';

  /// Back sooner than this and they've hardly watched anything: the question waits for next time.
  static const away = Duration(minutes: 10);

  /// After this long the moment has passed; the title stays under Watching elsewhere.
  static const forget = Duration(hours: 24);

  static Future<void> note({required String type, required String id, required String service}) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(
      _key,
      jsonEncode({'type': type, 'id': id, 'service': service, 'at': DateTime.now().millisecondsSinceEpoch}),
    );
  }

  static Future<void> clear() async => (await SharedPreferences.getInstance()).remove(_key);

  /// The title they left for, when it's time to ask about it; null otherwise.
  static Future<OpenedElsewhere?> toAsk({DateTime? now}) async {
    final prefs = await SharedPreferences.getInstance();
    return read(prefs.getString(_key), now ?? DateTime.now(), onStale: () => prefs.remove(_key));
  }

  /// [toAsk] without the storage, for tests.
  static OpenedElsewhere? read(String? raw, DateTime now, {void Function()? onStale}) {
    if (raw == null) return null;
    Object? json;
    try {
      json = jsonDecode(raw);
    } catch (_) {
      return null;
    }
    if (json is! Map) return null;
    final type = json['type'], id = json['id'], service = json['service'], at = json['at'];
    if ((type != 'movie' && type != 'tv') || id is! String || service is! String || at is! int) return null;
    final when = DateTime.fromMillisecondsSinceEpoch(at);
    final gone = now.difference(when);
    if (gone > forget) {
      onStale?.call();
      return null;
    }
    return gone >= away ? OpenedElsewhere(type: type as String, id: id, service: service, at: when) : null;
  }
}
