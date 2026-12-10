// 海大校園地點資料與座標推估，供地圖元件（map-view.js）與列表頁共用。
(() => {
  'use strict';

  // 海大常見校園地標座標參考（可依實際活動地點持續擴充）
  const LANDMARKS = [
    { keywords: ['電資大樓', '資工', '電機', '302'], lat: 25.150887503635243, lng: 121.78013745759067, label: '電資／工學區域' },
    { keywords: ['行政', '演講廳'], lat: 25.150290900709997, lng: 121.77629768702374, label: '行政大樓' },
    { keywords: ['體育館'], lat: 25.150150204565104, lng: 121.77937523362762, label: '體育區域' },
    { keywords: ['育樂館'], lat: 25.149516513731268, lng: 121.77730993276712, label: '體育區域' },
    { keywords: ['圖書館', '海洋'], lat: 25.150179216103076, lng: 121.77540719366571, label: '圖書館／校區中心' },
    { keywords: ['展示廳'], lat: 25.149773875158377, lng: 121.77578375582799, label: '展示區域' }
  ];
  const DEFAULT_CENTER = { lat: 25.1498, lng: 121.7745 };

  // 回傳 { lat, lng, matched }：活動自帶座標優先，其次以地點文字比對地標，最後用校區中心。
  function resolveCoordinate(event, index = 0) {
    if (typeof event.lat === 'number' && typeof event.lng === 'number') {
      return { lat: event.lat, lng: event.lng, matched: true };
    }
    const loc = String(event.location || '');
    const hit = LANDMARKS.find(item => item.keywords.some(k => loc.includes(k)));
    if (hit) {
      // 同一地標多場活動時做微幅偏移，避免標記完全重疊
      const offset = (index % 5) * 0.00012;
      return { lat: hit.lat + offset, lng: hit.lng + offset, matched: true };
    }
    return {
      lat: DEFAULT_CENTER.lat + ((index % 5) - 2) * 0.0002,
      lng: DEFAULT_CENTER.lng + ((index % 3) - 1) * 0.0002,
      matched: false
    };
  }

  window.NtouCampus = Object.freeze({ landmarks: LANDMARKS, defaultCenter: DEFAULT_CENTER, resolveCoordinate });
})();