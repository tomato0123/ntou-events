const PRODUCT_ID = '-//NTOU Events//Campus Events//ZH-TW';
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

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

function parseTime(value) {
  if (typeof value !== 'string' || !TIMESTAMP.test(value)) return NaN;
  const day = value.slice(0, 10);
  const date = new Date(day);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== day) return NaN;
  return Date.parse(value);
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
    if (event?.is_published !== true || !Number.isInteger(event.id) || event.id <= 0 || event.id > 2147483647) continue;
    if (typeof event.title !== 'string' || !event.title.trim()) continue;
    const start = parseTime(event.starts_at);
    const end = parseTime(event.ends_at);
    if (!Number.isFinite(start) || !Number.isFinite(end) || Math.floor(end / 1000) <= Math.floor(start / 1000)) continue;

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

  // RFC 5545 要求至少一個元件。沒有公開活動時只提供 UTC，維持零筆事件。
  if (lines.length === 4) {
    lines.push('BEGIN:VTIMEZONE', 'TZID:Etc/UTC', 'BEGIN:STANDARD',
      'DTSTART:19700101T000000', 'TZOFFSETFROM:+0000', 'TZOFFSETTO:+0000',
      'END:STANDARD', 'END:VTIMEZONE');
  }

  lines.push('END:VCALENDAR', '');
  return lines.map(foldLine).join('\r\n');
}

module.exports = { formatPublicCalendar };
