import 'dart:async';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:http/http.dart' as http;

import 'api.dart';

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

class UpdateService {
  UpdateService._();
  static final UpdateService instance = UpdateService._();

  static const MethodChannel _channel = MethodChannel('ph.edu.evsu.performa_cos/updater');

  bool get _isAndroid => !kIsWeb && defaultTargetPlatform == TargetPlatform.android;

  Future<Map<String, dynamic>> getInstalledVersion() async {
    if (!_isAndroid) {
      return {'versionName': '1.1.0', 'buildNumber': 6, 'canInstall': true};
    }
    final info = await _channel.invokeMapMethod<String, dynamic>('getAppVersionInfo');
    return info ?? {'versionName': '1.0.0', 'buildNumber': 1, 'canInstall': true};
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
    required void Function(double progress) onProgress,
  }) async {
    final targetPath = await _channel.invokeMethod<String>('getApkTargetPath');
    if (targetPath == null || targetPath.isEmpty) {
      throw Exception('Unable to resolve cache directory for update.');
    }

    final file = File(targetPath);
    if (await file.exists()) {
      await file.delete();
    }

    final client = http.Client();
    try {
      final req = http.Request('GET', Uri.parse(apkUrl));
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
      final size = await file.length();
      final header = await file.openRead(0, 2).first;
      if (size < 1024 * 1024 || header.length < 2 || header[0] != 0x50 || header[1] != 0x4B) {
        if (await file.exists()) await file.delete();
        throw Exception('Downloaded file is not a valid Android APK package.');
      }
    } finally {
      client.close();
    }

    return installDownloadedApk(targetPath);
  }

  Future<ApkInstallOutcome> installDownloadedApk(String apkPath) async {
    final res = await _channel.invokeMethod<String>('installApk', {'path': apkPath});
    return ApkInstallOutcome(
      status: res ?? 'launched',
      apkPath: apkPath,
    );
  }
}
