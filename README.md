# 海大活動報名系統｜NTOU Events

國立臺灣海洋大學軟體工程課程・第 8 組

[開啟線上系統](https://ntou-events.onrender.com/) · [GitHub 儲存庫](https://github.com/tomato0123/ntou-events) · [自動測試紀錄](https://github.com/tomato0123/ntou-events/actions)

海大師生可搜尋校園活動、報名或候補，並追蹤活動異動與出席紀錄。社團幹部與校內單位可發布活動、管理名單及登記出席。

## 專案文件與成果

| 項目 | 連結 |
| --- | --- |
| 軟體需求文件（SRD） | [操作概念、使用者故事與驗收條件](https://hackmd.io/CnRBfQYtSiGrFRVCkqUV4g) · [PDF v1.7](docs/SRD-v1.7.pdf) |
| 軟體設計文件（SDD） | [系統架構、介面與流程設計](https://hackmd.io/@MvN6OQCHTqSE0n5gr-LC6Q/HJJdS1zCGg) · [PDF v0.7](docs/SDD-v0.7.pdf) |
| 測試文件（TD） | [測試案例、執行結果與缺失追蹤](https://hackmd.io/s/BJCpQGxW7e) · [PDF v0.9](docs/TD-v0.9.pdf) |
| 使用者故事地圖（Miro） | https://miro.com/app/board/uXjVEbIfggY=/ |
| 團隊分工與工作進度（Trello） | https://trello.com/b/CCMQw0YX/%E6%B5%B7%E5%A4%A7%E6%B4%BB%E5%8B%95%E5%A0%B1%E5%90%8D%E7%B3%BB%E7%B5%B1 |
| Demo 成果影片 | [Iteration 1](https://youtu.be/Ghh_zRo1zQ0) · [Iteration 2](https://youtu.be/iOVEjUrLXFs) · [Iteration 3](https://youtu.be/1tm4yE3nsOA) |

## 系統展示情境

依 SRD 第 3 章「操作概念」，以學生參加講座及社團幹部管理活動為例。

1. **訪客搜尋**　以「海洋」為關鍵字，搭配分類篩選，查看講座時間、地點與報名期間。
2. **學生報名與取消**　完成校園信箱驗證後登入，報名講座。在「我的報名」確認結果，並取消另一場尚未開始的活動，查看保留的取消紀錄。
3. **活動管理者發布活動**　建立活動，填寫主辦單位、名額與報名期間。發布後從活動詳情核對主辦單位，再到「活動管理」查看自己負責的活動名單。
4. **學生候補與遞補**　活動額滿時加入候補。正式報名者取消後，查看候補順位與遞補結果。
5. **活動管理者通知與點名**　修改活動地點，核對正式及候補報名者的站內通知，並查看 Email 寄送狀態。活動結束後登記出席，讓學生查詢個人紀錄。
6. **學生加入行事曆**　開啟 Google Calendar 預填頁面並儲存單場活動，或從首頁複製公開 ICS 網址訂閱。
7. **系統管理員管理權限**　授予或撤銷活動管理者權限，確認權限異動後可存取的名單範圍。

## Demo 後的改善項目

| 原有問題或限制 | 改善方式 | 驗證結果與限制 |
| --- | --- | --- |
| 建立活動時指定的主辦單位沒有出現在活動詳情 | [PR #24](https://github.com/tomato0123/ntou-events/pull/24) 在表單、API 與資料庫加入主辦單位欄位，管理權限仍由活動負責人及角色決定 | 12/28 複測 US01-05，建立活動後重新查詢，主辦單位與輸入的 `TestClub` 一致 |
| 原測試未涵蓋多人同時搶最後一個名額或重複取消 | 用獨立 PostgreSQL 補測 20 人併發報名、同帳號重複送出及取消後遞補 | TC-025 確認限額 1 人時只有 1 人正取。對同一筆報名同時取消 20 次，僅 1 次成功，僅第一順位候補遞補 |
| 舊版曾接受未公開活動、已截止活動及未驗證信箱的報名 | 寫入前檢查公開狀態、報名期限與驗證資格 | TD §5.2 記錄整合版分別回傳 404、409、403，三案均未新增報名，複測結案 |
| 使用者需回到網站查看活動異動 | 名稱、時間、地點變更或活動下架時，建立站內通知及 Email 寄送工作 | 已測試通知對象及模擬寄送失敗情境，正式與候補者實際收信仍須分別核對 |
| 本機 SMTP 寄信方式在雲端環境受限 | 新增 Gmail API 與 OAuth 授權，保留 SMTP 及本機 console 模式 | 已實測收到雲端帳號驗證信並完成登入 |
| 本機服務無法直接供外部訪客與 Google 存取 | 網站部署至 Render，資料庫使用 Neon PostgreSQL，提供公開 HTTPS 行事曆來源 | 公開首頁可載入活動，Google 端訂閱更新須另行驗證 |

**範圍調整**　團隊決議取消 US-13（AFR-05，Google Maps 地圖整合）。本次以文字顯示及搜尋活動地點，舊版文件中的地圖模擬測試不列入最終交付成果。

## 開發流程與系統品質提升措施

### 版本控制與持續整合

團隊依使用者故事、介面或部署工作建立分支，透過 [Pull Request](https://github.com/tomato0123/ntou-events/pulls?q=is%3Apr) 比對需求、程式差異與測試結果。提交訊息以 `類型(範圍): 修改摘要` 為原則，例如 `feat(mail): 支援 Gmail API 寄信與 OAuth 授權`。早期格式不完全一致，後期較常以功能編號或模組名稱標示修改範圍。

[GitHub Actions 工作流程](.github/workflows/ci.yml) 在提出或更新 PR 及推送至 main 時執行下列檢查。

1. 使用 Node.js 22 依鎖定檔安裝相依套件，執行活動規則檢查與後端自動測試。
2. 在獨立的 PostgreSQL 16 服務建立資料表，重複套用部分遷移腳本，檢查既有活動及報名資料能否保留。
3. 嘗試寫入重複報名及同時持有正式、候補資格的資料。若資料庫接受這些寫入，CI 即判定失敗。
4. 模擬舊版活動資料表升級，確認新增主辦單位欄位後舊活動仍存在，再次執行遷移也不會覆蓋已填寫的主辦單位。

網站由 Render 執行 Node.js 服務，資料存放於 Neon PostgreSQL。以主辦單位修正為例，團隊先在資料庫套用相容舊資料的遷移，再部署新版服務，最後從公開活動詳情核對欄位。

### 系統品質

| 措施 | 實作與效果 |
| --- | --- |
| 身分驗證與權限 | 後端由 JWT 辨識登入者，檢查目前角色與活動歸屬。撤權後持原 Token 查詢名單的請求會被拒絕。詳見[活動歸屬規則](docs/event-ownership.md) |
| 報名一致性 | 在交易中以 `SELECT ... FOR UPDATE` 鎖定活動列後檢查名額，再以部分唯一索引限制同一人對同一活動只能有一筆有效報名或候補。詳見[名額及候補設計](docs/us-11.md) |
| 通知可靠性 | 先保存通知與待寄工作，交易提交後再寄信。寄送失敗可重試並保留狀態。詳見[通知設計](docs/us-09-notifications.md) |
| 操作追蹤 | 保留權限及出席異動紀錄，便於核對更正前後的狀態。詳見[權限管理](docs/ui-07.md)與[出席紀錄](docs/us-10.md) |

## 測試結果與驗收限制

截至 2026/12/29，[TD v0.9](https://hackmd.io/s/BJCpQGxW7e) 累計 **113 項案例，107 項通過、6 項部分完成、0 項失敗**，通過率為 94.7%。各案例採最近一次執行結果。另在 [d9eee0c](https://github.com/tomato0123/ntou-events/commit/d9eee0c) 執行的 118 項 Node.js 自動測試全部通過，與 TD 案例分開統計。

TD 第 3.21 節新增五項案例。本機 PostgreSQL 與瀏覽器測試確認空白報名紀錄提示、重新整理後的資料保存及取消後重新報名。管理介面以模擬回應驗證通知摘要、手動重寄及出席更正，實際收信另行驗收。

### 單機效能複測

在 Windows 上以 Node.js 24.11.1、PostgreSQL 18.6 建立 1,000 場活動與 10,000 筆背景報名。20 位使用者登入後各執行 5 輪搜尋、報名及取消。首次測試因資料庫連線額滿而中止，以下為測試庫連線上限固定為 100 後，最後一輪的完整結果。

| 操作 | 成功次數 | 第 95 百分位 | 最慢一次 | SRD 每次上限 |
| --- | ---: | ---: | ---: | ---: |
| 搜尋 | 100/100 | 1,619 ms | 1,830 ms | 7,000 ms |
| 報名 | 100/100 | 245 ms | 326 ms | 5,000 ms |
| 取消 | 100/100 | 26 ms | 73 ms | 5,000 ms |

測試後仍有 10,000 筆有效背景報名，測試帳號沒有殘留的有效報名。計時從送出 HTTP 請求開始，到讀完回應為止，未包含瀏覽器顯示結果的時間。

### 仍待完成的六項案例

| TD 案例 | 尚待確認 |
| --- | --- |
| UI04-10 | 已檢查桌面瀏覽器的窄版配置，仍須用實體手機操作「我的報名」與取消確認視窗。 |
| US09-01、US09-02 | 核對正式及候補報名者實際收到的活動異動信件，以及雲端寄送失敗與重試結果。註冊驗證信已另行驗收。 |
| TC-023、TC-024 | 在下載至少 20 Mbps、上傳至少 5 Mbps、往返延遲不超過 100 ms 的網路下記錄實測值，計時至畫面顯示結果並核對資料庫。 |
| TC-026 | 確認歷史版本曾收錄的舊憑證已在各環境停用。 |

## AI 協作方式

團隊使用 AI 協助分析需求、撰寫程式與測試、審查 PR 及整理文件。組員負責決定需求範圍、核對結果與合併變更。

1. **設定規格與限制**　提供使用者故事編號、SRD 驗收條件、SDD、API 與資料表規格，指明可修改範圍。例如取消報名只能操作本人紀錄，且須保留歷史。
2. **產生實作與案例**　請 AI 提出修改方案、受影響檔案與測試案例，涵蓋正常流程、時間邊界、權限不足及失敗處理。
3. **人工審查與執行**　組員比對程式差異與需求，查看 CI 結果，再用不同角色操作網站。寄信功能另以實際收件結果確認。
4. **修正與回歸測試**　若結果不符，提供去除敏感資訊的錯誤訊息、操作步驟、預期與實際結果給 AI 分析。修正後重跑原案例與相關流程，再由組員決定是否合併及更新文件。

**協作實例**　在 [PR #16](https://github.com/tomato0123/ntou-events/pull/16) 審查中，團隊與 AI 比對 AFR-01、NFR-07 和通知實作，決定保留站內通知並補上 Email、重試與失敗紀錄。部署後又發現寄信環境的限制，透過 [PR #22](https://github.com/tomato0123/ntou-events/pull/22) 加入 Gmail API，再用實際驗證信完成登入測試。

## 本機啟動與測試

建議使用 Node.js 22、npm 及 PostgreSQL。以下指令在專案根目錄的 PowerShell 執行。

1. 依下方「第一次建立資料庫」建立本機資料庫及設定檔，填入獨立的 `JWT_SECRET` 與校園信箱網域。請勿提交密碼、金鑰或 OAuth 憑證。
2. 執行 `npm.cmd ci --prefix server` 安裝相依套件。
3. 執行 `npm.cmd start --prefix server`，以瀏覽器開啟 <http://127.0.0.1:8000/>。

測試指令不會自動讀取 `server/.env`。請在另一個 PowerShell 視窗先執行以下指令，為這次測試產生暫用的 JWT 密鑰。測試結束後關閉該視窗即可。

```powershell
$env:JWT_SECRET = node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

| PowerShell 指令 | 檢查範圍 |
| --- | --- |
| `npm.cmd test --prefix server` | 活動規則與後端自動測試 |
| `npm.cmd run test:us11 --prefix server` | 名額、候補、報名與取消 |
| `npm.cmd run test:us09 --prefix server` | 活動異動通知及寄信介面 |
| `npm.cmd run test:us12 --prefix server` | 行事曆來源與介面 |

上述指令不包含單機負載測試。效能測試的資料準備、操作步驟與逐筆紀錄格式見 [TD 第 3.19 節](https://hackmd.io/s/BJCpQGxW7e)。

## 功能與維護說明

### 活動首頁

依 [後端開發說明](./server/README.md) 啟動服務，再用瀏覽器開啟 `http://127.0.0.1:8000/`。

- `index.html`：主頁結構與活動詳情視窗。
- `styles.css`：桌面、平板與手機版樣式。
- `app.js`：活動列表、搜尋、載入更多與詳情互動。列表與詳情由後端 API 取得。

首頁只顯示已公開的活動。可依分類篩選，同時搜尋活動名稱、說明與地點。網址會保留選用條件，可重新整理及分享。詳見 [UI-01 活動分類規格](docs/event-category-spec.md)。

#### US-12 Google Calendar

- **加入單場活動**：在公開活動詳情，或在「我的報名」中已正式報名的公開活動卡片，按「加入 Google Calendar」。確認預填資訊後，在 Google Calendar 按「儲存」。
- **訂閱公開活動**：在首頁按「訂閱 Google Calendar」，複製網址後貼到電腦版 Google Calendar 的「其他日曆 → 透過網址」。複製失敗時可手動選取，來源讀取失敗時可按「重新檢查」。

| 項目 | 單次加入 | ICS 公開訂閱 |
| --- | --- | --- |
| 適用範圍 | 單一公開活動 | 所有公開活動 |
| 操作方式 | 確認活動資訊並儲存 | 貼上網址訂閱 |
| 自動更新 | 否 | 由 Google 定期讀取 |
| OAuth／API Key | 不需要 | 不需要 |
| 本系統確認 Google 操作結果 | 無法確認儲存 | 無法確認訂閱或更新 |
| 公開部署網址 | 不一定需要 | 需要可從網際網路讀取的 HTTPS 網址 |

本機可測試預填網址及讀取 `/api/calendar.ics`。來源檢查只確認目前瀏覽器可讀取，正式訂閱與更新頻率由 Google 決定。行事曆功能不保存使用者的 Google 帳號或 Token。技術與測試資料見 [US-12 開發說明](docs/us-12.md)。

### 後端開發

UI-06 活動名單頁已接上 US-02 帳密登入。具活動管理權限的使用者登入後，可從首頁「活動管理」進入 `manager.html`。console 模式的 Email 驗證連結會顯示在後端主控台。詳見 [帳號功能文件](docs/auth-login.md)與 [UI-06 文件](docs/ui-06.md)。

後端使用 Node.js、Express 與 PostgreSQL。

安裝套件、設定資料庫連線及啟動方式請參考[後端開發說明](./server/README.md)。

US-05 已提供 `GET /api/users/me/registrations`，登入者可查詢自己的報名與取消紀錄。從首頁或活動詳情進入「我的報名」（my-activities.html），可查看候補順位與出席紀錄，並在活動開始前取消報名或候補。

其他帳號與報名功能包括

- US-03：登入者報名活動與查詢自己的報名結果。
- US-04：登入者取消本人的有效報名。
- US-06：系統管理員授予或撤銷活動管理者權限。

### 資料庫

本專案使用 PostgreSQL。

#### 第一次建立資料庫

1. 在 pgAdmin 建立空白資料庫，命名為 `ntou_events`。
2. 對該資料庫開啟 Query Tool。
3. 開啟 `database/schema.sql`，執行全部內容。
4. 將 `server/.env.example` 複製為 `server/.env`，
   填入自己的資料庫連線設定。

`schema.sql` 會建立使用者、活動、報名、Email 驗證和權限異動紀錄所需的資料表及索引。此腳本適用於空白資料庫。既有資料庫請依[切換步驟](./server/README.md#從原型登入切換共用測試環境)備份並套用遷移。

#### 既有資料庫加入主辦單位

部署新版後端前，請先備份資料庫並執行 [add_event_organizer.sql](database/add_event_organizer.sql)。此腳本可重複執行，既有活動的主辦單位預設為 NULL，詳情頁顯示「未提供」。新建資料庫直接使用 `database/schema.sql`。

建立活動時須填寫主辦單位（`organizer`，去除首尾空白後為 1 至 100 字元）。編輯 API 省略此欄位時保留原值。主辦單位僅供顯示，活動管理權限仍依 `manager_id` 與使用者角色判定。

#### 既有資料庫加入活動分類

先備份並停止舊版後端，再執行 `server/db/migrations/001_add_event_category.sql`。遷移後啟動新版後端，原有未分類的活動會先歸為「其他」。新建資料庫直接使用 `database/schema.sql`。

#### 檢查現有結構

`database/inspect_schema.sql` 用來查詢既有資料表的欄位、
限制與索引，不會建立資料表。

下載本專案不會自動建立資料庫，也不會取得其他人的資料。

#### 防止重複有效報名

新資料庫由 `schema.sql` 建立部分唯一索引。既有資料庫請先備份，再執行
`database/add_registrations_one_active.sql`；若已有重複有效報名，腳本會停止且不會刪除資料。

#### 活動異動通知（US-09）

新資料庫由 `schema.sql` 建立 `notifications`（站內通知）與 `notification_emails`（Email 待寄佇列）資料表。
既有資料庫請先備份，再執行 `database/add_notifications.sql`（可重複執行，不修改既有資料）。
已建立過舊版 US-09 資料表的資料庫也要重新執行一次，以支援活動下架通知（`event_unpublished`）與開發模式紀錄（`logged`）。

已公開活動的名稱、時間或地點變更，或活動下架時，系統以站內通知與 Email 通知正式與候補報名者。
Email 預設使用 `MAIL_TRANSPORT=console`，僅在後端主控台輸出。實際寄信可使用 `smtp` 或 `gmail`。雲端部署使用 Gmail API 時，請在服務端設定 `GMAIL_CLIENT_ID`、`GMAIL_CLIENT_SECRET`、`GMAIL_REFRESH_TOKEN` 與寄件者 `MAIL_FROM`。詳見[寄信介面](server/mail-adapter.js)與[後端說明](server/README.md)。
