import 'dart:math' as math;

import '../models/watch_party.dart';
import 'party_sync_engine.dart';

/// "Follow along" watch parties: a party playing in another site's player (an any-player source or
/// an embed), which Campfire can hear but not command. One device leads, its player's position is
/// the party's clock, and everyone else is told how far off theirs is and presses play, pause and
/// skip themselves. The library's own files keep their real sync (party_sync_engine.dart).
///
/// Who leads: the host's main device to begin with, then whichever device with control last did
/// something the party wasn't already doing ([movesParty]). Only that device sends heartbeats.
///
/// The web does the same in `apps/frontend/src/lib/partyFollow.ts`: the two must stay in step,
/// since they share a room.

/// Within this of the party counts as in sync: players differ by their own buffering and ads.
const inSyncSeconds = 5.0;

/// A position this far from where the player should have got to by itself is a skip.
const _seekJumpSeconds = 3.0;

/// A player that has stopped announcing isn't assumed to have played on for longer than this.
const _maxCoastSeconds = 10.0;

/// Where this device's player is, as last announced.
class LocalPlayback {
  final double positionSeconds;
  final bool playing;
  final int atMs;
  const LocalPlayback({required this.positionSeconds, required this.playing, required this.atMs});

  double positionAt(int nowMs) {
    if (!playing) return positionSeconds;
    return positionSeconds + math.min(_maxCoastSeconds, math.max(0, nowMs - atMs) / 1000);
  }
}

enum FollowChange { none, play, pause, seek }

/// Folds a player's announcement into where it is, and says what the viewer just did, if anything.
/// [nowMs] is this device's own clock.
({LocalPlayback local, FollowChange change}) applyFrameUpdate(
  LocalPlayback? prev, {
  required String event,
  required double currentTime,
  required int nowMs,
}) {
  final expected = prev?.positionAt(nowMs);
  var playing = prev?.playing ?? false;
  if (event == 'pause' || event == 'ended') {
    playing = false;
  } else if (event == 'play' || event == 'playing') {
    playing = true;
  } else if (event == 'timeupdate' && prev != null) {
    // Not every player says "play": time moving on at about the speed of a clock means it is. A
    // paused player dragged to another spot moves further than the clock did.
    final moved = currentTime - prev.positionSeconds;
    final passed = math.max(0, nowMs - prev.atMs) / 1000;
    if (moved > 0.05 && moved <= passed * 2 + 1) playing = true;
  }
  final local = LocalPlayback(positionSeconds: math.max(0, currentTime), playing: playing, atMs: nowMs);
  var change = FollowChange.none;
  if (prev != null ? playing != prev.playing : playing) {
    change = playing ? FollowChange.play : FollowChange.pause;
  } else if (event == 'seeked' || (expected != null && (currentTime - expected).abs() > _seekJumpSeconds)) {
    change = FollowChange.seek;
  }
  return (local: local, change: change);
}

/// Whether something a device with control just did is the party's business: pressing play when
/// the party is already playing, or skipping to where the party is, is only catching up.
/// [partyPosition] is where the party is now; null when its state isn't known yet.
bool movesParty(FollowChange change, LocalPlayback local, {required bool? partyPlaying, required double? partyPosition}) {
  if (change == FollowChange.none) return false;
  if (partyPlaying == null || partyPosition == null) return true;
  if (change == FollowChange.play) return !partyPlaying;
  if (change == FollowChange.pause) return partyPlaying;
  return (local.positionSeconds - partyPosition).abs() > inSyncSeconds;
}

/// Who leads until someone with control does something: the host's main device, else the first
/// device given control, else the first main device. Every client works it out from the same
/// roster. (The synced parties' rule leaves the web out, since it can't play most files; another
/// site's player it can.)
String? followLeader(List<WatchPartyParticipant> participants, String? fallback) {
  final mains = participants.where((p) => p.deviceRole == 'main').toList();
  if (mains.isEmpty) return fallback;
  String? first(Iterable<WatchPartyParticipant> list) {
    final ids = list.map((p) => p.identity).toList()..sort();
    return ids.isEmpty ? null : ids.first;
  }

  return first(mains.where((p) => p.role == 'host')) ?? first(mains.where((p) => p.canControlPlayback)) ?? first(mains);
}

/// Whether a player at this address tells Campfire where it is as it plays (web_player.dart hears
/// it). A party on one that doesn't has the countdown and the room, and no clock.
bool frameAnnounces(String url) {
  final host = Uri.tryParse(url)?.host ?? '';
  return host == 'zoryva.me' || host == 'www.zoryva.me';
}

/// 754 → "12:34", 3723 → "1:02:03".
String followClock(double seconds) {
  final total = math.max(0, seconds.floor());
  final h = total ~/ 3600;
  final m = (total % 3600) ~/ 60;
  final s = (total % 60).toString().padLeft(2, '0');
  return h > 0 ? '$h:${m.toString().padLeft(2, '0')}:$s' : '$m:$s';
}

/// 42 → "42 s", 95 → "1 min 35 s", 600 → "10 min".
String followSpan(double seconds) {
  final total = math.max(1, seconds.abs().round());
  if (total < 60) return '$total s';
  final m = total ~/ 60;
  final s = total % 60;
  return s == 0 || m >= 10 ? '$m min' : '$m min $s s';
}

class FollowView {
  final SyncHealth health;

  /// This device minus the party, in seconds; null while either isn't known.
  final double? drift;

  /// Where the party is now; null before its state has arrived.
  final double? partyPosition;
  final String headline;
  final String? detail;

  /// Whether jumping to the party's position would help.
  final bool offerCatchUp;

  const FollowView({
    required this.health,
    required this.headline,
    this.drift,
    this.partyPosition,
    this.detail,
    this.offerCatchUp = false,
  });
}

/// What a follower is shown: where the party is, how far off this device is, and what to press.
/// [partyPosition] is where the party is now, null before its state has arrived.
FollowView followView(LocalPlayback? local, {required bool? partyPlaying, required double? partyPosition, required int nowMs}) {
  if (partyPlaying == null || partyPosition == null) {
    return const FollowView(health: SyncHealth.waiting, headline: 'Joining the party…');
  }
  final at = followClock(partyPosition);
  if (local == null) {
    return partyPlaying
        ? FollowView(
            health: SyncHealth.waiting,
            partyPosition: partyPosition,
            headline: 'The party is playing, at $at',
            detail: 'Press play, then skip to $at.',
            offerCatchUp: true,
          )
        : FollowView(
            health: SyncHealth.waiting,
            partyPosition: partyPosition,
            headline: 'The party is paused at $at',
            detail: "Get your player there and wait: you'll hear when it starts.",
            offerCatchUp: partyPosition > _seekJumpSeconds,
          );
  }
  final drift = local.positionAt(nowMs) - partyPosition;
  final off = drift.abs() > inSyncSeconds;
  FollowView view(SyncHealth health, String headline, [String? detail, bool offerCatchUp = false]) => FollowView(
        health: health,
        drift: drift,
        partyPosition: partyPosition,
        headline: headline,
        detail: detail,
        offerCatchUp: offerCatchUp,
      );
  if (partyPlaying && local.playing) {
    if (!off) return view(SyncHealth.synced, 'In sync with the party');
    return drift < 0
        ? view(SyncHealth.behind, "You're ${followSpan(drift)} behind", 'Skip ahead to $at.', true)
        : view(SyncHealth.ahead, "You're ${followSpan(drift)} ahead", 'Go back to $at, or pause for ${followSpan(drift)}.', true);
  }
  if (partyPlaying) {
    return view(SyncHealth.paused, 'The party is playing, at $at', off ? 'Skip to $at and press play.' : 'Press play.', off);
  }
  if (local.playing) return view(SyncHealth.ahead, 'The party is paused at $at', 'Pause your player.');
  return off
      ? view(
          drift < 0 ? SyncHealth.behind : SyncHealth.ahead,
          'The party is paused at $at',
          "You're at ${followClock(local.positionSeconds)}. Skip to $at to be ready.",
          true,
        )
      : view(SyncHealth.synced, 'Paused together at $at');
}

/// The others' states in a line, for whoever is leading: "Everyone's in sync", "Asha is behind".
String followRosterLine(List<({String name, SyncHealth? health})> others) {
  if (others.isEmpty) return 'Nobody else is here yet.';
  String said(SyncHealth? h) => switch (h) {
        SyncHealth.behind || SyncHealth.catchingUp => 'is behind',
        SyncHealth.ahead => 'is ahead',
        SyncHealth.paused => 'is paused',
        _ => "hasn't started",
      };
  final off = others.where((o) => o.health != SyncHealth.synced).toList();
  if (off.isEmpty) return others.length == 1 ? '${others.first.name} is in sync.' : "Everyone's in sync.";
  if (off.length <= 2) return '${off.map((o) => '${o.name} ${said(o.health)}').join(', ')}.';
  return '${others.length - off.length} of ${others.length} in sync.';
}
