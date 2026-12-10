// 日曆元件（目前實作：開啟 Google 日曆「建立活動」頁面，不需要 API Key 或登入授權）。
// 頁面只依賴下面兩個成員；要改成串接自己的日曆 API，只需修改這個檔案內部（或換掉頁面上的 <script>），
// 只要維持同樣的介面，活動詳情頁（event-detail.js）不用改。
//
//   NtouCalendar.isAvailable()          是否具備可用條件，同步回傳 boolean
//   NtouCalendar.unavailableReason      isAvailable() 為 false 時顯示給使用者的原因
//   NtouCalendar.addEvent(event)        把後端活動物件（title、description、location、organizer、starts_at、ends_at）
//                                       加入日曆；回傳 Promise<{ status: 'opened'|'created'|'failed', message }>，
//                                       頁面會直接顯示 message；也可以直接 throw Error，頁面會顯示錯誤訊息。
(() => {
  'use strict';

  // Google 日曆範本連結使用 UTC 格式：YYYYMMDDTHHmmssZ
  function toGoogleCalendarUtc(isoString) {
    const date = new Date(isoString);
    if (!Number.isFinite(date.getTime())) return null;
    return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  }

  function buildGoogleCalendarUrl(event) {
    const startUtc = toGoogleCalendarUtc(event.starts_at);
    const endUtc = toGoogleCalendarUtc(event.ends_at);
    if (!startUtc || !endUtc) {
      throw new Error('活動起訖時間格式不完整，無法建立日曆行程');
    }

    const url = new URL('https://calendar.google.com/calendar/render');
    url.searchParams.set('action', 'TEMPLATE');
    url.searchParams.set('text', event.title || '海大校園活動');
    url.searchParams.set('dates', `${startUtc}/${endUtc}`);
    if (event.location) {
      url.searchParams.set('location', event.location);
    }

    const detailLines = [];
    if (event.organizer) detailLines.push(`主辦單位：${event.organizer}`);
    if (event.description) detailLines.push(event.description);
    detailLines.push(`活動頁面：${window.location.href}`);
    url.searchParams.set('details', detailLines.join('\n\n'));

    return url.toString();
  }

  async function addEvent(event) {
    const calendarUrl = buildGoogleCalendarUrl(event);
    // 不在 features 帶 noopener：帶了之後瀏覽器一律回傳 null，會被誤判成「被阻擋」。
    const popup = window.open(calendarUrl, '_blank');
    if (!popup) {
      return { status: 'failed', message: '瀏覽器已阻擋新分頁，請允許彈出視窗後再試一次。' };
    }
    popup.opener = null;
    return { status: 'opened', message: '已開啟 Google 日曆新增視窗，請於新分頁確認並儲存行程。' };
  }

  window.NtouCalendar = Object.freeze({
    isAvailable: () => true,
    unavailableReason: '日曆服務暫時無法使用',
    addEvent
  });
})();