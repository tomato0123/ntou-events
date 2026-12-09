# US-09 修改活動並發送站內通知

## 範圍與來源

SRD 4.3 進階使用者故事 US-09：「作為活動管理者，我能修改活動資訊並通知已報名者」，對應 AFR-01 活動異動通知。

- [SRD](https://hackmd.io/CnRBfQYtSiGrFRVCkqUV4g)
- [資料庫](https://hackmd.io/@willie941104/Hk85_-aszg)
- [API](https://hackmd.io/@MvN6OQCHTqSE0n5gr-LC6Q/HynRAW6iGe)

**與線上文件的差異（待小組確認後同步到 HackMD）：**

- AFR-01 寫的通知管道是 Email；本次依工作項目「發送站內通知」實作站內通知。Email 通知可之後沿用同一份異動內容另外加上。
- 資料庫文件把「通知」列為尚未建立的需求；本次新增 `notifications` 資料表。
- API 規格 v2.3 沒有通知相關端點；本次新增三個端點，並在 `PUT /api/events/{id}` 的回應加上兩個欄位（見下方）。

## 什麼時候會發通知

| 修改的欄位 | 是否通知 |
|---|---|
| 活動名稱 `title` | 是 |
| 開始時間 `starts_at`、結束時間 `ends_at` | 是（以實際時間點比較，只換時區寫法不算異動） |
| 活動地點 `location` | 是 |
| 說明、報名期間、公開狀態 | 否 |

- 通知對象：該活動目前的有效報名者（`registrations.status = 'registered'`）。已取消報名者不通知。
- 通知內容以台北時間列出「原本 → 修改後」，並以修改前的活動名稱稱呼活動。
- 一致性：修改活動、比對異動、寫入通知在同一個交易內完成；任一步驟失敗全部復原。修改時以 `SELECT … FOR UPDATE` 鎖定活動，與報名（`FOR SHARE`）互斥，修改前已報名的人一定收到通知。

## 資料表 `notifications`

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

索引：`(user_id, created_at DESC, id DESC)` 供列表使用；`(user_id) WHERE read_at IS NULL` 供未讀數量使用。

新資料庫：`database/schema.sql` 已包含。既有資料庫：備份後執行 `database/add_notifications.sql`（可重複執行）。

## API

### PUT /api/events/{id}（調整）

請求與權限不變。回應的 `data` 多兩個欄位：

```json
{
  "message": "活動更新成功",
  "data": { "id": 7, "title": "海洋講座", "...": "...",
            "changed_fields": ["starts_at", "location"], "notified_count": 12 }
}
```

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

需登入。把本人的一則通知標為已讀；已讀過的不改時間。編號不合法 400；他人或不存在的通知 404 `{"error":"找不到該通知"}`。

### PATCH /api/users/me/notifications/read-all

需登入。把本人所有未讀通知標為已讀，回應 `{ "message": "已將所有通知標為已讀", "data": { "updated": 2 } }`。

三個通知端點都回傳 `Cache-Control: no-store`，未登入回 401。

## 前端

- `notifications.html`／`notifications.js`／`notifications.css`：我的通知，可單則或全部標為已讀；內容一律以 `textContent` 顯示。
- `account-nav.js`：登入後頁首顯示「通知」連結與未讀數量。
- `event-form.js`：儲存修改後顯示「已發送站內通知給 N 位報名者」。

## 測試

`server` 目錄執行 `npm.cmd run test:us09`（不連線真實資料庫）。CI 另會在已有資料表的資料庫重複執行 `add_notifications.sql`。
