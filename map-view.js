// 地圖元件（目前實作：Google Maps JavaScript API）。
// 頁面只依賴下面四個成員；要改用別家地圖或自己的 API Key，只需修改這個檔案內部（或換掉頁面上的 <script>），
// 只要維持同樣的介面，列表頁（app.js）不用改。
//
//   NtouMap.isAvailable()                        是否具備可用條件（例如已設定 API Key），同步回傳 boolean
//   NtouMap.unavailableReason                    isAvailable() 為 false 時顯示給使用者的原因
//   NtouMap.render(container, events, { onSelect })
//                                                在 container 標示 events（後端活動物件陣列）；
//                                                使用者點選標記時呼叫 onSelect(event.id)；失敗請丟出 Error
//   NtouMap.destroy()                            釋放標記與地圖（切換畫面或降級顯示前呼叫）
//
// 座標由 NtouCampus.resolveCoordinate(event, index)（campus-locations.js）提供。
(() => {
  'use strict';

  let scriptPromise = null;
  let map = null;
  let markers = [];

  function loadSdk() {
    if (window.google?.maps?.Map) return Promise.resolve(window.google.maps);
    const apiKey = window.NtouConfig?.googleMapsApiKey;
    if (!apiKey) {
      return Promise.reject(new Error('尚未設定 Google Maps API Key（window.NtouConfig.googleMapsApiKey）'));
    }
    if (scriptPromise) return scriptPromise;

    scriptPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey)}&language=zh-TW`;
      script.async = true;
      script.defer = true;
      script.onload = () => {
        if (window.google?.maps?.Map) resolve(window.google.maps);
        else { scriptPromise = null; reject(new Error('Google Maps 元件初始化失敗')); }
      };
      script.onerror = () => {
        scriptPromise = null;
        reject(new Error('無法載入 Google Maps 腳本，請檢查網路或 API Key 設定'));
      };
      document.head.appendChild(script);
    });
    return scriptPromise;
  }

  function clearMarkers() {
    markers.forEach(marker => marker.setMap(null));
    markers = [];
  }

  function destroy() {
    clearMarkers();
    map = null;
  }

  async function render(container, events, { onSelect } = {}) {
    const maps = await loadSdk();
    // 容器可能在降級顯示時被換掉內容，所以每次都在乾淨的容器上重建地圖。
    destroy();
    container.replaceChildren();
    map = new maps.Map(container, { center: window.NtouCampus.defaultCenter, zoom: 16 });

    const bounds = new maps.LatLngBounds();
    events.forEach((ev, idx) => {
      const coord = window.NtouCampus.resolveCoordinate(ev, idx);
      const position = { lat: coord.lat, lng: coord.lng };
      const marker = new maps.Marker({
        map,
        position,
        title: `${ev.title}（${ev.location || '未提供地點'}）`
      });
      marker.addListener('click', () => onSelect?.(ev.id));
      markers.push(marker);
      bounds.extend(position);
    });

    if (events.length > 1) {
      map.fitBounds(bounds);
    } else if (markers.length) {
      map.setCenter(markers[0].getPosition());
      map.setZoom(17);
    }
  }

  window.NtouMap = Object.freeze({
    isAvailable: () => Boolean(window.NtouConfig?.googleMapsApiKey),
    unavailableReason: '尚未設定 Google Maps API Key（window.NtouConfig.googleMapsApiKey）',
    render,
    destroy
  });
})();