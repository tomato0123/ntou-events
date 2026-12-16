# PR #20 審查報告

本次依方案 B 修訂 US-12。公開活動可單次加入，正式報名者可由「我的報名」加入，首頁提供公開 ICS 網址、複製、來源檢查和重試。Google Calendar 端的儲存、訂閱及擷取時間由 Google 與使用者決定。

## 本次變更檔案

| 檔案 | 修改原因 |
| --- | --- |
| calendar-link.js | 共用預填網址、帶時區的時間檢查、文字編碼及操作說明 |
| event-detail.html、event-detail.js | 詳情載入共用程式、顯示連結與異常提示，提供重新載入 |
| my-activities.html、my-activities.js | 由本人正式報名且公開的卡片加入日曆，保留取消、候補及出席顯示 |
| my-activities.css | 日曆操作與取消區分行，沿用既有卡片視覺 |
| app.js | 訂閱視窗複製、手動替代、限時 GET 檢查與重試 |
| styles.css、.gitattributes | 操作換行與長網址欄位樣式。保留樣式表既有 CRLF，差異檢查仍會檢查多餘空白 |
| server/registration-service.js | 本人報名增加公開旗標，僅公開且正式報名時提供活動說明 |
| server/calendar.js、server/index.js | 拒絕無效 ID 與日期，空來源零事件，錯誤回應不揭露細節，提供共用腳本 |
| server/tests/calendar-ui.test.js | 測試預填、首頁操作與我的報名前端，涵蓋失敗後手動重試及取消 |
| server/tests/calendar.test.js | 測試 ICS 格式、錯誤隔離、資料範圍與本人 API |
| server/tests/event-detail.test.js | 測試詳情頁時間異常及模組失敗仍可候補 |
| server/tests/capacity-waitlist.test.js | 精確核對遞補後報名回應新增欄位，保留原斷言 |
| server/package.json | 加入 test:us12，同一批測試也納入完整測試 |
| README.md、server/README.md | 補入使用、環境差異、API 及測試說明 |
| docs/api-spec-manager-id-proposed.md | 記錄公開 ICS 契約及本人報名回應 |
| docs/us-12.md | 彙整開發、測試與外部規格連結 |
| docs/us-12-srd-revision.md | 原需求對照及可貼回正式 SRD 的替換內容 |
| docs/us-12-sdd-revision.md | 原設計對照、介面、資料、決策與流程 |
| docs/us-12-std-revision.md | 26 項案例、實際結果、待驗證項目及追溯矩陣 |
| docs/us-12-review.md | 本次檔案、測試、限制與 PR 說明 |

## 驗證與合併判斷

- 完整本機測試為 61 項活動驗收及 84 項 Node 測試，共 145 項通過。單獨執行 US-07／08／11／12 分別通過 61／18／17／17 項。專項與完整測試重疊，未重複計入總數。
- 本機 SQL 行為使用注入的測試資料，US-05 的獨立腳本會寫入 PostgreSQL，缺少可供寫入的獨立測試資料庫，該腳本為 Not Run。Google 帳號實際儲存、公開 HTTPS 環境的訂閱及刷新、手機實機及輔助技術操作亦待驗證。
- 本次無資料庫結構、環境變數或第三方套件調整。原報名、取消、候補、登入、權限與出席功能通過現有回歸。沒有另外驗證現行系統的外部郵件服務與原效能門檻。
- 現有 schema 沒有活動修改時間，詳見 [DTSTAMP 與 Google 擷取限制](us-12-sdd-revision.md#2-外部介面及-api-設計)。正式 SRD／SDD／STD 請由維護者將本 repo 的修訂稿貼回 HackMD。
- 本次分支以 main 的 eb0182d 驗證模擬合併。可進入審查。若團隊要求 Google 正式訂閱為發佈驗收條件，請完成 TC-US12-23、25、26 的人工驗收後再批准合併。

建議 commit 訊息為 `feat(US-12): 完善 Google Calendar 入口、訂閱檢查與驗收文件`。

## 可貼至 GitHub 的 PR Description

> ### US-12 Google Calendar
>
> - 公開詳情及「我的報名」的正式報名公開活動提供預填連結，由使用者在 Google 確認及儲存。
> - 首頁可複製公開 ICS 網址、檢查來源及手動重試。來源只輸出公開活動，更新後保留 UID。
> - 新增 SRD、SDD、STD 修訂稿、API 契約、案例及追溯矩陣。
>
> ### 驗證
>
> - 完整測試 145 項通過，US-12 專項 17 項通過。與 main 的 eb0182d 模擬合併無衝突。
> - 不需資料庫遷移、新套件或環境變數。Google 測試帳號儲存、正式 HTTPS 訂閱、手機實機與獨立 PostgreSQL 的 US-05 尚待驗證。
