import 'dart:io';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:media_kit/media_kit.dart';
import 'package:provider/provider.dart';
import 'package:window_manager/window_manager.dart';
import 'app_router.dart';
import 'screens/downloads_screen.dart';
import 'services/downloads/download_store.dart';
import 'widgets/came_back_prompt.dart';
import 'platform_info.dart';
// import 'services/music_player.dart'; // Music is switched off (see app_router.dart).
import 'services/auth_service.dart';
import 'services/library_store.dart';
import 'services/media_session_service.dart';
import 'services/notification_store.dart';
import 'services/opinion_store.dart';
import 'services/tracking_store.dart';
import 'services/token_store.dart';
import 'theme/app_theme.dart';

// Debug-only dev convenience: `flutter run --dart-define=DEBUG_TOKEN=<jwt>` boots straight into
// an authenticated session, skipping the login screen — useful for UI work without typing
// credentials on every hot restart. Compiled out of release builds entirely via kDebugMode, so
// this never ships.
const _debugToken = String.fromEnvironment('DEBUG_TOKEN');

void main() async {
  // Registers libmpv bindings for the MKV player (see widgets/mkv_video_player.dart) — safe/cheap
  // to call even on platforms that never use it (e.g. this build running on iOS), and must happen
  // before any Player() is constructed.
  MediaKit.ensureInitialized();
  WidgetsFlutterBinding.ensureInitialized();
  // Windows only — lets MediaKitVideoPlayer's fullscreen button toggle the OS window itself
  // (there's no other window-level fullscreen concept on desktop). No-op/unused on every other
  // platform this app runs on (Android, and this build target in general).
  if (!kIsWeb && Platform.isWindows) {
    await windowManager.ensureInitialized();
  }
  // Android only (no-ops itself on every other platform) — see
  // services/media_session_service.dart.
  await MediaSessionService.init();
  // Android TV vs. phone/tablet can only be told apart at runtime — see platform_info.dart's
  // isAndroidTv. Must resolve before the router/UI can branch on it.
  await initAndroidTvDetection();
  if (kDebugMode && _debugToken.isNotEmpty) {
    await TokenStore.write(_debugToken);
  }
  runApp(
    MultiProvider(
      providers: [
        ChangeNotifierProvider(create: (_) => AuthService()..init()),
        // One shared copy of GET /api/library — Home, Search and Browse are separate shell
        // branches reading the same payload, and search/browse filter it client-side (there is no
        // search endpoint). See services/library_store.dart.
        ChangeNotifierProvider(create: (_) => LibraryStore()),
        // Watched / liked / disliked for every title, read once so any card can look itself up.
        ChangeNotifierProvider(create: (_) => OpinionStore()),
        // The inbox behind Home's bell: new episodes, request news, list titles arriving.
        ChangeNotifierProvider(create: (_) => NotificationStore()),
        // What the viewer is watching on other services, kept by hand.
        ChangeNotifierProvider(create: (_) => TrackingStore()),
        // Videos downloaded to watch offline; their licences are renewed on start.
        ChangeNotifierProvider(create: (_) => DownloadStore()..init()),
        // One music player for the whole app, so a song carries on from screen to screen.
        // Music is switched off: put this back with the Music tab.
        // ChangeNotifierProvider(create: (_) => MusicPlayer()),
      ],
      child: const CampfireApp(),
    ),
  );
}

class CampfireApp extends StatefulWidget {
  const CampfireApp({super.key});

  @override
  State<CampfireApp> createState() => _CampfireAppState();
}

class _CampfireAppState extends State<CampfireApp> {
  GoRouter? _router;

  @override
  Widget build(BuildContext context) {
    final auth = context.watch<AuthService>();

    if (auth.status == AuthStatus.unknown) {
      return MaterialApp(
        theme: AppTheme.dark,
        home: const Scaffold(body: Center(child: CircularProgressIndicator())),
      );
    }

    // A saved sign-in the server couldn't be asked about: wait here, signed in, until it can.
    if (auth.status == AuthStatus.unreachable) {
      return MaterialApp(
        theme: AppTheme.dark,
        debugShowCheckedModeBanner: false,
        home: Scaffold(
          body: Center(
            child: Padding(
              padding: const EdgeInsets.all(24),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  const Icon(Icons.cloud_off_outlined, size: 44, color: AppColors.textTertiary),
                  const SizedBox(height: 14),
                  Text("Can't reach Campfire", style: AppTheme.display(fontSize: 26), textAlign: TextAlign.center),
                  const SizedBox(height: 6),
                  const Text(
                    "Check your connection and try again. You're still signed in.",
                    textAlign: TextAlign.center,
                    style: TextStyle(color: AppColors.textSecondary, fontSize: 14, height: 1.4),
                  ),
                  const SizedBox(height: 18),
                  FilledButton(onPressed: auth.retry, child: const Text('Try again')),
                  // What's downloaded plays with no network at all.
                  if (DownloadStore.supported)
                    Builder(
                      builder: (inner) => Padding(
                        padding: const EdgeInsets.only(top: 10),
                        child: OutlinedButton.icon(
                          onPressed: () => openDownloads(inner),
                          icon: const Icon(Icons.download_done),
                          label: const Text('Watch your downloads'),
                        ),
                      ),
                    ),
                ],
              ),
            ),
          ),
        ),
      );
    }

    // Built once auth status first resolves, then reused — GoRouter shouldn't be recreated on
    // every AuthService notification (that would reset navigation state on every sign-in/out).
    _router ??= buildRouter(auth);

    return MaterialApp.router(
      title: 'Campfire',
      theme: AppTheme.dark,
      debugShowCheckedModeBanner: false,
      routerConfig: _router,
      // Asks how far they got when they come back from watching on a streaming service.
      builder: (context, child) => CameBackWatcher(child: child ?? const SizedBox.shrink()),
    );
  }
}
