/* US-13: independent Google Maps adapter. No database or registration writes. */
(() => {
  'use strict';
  let sdkPromise;
  let authenticationFailed = false;
  const controllers = new Set();
  const failure = '地圖暫時無法載入，請重試；仍可使用活動列表查看詳情。';

  function loadSdk() {
    if (authenticationFailed) return Promise.reject(new Error(failure));
    if (sdkPromise) return sdkPromise;
    sdkPromise = (async () => {
      const response = await fetch(`${window.NtouConfig.apiBase}/maps/config`, {
        signal: AbortSignal.timeout(5000)
      });
      if (!response.ok) throw new Error(failure);
      const { browserKey, mapId } = await response.json();
      if (!browserKey) throw new Error('地圖尚未設定，請聯絡系統管理員；仍可使用活動列表。');
      await new Promise((resolve, reject) => {
        const script = document.createElement('script');
        const timeout = setTimeout(() => finish(new Error(failure)), 15000);
        const finish = error => {
          clearTimeout(timeout);
          script.onerror = null;
          if (error) { script.remove(); reject(error); }
          else resolve();
        };
        window.ntouMapsReady = () => finish();
        window.gm_authFailure = () => {
          authenticationFailed = true;
          for (const controller of controllers) controller.fail(failure);
          finish(new Error(failure));
        };
        const url = new URL('https://maps.googleapis.com/maps/api/js');
        url.search = new URLSearchParams({ key: browserKey, v: 'quarterly',
          loading: 'async', callback: 'ntouMapsReady', language: 'zh-TW', region: 'TW' });
        script.src = url.href;
        script.async = true;
        script.onerror = () => finish(new Error(failure));
        document.head.append(script);
      });
      const [maps, marker, geocoding] = await Promise.all([
        google.maps.importLibrary('maps'), google.maps.importLibrary('marker'),
        google.maps.importLibrary('geocoding')
      ]);
      return { ...maps, ...marker, ...geocoding, mapId: mapId || 'DEMO_MAP_ID' };
    })().catch(error => { sdkPromise = null; throw error; });
    return sdkPromise;
  }

  // Deduplicate equal coordinates too: two different room names may resolve to one building.
  function groupPositions(located) {
    const groups = new Map();
    for (const item of located) {
      const key = `${item.position.lat},${item.position.lng}`;
      if (!groups.has(key)) groups.set(key, { position: item.position, events: [] });
      groups.get(key).events.push(...item.events);
    }
    return [...groups.values()];
  }

  function create({ canvas, status, retry, onSelect, formatTime }) {
    let revision = 0;
    let map, sdk, markers = [], infoWindow;
    let events = [], active = false;
    let previous;
    const controller = {
      fail(message) {
        ++revision;
        clear();
        canvas.hidden = true;
        status.textContent = message;
        retry.hidden = false;
      },
      update(next, { loading = false, failed = false, visible = true } = {}) {
        if (previous && previous.next === next && previous.loading === loading &&
            previous.failed === failed && previous.visible === visible) return;
        previous = { next, loading, failed, visible };
        events = next;
        active = visible;
        ++revision;
        clear();
        retry.hidden = true;
        canvas.hidden = true;
        if (!visible) return;
        if (loading) { status.textContent = '活動載入中…'; return; }
        if (failed) { status.textContent = '無法取得活動，請使用活動列表的重新載入按鈕。'; return; }
        if (!events.length) { status.textContent = '沒有符合條件的活動地點。'; return; }
        void render();
      }
    };
    controllers.add(controller);
    function clear() {
      for (const marker of markers) marker.map = null;
      markers = [];
      infoWindow?.close();
    }
    async function render() {
      const current = ++revision;
      const snapshot = events;
      const stale = () => current !== revision || !active;
      status.textContent = '地圖與活動地點載入中…';
      retry.hidden = true;
      try {
        sdk = await loadSdk();
        if (stale()) return;
        canvas.hidden = false;
        if (!map) {
          map = new sdk.Map(canvas, { center: { lat: 25.1505, lng: 121.7756 },
            zoom: 15, mapId: sdk.mapId, streetViewControl: false, mapTypeControl: false });
          infoWindow = new sdk.InfoWindow();
        }
        const geocoder = new sdk.Geocoder();
        const addresses = new Map();
        for (const event of snapshot) {
          const address = typeof event.location === 'string' ? event.location.trim() : '';
          if (!addresses.has(address)) addresses.set(address, []);
          addresses.get(address).push(event);
        }
        const located = [];
        let missing = 0;
        // Sequential, one request per distinct address per render. No persistent Google data cache.
        for (const [address, items] of addresses) {
          if (stale()) return;
          if (!address) { missing += items.length; continue; }
          try {
            let timer;
            const result = await Promise.race([
              geocoder.geocode({ address, region: 'TW' }),
              new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error('timeout')), 8000);
              })
            ]).finally(() => clearTimeout(timer));
            if (stale()) return;
            const point = result.results?.[0]?.geometry?.location;
            if (!point) { missing += items.length; continue; }
            located.push({ position: { lat: point.lat(), lng: point.lng() }, events: items });
          } catch {
            if (stale()) return;
            missing += items.length;
          }
        }
        if (stale()) return;
        const bounds = new google.maps.LatLngBounds();
        for (const group of groupPositions(located)) {
          const marker = new sdk.AdvancedMarkerElement({ map, position: group.position,
            title: group.events.map(item => item.title).join('、'), gmpClickable: true });
          marker.addListener('click', () => {
            if (group.events.length === 1) { onSelect(group.events[0].id); return; }
            const list = document.createElement('div');
            for (const event of group.events) {
              const button = document.createElement('button');
              button.type = 'button';
              button.className = 'map-event-choice';
              button.textContent = `${event.title}｜${formatTime(event)}｜${event.location}`;
              button.addEventListener('click', () => { infoWindow.close(); onSelect(event.id); });
              list.append(button);
            }
            infoWindow.setContent(list);
            infoWindow.open({ map, anchor: marker });
          });
          markers.push(marker);
          bounds.extend(group.position);
        }
        if (markers.length === 1) { map.setCenter(located[0].position); map.setZoom(16); }
        else if (markers.length > 1) map.fitBounds(bounds, 48);
        canvas.hidden = markers.length === 0;
        const count = snapshot.length - missing;
        status.textContent = `已標示 ${count} 場活動，點選標記查看詳情。` +
          (missing ? ` ${missing} 場地點無法定位，請從活動列表查看文字地點，或重試。` : '');
        retry.hidden = missing === 0;
      } catch (error) {
        if (!stale()) controller.fail(error.message || failure);
      }
    }
    retry.addEventListener('click', () => {
      clear();
      void render();
    });
    return controller;
  }
  window.NtouEventMap = Object.freeze({ create, groupPositions });
})();
