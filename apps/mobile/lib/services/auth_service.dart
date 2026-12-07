import 'package:flutter/foundation.dart';
import '../models/browse.dart';
import '../models/tracks.dart';
import 'api_client.dart';
import 'token_store.dart';

class CurrentUser {
  final String userId;
  final String email;
  final String? name;
  final String? avatarUrl;
  final bool isAdmin;

  /// The audio/subtitle languages every title starts in. Null when never set.
  final LanguagePrefs? languages;

  /// The backend knows about language settings at all (`languages` is in `/auth/me`, even as
  /// null). An older one doesn't, and the profile then hides the section instead of offering
  /// settings that can't be saved.
  final bool supportsLanguages;

  /// The genres, languages and services they picked (models/browse.dart). Null when never asked.
  final Taste? taste;

  /// The backend asks for a taste (`taste` is in `/auth/me`, even as null) and this viewer hasn't
  /// answered yet: Home asks once.
  final bool needsTaste;

  /// Kids mode (backend lib/ageLimit.ts): the oldest age certificate this account may see. Null
  /// when there's no limit.
  final int? ageLimit;

  /// The backend has kids mode at all (`ageLimit` is in `/auth/me`, even as null).
  final bool supportsAgeLimit;

  const CurrentUser({
    required this.userId,
    required this.email,
    this.name,
    this.avatarUrl,
    this.isAdmin = false,
    this.languages,
    this.supportsLanguages = false,
    this.taste,
    this.needsTaste = false,
    this.ageLimit,
    this.supportsAgeLimit = false,
  });

  CurrentUser withLanguages(LanguagePrefs? languages) => CurrentUser(
    userId: userId,
    email: email,
    name: name,
    avatarUrl: avatarUrl,
    isAdmin: isAdmin,
    languages: languages,
    supportsLanguages: true,
    taste: taste,
    needsTaste: needsTaste,
    ageLimit: ageLimit,
    supportsAgeLimit: supportsAgeLimit,
  );

  CurrentUser withTaste(Taste? taste) => CurrentUser(
    userId: userId,
    email: email,
    name: name,
    avatarUrl: avatarUrl,
    isAdmin: isAdmin,
    languages: languages,
    supportsLanguages: supportsLanguages,
    taste: taste,
    ageLimit: ageLimit,
    supportsAgeLimit: supportsAgeLimit,
  );

  CurrentUser withAgeLimit(int? ageLimit) => CurrentUser(
    userId: userId,
    email: email,
    name: name,
    avatarUrl: avatarUrl,
    isAdmin: isAdmin,
    languages: languages,
    supportsLanguages: supportsLanguages,
    taste: taste,
    needsTaste: needsTaste,
    ageLimit: ageLimit,
    supportsAgeLimit: true,
  );

  factory CurrentUser.fromJson(Map<String, dynamic> json) => CurrentUser(
    userId: json['userId'] as String,
    email: json['email'] as String,
    name: json['name'] as String?,
    avatarUrl: json['avatarUrl'] as String?,
    isAdmin: json['isAdmin'] as bool? ?? false,
    languages: LanguagePrefs.tryParse(json['languages']),
    supportsLanguages: json.containsKey('languages'),
    taste: Taste.tryParse(json['taste']),
    needsTaste: json.containsKey('taste') && json['taste'] == null,
    ageLimit: (json['ageLimit'] as num?)?.toInt(),
    supportsAgeLimit: json.containsKey('ageLimit'),
  );
}

/// `unreachable`: there's a saved sign-in but the server couldn't be asked about it (no connection,
/// or the server is restarting). The sign-in is kept and the app offers to try again; it used to
/// be thrown away, which signed people out whenever the app was opened without a connection.
enum AuthStatus { unknown, signedOut, signedIn, unreachable }

/// One seeded admin account plus open signup for everyone else — POST /auth/login and
/// /auth/signup (both email+password) are the only ways in, same as the web app. `isAdmin` on
/// CurrentUser only ever matters on Windows, where it gates the admin routes (see app_router.dart
/// and platform_info.dart's isDesktopAdminCapable) — the Android build never surfaces it in the
/// UI, same as before. Signup never grants admin either way.
class AuthService extends ChangeNotifier {
  AuthStatus status = AuthStatus.unknown;
  CurrentUser? user;
  String? error;

  Future<void> init() async {
    final token = await TokenStore.read();
    if (token == null) {
      status = AuthStatus.signedOut;
      notifyListeners();
      return;
    }
    await _loadCurrentUser();
  }

  Future<void> _loadCurrentUser() async {
    try {
      final data = await ApiClient.get('/auth/me') as Map<String, dynamic>;
      user = CurrentUser.fromJson(data);
      status = AuthStatus.signedIn;
    } on ApiException catch (e) {
      if (e.status == 401 || e.status == 403 || e.status == 404) {
        // The server says this sign-in is no good (expired, the password changed, the account is
        // gone): signed out, rather than an infinite loader.
        await TokenStore.clear();
        user = null;
        status = AuthStatus.signedOut;
      } else {
        // The server is there but not well (a 5xx): the sign-in may still be good.
        _keepSignIn();
      }
    } catch (_) {
      // No answer at all: no connection, or the server is down. That says nothing about the
      // sign-in, so it's kept.
      _keepSignIn();
    }
    notifyListeners();
  }

  /// The server couldn't be asked: someone already using the app carries on, and a fresh start
  /// waits on "try again".
  void _keepSignIn() {
    status = user != null ? AuthStatus.signedIn : AuthStatus.unreachable;
  }

  /// Asks the server again after it couldn't be reached at start-up.
  Future<void> retry() async {
    status = AuthStatus.unknown;
    notifyListeners();
    await init();
  }

  Future<void> signIn(String email, String password) async {
    error = null;
    notifyListeners();
    try {
      final data = await ApiClient.post('/auth/login', {
        'email': email,
        'password': password,
      }) as Map<String, dynamic>;
      await TokenStore.write(data['token'] as String);
      await _loadCurrentUser();
    } catch (e) {
      error = e is ApiException ? e.message : 'Sign-in failed — please try again.';
      notifyListeners();
    }
  }

  /// Completes TV pairing-code login — the poll endpoint already minted the JWT the same way
  /// /auth/login does, so this just stores it and loads the profile, same as signIn/signUp's last
  /// two steps. See screens/tv_pairing_login_screen.dart.
  Future<void> signInWithToken(String token) async {
    await TokenStore.write(token);
    await _loadCurrentUser();
  }

  Future<void> signUp(String email, String password, String? name) async {
    error = null;
    notifyListeners();
    try {
      final data = await ApiClient.post('/auth/signup', {
        'email': email,
        'password': password,
        if (name != null && name.isNotEmpty) 'name': name,
      }) as Map<String, dynamic>;
      await TokenStore.write(data['token'] as String);
      await _loadCurrentUser();
    } catch (e) {
      error = e is ApiException ? e.message : 'Sign-up failed — please try again.';
      notifyListeners();
    }
  }

  /// Forgot password, step one: asks the server for a reset code. Returns where the code will come
  /// from: 'email' or 'admin' (backend lib/passwordResets.ts). Throws [ApiException] when refused.
  Future<String> requestReset(String email) async {
    final data = await ApiClient.post('/auth/reset-password/request', {'email': email}) as Map<String, dynamic>;
    return data['via'] == 'email' ? 'email' : 'admin';
  }

  /// Step two: the code and the new password. Signs in on success; throws [ApiException] on a
  /// wrong or run-out code.
  Future<void> resetPassword(String email, String code, String newPassword) async {
    final data = await ApiClient.post('/auth/reset-password', {
      'email': email,
      'code': code,
      'newPassword': newPassword,
    }) as Map<String, dynamic>;
    await TokenStore.write(data['token'] as String);
    await _loadCurrentUser();
  }

  /// Sets this account's age limit (7, 12, 15) or lifts it (null); it takes the account's password.
  /// Throws [ApiException] on a wrong password. Listeners reload what the account can see.
  Future<void> setAgeLimit(int? ageLimit, String password) async {
    await ApiClient.put('/auth/me/age-limit', {'ageLimit': ageLimit, 'password': password});
    user = user?.withAgeLimit(ageLimit);
    notifyListeners();
  }

  /// Saves the viewer's languages (null clears them). Throws [ApiException] on a refusal — the
  /// backend's message says what's wrong ("Pick a subtitle language").
  Future<void> saveLanguages(LanguagePrefs? prefs) async {
    final data = await ApiClient.put('/auth/me/languages', {'languages': prefs?.toJson()}) as Map<String, dynamic>;
    final current = user;
    if (current != null) {
      user = current.withLanguages(LanguagePrefs.tryParse(data['languages']));
      notifyListeners();
    }
  }

  /// Saves the viewer's taste; [Taste.none] is "asked, nothing picked", so it isn't asked again.
  Future<void> saveTaste(Taste taste) async {
    final data = await ApiClient.put('/auth/me/taste', taste.toJson()) as Map<String, dynamic>;
    final current = user;
    if (current != null) {
      user = current.withTaste(Taste.tryParse(data['taste']) ?? taste);
      notifyListeners();
    }
  }

  /// The languages to offer in the pickers, sorted by name.
  static Future<List<LanguageOption>> fetchLanguageOptions() async {
    final data = await ApiClient.get('/api/languages') as Map<String, dynamic>;
    return [for (final e in (data['languages'] as List?) ?? const []) ?LanguageOption.tryParse(e)];
  }

  Future<void> signOut() async {
    await TokenStore.clear();
    user = null;
    status = AuthStatus.signedOut;
    notifyListeners();
  }
}
