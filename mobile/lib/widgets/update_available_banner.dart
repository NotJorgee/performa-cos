import 'dart:async';

import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';

import '../services/update_service.dart';
import '../theme.dart';
import 'common.dart';

/// Displays an in-app update banner with live download progress and native PackageInstaller session support.
class UpdateAvailableBanner extends StatefulWidget {
  const UpdateAvailableBanner({super.key, required this.updateInfo});

  final AppUpdateInfo? updateInfo;

  @override
  State<UpdateAvailableBanner> createState() => _UpdateAvailableBannerState();
}

class _UpdateAvailableBannerState extends State<UpdateAvailableBanner> with WidgetsBindingObserver {
  bool _downloading = false;
  bool _staging = false;
  double _progress = 0.0;
  String? _cachedApkPath;
  bool _needsInstallPermission = false;
  bool _autoResumePending = false;
  String? _statusMessage;
  StreamSubscription<ApkInstallEvent>? _installSub;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _hydrateExistingApk();
    _installSub = UpdateService.instance.onInstallStatus.listen((evt) {
      if (!mounted) return;
      if (evt.status == 'pending_user_action') {
        setState(() {
          _staging = false;
          _statusMessage = 'Tap Update on the Android prompt to finish installing.';
        });
      } else if (evt.status == 'aborted') {
        setState(() {
          _staging = false;
          _statusMessage = 'Installation cancelled. You can tap Install Downloaded Update to retry.';
        });
      } else if (evt.status == 'failed') {
        setState(() {
          _staging = false;
          _statusMessage = evt.message.isNotEmpty
              ? evt.message
              : 'Direct install did not complete. Try downloading via browser below.';
        });
        showToast(context, _statusMessage!, error: true);
      }
    });
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _installSub?.cancel();
    super.dispose();
  }

  Future<void> _hydrateExistingApk() async {
    final existing = await UpdateService.instance.getExistingValidApkPath();
    if (mounted && existing != null) {
      setState(() => _cachedApkPath = existing);
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed && _autoResumePending && _cachedApkPath != null && !_staging) {
      _checkAndAutoContinueInstall();
    }
  }

  Future<void> _checkAndAutoContinueInstall() async {
    try {
      final info = await UpdateService.instance.getInstalledVersion();
      if (!mounted) return;
      if (info['canInstall'] == true) {
        _autoResumePending = false;
        await _installPath(_cachedApkPath!);
      }
    } catch (_) {
      // User can still trigger manually from the button
    }
  }

  Future<void> _installPath(String path) async {
    setState(() {
      _staging = true;
      _statusMessage = 'Staging update package...';
    });
    try {
      final res = await UpdateService.instance.installDownloadedApk(path);
      if (!mounted) return;
      if (res.status == 'needs_permission') {
        setState(() {
          _staging = false;
          _needsInstallPermission = true;
          _autoResumePending = true;
          _statusMessage = 'Enable "Allow from this source", then return here.';
        });
        showToast(context, 'Allow "Install unknown apps" for PerformaCOS, then return.');
      } else {
        setState(() {
          _staging = false;
          _needsInstallPermission = false;
          _autoResumePending = false;
          _statusMessage = 'Preparing Android installer prompt...';
        });
      }
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _staging = false;
        _statusMessage = e.toString();
      });
      showToast(context, e.toString(), error: true);
    }
  }

  Future<void> _startUpdate() async {
    final info = widget.updateInfo;
    if (info == null || _downloading || _staging) return;

    if (_cachedApkPath != null) {
      await _installPath(_cachedApkPath!);
      return;
    }

    setState(() {
      _downloading = true;
      _progress = 0.0;
      _needsInstallPermission = false;
      _statusMessage = null;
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
        _autoResumePending = res.status == 'needs_permission';
        _statusMessage = res.status == 'needs_permission'
            ? 'Enable "Allow from this source", then return here.'
            : 'Preparing Android installer prompt...';
      });
      if (res.status == 'needs_permission') {
        showToast(context, 'Enable "Allow from this source", then return to continue.');
      }
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _downloading = false;
        _statusMessage = 'Update download failed: $e';
      });
      showToast(context, 'Update download failed: $e', error: true);
    }
  }

  Future<void> _openInBrowser() async {
    final url = widget.updateInfo?.apkUrl ?? '';
    if (url.isEmpty) return;
    final uri = Uri.tryParse(url);
    if (uri != null) {
      await launchUrl(uri, mode: LaunchMode.externalApplication);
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
          ] else if (_staging) ...[
            const SizedBox(height: 12),
            ClipRRect(
              borderRadius: BorderRadius.circular(999),
              child: const LinearProgressIndicator(
                minHeight: 7,
                backgroundColor: Color(0xFFDBEAFE),
                color: Color(0xFF1D4ED8),
              ),
            ),
            const SizedBox(height: 6),
            Text(
              _statusMessage ?? 'Staging update package...',
              style: const TextStyle(fontSize: 11.5, fontWeight: FontWeight.w700, color: Color(0xFF1E40AF)),
            ),
          ] else ...[
            if (_statusMessage != null) ...[
              const SizedBox(height: 8),
              Text(
                _statusMessage!,
                style: const TextStyle(fontSize: 11.5, fontWeight: FontWeight.w600, color: Color(0xFF1E40AF)),
              ),
            ],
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
                    ? 'Grant Permission & Install Update'
                    : _cachedApkPath != null
                        ? 'Install Downloaded Update'
                        : 'Download & Update Now',
              ),
            ),
            TextButton(
              onPressed: _openInBrowser,
              style: TextButton.styleFrom(
                visualDensity: VisualDensity.compact,
                foregroundColor: const Color(0xFF1D4ED8),
              ),
              child: const Text('Or download APK via browser', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600)),
            ),
          ],
        ],
      ),
    );
  }
}
