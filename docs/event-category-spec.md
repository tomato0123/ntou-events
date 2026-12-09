# 活動分類（category）規格

本文件記錄 UI-01 的整合規格，對應 [SRD US-01／BFR-02／UI-01](https://hackmd.io/CnRBfQYtSiGrFRVCkqUV4g)、[API v2.3](https://hackmd.io/@MvN6OQCHTqSE0n5gr-LC6Q/HynRAW6iGe) 與 [資料庫設計](https://hackmd.io/@willie941104/Hk85_-aszg)。

本次確認首頁採用分類按鈕，保留活動地點的關鍵字搜尋。「清除篩選」位於篩選列，有搜尋結果時也能使用。

## 1. 分類允許值

| 值（API／資料庫） | 顯示名稱 | 說明 |
|---|---|---|
| `lecture` | 講座 | 演講、講座、工作坊 |
| `club` | 社團 | 社團迎新、社課、社團活動 |
| `sports` | 體育 | 球賽、運動會、體育競賽 |
| `other` | 其他 | 不屬於以上分類者 |

規則：

- 每場活動**必須有且只有一個**分類。
- 值一律使用上表的英文小寫代碼；中文名稱只用於畫面顯示。
- 舊資料升級時，所有既有活動預設為 `other`，再由主辦人修正。

## 2. 需求（SRD 補充）

**UI-01 活動探索頁 — 分類篩選**

1. 活動列表上方顯示分類按鈕：「全部」＋ 第 1 節的所有分類，順序同上表。
2. 預設選「全部」。一次只能選一個分類。
3. 分類可與關鍵字搜尋同時使用，結果須**同時符合**兩個條件（AND）。
4. 篩選條件同步到網址：`?q=關鍵字&category=分類值`，可分享、可用瀏覽器上一頁返回。網址中的分類值不合法時視為「全部」。
5. 「清除篩選」同時清除關鍵字與分類。
6. 活動卡片與詳情視窗顯示該活動的分類名稱。

**活動建立／編輯頁（UI-05）**

1. 表單提供「活動分類」下拉選單，選項來自 `GET /api/categories`，必選。
2. 送出前於前端檢查必填欄位與時間先後；後端會再驗證一次，以後端結果為準。
3. 送出時呼叫 `POST /api/events`（建立）或 `PUT /api/events/{id}`（編輯），請求內容須包含 `category`，格式見第 4.4、4.5 節。
4. 後端回 400 且附帶 `fields` 時，於對應欄位旁顯示錯誤訊息。

## 3. 資料庫

```sql
category VARCHAR(20) NOT NULL
CONSTRAINT events_category_check CHECK (category IN ('lecture', 'club', 'sports', 'other'))
INDEX idx_events_category_starts_at (category, starts_at, id)
```

- 不設預設值：新增活動未指定分類時，資料庫直接拒絕。
- 新建資料庫使用 `database/schema.sql`。
- 既有資料庫先備份並停止舊版後端，執行 `server/db/migrations/001_add_event_category.sql` 後再啟動新版。腳本可重複執行，並保留已指定的分類與原有公開狀態。

## 4. API

共通：錯誤回應格式為

```json
{ "error": "錯誤說明", "fields": { "欄位名稱": "該欄位的錯誤原因" } }
```

分類驗證失敗回傳 400，並提供 `fields.category`。

### 4.1 GET /api/categories

取得分類清單。前端按鈕與下拉選單一律以此為準，不得寫死。

回應 200：

```json
{ "data": [ { "value": "lecture", "label": "講座" }, { "value": "club", "label": "社團" },
            { "value": "sports", "label": "體育" }, { "value": "other", "label": "其他" } ] }
```

### 4.2 GET /api/events

| 參數 | 必填 | 說明 |
|---|---|---|
| `search` | 否 | 關鍵字，比對 `title`、`description`、`location`，不分大小寫。將 `%` 與 `_` 當作一般字元 |
| `category` | 否 | 分類值；空白或 `all` 表示不篩選 |

- 只查詢 `is_published = true` 的活動。兩個參數同時提供時，須同時符合兩個條件。
- 排序：`starts_at ASC, id ASC`（同時間的活動順序固定）。
- `category` 不在允許值內 → **400**。

回應 200：`{ "data": [ Event, ... ] }`

### 4.3 GET /api/events/{id}

已公開時回傳 200 與 `Event`。未公開或不存在時回傳 404。

### 4.4 POST /api/events（建立）

請求 `Content-Type: application/json`：

| 欄位 | 型別 | 必填 | 規則 |
|---|---|---|---|
| `title` | string | 是 | 去除前後空白後 1–100 字 |
| `description` | string | 是 | 去除前後空白後 1–2000 字 |
| `location` | string | 是 | 去除前後空白後 1–200 字 |
| `category` | string | 是 | 必須是第 1 節的允許值 |
| `starts_at` | string | 是 | ISO 8601，需含時區，例：`2026-12-01T14:00:00+08:00` |
| `ends_at` | string | 是 | 同上，且必須晚於 `starts_at` |
| `registration_opens_at` | string | 是 | 帶時區的報名開始時間 |
| `registration_closes_at` | string | 是 | 晚於報名開始時間，且不得晚於活動開始時間 |
| `is_published` | boolean | 否 | 預設 `false` |

回應：

- **201**：回傳 `{ "message": "活動建立成功", "data": Event }`，包含登入建立者的 `manager_id`。
- **400**：欄位驗證失敗或 JSON 格式錯誤

### 4.5 PUT /api/events/{id}（編輯）

整筆更新可編輯欄位，請求欄位與規則同 4.4。

成功回傳 200 與 `{ "message": "活動更新成功", "data": Event }`。驗證失敗回傳 400，活動不存在回傳 404。

POST／PUT 須登入並具有目前的 `admin` 或 `event_manager` 角色。活動管理者只能編輯本人負責的活動。活動負責人沿用既有規則。

### 4.6 管理活動清單與詳情

UI-05 與 UI-06 共用 `GET /api/manage/events`。選單回傳授權範圍內的活動，並提供 `is_published`。UI-05 使用 `GET /api/manage/events/{id}` 取得完整編輯資料，包含分類。系統管理員可讀取全部活動，活動管理者可讀取本人負責的活動。兩個端點皆須登入，依目前角色授權，並設置 `Cache-Control: no-store`。

### Event 物件

```json
{
  "id": 1,
  "title": "程式設計講座",
  "description": "Python 入門",
  "location": "資工系館",
  "category": "lecture",
  "starts_at": "2026-12-01T06:00:00.000Z",
  "ends_at": "2026-12-01T08:00:00.000Z",
  "registration_opens_at": "2026-11-15T00:00:00.000Z",
  "registration_closes_at": "2026-11-30T16:00:00.000Z",
  "is_published": true,
  "created_at": "2026-11-11T15:08:41.638Z"
}
```

時間一律以 UTC 回傳，前端以 Asia/Taipei 顯示。

## 5. 修改分類允許值的流程

新增或刪除分類時，同步更新：

1. 新增一支 migration（例：`002_...sql`），更新 `events_category_check`；刪除分類前先把該分類的活動改到其他分類。
2. `database/schema.sql` 與 `server/event-service.js` 的 `CATEGORIES`。
3. 本文件、SRD、API 與資料庫設計。首頁與管理表單皆從 API 讀取分類清單。
