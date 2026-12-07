import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';
import '../services/api_client.dart';
import '../services/auth_service.dart';
import '../theme/app_theme.dart';
import 'ui_kit.dart';

/// Forgot password (web routes/ResetPasswordPage.tsx): ask for a reset code, then enter it with the
/// new password. The code comes by email when the server has mail, otherwise from the admin; the
/// server's answer says which. A reset signs the app in.
Future<void> showResetPasswordSheet(BuildContext context, {String email = ''}) {
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    backgroundColor: AppColors.bgElevated,
    shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(AppRadius.lg))),
    builder: (context) => _ResetSheet(email: email),
  );
}

class _ResetSheet extends StatefulWidget {
  final String email;

  const _ResetSheet({required this.email});

  @override
  State<_ResetSheet> createState() => _ResetSheetState();
}

class _ResetSheetState extends State<_ResetSheet> {
  late final _email = TextEditingController(text: widget.email);
  final _code = TextEditingController();
  final _password = TextEditingController();

  /// Where the code comes from ('email' or 'admin'); null until it's been asked for.
  String? _via;
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _email.dispose();
    _code.dispose();
    _password.dispose();
    super.dispose();
  }

  Future<void> _run(Future<void> Function() work) async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await work();
    } catch (e) {
      if (mounted) setState(() => _error = e is ApiException ? e.message : 'Something went wrong. Please try again.');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _ask() {
    final email = _email.text.trim();
    if (email.isEmpty) {
      setState(() => _error = 'Enter your email.');
      return;
    }
    _run(() async {
      final via = await context.read<AuthService>().requestReset(email);
      if (mounted) setState(() => _via = via);
    });
  }

  void _reset() {
    if (_code.text.length != 6) {
      setState(() => _error = 'The code is six digits.');
      return;
    }
    if (_password.text.length < 8) {
      setState(() => _error = 'Pick a password of at least 8 characters.');
      return;
    }
    final navigator = Navigator.of(context);
    _run(() async {
      await context.read<AuthService>().resetPassword(_email.text.trim(), _code.text, _password.text);
      navigator.pop();
    });
  }

  @override
  Widget build(BuildContext context) {
    final asked = _via != null;
    return SafeArea(
      child: Padding(
        padding: EdgeInsets.fromLTRB(20, 20, 20, 20 + MediaQuery.viewInsetsOf(context).bottom),
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text('Reset password', style: AppTheme.display(fontSize: 26)),
              const SizedBox(height: 4),
              Text(
                !asked
                    ? "Enter your email and we'll get a reset code to you."
                    : _via == 'email'
                        ? 'If ${_email.text.trim()} has an account, a code is on its way there. It works for 15 minutes.'
                        : 'Your request is with the admin. Ask them for your reset code; it works for a day.',
                style: const TextStyle(color: AppColors.textSecondary, fontSize: 13, height: 1.4),
              ),
              const SizedBox(height: 18),
              if (!asked)
                TextField(
                  controller: _email,
                  keyboardType: TextInputType.emailAddress,
                  autocorrect: false,
                  textInputAction: TextInputAction.done,
                  onSubmitted: (_) => _ask(),
                  style: const TextStyle(color: AppColors.foreground),
                  decoration: const InputDecoration(labelText: 'Email'),
                )
              else ...[
                TextField(
                  controller: _code,
                  keyboardType: TextInputType.number,
                  maxLength: 6,
                  inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                  autofillHints: const [AutofillHints.oneTimeCode],
                  textInputAction: TextInputAction.next,
                  style: const TextStyle(color: AppColors.foreground, fontSize: 20, letterSpacing: 8),
                  decoration: const InputDecoration(labelText: 'Reset code', counterText: ''),
                ),
                const SizedBox(height: 14),
                PasswordField(
                  controller: _password,
                  label: 'New password',
                  autofillNewPassword: true,
                  helperText: 'At least 8 characters.',
                  onSubmitted: (_) => _reset(),
                ),
              ],
              if (_error != null) ...[
                const SizedBox(height: 12),
                Text(_error!, style: const TextStyle(color: AppColors.danger, fontSize: 12.5, fontWeight: FontWeight.w600)),
              ],
              const SizedBox(height: 18),
              FilledButton(
                onPressed: _busy ? null : (asked ? _reset : _ask),
                style: FilledButton.styleFrom(padding: const EdgeInsets.symmetric(vertical: 16)),
                child: Text(_busy ? 'Please wait…' : (asked ? 'Set new password' : 'Get a reset code')),
              ),
              if (asked)
                TextButton(
                  onPressed: _busy
                      ? null
                      : () => setState(() {
                            _via = null;
                            _code.clear();
                            _error = null;
                          }),
                  child: const Text('Use a different email, or ask again', style: TextStyle(color: AppColors.textSecondary)),
                ),
            ],
          ),
        ),
      ),
    );
  }
}
