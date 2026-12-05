import 'dart:async';
import 'dart:collection' show UnmodifiableListView;
import 'dart:convert';
import 'dart:io' show Platform;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_inappwebview/flutter_inappwebview.dart';
import 'package:window_manager/window_manager.dart';
import '../config.dart';
import '../models/catalog.dart';
import '../platform_info.dart';
import '../services/catalog_service.dart';
import '../theme/app_theme.dart';
import 'frame_controls.dart';
import 'ui_kit.dart';

/// Nothing at all after this long means the provider can't be reached from here.
const _loadTimeout = Duration(seconds: 12);
const _saveEvery = Duration(seconds: 10);

final _youtubeHost = RegExp(r'^www\.youtube(-nocookie)?\.com$');
bool _isZoryva(String host) => host == 'zoryva.me' || host == 'www.zoryva.me';

/// A Zoryva player starts where the viewer left off (`startAt`); every other address is as it is.
String zoryvaUrlAt(String url, double positionSeconds) {
  if (!positionSeconds.isFinite || positionSeconds < 3) return url;
  final parsed = Uri.tryParse(url);
  if (parsed == null || !_isZoryva(parsed.host)) return url;
  return parsed
      .replace(queryParameters: {...parsed.queryParameters, 'startAt': '${positionSeconds.floor()}'})
      .toString();
}

/// YouTube only reports errors to a page that asks for its API.
String _withApi(String url) {
  final u = Uri.tryParse(url);
  if (u == null || !_youtubeHost.hasMatch(u.host)) return url;
  return u
      .replace(queryParameters: {...u.queryParameters, 'enablejsapi': '1', 'origin': Uri.parse(webBaseUrl).origin})
      .toString();
}

/// A JavaScript literal that is also safe inside an HTML `<script>`.
String _js(Object? value) => jsonEncode(value).replaceAll('</', r'<\/').replaceAll('<!--', r'<\!--');

/// Campfire's own blank page on the web app's address (apps/frontend/public/player-host.html). On
/// Windows the player is built inside it: WebView2 can't give a page made from a string an address
/// (the plugin's loadData is NavigateToString, which ignores `baseUrl`), and players such as Zoryva
/// refuse to be framed by a page that has none (`frame-ancestors *` only matches http(s) pages).
String get playerHostUrl => '${webBaseUrl.replaceFirst(RegExp(r'/+$'), '')}/player-host.html';

/// The players' own WebView2 set-up on Windows (null elsewhere, or if it can't be made): other
/// sites' frames in the page's own process. The plugin adds page scripts through the DevTools
/// protocol on the page alone, and WebView2 otherwise gives a frame from another site its own process,
/// which such a script never reaches — so Campfire's controls ([frameControlScript]) couldn't get into
/// an any-player's frame. Every web view in the app is a player, so they all share this one.
Future<WebViewEnvironment?>? _environment;
Future<WebViewEnvironment?> playerEnvironment() => _environment ??= Platform.isWindows
    ? WebViewEnvironment.create(
        settings: WebViewEnvironmentSettings(
          additionalBrowserArguments:
              '--disable-features=IsolateOrigins,site-per-process --disable-site-isolation-trials',
        ),
      ).then<WebViewEnvironment?>((environment) => environment, onError: (Object _) => null)
    : Future.value(null);

/// A frame of this site's own pages must not share its origin (web EmbedPlayer.tsx's safeSandbox).
/// The server refuses such an address too.
String _safeSandbox(String url, String sandbox) {
  if (Uri.tryParse(url)?.authority != Uri.tryParse(webBaseUrl)?.authority) return sandbox;
  return sandbox.split(' ').where((flag) => flag.isNotEmpty && flag != 'allow-same-origin').join(' ');
}

/// The script that fills a page with the player: one full-size frame with the attributes its embed
/// code gave it — the same sandbox the web app applies — passing the frame's messages on to the app.
String playerScript(String url, PlayerFrame look) {
  final src = _withApi(url);
  final host = Uri.tryParse(src)?.host ?? '';
  final kind = _youtubeHost.hasMatch(host) ? 'youtube' : (host == 'player.vimeo.com' ? 'vimeo' : 'other');
  return '''
(function(){
  if (window.__campfirePlayer) return;
  window.__campfirePlayer = true;
  var style = document.createElement('style');
  style.textContent = 'html,body{margin:0;height:100%;background:#000;overflow:hidden}iframe{display:block;border:0;width:100%;height:100%}';
  document.head.appendChild(style);
  var f = document.createElement('iframe');
  f.id = 'f';
  f.setAttribute('allow', ${_js(look.allow)});
  if (${_js(look.allowFullscreen)}) f.setAttribute('allowfullscreen', '');
  f.setAttribute('sandbox', ${_js(_safeSandbox(src, look.sandbox))});
  f.setAttribute('referrerpolicy', ${_js(look.referrerPolicy)});
  f.src = ${_js(src)};
  var origin = ${_js(Uri.tryParse(src)?.origin ?? '')};
  var kind = ${_js(kind)};
  var queue = [];
  var ready = false;
  function send(name, payload){
    var bridge = window.flutter_inappwebview;
    if (ready && bridge && bridge.callHandler) bridge.callHandler(name, payload); else queue.push([name, payload]);
  }
  function flush(){
    ready = true;
    var bridge = window.flutter_inappwebview;
    while (queue.length && bridge && bridge.callHandler) { var m = queue.shift(); bridge.callHandler(m[0], m[1]); }
  }
  window.addEventListener('flutterInAppWebViewPlatformReady', flush);
  if (window.flutter_inappwebview && window.flutter_inappwebview.callHandler) flush();
  window.addEventListener('message', function(e){
    if (e.source !== f.contentWindow) return;
    var d = e.data;
    try { send('message', { origin: e.origin, data: typeof d === 'string' ? d : JSON.stringify(d) }); } catch (_) {}
  });
  var answered = false;
  function loaded(){ if (!answered) { answered = true; send('loaded', null); } }
  f.addEventListener('load', function(){
    loaded();
    var post = function(m){ try { f.contentWindow.postMessage(JSON.stringify(m), origin); } catch (_) {} };
    if (kind === 'youtube') {
      post({ event: 'listening', id: 1, channel: 'widget' });
      post({ event: 'command', func: 'addEventListener', args: ['onError'], id: 1, channel: 'widget' });
    } else if (kind === 'vimeo') {
      post({ method: 'addEventListener', value: 'error' });
    }
  });
  document.body.appendChild(f);
  // WebView2 can hold a frame's load event back for a long time (Edge defers load events while
  // lazily loaded images are pending), so the site answering at all counts as loaded too; not
  // answering is the failure the web app's EmbedPlayer checks for the same way.
  try {
    fetch(f.src, { mode: 'no-cors', credentials: 'omit', referrerPolicy: 'origin' })
      .then(loaded, function(){ if (!answered) send('failed', null); });
  } catch (_) {}
})();
''';
}

/// The page the Android web view loads from a string; there `baseUrl` does give it the web app's
/// address. Windows loads [playerHostUrl] and runs [playerScript] in it instead.
String playerPage(String url, PlayerFrame look) => '''<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body><script>${playerScript(url, look)}</script></body></html>''';

/// What a message from the frame means, as far as Campfire cares.
sealed class FrameMessage {
  const FrameMessage();
}

class FrameFailed extends FrameMessage {
  const FrameFailed();
}

class FrameClosed extends FrameMessage {
  const FrameClosed();
}

class FrameProgress extends FrameMessage {
  final String event;
  final double currentTime;
  final double duration;
  const FrameProgress(this.event, this.currentTime, this.duration);
}

// Vimeo also reports harmless things as errors, such as autoplay being refused.
const _vimeoFatal = ['NotFoundError', 'PrivacyError'];

/// Reads a message the player's page posted (web EmbedPlayer.tsx's saysFailed / Zoryva handling).
FrameMessage? readFrameMessage(String host, String raw) {
  Object? message;
  try {
    message = jsonDecode(raw);
  } catch (_) {
    return null;
  }
  if (message is! Map) return null;
  if (_isZoryva(host)) {
    if (message['type'] == 'zoryva:embed-close') return const FrameClosed();
    final data = message['type'] == 'ZORYVA_PLAYER_EVENT' ? message['data'] : null;
    if (data is Map && data['event'] is String && data['currentTime'] is num && data['duration'] is num) {
      final at = (data['currentTime'] as num).toDouble();
      final total = (data['duration'] as num).toDouble();
      if (at.isFinite && total.isFinite) return FrameProgress(data['event'] as String, at, total);
    }
    return null;
  }
  if (message['event'] == 'onError') return _youtubeHost.hasMatch(host) ? const FrameFailed() : null;
  final data = message['data'];
  if (host == 'player.vimeo.com' && message['event'] == 'error' && data is Map && _vimeoFatal.contains(data['name'])) {
    return const FrameFailed();
  }
  return null;
}

/// Plays a title in another site's own player (an embed set on the title, or an any-player source)
/// inside a web view, calling [onFailed] when that says it can't or the site doesn't load. No watch
/// party or tracks; a Zoryva player reports progress, which is saved. An any-player source gets
/// Campfire's own controls once its video plays ([FrameControls]), the site's a button away.
class WebPlayer extends StatefulWidget {
  final VideoResponse video;
  final PlayerOption player;

  /// Where to start, when a Zoryva player can be told.
  final double startAt;

  /// The other ways to play it.
  final List<ViewerSource> others;

  /// Switches source, carrying on from the position the player last reported (null when unknown).
  final void Function(String sourceId, double? positionSeconds) onSelect;
  final VoidCallback onFailed;

  /// Leaves the player.
  final VoidCallback onExit;

  /// Plays the next episode from the same source.
  final VoidCallback? onNext;

  const WebPlayer({
    super.key,
    required this.video,
    required this.player,
    required this.startAt,
    required this.others,
    required this.onSelect,
    required this.onFailed,
    required this.onExit,
    this.onNext,
  });

  @override
  State<WebPlayer> createState() => _WebPlayerState();
}

class _WebPlayerState extends State<WebPlayer> {
  Timer? _timeout;
  bool _loaded = false;
  bool _failed = false;
  bool _fullscreen = false;

  /// The player itself is fullscreen (its own button), so Campfire's bar is hidden.
  bool _pageFullscreen = false;

  /// Window ids of popups waiting for their throwaway view (see onCreateWindow).
  final List<int> _popups = [];
  FrameProgress? _last;

  InAppWebViewController? _controller;

  /// Windows: see [playerEnvironment]; the view waits for it.
  WebViewEnvironment? _environment;
  bool _environmentReady = !Platform.isWindows;

  /// What the frame's video is doing, once [frameControlScript] has found it.
  FrameVideoState? _frame;

  /// The viewer asked for the site's own controls (its subtitle, audio and source menus).
  bool _siteControls = false;

  /// What the frame was last told about its controls (hidden while Campfire's are up).
  bool _ownSent = false;
  DateTime _lastSave = DateTime.fromMillisecondsSinceEpoch(0);

  late final String _url = widget.player.kind == PlayerKind.frame
      ? zoryvaUrlAt(widget.player.url!, widget.startAt)
      : widget.player.url!;
  late final String _host = Uri.tryParse(_url)?.host ?? '';

  @override
  void initState() {
    super.initState();
    _timeout = Timer(_loadTimeout, () {
      if (!_loaded) _fail();
    });
    if (!_environmentReady) {
      playerEnvironment().then((environment) {
        if (mounted) {
          setState(() {
            _environment = environment;
            _environmentReady = true;
          });
        }
      });
    }
    // Another site's player turns with the phone, as a video should.
    if (Platform.isAndroid && !isAndroidTv) SystemChrome.setPreferredOrientations(DeviceOrientation.values);
  }

  @override
  void dispose() {
    _timeout?.cancel();
    _save(force: true);
    if (_fullscreen) windowManager.setFullScreen(false);
    if (Platform.isAndroid && !isAndroidTv) {
      SystemChrome.setPreferredOrientations([DeviceOrientation.portraitUp, DeviceOrientation.portraitDown]);
    }
    super.dispose();
  }

  void _fail() {
    if (_failed || !mounted) return;
    _failed = true;
    widget.onFailed();
  }

  void _save({bool force = false}) {
    final last = _last;
    if (last == null || last.duration <= 0) return;
    final now = DateTime.now();
    if (!force && now.difference(_lastSave) < _saveEvery) return;
    _lastSave = now;
    CatalogService.saveProgress(
      fileId: widget.video.fileId,
      parentFolderId: widget.video.parentFolderId,
      positionSeconds: last.currentTime,
      durationSeconds: last.duration,
    ).catchError((_) {});
  }

  /// Campfire's controls are up: an any-player source whose video has played (so the site's start,
  /// and its ad, are behind it), unless the viewer is in the site's own menus or fullscreen.
  bool get _ownControls =>
      widget.player.kind == PlayerKind.frame && (_frame?.played ?? false) && !_siteControls && !_pageFullscreen;

  void _send(Map<String, Object?> command) {
    final message = _js({...command, 'campfire': 'cf-cmd'});
    _controller?.evaluateJavascript(
      source:
          "(function(){var f=document.getElementById('f');if(f&&f.contentWindow)f.contentWindow.postMessage($message,'*');})();",
    );
  }

  /// Tells the frame to hide its controls, or show them again, when that changes.
  void _syncOwn() {
    final own = _ownControls;
    if (own == _ownSent) return;
    _ownSent = own;
    _send({'cmd': 'own', 'on': own});
  }

  void _onFrameState(FrameVideoState state) {
    final before = _frame;
    setState(() => _frame = state);
    _syncOwn();
    if (state.duration > 0 && state.played) {
      _last = FrameProgress(state.paused ? 'pause' : 'timeupdate', state.position, state.duration);
      _save(force: before != null && before.paused != state.paused);
    }
  }

  void _setSiteControls(bool on) {
    setState(() => _siteControls = on);
    _syncOwn();
  }

  Future<void> _pickSource() async {
    final picked = await showOptionPicker<String>(
      context: context,
      title: 'Play from',
      options: [for (final source in widget.others) PickerOption(value: source.id, label: source.name)],
    );
    if (picked != null) _switch(picked);
  }

  void _markLoaded() {
    _loaded = true;
    _timeout?.cancel();
  }

  void _onMessage(List<dynamic> args) {
    final payload = args.isEmpty ? null : args.first;
    if (payload is! Map || payload['data'] is! String) return;
    // Campfire's own script in the frame (the page only passes on what its frame posts).
    if (widget.player.kind == PlayerKind.frame) {
      Object? decoded;
      try {
        decoded = jsonDecode(payload['data'] as String);
      } catch (_) {}
      final state = FrameVideoState.tryParse(decoded);
      if (state != null) {
        _markLoaded();
        _onFrameState(state);
        return;
      }
    }
    final origin = Uri.tryParse(payload['origin'] as String? ?? '');
    // Only what the player's own site says counts.
    if (origin == null || origin.host != _host) return;
    // A player that talks has loaded.
    _markLoaded();
    switch (readFrameMessage(_host, payload['data'] as String)) {
      case FrameClosed():
        _save(force: true);
        widget.onExit();
      case FrameProgress progress when const ['timeupdate', 'pause', 'seeked', 'ended'].contains(progress.event):
        if (progress.duration <= 0) return;
        _last = progress;
        _save(force: progress.event != 'timeupdate');
      case FrameFailed():
        _fail();
      default:
        break;
    }
  }

  Future<void> _setFullscreen(bool on) async {
    await windowManager.setFullScreen(on);
    if (mounted) setState(() => _fullscreen = on);
  }

  Future<void> _toggleFullscreen() => _setFullscreen(!_fullscreen);

  void _switch(String id) => widget.onSelect(id, _last?.currentTime);

  @override
  Widget build(BuildContext context) {
    final video = widget.video;
    final title = [video.seriesTitle, video.title].whereType<String>().where((s) => s.isNotEmpty).join(': ');
    final size = MediaQuery.sizeOf(context);
    // A phone held sideways gives the player everything; the bar comes back upright.
    final bare = Platform.isAndroid && !isAndroidTv && size.width > size.height;

    // See playerHostUrl: Windows needs a page with a real address around the player.
    final hosted = Platform.isWindows;
    final view = !_environmentReady
        ? const SizedBox.expand()
        : InAppWebView(
            webViewEnvironment: _environment,
            initialUrlRequest: hosted ? URLRequest(url: WebUri(playerHostUrl)) : null,
            initialData: hosted
                ? null
                : InAppWebViewInitialData(
                    data: playerPage(_url, widget.player.frame),
                    baseUrl: WebUri(webBaseUrl),
                    mimeType: 'text/html',
                    encoding: 'utf-8',
                  ),
            onLoadStop: hosted
                ? (controller, url) {
                    if (url?.toString() != playerHostUrl) return;
                    controller.evaluateJavascript(source: playerScript(_url, widget.player.frame));
                  }
                : null,
            // Runs in the player's frame too (not only this page), for Campfire's controls.
            initialUserScripts: widget.player.kind == PlayerKind.frame
                ? UnmodifiableListView([
                    UserScript(
                      source: frameControlScript,
                      injectionTime: UserScriptInjectionTime.AT_DOCUMENT_START,
                      forMainFrameOnly: false,
                    ),
                  ])
                : null,
            initialSettings: InAppWebViewSettings(
              javaScriptEnabled: true,
              mediaPlaybackRequiresUserGesture: false,
              allowsInlineMediaPlayback: true,
              supportMultipleWindows: false,
              javaScriptCanOpenWindowsAutomatically: false,
              useShouldOverrideUrlLoading: true,
              transparentBackground: true,
              supportZoom: false,
            ),
            onWebViewCreated: (controller) {
              _controller = controller;
              controller.addJavaScriptHandler(handlerName: 'message', callback: _onMessage);
              controller.addJavaScriptHandler(handlerName: 'loaded', callback: (_) => _markLoaded());
              controller.addJavaScriptHandler(handlerName: 'failed', callback: (_) => _fail());
            },
            // The page itself never goes anywhere else: what a player's frame does stays in the frame.
            shouldOverrideUrlLoading: (controller, action) async {
              if (!action.isForMainFrame) return NavigationActionPolicy.ALLOW;
              final scheme = action.request.url?.scheme ?? '';
              final initial = action.request.url?.toString().startsWith(webBaseUrl) ?? false;
              return scheme == 'about' || scheme == 'data' || initial
                  ? NavigationActionPolicy.ALLOW
                  : NavigationActionPolicy.CANCEL;
            },
            // Popups (a player's ads, its "open the full site") never open here, as on Android, where
            // supportMultipleWindows is off and this isn't asked. Windows asks for every window.open and
            // needs a real answer: an unclaimed one is loaded into this view instead (the plugin's loadUrl
            // fallback — Zoryva's first move, a test window.open(""), replaced the whole player with
            // about:blank), and a claimed one holds the page's window.open until a view with its window id
            // exists (which froze the player). So it gets a hidden throwaway view, closed straight away.
            onCreateWindow: (controller, request) async {
              if (!Platform.isWindows) return false;
              setState(() => _popups.add(request.windowId));
              return true;
            },
            // The player's own fullscreen button: WebView2 only says the page wants it, so on Windows the
            // window goes fullscreen with it and Campfire's bar steps aside; leaving (its button, Esc)
            // brings both back.
            onEnterFullscreen: Platform.isWindows
                ? (controller) {
                    setState(() => _pageFullscreen = true);
                    _syncOwn();
                    _setFullscreen(true);
                  }
                : null,
            onExitFullscreen: Platform.isWindows
                ? (controller) {
                    setState(() => _pageFullscreen = false);
                    _syncOwn();
                    _setFullscreen(false);
                  }
                : null,
            onPermissionRequest: (controller, request) async =>
                PermissionResponse(resources: request.resources, action: PermissionResponseAction.DENY),
            onReceivedError: (controller, request, error) {
              if (request.isForMainFrame ?? false) _fail();
            },
          );

    return ColoredBox(
      color: Colors.black,
      child: SafeArea(
        top: !bare,
        bottom: false,
        left: !bare,
        right: !bare,
        child: Column(
          children: [
            if (!bare && !_pageFullscreen && !_ownControls) _bar(title),
            Expanded(
              child: Stack(
                children: [
                  Positioned.fill(child: view),
                  if (_ownControls)
                    Positioned.fill(
                      child: FrameControls(
                        state: _frame!,
                        title: title.isEmpty ? 'Video' : title,
                        metaLine: 'Playing from ${widget.player.name}',
                        send: _send,
                        onSiteControls: () => _setSiteControls(true),
                        onBack: () {
                          _save(force: true);
                          widget.onExit();
                        },
                        sourceLabel: widget.others.isEmpty ? null : widget.player.name,
                        onSources: widget.others.isEmpty ? null : _pickSource,
                        onNext: widget.onNext == null
                            ? null
                            : () {
                                _save(force: true);
                                widget.onNext!();
                              },
                        fullscreen: _fullscreen,
                        onFullscreen: Platform.isWindows ? _toggleFullscreen : null,
                        ticks: [?video.introStart, ?video.introEnd, ?video.outroStart],
                      ),
                    ),
                  // In the site's own menus: the way back to Campfire's controls.
                  if (_siteControls && !_pageFullscreen && (_frame?.played ?? false))
                    Positioned(
                      top: 76, // under the site's own top bar
                      left: 0,
                      right: 0,
                      child: Center(
                        child: FilledButton.icon(
                          onPressed: () => _setSiteControls(false),
                          icon: const Icon(Icons.tune, size: 18),
                          label: const Text('Back to Campfire controls'),
                        ),
                      ),
                    ),
                  for (final id in _popups)
                    Positioned(
                      key: ValueKey(id),
                      left: 0,
                      top: 0,
                      width: 1,
                      height: 1,
                      child: IgnorePointer(child: Opacity(opacity: 0, child: _popupSink(id))),
                    ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  /// The window a popup asked for (Windows only, see onCreateWindow): created so the page's
  /// window.open gets its answer, scripts off, and removed — which closes it — once it exists.
  Widget _popupSink(int windowId) => InAppWebView(
    windowId: windowId,
    webViewEnvironment: _environment,
    initialSettings: InAppWebViewSettings(javaScriptEnabled: false, transparentBackground: true),
    onWebViewCreated: (_) => WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) setState(() => _popups.remove(windowId));
    }),
  );

  Widget _bar(String title) {
    final others = widget.others;
    return Container(
      color: AppColors.bgElevated,
      padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 4),
      child: Row(
        children: [
          IconButton(
            autofocus: true,
            tooltip: 'Back',
            icon: const Icon(Icons.arrow_back, color: AppColors.foreground),
            onPressed: () {
              _save(force: true);
              widget.onExit();
            },
          ),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(
                  title.isEmpty ? 'Video' : title,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(color: AppColors.foreground, fontWeight: FontWeight.w700, fontSize: 15),
                ),
                Text(
                  'Playing from ${widget.player.name}.${others.isNotEmpty ? ' Not working? Try another.' : ''}',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(color: AppColors.textTertiary, fontSize: 12),
                ),
              ],
            ),
          ),
          if (others.isNotEmpty)
            PopupMenuButton<String>(
              tooltip: 'Play from another source',
              color: AppColors.surface,
              icon: const Icon(Icons.swap_horiz, color: AppColors.foreground),
              onSelected: _switch,
              itemBuilder: (context) => [
                for (final source in others)
                  PopupMenuItem(
                    value: source.id,
                    child: Text('Play from ${source.name}', style: const TextStyle(color: AppColors.foreground)),
                  ),
              ],
            ),
          if (widget.onNext != null)
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 4),
              child: FilledButton(
                onPressed: () {
                  _save(force: true);
                  widget.onNext!();
                },
                child: const Text('Next episode'),
              ),
            ),
          if (Platform.isWindows)
            IconButton(
              tooltip: _fullscreen ? 'Exit full screen' : 'Full screen',
              icon: Icon(_fullscreen ? Icons.fullscreen_exit : Icons.fullscreen, color: AppColors.foreground),
              onPressed: _toggleFullscreen,
            ),
        ],
      ),
    );
  }
}
