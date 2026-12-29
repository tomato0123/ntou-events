# 海大活動報名系統後端

使用 Node.js、Express 與 PostgreSQL。

## US-08 活動負責人（2026-11-15）

建立活動會將登入建立者保存為 `events.manager_id`；活動管理者只能查看本人負責活動的名單，admin 可查看全部。
舊活動的負責人先保持 NULL，僅 admin 可查名單，待團隊逐筆指定。
既有資料庫須先執行 `../database/add_events_manager_id.sql`，再啟動更新後的後端。
在本目錄執行 `npm.cmd run test:us08` 可驗證歸屬限制，不會寫入真實資料庫。
活動負責人欄位與遷移請見 [活動負責人規格](../docs/event-ownership.md)。

US-08 名單 API 已改為每次查核資料庫目前角色；回應為 `{event_id,total_count,data}`，支援 `status=registered|cancelled`，活動 ID 嚴格限制為正 INTEGER。
US-08 的自動測試使用 mock 與注入的資料庫連線池。帳密登入與名單頁的串接方式見 [UI-06 文件](../docs/ui-06.md)。
遷移前後可用 `../database/verify_events_manager_id.sql` 唯讀檢查欄位與外鍵。
舊的 `test:us05`／`registrations-check.js` 會寫入現有資料庫，不應在正式資料上執行。

## UI-06 名單頁

啟動本伺服器後開啟 `/manager.html`；頁面使用 `/api/manage/events` 取得後端授權過濾的活動選單，再呼叫既有名單 API。首頁也提供「活動管理」入口。
頁面使用 US-02 帳密登入。執行 `npm.cmd run test:ui06` 驗證後端，或以 `npm.cmd run preview:ui06` 啟動獨立 mock 預覽（8126 埠），再開啟 `/preview` 或 `/__test__/runner` 驗證前端。

## 第一次使用

在終端機進入 server 資料夾，安裝套件：

```powershell
npm.cmd install
```

將 `.env.example` 複製一份，命名為 `.env`，填入自己電腦的資料庫連線設定。

注意：
- `.env` 包含資料庫密碼，不要上傳 GitHub。
- 需要先準備 PostgreSQL 資料庫及資料表（可使用 `database/schema.sql` 建立）。
- 下載專案不會自動建立資料庫，也不會取得其他人的資料庫資料。

## 檢查資料庫連線

```powershell
node --env-file=.env db-check.js
```

## 啟動後端

```powershell
node --env-file=.env index.js
```

開啟 http://127.0.0.1:8000/api/health 檢查是否正常運作。

---

## UI-01：活動分類篩選

首頁使用 `GET /api/categories` 取得分類，並透過 `GET /api/events` 交叉篩選分類及關鍵字。公開列表及詳情只回傳已公開的活動。UI-05 一律從分類清單選擇分類，並以管理端點載入本人可編輯的草稿與已公開活動。完整介面與限制見 [活動分類規格](../docs/event-category-spec.md)。

部署至既有資料庫時，先備份並停止舊版後端，在專案根目錄執行下列命令，再啟動新版後端：

```powershell
psql -X -v ON_ERROR_STOP=1 -f server/db/migrations/001_add_event_category.sql
```

## NTOU-US-07：建立活動

作為活動管理者或系統管理員，能建立並發布活動，以便讓校園使用者查看及報名。

### 核心功能與規範
- **端點**：`POST /api/events`（建立活動）、`GET /api/events`（公開列表查詢）、`GET /api/events/:id`（單一活動詳情）。
- **權限控制**：需在 Header 帶入 JWT Token（`Authorization: Bearer <token>`），且使用者角色必須為 `admin` 或 `event_manager`；一般使用者操作將回傳 `403 Forbidden`。
- **欄位檢核**：
  - 必填欄位包含活動名稱、說明、地點、分類、活動開始與結束時間及報名期間。缺漏時回傳 `400 Bad Request`。
  - 時間邏輯：檢查時間格式是否符合 ISO 8601，且 `ends_at` 必須晚於 `starts_at`。
  - 報名期間為必填。報名截止時間須晚於報名開始時間，且不得晚於活動開始時間。

### 相關檔案
- `event-service.js`：活動欄位驗證、權限判斷與資料庫/儲存操作。
- `auth-middleware.js`：JWT 簽發、驗證與角色權限 Middleware。
- `events-check.js`：本機驗收測試程式（涵蓋服務層與 Express API 整合測試）。

### 執行 US-07 驗收測試

```powershell
node events-check.js
```
或搭配 `.env` 執行：
```powershell
node --env-file=.env events-check.js
```

測試涵蓋以下三項標準測試方法：
1. **建立合法活動**：以管理員/主辦人身分發布，確認訪客能透過公開 API 搜尋與查看。
2. **欄位缺漏與不合理時間設定**：驗證必填項缺漏、結束早於開始、無效格式皆能正確攔截並回傳 400。
3. **一般使用者嘗試建立活動**：驗證非管理者發布活動時操作遭拒絕（403 Forbidden），未帶 Token 則回傳 401。

---

## US-05：查看自己的報名與取消紀錄

US-12 會在本人的紀錄內附上 `event.is_published`，並僅對已公開且狀態為 `registered` 的紀錄附上 `event.description`。既有報名、候補與取消欄位維持原格式。

目前已完成：
- 依使用者編號查詢報名紀錄。
- 回傳相關活動資訊。
- 包含 registered 與 cancelled 狀態。
- 沒有紀錄時回傳 {"data":[]}。

相關檔案：
- registration-service.js：查詢資料庫的功能。
- registrations-check.js：本機測試程式。

執行本機測試：

```powershell
node --env-file=.env registrations-check.js
```

---

## US-03／US-04：活動報名與取消本人報名

以下 API 都會從 JWT 取得登入者編號，不接受前端指定其他使用者：

```http
POST /api/events/101/register
Authorization: Bearer <jwt>

DELETE /api/users/me/registrations/501
Authorization: Bearer <jwt>
```

- 報名成功回傳 `201` 與 `{ "message": "報名成功", "data": ... }`。
- 已驗證校園 Email 才能報名，未驗證回傳 `403`。活動不存在或未公開回傳 `404`。
- 報名開放當下即可報名。尚未開放、已達報名截止時間或活動已開始時回傳 `409`。
- 同一使用者重複有效報名回傳 `409`。
- 活動開始前，登入者可取消本人仍為 `registered` 的報名，即使報名已截止。活動開始後回傳 `409`。
- 別人的、已取消或不存在的報名均回傳 `404`。
- 取消後保留歷史紀錄，符合報名資格時可再次報名。

既有資料庫請先備份，再執行
`../database/add_registrations_one_active.sql` 建立防重複有效報名索引。

## US-06：授予與撤銷活動管理者權限

此 API 僅允許**資料庫目前角色**為 `admin` 的系統管理員使用（UI-07 起不再以 JWT 內的角色授權，撤權後舊 Token 立即失效）：

```http
PATCH /api/admin/users/7/role
Authorization: Bearer <admin-jwt>
Content-Type: application/json

{ "role": "event_manager" }
```

- `event_manager`：授予活動管理者權限。
- `user`：撤銷活動管理者權限。
- 其他角色回傳 `400`，非 admin 呼叫回傳 `403`。
- 系統管理員帳號本身不可透過此 API 降權。
- 每次實際變更都寫入 `role_change_logs`（操作者、對象、前後角色、時間），與角色更新在同一條 SQL 內完成；角色未改變時不新增紀錄。

## US-02／UI-03：註冊、登入與校園 Email 驗證

原型登入（依 Email 關鍵字給角色）已移除，改為正式帳號：`POST /api/auth/register`、`/login`、`/verify-email`、`/resend-verification`，以及 `GET／PATCH /api/users/me`。
頁面為 `login.html`、`register.html`、`verify-email.html`。未完成 Email 驗證不可報名活動。

- `server/.env` 須設定 `JWT_SECRET`（未設定拒絕啟動）與 `ALLOWED_CAMPUS_EMAIL_DOMAINS`，其餘見 `.env.example`。
- 預設不寄真實信件：驗證連結印在後端主控台（`MAIL_TRANSPORT=console`）。要實際寄信請見下方「Email 寄送設定」。
- 既有資料庫先備份，再執行 `database/add_auth_email_verification.sql`。
- 第一位系統管理員需在資料庫手動設定。完整說明見 [帳號功能文件](../docs/auth-login.md)。

### 從原型登入切換共用測試環境

先停用舊後端並備份測試資料庫。以下命令適用於已具備活動負責人、報名期間和公開狀態欄位的既有資料庫。
先確認 PostgreSQL 連線設定（`PGHOST`、`PGPORT`、`PGDATABASE`、`PGUSER`）指向共用測試庫，再從專案根目錄執行：

```powershell
psql -X -v ON_ERROR_STOP=1 `
  -f database/add_auth_email_verification.sql `
  -f database/add_registrations_one_active.sql `
  -f database/add_role_change_logs.sql `
  -f database/add_registration_attendance.sql
```

若遷移因正規化後的 Email 或有效報名重複而停止，先確認要保留的資料，再重跑。各腳本可重複執行。新建空白資料庫使用 `database/schema.sql`。

換發至少 32 字元的隨機 `JWT_SECRET`，更新共用環境的每個後端實例後啟動新版。原型 Token 缺少新版的簽發者欄位，應在 `GET /api/users/me` 收到 `401`。使用正式測試帳密重新登入後，應能讀取本人資料，再以管理員驗證權限管理畫面。

## US-10 出席紀錄管理

活動結束後可在 `manager.html` 為正式報名者登記出席或缺席。已在使用正式登入的既有資料庫，部署含 US-10 的後端前只需套用 [`add_registration_attendance.sql`](../database/add_registration_attendance.sql)。操作規則與 API 見 [US-10 出席紀錄管理](../docs/us-10.md)。

## UI-07：使用者權限管理

頁面 `admin-users.html`，另新增 `GET /api/admin/users`（帳號查詢）與 `GET /api/admin/role-changes`（最近異動紀錄），皆僅限系統管理員。
既有資料庫須先備份再執行 `database/add_role_change_logs.sql`。完整說明見 [UI-07 文件](../docs/ui-07.md)。

```powershell
npm.cmd run test:ui07
npm.cmd run preview:ui07   # http://127.0.0.1:8127/__test__/login/admin
```

## US-11：名額與候補機制（AFR-03）

活動可設定名額上限 `capacity`（不填＝不限名額）。額滿後報名會建立 `waitlisted`（候補）紀錄並回傳順位；
正式報名者取消或名額調高時，系統依加入順序自動遞補並寄通知（目前印在後端主控台）。
報名、取消、修改活動都先鎖定活動列，併發操作也不會超額。

- 既有資料庫須先備份再執行 `database/add_capacity_waitlist.sql`（可重複執行；既有活動維持不限名額）。
- 完整規則、API 與資料庫變更見 [US-11 文件](../docs/us-11.md)。

```powershell
npm.cmd run test:us11
```

執行測試：

```powershell
npm.cmd run test:us03
npm.cmd run test:us04
npm.cmd run test:us06
npm.cmd test
```

每個 Pull Request 都會由 `.github/workflows/ci.yml` 執行完整 Node 測試，
並啟動真實 PostgreSQL 16 建立 schema、移除索引後重跑既有資料庫遷移，
確認 `add_registrations_one_active.sql` 能重新建立索引，並實際拒絕重複有效報名；
也會在已有資料表的資料庫重複執行 `add_role_change_logs.sql`。


## UI-02:活動詳情與線上報名頁

提供使用者查看單一活動完整資訊、報名期間與即時報名狀態，並可登入後進行線上報名。

### 核心功能與串接端點
- **單一活動詳情**：呼叫 `GET /api/events/:id` 取得活動資訊；若網址缺少 `id`、活動不存在或未公開則顯示錯誤提示。
- **線上報名**：呼叫 `POST /api/events/:id/registrations`（需在 Header 帶入 `Authorization: Bearer <token>`），依報名起訖與活動時間自動判斷開放狀態並鎖定按鈕。
- **前端預覽模式**：網址加上 `?mock=1`（例如 `/event-detail.html?mock=1`）可在未連線後端或資料庫無資料時預覽假資料 UI。

### 相關檔案
- 根目錄 `event-detail.html`、`event-detail.css`、`event-detail.js`：活動詳情與報名頁前端介面與互動邏輯。
- `tests/event-detail.test.js`：前端 DOM 結構、單一活動查詢與報名狀態互動測試（使用記憶體資料與注入 pool，不連線真實資料庫）。

### 執行活動詳情頁測試

在 `server` 目錄下執行：

```powershell
node --test tests/event-detail.test.js
```

## US-09：修改活動並發送通知

依 SRD AFR-01，**已公開**活動的名稱、開始時間、結束時間或地點有實際變更，或活動由公開改為未公開（下架）時，
系統通知該活動的正式與候補報名者（不含已取消報名者）：

| 修改前 → 修改後 | 行為 |
|---|---|
| 未公開 → 未公開 | 不通知 |
| 未公開 → 公開（首次發布、重新發布） | 不通知 |
| 公開 → 公開 | 核心欄位有實際變更才發「活動異動」通知；多個欄位整合為一則 |
| 公開 → 未公開 | 發「活動下架」通知（不是取消，報名紀錄不變）；同時改核心欄位也只發這一則 |

- **站內通知**：寫入 `notifications`，登入後頁首顯示「通知」與未讀數量，`notifications.html` 可查看並標為已讀。
- **Email**：同一交易內排入 `notification_emails`，交易提交後才寄出（寄信服務見下方「Email 寄送設定」）。
- **失敗與重試（NFR-07）**：寄信失敗不影響已保存的修改。後端每分鐘自動重寄到期的信件，
  依 1、5、15、60 分鐘退避，嘗試 5 次仍失敗即標為 `failed`。活動負責人在編輯頁可看到寄送狀態與失敗原因，
  並按「重新寄送失敗的通知信」手動重試。
- 編輯活動時固定顯示「活動通知」區塊，可確認郵件服務是否已設定；狀態查詢失敗時保留提示與「重新整理寄送狀態」。有待寄信件時，頁面每 10 秒更新，直到不再有待寄信件。切換活動或登出後，舊請求不會覆蓋目前畫面。
- 「我的通知」可手動重新整理、標為已讀或全部已讀。切換帳號或登出後，不顯示先前帳號的延遲查詢結果。

既有資料庫請先備份，再執行 `database/add_notifications.sql`（可重複執行；舊版 US-09 資料表會一併放寬狀態限制）。
詳細規格見 `docs/us-09-notifications.md`。

## Email 寄送設定（US-02、US-09、US-11 共用）

寄信統一經過 `server/mail-adapter.js`，由 `server/.env` 的 `MAIL_TRANSPORT` 決定：

| `MAIL_TRANSPORT` | 行為 |
|---|---|
| `console`（預設） | 不寄出真實信件，內容印在後端主控台。驗證信狀態為 `console`；異動通知 Email 記為 `logged`，不算已寄出 |
| `smtp` | 以 Nodemailer 經 SMTP 實際寄出；需設定 `SMTP_HOST`、`SMTP_PORT`、`SMTP_SECURE`、`SMTP_USER`、`SMTP_PASS`、`MAIL_FROM` |
| `gmail` | 使用 Gmail API 經 HTTPS 寄出；需設定 `GMAIL_CLIENT_ID`、`GMAIL_CLIENT_SECRET`、`GMAIL_REFRESH_TOKEN`、`MAIL_FROM` |

- 設定缺漏或錯誤時，後端啟動會在主控台列出錯誤的**變數名稱**（不印出值），寄信一律失敗並進入重試，**不會改用 console、也不會顯示為已寄出**。
- SMTP 錯誤寫入日誌、資料庫與回應前，會移除 `SMTP_USER`、`SMTP_PASS`。
- 帳號密碼只寫在自己的 `server/.env`（已列入 `.gitignore`），不可提交。

本機以 SMTP 測試的步驟：

1. 準備測試用信箱（不要使用真實使用者的 Email），例如 Gmail 開啟兩步驟驗證後建立「應用程式密碼」，或使用 Mailtrap 等測試信箱服務。
2. 在 `server/.env` 設定：

   ```
   MAIL_TRANSPORT=smtp
   SMTP_HOST=smtp.gmail.com
   SMTP_PORT=587
   SMTP_SECURE=false
   SMTP_USER=你的測試信箱
   SMTP_PASS=應用程式密碼
   MAIL_FROM="海大活動報名系統 <你的測試信箱>"
   ```

3. 重新啟動後端，主控台不應出現「Email 設定錯誤」。
4. 以測試信箱註冊帳號（驗證信）；或讓測試帳號報名已公開活動後修改地點（異動通知），到收件匣確認。
5. 在活動編輯頁查看「活動通知」。成功時顯示「已送交郵件服務」；仍需由收件者核對收件匣與垃圾郵件匣，才能確認實際送達。

雲端使用 Gmail API 時，在部署環境設定 `MAIL_TRANSPORT=gmail`、三個 `GMAIL_*` 及 `MAIL_FROM`，重新部署後確認「活動通知」沒有設定缺漏提示。若需要取得專案寄件帳號的授權，可在本機執行 `node server/authorize-gmail.js "電腦版 OAuth JSON 的完整路徑"`，由寄件帳號擁有者在瀏覽器完成授權，將產生的機密設定填入部署環境。不要貼入 GitHub、HackMD 或測試紀錄。

實際驗收請用專用測試活動與取得同意的收件帳號，準備正式、候補及已取消的報名。修改公開活動的地點後，核對前兩者的站內通知及實際信件，已取消者應不收到。失敗與重試測試應在獨立測試環境執行，不要中斷正式寄信服務。沒有部署憑證或實際收件紀錄時，不能以自動測試通過代替送達驗收。

```powershell
npm.cmd run test:mail
```

```powershell
npm.cmd run test:us09
```

`test:us09` 包含通知、SMTP／Gmail adapter、狀態 API 與通知網頁的 DOM 測試。完整的本機資料庫與郵件協定檢查另用 `test:us09:integration`：

```powershell
# 僅指向本機測試用 PostgreSQL，帳號須可建立測試資料庫；不可設定 DATABASE_URL。
$env:PGHOST = '127.0.0.1'
$env:PGPORT = '5432'
$env:PGUSER = 'postgres'
$env:US09_DISPOSABLE_PG = '1'
npm.cmd run test:us09:integration
```

程式建立獨立資料庫並於結束後刪除，只連線本機 SMTP 接收器，不對外寄信。涵蓋通知對象、資料庫回滾、SMTP 拒收、重試時間與上限、HTTP 手動重寄、背景重寄及權限。重試到期時間會在測試庫提前，背景輪詢加速至 50ms；產品預設仍為每分鐘執行。此檢查也納入 CI，不能代替校園信箱的實際收件驗收。

## US-12：公開活動行事曆

- `GET /api/calendar.ics` 無需 JWT。成功回傳 UTF-8 iCalendar，錯誤回傳通用 JSON 訊息。細節見 [API 規格](../docs/api-spec-manager-id-proposed.md#26-取得公開活動行事曆us-12)。
- 以正式的公開 HTTPS 網址供 Google Calendar 訂閱。本機可測試端點及 UI，無需 Google OAuth、API Key、環境變數或資料庫遷移。
- 從專案根目錄執行 `npm test --prefix server` 或 `npm run test:us12 --prefix server`。PowerShell 若限制 npm 腳本，改用 `npm.cmd`。
- `test:us05` 會寫入測試資料，僅可指向已套用 schema 的獨立測試 PostgreSQL。
