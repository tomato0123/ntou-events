# US-09 修改活動並發送通知

## 範圍與來源

SRD 4.3 進階使用者故事 US-09：「作為活動管理者，我能修改活動資訊並通知已報名者」，對應：

- **AFR-01 活動異動通知**（小組定稿）：當已發布活動的活動名稱、開始時間、結束時間或活動地點發生變更，或活動由已發布狀態轉為未發布狀態時，系統應自動透過站內通知及 Email 通知該活動的正式報名者與候補者，不包含已取消報名者。未發布活動的編輯及其他非核心資訊的修改，不觸發活動異動通知。
- **NFR-07 外部服務可靠性**：Email 服務發生錯誤時，保留核心結果，並提供錯誤狀態與必要的重試機制。

文件連結：

- [SRD](https://hackmd.io/CnRBfQYtSiGrFRVCkqUV4g)
- [資料庫](https://hackmd.io/@willie941104/Hk85_-aszg)
- [API](https://hackmd.io/@MvN6OQCHTqSE0n5gr-LC6Q/HynRAW6iGe)

要貼到 HackMD 的完整內容見 [us-09-hackmd-sync.md](us-09-hackmd-sync.md)。

## 什麼時候會通知

以修改前後的 `is_published` 判斷：

| 修改前 → 修改後 | 行為 | 通知類型 |
|---|---|---|
| 未公開 → 未公開 | 不通知（未發布活動的編輯） | — |
| 未公開 → 公開 | 不通知（首次發布或重新發布，不屬於 AFR-01 異動） | — |
| 公開 → 公開 | 核心欄位有實際變更才通知 | `event_updated` |
| 公開 → 未公開 | 發送下架通知 | `event_unpublished` |

- **核心欄位**：活動名稱 `title`、開始時間 `starts_at`、結束時間 `ends_at`、活動地點 `location`。
- **非核心欄位**：說明、分類、報名期間、名額。只改這些不通知。
- **實際變更**：時間以時間點比較，只換時區寫法（例如 `2030-01-01T10:00:00Z` 與 `2030-01-01T18:00:00+08:00`）不算變更；送出相同內容不通知。
- **整合**：同時改多個核心欄位，每位收件者只收到一則通知、一封 Email，內容逐行列出「原本 → 修改後」（台北時間 `YYYY/MM/DD HH:mm`）。
- **下架優先**：下架時同時改核心欄位，只發一則下架通知，並在內文附上「同時更新的資訊」，不另發異動通知。
- **下架不是取消**：下架通知明確說明「下架不代表活動取消，你的報名或候補紀錄維持不變」，系統不變更任何報名狀態。
- **通知對象**：修改當下的正式報名者（`registered`）與候補者（`waitlisted`）；已取消報名者與未報名者不通知；同一使用者只通知一次（`SELECT DISTINCT`）。
- **與 US-11 遞補的順序**：先寫入通知，再遞補。名額增加使候補者遞補時，該使用者收到一則異動通知（以修改當下身分為候補者），另外再收到 US-11 的遞補信，兩者是不同的通知。

判斷邏輯集中在 `server/notification-service.js` 的 `planEventNotice(before, after)`，資料庫與模擬資料兩種模式共用。

## 一致性與失敗處理

1. 修改活動時以 `SELECT … is_published … FOR UPDATE` 鎖定活動，與報名、取消、遞補依序進行，修改前已報名的人一定收到通知。
2. 修改活動、寫入站內通知、排入 Email 都在同一個交易內完成（transactional outbox），任一步驟失敗全部復原。
3. 交易提交後才連線郵件伺服器。寄送失敗只記錄，不影響已保存的修改（NFR-07「保留核心結果」）。
4. **自動重試**：
   - 後端每分鐘寄出到期的待寄信件。
   - 第 1～4 次失敗後，分別等待 1、5、15、60 分鐘再試。
   - 第 5 次仍失敗時標為 `failed`，並保存最後一次的錯誤原因與嘗試次數。
5. **手動重試與狀態**：活動負責人在編輯頁看得到「已寄出／開發模式未寄出／等待重試／失敗」數量與失敗原因，可以按「重新寄送失敗的通知信」。
6. **避免重複寄送**：
   - 寄送前以 `FOR UPDATE SKIP LOCKED` 認領信件，並把下次嘗試時間往後推 5 分鐘（租約）。多個重試排程同時執行時，同一封信只會寄一次。
   - 如果寄送途中伺服器停止，租約到期後信件會重新寄出（寧可重複一次也不漏寄）。
7. **記錄**：寄送失敗會在後端主控台記錄通知編號、第幾次嘗試與耗時（SRD 7.3：外部 Email 的回應時間另外記錄）。
8. **機密**：SMTP 錯誤在寫入日誌、資料庫或回應前，會移除 `SMTP_USER` 與 `SMTP_PASS`；寄送狀態 API 不回傳收件者 Email。

## 寄信服務

寄信統一經過 `server/mail-adapter.js`（US-02 驗證信、US-09 異動與下架通知、US-11 遞補通知共用）：

| `MAIL_TRANSPORT` | 行為 | US-09 記錄的狀態 |
|---|---|---|
| `console`（預設） | 不寄出真實信件，內容印在後端主控台 | `logged`（不算已寄出） |
| `smtp` | 以 Nodemailer 經 SMTP 實際寄出 | 成功 `sent`；失敗依重試規則 |
| 其他值 | 一律寄送失敗 | 依重試規則，最後 `failed` |

SMTP 設定：`SMTP_HOST`、`SMTP_PORT`（1–65535）、`SMTP_SECURE`（`true`／`false`，留空時 465 為 true）、`SMTP_USER` 與 `SMTP_PASS`（須同時設定或同時留空）、`MAIL_FROM`（可為「名稱 <email>」）。
設定缺漏或錯誤時寄信丟出 `MailConfigError`，**不會假裝寄出，也不會自動改用 console**；後端啟動時會列出錯誤的變數名稱（不印出值）。
連線逾時：connection 10 秒、greeting 10 秒、socket 15 秒。

本機設定步驟見 [後端說明](../server/README.md#email-寄送設定us-02us-09us-11-共用)。

## 資料表

### `notifications`（站內通知）

| 欄位 | 型別 | 說明 |
|---|---|---|
| id | INTEGER GENERATED ALWAYS AS IDENTITY | 主鍵 |
| user_id | INTEGER NOT NULL | 收件者，FK → `users(id)` |
| event_id | INTEGER NOT NULL | 相關活動，FK → `events(id)` |
| type | VARCHAR(30) NOT NULL | CHECK：`event_updated`（活動異動）、`event_unpublished`（活動下架） |
| title | VARCHAR(200) NOT NULL | 通知標題 |
| message | TEXT NOT NULL | 通知內容（多行純文字） |
| created_at | TIMESTAMPTZ NOT NULL DEFAULT NOW() | 建立時間 |
| read_at | TIMESTAMPTZ NULL | 已讀時間；NULL 表示未讀 |

索引：

- `notifications_user_created (user_id, created_at DESC, id DESC)`：通知列表。
- `notifications_user_unread (user_id) WHERE read_at IS NULL`：未讀數量。
- `notifications_event (event_id)`：查詢活動的寄送狀態。

### `notification_emails`（Email 待寄佇列）

| 欄位 | 型別 | 說明 |
|---|---|---|
| id | INTEGER GENERATED ALWAYS AS IDENTITY | 主鍵 |
| notification_id | INTEGER NOT NULL UNIQUE | 對應的站內通知，FK → `notifications(id)`；一則通知最多一封信 |
| status | VARCHAR(20) NOT NULL DEFAULT 'pending' | CHECK：`pending`（待寄或等待重試）、`sent`（SMTP 已寄出）、`logged`（開發模式只印在主控台）、`failed`（達重試上限） |
| attempts | INTEGER NOT NULL DEFAULT 0 | CHECK ≥ 0，已嘗試次數 |
| last_error | TEXT NULL | 最後一次失敗原因（已移除 SMTP 帳密） |
| next_attempt_at | TIMESTAMPTZ NOT NULL DEFAULT NOW() | 下次可嘗試的時間（也用作認領租約） |
| sent_at | TIMESTAMPTZ NULL | 寄出（或記錄）時間 |
| created_at | TIMESTAMPTZ NOT NULL DEFAULT NOW() | 建立時間 |

索引：`notification_emails_due (next_attempt_at, id) WHERE status = 'pending'`，供重試排程使用。

收件 Email 不另外保存，寄送時從 `users` 讀取最新的 Email。

**安裝方式**：

- **新資料庫**：`database/schema.sql` 已包含這兩張表。
- **既有資料庫**：先備份，再執行 `database/add_notifications.sql`。可重複執行；對已建立舊版資料表的資料庫，會以 `DROP CONSTRAINT IF EXISTS` 再 `ADD CONSTRAINT` 放寬 `notifications_type_check` 與 `notification_emails_status_check`。只放寬允許值，既有資料一定符合，不修改任何既有資料。

## API

所有通知端點都需登入，並回傳 `Cache-Control: no-store`。

### PUT /api/events/{id}（調整）

請求與權限不變（活動負責人或系統管理員）。回應的 `data` 多四個欄位：

```json
{
  "message": "活動更新成功",
  "data": { "id": 7, "title": "海洋講座", "...": "...",
            "changed_fields": ["starts_at", "location"],
            "notification_type": "event_updated",
            "notified_count": 12,
            "email": { "attempted": 12, "sent": 11, "logged": 0, "retrying": 1, "failed": 0 } }
}
```

| 欄位 | 說明 |
|---|---|
| `changed_fields` | 有實際變更的核心欄位（即使未發通知也會列出，例如未公開活動改地點） |
| `notification_type` | `event_updated`、`event_unpublished`，未發送為 `null` |
| `notified_count` | 寫入站內通知的人數 |
| `email` | 交易提交後立即寄送的結果；未發送通知為 `null` |

- `email.sent`：經 SMTP 實際寄出；`email.logged`：開發模式只印在主控台；`email.retrying`：本次失敗、稍後自動重試；`email.failed`：已達上限。
- 寄信流程無法連線資料庫時，`email.error` 為「暫時無法寄送 Email，系統會稍後重試」；活動修改仍然成功（200）。

### GET /api/users/me/notifications

回傳本人通知，由新到舊最多 50 則：

```json
{
  "unread_count": 1,
  "data": [
    { "id": 3, "event_id": 7, "type": "event_updated", "title": "活動異動：海洋講座",
      "message": "你報名的活動「海洋講座」資訊已更新。\n活動地點：電資大樓 302 → 體育館",
      "created_at": "2026-12-09T06:00:00.000Z", "read_at": null }
  ]
}
```

### PATCH /api/users/me/notifications/{id}/read

把本人的一則通知標為已讀，已讀過的不改時間。

- 編號不合法：400。
- 他人或不存在的通知：404 `{"error":"找不到該通知"}`。

### PATCH /api/users/me/notifications/read-all

把本人所有未讀通知標為已讀，回應 `{ "message": "已將所有通知標為已讀", "data": { "updated": 2 } }`。

### GET /api/manage/events/{id}/notification-emails

只有活動負責人或系統管理員可以使用。回傳該活動通知 Email 的寄送狀態，失敗清單不含收件 Email 位址：

```json
{ "data": { "pending": 0, "sent": 11, "logged": 0, "failed": 1,
            "failures": [ { "id": 5, "user_name": "小明", "attempts": 5, "last_error": "SMTP 寄送失敗（535）：Invalid login" } ] } }
```

### POST /api/manage/events/{id}/notification-emails/retry

只有活動負責人或系統管理員可以使用。把該活動 `failed` 的信件重新排入（attempts 歸零）並立即寄送：

```json
{ "message": "已重新寄送 1 封失敗的通知信",
  "data": { "requeued": 1, "delivery": { "attempted": 1, "sent": 1, "logged": 0, "retrying": 0, "failed": 0 },
            "status": { "pending": 0, "sent": 12, "logged": 0, "failed": 0, "failures": [] } } }
```

錯誤：未登入 401；非負責人使用 `/manage` 端點 403；活動不存在 404；編號不合法 400。

## 前端

- `notifications.html`／`notifications.js`／`notifications.css`：
  - 「我的通知」頁，可單則或全部標為已讀；異動與下架通知以相同格式顯示標題與內容。
  - 通知內容一律以 `textContent` 顯示。
- `account-nav.js`：登入後頁首顯示「通知」連結與未讀數量。
- `event-form.js`：
  - 儲存修改後顯示通知類型（活動異動／活動下架）、通知人數與 Email 寄送結果；開發模式顯示「僅印在主控台、未實際寄出」。
  - 編輯有通知紀錄的活動時，顯示 Email 寄送狀態；有失敗時可手動重試。

## 測試

在 `server` 目錄執行，不連線真實資料庫、不寄真實信件：

```powershell
npm.cmd run test:us09   # tests/event-notifications.test.js＋tests/mail-adapter.test.js
npm.cmd test            # 全部後端測試
```

測試名稱前的 `[n]` 對應小組驗收清單：

| 編號 | 項目 | 測試 |
|---|---|---|
| 1 | 修改名稱通知 | 規則測試、HTTP 發布後改名稱 |
| 2 | 修改開始／結束時間通知 | 規則測試、HTTP 多欄異動 |
| 3 | 修改地點通知 | 規則測試、SQL 交易測試 |
| 4 | 下架通知 | 規則測試、SQL 下架、HTTP 下架 |
| 5 | 未發布活動編輯不通知 | 規則測試、SQL、HTTP 狀態流程 |
| 6 | 發布或重新發布不通知 | 規則測試、HTTP 狀態流程 |
| 7 | 非核心欄位修改不通知 | 規則測試、SQL、HTTP |
| 8 | 未實際變更不通知（含時區寫法） | 規則測試、HTTP |
| 9 | 多欄位只發一則 | 規則測試、HTTP 多欄異動 |
| 10 | 正式與候補收到 | SQL 收件者條件、HTTP |
| 11 | 已取消者不收到 | SQL 收件者條件、HTTP |
| 12 | SMTP 成功與失敗 | `mail-adapter.test.js`、SMTP 整合測試 |
| 13 | SMTP 失敗不影響提交 | SMTP 整合測試、HTTP |
| 14 | 重試次數與間隔 | 自動重試測試 |
| 15 | 手動重新寄送 | HTTP |
| 16 | 交易復原 | SQL 寫入失敗 |
| 17 | 無權限不能存取他人通知 | SQL 我的通知、HTTP（403／404／401）、非負責人修改 |
| 18 | 異動與遞補同時發生 | HTTP 遞補測試 |
| 19 | US-02、US-11 寄信回歸 | `mail-adapter.test.js` 回歸測試，以及既有 `auth.test.js`、`capacity-waitlist.test.js` |
| 20 | 下架＋核心修改不重複 | 規則測試、HTTP 下架 |

CI 會在已有資料表的資料庫重複執行 `add_notifications.sql`，並確認狀態限制已包含 `event_unpublished` 與 `logged`。

## 限制

- 自動測試以替身取代郵件伺服器；以真實 SMTP 帳號寄信須由各組員在自己的 `.env` 設定後手動驗證。
- 下架通知只說明活動暫停公開；若主辦者要取消活動，仍須另行處理（目前系統沒有「取消活動」功能）。
