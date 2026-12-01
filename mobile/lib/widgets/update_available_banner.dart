import 'package:flutter/material.dart';

import '../services/update_service.dart';
import '../theme.dart';
import 'common.dart';

/// Displays an in-app update banner with live download progress and direct Android installer trigger.
class UpdateAvailableBanner extends StatefulWidget {
  const UpdateAvailableBanner({super.key, required this.updateInfo});

  final AppUpdateInfo? updateInfo;

  @override
  State<UpdateAvailableBanner> createState() => _UpdateAvailableBannerState();
}

class _UpdateAvailableBannerState extends State<UpdateAvailableBanner> {
  bool _downloading = false;
  double _progress = 0.0;
  String? _cachedApkPath;
  bool _needsInstallPermission = false;

  Future<void> _startUpdate() async {
    final info = widget.updateInfo;
    if (info == null || _downloading) return;

    if (_cachedApkPath != null) {
      try {
        final res = await UpdateService.instance.installDownloadedApk(_cachedApkPath!);
        if (!mounted) return;
        setState(() => _needsInstallPermission = res.status == 'needs_permission');
        if (res.status == 'needs_permission') {
          showToast(context, 'Allow "Install unknown apps" for PerformaCOS, then tap Install Update.');
        }
      } catch (e) {
        if (mounted) showToast(context, e.toString(), error: true);
      }
      return;
    }

    setState(() {
      _downloading = true;
      _progress = 0.0;
      _needsInstallPermission = false;
    });

    try {
      final res = await UpdateService.instance.downloadAndInstallUpdate(
        info.apkUrl,
        onProgress: (p) {
          if (mounted) setState(() => _progress = p);
        },
      );
      if (!mounted) return;
      setState(() {
        _downloading = false;
        _cachedApkPath = res.apkPath;
        _needsInstallPermission = res.status == 'needs_permission';
      });
      if (res.status == 'needs_permission') {
        showToast(context, 'Enable "Allow from this source", then tap Install Update.');
      }
    } catch (e) {
      if (!mounted) return;
      setState(() => _downloading = false);
      showToast(context, 'Update download failed: $e', error: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final info = widget.updateInfo;
    if (info == null) return const SizedBox.shrink();

    final pct = (_progress * 100).round();

    return Container(
      margin: const EdgeInsets.only(bottom: 14),
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: const Color(0xFFEFF6FF),
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: const Color(0xFFBFDBFE), width: 1.5),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Container(
                width: 38,
                height: 38,
                decoration: BoxDecoration(
                  color: const Color(0xFFDBEAFE),
                  borderRadius: BorderRadius.circular(10),
                ),
                child: const Icon(Icons.system_update_outlined, color: Color(0xFF1D4ED8), size: 21),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      'App Update Available: v${info.latestVersion}',
                      style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 14, color: Color(0xFF1E3A8A)),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      'Installed: v${info.installedVersion} (Build ${info.installedBuild}) → Build ${info.latestBuild}',
                      style: const TextStyle(fontSize: 11.5, color: Color(0xFF1D4ED8), fontWeight: FontWeight.w600),
                    ),
                    if (info.releaseNotes.isNotEmpty) ...[
                      const SizedBox(height: 4),
                      Text(
                        info.releaseNotes,
                        style: const TextStyle(fontSize: 12, color: Color(0xFF1E40AF), height: 1.35),
                      ),
                    ],
                  ],
                ),
              ),
            ],
          ),
          if (_downloading) ...[
            const SizedBox(height: 12),
            ClipRRect(
              borderRadius: BorderRadius.circular(999),
              child: LinearProgressIndicator(
                value: _progress > 0 ? _progress : null,
                minHeight: 7,
                backgroundColor: const Color(0xFFDBEAFE),
                color: const Color(0xFF1D4ED8),
              ),
            ),
            const SizedBox(height: 6),
            Text(
              _progress > 0 ? 'Downloading PerformaCOS.apk... $pct%' : 'Connecting to server...',
              style: const TextStyle(fontSize: 11.5, fontWeight: FontWeight.w700, color: Color(0xFF1E40AF)),
            ),
          ] else ...[
            const SizedBox(height: 10),
            ElevatedButton.icon(
              onPressed: _startUpdate,
              style: ElevatedButton.styleFrom(
                backgroundColor: AppColors.brand700,
                foregroundColor: Colors.white,
                elevation: 0,
              ),
              icon: Icon(
                _cachedApkPath != null ? Icons.install_mobile_outlined : Icons.download_outlined,
                size: 17,
              ),
              label: Text(
                _needsInstallPermission
                    ? 'Install Downloaded Update'
                    : _cachedApkPath != null
                        ? 'Install Downloaded Update'
                        : 'Download & Update Now',
              ),
            ),
          ],
        ],
      ),
    );
  }
}
