import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';

import '../services/after_hours_service.dart';
import '../services/api.dart';
import '../services/presence_service.dart';
import '../state/app_state.dart';
import '../theme.dart';
import '../utils/location.dart';
import 'common.dart';

/// Modal shown when employee taps the 5:15 PM Overtime push or Weekend/Holiday campus entry alert
/// (or opens the app with an unanswered prompt).
Future<bool> showAfterHoursPromptDialog(
  BuildContext context, {
  required AfterHoursPromptData prompt,
}) async {
  final res = await showDialog<bool>(
    context: context,
    barrierDismissible: false,
    builder: (ctx) => _AfterHoursDialog(prompt: prompt),
  );
  return res == true;
}

class _AfterHoursDialog extends StatefulWidget {
  const _AfterHoursDialog({required this.prompt});
  final AfterHoursPromptData prompt;

  @override
  State<_AfterHoursDialog> createState() => _AfterHoursDialogState();
}

class _AfterHoursDialogState extends State<_AfterHoursDialog> {
  bool get _isWeekend => widget.prompt.type == 'weekend_holiday';

  /// Step 'choose' -> initial choice ('Intentional vs Accidental' on Weekend, 'Overtime vs Finishing' on Weekday)
  /// Step 'evidence' -> collect activity reason + photo proof
  String _step = 'choose';
  final _reasonCtrl = TextEditingController();
  Uint8List? _photoBytes;
  String? _photoName;
  bool _submitting = false;
  String? _error;

  @override
  void dispose() {
    _reasonCtrl.dispose();
    super.dispose();
  }

  Future<void> _pickPhoto(ImageSource src) async {
    try {
      final file = await ImagePicker().pickImage(
        source: src,
        maxWidth: 1600,
        maxHeight: 1600,
        imageQuality: 85,
      );
      if (file == null) return;
      final bytes = await file.readAsBytes();
      if (!mounted) return;
      setState(() {
        _photoBytes = bytes;
        _photoName = file.name.isNotEmpty ? file.name : 'after_hours_evidence.jpg';
        _error = null;
      });
    } catch (e) {
      if (mounted) setState(() => _error = 'Unable to attach photo: $e');
    }
  }

  Future<(double, double, double)> _resolveCoords() async {
    try {
      final fix = await getCurrentLocation().timeout(const Duration(seconds: 7));
      return (fix.latitude, fix.longitude, fix.accuracy ?? 25.0);
    } catch (_) {
      return (
        widget.prompt.latitude ?? 11.010466,
        widget.prompt.longitude ?? 124.605469,
        widget.prompt.accuracy ?? 25.0,
      );
    }
  }

  Future<void> _handleDismissAccidental() async {
    setState(() => _submitting = true);
    try {
      await AfterHoursService.instance.markAnsweredToday(widget.prompt.dateIso);
      await PresenceService.instance.recordWeekendDismissedToday(widget.prompt.dateIso);
      if (!mounted) return;
      Navigator.of(context).pop(false);
      showToast(context, 'Dismissed — no weekend/holiday attendance was recorded.');
    } finally {
      if (mounted) setState(() => _submitting = false);
    }
  }

  Future<void> _handleFinishingShift() async {
    setState(() {
      _submitting = true;
      _error = null;
    });
    try {
      final (lat, lng, acc) = await _resolveCoords();
      await Api.instance.afterHoursLog({
        'mode': 'FINISHING_SHIFT',
        'latitude': lat,
        'longitude': lng,
        'accuracy': acc,
      });
      await AfterHoursService.instance.markAnsweredToday(widget.prompt.dateIso);
      if (!mounted) return;
      AppScope.read(context).invalidateCache('emp_att_today_');
      Navigator.of(context).pop(true);
      showToast(context, 'Noted! Tracking will turn off as soon as you exit EVSU or by 5:30 PM.');
    } catch (e) {
      if (mounted) setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _submitting = false);
    }
  }

  Future<void> _submitEvidence() async {
    final reason = _reasonCtrl.text.trim();
    if (reason.isEmpty) {
      setState(() => _error = 'Please describe what you are working on.');
      return;
    }
    if (_photoBytes == null) {
      setState(() => _error = 'Please attach a photo as verification evidence.');
      return;
    }

    setState(() {
      _submitting = true;
      _error = null;
    });
    try {
      final up = await Api.instance.uploadDarPhoto(_photoBytes!, _photoName ?? 'evidence.jpg');
      final url = (up is Map ? up['url'] : null)?.toString() ?? '';
      if (url.isEmpty) throw ApiException('Photo upload did not return a URL.');

      final (lat, lng, acc) = await _resolveCoords();
      final mode = _isWeekend ? 'WEEKEND_HOLIDAY' : 'OVERTIME';
      await Api.instance.afterHoursLog({
        'mode': mode,
        'reason': reason,
        'evidence_photo_url': url,
        'latitude': lat,
        'longitude': lng,
        'accuracy': acc,
        if (_isWeekend && widget.prompt.detectedAtIso.isNotEmpty) 'detected_at_iso': widget.prompt.detectedAtIso,
      });

      await AfterHoursService.instance.markAnsweredToday(widget.prompt.dateIso);
      await PresenceService.instance.activateOvertimeTrackingToday(widget.prompt.dateIso);

      if (!mounted) return;
      final state = AppScope.read(context);
      state.invalidateCache('emp_att_today_');
      state.invalidateCache('emp_dtr_');
      Navigator.of(context).pop(true);
      showToast(
        context,
        _isWeekend
            ? 'Weekend/Holiday duty & evidence logged. Tracking will stop automatically when you leave campus.'
            : 'Overtime reason & photo logged. Tracking stays active until you leave campus.',
      );
    } catch (e) {
      if (mounted) setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _submitting = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Dialog(
      backgroundColor: Colors.white,
      insetPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 24),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 460),
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(20),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Container(
                    width: 42,
                    height: 42,
                    decoration: BoxDecoration(
                      color: const Color(0xFFFEF3C7),
                      borderRadius: BorderRadius.circular(10),
                    ),
                    child: const Icon(Icons.location_history_outlined, color: Color(0xFFB45309), size: 22),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          _step == 'choose'
                              ? (_isWeekend ? 'Weekend / Holiday Campus Check' : 'Still at EVSU Past 5:00 PM')
                              : (_isWeekend ? 'Log Weekend / Holiday Duty' : 'Log Overtime Details & Photo'),
                          style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w800, color: AppColors.ink900),
                        ),
                        const SizedBox(height: 3),
                        Text(
                          _step == 'choose'
                              ? (_isWeekend
                                  ? 'Location detected near ${widget.prompt.siteName}. Did you enter EVSU campus intentionally?'
                                  : 'You are still detected inside ${widget.prompt.siteName}. Are you working Overtime or just finishing your shift?')
                              : 'Provide what you are doing and attach a photo for supervisor verification.',
                          style: const TextStyle(fontSize: 12.5, color: AppColors.ink700, height: 1.4),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 14),
              if (_error != null) FlashBanner(_error!),
              if (_step == 'choose') ...[
                if (_isWeekend) ...[
                  ElevatedButton.icon(
                    onPressed: _submitting ? null : () => setState(() => _step = 'evidence'),
                    icon: const Icon(Icons.check_circle_outline, size: 18),
                    label: const Text("Yes, I'm here on duty"),
                  ),
                  const SizedBox(height: 10),
                  OutlinedButton.icon(
                    onPressed: _submitting ? null : _handleDismissAccidental,
                    icon: const Icon(Icons.close, size: 18),
                    label: const Text('No, accidental / passing by'),
                  ),
                ] else ...[
                  ElevatedButton.icon(
                    onPressed: _submitting ? null : () => setState(() => _step = 'evidence'),
                    icon: const Icon(Icons.work_history_outlined, size: 18),
                    label: const Text('Working Overtime (Add Reason & Photo)'),
                  ),
                  const SizedBox(height: 10),
                  OutlinedButton.icon(
                    onPressed: _submitting ? null : _handleFinishingShift,
                    icon: const Icon(Icons.directions_walk_outlined, size: 18),
                    label: const Text('Just finishing my shift'),
                  ),
                ],
              ] else ...[
                const FieldLabel('What are you doing on campus?', required: true),
                TextField(
                  controller: _reasonCtrl,
                  maxLines: 3,
                  textCapitalization: TextCapitalization.sentences,
                  decoration: const InputDecoration(
                    hintText: 'e.g. Preparing laboratory workstations / encoding reports...',
                  ),
                ),
                const SizedBox(height: 14),
                const FieldLabel('Photo Evidence', required: true),
                if (_photoBytes != null) ...[
                  ClipRRect(
                    borderRadius: BorderRadius.circular(10),
                    child: Image.memory(_photoBytes!, height: 170, width: double.infinity, fit: BoxFit.cover),
                  ),
                  const SizedBox(height: 8),
                ],
                Row(
                  children: [
                    Expanded(
                      child: OutlinedButton.icon(
                        onPressed: _submitting ? null : () => _pickPhoto(ImageSource.camera),
                        icon: const Icon(Icons.photo_camera_outlined, size: 17),
                        label: const Text('Camera'),
                      ),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: OutlinedButton.icon(
                        onPressed: _submitting ? null : () => _pickPhoto(ImageSource.gallery),
                        icon: const Icon(Icons.photo_library_outlined, size: 17),
                        label: const Text('Gallery'),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 16),
                ElevatedButton(
                  onPressed: _submitting ? null : _submitEvidence,
                  child: Text(_submitting ? 'Uploading & Saving...' : 'Submit Reason & Evidence'),
                ),
                TextButton(
                  onPressed: _submitting ? null : () => setState(() => _step = 'choose'),
                  child: const Text('Back'),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}
