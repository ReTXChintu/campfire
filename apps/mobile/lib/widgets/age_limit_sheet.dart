import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import '../services/api_client.dart';
import '../services/auth_service.dart';
import '../theme/app_theme.dart';
import 'ui_kit.dart';

/// The choices kids mode offers (backend lib/ageLimit.ts `AGE_LIMITS`), with no limit first.
const ageLimitChoices = <({int? value, String label, String detail})>[
  (value: null, label: 'No limit', detail: 'Everything'),
  (value: 7, label: '7 and under', detail: 'U, U/A 7+'),
  (value: 12, label: '12 and under', detail: 'Up to U/A'),
  (value: 15, label: '15 and under', detail: 'Up to U/A 13+'),
];

String ageLimitLabel(int? limit) => limit == null ? 'No limit' : '$limit and under';

/// Kids mode (web components/AgeLimitPanel.tsx): an age limit on this account. With one set the
/// account sees only library titles whose certificate fits, and Explore and TMDb search are off.
/// Changing it takes the account's password, so whoever is using the account can't lift it.
Future<void> showAgeLimitSheet(BuildContext context) {
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    backgroundColor: AppColors.bgElevated,
    shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(AppRadius.lg))),
    builder: (context) => const _AgeLimitSheet(),
  );
}

class _AgeLimitSheet extends StatefulWidget {
  const _AgeLimitSheet();

  @override
  State<_AgeLimitSheet> createState() => _AgeLimitSheetState();
}

class _AgeLimitSheetState extends State<_AgeLimitSheet> {
  final _password = TextEditingController();
  late int? _choice = context.read<AuthService>().user?.ageLimit;
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _password.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    if (_password.text.isEmpty) {
      setState(() => _error = "Enter this account's password.");
      return;
    }
    final navigator = Navigator.of(context);
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await context.read<AuthService>().setAgeLimit(_choice, _password.text);
      navigator.pop();
    } catch (e) {
      if (mounted) setState(() => _error = e is ApiException ? e.message : "That wasn't saved. Try again.");
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final current = context.watch<AuthService>().user?.ageLimit;
    final changed = _choice != current;
    return SafeArea(
      child: Padding(
        padding: EdgeInsets.fromLTRB(20, 20, 20, 20 + MediaQuery.viewInsetsOf(context).bottom),
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text('Kids mode', style: AppTheme.display(fontSize: 26)),
              const SizedBox(height: 4),
              const Text(
                'For an account a child uses. With an age limit, this account sees only library titles rated for that age '
                '(ones with no rating are hidden too), and Explore and searching beyond the library are off.',
                style: TextStyle(color: AppColors.textSecondary, fontSize: 13, height: 1.4),
              ),
              const SizedBox(height: 14),
              for (final c in ageLimitChoices)
                Padding(
                  padding: const EdgeInsets.only(bottom: 8),
                  child: Semantics(
                    inMutuallyExclusiveGroup: true,
                    checked: _choice == c.value,
                    child: InkWell(
                      borderRadius: BorderRadius.circular(AppRadius.sm),
                      onTap: _busy ? null : () => setState(() => _choice = c.value),
                      child: Container(
                        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                        decoration: BoxDecoration(
                          color: _choice == c.value ? AppColors.accent.withValues(alpha: 0.14) : Colors.transparent,
                          borderRadius: BorderRadius.circular(AppRadius.sm),
                          border: Border.all(color: _choice == c.value ? AppColors.accent : AppColors.dividerStrong),
                        ),
                        child: Row(
                          children: [
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(c.label, style: const TextStyle(color: AppColors.foreground, fontWeight: FontWeight.w600, fontSize: 14)),
                                  Text(c.detail, style: const TextStyle(color: AppColors.textTertiary, fontSize: 12)),
                                ],
                              ),
                            ),
                            if (_choice == c.value) const Icon(Icons.check, color: AppColors.accent, size: 18),
                          ],
                        ),
                      ),
                    ),
                  ),
                ),
              if (changed) ...[
                const SizedBox(height: 6),
                PasswordField(
                  controller: _password,
                  label: "This account's password",
                  helperText: "Needed to change the limit, so it can't be lifted by whoever is watching.",
                  onSubmitted: (_) => _save(),
                ),
              ],
              if (_error != null) ...[
                const SizedBox(height: 10),
                Text(_error!, style: const TextStyle(color: AppColors.danger, fontSize: 12.5, fontWeight: FontWeight.w600)),
              ],
              const SizedBox(height: 16),
              FilledButton(
                onPressed: _busy || !changed ? null : _save,
                style: FilledButton.styleFrom(padding: const EdgeInsets.symmetric(vertical: 16)),
                child: Text(_busy ? 'Saving…' : (_choice == null ? 'Lift the limit' : 'Set the limit')),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
