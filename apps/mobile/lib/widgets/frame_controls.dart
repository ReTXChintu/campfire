// SWITCHED OFF: Campfire's own controls over an any-player's frame were tried and are not used.
// Other sites' players keep their own controls, untouched. Everything below is commented out on
// purpose — kept so it can be brought back; see the end for how it was wired in.
//
// import 'dart:async';
// import 'dart:io' show Platform;
// import 'package:flutter/gestures.dart';
// import 'package:flutter/material.dart';
// import 'package:flutter/services.dart';
// import '../theme/app_theme.dart';
// import 'player_chrome.dart';
// import 'ui_kit.dart';
//
// /// Campfire's own controls over another site's player (an any-player source), in the apps only.
// ///
// /// The browser keeps a page out of a frame from another site, but the app's web view can run a
// /// script in every frame: [frameControlScript] runs in the player's frame, tells the page around it
// /// what the frame's video is doing, takes play / pause / seek / volume / speed from it, and — only
// /// once the video has actually played, so whatever the site does to start (its ad included) is left
// /// alone — hides the site's own control bar. Its menus (subtitles, audio, its sources) are a button
// /// away in [FrameControls]; its captions are drawn with the video and stay.
// ///
// /// The frame's messages reach the app through the page's existing relay (web_player.dart's
// /// `playerScript`, which forwards whatever the frame posts); commands go back the same way.
// const frameControlScript = r'''
// (function(){
//   // Only the player's own frame: a direct child of Campfire's page. Its ads' frames are deeper.
//   if (window === window.top || window.parent !== window.top || window.__campfireFrame) return;
//   window.__campfireFrame = true;
//   var video = null, played = false, last = '', style = null;
//   // The site's controls: Zoryva's top bar, bottom bar and the shade under them, and the stock
//   // control bars of video.js, JW Player and Plyr. Never the video or its captions.
//   var HIDE = '.zv-bbar,[class*="group/player"]>div.absolute.top-0,[class*="group/player"]>div.pointer-events-none.inset-0,'
//     + '.vjs-control-bar,.vjs-big-play-button,.vjs-title-bar,.jw-controls,.plyr__controls,.plyr__control--overlaid'
//     + '{display:none!important}';
//   function post(m){ m.campfire = 'cf-frame'; try { window.parent.postMessage(m, '*'); } catch (_) {} }
//   function largest(){
//     var best = null, area = 40000;
//     var all = document.querySelectorAll('video');
//     for (var i = 0; i < all.length; i++) {
//       var r = all[i].getBoundingClientRect(), a = r.width * r.height;
//       if (a > area) { area = a; best = all[i]; }
//     }
//     return best;
//   }
//   function report(){
//     var v = video;
//     if (!v) return;
//     var ahead = 0;
//     try {
//       for (var i = 0; i < v.buffered.length; i++) {
//         if (v.buffered.start(i) <= v.currentTime + 1) ahead = Math.max(ahead, v.buffered.end(i));
//       }
//     } catch (_) {}
//     var s = {
//       type: 'state',
//       t: Math.round((v.currentTime || 0) * 10) / 10,
//       d: isFinite(v.duration) ? Math.round(v.duration * 10) / 10 : 0,
//       buffered: Math.round(ahead),
//       paused: v.paused,
//       ended: v.ended,
//       waiting: !v.paused && v.readyState < 3,
//       volume: Math.round(v.volume * 100) / 100,
//       muted: v.muted,
//       rate: v.playbackRate,
//       played: played
//     };
//     var key = JSON.stringify(s);
//     if (key !== last) { last = key; post(s); }
//   }
//   function attach(v){
//     video = v;
//     ['play', 'playing', 'pause', 'seeking', 'seeked', 'waiting', 'canplay', 'volumechange', 'ratechange',
//      'durationchange', 'ended', 'timeupdate'].forEach(function(name){
//       v.addEventListener(name, function(){ if (name === 'playing') played = true; report(); });
//     });
//     if (!v.paused && v.currentTime > 0) played = true;
//     report();
//   }
//   function own(on){
//     if (on && !style) {
//       style = document.createElement('style');
//       style.textContent = HIDE;
//       (document.head || document.documentElement).appendChild(style);
//     } else if (!on && style) {
//       style.remove();
//       style = null;
//     }
//   }
//   setInterval(function(){
//     if (!video || !video.isConnected) { var v = largest(); if (v && v !== video) attach(v); }
//     report();
//   }, 1000);
//   window.addEventListener('message', function(e){
//     if (e.source !== window.parent) return;
//     var d = e.data;
//     if (!d || d.campfire !== 'cf-cmd') return;
//     if (d.cmd === 'own') { own(!!d.on); return; }
//     var v = video;
//     if (!v) return;
//     try {
//       if (d.cmd === 'play') { var p = v.play(); if (p && p.catch) p.catch(function(){}); }
//       else if (d.cmd === 'pause') v.pause();
//       else if (d.cmd === 'seek') v.currentTime = Math.max(0, isFinite(v.duration) ? Math.min(d.t, v.duration - 0.5) : d.t);
//       else if (d.cmd === 'volume') { v.volume = Math.max(0, Math.min(1, d.v)); if (d.v > 0) v.muted = false; }
//       else if (d.cmd === 'mute') v.muted = !!d.on;
//       else if (d.cmd === 'rate') v.playbackRate = d.r;
//     } catch (_) {}
//   });
// })();
// ''';
//
// /// What the frame's video is doing, as [frameControlScript] reports it.
// class FrameVideoState {
//   final double position;
//   final double duration;
//   final double buffered;
//   final bool paused;
//   final bool ended;
//   final bool waiting;
//
//   /// 0–1.
//   final double volume;
//   final bool muted;
//   final double rate;
//
//   /// It has played at least once: the site's own start (and its ad) is behind it.
//   final bool played;
//
//   const FrameVideoState({
//     required this.position,
//     required this.duration,
//     required this.buffered,
//     required this.paused,
//     required this.ended,
//     required this.waiting,
//     required this.volume,
//     required this.muted,
//     required this.rate,
//     required this.played,
//   });
//
//   /// Null for anything that isn't a state report.
//   static FrameVideoState? tryParse(Object? json) {
//     if (json is! Map || json['campfire'] != 'cf-frame' || json['type'] != 'state') return null;
//     double number(String key) {
//       final v = json[key];
//       return v is num && v.isFinite ? v.toDouble() : 0;
//     }
//
//     return FrameVideoState(
//       position: number('t'),
//       duration: number('d'),
//       buffered: number('buffered'),
//       paused: json['paused'] != false,
//       ended: json['ended'] == true,
//       waiting: json['waiting'] == true,
//       volume: number('volume').clamp(0, 1).toDouble(),
//       muted: json['muted'] == true,
//       rate: json['rate'] is num && (json['rate'] as num) > 0 ? (json['rate'] as num).toDouble() : 1,
//       played: json['played'] == true,
//     );
//   }
// }
//
// const _skipSeconds = 10;
// const _speeds = [0.5, 0.75, 1.0, 1.25, 1.5, 1.75, 2.0];
// const _hideAfter = Duration(seconds: 3);
//
// /// Campfire's controls over a frame whose video [frameControlScript] reports, with the app's own
// /// player's look ([PlayerChrome]) and input: on Windows the mouse shows them, a click never
// /// pauses, a double-click on the left/right third skips 10 s and in the middle toggles full screen,
// /// the wheel and ↑/↓ set the volume, ←/→ skip, Space/K play or pause, M mutes, F is full screen. On
// /// a phone a tap shows or hides them and a double tap on either side skips.
// class FrameControls extends StatefulWidget {
//   final FrameVideoState state;
//   final String title;
//   final String? metaLine;
//
//   /// Sends a command to the frame (`{cmd: 'play'}`, `{cmd: 'seek', t: 12.5}`…).
//   final void Function(Map<String, Object?> command) send;
//
//   /// Shows the site's own controls, for its menus (subtitles, audio, its sources).
//   final VoidCallback onSiteControls;
//   final VoidCallback onBack;
//   final String? sourceLabel;
//   final VoidCallback? onSources;
//   final VoidCallback? onNext;
//   final bool fullscreen;
//   final VoidCallback? onFullscreen;
//   final List<double> ticks;
//
//   const FrameControls({
//     super.key,
//     required this.state,
//     required this.title,
//     this.metaLine,
//     required this.send,
//     required this.onSiteControls,
//     required this.onBack,
//     this.sourceLabel,
//     this.onSources,
//     this.onNext,
//     required this.fullscreen,
//     this.onFullscreen,
//     this.ticks = const [],
//   });
//
//   @override
//   State<FrameControls> createState() => _FrameControlsState();
// }
//
// class _FrameControlsState extends State<FrameControls> {
//   final _focus = FocusNode(debugLabel: 'frame controls');
//   bool _visible = true;
//   Timer? _hide;
//   double? _scrub;
//
//   /// Where a seek just sent is heading, until the frame reports from there (so the bar doesn't
//   /// jump back while the site catches up).
//   double? _seekTarget;
//   DateTime _seekAt = DateTime.fromMillisecondsSinceEpoch(0);
//   Offset? _doubleTapAt;
//
//   bool get _desktop => Platform.isWindows;
//
//   @override
//   void initState() {
//     super.initState();
//     _scheduleHide();
//     WidgetsBinding.instance.addPostFrameCallback((_) {
//       if (mounted) _focus.requestFocus();
//     });
//   }
//
//   @override
//   void didUpdateWidget(FrameControls old) {
//     super.didUpdateWidget(old);
//     final target = _seekTarget;
//     if (target != null &&
//         ((widget.state.position - target).abs() < 3 || DateTime.now().difference(_seekAt) > const Duration(seconds: 4))) {
//       _seekTarget = null;
//     }
//     if (old.state.paused != widget.state.paused) {
//       if (widget.state.paused) {
//         _show(autoHide: false);
//       } else {
//         _scheduleHide();
//       }
//     }
//   }
//
//   @override
//   void dispose() {
//     _hide?.cancel();
//     _focus.dispose();
//     super.dispose();
//   }
//
//   void _show({bool autoHide = true}) {
//     if (!_visible) setState(() => _visible = true);
//     if (autoHide) _scheduleHide();
//   }
//
//   void _scheduleHide() {
//     _hide?.cancel();
//     _hide = Timer(_hideAfter, () {
//       if (mounted && !widget.state.paused && _scrub == null) setState(() => _visible = false);
//     });
//   }
//
//   double get _position => _seekTarget ?? widget.state.position;
//
//   void _togglePlay() {
//     widget.send({'cmd': widget.state.paused || widget.state.ended ? 'play' : 'pause'});
//     _show();
//   }
//
//   void _seekTo(double seconds) {
//     final d = widget.state.duration;
//     final to = d > 0 ? seconds.clamp(0, d - 0.5).toDouble() : seconds.clamp(0, double.infinity).toDouble();
//     setState(() {
//       _seekTarget = to;
//       _seekAt = DateTime.now();
//     });
//     widget.send({'cmd': 'seek', 't': to});
//   }
//
//   void _skip(int seconds) {
//     _seekTo(_position + seconds);
//     _show();
//   }
//
//   /// 0–100.
//   double get _volume => widget.state.volume * 100;
//
//   void _setVolume(double percent) {
//     final v = percent.clamp(0, 100).toDouble();
//     widget.send({'cmd': 'volume', 'v': v / 100});
//   }
//
//   void _toggleMute() => widget.send({'cmd': 'mute', 'on': !widget.state.muted});
//
//   Future<void> _pickSpeed() async {
//     _hide?.cancel();
//     final picked = await showOptionPicker<double>(
//       context: context,
//       title: 'Playback speed',
//       options: [for (final s in _speeds) PickerOption(value: s, label: s == 1 ? 'Normal' : '$s×')],
//       selected: widget.state.rate,
//     );
//     if (picked != null) widget.send({'cmd': 'rate', 'r': picked});
//     if (mounted) {
//       _focus.requestFocus();
//       _scheduleHide();
//     }
//   }
//
//   KeyEventResult _onKey(FocusNode node, KeyEvent event) {
//     if (event is! KeyDownEvent && event is! KeyRepeatEvent) return KeyEventResult.ignored;
//     final key = event.logicalKey;
//     if (key == LogicalKeyboardKey.space || key == LogicalKeyboardKey.keyK || key == LogicalKeyboardKey.mediaPlayPause) {
//       if (event is KeyDownEvent) _togglePlay();
//     } else if (key == LogicalKeyboardKey.arrowLeft || key == LogicalKeyboardKey.keyJ) {
//       _skip(-_skipSeconds);
//     } else if (key == LogicalKeyboardKey.arrowRight || key == LogicalKeyboardKey.keyL) {
//       _skip(_skipSeconds);
//     } else if (key == LogicalKeyboardKey.arrowUp) {
//       _setVolume(_volume + 5);
//       _show();
//     } else if (key == LogicalKeyboardKey.arrowDown) {
//       _setVolume(_volume - 5);
//       _show();
//     } else if (key == LogicalKeyboardKey.keyM) {
//       if (event is KeyDownEvent) _toggleMute();
//     } else if (key == LogicalKeyboardKey.keyF) {
//       if (event is KeyDownEvent) widget.onFullscreen?.call();
//     } else if (key == LogicalKeyboardKey.escape && widget.fullscreen) {
//       widget.onFullscreen?.call();
//     } else {
//       return KeyEventResult.ignored;
//     }
//     return KeyEventResult.handled;
//   }
//
//   void _onDoubleTap(double width) {
//     final at = _doubleTapAt;
//     if (at == null || width <= 0) return;
//     final third = at.dx / width;
//     if (third < 1 / 3) {
//       _skip(-_skipSeconds);
//     } else if (third > 2 / 3) {
//       _skip(_skipSeconds);
//     } else if (_desktop) {
//       widget.onFullscreen?.call();
//     } else {
//       _togglePlay();
//     }
//   }
//
//   @override
//   Widget build(BuildContext context) {
//     final s = widget.state;
//     final duration = Duration(milliseconds: (s.duration * 1000).round());
//     final size = MediaQuery.sizeOf(context);
//     final landscape = _desktop || size.width > size.height;
//     return Focus(
//       focusNode: _focus,
//       onKeyEvent: _onKey,
//       child: LayoutBuilder(
//         builder: (context, constraints) => MouseRegion(
//           cursor: _visible ? SystemMouseCursors.basic : SystemMouseCursors.none,
//           onHover: (_) => _show(),
//           child: Listener(
//             onPointerSignal: (event) {
//               if (event is PointerScrollEvent) {
//                 _setVolume(_volume + (event.scrollDelta.dy < 0 ? 5 : -5));
//                 _show();
//               }
//             },
//             child: GestureDetector(
//               behavior: HitTestBehavior.opaque,
//               onTap: () {
//                 _focus.requestFocus();
//                 if (_desktop || !_visible) {
//                   _show(autoHide: !s.paused);
//                 } else {
//                   setState(() => _visible = false);
//                 }
//               },
//               onDoubleTapDown: (details) => _doubleTapAt = details.localPosition,
//               onDoubleTap: () => _onDoubleTap(constraints.maxWidth),
//               child: Stack(
//                 fit: StackFit.expand,
//                 children: [
//                   if (_visible)
//                     const IgnorePointer(
//                       child: DecoratedBox(
//                         decoration: BoxDecoration(
//                           gradient: LinearGradient(
//                             begin: Alignment.topCenter,
//                             end: Alignment.bottomCenter,
//                             colors: [Color(0xAA000000), Color(0x00000000), Color(0x00000000), Color(0xCC000000)],
//                             stops: [0, 0.22, 0.6, 1],
//                           ),
//                         ),
//                       ),
//                     ),
//                   if (s.waiting && _scrub == null)
//                     const IgnorePointer(
//                       child: Center(
//                         child: SizedBox.square(
//                           dimension: 44,
//                           child: CircularProgressIndicator(strokeWidth: 3, color: AppColors.accent),
//                         ),
//                       ),
//                     ),
//                   PlayerChrome(
//                     visible: _visible,
//                     landscape: landscape,
//                     title: widget.title,
//                     metaLine: widget.metaLine,
//                     playing: !s.paused && !s.ended,
//                     locked: false,
//                     position: Duration(milliseconds: (_position * 1000).round()),
//                     buffered: Duration(seconds: s.buffered.round()),
//                     duration: duration,
//                     scrubSeconds: _scrub,
//                     ticks: widget.ticks,
//                     // The site's own menus hold its subtitles, audio and sources.
//                     subtitleLabel: 'Subtitles & more',
//                     audioLabel: null,
//                     speedLabel: '${s.rate == s.rate.roundToDouble() ? s.rate.toStringAsFixed(0) : s.rate}×',
//                     sourceLabel: widget.sourceLabel,
//                     onSources: widget.onSources,
//                     hasEpisodes: false,
//                     hasNext: widget.onNext != null,
//                     showPip: false,
//                     showFullscreen: widget.onFullscreen != null,
//                     fullscreenActive: widget.fullscreen,
//                     party: null,
//                     volume: _desktop ? _volume : null,
//                     muted: s.muted,
//                     volumeMax: 100,
//                     onVolume: _desktop ? _setVolume : null,
//                     onToggleMute: _desktop ? _toggleMute : null,
//                     onBack: widget.onBack,
//                     onTogglePlay: _togglePlay,
//                     onSkipBack: () => _skip(-_skipSeconds),
//                     onSkipForward: () => _skip(_skipSeconds),
//                     onScrubStart: (v) {
//                       _hide?.cancel();
//                       setState(() => _scrub = v);
//                     },
//                     onScrubUpdate: (v) => setState(() => _scrub = v),
//                     onScrubEnd: (v) {
//                       setState(() => _scrub = null);
//                       _seekTo(v);
//                       _show();
//                     },
//                     onScrubCancel: () {
//                       if (_scrub != null) setState(() => _scrub = null);
//                       _scheduleHide();
//                     },
//                     onLockedTap: () {},
//                     onSubtitles: widget.onSiteControls,
//                     onAudio: widget.onSiteControls,
//                     onSpeed: _pickSpeed,
//                     onEpisodes: () {},
//                     onNext: widget.onNext ?? () {},
//                     onPip: () {},
//                     onFullscreen: widget.onFullscreen ?? () {},
//                   ),
//                 ],
//               ),
//             ),
//           ),
//         ),
//       ),
//     );
//   }
// }

// ---------------------------------------------------------------------------------------------
// How it was wired into web_player.dart's WebPlayer (only for widget.player.kind == PlayerKind.frame):
//
// * InAppWebView(initialUserScripts: [UserScript(source: frameControlScript,
//     injectionTime: UserScriptInjectionTime.AT_DOCUMENT_START, forMainFrameOnly: false)]).
// * Windows: the plugin adds user scripts with the DevTools protocol on the page alone, and an
//   out-of-process frame (any other site's) never gets them, so every player web view (and its
//   popup sinks) took one shared environment with site isolation off:
//     WebViewEnvironment.create(settings: WebViewEnvironmentSettings(additionalBrowserArguments:
//       '--disable-features=IsolateOrigins,site-per-process --disable-site-isolation-trials'))
//   passed as webViewEnvironment:, the view waiting for it.
// * _onMessage: before the origin check, jsonDecode the relayed data; FrameVideoState.tryParse(...)
//   non-null -> _markLoaded(), keep it as _frame, save progress from it, and send 'own'.
// * Commands: controller.evaluateJavascript("(function(){var f=document.getElementById('f');
//   if(f&&f.contentWindow)f.contentWindow.postMessage(<{...command, campfire: 'cf-cmd'}>,'*');})();")
// * Up while _frame.played && !siteControls && !pageFullscreen: send {cmd: 'own', on: true} (and
//   false when that ends), hide Campfire's bar, and lay FrameControls over the view
//   (Positioned.fill in the Stack); onSiteControls showed the site's own bars again with a
//   "Back to Campfire controls" button under them (top: 76).
// * PlayerChrome/PlayerVolumeControl got a volumeMax/max parameter (100 here, 200 elsewhere), since
//   a web page's video can't go past its own level.
// * Never run WebView2 with a remote-debugging port while testing it against Zoryva: its inspection
//   guard stops playback.
