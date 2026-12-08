import 'dart:io' show Platform;

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';

import '../models/explore.dart';
import '../services/came_back.dart';
import '../services/tracking_store.dart';
import '../theme/app_theme.dart';
import 'tv_focusable.dart';

/// Opens a title on a streaming service: in the service's own app when the phone has it, else in
/// the browser (a computer always gets the browser). Notes that the viewer is watching it there
/// (Watching elsewhere), keeping any place they had, and that they've left for it, so they can be
/// asked how far they got when they're back.
Future<void> openOnService(BuildContext context, {required String type, required String id, required ExploreOffer offer}) async {
  final tracking = context.read<TrackingStore>();
  final uri = Uri.tryParse(offer.url);
  if (uri == null) return;
  var opened = false;
  if (Platform.isAndroid) {
    // Only an app that isn't a browser: false when the service's app isn't installed.
    opened = await launchUrl(uri, mode: LaunchMode.externalNonBrowserApplication).catchError((_) => false);
  }
  if (!opened) opened = await launchUrl(uri, mode: LaunchMode.externalApplication).catchError((_) => false);
  if (!opened) return;
  tracking.set(type, id, service: offer.name).catchError((_) {});
  // Asked about when they come back (widgets/came_back_prompt.dart).
  CameBack.note(type: type, id: id, service: offer.name).catchError((_) {});
}

/// "Watch on Netflix": a place this title streams that the viewer says they have (the services in
/// their taste; the server's `watch.yours`). It comes before playing the title in Campfire (web
/// WatchOnService.tsx).
class WatchOnServiceButton extends StatelessWidget {
  final String type;
  final String id;
  final ExploreOffer offer;

  /// The first of them is the main thing to press; the rest stand back.
  final bool primary;
  final bool autofocus;

  const WatchOnServiceButton({
    super.key,
    required this.type,
    required this.id,
    required this.offer,
    this.primary = true,
    this.autofocus = false,
  });

  @override
  Widget build(BuildContext context) {
    final ink = primary ? AppColors.background : AppColors.foreground;
    final logo = offer.logoUrl;
    return TvFocusable(
      autofocus: autofocus,
      borderRadius: BorderRadius.circular(10),
      onTap: () => openOnService(context, type: type, id: id, offer: offer),
      child: Semantics(
        button: true,
        label: 'Watch on ${offer.name}, opens outside Campfire',
        excludeSemantics: true,
        child: Container(
          height: 48,
          padding: const EdgeInsets.symmetric(horizontal: 16),
          decoration: BoxDecoration(
            color: primary ? AppColors.foreground : AppColors.surface,
            borderRadius: BorderRadius.circular(10),
            border: primary ? null : Border.all(color: AppColors.dividerStrong),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              if (logo != null) ...[
                ClipRRect(
                  borderRadius: BorderRadius.circular(6),
                  child: Image.network(
                    logo,
                    width: 26,
                    height: 26,
                    errorBuilder: (_, _, _) => Icon(Icons.open_in_new, size: 20, color: ink),
                  ),
                ),
                const SizedBox(width: 10),
              ] else ...[
                Icon(Icons.open_in_new, size: 20, color: ink),
                const SizedBox(width: 8),
              ],
              Flexible(
                child: Text(
                  'Watch on ${offer.name}',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(color: ink, fontSize: 15, fontWeight: FontWeight.w700),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
