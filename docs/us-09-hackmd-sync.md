# US-09 HackMD 同步內容（2026-12-16）

本檔整理 US-09（活動異動與下架通知、SMTP、NFR-07 重試）要更新到三份 HackMD 文件的內容。
每一段都標明「貼到哪一份文件、哪一節、取代或新增」，內容可直接複製貼上。

| 文件 | 網址 | 本次版次 |
|---|---|---|
| SRD | https://hackmd.io/CnRBfQYtSiGrFRVCkqUV4g | 1.4 → 1.5 |
| 資料庫結構 | https://hackmd.io/@willie941104/Hk85_-aszg | 新增 2026-12-16 變更紀錄 |
| API 規格 | https://hackmd.io/@MvN6OQCHTqSE0n5gr-LC6Q/HynRAW6iGe | v2.3 → v2.4 |

注意事項：

- 本檔依 2026-12-16 讀取的線上版本撰寫（SRD v1.4、API v2.3、資料庫文件 2026-11-16）。貼上前請確認線上文件沒有其他人的新修改。
- 以下內容只描述 US-09 分支的實作；US-09 尚未合併到 main，各環境資料庫也須自行執行 `database/add_notifications.sql`。
- SMTP 實際寄信尚未以小組正式帳號驗證（自動測試以替身取代郵件伺服器）。

---

## 一、SRD（https://hackmd.io/CnRBfQYtSiGrFRVCkqUV4g）

### 1-1 版次變更記錄：在表格最後新增一列

````markdown
| 1.5 | 定稿 AFR-01 活動異動通知（核心欄位、下架通知、站內通知＋Email、通知對象）；補充 US-09 故事卡片、NFR-07 重試規則、UI-05 通知狀態、通知頁與 US-09 追溯表。 | 2026-12-16 |
````

並將「最後修訂日期」改為 `2026-12-16`。

### 1-2 2.2 系統架構與實作方案：在架構圖說明段落之後新增

````markdown
#### Email 與活動異動通知架構（US-09，2026-12-16）

```text
活動負責人 ──PUT /api/events/{id}──▶ 後端（Express）
                                      │
              ┌──────────── 同一個資料庫交易 ────────────┐
              │ 1. 鎖定活動（SELECT … FOR UPDATE）          │
              │ 2. 更新活動                                 │
              │ 3. 判斷是否通知（公開狀態＋核心欄位）       │
              │ 4. 寫入站內通知 notifications               │
              │ 5. 寫入 Email 待寄佇列 notification_emails │
              │ 6. US-11 候補遞補                           │
              └──────────────── COMMIT ─────────────────────┘
                                      │（交易外）
                                      ▼
              通知模組：認領待寄信件（SKIP LOCKED）→ 寄信服務 mail-adapter
                                      │
                    ┌─────────────────┴─────────────────┐
              MAIL_TRANSPORT=smtp                MAIL_TRANSPORT=console
              Nodemailer → SMTP 伺服器           印在後端主控台（開發用）
              成功 sent／失敗退避重試             記為 logged（不算寄出）
                                      ▲
              背景重試排程（每分鐘）：重寄到期信件，1／5／15／60 分鐘，5 次後 failed
```
````

- **寄信服務（`server/mail-adapter.js`）**：US-02 驗證信、US-09 通知、US-11 遞補信共用。`MAIL_TRANSPORT=smtp` 以 Nodemailer 寄出；`console` 為開發模式。設定錯誤時寄信失敗，不假裝成功、不自動改用 console；錯誤訊息移除 SMTP 帳號與密碼。
- **通知模組（`server/notification-service.js`）**：依 AFR-01 判斷是否通知、寫入站內通知與待寄佇列、寄送與重試、提供寄送狀態與手動重試。
- **Outbox（待寄佇列）**：站內通知與待寄信件和活動修改在同一交易內寫入，修改成功就一定有通知紀錄，修改失敗就都不會留下。
- **交易與外部服務的界線**：連線 SMTP 一律在交易提交之後，外部服務的延遲或失敗不會鎖住活動資料，也不會使已保存的修改復原（NFR-07）。
- **背景重試**：後端啟動後每分鐘處理到期的待寄信件；多個後端同時執行時，以 `FOR UPDATE SKIP LOCKED` 與 5 分鐘租約避免同一封信重複寄出。

**設計理由**：若在交易內直接寄信，SMTP 逾時會拉長鎖定時間，寄送成功但交易復原時也會寄出錯誤內容；若交易提交後才寫通知，伺服器在兩步之間停止就會漏通知。Outbox 同時避免這兩種情況。

### 1-3 4.3 進階使用者故事：在表格之後新增 US-09 故事卡片

表格中 NTOU-US-09 那一列維持不變。在表格之後新增：

````markdown
#### NTOU-US-09 修改活動並通知已報名者

- **故事：** 作為活動管理者，我能修改活動資訊並通知已報名者，以便讓參與者掌握最新資訊。
- **註記：**
  - 只有活動負責管理者與系統管理員可以修改活動；後端驗證目前權限與活動負責關係。
  - 已發布活動的活動名稱、開始時間、結束時間或活動地點有實際變更時，系統發送「活動異動」通知；同一時間點僅時區表示方式不同，不視為變更。
  - 已發布活動改為未發布（下架）時，系統發送「活動下架」通知。下架不等於取消活動，不變更任何報名或候補紀錄。
  - 未發布活動的編輯、首次發布、重新發布，以及說明、分類、報名期間、名額等非核心資訊的修改，不發送通知。
  - 通知對象為修改當下的正式報名者與候補者，不包含已取消報名者；每位使用者每次修改只收到一則通知與一封 Email。同時修改多個核心欄位時整合為一則；下架同時修改核心欄位時只發下架通知。
  - 通知同時以站內通知及 Email 發送。活動修改與通知紀錄在同一交易內保存；Email 在保存後寄出，寄送失敗不影響已保存的修改，並依 NFR-07 重試。
  - 修改名額造成候補遞補時，先通知修改當下的名單，遞補者另收到 AFR-03 的遞補通知。
- **測試方法：**
  - 分別修改已發布活動的名稱、開始時間、結束時間、地點，確認正式報名者與候補者收到站內通知與 Email，已取消者與未報名者沒有收到。
  - 同時修改多個核心欄位，確認每人只收到一則整合通知。
  - 將已發布活動下架，並另測下架同時修改地點，確認每人只收到一則下架通知，報名狀態不變。
  - 修改未發布活動、首次發布、重新發布、只修改非核心欄位或送出相同內容，確認沒有通知。
  - 模擬 Email 寄送失敗，確認活動修改仍成功、系統記錄錯誤並自動重試，達上限後可由負責人手動重新寄送。
  - 模擬通知寫入失敗，確認活動修改整筆復原。
  - 以非負責人修改活動、查看寄送狀態或讀取他人通知，確認遭拒絕。
- **對應需求：** AFR-01、NFR-04、NFR-07、UI-05、UI-09。
````

### 1-4 5.1.5 UI-05 活動建立與編輯：取代「主要元件」與「操作方式」兩行

````markdown
**主要元件：** 活動名稱、說明、地點、活動時間、報名期間、公開狀態、儲存按鈕；編輯模式另有「異動通知 Email」寄送狀態區與「重新寄送失敗的通知信」按鈕。  
**操作方式：** 管理者填寫活動資料並送出。系統檢查必填欄位及時間設定，成功後儲存活動，失敗時顯示錯誤訊息。修改已發布活動的核心資訊或下架活動時，儲存成功訊息會顯示通知類型（活動異動／活動下架）、通知人數及 Email 寄送結果；寄送狀態區列出已寄出、等待重試、失敗數量與失敗原因（不顯示收件者 Email），有失敗時負責人可手動重新寄送。開發模式（未設定 SMTP）顯示「僅印在主控台、未實際寄出」，不得顯示為已寄出。
````

### 1-5 5.1 Wireframe：在 5.1.8 之後新增 5.1.9 UI-09 我的通知

> 編號 UI-09 為本次提議，請小組確認是否採用此編號。

````markdown
#### 5.1.9 UI-09 我的通知

```text
┌──────────────────────────────────────────────────────────────┐
│ 海大活動報名系統       活動列表　我的活動　通知(2)　登出     │
├──────────────────────────────────────────────────────────────┤
│ 我的通知                                  [全部標為已讀]     │
│ ┌──────────────────────────────────────────────────────────┐ │
│ │ ● 活動異動：海洋講座                                     │ │
│ │ 你報名的活動「海洋講座」資訊已更新。                     │ │
│ │ 活動地點：電資大樓 302 → 體育館                          │ │
│ │ 2026/12/09 14:00　未讀　[標為已讀]                       │ │
│ ├──────────────────────────────────────────────────────────┤ │
│ │ 活動下架：校園導覽                                       │ │
│ │ 你報名的活動「校園導覽」已由主辦者下架……                 │ │
│ │ 2026/12/08 10:00　已讀                                   │ │
│ └──────────────────────────────────────────────────────────┘ │
└──────────────────────────────────────────────────────────────┘
```

**介面用途：** 讓使用者查看活動異動與下架的站內通知。  
**使用者角色：** 已登入使用者。  
**主要元件：** 頁首通知連結與未讀數量、通知列表（標題、內容、時間、已讀狀態）、標為已讀及全部標為已讀按鈕。  
**操作方式：** 使用者點選頁首「通知」進入列表，由新到舊顯示本人最近 50 則通知，可單則或全部標為已讀。使用者只能看到本人的通知。  
**對應介面：** UI-09。
````

### 1-6 6.2 進階功能需求：取代 AFR-01 那一列

````markdown
| AFR-01 | 活動異動通知 | 活動管理者、系統管理員 | 當已發布活動的活動名稱、開始時間、結束時間或活動地點發生變更，或活動由已發布狀態轉為未發布狀態時，系統應自動透過站內通知及 Email 通知該活動的正式報名者與候補者，不包含已取消報名者。未發布活動的編輯及其他非核心資訊的修改，不觸發活動異動通知。 |
````

### 1-7 7.1 使用性、安全性與可靠性：取代 NFR-07 那一列

````markdown
| NFR-07 | 外部服務可靠性 | Email 及 Google 服務發生錯誤時，系統應保留核心報名結果，並提供錯誤狀態與必要的重試機制。活動異動通知 Email 須於活動修改的資料庫交易提交後才寄送；寄送失敗不得使活動修改復原，系統應保存失敗原因與嘗試次數，於 1、5、15、60 分鐘後自動重試，第 5 次仍失敗時標為失敗，並允許活動負責管理者查看寄送狀態及手動重新寄送。同一封通知信不得因多個重試程序同時執行而重複寄出。未設定或設定錯誤的寄信服務不得回報為寄送成功，錯誤訊息與紀錄不得包含 SMTP 密碼等憑證。 |
````

### 1-8 新增 9. US-09 需求追溯與測試案例

SRD 目前沒有整份追溯矩陣，以下作為新增章節（放在第 8 章之後），並在目錄加入 `9. [US-09 需求追溯與測試案例](#section9)`。

````markdown
<a id="section9"></a>

## 9. US-09 需求追溯與測試案例（2026-12-16）

### 9.1 追溯表

| 使用者故事 | 功能需求 | 非功能需求 | 介面 | API | 資料表 | 測試 |
| --- | --- | --- | --- | --- | --- | --- |
| NTOU-US-09 | AFR-01 | NFR-04、NFR-06、NFR-07 | UI-05、UI-09 | PUT /api/events/{id}、GET /api/users/me/notifications、PATCH /api/users/me/notifications/{id}/read、PATCH /api/users/me/notifications/read-all、GET /api/manage/events/{id}/notification-emails、POST /api/manage/events/{id}/notification-emails/retry | notifications、notification_emails | TC-09-01～TC-09-20 |

### 9.2 測試案例

| 編號 | 測試案例 | 預期結果 |
| --- | --- | --- |
| TC-09-01 | 修改已發布活動名稱 | 正式與候補報名者收到一則「活動異動」站內通知與 Email |
| TC-09-02 | 修改已發布活動開始或結束時間 | 同上，內容以台北時間列出原本與修改後時間 |
| TC-09-03 | 修改已發布活動地點 | 同上 |
| TC-09-04 | 已發布活動下架 | 收到「活動下架」通知，內容說明不是取消；報名狀態不變 |
| TC-09-05 | 修改未發布活動的核心資訊 | 不發送通知 |
| TC-09-06 | 首次發布、重新發布活動 | 不發送通知 |
| TC-09-07 | 只修改說明、分類、報名期間或名額 | 不發送通知 |
| TC-09-08 | 送出相同內容，或同一時間點改用不同時區寫法 | 不發送通知 |
| TC-09-09 | 同時修改多個核心欄位 | 每人一則整合通知、一封 Email |
| TC-09-10 | 活動有正式報名者與候補者 | 兩者都收到 |
| TC-09-11 | 活動有已取消報名者與未報名者 | 都不收到 |
| TC-09-12 | SMTP 寄送成功與失敗 | 成功記為已寄出；失敗記錄錯誤原因（不含密碼） |
| TC-09-13 | SMTP 寄送失敗 | 活動修改仍成功保存 |
| TC-09-14 | 持續寄送失敗 | 依 1、5、15、60 分鐘重試，第 5 次失敗標為失敗 |
| TC-09-15 | 負責人手動重新寄送 | 失敗信件重新寄出；非負責人遭拒絕 |
| TC-09-16 | 通知寫入失敗 | 活動修改整筆復原，不寄信 |
| TC-09-17 | 讀取或標記他人通知、非負責人查看寄送狀態 | 分別回傳 404、403；未登入 401 |
| TC-09-18 | 增加名額同時修改地點 | 修改當下名單收到異動通知；遞補者另收到遞補通知 |
| TC-09-19 | US-02 驗證信、US-11 遞補信改用共用 SMTP | 原有行為不變 |
| TC-09-20 | 下架同時修改核心資訊 | 每人只收到一則下架通知 |
````

---

## 二、資料庫結構（https://hackmd.io/@willie941104/Hk85_-aszg）

### 2-1 「尚未納入目前資料表的需求」：從清單移除「通知」

原句改為：

````markdown
名額與候補、出席紀錄、權限變更稽核、Google Calendar 同步及地圖所需資料。
````

> 名額與候補（US-11）、出席紀錄（US-10）、權限變更稽核（UI-07）若已由其他組員同步，請一併移除；本次只處理「通知」。

### 2-2 在「registrations：報名紀錄資料表」之後新增兩節

````markdown
## notifications：站內通知資料表（2026-12-16，US-09）

用來保存活動異動與活動下架的站內通知。每次修改活動，每位收件者最多一則。

| 欄位名稱 | 資料型別 | 說明 | 設計規則/實際設定核對狀態 |
|---|---|---|---|
| `id` | INTEGER | 通知編號 | 主鍵，GENERATED ALWAYS AS IDENTITY |
| `user_id` | INTEGER | 收件者 | NOT NULL；外鍵 `notifications_user_id_fkey` 參照 `users.id` |
| `event_id` | INTEGER | 相關活動 | NOT NULL；外鍵 `notifications_event_id_fkey` 參照 `events.id` |
| `type` | VARCHAR(30) | 通知類型 | NOT NULL；CHECK `notifications_type_check`：只允許 `event_updated`、`event_unpublished` |
| `title` | VARCHAR(200) | 通知標題 | NOT NULL，例如「活動異動：海洋講座」 |
| `message` | TEXT | 通知內容 | NOT NULL，多行純文字，列出「原本 → 修改後」 |
| `created_at` | TIMESTAMPTZ | 建立時間 | NOT NULL DEFAULT NOW() |
| `read_at` | TIMESTAMPTZ | 已讀時間 | 可為 NULL；NULL 表示未讀 |

### 通知類型值

| 值 | 說明 |
|---|---|
| `event_updated` | 已發布活動的名稱、開始時間、結束時間或地點變更 |
| `event_unpublished` | 已發布活動改為未發布（下架）；不是取消活動，不變更報名紀錄 |

### 索引

| 索引 | 欄位 | 用途 |
|---|---|---|
| `notifications_user_created` | `(user_id, created_at DESC, id DESC)` | 我的通知列表 |
| `notifications_user_unread` | `(user_id) WHERE read_at IS NULL` | 未讀數量 |
| `notifications_event` | `(event_id)` | 查詢活動的寄送狀態 |

## notification_emails：Email 待寄佇列（2026-12-16，US-09）

每則站內通知對應一封 Email。與通知在同一交易內寫入，交易提交後才寄出；寄送失敗依 NFR-07 重試。

| 欄位名稱 | 資料型別 | 說明 | 設計規則/實際設定核對狀態 |
|---|---|---|---|
| `id` | INTEGER | 待寄信件編號 | 主鍵，GENERATED ALWAYS AS IDENTITY |
| `notification_id` | INTEGER | 對應的站內通知 | NOT NULL、UNIQUE；外鍵參照 `notifications.id` |
| `status` | VARCHAR(20) | 寄送狀態 | NOT NULL DEFAULT `pending`；CHECK `notification_emails_status_check`：`pending`、`sent`、`logged`、`failed` |
| `attempts` | INTEGER | 已嘗試次數 | NOT NULL DEFAULT 0；CHECK ≥ 0；上限 5 次 |
| `last_error` | TEXT | 最後一次失敗原因 | 可為 NULL；寫入前移除 SMTP 帳號與密碼 |
| `next_attempt_at` | TIMESTAMPTZ | 下次可嘗試時間 | NOT NULL DEFAULT NOW()；認領時延後 5 分鐘作為租約 |
| `sent_at` | TIMESTAMPTZ | 寄出或記錄時間 | 可為 NULL |
| `created_at` | TIMESTAMPTZ | 建立時間 | NOT NULL DEFAULT NOW() |

### 寄送狀態值

| 值 | 說明 |
|---|---|
| `pending` | 待寄，或失敗後等待重試（第 1～4 次失敗後分別等待 1、5、15、60 分鐘） |
| `sent` | 已經由 SMTP 寄出 |
| `logged` | 開發模式（`MAIL_TRANSPORT=console`），只印在後端主控台，**不算已寄出** |
| `failed` | 嘗試 5 次仍失敗；活動負責人可手動重新寄送（重設為 `pending`、次數歸零） |

### 索引

| 索引 | 欄位 | 用途 |
|---|---|---|
| `notification_emails_due` | `(next_attempt_at, id) WHERE status = 'pending'` | 重試排程只掃描待寄信件 |

收件 Email 不另外保存，寄送時從 `users.email` 讀取最新值。
````

### 2-3 「資料表關聯與唯一限制」：新增以下項目

````markdown
- `notifications.user_id` → `users.id`、`notifications.event_id` → `events.id`（預設 NO ACTION）。
- `notification_emails.notification_id` → `notifications.id`，並設 UNIQUE：一則通知最多一封 Email。
- 通知對象在同一交易內由 `registrations` 查出：`status IN ('registered', 'waitlisted')`，以 `SELECT DISTINCT user_id` 避免同一使用者重複；已取消報名者不通知。
````

### 2-4 ER 圖（可選）

線上文件目前沒有 ER 圖。若要加入，可使用以下 Mermaid（只列與 US-09 相關的表與欄位）：

````markdown
```mermaid
erDiagram
    users ||--o{ registrations : "報名"
    events ||--o{ registrations : "被報名"
    users ||--o{ notifications : "收到"
    events ||--o{ notifications : "相關"
    notifications ||--o| notification_emails : "對應一封"

    users { integer id PK
            varchar email }
    events { integer id PK
             integer manager_id FK
             boolean is_published }
    registrations { integer id PK
                    integer user_id FK
                    integer event_id FK
                    varchar status }
    notifications { integer id PK
                    integer user_id FK
                    integer event_id FK
                    varchar type
                    timestamptz read_at }
    notification_emails { integer id PK
                          integer notification_id FK "UNIQUE"
                          varchar status
                          integer attempts
                          timestamptz next_attempt_at }
```
````

### 2-5 遷移說明：新增一段（可放在「結構核對結果與後續驗證」）

````markdown
### US-09 通知資料表遷移（2026-12-16）

- 新資料庫：`database/schema.sql` 已包含 `notifications` 與 `notification_emails`。
- 既有資料庫：先備份，再執行 `database/add_notifications.sql`。可重複執行，只新增資料表與索引；對已建立舊版 US-09 資料表的資料庫，會以 `DROP CONSTRAINT IF EXISTS` 再 `ADD CONSTRAINT` 放寬類型與狀態限制（只增加允許值，既有資料一定符合）。不修改既有活動、報名、使用者或通知資料。
- 已驗證（本機拋棄式 PostgreSQL 18）：空白資料庫建立、CI 遷移順序重複執行、舊版 US-09 資料表升級後接受 `event_unpublished` 與 `logged` 且拒絕其他值。各組員的資料庫須自行執行。
````

### 2-6 「文件與資料庫變更紀錄」：新增一列

````markdown
| 2026-12-16 | 新增 notifications、notification_emails（US-09 活動異動與下架通知、Email 待寄佇列與重試狀態）；從「尚未納入」移除通知 | US-09 分支新增 database/add_notifications.sql 與 schema.sql 對應段落；本機拋棄式資料庫已驗證，main 與其他組員的資料庫待合併後執行 |
````

---

## 三、API 規格（https://hackmd.io/@MvN6OQCHTqSE0n5gr-LC6Q/HynRAW6iGe）

### 3-1 版本資訊

版本改為 `v2.4`，更新日期改為 `2026-12-16`。

### 3-2 「一、API 端點總覽」：在表格最後新增

> 請依線上總覽表的欄位調整；以下假設欄位為「模組／方法／端點／權限／說明」。

````markdown
| 通知 | GET | `/api/users/me/notifications` | 已登入 | 取得本人站內通知（US-09） |
| 通知 | PATCH | `/api/users/me/notifications/{id}/read` | 已登入 | 將本人一則通知標為已讀 |
| 通知 | PATCH | `/api/users/me/notifications/read-all` | 已登入 | 將本人所有通知標為已讀 |
| 通知 | GET | `/api/manage/events/{id}/notification-emails` | 活動負責人、`admin` | 查看活動通知 Email 寄送狀態 |
| 通知 | POST | `/api/manage/events/{id}/notification-emails/retry` | 活動負責人、`admin` | 重新寄送失敗的通知 Email |
````

### 3-3 2.4 修改活動資訊：在 Response 之後新增「US-09 補充」

````markdown
**US-09 補充（2026-12-16）：活動異動與下架通知**

- **通知規則（AFR-01）**：依修改前後的 `is_published` 判斷。
  - 未公開 → 未公開、未公開 → 公開：不通知。
  - 公開 → 公開：`title`、`starts_at`、`ends_at`、`location` 有實際變更才發 `event_updated`（時間以時間點比較）。
  - 公開 → 未公開：發 `event_unpublished`；同時改核心欄位也只發這一則。
- **通知對象**：修改當下 `registered` 與 `waitlisted` 的使用者，不含 `cancelled`；每人一則。
- **一致性**：活動修改、站內通知與 Email 待寄紀錄在同一交易內寫入；通知寫入失敗時整筆復原並回傳錯誤（資料庫無法連線為 503，其他為 500）。Email 在提交後寄出，寄送失敗不影響 200 回應。
- **Response `200 OK`**：`data` 除活動欄位外另含下列欄位。

| 欄位 | 型別 | 說明 |
| :--- | :--- | :--- |
| `changed_fields` | string[] | 有實際變更的核心欄位，可能為空陣列 |
| `notification_type` | string \| null | `event_updated`、`event_unpublished`；未發送為 `null` |
| `notified_count` | integer | 寫入站內通知的人數 |
| `email` | object \| null | 提交後立即寄送的結果；未發送通知為 `null` |
| `email.attempted` | integer | 本次嘗試寄送數 |
| `email.sent` | integer | 經 SMTP 實際寄出數 |
| `email.logged` | integer | 開發模式只印在主控台、未實際寄出數 |
| `email.retrying` | integer | 本次失敗、稍後自動重試數 |
| `email.failed` | integer | 已達重試上限數 |
| `email.error` | string | 只在寄送流程暫時無法連線資料庫時出現：「暫時無法寄送 Email，系統會稍後重試」 |

```json
{
  "message": "活動更新成功",
  "data": {
    "id": 101,
    "title": "海大黑客松 2026（決賽）",
    "location": "體育館",
    "is_published": true,
    "changed_fields": ["location"],
    "notification_type": "event_updated",
    "notified_count": 12,
    "email": { "attempted": 12, "sent": 11, "logged": 0, "retrying": 1, "failed": 0 }
  }
}
```

:::warning
**常見錯誤：**
- `400 Bad Request`：欄位缺漏、時間順序錯誤、編號不合法。
- `401 Unauthorized`：未登入或 Token 失效。
- `403 Forbidden`：非活動負責管理者。
- `404 Not Found`：活動不存在。
- `409 Conflict`：名額少於目前正式報名人數（US-11）。
:::
````

### 3-4 二、API 詳細規格：在「4. 管理模組」之後新增「5. 通知模組」

````markdown
### 5. 通知模組 (Notifications)（2026-12-16，US-09）

所有通知端點皆需登入（`Authorization: Bearer <token>`），並回傳 `Cache-Control: no-store`。錯誤回應沿用統一格式 `{ "error": "錯誤訊息" }`。

#### 5.1 取得本人通知

- **Endpoint**: `GET /api/users/me/notifications`
- **權限需求**: 已登入使用者
- **後端規則**: 只回傳本人的通知，由新到舊最多 50 則；`unread_count` 為本人所有未讀數。

**Response `200 OK`**
```json
{
  "unread_count": 1,
  "data": [
    {
      "id": 3,
      "event_id": 101,
      "type": "event_updated",
      "title": "活動異動：海洋講座",
      "message": "你報名的活動「海洋講座」資訊已更新。\n活動地點：電資大樓 302 → 體育館",
      "created_at": "2026-12-09T06:00:00.000Z",
      "read_at": null
    }
  ]
}
```

:::warning
**常見錯誤：**
- `401 Unauthorized`：未登入或 Token 失效。
:::

---

#### 5.2 將一則通知標為已讀

- **Endpoint**: `PATCH /api/users/me/notifications/{id}/read`
- **權限需求**: 已登入使用者（只能標記本人的通知）
- **Path Parameter**: `id` (INTEGER)，通知編號
- **後端規則**: 已讀過的通知不更新已讀時間；他人的通知與不存在的通知一律回傳 404，不透露通知是否存在。

**Response `200 OK`**
```json
{
  "message": "通知已標為已讀",
  "data": { "id": 3, "event_id": 101, "type": "event_updated", "title": "活動異動：海洋講座",
            "message": "…", "created_at": "2026-12-09T06:00:00.000Z", "read_at": "2026-12-09T07:00:00.000Z" }
}
```

:::warning
**常見錯誤：**
- `400 Bad Request`：通知編號不合法。
- `401 Unauthorized`：未登入。
- `404 Not Found`：`{"error": "找不到該通知"}`（不存在或不是本人的通知）。
:::

---

#### 5.3 將所有通知標為已讀

- **Endpoint**: `PATCH /api/users/me/notifications/read-all`
- **權限需求**: 已登入使用者

**Response `200 OK`**
```json
{ "message": "已將所有通知標為已讀", "data": { "updated": 2 } }
```

:::warning
**常見錯誤：**
- `401 Unauthorized`：未登入。
:::

---

#### 5.4 查看活動通知 Email 寄送狀態

- **Endpoint**: `GET /api/manage/events/{id}/notification-emails`
- **權限需求**: 該活動負責管理者或 `admin`
- **Path Parameter**: `id` (INTEGER)，活動編號
- **後端規則**: 依目前角色與 `events.manager_id` 檢查權限。失敗清單最多 100 筆，只含使用者姓名、嘗試次數與錯誤原因，不含收件者 Email；錯誤原因已移除 SMTP 帳號與密碼。

**Response `200 OK`**
```json
{
  "data": {
    "pending": 0,
    "sent": 11,
    "logged": 0,
    "failed": 1,
    "failures": [
      { "id": 5, "user_name": "小明", "attempts": 5, "last_error": "SMTP 寄送失敗（535）：Invalid login" }
    ]
  }
}
```

| 欄位 | 說明 |
| :--- | :--- |
| `pending` | 待寄或等待自動重試 |
| `sent` | 已經由 SMTP 寄出 |
| `logged` | 開發模式只印在主控台、未實際寄出 |
| `failed` | 嘗試 5 次仍失敗 |

:::warning
**常見錯誤：**
- `400 Bad Request`：活動編號不合法。
- `401 Unauthorized`：未登入。
- `403 Forbidden`：不是該活動的負責管理者。
- `404 Not Found`：活動不存在。
:::

---

#### 5.5 重新寄送失敗的通知 Email

- **Endpoint**: `POST /api/manage/events/{id}/notification-emails/retry`
- **權限需求**: 該活動負責管理者或 `admin`
- **Path Parameter**: `id` (INTEGER)，活動編號
- **Request Body**: 無
- **後端規則**: 將該活動 `failed` 的信件重設為 `pending`、嘗試次數歸零並立即寄送；沒有失敗信件時 `requeued` 為 0、`delivery` 為 `null`。

**Response `200 OK`**
```json
{
  "message": "已重新寄送 1 封失敗的通知信",
  "data": {
    "requeued": 1,
    "delivery": { "attempted": 1, "sent": 1, "logged": 0, "retrying": 0, "failed": 0 },
    "status": { "pending": 0, "sent": 12, "logged": 0, "failed": 0, "failures": [] }
  }
}
```

:::warning
**常見錯誤：**
- `400 Bad Request`：活動編號不合法。
- `401 Unauthorized`：未登入。
- `403 Forbidden`：不是該活動的負責管理者。
- `404 Not Found`：活動不存在。
:::
````

### 3-5 新增同步紀錄段落（放在文件最後）

````markdown
## 2026-12-16 US-09 活動異動通知規格補充

- 新增「5. 通知模組」五個端點，並補充 2.4 的通知規則與回應欄位。
- Email 寄送設定：`MAIL_TRANSPORT=console`（開發，記為 `logged`）或 `smtp`（`SMTP_HOST`、`SMTP_PORT`、`SMTP_SECURE`、`SMTP_USER`、`SMTP_PASS`、`MAIL_FROM`）。設定錯誤時寄送失敗，不回報成功；回應與紀錄不含 SMTP 密碼。
- 1.1 註冊的 `verification_email.status` 在 `MAIL_TRANSPORT=smtp` 且寄出成功時為 `sent`，設定錯誤或寄送失敗時為 `failed`。
- 實作與驗證狀態：US-09 分支已實作，後端自動測試與本機拋棄式 PostgreSQL 驗證通過；尚未合併 main，尚未以正式 SMTP 帳號實際寄信驗證。
````
