import 'dart:async';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';

import 'api.dart';
import 'presence_service.dart';

bool isUpdateAvailable({required int installedBuild, required int latestBuild}) =>
    latestBuild > installedBuild;

class AppUpdateInfo {
  const AppUpdateInfo({
    required this.installedVersion,
    required this.installedBuild,
    required this.latestVersion,
    required this.latestBuild,
    required this.apkUrl,
    required this.releaseNotes,
  });

  final String installedVersion;
  final int installedBuild;
  final String latestVersion;
  final int latestBuild;
  final String apkUrl;
  final String releaseNotes;

  bool get hasUpdate => isUpdateAvailable(installedBuild: installedBuild, latestBuild: latestBuild);
}

class ApkInstallOutcome {
  const ApkInstallOutcome({required this.status, required this.apkPath});
  final String status; // 'launched' | 'needs_permission'
  final String apkPath;
}

class ApkInstallEvent {
  const ApkInstallEvent({required this.status, this.message = ''});
  final String status; // 'pending_user_action' | 'installed' | 'aborted' | 'failed'
  final String message;
}

class UpdateService {
  UpdateService._() {
    if (_isAndroid) {
      _channel.setMethodCallHandler((call) async {
        if (call.method == 'onInstallStatus') {
          final args = Map<String, dynamic>.from(call.arguments as Map? ?? const {});
          _installStatusController.add(ApkInstallEvent(
            status: (args['status'] ?? '').toString(),
            message: (args['message'] ?? '').toString(),
          ));
        }
      });
    }
  }
  static final UpdateService instance = UpdateService._();

  static const MethodChannel _channel = MethodChannel('ph.edu.evsu.performa_cos/updater');
  final StreamController<ApkInstallEvent> _installStatusController =
      StreamController<ApkInstallEvent>.broadcast();

  Stream<ApkInstallEvent> get onInstallStatus => _installStatusController.stream;

  bool get _isAndroid => !kIsWeb && defaultTargetPlatform == TargetPlatform.android;

  Future<Map<String, dynamic>> getInstalledVersion() async {
    if (!_isAndroid) {
      return {'versionName': '1.3.1', 'buildNumber': 15, 'canInstall': true};
    }
    final info = await _channel.invokeMapMethod<String, dynamic>('getAppVersionInfo');
    final resolved = info ?? {'versionName': '1.0.0', 'buildNumber': 1, 'canInstall': true};
    final build = (resolved['buildNumber'] as num?)?.toInt() ?? 0;
    if (build > 0) {
      try {
        final prefs = await SharedPreferences.getInstance();
        await prefs.setInt(kInstalledBuildPrefKey, build);
      } catch (_) {}
    }
    return resolved;
  }

  Future<bool> _isValidApkFile(File file) async {
    if (!await file.exists()) return false;
    final size = await file.length();
    if (size < 1024 * 1024) return false;
    final header = await file.openRead(0, 2).first;
    return header.length >= 2 && header[0] == 0x50 && header[1] == 0x4B;
  }

  /// Returns an already-downloaded valid APK path ONLY if its packageName and build code match [expectedBuild].
  Future<String?> getExistingValidApkPath({required int expectedBuild}) async {
    if (!_isAndroid || expectedBuild <= 0) return null;
    try {
      final path = await _channel.invokeMethod<String>(
        'getValidCachedApkPath',
        {'expectedBuild': expectedBuild},
      );
      if (path == null || path.isEmpty) return null;
      final file = File(path);
      return await _isValidApkFile(file) ? path : null;
    } catch (_) {
      return null;
    }
  }

  Future<AppUpdateInfo?> checkForUpdate() async {
    if (!_isAndroid) return null;
    try {
      final results = await Future.wait<Map<String, dynamic>>([
        getInstalledVersion(),
        Api.instance.mobileVersion().timeout(const Duration(seconds: 12)),
      ]);
      final local = results[0];
      final remote = results[1];
      final installedBuild = (local['buildNumber'] as num?)?.toInt() ?? 1;
      final installedVersion = (local['versionName'] ?? '1.0.0').toString();
      final latestBuild = (remote['latest_build'] as num?)?.toInt() ?? installedBuild;
      final latestVersion = (remote['latest_version'] ?? installedVersion).toString();
      final apkUrl = (remote['apk_url'] ?? '').toString().trim();
      final notes = (remote['release_notes'] ?? '').toString();

      if (!isUpdateAvailable(installedBuild: installedBuild, latestBuild: latestBuild) || apkUrl.isEmpty) {
        return null;
      }

      return AppUpdateInfo(
        installedVersion: installedVersion,
        installedBuild: installedBuild,
        latestVersion: latestVersion,
        latestBuild: latestBuild,
        apkUrl: apkUrl,
        releaseNotes: notes,
      );
    } catch (_) {
      return null;
    }
  }

  Future<ApkInstallOutcome> downloadAndInstallUpdate(
    String apkUrl, {
    required int expectedBuild,
    required void Function(double progress) onProgress,
  }) async {
    final targetPath = await _channel.invokeMethod<String>(
      'getApkTargetPath',
      {'expectedBuild': expectedBuild},
    );
    if (targetPath == null || targetPath.isEmpty) {
      throw Exception('Unable to resolve cache directory for update.');
    }

    final file = File(targetPath);
    if (await file.exists()) {
      await file.delete();
    }

    // Cache-bust CDN/proxy layers so the exact APK matching expectedBuild is fetched
    final rawUri = Uri.parse(apkUrl);
    final downloadUri = rawUri.replace(
      queryParameters: {...rawUri.queryParameters, 'v': '$expectedBuild'},
    );

    final client = http.Client();
    try {
      final req = http.Request('GET', downloadUri);
      final streamed = await client.send(req).timeout(const Duration(seconds: 45));
      if (streamed.statusCode < 200 || streamed.statusCode >= 300) {
        throw Exception('Server returned HTTP ${streamed.statusCode} while downloading update.');
      }

      final total = streamed.contentLength ?? 0;
      var received = 0;
      final sink = file.openWrite();
      try {
        await for (final chunk in streamed.stream) {
          sink.add(chunk);
          received += chunk.length;
          if (total > 0) {
            onProgress((received / total).clamp(0.0, 1.0));
          }
        }
        await sink.flush();
      } finally {
        await sink.close();
      }

      // Verify genuine APK ZIP signature ('PK') & reasonable size (> 1 MB)
      if (!await _isValidApkFile(file)) {
        if (await file.exists()) await file.delete();
        throw Exception('Downloaded file is not a valid Android APK package.');
      }

      // Verify the downloaded APK archive actually contains expectedBuild
      final matchesBuild = await _channel.invokeMethod<bool>(
        'validateApkBuild',
        {'path': targetPath, 'expectedBuild': expectedBuild},
      );
      if (matchesBuild != true) {
        if (await file.exists()) await file.delete();
        throw Exception(
          'Downloaded APK did not match Build $expectedBuild yet. Please wait a minute for deployment and retry.',
        );
      }
    } finally {
      client.close();
    }

    return installDownloadedApk(targetPath);
  }

  Future<ApkInstallOutcome> installDownloadedApk(String apkPath) async {
    final local = await getInstalledVersion();
    if (local['canInstall'] == true) {
      // Stop sticky location foreground service before committing PackageInstaller session so OS replacement never locks
      await PresenceService.instance.pauseForUpdate();
    }
    final res = await _channel.invokeMethod<String>('installApk', {'path': apkPath});
    return ApkInstallOutcome(
      status: res ?? 'launched',
      apkPath: apkPath,
    );
  }
}
