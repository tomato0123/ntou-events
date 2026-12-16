# 海大活動報名系統 (NTOU Event Registration System)

## 專案簡介
本專案為期末專案，旨在開發一個專為國立臺灣海洋大學設計的活動報名系統。

## 基本需求 (MVP)
1. 使用者分為訪客、一般使用者、活動管理者與系統管理員。
2. 所有使用者可搜尋與查看活動資訊。
3. 註冊使用者可報名參加活動。
4. 使用者可查看已報名活動與參與過的活動歷史。
5. 一般使用者分為學生、教師與行政人員。
6. 系統管理員可設定活動管理者權限。
7. 活動管理者與系統管理員可建立活動與查看名單。
8. 系統應提供基本的活動報名確認與取消機制。

## 進階需求
1. 進階使用者修改活動資訊（如時間）時，自動通知已報名者。
2. 活動結束後系統會記錄實際參與情況，並可讓進階使用者查詢。
3. 支援報名上限與候補名單功能。
4. 整合Google Calendar，同步活動行程。
5. 整合Google Map，顯示所有活動地點。

## 開發進度與目前階段
- [x] 確立基本需求
- [ ] 系統流程圖與線框圖 (Wireframes) 設計
- [ ] 系統架構與技術選型討論
- [ ] 核心功能開發

## 活動首頁

依 [後端開發說明](./server/README.md) 啟動服務，再用瀏覽器開啟 `http://127.0.0.1:8000/`。

- `index.html`：主頁結構與活動詳情視窗。
- `styles.css`：桌面、平板與手機版樣式。
- `app.js`：活動列表、搜尋、載入更多與詳情互動。列表與詳情由後端 API 取得。

首頁只顯示已公開的活動。可依分類篩選，同時搜尋活動名稱、說明與地點。網址會保留選用條件，可重新整理及分享。詳見 [UI-01 活動分類規格](docs/event-category-spec.md)。

## 後端開發

UI-06 活動名單頁已接上 US-02 帳密登入。具活動管理權限的使用者登入後，可從首頁「活動管理」進入 `manager.html`。開發環境的 Email 驗證連結會顯示在後端主控台。詳見 [帳號功能文件](docs/auth-login.md)與 [UI-06 文件](docs/ui-06.md)。

後端使用 Node.js、Express 與 PostgreSQL。

安裝套件、設定資料庫連線及啟動方式，請參考：
[後端開發說明](./server/README.md)

US-05 已提供 `GET /api/users/me/registrations`，登入者可查詢自己的報名與取消紀錄。從首頁或活動詳情進入「我的報名」（my-activities.html），可查看候補順位與出席紀錄，並在活動開始前取消報名或候補。

本整合分支另外包含：

- US-03：登入者報名活動與查詢自己的報名結果。
- US-04：登入者取消本人的有效報名。
- US-06：系統管理員授予或撤銷活動管理者權限。

## 資料庫

本專案使用 PostgreSQL。

### 第一次建立資料庫

1. 在 pgAdmin 建立空白資料庫，命名為 `ntou_events`。
2. 對該資料庫開啟 Query Tool。
3. 開啟 `database/schema.sql`，執行全部內容。
4. 將 `server/.env.example` 複製為 `server/.env`，
   填入自己的資料庫連線設定。

`schema.sql` 會建立使用者、活動、報名、Email 驗證和權限異動紀錄所需的資料表及索引。此腳本適用於空白資料庫。既有資料庫請依[切換步驟](./server/README.md#從原型登入切換共用測試環境)備份並套用遷移。

### 既有資料庫加入活動分類

先備份並停止舊版後端，再執行 `server/db/migrations/001_add_event_category.sql`。遷移後啟動新版後端，原有未分類的活動會先歸為「其他」。新建資料庫直接使用 `database/schema.sql`。

### 檢查現有結構

`database/inspect_schema.sql` 用來查詢既有資料表的欄位、
限制與索引，不會建立資料表。

下載本專案不會自動建立資料庫，也不會取得其他人的資料。

### 防止重複有效報名

新資料庫由 `schema.sql` 建立部分唯一索引。既有資料庫請先備份，再執行
`database/add_registrations_one_active.sql`；若已有重複有效報名，腳本會停止且不會刪除資料。

### 活動異動通知（US-09）

新資料庫由 `schema.sql` 建立 `notifications`（站內通知）與 `notification_emails`（Email 待寄佇列）資料表。
既有資料庫請先備份，再執行 `database/add_notifications.sql`（可重複執行，不修改既有資料）。
已建立過舊版 US-09 資料表的資料庫也要重新執行一次，以支援活動下架通知（`event_unpublished`）與開發模式紀錄（`logged`）。

已公開活動的名稱、時間或地點變更，或活動下架時，系統以站內通知與 Email 通知正式與候補報名者。
Email 預設 `MAIL_TRANSPORT=console`（只印在後端主控台）；要實際寄信請在 `server/.env` 設定 SMTP，
步驟見 [後端說明](server/README.md#email-寄送設定us-02us-09us-11-共用)，規格見 [US-09 文件](docs/us-09-notifications.md)。
