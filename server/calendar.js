const PRODUCT_ID = '-//NTOU Events//Campus Events//ZH-TW';

function escapeText(value) {
  return String(value ?? '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .replace(/\\/g, '\\\\')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/[;,]/g, '\\$&');
}

function formatDate(time) {
  return new Date(time).toISOString().replace(/[-:]|\.\d{3}/g, '');
}

// iCalendar 的每一行最多 75 bytes，續行前的空白也計入，且不能拆開 UTF-8 字元。
function foldLine(line) {
  let result = '';
  let bytes = 0;
  for (const char of line) {
    const size = Buffer.byteLength(char);
    if (bytes + size > 75) {
      result += '\r\n ';
      bytes = 1;
    }
    result += char;
    bytes += size;
  }
  return result;
}

function formatPublicCalendar(events) {
  const stamp = formatDate(Date.now());
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:${PRODUCT_ID}`,
    'X-WR-CALNAME:海大公開活動'
  ];

  for (const event of events) {
    if (event.is_published !== true || !Number.isSafeInteger(event.id) || event.id <= 0) continue;
    const start = Date.parse(event.starts_at);
    const end = Date.parse(event.ends_at);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;

    lines.push(
      'BEGIN:VEVENT',
      `UID:event-${event.id}@tomato0123.ntou-events`,
      `DTSTAMP:${stamp}`,
      `DTSTART:${formatDate(start)}`,
      `DTEND:${formatDate(end)}`,
      `SUMMARY:${escapeText(event.title)}`,
      `LOCATION:${escapeText(event.location)}`,
      `DESCRIPTION:${escapeText(event.description)}`,
      'END:VEVENT'
    );
  }

  lines.push('END:VCALENDAR', '');
  return lines.map(foldLine).join('\r\n');
}

module.exports = { formatPublicCalendar };
