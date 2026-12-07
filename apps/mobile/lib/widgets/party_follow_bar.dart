import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../services/party_follow.dart';
import '../services/party_sync_engine.dart';
import '../services/watch_party_sync_controller.dart';
import '../theme/app_theme.dart';

/// What a frame's player announced (web_player.dart's FrameProgress, without its duration).
typedef FrameUpdate = ({String event, double currentTime});

/// A reloaded player takes about this long to start, and the party plays on meanwhile.
const _reloadLeadSeconds = 4.0;

/// A watch party on another site's player (services/party_follow.dart; web PartyFollowBar.tsx):
/// says where the party is and how far off this device is, lets whoever has control count everyone
/// in, and tells the party what this device's player does when it is the one leading. It can't
/// press anything in the player itself.
class PartyFollowBar extends StatefulWidget {
  final WatchPartySyncController sync;

  /// The player's announcements.
  final Stream<FrameUpdate> updates;
  final String fileId;
  final String sourceName;

  /// Whether this player tells Campfire where it is. One that doesn't gets the countdown alone.
  final bool announces;

  /// Reloads the player at a position; null when this player can't be started at one.
  final void Function(double positionSeconds)? onJump;

  const PartyFollowBar({
    super.key,
    required this.sync,
    required this.updates,
    required this.fileId,
    required this.sourceName,
    required this.announces,
    this.onJump,
  });

  @override
  State<PartyFollowBar> createState() => _PartyFollowBarState();
}

class _PartyFollowBarState extends State<PartyFollowBar> {
  LocalPlayback? _local;

  /// This device did the last thing the party took up, so it leads whatever the roster says.
  bool _acted = false;

  /// Someone else has moved the party since: a lead the roster gives by default is given up.
  bool _yielded = false;
  bool _led = false;
  int _seenVersion = -1;
  bool? _partyWasPlaying;
  StreamSubscription<FrameUpdate>? _updates;
  Timer? _tick;
  Timer? _heartbeat;

  WatchPartySyncController get _sync => widget.sync;
  int get _nowMs => DateTime.now().millisecondsSinceEpoch;
  bool get _leading => _sync.canControl && (_acted || (_sync.isLeader && !_yielded));

  @override
  void initState() {
    super.initState();
    _updates = widget.updates.listen(_onUpdate);
    _sync.addListener(_onSync);
    _sync.countdownEndsAt.addListener(_onTick);
    _tick = Timer.periodic(const Duration(seconds: 1), (_) => _onTick());
    _heartbeat = Timer.periodic(const Duration(seconds: 5), (_) {
      final local = _local;
      if (local != null && _leading) _announce(local.playing, local.positionAt(_nowMs), PartyStateKind.heartbeat);
    });
    _onSync();
  }

  @override
  void dispose() {
    _updates?.cancel();
    _tick?.cancel();
    _heartbeat?.cancel();
    _sync.removeListener(_onSync);
    _sync.countdownEndsAt.removeListener(_onTick);
    super.dispose();
  }

  void _onTick() {
    if (!mounted) return;
    _sync.reportHealth(_health());
    setState(() {});
  }

  bool? get _partyPlaying => _sync.target?.playing;
  double? get _partyPosition => _sync.target?.positionAt(_sync.clock.nowServerMs());

  void _announce(bool playing, double positionSeconds, PartyStateKind kind) {
    unawaited(_sync.announceFollow(PartyPlaybackState(
      kind: kind,
      playing: playing,
      positionSeconds: positionSeconds,
      playbackRate: 1,
      serverTimeMs: _sync.clock.nowServerMs(),
      fileId: widget.fileId,
      senderIdentity: _sync.identity,
    )));
  }

  void _onUpdate(FrameUpdate update) {
    final first = _local == null;
    final step = applyFrameUpdate(_local, event: update.event, currentTime: update.currentTime, nowMs: _nowMs);
    final local = _local = step.local;
    if (_sync.canControl && step.change != FollowChange.none) {
      if (_leading || movesParty(step.change, local, partyPlaying: _partyPlaying, partyPosition: _partyPosition)) {
        _acted = true;
        _announce(local.playing, local.positionSeconds, PartyStateKind.action);
      }
    } else if (first && _leading) {
      // The leader's player has spoken for the first time, without anything being pressed (it was
      // paused somewhere): that is where the party is.
      _announce(local.playing, local.positionSeconds, PartyStateKind.heartbeat);
    }
    _led = _leading;
    if (first || step.change != FollowChange.none) _onTick();
  }

  /// The party's state or this device's place in it changed.
  void _onSync() {
    final state = _sync.target;
    if (state != null && _sync.targetVersion != _seenVersion) {
      _seenVersion = _sync.targetVersion;
      final mine = state.senderIdentity != null && state.senderIdentity == _sync.identity;
      if (!mine && state.kind != PartyStateKind.snapshot) {
        // Someone else moved the party: they lead now. A heartbeat from someone else only unseats
        // a lead this device never earned (the host coming back into a party that has moved on).
        if (state.kind == PartyStateKind.action) {
          _acted = false;
          _yielded = true;
        } else if (!_acted) {
          _yielded = true;
        }
        final was = _partyWasPlaying;
        if (was != null && was != state.playing) {
          // Heard as well as read: the player may be full screen.
          SystemSound.play(SystemSoundType.alert);
          HapticFeedback.mediumImpact();
        }
      }
      _partyWasPlaying = state.playing;
    }
    if (!_sync.canControl) _acted = false;
    // Coming to lead with a player that is already going (a party started mid-film, or control
    // just given): the party hears where it is at once, not at the next thing pressed.
    final leading = _leading;
    final local = _local;
    if (leading && !_led && local != null) _announce(local.playing, local.positionAt(_nowMs), PartyStateKind.heartbeat);
    _led = leading;
    _onTick();
  }

  FollowView get _view =>
      followView(_local, partyPlaying: _partyPlaying, partyPosition: _partyPosition, nowMs: _nowMs);

  SyncHealth _health() {
    if (!widget.announces) return SyncHealth.waiting;
    if (_leading) return _local == null ? SyncHealth.waiting : SyncHealth.synced;
    return _view.health;
  }

  int? get _countdownLeft {
    final end = _sync.countdownEndsAt.value;
    if (end == null) return null;
    final left = (end.difference(DateTime.now()).inMilliseconds / 1000).ceil();
    return left < -1 ? null : left.clamp(0, 10);
  }

  @override
  Widget build(BuildContext context) {
    final view = _view;
    final leading = _leading;
    final left = _countdownLeft;
    var headline = view.headline;
    var detail = view.detail;
    if (left != null) {
      headline = left > 0 ? 'Press play in $left…' : 'Press play now';
      detail = null;
    } else if (!widget.announces) {
      headline = "${widget.sourceName}'s player doesn't tell Campfire where it is";
      detail = _sync.canControl ? 'Count everyone in so you all press play together.' : 'Wait for the countdown, then press play.';
    } else if (leading) {
      headline = "You're leading: the party follows your player";
      detail = _local == null ? "Press play. The party's clock starts with your player." : _sync.rosterLine();
    }
    final health = _health();
    final dot = left != null || health == SyncHealth.synced
        ? AppColors.live
        : health == SyncHealth.behind || health == SyncHealth.ahead
            ? AppColors.amber
            : AppColors.textTertiary;
    final partyPosition = view.partyPosition;
    final jumpTo = !leading && widget.announces && left == null && widget.onJump != null && view.offerCatchUp && partyPosition != null
        ? partyPosition + (_partyPlaying == true ? _reloadLeadSeconds : 0)
        : null;

    return Container(
      width: double.infinity,
      decoration: const BoxDecoration(
        color: AppColors.bgElevated,
        border: Border(top: BorderSide(color: AppColors.divider)),
      ),
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
      child: Row(
        children: [
          Container(width: 9, height: 9, decoration: BoxDecoration(color: dot, shape: BoxShape.circle)),
          const SizedBox(width: 10),
          Expanded(
            child: Semantics(
              liveRegion: true,
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(
                    headline,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(color: AppColors.foreground, fontWeight: FontWeight.w700, fontSize: 13.5),
                  ),
                  if (detail != null && detail.isNotEmpty)
                    Text(
                      detail,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(color: AppColors.textSecondary, fontSize: 12),
                    ),
                ],
              ),
            ),
          ),
          if (jumpTo != null)
            Padding(
              padding: const EdgeInsets.only(left: 8),
              child: OutlinedButton(
                onPressed: () => widget.onJump!(jumpTo),
                child: Text('Jump to ${followClock(partyPosition!)}'),
              ),
            ),
          if (_sync.canControl)
            Padding(
              padding: const EdgeInsets.only(left: 8),
              child: Tooltip(
                message: 'Everyone gets a 3-2-1 and presses play together',
                child: FilledButton(
                  onPressed: left != null ? null : _sync.startCountdown,
                  child: const Text('Count in'),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

/// The countdown's digits, drawn over the player without taking its taps: the play button under
/// them is what everyone is about to press. A tick for each digit and a longer sound on "Play!".
class PartyCountdownOverlay extends StatefulWidget {
  final WatchPartySyncController sync;
  const PartyCountdownOverlay({super.key, required this.sync});

  @override
  State<PartyCountdownOverlay> createState() => _PartyCountdownOverlayState();
}

class _PartyCountdownOverlayState extends State<PartyCountdownOverlay> {
  Timer? _timer;
  int? _shown;

  @override
  void initState() {
    super.initState();
    widget.sync.countdownEndsAt.addListener(_start);
    _start();
  }

  @override
  void dispose() {
    widget.sync.countdownEndsAt.removeListener(_start);
    _timer?.cancel();
    super.dispose();
  }

  void _start() {
    _timer?.cancel();
    if (widget.sync.countdownEndsAt.value == null) {
      if (mounted && _shown != null) setState(() => _shown = null);
      return;
    }
    _step();
    _timer = Timer.periodic(const Duration(milliseconds: 100), (_) => _step());
  }

  void _step() {
    final end = widget.sync.countdownEndsAt.value;
    if (end == null || !mounted) return;
    final left = (end.difference(DateTime.now()).inMilliseconds / 1000).ceil();
    if (left <= -2) {
      _timer?.cancel();
      setState(() => _shown = null);
      // After the frame: the notifier's other listeners rebuild too.
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (widget.sync.countdownEndsAt.value == end) widget.sync.countdownEndsAt.value = null;
      });
      return;
    }
    final value = left < 0 ? 0 : left;
    if (value == _shown) return;
    SystemSound.play(value == 0 ? SystemSoundType.alert : SystemSoundType.click);
    if (value == 0) HapticFeedback.heavyImpact();
    setState(() => _shown = value);
  }

  @override
  Widget build(BuildContext context) {
    final shown = _shown;
    if (shown == null) return const SizedBox.shrink();
    return IgnorePointer(
      child: ColoredBox(
        color: Colors.black45,
        child: Center(
          child: FittedBox(
            child: Padding(
              padding: const EdgeInsets.all(24),
              child: Text(
                shown > 0 ? '$shown' : 'Play!',
                style: const TextStyle(
                  color: Colors.white,
                  fontSize: 140,
                  fontWeight: FontWeight.w900,
                  height: 1,
                  shadows: [Shadow(color: Colors.black87, blurRadius: 24, offset: Offset(0, 4))],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
