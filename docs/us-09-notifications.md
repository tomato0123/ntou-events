# US-09 修改活動並發送通知

## 範圍與來源

SRD 4.3 進階使用者故事 US-09：「作為活動管理者，我能修改活動資訊並通知已報名者」，對應：

- **AFR-01 活動異動通知**：已發布活動的核心資訊（例如時間或地點）變更時，自動寄送 Email 通知已報名者。
- **NFR-07 外部服務可靠性**：Email 服務發生錯誤時，保留核心結果，並提供錯誤狀態與必要的重試機制。

文件連結：

- [SRD](https://hackmd.io/CnRBfQYtSiGrFRVCkqUV4g)
- [資料庫](https://hackmd.io/@willie941104/Hk85_-aszg)
- [API](https://hackmd.io/@MvN6OQCHTqSE0n5gr-LC6Q/HynRAW6iGe)

**與線上文件的差異（待同步到 HackMD）：**

- 小組決定保留站內通知，並依 AFR-01 加上 Email 通知。
- 資料庫文件把「通知」列為尚未建立；本次新增 `notifications` 與 `notification_emails` 兩張資料表。
- API 規格沒有通知相關端點；本次新增五個端點，並在 `PUT /api/events/{id}` 的回應加上三個欄位（見下方）。
- NFR-07 沒有規定重試次數與間隔；本次採用最多 5 次、間隔 1／5／15／60 分鐘。

## 什麼時候會通知

| 修改的欄位 | 是否通知 |
|---|---|
| 活動名稱 `title` | 是 |
| 開始時間 `starts_at`、結束時間 `ends_at` | 是（以實際時間點比較，只換時區寫法不算異動） |
| 活動地點 `location` | 是 |
| 說明、分類、報名期間、公開狀態、名額 | 否 |

- **通知對象**：修改當下的正式報名者（`registered`）與候補者（`waitlisted`）。已取消報名者不通知。
- **通知內容**：以台北時間列出「原本 → 修改後」，並以修改前的活動名稱稱呼活動。
- **與 US-11 遞補的順序**：先通知，再遞補。名額增加使候補者遞補時，該使用者會收到一則異動通知，另外再收到 US-11 的遞補信。

## 一致性與失敗處理

1. 修改活動時以 `SELECT … FOR UPDATE` 鎖定活動，與報名、取消、遞補依序進行，修改前已報名的人一定收到通知。
2. 修改活動、寫入站內通知、排入 Email 都在同一個交易內完成，任一步驟失敗全部復原。
3. 交易提交後才寄 Email。寄送失敗只記錄，不影響已保存的修改（NFR-07「保留核心結果」）。
4. **自動重試**：
   - 後端每分鐘寄出到期的待寄信件。
   - 第 1～4 次失敗後，分別等待 1、5、15、60 分鐘再試。
   - 第 5 次仍失敗時標為 `failed`，並保存最後一次的錯誤原因。
5. **手動重試與狀態**：活動負責人在編輯頁看得到「已寄出／等待重試／失敗」數量與失敗原因，可以按「重新寄送失敗的通知信」。
6. **避免重複寄送**：
   - 寄送前以 `FOR UPDATE SKIP LOCKED` 認領信件，並把下次嘗試時間往後推 5 分鐘（租約）。多個重試排程同時執行時，同一封信只會寄一次。
   - 如果寄送途中伺服器停止，租約到期後信件會重新寄出。
7. **記錄**：寄送失敗會在後端主控台記錄通知編號、第幾次嘗試與耗時（SRD 7.3：外部 Email 的回應時間另外記錄）。

寄信沿用 `server/mail-adapter.js`。目前只支援 `MAIL_TRANSPORT=console`，信件印在後端主控台、不實際寄出；接上 SMTP 後不需要改通知流程。

## 資料表

### `notifications`（站內通知）

| 欄位 | 型別 | 說明 |
|---|---|---|
| id | INTEGER IDENTITY | 主鍵 |
| user_id | INTEGER NOT NULL | 收件者，FK → users |
| event_id | INTEGER NOT NULL | 相關活動，FK → events |
| type | VARCHAR(30) NOT NULL | 目前只有 `event_updated` |
| title | VARCHAR(200) NOT NULL | 通知標題 |
| message | TEXT NOT NULL | 通知內容（多行純文字） |
| created_at | TIMESTAMPTZ NOT NULL | 建立時間 |
| read_at | TIMESTAMPTZ NULL | 已讀時間；NULL 表示未讀 |

索引：

- `(user_id, created_at DESC, id DESC)`：通知列表。
- `(user_id) WHERE read_at IS NULL`：未讀數量。
- `(event_id)`：查詢活動的寄送狀態。

### `notification_emails`（Email 待寄佇列）

| 欄位 | 型別 | 說明 |
|---|---|---|
| id | INTEGER IDENTITY | 主鍵 |
| notification_id | INTEGER NOT NULL UNIQUE | 對應的站內通知，FK → notifications |
| status | VARCHAR(20) NOT NULL | `pending`（待寄或等待重試）、`sent`、`failed` |
| attempts | INTEGER NOT NULL | 已嘗試次數 |
| last_error | TEXT NULL | 最後一次失敗原因 |
| next_attempt_at | TIMESTAMPTZ NOT NULL | 下次可嘗試的時間 |
| sent_at | TIMESTAMPTZ NULL | 寄出時間 |
| created_at | TIMESTAMPTZ NOT NULL | 建立時間 |

索引：`(next_attempt_at, id) WHERE status = 'pending'`，供重試排程使用。

收件 Email 不另外保存，寄送時從 `users` 讀取最新的 Email。

**安裝方式**：

- **新資料庫**：`database/schema.sql` 已包含這兩張表。
- **既有資料庫**：先備份，再執行 `database/add_notifications.sql`（可重複執行）。

## API

### PUT /api/events/{id}（調整）

請求與權限不變。回應的 `data` 多三個欄位：

```json
{
  "message": "活動更新成功",
  "data": { "id": 7, "title": "海洋講座", "...": "...",
            "changed_fields": ["starts_at", "location"], "notified_count": 12,
            "email": { "attempted": 12, "sent": 11, "retrying": 1, "failed": 0 } }
}
```

- 沒有觸發通知時，`email` 為 `null`。
- `retrying` 是本次寄送失敗、稍後會自動重試的信件數。
- 寄信流程無法連線資料庫時，`email.error` 會說明「系統會稍後重試」；活動修改仍然成功。

### GET /api/users/me/notifications

需登入。回傳本人通知，由新到舊最多 50 則：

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

需登入。把本人的一則通知標為已讀，已讀過的不改時間。

- 編號不合法：400。
- 他人或不存在的通知：404 `{"error":"找不到該通知"}`。

### PATCH /api/users/me/notifications/read-all

需登入。把本人所有未讀通知標為已讀，回應 `{ "message": "已將所有通知標為已讀", "data": { "updated": 2 } }`。

### GET /api/manage/events/{id}/notification-emails

只有活動負責人或管理員可以使用。回傳該活動異動通知 Email 的寄送狀態，失敗清單不含收件 Email 位址：

```json
{ "data": { "pending": 0, "sent": 11, "failed": 1,
            "failures": [ { "id": 5, "user_name": "小明", "attempts": 5, "last_error": "SMTP 連線逾時" } ] } }
```

### POST /api/manage/events/{id}/notification-emails/retry

只有活動負責人或管理員可以使用。把該活動 `failed` 的信件重新排入並立即寄送：

```json
{ "message": "已重新寄送 1 封失敗的通知信",
  "data": { "requeued": 1, "delivery": { "attempted": 1, "sent": 1, "retrying": 0, "failed": 0 },
            "status": { "pending": 0, "sent": 12, "failed": 0, "failures": [] } } }
```

所有通知端點都回傳 `Cache-Control: no-store`：

- 未登入：401。
- 非負責人使用 `/manage` 端點：403。
- 活動不存在：404。

## 前端

- `notifications.html`／`notifications.js`／`notifications.css`：
  - 「我的通知」頁，可單則或全部標為已讀。
  - 通知內容一律以 `textContent` 顯示。
- `account-nav.js`：登入後頁首顯示「通知」連結與未讀數量。
- `event-form.js`：
  - 儲存修改後顯示通知人數與 Email 寄送結果。
  - 編輯有通知紀錄的活動時，顯示 Email 寄送狀態；有失敗時可手動重試。

## 測試

在 `server` 目錄執行 `npm.cmd run test:us09`，不連線真實資料庫。測試涵蓋：

- 交易順序。
- 只改說明不通知。
- 寫入失敗整筆復原。
- 非負責人 403。
- 寄信失敗的退避重試與失敗上限。
- 資料庫無法連線時不丟出錯誤。
- 狀態查詢不洩漏 Email。
- 手動重試。
- 站內通知的讀取權限。

CI 會在已有資料表的資料庫重複執行 `add_notifications.sql`。
