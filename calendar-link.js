(() => {
  'use strict';

  const timePattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

  function parseTime(value) {
    if (typeof value !== 'string' || !timePattern.test(value)) return NaN;
    const day = value.slice(0, 10);
    const date = new Date(day);
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== day) return NaN;
    return Date.parse(value);
  }

  function eventRange(event) {
    const start = parseTime(event.starts_at);
    const end = parseTime(event.ends_at);
    if (!Number.isFinite(start) || !Number.isFinite(end) || Math.floor(end / 1000) <= Math.floor(start / 1000)) return null;
    return { start, end };
  }

  function buildUrl(event) {
    if (event.is_published !== true) return null;
    const range = eventRange(event);
    if (!range || typeof event.title !== 'string' || !event.title.trim()) {
      throw new Error('活動資料異常，無法產生日曆連結。');
    }

    const format = time => new Date(time).toISOString().replace(/[-:]|\.\d{3}/g, '');
    const url = new URL('https://calendar.google.com/calendar/r/eventedit');
    url.search = new URLSearchParams({
      action: 'TEMPLATE',
      text: event.title,
      dates: format(range.start) + '/' + format(range.end),
      stz: 'Asia/Taipei',
      etz: 'Asia/Taipei',
      location: event.location ?? '',
      details: event.description ?? ''
    }).toString();
    return url.href;
  }

  const instructions = '將開啟 Google Calendar，請確認活動資訊後按下「儲存」。手動加入的活動不會自動更新，若要持續取得公開活動資訊，請使用首頁的訂閱功能。';

  window.NtouCalendar = Object.freeze({ buildUrl, instructions });
})();
