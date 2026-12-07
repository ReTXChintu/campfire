import 'dart:async';

import 'package:campfire_mobile/models/watch_party.dart';
import 'package:campfire_mobile/services/party_follow.dart';
import 'package:campfire_mobile/services/party_sync_engine.dart';
import 'package:campfire_mobile/services/watch_party_sync_controller.dart';
import 'package:campfire_mobile/widgets/party_follow_bar.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

/// Follow-along watch parties (services/party_follow.dart): the same cases as the web's, in
/// apps/backend/scripts/smoke-follow.mjs, since both ends of a party have to agree; then the bar
/// itself, leading and following.
void main() {
  const t0 = 1000000;
  LocalPlayback here(double position, bool playing) => LocalPlayback(positionSeconds: position, playing: playing, atMs: t0);

  group('a player\'s announcements', () {
    test('become where it is and what the viewer did', () {
      var step = applyFrameUpdate(null, event: 'timeupdate', currentTime: 10, nowMs: t0);
      expect(step.change, FollowChange.none);
      expect(step.local.playing, isFalse);
      step = applyFrameUpdate(step.local, event: 'play', currentTime: 10, nowMs: t0 + 100);
      expect(step.change, FollowChange.play);
      step = applyFrameUpdate(step.local, event: 'timeupdate', currentTime: 10.25, nowMs: t0 + 350);
      expect(step.change, FollowChange.none);
      expect(step.local.positionAt(t0 + 2350), closeTo(12.25, 0.01));
      // A player that has gone quiet isn't taken to play on for ever.
      expect(step.local.positionAt(t0 + 60000), 20.25);

      final skipped = applyFrameUpdate(step.local, event: 'timeupdate', currentTime: 300, nowMs: t0 + 600);
      expect(skipped.change, FollowChange.seek);
      expect(skipped.local.playing, isTrue);
      final paused = applyFrameUpdate(skipped.local, event: 'pause', currentTime: 301, nowMs: t0 + 1600);
      expect(paused.change, FollowChange.pause);
      expect(paused.local.positionAt(t0 + 99000), 301);
      // Dragged along while paused: a skip, not playing.
      final dragged = applyFrameUpdate(paused.local, event: 'timeupdate', currentTime: 500, nowMs: t0 + 1800);
      expect(dragged.change, FollowChange.seek);
      expect(dragged.local.playing, isFalse);
      // A player that never says "play" is heard playing.
      final quiet = applyFrameUpdate(paused.local, event: 'timeupdate', currentTime: 301.5, nowMs: t0 + 2100);
      expect(quiet.change, FollowChange.play);
      expect(applyFrameUpdate(quiet.local, event: 'ended', currentTime: 3600, nowMs: t0 + 3000).change, FollowChange.pause);
      expect(applyFrameUpdate(null, event: 'play', currentTime: 0, nowMs: t0).change, FollowChange.play);
    });

    test('move the party only when they differ from it', () {
      bool moves(FollowChange change, LocalPlayback local, bool? playing, double? position) =>
          movesParty(change, local, partyPlaying: playing, partyPosition: position);
      expect(moves(FollowChange.play, here(5, true), true, 100), isFalse);
      expect(moves(FollowChange.play, here(5, true), false, 100), isTrue);
      expect(moves(FollowChange.pause, here(5, false), true, 100), isTrue);
      expect(moves(FollowChange.pause, here(5, false), false, 100), isFalse);
      expect(moves(FollowChange.seek, here(103, true), true, 100), isFalse);
      expect(moves(FollowChange.seek, here(400, true), true, 100), isTrue);
      expect(moves(FollowChange.play, here(0, true), null, null), isTrue);
      expect(moves(FollowChange.none, here(400, true), true, 100), isFalse);
    });
  });

  test('what a follower is told', () {
    FollowView view(LocalPlayback? local, bool? playing, double? position, [int now = t0]) =>
        followView(local, partyPlaying: playing, partyPosition: position, nowMs: now);
    expect(view(null, null, null).headline, 'Joining the party…');

    var v = view(null, true, 754);
    expect((v.health, v.headline, v.offerCatchUp), (SyncHealth.waiting, 'The party is playing, at 12:34', true));
    expect(view(null, false, 0).offerCatchUp, isFalse);

    v = view(here(752, true), true, 754);
    expect((v.health, v.headline, v.offerCatchUp), (SyncHealth.synced, 'In sync with the party', false));
    v = view(here(712, true), true, 754);
    expect((v.health, v.headline, v.detail), (SyncHealth.behind, "You're 42 s behind", 'Skip ahead to 12:34.'));
    v = view(here(849, true), true, 754);
    expect((v.health, v.headline), (SyncHealth.ahead, "You're 1 min 35 s ahead"));

    v = view(here(754, false), true, 754);
    expect((v.health, v.detail, v.offerCatchUp), (SyncHealth.paused, 'Press play.', false));
    v = view(here(100, false), true, 754);
    expect((v.health, v.detail, v.offerCatchUp), (SyncHealth.paused, 'Skip to 12:34 and press play.', true));
    v = view(here(754, true), false, 754);
    expect((v.headline, v.detail), ('The party is paused at 12:34', 'Pause your player.'));
    v = view(here(752, false), false, 754);
    expect((v.health, v.headline), (SyncHealth.synced, 'Paused together at 12:34'));
    v = view(here(100, false), false, 754);
    expect((v.health, v.detail), (SyncHealth.behind, "You're at 1:40. Skip to 12:34 to be ready."));
  });

  test('times and spans read the same as on the web', () {
    expect([followClock(0), followClock(754.9), followClock(3723)], ['0:00', '12:34', '1:02:03']);
    expect([followSpan(0.2), followSpan(-42), followSpan(95), followSpan(600), followSpan(754)], ['1 s', '42 s', '1 min 35 s', '10 min', '12 min']);
  });

  test('who leads to begin with', () {
    WatchPartyParticipant p(String role, String user, String device, {String deviceRole = 'main', bool? control}) =>
        WatchPartyParticipant.fromJson({
          'userId': user,
          'deviceId': device,
          'deviceLabel': device,
          'clientKind': 'web',
          'role': role,
          'deviceRole': deviceRole,
          'canControlPlayback': control ?? role == 'host',
        });
    expect(followLeader([p('guest', 'b', 'd2'), p('host', 'a', 'd1')], null), 'host-a-d1');
    expect(
      followLeader([p('host', 'a', 'phone', deviceRole: 'companion'), p('guest', 'c', 'd3', control: true), p('guest', 'b', 'd2', control: true)], null),
      'guest-b-d2',
    );
    expect(followLeader([p('guest', 'c', 'd3'), p('guest', 'b', 'd2')], null), 'guest-b-d2');
    expect(followLeader([], 'host-a-d1'), 'host-a-d1');
  });

  test('only a player that announces can be followed', () {
    expect(frameAnnounces('https://zoryva.me/embed/movie/603'), isTrue);
    expect(frameAnnounces('https://www.zoryva.me/x'), isTrue);
    expect(frameAnnounces('https://player.vimeo.com/video/1'), isFalse);
    expect(frameAnnounces('nonsense'), isFalse);
  });

  test("the leader's line", () {
    expect(followRosterLine([]), 'Nobody else is here yet.');
    expect(followRosterLine([(name: 'Asha', health: SyncHealth.synced)]), 'Asha is in sync.');
    expect(followRosterLine([(name: 'Asha', health: SyncHealth.synced), (name: 'Ravi', health: SyncHealth.synced)]), "Everyone's in sync.");
    expect(
      followRosterLine([(name: 'Asha', health: SyncHealth.behind), (name: 'Ravi', health: null), (name: 'Mia', health: SyncHealth.synced)]),
      "Asha is behind, Ravi hasn't started.",
    );
    expect(
      followRosterLine([
        (name: 'A', health: SyncHealth.behind),
        (name: 'B', health: SyncHealth.paused),
        (name: 'C', health: SyncHealth.ahead),
        (name: 'D', health: SyncHealth.synced),
      ]),
      '1 of 4 in sync.',
    );
  });

  test('a state says when it moves the party to another source', () {
    PartyPlaybackState? read(Map<String, dynamic> extra) => PartyPlaybackState.tryParse(
          {'type': 'sync-state', 'playing': false, 'positionSeconds': 0, 'playbackRate': 1, ...extra},
          receivedAtServerMs: t0,
        );
    expect(read({})!.movesSource, isFalse);
    expect((read({'source': 'abc'})!.movesSource, read({'source': 'abc'})!.source), (true, 'abc'));
    // Back to the library's own file.
    expect((read({'source': null})!.movesSource, read({'source': null})!.source), (true, null));
    final moving = PartyPlaybackState(
      kind: PartyStateKind.action, playing: false, positionSeconds: 0, playbackRate: 1, serverTimeMs: t0, source: 'abc', movesSource: true,
    );
    expect(moving.toJson()['source'], 'abc');
    final plain = PartyPlaybackState(kind: PartyStateKind.action, playing: false, positionSeconds: 0, playbackRate: 1, serverTimeMs: t0);
    expect(plain.toJson().containsKey('source'), isFalse);
  });

  group('the bar', () {
    late WatchPartySyncController sync;
    late StreamController<FrameUpdate> updates;
    late List<PartyPlaybackState> sent;
    double? jumpedTo;
    var counted = 0;

    Future<void> show(WidgetTester tester, {required PartyPlaybackRole role, bool announces = true}) async {
      sync = WatchPartySyncController();
      // Delivered at once, so the frame pumped after an announcement already shows it.
      updates = StreamController<FrameUpdate>.broadcast(sync: true);
      sent = [];
      jumpedTo = null;
      counted = 0;
      sync.configure(enabled: true, role: role, partyId: 'ABC234', broadcaster: (state) async => sent.add(state));
      sync.configureFollow(
        follow: true,
        identity: 'me',
        rosterLine: () => 'Asha is in sync.',
        countdownSender: () {
          counted++;
          sync.showCountdown(3);
        },
      );
      addTearDown(() async {
        await tester.pumpWidget(const SizedBox());
        await updates.close();
        sync.dispose();
      });
      await tester.pumpWidget(MaterialApp(
        home: Scaffold(
          body: Column(
            children: [
              PartyFollowBar(
                sync: sync,
                updates: updates.stream,
                fileId: 'tmdb:movie:603',
                sourceName: 'Zoryva',
                announces: announces,
                onJump: (position) => jumpedTo = position,
              ),
              Expanded(child: PartyCountdownOverlay(sync: sync)),
            ],
          ),
        ),
      ));
    }

    PartyPlaybackState partyAt(double position, {required bool playing, PartyStateKind kind = PartyStateKind.snapshot, String? from}) =>
        PartyPlaybackState(
          kind: kind,
          playing: playing,
          positionSeconds: position,
          playbackRate: 1,
          serverTimeMs: sync.clock.nowServerMs(),
          senderIdentity: from,
        );
    Future<void> say(WidgetTester tester, String event, double currentTime) async {
      updates.add((event: event, currentTime: currentTime));
      await tester.pump();
    }

    testWidgets('tells a follower where the party is, and the way back to it', (tester) async {
      await show(tester, role: PartyPlaybackRole.follower);
      expect(find.text('Joining the party…'), findsOneWidget);
      expect(find.text('Count in'), findsNothing);

      sync.applyInbound(partyAt(754, playing: true));
      await tester.pump();
      expect(find.textContaining('The party is playing, at 12:3'), findsOneWidget);

      await say(tester, 'timeupdate', 754);
      await say(tester, 'timeupdate', 754.25);
      expect(find.text('In sync with the party'), findsOneWidget);
      expect(find.textContaining('Jump to'), findsNothing);

      await say(tester, 'seeked', 100);
      expect(find.textContaining("You're 10 min"), findsOneWidget);
      await tester.tap(find.textContaining('Jump to 12:3'));
      // The party's position, and a little more for the time the player takes to load.
      expect(jumpedTo, inInclusiveRange(757, 762));
      // Nothing a follower's player does is the party's business.
      expect(sent, isEmpty);
      expect(tester.takeException(), isNull);
    });

    testWidgets("makes the leader's player the party's clock", (tester) async {
      await show(tester, role: PartyPlaybackRole.leader);
      expect(find.text("You're leading: the party follows your player"), findsOneWidget);
      expect(find.text("Press play. The party's clock starts with your player."), findsOneWidget);

      await say(tester, 'timeupdate', 50);
      // Paused at a resume point: that's where the party is, said without anything being pressed.
      expect((sent.single.kind, sent.single.playing, sent.single.positionSeconds), (PartyStateKind.heartbeat, false, 50));
      await say(tester, 'play', 50);
      expect((sent.last.kind, sent.last.playing, sent.last.fileId), (PartyStateKind.action, true, 'tmdb:movie:603'));
      expect(find.text('Asha is in sync.'), findsOneWidget);
      await say(tester, 'seeked', 600);
      expect((sent.last.kind, sent.last.positionSeconds), (PartyStateKind.action, 600));

      // Someone else with control moved the party: this device follows them now.
      sync.applyInbound(partyAt(900, playing: true, kind: PartyStateKind.action, from: 'someone-else'));
      await tester.pump();
      expect(find.textContaining("You're 5 min"), findsOneWidget);
      final before = sent.length;
      // Skipping to where the party is isn't news...
      await say(tester, 'seeked', 901);
      expect(sent.length, before);
      expect(find.text('In sync with the party'), findsOneWidget);
      // ...pausing a playing party is, and takes the lead back.
      await say(tester, 'pause', 905);
      expect((sent.last.kind, sent.last.playing), (PartyStateKind.action, false));
      expect(find.text("You're leading: the party follows your player"), findsOneWidget);
      expect(tester.takeException(), isNull);
    });

    testWidgets('counts everyone in over the player', (tester) async {
      await show(tester, role: PartyPlaybackRole.leader);
      await tester.tap(find.text('Count in'));
      await tester.pump();
      expect(counted, 1);
      expect(find.text('3'), findsOneWidget);
      expect(find.text('Press play in 3…'), findsOneWidget);
      // The digits never take the taps meant for the player's own play button.
      expect(find.ancestor(of: find.text('3'), matching: find.byType(IgnorePointer)), findsWidgets);
      expect(tester.takeException(), isNull);
    });

    testWidgets("says so when the player can't be followed", (tester) async {
      await show(tester, role: PartyPlaybackRole.follower, announces: false);
      sync.applyInbound(partyAt(0, playing: false));
      await tester.pump();
      expect(find.text("Zoryva's player doesn't tell Campfire where it is"), findsOneWidget);
      expect(find.text('Wait for the countdown, then press play.'), findsOneWidget);
      expect(find.textContaining('Jump to'), findsNothing);
    });
  });
}
