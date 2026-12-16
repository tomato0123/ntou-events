# US-12 軟體設計文件修訂稿

貼入 SDD §2 外部介面、§3 流程、§4.8 UI-08 及既有的架構、資料、設計決策章。正式 SDD 未收錄在 repo，其他章節沿用正式文件原編號。版次建議「US-12 新增預填連結與公開 ICS 設計，更新操作、錯誤和資料責任」。

| 章節 | 修訂前 | 修訂後 |
| --- | --- | --- |
| 架構 | Google 整合規劃 | 瀏覽器開啟預填頁，Google 定期讀取 Express 公開來源 |
| §2 | 未完整列出日曆端點 | 公開 ICS、Template URL、本人報名欄位增補 |
| §3 | 日曆同步流程 | 分列單次加入、來源訂閱及錯誤處理 |
| §4.8 | 同步狀態 | 可驗證的連結、複製、來源檢查及重試 |
| 資料 | 未定義日曆儲存責任 | 沿用活動／報名資料，無新增結構 |

## 架構增補

在原系統情境或 Container 圖補上下列方向，保留 Email、Google Maps 和其他服務。

~~~mermaid
flowchart LR
  U[瀏覽者或正式報名者] --> B[活動系統瀏覽器介面]
  B -->|公開詳情或本人報名查詢| E[Express]
  E -->|讀取活動與報名| D[(PostgreSQL)]
  B -->|使用者開啟預填頁| G[Google Calendar]
  G -->|定期讀取公開 ICS| E
~~~

## §2 外部介面及 API 設計

- **公開來源**：GET /api/calendar.ics，無必要參數、無 JWT。成功 HTTP 200，text/calendar; charset=utf-8，Cache-Control: no-cache。錯誤 HTTP 500 或資料庫不可用的 503，Cache-Control: no-store，JSON error 欄位為「取得公開行事曆失敗」。伺服器記錄原因，對外不含 SQL、憑證或堆疊。
- **ICS 資料**：既有公開活動查詢只取已公開紀錄，序列化再排除無效識別碼、空白名稱及無效時間。VEVENT 只含 UID、DTSTAMP、DTSTART、DTEND、SUMMARY、LOCATION、DESCRIPTION。UID 採 event-{id}@tomato0123.ntou-events，同一部署內修改名稱、時間或地點仍沿用 UID，取消公開後下一份快照移除該事件。
- **格式**：日期帶時區並轉 UTC 至秒，結束秒須晚於開始。使用 UTF-8、CRLF、RFC 5545 文字跳脫及每行 75 bytes 折行。零筆事件時提供 UTC 的 VTIMEZONE 元件。DTSTAMP 採回應快照時間。既有資料無最後修訂時間，因此未填 LAST-MODIFIED 或 SEQUENCE。這與 RFC 5545 對無 METHOD 時 DTSTAMP 的修訂語意存在差異，Google 訂閱的重新整理需於部署驗證。
- **預填連結**：瀏覽器導向 https://calendar.google.com/calendar/r/eventedit ，固定 action=TEMPLATE，使用 URLSearchParams 編碼 text、dates、location、details、stz 和 etz。dates 為 UTC，時區為 Asia/Taipei。Google 不回傳儲存結果。
- **本人報名**：沿用有登入驗證的 GET /api/users/me/registrations，增加 event.is_published。只對公開且 registered 的本人紀錄回傳 event.description，維持其他欄位及認證。
- **部署**：Google 訂閱需公開 HTTPS 網址。本機的來源檢查只驗證瀏覽器讀取 HTTP 回應狀態、行事曆 MIME 與文件外層，不驗證 Google 帳號或訂閱。

## §3 流程設計

~~~mermaid
flowchart TD
  A[讀取公開詳情或本人報名] --> B{符合公開與入口資格}
  B -->|是| C{活動資料與時間有效}
  B -->|否| H[隱藏日曆入口]
  C -->|是| D[組出預填連結]
  D --> E[使用者至 Google 確認並儲存]
  C -->|否或組裝失敗| F[顯示提示及重新載入]
~~~

~~~mermaid
flowchart TD
  A[開啟首頁訂閱視窗] --> B[依部署來源建立 ICS 網址]
  B --> C{複製網址}
  C -->|成功| D[回報已複製]
  C -->|失敗| E[選取網址供手動複製]
  D --> F[使用者在 Google 貼上網址]
  E --> F
  F --> G[Google 定期 GET 公開來源]
  G --> H[查詢公開活動並回傳 ICS 快照]
  B --> I{使用者要求檢查來源}
  I -->|可讀取| J[回報來源可用]
  I -->|失敗、逾時或格式錯誤| K[提示失敗並允許重新檢查]
~~~

## §4.8 UI-08 與關聯介面

- UI-01 顯示唯讀訂閱網址、使用說明、複製和限時來源檢查。操作結果用 role=status 通知，失敗時由使用者手動重試。
- UI-02 公開詳情提供安全的新分頁連結。資料或組裝異常仍保留詳情及既有報名 UI，提供重新載入。
- UI-04 正式報名的公開活動卡片提供同一連結及限制說明。候補、已取消及未公開活動沒有入口，既有我的報名操作獨立。
- UI-08 的結果只描述本系統可驗證的操作，沿用原 Google Maps 設計。

## 資料設計與決策

重用 events 的活動名稱、識別碼、說明、地點、起訖與公開狀態及 registrations 的本人、活動和狀態。沒有新增 Google 帳號、Token、同步結果或日曆事件表。

| 設計議題 | 支援單次加入與持續訂閱，同時避免外部失敗影響核心交易 |
| --- | --- |
| 選項 | Calendar API 與 OAuth、Template URL、公開 ICS、Template URL 與 ICS 並用 |
| 決策與理由 | 採最後一項，支援兩種使用情境，不需管理第三方授權，報名及取消保持獨立 |
| 取捨 | Google 端結果不可驗證，單次副本不更新，訂閱更新頻率由 Google 控制，正式部署需公開網址 |

同步架構圖、資料字典、API 總覽、UI-01／02／04／08 及追溯矩陣。對應 NTOU-US-12、AFR-04、NFR-01／03／04／06／07／10，詳見 [SRD](us-12-srd-revision.md)與 [STD](us-12-std-revision.md)。
