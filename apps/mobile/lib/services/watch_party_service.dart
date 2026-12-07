import '../models/watch_party.dart';
import 'party_sync_engine.dart';
import 'api_client.dart';
import 'device_id_service.dart';

/// Mirrors apps/frontend/src/hooks/useWatchParty.ts — one method per
/// apps/backend/src/routes/watchParties.ts route, same static-method shape as catalog_service.dart.
class WatchPartyService {
  WatchPartyService._();

  /// [source] is the player the party plays from, when it's started on another site's player.
  static Future<WatchParty> create({required String fileId, String? title, String? source}) async {
    final data = await ApiClient.post('/api/watch-parties', {'fileId': fileId, 'title': title, 'source': ?source})
        as Map<String, dynamic>;
    return WatchParty.fromJson(data['party'] as Map<String, dynamic>);
  }

  static Future<WatchParty> getByCode(String partyId) async {
    final data = await ApiClient.get('/api/watch-parties/$partyId') as Map<String, dynamic>;
    return WatchParty.fromJson(data['party'] as Map<String, dynamic>);
  }

  /// `confirmed`/`chosenMainDeviceId` are set once the caller has resolved a
  /// WatchPartyJoinRequiresConfirmation/RequiresRoleChoice result from a previous call — see
  /// watch_party_join_screen.dart's identical three-way handling to WatchPage.tsx's.
  static Future<WatchPartyJoinResult> joinToken(
    String partyId, {
    bool confirmed = false,
    String? chosenMainDeviceId,
  }) async {
    final deviceId = await DeviceIdService.getDeviceId();
    final data = await ApiClient.post('/api/watch-parties/$partyId/join-token', {
      'deviceId': deviceId,
      'deviceLabel': DeviceIdService.getDeviceLabel(),
      'clientKind': DeviceIdService.getClientKind(),
      // This app knows follow-along parties (services/party_follow.dart); one that doesn't say so
      // is told to update instead of being let into one.
      'follows': true,
      'confirmed': confirmed,
      'chosenMainDeviceId': ?chosenMainDeviceId,
    }) as Map<String, dynamic>;
    return WatchPartyJoinResult.fromJson(data);
  }

  static Future<WatchParty> updateState(
    String partyId, {
    required bool playing,
    required double positionSeconds,
    required double playbackRate,
    String? fileId,
    PartyTrackChoice? audioTrack,
    PartyTrackChoice? subtitleTrack,
    // Moves the party to another source when [movesSource]; null is the library's own file.
    String? source,
    bool movesSource = false,
  }) async {
    final deviceId = await DeviceIdService.getDeviceId();
    final data = await ApiClient.patch(
      '/api/watch-parties/$partyId/state',
      {
        'playing': playing,
        'positionSeconds': positionSeconds,
        'playbackRate': playbackRate,
        'fileId': ?fileId,
        if (audioTrack != null) 'audioTrack': audioTrack.toJson(),
        if (subtitleTrack != null) 'subtitleTrack': subtitleTrack.toJson(),
        if (movesSource) 'source': source ?? 'drive',
      },
      {'X-Watch-Party-Device-Id': deviceId},
    ) as Map<String, dynamic>;
    return WatchParty.fromJson(data['party'] as Map<String, dynamic>);
  }

  /// One clock sample for [ServerClock] — timed tightly around the request so the round trip is
  /// as close to the network's as possible.
  static Future<void> sampleServerClock(ServerClock clock) async {
    final sent = clock.localNowMs();
    final data = await ApiClient.get('/api/watch-parties/time') as Map<String, dynamic>;
    final received = clock.localNowMs();
    final serverTime = data['serverTimeMs'];
    if (serverTime is num) {
      clock.addSample(sentLocalMs: sent, receivedLocalMs: received, serverTimeMs: serverTime.round());
    }
  }

  static Future<void> end(String partyId) async {
    await ApiClient.delete('/api/watch-parties/$partyId');
  }

  static Future<List<WatchPartyParticipant>> getParticipants(String partyId) async {
    final data = await ApiClient.get('/api/watch-parties/$partyId/participants') as Map<String, dynamic>;
    return (data['participants'] as List)
        .map((e) => WatchPartyParticipant.fromJson(e as Map<String, dynamic>))
        .toList();
  }

  static Future<List<WatchPartyParticipant>> grantControl(
    String partyId, {
    required String userId,
    required String deviceId,
    required bool grant,
  }) async {
    final data = await ApiClient.post(
      '/api/watch-parties/$partyId/participants/$userId/control',
      {'deviceId': deviceId, 'grant': grant},
    ) as Map<String, dynamic>;
    return (data['participants'] as List)
        .map((e) => WatchPartyParticipant.fromJson(e as Map<String, dynamic>))
        .toList();
  }

  static Future<void> heartbeat(String partyId) async {
    final deviceId = await DeviceIdService.getDeviceId();
    await ApiClient.post('/api/watch-parties/$partyId/heartbeat', {'deviceId': deviceId});
  }

  static Future<void> leave(String partyId) async {
    final deviceId = await DeviceIdService.getDeviceId();
    await ApiClient.post('/api/watch-parties/$partyId/leave', {'deviceId': deviceId});
  }

  /// Mirrors WatchPage.tsx's extractPartyCode — accepts either a bare party code or a full invite
  /// link (`.../watch/<fileId>?party=<code>`) pasted into the "join" field.
  static String extractPartyCode(String value) {
    final trimmed = value.trim();
    if (trimmed.isEmpty) return '';
    final uri = Uri.tryParse(trimmed);
    if (uri != null && uri.hasScheme && uri.queryParameters.containsKey('party')) {
      return uri.queryParameters['party'] ?? trimmed;
    }
    return trimmed;
  }
}
