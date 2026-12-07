import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:provider/provider.dart';
import '../services/notification_store.dart';
import '../theme/app_theme.dart';
import 'explore_detail.dart';

/// The bell in Home's header (web components/NotificationBell.tsx): a dot when something's new,
/// and the inbox in a sheet. Opening it marks everything read; pressing an entry goes to what it's
/// about. Left out against a server that has no notifications.
class NotificationBell extends StatefulWidget {
  const NotificationBell({super.key});

  @override
  State<NotificationBell> createState() => _NotificationBellState();
}

class _NotificationBellState extends State<NotificationBell> {
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) context.read<NotificationStore>().start();
    });
  }

  void _open() {
    final store = context.read<NotificationStore>();
    // What's unread now stays marked new in the sheet, though the count clears.
    final fresh = {for (final n in store.items) if (!n.read) n.id};
    store.markAllRead();
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      backgroundColor: AppColors.bgElevated,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(AppRadius.lg))),
      builder: (sheet) => _Inbox(fresh: fresh, onOpen: (n) => _go(sheet, n)),
    ).whenComplete(store.refresh);
  }

  void _go(BuildContext sheet, AppNotification n) {
    Navigator.of(sheet).pop();
    final target = n.target;
    final id = target['id'];
    if (id is! String) return;
    switch (target['kind']) {
      case 'folder':
        context.push('/folder/$id');
      case 'video':
        context.push('/watch/$id');
      case 'title':
        final type = target['type'];
        if (type is String) showExploreDetail(context, tmdbType: type, tmdbId: id);
      case 'requests':
        context.go('/requests?request=$id');
    }
  }

  @override
  Widget build(BuildContext context) {
    final store = context.watch<NotificationStore>();
    if (!store.available) return const SizedBox.shrink();
    final unread = store.unread;
    return IconButton(
      tooltip: unread > 0 ? 'Notifications, $unread new' : 'Notifications',
      onPressed: _open,
      icon: Stack(
        clipBehavior: Clip.none,
        children: [
          const Icon(Icons.notifications_none, color: AppColors.foreground),
          if (unread > 0)
            Positioned(
              right: -1,
              top: -1,
              child: Container(
                width: 10,
                height: 10,
                decoration: BoxDecoration(
                  color: AppColors.accent,
                  shape: BoxShape.circle,
                  border: Border.all(color: AppColors.background, width: 2),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

class _Inbox extends StatelessWidget {
  final Set<String> fresh;
  final ValueChanged<AppNotification> onOpen;

  const _Inbox({required this.fresh, required this.onOpen});

  @override
  Widget build(BuildContext context) {
    final items = context.watch<NotificationStore>().items;
    return SafeArea(
      child: ConstrainedBox(
        constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(context).height * 0.75),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 18, 20, 10),
              child: Text('Notifications', style: AppTheme.display(fontSize: 24)),
            ),
            const Divider(height: 1, color: AppColors.divider),
            if (items.isEmpty)
              const Padding(
                padding: EdgeInsets.fromLTRB(24, 30, 24, 36),
                child: Text(
                  'Nothing yet. New episodes of what you watch, and news of your requests, show up here.',
                  textAlign: TextAlign.center,
                  style: TextStyle(color: AppColors.textSecondary, fontSize: 13.5, height: 1.4),
                ),
              )
            else
              Flexible(
                child: ListView.builder(
                  shrinkWrap: true,
                  padding: const EdgeInsets.symmetric(vertical: 6),
                  itemCount: items.length,
                  itemBuilder: (context, i) {
                    final n = items[i];
                    return InkWell(
                      onTap: () => onOpen(n),
                      child: Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
                        child: Row(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            ClipRRect(
                              borderRadius: BorderRadius.circular(6),
                              child: Container(
                                width: 44,
                                height: 64,
                                color: AppColors.surface,
                                child: n.imageUrl == null
                                    ? null
                                    : Image.network(n.imageUrl!, fit: BoxFit.cover, errorBuilder: (_, _, _) => const SizedBox()),
                              ),
                            ),
                            const SizedBox(width: 12),
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(n.title, style: const TextStyle(color: AppColors.foreground, fontSize: 14, fontWeight: FontWeight.w600)),
                                  if (n.body != null)
                                    Padding(
                                      padding: const EdgeInsets.only(top: 2),
                                      child: Text(
                                        n.body!,
                                        maxLines: 2,
                                        overflow: TextOverflow.ellipsis,
                                        style: const TextStyle(color: AppColors.textSecondary, fontSize: 12.5),
                                      ),
                                    ),
                                  Padding(
                                    padding: const EdgeInsets.only(top: 4),
                                    child: Text(timeAgo(n.createdAt), style: const TextStyle(color: AppColors.textTertiary, fontSize: 11)),
                                  ),
                                ],
                              ),
                            ),
                            if (fresh.contains(n.id))
                              Padding(
                                padding: const EdgeInsets.only(left: 8, top: 6),
                                child: Semantics(
                                  label: 'New',
                                  child: Container(width: 8, height: 8, decoration: const BoxDecoration(color: AppColors.accent, shape: BoxShape.circle)),
                                ),
                              ),
                          ],
                        ),
                      ),
                    );
                  },
                ),
              ),
          ],
        ),
      ),
    );
  }
}
