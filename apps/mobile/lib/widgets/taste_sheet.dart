import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import '../models/browse.dart';
import '../services/auth_service.dart';
import '../theme/app_theme.dart';
import 'ui_kit.dart';

/// Asks for the viewer's taste: genres, languages, services (web components/TastePicker.tsx). As
/// the [welcome] it's asked once, from Home, and "Not now" saves an empty answer so it isn't asked
/// again; from Profile it edits what was picked. Saving goes through [AuthService.saveTaste], which
/// Home and Explore follow.
Future<void> showTasteSheet(BuildContext context, {bool welcome = false}) {
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    isDismissible: !welcome,
    enableDrag: !welcome,
    backgroundColor: AppColors.bgElevated,
    shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(AppRadius.lg))),
    builder: (context) => _TasteSheet(welcome: welcome),
  );
}

class _TasteSheet extends StatefulWidget {
  final bool welcome;

  const _TasteSheet({required this.welcome});

  @override
  State<_TasteSheet> createState() => _TasteSheetState();
}

class _TasteSheetState extends State<_TasteSheet> {
  late final Taste _start = context.read<AuthService>().user?.taste ?? Taste.none;
  late final Set<String> _genres = {..._start.genres};
  late final Set<String> _languages = {..._start.languages};
  late final Set<int> _services = {..._start.services};
  bool _saving = false;
  String? _error;

  int get _picked => _genres.length + _languages.length + _services.length;

  Future<void> _save(Taste taste) async {
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      await context.read<AuthService>().saveTaste(taste);
      if (mounted) Navigator.of(context).pop();
    } catch (_) {
      if (mounted) {
        setState(() {
          _saving = false;
          _error = "That didn't save. Try again.";
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final size = MediaQuery.sizeOf(context);
    final gutter = AppLayout.gutter(size.width);
    return ConstrainedBox(
      constraints: BoxConstraints(maxHeight: size.height * 0.92),
      child: SafeArea(
        top: false,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Padding(
              padding: EdgeInsets.fromLTRB(gutter, 22, gutter, 4),
              child: Text(
                widget.welcome ? 'Make Campfire yours' : 'Your taste',
                style: AppTheme.display(fontSize: 28),
              ),
            ),
            Padding(
              padding: EdgeInsets.fromLTRB(gutter, 0, gutter, 14),
              child: const Text(
                'Pick what you like and Home, For you and Explore will follow. You can change it any time in Profile.',
                style: TextStyle(color: AppColors.textSecondary, fontSize: 13.5, height: 1.4),
              ),
            ),
            const Divider(height: 1, color: AppColors.divider),
            Flexible(
              child: ListView(
                shrinkWrap: true,
                padding: EdgeInsets.fromLTRB(gutter, 18, gutter, 18),
                children: [
                  _group(
                    'Genres you enjoy',
                    'Home puts these first, and For you starts from them.',
                    [for (final g in browseGenres) (key: g.id, label: g.label)],
                    _genres,
                  ),
                  _group(
                    'Languages you watch in',
                    'Films and series in these come up sooner.',
                    [for (final l in tasteLanguages) (key: l.id, label: l.label)],
                    _languages,
                  ),
                  _group(
                    'Services you have',
                    'What they stream comes first, Explore starts filtered to them, and a title on one opens there before it plays here.',
                    [for (final s in tasteServices) (key: s.id, label: s.label)],
                    _services,
                  ),
                ],
              ),
            ),
            const Divider(height: 1, color: AppColors.divider),
            Padding(
              padding: EdgeInsets.fromLTRB(gutter, 12, gutter, 12),
              child: Row(
                children: [
                  if (_error != null)
                    Expanded(child: Text(_error!, style: const TextStyle(color: AppColors.danger, fontSize: 13)))
                  else
                    const Spacer(),
                  TextButton(
                    onPressed: _saving
                        ? null
                        : widget.welcome
                            ? () => _save(Taste.none)
                            : () => Navigator.of(context).pop(),
                    child: Text(widget.welcome ? 'Not now' : 'Cancel'),
                  ),
                  const SizedBox(width: 8),
                  FilledButton(
                    onPressed: _saving || (widget.welcome && _picked == 0)
                        ? null
                        : () => _save(Taste(genres: [..._genres], languages: [..._languages], services: [..._services])),
                    child: Text(_saving ? 'Saving…' : widget.welcome ? 'Done' : 'Save'),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _group<T>(String title, String hint, List<({T key, String label})> options, Set<T> chosen) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 22),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(title, style: const TextStyle(color: AppColors.foreground, fontWeight: FontWeight.w700, fontSize: 15)),
          const SizedBox(height: 2),
          Text(hint, style: const TextStyle(color: AppColors.textSecondary, fontSize: 12.5)),
          const SizedBox(height: 10),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              for (final o in options)
                CampfireChip(
                  label: o.label,
                  icon: chosen.contains(o.key) ? Icons.check : null,
                  selected: chosen.contains(o.key),
                  onTap: () => setState(() => chosen.contains(o.key) ? chosen.remove(o.key) : chosen.add(o.key)),
                ),
            ],
          ),
        ],
      ),
    );
  }
}
