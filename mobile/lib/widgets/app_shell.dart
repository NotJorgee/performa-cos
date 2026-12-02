import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';

import '../services/after_hours_service.dart';
import '../services/api.dart';
import '../services/local_notifications_service.dart';
import '../services/presence_service.dart';
import '../state/app_state.dart';
import '../theme.dart';
import 'after_hours_dialog.dart';
import 'common.dart';
import 'confirm_dialog.dart';

/// Authenticated COS Employee shell (port of layout/AppLayout.jsx): off-canvas drawer,
/// top bar with role pill, notification bell + dropdown and user chip.
class AppShell extends StatefulWidget {
  const AppShell({super.key, required this.child});
  final Widget child;

  @override
  State<AppShell> createState() => _AppShellState();
}

class _AppShellState extends State<AppShell> {
  StreamSubscription<String>? _tapSub;
  AppLifecycleListener? _lifecycle;
  bool _afterHoursModalOpen = false;

  @override
  void initState() {
    super.initState();
    _tapSub = LocalNotificationsService.instance.onNotificationTap.listen((payload) {
      _handleNotificationPayload(payload);
    });
    _lifecycle = AppLifecycleListener(
      onResume: () {
        if (mounted) unawaited(_maybeShowAfterHoursModal());
      },
    );
    WidgetsBinding.instance.addPostFrameCallback((_) {
      final launchPayload = LocalNotificationsService.instance.consumePendingLaunchPayload();
      if (launchPayload != null && launchPayload.isNotEmpty) {
        _handleNotificationPayload(launchPayload);
      }
      unawaited(_maybeShowAfterHoursModal());
    });
  }

  @override
  void dispose() {
    _tapSub?.cancel();
    _lifecycle?.dispose();
    super.dispose();
  }

  void _handleNotificationPayload(String payload) {
    if (!mounted) return;
    if (payload == 'overtime' || payload == 'weekend_holiday') {
      unawaited(_maybeShowAfterHoursModal());
      return;
    }
    try {
      final decoded = jsonDecode(payload);
      if (decoded is Map) {
        final state = AppScope.read(context);
        final rawId = decoded['id'];
        if (rawId is num) {
          unawaited(state.markAsRead(rawId.toInt()));
        }
        final view = decoded['view']?.toString();
        if (view != null && view.isNotEmpty) {
          state.navigate(view);
        }
      }
    } catch (_) {
      // Ignore malformed payloads
    }
  }

  Future<void> _maybeShowAfterHoursModal() async {
    if (!mounted || _afterHoursModalOpen) return;
    final state = AppScope.read(context);
    if (state.user?.role != cosEmployeeRole) return;
    final todayIso = phtIsoDate(currentPhtNow());
    final pending = await AfterHoursService.instance.getPendingPrompt(todayIso);
    if (!mounted || pending == null || _afterHoursModalOpen) return;

    _afterHoursModalOpen = true;
    try {
      await showAfterHoursPromptDialog(context, prompt: pending);
    } finally {
      _afterHoursModalOpen = false;
    }
  }

  @override
  Widget build(BuildContext context) {
    final state = AppScope.of(context);
    final user = state.user!;
    final width = MediaQuery.sizeOf(context).width;

    return PopScope(
      canPop: state.currentView == 'dashboard',
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) state.goBack();
      },
      child: Scaffold(
        drawer: const _NavDrawer(),
        appBar: AppBar(
          titleSpacing: 0,
          leading: Builder(
            builder: (ctx) => IconButton(
              tooltip: 'Open Navigation Menu',
              icon: const Icon(Icons.menu),
              onPressed: () => Scaffold.of(ctx).openDrawer(),
            ),
          ),
          actions: [
            _BellButton(unread: state.unreadCount),
            Padding(
              padding: const EdgeInsets.only(right: 12, left: 4),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  UserAvatar(initials: user.initials, url: user.avatarUrl, size: 34),
                  const SizedBox(width: 8),
                  ConstrainedBox(
                    constraints: BoxConstraints(maxWidth: width < 420 ? 110 : 160),
                    child: Column(
                      mainAxisAlignment: MainAxisAlignment.center,
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          user.fullName,
                          style: const TextStyle(fontSize: 12.5, fontWeight: FontWeight.w700),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                        ),
                        Text(
                          user.employeeIdNumber.isNotEmpty ? user.employeeIdNumber : 'ID: ${user.id}',
                          style: const TextStyle(fontSize: 11, color: AppColors.ink500, fontWeight: FontWeight.w600),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
          ],
          bottom: const PreferredSize(
            preferredSize: Size.fromHeight(1),
            child: Divider(height: 1, thickness: 1, color: AppColors.line),
          ),
        ),
        body: SafeArea(top: false, child: widget.child),
      ),
    );
  }
}

class _BellButton extends StatelessWidget {
  const _BellButton({required this.unread});
  final int unread;

  @override
  Widget build(BuildContext context) {
    return IconButton(
      tooltip: 'Notifications ($unread unread)',
      onPressed: () => _showNotificationsPanel(context),
      icon: Badge(
        isLabelVisible: unread > 0,
        label: Text('$unread'),
        backgroundColor: AppColors.red600,
        child: const Icon(Icons.notifications_none),
      ),
    );
  }
}

void _showNotificationsPanel(BuildContext context) {
  final state = AppScope.read(context);
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      backgroundColor: AppColors.white,
      builder: (sheetCtx) => AppScope(
        state: state,
        child: Builder(builder: (ctx) {
          final s = AppScope.of(ctx);
          final list = s.notifications;
          return ConstrainedBox(
            constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(ctx).height * 0.7),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Padding(
                  padding: const EdgeInsets.fromLTRB(18, 0, 18, 10),
                  child: Row(children: [
                    const Text('Notifications', style: TextStyle(fontWeight: FontWeight.w700, fontSize: 15)),
                    const Spacer(),
                    s.unreadCount > 0
                        ? StatusBadge.tone('${s.unreadCount} New', 'completed')
                        : const MutedText('All caught up', size: 12),
                  ]),
                ),
                const Divider(height: 1),
                Flexible(
                  child: list.isEmpty
                      ? const Padding(
                          padding: EdgeInsets.all(28),
                          child: MutedText('No notifications yet.', align: TextAlign.center),
                        )
                      : ListView.separated(
                          shrinkWrap: true,
                          itemCount: list.length,
                          separatorBuilder: (_, _) => const Divider(height: 1),
                          itemBuilder: (_, i) {
                            final n = list[i];
                            final unread = n['unread'] == true;
                            return InkWell(
                              onTap: () {
                                s.markAsRead((n['id'] as num).toInt());
                                final view = n['actionView'] as String?;
                                if (view != null && view.isNotEmpty) {
                                  Navigator.pop(sheetCtx);
                                  s.navigate(view);
                                }
                              },
                              child: Container(
                                color: unread ? const Color(0xFFFDF6F8) : null,
                                padding: const EdgeInsets.fromLTRB(16, 12, 16, 12),
                                child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                                  Container(
                                    margin: const EdgeInsets.only(top: 5, right: 10),
                                    width: 8,
                                    height: 8,
                                    decoration: BoxDecoration(
                                        shape: BoxShape.circle,
                                        color: unread ? AppColors.brand600 : AppColors.ink300),
                                  ),
                                  Expanded(
                                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                                      Text('${n['title'] ?? ''}',
                                          style: TextStyle(
                                              fontSize: 13,
                                              fontWeight: unread ? FontWeight.w700 : FontWeight.w500)),
                                      const SizedBox(height: 2),
                                      MutedText('${n['message'] ?? ''}', size: 12),
                                      const SizedBox(height: 4),
                                      Row(children: [
                                        MutedText('${n['time'] ?? ''}', size: 11),
                                        const Spacer(),
                                        if (n['actionLabel'] != null)
                                          Text('${n['actionLabel']} →',
                                              style: const TextStyle(
                                                  fontSize: 11.5,
                                                  color: AppColors.brand700,
                                                  fontWeight: FontWeight.w600)),
                                      ]),
                                    ]),
                                  ),
                                ]),
                              ),
                            );
                          },
                        ),
                ),
                if (s.unreadCount > 0) const Divider(height: 1),
                if (s.unreadCount > 0)
                  Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                    child: Row(children: [
                      TextButton(onPressed: s.markAllAsRead, child: const Text('Mark all as read')),
                    ]),
                  ),
              ],
            ),
          );
        }),
      ),
    );
  }

class _NavDrawer extends StatelessWidget {
  const _NavDrawer();

  @override
  Widget build(BuildContext context) {
    final state = AppScope.of(context);
    final path = state.currentView;

    Widget item(IconData icon, String label, String view, List<String> activeOn) {
      final active = activeOn.contains(path);
      return Padding(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 2),
        child: ListTile(
          dense: true,
          selected: active,
          selectedTileColor: AppColors.brand50,
          selectedColor: AppColors.brand700,
          iconColor: AppColors.ink700,
          textColor: AppColors.ink800,
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
          leading: Icon(icon, size: 20),
          title: Text(label, style: TextStyle(fontSize: 14, fontWeight: active ? FontWeight.w700 : FontWeight.w600)),
          onTap: () {
            Navigator.pop(context);
            state.navigate(view);
          },
        ),
      );
    }

    return Drawer(
      backgroundColor: AppColors.white,
      width: 290,
      child: SafeArea(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(18, 16, 8, 16),
              child: Row(children: [
                Image.asset('assets/images/evsu-seal.png', width: 40, height: 40),
                const SizedBox(width: 10),
                const Expanded(
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text('PerformaCOS', style: TextStyle(fontWeight: FontWeight.w800, fontSize: 16)),
                    Text('EVSU PERFORMANCE MANAGEMENT',
                        style: TextStyle(
                            fontSize: 10.5,
                            letterSpacing: 0.6,
                            color: AppColors.ink500,
                            fontWeight: FontWeight.w700)),
                  ]),
                ),
                IconButton(
                  tooltip: 'Close navigation menu',
                  onPressed: () => Navigator.pop(context),
                  icon: const Icon(Icons.close, color: AppColors.ink500),
                ),
              ]),
            ),
            const Divider(height: 1),
            const SizedBox(height: 8),
            Expanded(
              child: ListView(
                children: [
                  item(Icons.dashboard_outlined, 'Dashboard', 'dashboard', ['dashboard']),
                  Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 2),
                    child: ListTile(
                      dense: true,
                      iconColor: AppColors.ink700,
                      textColor: AppColors.ink800,
                      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
                      leading: const Icon(Icons.notifications_none_outlined, size: 20),
                      title: const Text('Notifications', style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600)),
                      trailing: state.unreadCount > 0
                          ? Container(
                              padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
                              decoration: BoxDecoration(
                                color: const Color(0xFFFEF2F2),
                                borderRadius: BorderRadius.circular(10),
                                border: Border.all(color: const Color(0xFFFECACA)),
                              ),
                              child: Text(
                                '${state.unreadCount}',
                                style: const TextStyle(
                                  fontSize: 11,
                                  fontWeight: FontWeight.w700,
                                  color: Color(0xFFDC2626),
                                ),
                              ),
                            )
                          : null,
                      onTap: () {
                        Navigator.pop(context);
                        _showNotificationsPanel(context);
                      },
                    ),
                  ),
                  item(Icons.settings_outlined, 'Account Settings', 'account_settings',
                      ['account_settings', 'profile_settings', 'view_profile', 'change_password']),
                ],
              ),
            ),
            const Divider(height: 1),
            Padding(
              padding: const EdgeInsets.all(10),
              child: ListTile(
                dense: true,
                iconColor: AppColors.brand700,
                textColor: AppColors.brand700,
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
                leading: const Icon(Icons.logout, size: 20),
                title: const Text('Logout', style: TextStyle(fontWeight: FontWeight.w700)),
                onTap: () async {
                  Navigator.pop(context);
                  final confirmed = await showConfirmDialog(
                    context,
                    title: 'Log Out of PerformaCOS?',
                    message:
                        'Are you sure you want to end your current session? Any unsaved edits or in-progress drafts will be lost.',
                    confirmText: 'Log Out',
                    cancelText: 'Stay Logged In',
                    variant: 'brand',
                    icon: Icons.logout,
                  );
                  if (confirmed) {
                    state.logout();
                  }
                },
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// Standard scrollable page body with phone-friendly padding.
class PageBody extends StatelessWidget {
  const PageBody({super.key, required this.children, this.onRefresh, this.maxWidth = 900});
  final List<Widget> children;
  final Future<void> Function()? onRefresh;
  final double maxWidth;

  @override
  Widget build(BuildContext context) {
    final list = ListView(
      physics: const AlwaysScrollableScrollPhysics(),
      padding: const EdgeInsets.fromLTRB(16, 18, 16, 32),
      children: [
        Center(
          child: ConstrainedBox(
            constraints: BoxConstraints(maxWidth: maxWidth),
            child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: children),
          ),
        ),
      ],
    );
    if (onRefresh == null) return list;
    return RefreshIndicator(color: AppColors.brand600, onRefresh: onRefresh!, child: list);
  }
}
