---
title: 海大活動報名系統 - 資料庫與 API 規格文件
tags: [軟體工程, API規格, NTOU]
---

# 海大活動報名系統 - 資料庫與 API 規格文件

[TOC]

活動分類、UI-01 的搜尋範圍，以及 UI-05 的管理端點見 [活動分類整合規格](event-category-spec.md)。分類欄位與端點以該補充規格及線上 API v2.3 為準。

:::info
- **文件版本**：v2.2
- **更新日期**：2026-11-15
- **狀態**：同步 SRD 報名期間及公開狀態的設計規格；新增欄位與相關檢查待遷移及實作，文件更新不代表功能完成。
:::

---

## API 通用規範

:::info
- **Base URL**：`http://localhost:8000/api` （依實際部署環境調整）
- **資料格式**：預設使用 `application/json` 與 UTF-8。公開行事曆成功時回傳 `text/calendar; charset=utf-8`。
- **時間格式**：統一採用 ISO 8601 字串（帶時區，例如：`2026-11-20T09:00:00Z`），後端儲存為 `TIMESTAMPTZ`
- **身分驗證**：需要身分驗證之 API，請於 Request Header 帶入 JWT Bearer Token：
  `Authorization: Bearer <your_jwt_token>`
:::

### 統一錯誤回應格式 (Error Response)

當 HTTP 狀態碼為 `4xx` 或 `5xx` 時，一律回傳以下 JSON 結構：

```json
{
  "error": "錯誤原因描述"
}
```

---

## 一、 API 端點總覽

| 模組 | 方法 | 路徑 | 功能說明 | 權限需求 |
| :--- | :--- | :--- | :--- | :--- |
| **Auth** | `POST` | `/api/auth/register` | 使用者註冊 | 公開 (Public) |
| **Auth** | `POST` | `/api/auth/login` | 使用者登入 | 公開 (Public) |
| **Auth** | `POST` | `/api/auth/verify-email` | 驗證校園 Email | 公開 (Public) |
| **Auth** | `POST` | `/api/auth/resend-verification` | 重新取得驗證連結 | 公開 (Public) |
| **Users** | `GET` | `/api/users/me` | 取得當前登入者個人資料 | 登入者 (所有角色) |
| **Users** | `PATCH` | `/api/users/me` | 更新當前登入者個人資料 | 登入者 (所有角色) |
| **Events** | `GET` | `/api/events` | 取得所有活動列表 | 公開 (Public) |
| **Events** | `GET` | `/api/events/{id}` | 取得單一活動詳細資訊 | 公開 (Public) |
| **Events** | `GET` | `/api/calendar.ics` | 取得公開活動行事曆（US-12） | 公開 (Public) |
| **Events** | `POST` | `/api/events` | 新增活動 | `admin` / `event_manager` |
| **Events** | `PUT` | `/api/events/{id}` | 修改活動資訊 | `admin` / `event_manager` |
| **Events** | `DELETE` | `/api/events/{id}` | 刪除活動 | `admin` / `event_manager` |
| **Registrations** | `POST` | `/api/events/{id}/register` | 報名指定活動 | 登入者 (所有角色) |
| **Registrations** | `GET` | `/api/users/me/registrations` | 查看自己的報名紀錄 (US-05) | 登入者 (所有角色) |
| **Registrations** | `DELETE` | `/api/users/me/registrations/{id}` | 取消本人報名 | 僅限報名者本人 |
| **Registrations** | `GET` | `/api/events/{id}/registrations` | 查看活動報名名單 | `admin` / `event_manager` |
| **Admin** | `GET` | `/api/admin/users` | 查詢使用者帳號 | 僅限 `admin` |
| **Admin** | `PATCH` | `/api/admin/users/{id}/role` | 授予或撤銷活動管理者權限 | 僅限 `admin` |
| **Admin** | `GET` | `/api/admin/role-changes` | 查詢權限異動紀錄 | 僅限 `admin` |

---

## 二、 API 詳細規格

### 1. 身分驗證與使用者模組 (Auth & Users)

#### 1.1 使用者註冊
- **Endpoint**：`POST /api/auth/register`
- **權限需求**：公開 (Public)
- **後端規則**：
  - `role` 強制設定為 `user`，前端不可傳入或自行提升角色。
  - 密碼明文必須經過雜湊（Hash）後再寫入資料庫 `password_hash`。
  - `email` 應於後端進行去除前後空白與大小寫正規化（統一轉小寫）。
  - `campus_identity` 必須符合資料庫 CHECK 限制：`student`、`teacher`、`staff`。

**Request Body**

| 欄位 | 型別 | 必填 | 說明與限制 |
| :--- | :--- | :---: | :--- |
| name | String | 是 | 使用者姓名（上限 100 字元，不可為空字串） |
| email | String | 是 | 電子信箱（上限 100 字元，不可重複） |
| password | String | 是 | 密碼明文（由後端雜湊處理） |
| campus_identity | String | 是 | 校園身分，僅限值：`student`、`teacher`、`staff` |
| gender | String | 否 | 性別（上限 20 字元，選填） |

```json
{
  "name": "王小明",
  "email": "ming@campus.edu.tw",
  "password": "mySecretPassword123",
  "campus_identity": "student",
  "gender": "男"
}
```

**Response `201 Created`**
```json
{
  "message": "帳號已建立。開發模式，請到後端主控台查看驗證連結。",
  "data": {
    "id": 1,
    "name": "王小明",
    "email": "ming@campus.edu.tw",
    "role": "user",
    "campus_identity": "student",
    "gender": "男",
    "email_verified": false,
    "email_verified_at": null
  },
  "verification_email": { "status": "console" }
}
```

`verification_email.status` 為 `console` 時，驗證連結顯示在開發環境的後端主控台。`sent` 表示已送出，`failed` 表示帳號已建立但寄送失敗，可透過重寄端點再試。

:::warning
**常見錯誤：**
- `400 Bad Request`：`{"error": "校園身分不合法，僅限 student, teacher, staff"}` 或缺少必填欄位
- `409 Conflict`：`{"error": "該 Email 已經被註冊"}`
:::

---

#### 1.2 使用者登入
- **Endpoint**：`POST /api/auth/login`
- **權限需求**：公開 (Public)

**Request Body**
```json
{
  "email": "ming@campus.edu.tw",
  "password": "mySecretPassword123"
}
```

**Response `200 OK`**
```json
{
  "message": "登入成功",
  "token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
  "user": {
    "id": 1,
    "name": "王小明",
    "email": "ming@campus.edu.tw",
    "role": "user",
    "campus_identity": "student",
    "gender": "男",
    "email_verified": true,
    "email_verified_at": "2026-10-21T12:00:00Z"
  }
}
```

:::warning
**常見錯誤：**
- `401 Unauthorized`：`{"error": "帳號或密碼錯誤"}`
:::

---

#### 1.3 取得當前登入者個人資料
- **Endpoint**：`GET /api/users/me`
- **權限需求**：需帶 Bearer Token
- **後端規則**：`password_hash` 嚴禁回傳給前端。

**Response `200 OK`**
```json
{
  "id": 1,
  "name": "王小明",
  "email": "ming@campus.edu.tw",
  "role": "user",
  "campus_identity": "student",
  "gender": "男",
  "email_verified": true,
  "email_verified_at": "2026-10-21T12:00:00Z"
}
```

---

#### 1.4 更新當前登入者個人資料
- **Endpoint**：`PATCH /api/users/me`
- **權限需求**：需帶 Bearer Token
- **後端規則**：禁止透過此端點變更 `id`、`role`、`email`。

**Request Body**

| 欄位 | 型別 | 必填 | 說明 |
| :--- | :--- | :---: | :--- |
| name | String | 否 | 姓名（上限 100 字元） |
| campus_identity | String | 否 | 校園身分，僅限值：`student`、`teacher`、`staff` |
| gender | String | 否 | 性別（上限 20 字元） |

```json
{
  "name": "王大明",
  "campus_identity": "teacher",
  "gender": "男"
}
```

**Response `200 OK`**
```json
{
  "message": "個人資料更新成功",
  "data": {
    "id": 1,
    "name": "王大明",
    "email": "ming@campus.edu.tw",
    "role": "user",
    "campus_identity": "teacher",
    "gender": "男",
    "email_verified": true,
    "email_verified_at": "2026-10-21T12:00:00Z"
  }
}
```

---

#### 1.5 驗證校園 Email
- **端點** `POST /api/auth/verify-email`（公開）
- **請求** `{ "token": "<驗證連結中的驗證碼>" }`
- **成功** `200 OK`，回傳 `{ "message": "Email 驗證成功，現在可以報名活動了" }`。
- **錯誤** `400` 驗證碼無效，`409` 驗證碼已使用，`410` 驗證碼已過期。

#### 1.6 重寄驗證連結
- **端點** `POST /api/auth/resend-verification`（公開）
- **請求** `{ "email": "ming@campus.edu.tw" }`
- **成功** `202 Accepted`，回傳 `{ "message": "..." }`。相同寄送模式下，未註冊與已驗證的 Email 也會收到相同的通用訊息。成功產生新連結後，舊連結會失效。
- **錯誤** `400` Email 格式無效，`429` 超過重寄限制，`503` 寄送失敗。`429` 回應附 `Retry-After`。同一帳號須間隔至少 60 秒，每小時最多五次（含註冊時的連結）。
- 開發環境使用 `MAIL_TRANSPORT=console` 時，到後端主控台查看驗證連結。

---

### 2. 活動模組 (Events)

本節新增欄位為 `registration_opens_at`、`registration_closes_at`（TIMESTAMPTZ，目標 NOT NULL）及 `is_published`（BOOLEAN NOT NULL DEFAULT false），待資料庫遷移。建立與修改必須滿足 `registration_opens_at < registration_closes_at <= starts_at < ends_at`。時間輸入須帶時區，介面以 Asia/Taipei 顯示。既有資料由活動負責人確認，不得自動公開或捏造期間。


#### 2.1 取得所有活動列表
- **Endpoint**：`GET /api/events`
- **權限需求**：公開 (Public)
- **後端規則**：只回傳 `is_published = true`，依 `starts_at ASC, id ASC` 排序。

**Response `200 OK`**
```json
{
  "data": [
    {
      "id": 101,
      "title": "海大黑客松 2026",
      "description": "全校軟體競賽",
      "location": "電資大樓 302",
      "starts_at": "2026-11-20T09:00:00Z",
      "ends_at": "2026-11-20T18:00:00Z",
      "registration_opens_at": "2026-10-20T00:00:00Z",
      "registration_closes_at": "2026-11-19T09:00:00Z",
      "is_published": true,
      "created_at": "2026-10-19T08:00:00Z"
    }
  ]
}
```

---

#### 2.2 取得單一活動詳細資訊
- **公開性檢查**：不存在或未公開均回傳 404 與 `{"error":"找不到該活動"}`。此公開端點不提供草稿預覽。
- **Endpoint**：`GET /api/events/{id}`
- **權限需求**：公開 (Public)
- **Path Parameter**：`id` (INTEGER) - 活動編號

**Response `200 OK`**
```json
{
  "id": 101,
  "title": "海大黑客松 2026",
  "description": "全校軟體競賽",
  "location": "電資大樓 302",
  "starts_at": "2026-11-20T09:00:00Z",
  "ends_at": "2026-11-20T18:00:00Z",
  "registration_opens_at": "2026-10-20T00:00:00Z",
  "registration_closes_at": "2026-11-19T09:00:00Z",
  "is_published": true,
  "created_at": "2026-10-19T08:00:00Z"
}
```

:::warning
**常見錯誤：**
- `404 Not Found`：`{"error": "找不到該活動"}`
:::

---

#### 2.3 新增活動
- **活動負責人**：後端將已驗證登入者的 ID 寫入 `events.manager_id`（INTEGER，外鍵參照 `users.id`），建立者即唯一負責人。Request Body 不接受指定負責人；若傳入 `manager_id`，後端忽略並使用登入者 ID。MVP 不提供轉移或指派其他負責人的 API。
- **Endpoint**：`POST /api/events`
- **權限需求**：`admin` 或 `event_manager`
- **後端規則**：驗證完整時間順序 `registration_opens_at < registration_closes_at <= starts_at < ends_at`；必填缺漏、無時區、不合法時間或非布林公開狀態回傳 400。

**Request Body**

| 欄位 | 型別 | 必填 | 說明與限制 |
| :--- | :--- | :---: | :--- |
| title | String | 是 | 活動名稱（上限 100 字元） |
| description | String | 是 | 活動內容說明 (TEXT) |
| location | String | 是 | 地點（上限 200 字元） |
| starts_at | ISO8601 String | 是 | 開始時間（須帶時區） |
| ends_at | ISO8601 String | 是 | 結束時間（須晚於開始時間） |
| registration_opens_at | ISO8601 String | 是 | 報名開始，須帶時區 |
| registration_closes_at | ISO8601 String | 是 | 報名截止，晚於開放且不晚於活動開始 |
| is_published | Boolean | 否 | 預設 false；發布時設 true |

```json
{
  "title": "海大黑客松 2026",
  "description": "全校軟體競賽",
  "location": "電資大樓 302",
  "starts_at": "2026-11-20T09:00:00Z",
  "ends_at": "2026-11-20T18:00:00Z",
  "registration_opens_at": "2026-10-20T00:00:00Z",
  "registration_closes_at": "2026-11-19T09:00:00Z",
  "is_published": true
}
```

**Response `201 Created`**
```json
{
  "message": "活動建立成功",
  "data": {
    "id": 101,
    "title": "海大黑客松 2026",
    "description": "全校軟體競賽",
    "location": "電資大樓 302",
    "starts_at": "2026-11-20T09:00:00Z",
    "ends_at": "2026-11-20T18:00:00Z",
    "registration_opens_at": "2026-10-20T00:00:00Z",
    "registration_closes_at": "2026-11-19T09:00:00Z",
    "is_published": true,
    "manager_id": 50,
    "created_at": "2026-10-21T12:00:00Z"
  }
}
```

:::warning
**常見錯誤：**
- `400 Bad Request`：`{"error": "活動結束時間必須晚於開始時間"}`
- `403 Forbidden`：`{"error": "權限不足，僅管理員或活動管理者可新增活動"}`
:::

---

#### 2.4 修改活動資訊
- **Endpoint**：`PUT /api/events/{id}`
- **權限需求**：`admin` 或 `event_manager`
- **Path Parameter**：`id` (INTEGER) - 活動編號
- **後端規則**：更新後須滿足 `registration_opens_at < registration_closes_at <= starts_at < ends_at`，否則回傳 400；活動管理者只能修改自己負責的活動。

**Request Body**（欄位同新增活動）

**Response `200 OK`**
```json
{
  "message": "活動更新成功",
  "data": {
    "id": 101,
    "title": "海大黑客松 2026（決賽）",
    "description": "全校軟體競賽決賽議程",
    "location": "電資大樓 302",
    "starts_at": "2026-11-20T09:00:00Z",
    "ends_at": "2026-11-20T19:00:00Z",
    "registration_opens_at": "2026-10-20T00:00:00Z",
    "registration_closes_at": "2026-11-19T09:00:00Z",
    "is_published": true,
    "created_at": "2026-10-21T12:00:00Z"
  }
}
```

---

#### 2.5 刪除活動
- **Endpoint**：`DELETE /api/events/{id}`
- **權限需求**：`admin` 或 `event_manager`
- **Path Parameter**：`id` (INTEGER) - 活動編號
- **後端規則**：資料庫外鍵關聯為 `NO ACTION`，若已有報名紀錄（含 `registered` 或 `cancelled`），直接刪除將引發外鍵衝突。後端需阻擋刪除並給予錯誤提示。

**Response `200 OK`**
```json
{
  "message": "活動已成功刪除"
}
```

:::warning
**常見錯誤：**
- `400 Bad Request`：`{"error": "該活動已有報名紀錄，無法刪除"}`
- `404 Not Found`：`{"error": "找不到該活動"}`
:::

---

#### 2.6 取得公開活動行事曆（US-12）

- 方法與路徑為 `GET /api/calendar.ics`。公開讀取，不送 JWT 或查詢參數。
- 成功回傳 HTTP 200、`text/calendar; charset=utf-8`、`Cache-Control: no-cache`。沒有公開活動時仍回傳零筆事件的 iCalendar 文件。
- 服務或資料庫讀取失敗時回傳 HTTP 500 或 503，`Cache-Control: no-store`，JSON 為 `{"error":"取得公開行事曆失敗"}`。
- 只匯出公開活動，保留單一活動 UID，日期以 UTC 表示。詳細欄位、文字序列化、快取及更新規則見 [US-12 SDD §2](us-12-sdd-revision.md#2-外部介面及-api-設計)。

### 3. 報名模組 (Registrations)

#### 3.1 報名指定活動
- **資格與時間檢查**：驗證登入後，於同一交易內確認校園 Email 已驗證、活動已公開，且 `registration_opens_at <= t < registration_closes_at`、`t < starts_at`，再寫入。後端鎖定活動設定後取得時間 `t`。Email 未驗證回 `403`。
- 未登入／無效憑證回傳 401；不存在／未公開回傳 404；尚未開放、已截止或已開始回傳 409 與對應中文原因，不得新增紀錄。取消後重報也須符合相同條件。
- 只有 COMMIT 成功才回傳 201；儲存失敗須回滾並回傳錯誤，不得顯示成功。MVP 狀態仍為 registered／cancelled，名額與候補屬進階需求。
- **Endpoint**：`POST /api/events/{id}/register`
- **權限需求**：需帶 Bearer Token
- **Path Parameter**：`id` (INTEGER) - 活動編號 (`event_id`)
- **後端規則**：
  - `user_id` 嚴格由後端自 Token 提取，不可由前端傳送。
  - **防重複報名**：檢查同一使用者在該活動是否已有 `status = 'registered'` 的有效報名紀錄；若有則退回 `409 Conflict`。
  - **取消後重報**：若先前歷史紀錄均為 `cancelled`，則允許報名，後端將**新增一筆獨立紀錄**（狀態為 `registered`），完整保留過往取消歷程。

**Request Body**：無需傳送

**Response `201 Created`**
```json
{
  "message": "報名成功",
  "data": {
    "id": 5001,
    "user_id": 1,
    "event_id": 101,
    "status": "registered",
    "registered_at": "2026-10-21T12:30:00Z"
  }
}
```

:::warning
**常見錯誤：**
- `404 Not Found`：`{"error": "找不到該活動"}`
- `409 Conflict`：`{"error": "您已報名過此活動，請勿重複報名"}`
:::

---

#### 3.2 查看自己的報名紀錄 (US-05)
- **Endpoint**：`GET /api/users/me/registrations`
- **權限需求**：需帶 Bearer Token
- **後端規則**：
  - 嚴格根據 Token 取得當前使用者編號，未登入者拒絕存取。
  - 回傳 `registered`、`cancelled` 及 `waitlisted` 紀錄。
  - US-12 增補 `event.is_published`。只有本人的已公開且 `registered` 紀錄附上 `event.description`。
  - **排序規則**：預設依 `registered_at DESC`，若報名時間相同則依 `id DESC` 排序。
  - 無報名紀錄時回傳空陣列 `[]`（不可回傳 null 或 404）。
  - 因資料庫目前尚無 `cancelled_at` 欄位，取消紀錄仍依照 `registered_at` 排序。

**Response `200 OK`**
```json
{
  "data": [
    {
      "id": 5002,
      "user_id": 1,
      "event_id": 101,
      "status": "registered",
      "registered_at": "2026-10-21T14:00:00Z",
      "event": {
        "title": "海大黑客松 2026",
        "location": "電資大樓 302",
        "starts_at": "2026-11-20T09:00:00Z",
        "ends_at": "2026-11-20T18:00:00Z",
        "is_published": true,
        "description": "校園程式設計交流活動"
      }
    },
    {
      "id": 5001,
      "user_id": 1,
      "event_id": 101,
      "status": "cancelled",
      "registered_at": "2026-10-21T12:30:00Z",
      "event": {
        "title": "海大黑客松 2026",
        "location": "電資大樓 302",
        "starts_at": "2026-11-20T09:00:00Z",
        "ends_at": "2026-11-20T18:00:00Z",
        "is_published": true
      }
    }
  ]
}
```

---

#### 3.3 取消本人報名（US-04）
- **端點** `DELETE /api/users/me/registrations/{id}`
- **權限** 需帶 Bearer Token。後端以 Token 的使用者編號查核報名歸屬，只有報名者本人可取消。
- **路徑參數** `id` 為報名紀錄編號（`registrations.id`），須為正整數。
- 活動開始前，使用者可取消自己仍為 `registered` 的報名，即使報名期間已截止。
- 取消成功後將 `status` 更新為 `cancelled`，並保留原報名紀錄。

此請求無需傳送 Request Body。

**Response `200 OK`**
```json
{
  "message": "取消報名成功",
  "data": {
    "id": 5002,
    "user_id": 1,
    "event_id": 101,
    "status": "cancelled",
    "registered_at": "2026-10-21T14:00:00Z"
  }
}
```

:::warning
**常見錯誤**
- `400 Bad Request` 表示報名紀錄編號無效。
- `401 Unauthorized` 表示缺少有效的 Bearer Token。
- `404 Not Found` 表示報名紀錄不存在、已取消或屬於其他使用者。
- `409 Conflict` 表示活動已開始，原報名狀態維持有效。
:::

---

#### 3.4 查看活動報名名單
- **活動歸屬檢查**：`event_manager` 僅可查看 `events.manager_id` 等於登入者 ID 的活動名單；其他活動回傳 403。`admin` 可查看所有活動。既有活動 `manager_id` 先保留 NULL，由團隊日後逐筆指定；未指定期間僅 `admin` 可查看名單。必須先通過角色及歸屬檢查，才可查詢或回傳名單。
- **Endpoint**：`GET /api/events/{id}/registrations`
- **權限需求**：`admin` 或 `event_manager`
- **Path Parameter**：`id` (INTEGER) - 活動編號 (`event_id`)
- **Query Parameter**：
  - `status` (String, 選填)：可過濾 `registered` 或 `cancelled`，未提供則回傳全部。
- **後端規則**：關聯 `users` 表取得成員資料，嚴禁回傳使用者的 `password_hash`。

**Response `200 OK`**
```json
{
  "event_id": 101,
  "total_count": 1,
  "data": [
    {
      "registration_id": 5002,
      "status": "registered",
      "registered_at": "2026-10-21T14:00:00Z",
      "user": {
        "id": 1,
        "name": "王小明",
        "email": "ming@campus.edu.tw",
        "campus_identity": "student",
        "gender": "男"
      }
    }
  ]
}
```

:::warning
**常見錯誤：**
- `403 Forbidden`：`{"error": "權限不足"}`
- `404 Not Found`：`{"error": "找不到該活動"}`
:::

---

### 4. 管理模組 (Administration)

這三支 API 都需要 Bearer Token，並依資料庫中的目前角色確認 `admin` 權限。缺少有效憑證或帳號不存在回 `401`，其他角色回 `403`。

#### 4.1 查詢使用者帳號
- **端點** `GET /api/admin/users`
- **查詢參數** `search` 選填，依姓名或 Email 比對，長度上限 100 字，超過回 `400`。未指定關鍵字時依帳號 ID 列出。
- **成功** `200 OK`，最多返回 50 筆，以 `has_more` 表示是否仍有符合條件的資料。

```json
{
  "data": [{ "id": 7, "name": "王小明", "email": "ming@campus.edu.tw", "role": "user", "campus_identity": "student" }],
  "has_more": false
}
```

#### 4.2 授予或撤銷活動管理者權限
- **端點** `PATCH /api/admin/users/{id}/role`
- **請求** `{ "role": "event_manager" }` 授予權限，或 `{ "role": "user" }` 撤銷權限。
- **成功** `200 OK`，回應包含 `previous_role`。角色實際變更時會一併建立異動紀錄。
- **錯誤** `400` 表示帳號編號或角色無效。`404` 表示帳號不存在或是不能由此 API 變更的系統管理員帳號。

```json
{
  "message": "已授予活動管理者權限",
  "data": { "id": 7, "name": "王小明", "email": "ming@campus.edu.tw", "role": "event_manager", "campus_identity": "student", "previous_role": "user" }
}
```

#### 4.3 查詢權限異動紀錄
- **端點** `GET /api/admin/role-changes`
- **成功** `200 OK`，回傳最近 20 筆權限異動，依 `changed_at`、`id` 由新到舊排列。

```json
{
  "data": [
    {
      "id": 1, "old_role": "user", "new_role": "event_manager", "changed_at": "2026-11-18T01:50:00.000Z",
      "operator": { "id": 99, "name": "系統管理員", "email": "admin@campus.edu.tw" },
      "target": { "id": 7, "name": "王小明", "email": "ming@campus.edu.tw" }
    }
  ]
}
```

## 2026-11-06 同步紀錄與驗收

US-07／UI-05 負責保存與驗證期間及公開設定；US-01 負責公開查詢過濾；US-03／UI-02 負責報名交易的資格檢查與成功／失敗提示。需測試未公開直連、開放前、開放當下、截止當下、已開始／結束、重複及併發報名、取消後重報與儲存失敗。欄位、遷移、前後端及驗收完成前不得標記需求完成。

相關文件：[SRD](https://hackmd.io/@6YiSxyaWSTqD_qKspqnyVg/BJzYtIqozg/edit)、[資料庫結構](https://hackmd.io/@willie941104/Hk85_-aszg)。


## 2026-11-15 活動負責人同步

新增 `events.manager_id INTEGER NULL REFERENCES users(id)`；新活動由後端綁定建立者，舊活動不推定負責人。既有資料庫須執行 `database/add_events_manager_id.sql`；全新資料庫使用更新後的 `database/schema.sql`。本次 US-08 本機修正涵蓋建立者綁定與名單歸屬檢查；各環境遷移尚待執行確認。查詢資料庫確認最新角色、名單回應格式、status 篩選與 UI-06 仍須另行完成，不代表 US-08 全部驗收通過。
