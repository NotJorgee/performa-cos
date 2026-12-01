import 'package:flutter_test/flutter_test.dart';
import 'package:performa_cos/services/update_service.dart';

void main() {
  test('isUpdateAvailable compares installed vs remote build numbers', () {
    expect(isUpdateAvailable(installedBuild: 5, latestBuild: 6), isTrue);
    expect(isUpdateAvailable(installedBuild: 6, latestBuild: 6), isFalse);
    expect(isUpdateAvailable(installedBuild: 7, latestBuild: 6), isFalse);
  });
}
