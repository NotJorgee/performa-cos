import 'dart:async';

import 'package:flutter/material.dart';

import '../services/api.dart';
import '../services/local_notifications_service.dart';
import '../services/presence_service.dart';
import '../services/update_service.dart';
import '../state/app_state.dart';
import '../theme.dart';
import '../utils/format.dart';
import '../widgets/animated_seal.dart';
import '../widgets/app_shell.dart';
import '../widgets/common.dart';
import '../widgets/complete_profile_dialog.dart';
import '../widgets/loading_buffer.dart';
import '../widgets/location_warning_banner.dart';
import '../widgets/update_available_banner.dart';

/// COS Employee dashboard (port of dashboard/EmployeeDashboard.jsx).
class DashboardScreen extends StatefulWidget {
  const DashboardScreen({super.key});
  @override
  State<DashboardScreen> createState() => _DashboardScreenState();
}

class _DashboardScreenState extends State<DashboardScreen> {
  Map<String, dynamic>? _metrics;
  Map<String, dynamic>? _today;
  PresencePermissionStatus? _perms;
  AppUpdateInfo? _updateInfo;
  String? _versionLabel;
  StreamSubscription<Map<String, dynamic>?>? _presenceSub;
  AppLifecycleListener? _lifecycle;

  @override
  void initState() {
    super.initState();
    _checkPerms();
    _checkUpdates();
    _presenceSub = PresenceService.instance.onPresenceUpdated.listen((_) {
      if (mounted) {
        _checkPerms();
        _load();
      }
    });
    _lifecycle = AppLifecycleListener(
      onResume: () {
        if (mounted) {
          _checkPerms();
          _load();
        }
      },
    );
  }

  Future<void> _checkUpdates() async {
    final local = await UpdateService.instance.getInstalledVersion();
    final update = await UpdateService.instance.checkForUpdate();
    if (!mounted) return;
    if (update != null) {
      unawaited(LocalNotificationsService.instance.notifyUpdateAvailableOnce(
        latestBuild: update.latestBuild,
        latestVersion: update.latestVersion,
      ));
    }
    setState(() {
      _versionLabel = 'v${local['versionName']} (Build ${local['buildNumber']})';
      _updateInfo = update;
    });
  }

  Future<void> _checkPerms() async {
    final p = await PresenceService.instance.checkPermissions();
    if (mounted) setState(() => _perms = p);
  }

  @override
  void dispose() {
    _lifecycle?.dispose();
    _presenceSub?.cancel();
    super.dispose();
  }

  String get _metricsKey => 'emp_dashboard_metrics_${AppScope.read(context).user?.id}';
  String get _todayKey => 'emp_att_today_${AppScope.read(context).user?.id}';

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final cache = AppScope.read(context).cache;
    _metrics ??= cache[_metricsKey] as Map<String, dynamic>?;
    _today ??= cache[_todayKey] as Map<String, dynamic>?;
    if (_loaded) return;
    _loaded = true;
    _load();
  }

  bool _loaded = false;

  Future<void> _load() async {
    final state = AppScope.read(context);
    await Future.wait([
      () async {
        try {
          final m = await Api.instance.employeeDashboard();
          state.cache[_metricsKey] = m;
          if (mounted) setState(() => _metrics = m);
        } catch (_) {}
      }(),
      () async {
        try {
          final t = await Api.instance.attendanceToday();
          state.cache[_todayKey] = t;
          await PresenceService.instance.syncTodayStatus(t);
          if (mounted) setState(() => _today = t);
        } catch (_) {}
      }(),
    ]);
  }

  @override
  Widget build(BuildContext context) {
    if (_metrics == null && _today == null) {
      return const PageBody(
        children: [
          LoadingBuffer(message: 'Loading dashboard data...'),
        ],
      );
    }

    final state = AppScope.of(context);
    final user = state.user!;
    final days = (_metrics?['daysUntilExpiration'] as num?)?.toInt() ?? 0;
    final isPendingContract = _metrics?['isPendingContract'] == true;
    final isExpiredContract = _metrics?['isExpiredContract'] == true;
    final expiringSoon = !isPendingContract && !isExpiredContract && days <= 30 && days > 0;
    final darsToday = (_metrics?['darTasksToday'] as num?)?.toInt() ?? 0;

    final hasContact = user.contactNumber.trim().isNotEmpty;
    final currentJob = user.jobTitle.trim();
    final hasJobTitle = currentJob.isNotEmpty && currentJob != 'COS Staff' && currentJob != 'COS Employee';
    final isProfileIncomplete = !hasContact || !hasJobTitle;

    String attendanceText() {
      final t = _today;
      if (t == null) return 'Checking status...';
      final pState = (t['presence_state'] ?? '').toString();
      if (t['on_approved_leave'] == true) return '${t['status'] ?? t['leave_type']}';
      if (t['is_contract_active'] == false) {
        return t['contract_state'] == 'EXPIRED' ? 'Contract Expired' : 'Awaiting Contract';
      }
      if (pState == 'on_campus') {
        return t['time_in'] != null ? 'On Campus (${t['time_in']})' : 'On Campus';
      }
      if (t['has_timed_out'] == true) return 'Off Campus (Ended ${t['time_out']})';
      if (pState == 'off_campus' && t['has_timed_in'] == true) {
        return t['last_seen_at'] != null ? 'Off Campus (Last ${t['last_seen_at']})' : 'Off Campus';
      }
      return 'Not Yet Detected';
    }

    return PageBody(
      onRefresh: () async {
        await _checkPerms();
        await _checkUpdates();
        await _load();
      },
      children: [
        LocationWarningBanner(perms: _perms),
        UpdateAvailableBanner(updateInfo: _updateInfo),
        if (isProfileIncomplete)
          Container(
            margin: const EdgeInsets.only(bottom: 16),
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(
              color: const Color(0xFFFFFBEB),
              borderRadius: BorderRadius.circular(14),
              border: Border.all(color: const Color(0xFFFDE68A), width: 1.5),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Container(
                      width: 40,
                      height: 40,
                      decoration: BoxDecoration(
                        color: const Color(0xFFFEF3C7),
                        borderRadius: BorderRadius.circular(10),
                      ),
                      child: const Icon(Icons.error_outline, color: Color(0xFFB45309), size: 22),
                    ),
                    const SizedBox(width: 12),
                    const Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            'Action Required: Complete Your Personnel Profile',
                            style: TextStyle(fontWeight: FontWeight.w800, fontSize: 14, color: Color(0xFF92400E)),
                          ),
                          SizedBox(height: 3),
                          Text(
                            'Please enter your job title and contact details to finish setting up your account.',
                            style: TextStyle(fontSize: 12.5, color: Color(0xFFB45309), height: 1.4),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 12),
                ElevatedButton.icon(
                  onPressed: () => showCompleteProfileDialog(context),
                  icon: const Icon(Icons.edit_note, size: 18),
                  label: const Text('Complete Profile'),
                ),
              ],
            ),
          ),
        Container(
          padding: const EdgeInsets.all(20),
          margin: const EdgeInsets.only(bottom: 20),
          decoration: BoxDecoration(color: AppColors.brand700, borderRadius: BorderRadius.circular(16)),
          child: Row(children: [
            AnimatedSeal(
              size: 58,
              groundShadow: false,
              floatHeight: 5,
              child: Container(
                width: 58,
                height: 58,
                padding: const EdgeInsets.all(3),
                decoration: const BoxDecoration(color: Colors.white, shape: BoxShape.circle),
                child: Image.asset('assets/images/evsu-seal.png'),
              ),
            ),
            const SizedBox(width: 16),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text('Welcome, ${getFullFirstName(user.fullName)}',
                    style: const TextStyle(color: Colors.white, fontSize: 22, fontWeight: FontWeight.w800)),
                const SizedBox(height: 4),
                Text('${user.department} | Eastern Visayas State University Ormoc Campus',
                    style: const TextStyle(color: Color(0xEBFFFFFF), fontSize: 13.5, height: 1.4)),
              ]),
            ),
          ]),
        ),
        LayoutBuilder(builder: (context, c) {
          final cols = c.maxWidth >= 760 ? 4 : (c.maxWidth >= 420 ? 2 : 1);
          final cards = [
            _StatCard(
              label: 'Contract Expiration',
              icon: Icons.schedule,
              value: _metrics == null
                  ? null
                  : (isPendingContract
                      ? 'Pending Contract'
                      : (isExpiredContract ? 'Contract Expired' : '$days Days')),
              valueColor: isExpiredContract
                  ? AppColors.red600
                  : ((isPendingContract || expiringSoon) ? AppColors.amber600 : AppColors.ink900),
              valueSize: (isPendingContract || isExpiredContract) ? 18 : 24,
              linkText: isPendingContract
                  ? 'Awaiting HR Terms'
                  : (isExpiredContract ? 'Renew or Contact HR' : 'Check Contract Status'),
              onTap: () => state.navigate('contract_status'),
            ),
            _StatCard(
              label: 'Campus Presence',
              icon: Icons.location_on_outlined,
              iconColor: AppColors.brand700,
              value: _today == null ? null : attendanceText(),
              valueColor: _today?['presence_state'] == 'on_campus'
                  ? AppColors.green700
                  : (_today?['has_timed_in'] == true ? AppColors.ink700 : AppColors.amber600),
              valueSize: 18,
              linkText: 'Presence & Shift Requests',
              onTap: () => state.navigate('employee_attendance'),
            ),
            _StatCard(
              label: "Today's DAR Status",
              icon: Icons.place_outlined,
              value: _metrics == null ? null : '$darsToday Task(s) Accomplished',
              valueColor: darsToday == 0 ? AppColors.amber600 : AppColors.ink900,
              valueSize: 19,
              linkText: 'Record Daily Accomplishment',
              onTap: () => state.navigate('daily_report'),
            ),
            _StatCard(
              label: 'Accumulated DAR Records',
              icon: Icons.description_outlined,
              value: _metrics == null ? null : '${_metrics!['totalDarsLogged'] ?? 0} Records',
              valueSize: 24,
              linkText: 'View Accumulated Records',
              onTap: () => state.navigate('monthly_report'),
            ),
          ];
          final width = (c.maxWidth - (cols - 1) * 14) / cols;
          return Wrap(
            spacing: 14,
            children: [for (final card in cards) SizedBox(width: width, child: card)],
          );
        }),
        if (_versionLabel != null)
          Padding(
            padding: const EdgeInsets.only(top: 18, bottom: 6),
            child: Center(
              child: Text(
                'PerformaCOS $_versionLabel',
                style: const TextStyle(fontSize: 11.5, color: AppColors.ink500, fontWeight: FontWeight.w500),
              ),
            ),
          ),
      ],
    );
  }
}

class _StatCard extends StatelessWidget {
  const _StatCard({
    required this.label,
    required this.icon,
    required this.value,
    required this.linkText,
    required this.onTap,
    this.iconColor = AppColors.ink500,
    this.valueColor = AppColors.ink900,
    this.valueSize = 22,
  });

  final String label;
  final IconData icon;
  final Color iconColor;
  final String? value;
  final Color valueColor;
  final double valueSize;
  final String linkText;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return AppCard(
      margin: const EdgeInsets.only(bottom: 14),
      onTap: onTap,
      child: SizedBox(
        height: 118,
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            Expanded(
              child: Text(label.toUpperCase(),
                  style: const TextStyle(
                      fontSize: 11.5, fontWeight: FontWeight.w700, letterSpacing: 0.5, color: AppColors.ink500)),
            ),
            Icon(icon, size: 18, color: iconColor),
          ]),
          const Spacer(),
          value == null
              ? Skeleton(width: 120, height: valueSize)
              : Text(value!, style: TextStyle(fontSize: valueSize, fontWeight: FontWeight.w800, color: valueColor)),
          const Spacer(),
          Row(children: [
            Flexible(
              child: Text(linkText,
                  style: const TextStyle(color: AppColors.brand700, fontWeight: FontWeight.w600, fontSize: 13)),
            ),
            const SizedBox(width: 4),
            const Icon(Icons.arrow_forward, size: 14, color: AppColors.brand700),
          ]),
        ]),
      ),
    );
  }
}
