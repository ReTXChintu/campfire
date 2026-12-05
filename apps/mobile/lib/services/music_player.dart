import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:media_kit/media_kit.dart';
import '../models/music.dart';

/// The music player: one audio player (libmpv, as the video player uses) for the whole app, so a
/// song keeps playing from screen to screen (web lib/musicPlayer.tsx). It plays a queue — the list a
/// song was picked from — moving on by itself at the end of each. Opening a video pauses it
/// ([pause], called by the watch screen).
///
/// [position] is its own notifier, so the many widgets that only care what's playing don't rebuild
/// four times a second.
class MusicPlayer extends ChangeNotifier {
  Player? _player;
  final List<StreamSubscription<Object?>> _subscriptions = [];

  List<MusicTrack> _queue = const [];
  int _index = 0;
  bool _playing = false;
  bool _loading = false;
  bool _failed = false;
  Duration _duration = Duration.zero;
  double _volume = 90;

  final position = ValueNotifier<Duration>(Duration.zero);

  List<MusicTrack> get queue => _queue;
  int get index => _index;
  MusicTrack? get current => _index < _queue.length ? _queue[_index] : null;
  bool get playing => _playing;
  bool get loading => _loading;
  bool get failed => _failed;
  Duration get duration => _duration;

  /// 0–100.
  double get volume => _volume;

  bool get hasNext => _queue.skip(_index + 1).any((t) => t.playable);
  bool get hasPrevious => _queue.take(_index).any((t) => t.playable);

  Player get _p => _player ??= _create();

  Player _create() {
    final player = Player(configuration: const PlayerConfiguration(title: 'Campfire music'));
    _subscriptions.addAll([
      player.stream.playing.listen((v) {
        _playing = v;
        notifyListeners();
      }),
      player.stream.buffering.listen((v) {
        _loading = v;
        notifyListeners();
      }),
      player.stream.position.listen((v) => position.value = v),
      player.stream.duration.listen((v) {
        if (v > Duration.zero) {
          _duration = v;
          notifyListeners();
        }
      }),
      player.stream.completed.listen((done) {
        if (!done) return;
        if (hasNext) {
          next();
        } else {
          _playing = false;
          notifyListeners();
        }
      }),
      player.stream.error.listen((_) {
        _failed = true;
        _loading = false;
        notifyListeners();
      }),
    ]);
    return player;
  }

  /// Plays [index] of [queue] (the list it was picked from); the song already playing just toggles.
  void play(List<MusicTrack> queue, int index) {
    if (index < 0 || index >= queue.length || !queue[index].playable) return;
    if (current?.id == queue[index].id) {
      toggle();
      return;
    }
    _queue = List.unmodifiable(queue);
    _index = index;
    _open();
  }

  Future<void> _open() async {
    final track = current;
    if (track?.streamUrl == null) return;
    _failed = false;
    _loading = true;
    _duration = track!.full ? Duration(milliseconds: track.durationMs ?? 0) : const Duration(seconds: 30);
    position.value = Duration.zero;
    notifyListeners();
    await _p.setVolume(_volume);
    await _p.open(Media(track.streamUrl!));
  }

  void toggle() {
    if (current == null) return;
    _p.playOrPause();
  }

  void pause() {
    if (_player != null && _playing) _p.pause();
  }

  void next() {
    for (var i = _index + 1; i < _queue.length; i++) {
      if (_queue[i].playable) {
        _index = i;
        _open();
        return;
      }
    }
  }

  void previous() {
    if (position.value > const Duration(seconds: 3)) {
      seek(Duration.zero);
      return;
    }
    for (var i = _index - 1; i >= 0; i--) {
      if (_queue[i].playable) {
        _index = i;
        _open();
        return;
      }
    }
  }

  void seek(Duration to) {
    if (_player != null) _p.seek(to);
  }

  void setVolume(double value) {
    _volume = value.clamp(0, 100).toDouble();
    if (_player != null) _p.setVolume(_volume);
    notifyListeners();
  }

  /// Stops and forgets the queue; the mini player goes away.
  void close() {
    if (_player != null) _p.stop();
    _queue = const [];
    _index = 0;
    _playing = false;
    notifyListeners();
  }

  @override
  void dispose() {
    for (final s in _subscriptions) {
      s.cancel();
    }
    _player?.dispose();
    position.dispose();
    super.dispose();
  }
}
