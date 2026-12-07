import 'dart:async';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';
import '../services/api_client.dart';
import '../services/notification_store.dart' show timeAgo;
import '../services/opinion_store.dart';
import '../services/tracking_store.dart';
import '../theme/app_theme.dart';

/// A viewer's Trakt link, as `GET /api/trakt` says it (backend lib/trakt.ts).
class TraktStatus {
  final bool available;
  final bool linked;
  final String? username;
  final DateTime? lastSyncAt;
  final Map<String, dynamic>? lastSync;
  final String? lastError;

  const TraktStatus({this.available = false, this.linked = false, this.username, this.lastSyncAt, this.lastSync, this.lastError});

  factory TraktStatus.fromJson(Map<String, dynamic> json) => TraktStatus(
        available: json['available'] == true,
        linked: json['linked'] == true,
        username: json['username'] as String?,
        lastSyncAt: DateTime.tryParse(json['lastSyncAt'] as String? ?? ''),
        lastSync: json['lastSync'] as Map<String, dynamic>?,
        lastError: json['lastError'] as String?,
      );

  /// Unavailable when the server has no Trakt, or is from before it.
  static Future<TraktStatus> fetch() async {
    try {
      return TraktStatus.fromJson(await ApiClient.get('/api/trakt') as Map<String, dynamic>);
    } catch (_) {
      return const TraktStatus();
    }
  }
}

/// What a sync did, in a sentence (web components/TraktPanel.tsx `summary`).
String traktSummary(Map<String, dynamic> sync) {
  int n(String side, String key) => ((sync[side] as Map<String, dynamic>?)?[key] as num?)?.toInt() ?? 0;
  String count(int value, String one, String many) => '$value ${value == 1 ? one : many}';
  final came = [
    if (n('fromTrakt', 'films') > 0) count(n('fromTrakt', 'films'), 'film', 'films'),
    if (n('fromTrakt', 'series') > 0) count(n('fromTrakt', 'series'), 'series', 'series'),
    if (n('fromTrakt', 'ratings') > 0) count(n('fromTrakt', 'ratings'), 'rating', 'ratings'),
    if (n('fromTrakt', 'watchlist') > 0) '${n('fromTrakt', 'watchlist')} for My list',
  ];
  final went = [
    if (n('toTrakt', 'films') > 0) count(n('toTrakt', 'films'), 'film', 'films'),
    if (n('toTrakt', 'episodes') > 0) count(n('toTrakt', 'episodes'), 'episode', 'episodes'),
  ];
  if (came.isEmpty && went.isEmpty) return 'Everything was already in step.';
  return [if (came.isNotEmpty) 'From Trakt: ${came.join(', ')}.', if (went.isNotEmpty) 'To Trakt: ${went.join(', ')}.'].join(' ');
}

/// Linking a Trakt account and syncing with it, from Profile (web components/TraktPanel.tsx).
Future<void> showTraktSheet(BuildContext context) {
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    backgroundColor: AppColors.bgElevated,
    shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(AppRadius.lg))),
    builder: (context) => const _TraktSheet(),
  );
}

class _TraktSheet extends StatefulWidget {
  const _TraktSheet();

  @override
  State<_TraktSheet> createState() => _TraktSheetState();
}

class _TraktSheetState extends State<_TraktSheet> {
  TraktStatus? _status;
  ({String code, String url})? _link;
  Timer? _poll;
  bool _busy = false;
  String? _note;

  @override
  void initState() {
    super.initState();
    _reload();
  }

  @override
  void dispose() {
    _poll?.cancel();
    super.dispose();
  }

  Future<void> _reload() async {
    final status = await TraktStatus.fetch();
    if (mounted) setState(() => _status = status);
  }

  /// What a sync changed is shown by other screens: have them read it again.
  void _refreshStores() {
    context.read<OpinionStore>().refresh();
    context.read<TrackingStore>().refresh();
  }

  Future<void> _run(Future<void> Function() work) async {
    setState(() {
      _busy = true;
      _note = null;
    });
    try {
      await work();
    } catch (e) {
      if (mounted) setState(() => _note = e is ApiException ? e.message : "That didn't go through. Try again.");
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _start() => _run(() async {
        final data = await ApiClient.post('/api/trakt/link') as Map<String, dynamic>;
        final seconds = ((data['intervalSeconds'] as num?)?.toInt() ?? 5).clamp(2, 30);
        setState(() => _link = (code: data['userCode'] as String, url: data['verificationUrl'] as String));
        _poll?.cancel();
        _poll = Timer.periodic(Duration(seconds: seconds), (_) => _check());
      });

  Future<void> _check() async {
    String state = 'waiting';
    try {
      state = ((await ApiClient.post('/api/trakt/link/poll')) as Map<String, dynamic>)['state'] as String? ?? 'waiting';
    } catch (_) {
      // Asked again on the next tick.
    }
    if (!mounted || state == 'waiting') return;
    _poll?.cancel();
    setState(() {
      _link = null;
      if (state != 'linked') _note = state == 'denied' ? 'Trakt said no to the link.' : 'That code ran out. Start again.';
    });
    if (state == 'linked') {
      await _reload();
      // The first sync starts with the link; its results land a moment later.
      await Future<void>.delayed(const Duration(seconds: 4));
      if (!mounted) return;
      await _reload();
      _refreshStores();
    }
  }

  void _sync() => _run(() async {
        await ApiClient.post('/api/trakt/sync');
        await _reload();
        if (mounted) _refreshStores();
      });

  void _unlink() => _run(() async {
        await ApiClient.delete('/api/trakt/link');
        await _reload();
      });

  @override
  Widget build(BuildContext context) {
    final status = _status;
    final link = _link;
    final error = _note ?? (status != null && !status.linked ? status.lastError : null);
    return SafeArea(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(20, 20, 20, 24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text('Trakt', style: AppTheme.display(fontSize: 26)),
            const SizedBox(height: 4),
            const Text(
              "Keep Campfire and your Trakt account in step: what you've watched, your ratings and your watchlist come in "
              'from Trakt, and what you watch here is added to your Trakt history. Nothing is ever removed on either side.',
              style: TextStyle(color: AppColors.textSecondary, fontSize: 13, height: 1.4),
            ),
            const SizedBox(height: 16),
            if (status == null)
              const Center(child: Padding(padding: EdgeInsets.all(12), child: CircularProgressIndicator()))
            else if (status.linked) ...[
              Text(
                'Linked${status.username != null ? ' as ${status.username}' : ''}.'
                '${status.lastSyncAt != null ? ' Last synced ${timeAgo(status.lastSyncAt!).toLowerCase()}.' : ''}',
                style: const TextStyle(color: AppColors.foreground, fontSize: 14),
              ),
              if (status.lastSync != null) ...[
                const SizedBox(height: 6),
                Text(traktSummary(status.lastSync!), style: const TextStyle(color: AppColors.textSecondary, fontSize: 13)),
              ],
              const SizedBox(height: 14),
              FilledButton(
                onPressed: _busy ? null : _sync,
                style: FilledButton.styleFrom(padding: const EdgeInsets.symmetric(vertical: 14)),
                child: Text(_busy ? 'Syncing…' : 'Sync now'),
              ),
              TextButton(
                onPressed: _busy ? null : _unlink,
                child: const Text('Unlink', style: TextStyle(color: AppColors.textSecondary)),
              ),
            ] else if (link != null) ...[
              Text(
                'Open ${link.url.replaceFirst(RegExp(r'^https?://'), '')}, sign in to Trakt and enter this code. This carries on by itself once you have.',
                style: const TextStyle(color: AppColors.textSecondary, fontSize: 13, height: 1.4),
              ),
              const SizedBox(height: 12),
              Semantics(
                label: 'Trakt code',
                child: SelectableText(
                  link.code,
                  textAlign: TextAlign.center,
                  style: const TextStyle(color: AppColors.accent, fontSize: 28, letterSpacing: 6, fontWeight: FontWeight.w700),
                ),
              ),
              const SizedBox(height: 12),
              FilledButton(
                onPressed: () => launchUrl(Uri.parse(link.url), mode: LaunchMode.externalApplication),
                style: FilledButton.styleFrom(padding: const EdgeInsets.symmetric(vertical: 14)),
                child: const Text('Open Trakt'),
              ),
              TextButton(
                onPressed: () {
                  _poll?.cancel();
                  setState(() => _link = null);
                },
                child: const Text('Cancel', style: TextStyle(color: AppColors.textSecondary)),
              ),
            ] else
              FilledButton(
                onPressed: _busy ? null : _start,
                style: FilledButton.styleFrom(padding: const EdgeInsets.symmetric(vertical: 14)),
                child: Text(_busy ? 'Asking Trakt…' : 'Link your Trakt account'),
              ),
            if (error != null) ...[
              const SizedBox(height: 10),
              Text(error, style: const TextStyle(color: AppColors.danger, fontSize: 12.5, fontWeight: FontWeight.w600)),
            ],
          ],
        ),
      ),
    );
  }
}

/// Profile's Trakt row: there only when the server has Trakt set up.
class TraktSettingsRow extends StatefulWidget {
  /// Builds the row itself, so Profile's own row widget is used.
  final Widget Function(BuildContext context, String subtitle, VoidCallback onTap) builder;

  const TraktSettingsRow({super.key, required this.builder});

  @override
  State<TraktSettingsRow> createState() => _TraktSettingsRowState();
}

class _TraktSettingsRowState extends State<TraktSettingsRow> {
  TraktStatus? _status;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final status = await TraktStatus.fetch();
    if (mounted) setState(() => _status = status);
  }

  @override
  Widget build(BuildContext context) {
    final status = _status;
    if (status == null || !status.available) return const SizedBox.shrink();
    return widget.builder(
      context,
      status.linked ? 'Linked${status.username != null ? ' as ${status.username}' : ''}' : 'Sync what you watch with your Trakt account',
      () => showTraktSheet(context).whenComplete(_load),
    );
  }
}
