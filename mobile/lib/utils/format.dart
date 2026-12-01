import 'package:intl/intl.dart';

const monthNames = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

String toInitials(String fullName) {
  final clean = fullName.replaceFirst(RegExp(r'^(Dr\.|Engr\.|Prof\.)\s*', caseSensitive: false), '');
  final letters = clean.split(' ').where((p) => p.isNotEmpty).map((p) => p[0]).take(2).join();
  return letters.isEmpty ? 'U' : letters.toUpperCase();
}

/// 'Jorge Mikhael Gubantes' -> 'Jorge Mikhael', 'Dr. Maria Clara Ramos' -> 'Maria Clara'.
String getFullFirstName(String fullName) {
  if (fullName.isEmpty) return '';
  final clean = fullName
      .replaceFirst(RegExp(r'^(Dr\.|Engr\.|Prof\.|Mr\.|Ms\.|Mrs\.)\s+', caseSensitive: false), '')
      .trim();
  final parts = clean.split(RegExp(r'\s+')).where((p) => p.isNotEmpty).toList();
  if (parts.length <= 1) return parts.isEmpty ? fullName : parts.first;

  var lastIdx = parts.length - 1;
  if (RegExp(r'^(Jr\.?|Sr\.?|II|III|IV|V)$', caseSensitive: false).hasMatch(parts[lastIdx]) &&
      parts.length > 2) {
    lastIdx--;
  }
  if (lastIdx > 1 && RegExp(r'^(Del|Dela|De|San|Santa)$', caseSensitive: false).hasMatch(parts[lastIdx - 1])) {
    lastIdx--;
  }
  var firstParts = parts.sublist(0, lastIdx);
  if (firstParts.length > 1 && RegExp(r'^[A-Z]\.?$', caseSensitive: false).hasMatch(firstParts.last)) {
    firstParts = firstParts.sublist(0, firstParts.length - 1);
  }
  final out = firstParts.join(' ');
  return out.isEmpty ? parts.first : out;
}

DateTime? parseIsoDate(String? s) {
  if (s == null || s.isEmpty) return null;
  final m = RegExp(r'^(\d{4})-(\d{2})-(\d{2})').firstMatch(s);
  if (m != null) {
    return DateTime(int.parse(m.group(1)!), int.parse(m.group(2)!), int.parse(m.group(3)!));
  }
  return DateTime.tryParse(s);
}

/// 'YYYY-MM-DD' -> 'January 05, 2026' (matches formatDisplayDate in ContractStatus.jsx).
String formatDisplayDate(String? input) {
  if (input == null || input.isEmpty) return 'Not Specified';
  if (RegExp(r'^[A-Z][a-z]+ \d{1,2}, \d{4}$').hasMatch(input)) return input;
  final d = parseIsoDate(input);
  if (d == null) return input;
  return DateFormat('MMMM dd, yyyy').format(d);
}

int daysRemaining(String? endDate) {
  final end = parseIsoDate(endDate);
  if (end == null) return 0;
  final now = DateTime.now();
  final today = DateTime(now.year, now.month, now.day);
  final diff = end.difference(today).inDays;
  return diff < 0 ? 0 : diff;
}

String isoDate(DateTime d) => DateFormat('yyyy-MM-dd').format(d);

const _titlePrefixTokens = {'engr', 'dr', 'prof', 'assoc', 'asst', 'instr', 'atty', 'arch'};
const _suffixDotTokens = {'jr', 'sr'};
final _romanSuffixRe = RegExp(r'^(?:ii|iii|iv|vi|vii|viii|ix|x)$', caseSensitive: false);
final _letterRe = RegExp(r'[A-Za-zÀ-ÖØ-öø-ÿ]');

String _titleCaseSegment(String segment) {
  var seenAlpha = false;
  final buf = StringBuffer();
  for (final rune in segment.runes) {
    final ch = String.fromCharCode(rune);
    if (_letterRe.hasMatch(ch)) {
      buf.write(seenAlpha ? ch.toLowerCase() : ch.toUpperCase());
      seenAlpha = true;
    } else {
      buf.write(ch);
    }
  }
  return buf.toString();
}

String _normalizeNameToken(String token) {
  final hasDot = token.endsWith('.');
  final core = token.replaceAll(RegExp(r'\.+$'), '');
  final coreLower = core.toLowerCase();
  if (core.isEmpty) return token;

  if (_titlePrefixTokens.contains(coreLower)) {
    return '${coreLower[0].toUpperCase()}${coreLower.substring(1)}${hasDot ? '.' : ''}';
  }
  if (_suffixDotTokens.contains(coreLower)) {
    return '${coreLower[0].toUpperCase()}${coreLower.substring(1)}.';
  }
  if (_romanSuffixRe.hasMatch(coreLower)) {
    return '${coreLower.toUpperCase()}${hasDot ? '.' : ''}';
  }
  if (core.length == 1 && _letterRe.hasMatch(core)) {
    return '${core.toUpperCase()}${hasDot ? '.' : ''}';
  }

  final letters = _letterRe.allMatches(core).map((m) => m.group(0)!).toList();
  final allUpper = letters.isNotEmpty && letters.every((ch) => ch == ch.toUpperCase() && ch != ch.toLowerCase());
  final allLower = letters.isNotEmpty && letters.every((ch) => ch == ch.toLowerCase() && ch != ch.toUpperCase());

  if (allUpper || allLower) {
    final rebuilt = core.replaceAllMapped(RegExp(r"[^-']+"), (m) => _titleCaseSegment(m.group(0)!));
    return '$rebuilt${hasDot ? '.' : ''}';
  }
  return token;
}

/// Normalize ALL-CAPS or all-lowercase person names (e.g. Google Autofill) to Title Case.
String normalizePersonName(String value) {
  final collapsed = value.trim().replaceAll(RegExp(r'\s+'), ' ');
  if (collapsed.isEmpty) return '';
  return collapsed.split(' ').map(_normalizeNameToken).join(' ');
}

/// Normalize a middle initial or middle-name fragment (without trailing dot).
String normalizeMiddleInitial(String value) {
  final cleaned = value.trim().replaceAll(RegExp(r'\s+'), ' ').replaceAll(RegExp(r'\.$'), '');
  if (cleaned.isEmpty) return '';
  if (cleaned.length == 1 && _letterRe.hasMatch(cleaned)) return cleaned.toUpperCase();
  return normalizePersonName(cleaned);
}

({String person, String phone}) splitEmergencyContact(String combined) {
  final raw = combined.trim();
  if (raw.isEmpty) return (person: '', phone: '');
  final sep = RegExp(r'^(.+?)\s*(?:-|\||\/)\s*(\+?[\d\s()-]{6,})$').firstMatch(raw);
  if (sep != null) {
    return (person: sep.group(1)!.trim(), phone: sep.group(2)!.trim());
  }
  final trailing = RegExp(r'^(.*?)\s+(\+?\d[\d\s()-]{6,})$').firstMatch(raw);
  if (trailing != null && trailing.group(1)!.trim().isNotEmpty) {
    return (person: trailing.group(1)!.trim(), phone: trailing.group(2)!.trim());
  }
  if (RegExp(r'^\+?[\d\s()-]{6,}$').hasMatch(raw)) {
    return (person: '', phone: raw);
  }
  return (person: raw, phone: '');
}

String combineEmergencyContact(String person, String phone) {
  final p = person.trim();
  final numStr = phone.trim();
  if (p.isNotEmpty && numStr.isNotEmpty) return '$p - $numStr';
  return p.isNotEmpty ? p : numStr;
}
