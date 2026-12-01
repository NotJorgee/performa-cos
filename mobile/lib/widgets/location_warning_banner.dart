import 'package:flutter/material.dart';
import 'package:geolocator/geolocator.dart';

import '../services/presence_service.dart';
import '../theme.dart';

/// Shared warning banner displayed when the device's GPS / Location toggle is turned off.
class LocationWarningBanner extends StatelessWidget {
  const LocationWarningBanner({super.key, required this.perms});

  final PresencePermissionStatus? perms;

  @override
  Widget build(BuildContext context) {
    if (perms == null || perms!.locationEnabled) {
      return const SizedBox.shrink();
    }

    return Container(
      margin: const EdgeInsets.only(bottom: 14),
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: const Color(0xFFFEF2F2),
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: const Color(0xFFFECACA), width: 1.5),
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
                  color: const Color(0xFFFEE2E2),
                  borderRadius: BorderRadius.circular(10),
                ),
                child: const Icon(Icons.location_off_outlined, color: AppColors.red600, size: 21),
              ),
              const SizedBox(width: 12),
              const Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      'Your Device Location Is Off',
                      style: TextStyle(fontWeight: FontWeight.w800, fontSize: 14, color: Color(0xFF991B1B)),
                    ),
                    SizedBox(height: 3),
                    Text(
                      'Turn on Location (GPS) so PerformaCOS can verify your campus presence automatically during work hours.',
                      style: TextStyle(fontSize: 12.5, color: Color(0xFFB91C1C), height: 1.4),
                    ),
                  ],
                ),
              ),
            ],
          ),
          const SizedBox(height: 10),
          ElevatedButton.icon(
            onPressed: () => Geolocator.openLocationSettings(),
            style: ElevatedButton.styleFrom(
              backgroundColor: AppColors.red600,
              foregroundColor: Colors.white,
              elevation: 0,
            ),
            icon: const Icon(Icons.settings_outlined, size: 17),
            label: const Text('Open Location Settings'),
          ),
        ],
      ),
    );
  }
}
