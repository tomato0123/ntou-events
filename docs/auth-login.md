# 註冊、登入與校園 Email 驗證（US-02／UI-03，本分支實作）

## 範圍

依 SRD US-02、UI-03、BFR-01、BFR-03、NFR-03、NFR-06 與 API 規格 1.1–1.4，把原本「依 Email 關鍵字給角色」的原型登入換成正式帳號功能：

- 校園 Email 註冊（限允許網域）、scrypt 密碼雜湊、角色固定為 `user`
- 驗證信連結（24 小時有效、只保存 SHA-256 摘要、使用一次）與重寄
- 以資料庫帳號登入，取得 JWT（7 天）
- 未完成 Email 驗證不可報名活動（US-03 報名交易內檢查，未驗證回 403 且不寫入）
- `GET／PATCH /api/users/me`
- 各頁頁首帳號區：登入／註冊、目前登入者、未驗證標示、登出；管理入口依目前角色顯示

**與 loginAndRegist 分支的關係**：小組另有 `loginAndRegist`（US-02＋UI-03）分支，尚未合併。本分支依使用者要求在目前版本上實作，但沿用該分支的契約以降低日後合併衝突：相同的 API 路徑與回應格式、相同的頁面檔名、相同的環境變數名稱，`database/add_auth_email_verification.sql` 與該分支**逐字相同**（其中 `email_verification_deliveries`、`email_verification_sources` 兩張節流表本分支未使用）。

## API

| API | 成功 | 錯誤 |
| --- | --- | --- |
| `POST /api/auth/register` `{name,email,password,campus_identity,gender?}` | 201 `{message, data:User, verification_email:{status:"console"\|"sent"\|"failed"}}` | 400 欄位／非校園網域、409 Email 已註冊、503 未設定允許網域 |
| `POST /api/auth/login` `{email,password}` | 200 `{message, token, user}` | 400 缺欄位、401 帳號或密碼錯誤（不區分帳號不存在） |
| `POST /api/auth/verify-email` `{token}` | 200 `{message}` | 400 無效、409 已使用、410 已過期 |
| `POST /api/auth/resend-verification` `{email}` | 202 泛化訊息（帳號不存在或已驗證也相同） | 400、429（`Retry-After`；60 秒冷卻、每小時 5 封）、503 寄送失敗 |
| `GET /api/users/me` | 200 User | 401 |
| `PATCH /api/users/me` `{name?,campus_identity?,gender?}` | 200 `{message, data:User}` | 400（含嘗試變更 id／role／email）、401 |

User：`id, name, email, role, campus_identity, gender, email_verified, email_verified_at`，不含 `password_hash`。Email 一律去空白並轉小寫，比對不分大小寫。

`verification_email.status` 為 `console` 時，註冊與重寄畫面會提示到後端主控台查看驗證連結。`sent` 代表已送出，`failed` 代表寄送失敗但帳號已建立。重寄提示依寄送模式回傳，未註冊與已驗證的 Email 也使用相同的 202 訊息。

## 資料庫

- 新資料庫：執行 `database/schema.sql`（已含以下變更）。
- 既有資料庫：**先備份**，再執行 `database/add_auth_email_verification.sql`（可重複執行）。
  - `users` 新增 `email_verified_at`（NULL＝未驗證；既有帳號一律視為未驗證）
  - 新增唯一索引 `users_email_normalized_unique`（`lower(trim(email))`）；若已有只差大小寫的重複 Email，遷移會中止且不做任何變更，須先人工處理
  - 新增 `email_verification_tokens`（以及兩張本分支未使用的節流表）
- 既有、沒有 `password_hash` 的舊帳號無法登入，須重新註冊或由管理者處理。

**第一位系統管理員**：註冊一律為一般使用者，需在資料庫手動設定（只做一次，執行前確認 Email）：

```sql
UPDATE users SET role = 'admin' WHERE email = 'your.name@mail.ntou.edu.tw';
```

之後的活動管理者權限都可在「權限管理」頁（UI-07）授予。

## 設定（server/.env）

| 變數 | 說明 |
| --- | --- |
| `JWT_SECRET` | 至少 32 字元的隨機密鑰；未設定時後端拒絕啟動。共用測試環境從原型登入切換時要換發，步驟見 [後端開發說明](../server/README.md#從原型登入切換共用測試環境)。 |
| `ALLOWED_CAMPUS_EMAIL_DOMAINS` | 允許註冊的網域，逗號分隔（含子網域）。**範例值 `mail.ntou.edu.tw,ntou.edu.tw` 須由小組確認**；未設定時註冊回 503 |
| `PUBLIC_APP_URL` | 驗證信連結的網站網址，須與實際開啟網頁的網址相同（預設 `http://127.0.0.1:<PORT>`） |
| `EMAIL_VERIFICATION_TTL_MINUTES` | 驗證連結有效分鐘數，預設 1440 |
| `MAIL_TRANSPORT` | `console`（預設）：**不寄出真實信件**，驗證連結印在後端主控台，註冊回應 `verification_email.status` 為 `console`。`smtp`：以 Nodemailer 經 SMTP 實際寄出，成功為 `sent`；需設定下列 `SMTP_*` 與 `MAIL_FROM`，設定缺漏或錯誤時為 `failed`（帳號仍建立，可之後重寄），不會改用 console。寄信服務與 US-09、US-11 共用（`server/mail-adapter.js`） |
| `SMTP_HOST`、`SMTP_PORT`、`SMTP_SECURE`、`SMTP_USER`、`SMTP_PASS`、`MAIL_FROM` | SMTP 伺服器、埠號（587／465）、是否 TLS 直連、登入帳號與密碼（或應用程式密碼）、寄件者。只寫在自己的 `server/.env`，不可提交；錯誤訊息與日誌會移除帳號與密碼。說明見 `server/.env.example` |

## 頁面

- `login.html`：登入後導回 `?return=` 指定的站內頁面（只允許本站 `.html`）。
- `register.html`：前端檢查必填、密碼 8–128 字元與確認一致；成功後顯示驗證連結取得方式，並提供重寄入口。
- `verify-email.html`：從信件 `#token=` 進入時，立即從網址移除驗證碼，按「確認驗證」才送出；另提供重寄表單。
- `account-nav.js`：各頁共用頁首帳號區，向 `GET /api/users/me` 取得目前使用者；`data-requires-role` 的連結（活動管理、權限管理）依目前角色顯示。
- 活動建立頁（UI-05）與權限管理頁（UI-07）改向 `/api/users/me` 取得**目前角色**，不再依 Token 內的舊角色判斷，授權／撤權不需重新登入即生效。UI-05 原型登入表單已移除，改為前往登入頁。

## 測試

```powershell
cd server
npm.cmd test          # 全部後端測試（含 tests/auth.test.js）
```

`tests/auth.test.js`（模擬資料）涵蓋 SRD US-02 測試方法：允許／不允許網域、重複 Email、錯誤密碼、無效／過期／已使用連結、重寄、未驗證不可報名且不新增紀錄、註冊無法取得管理權限。另以本機拋棄式 PostgreSQL 18 驗證實際 SQL 20 項（非 CI）、遷移套用於 UI-07 版舊資料庫（保留既有帳號）、大小寫重複 Email 時遷移中止不變更，並在瀏覽器完成「註冊→未驗證登入→驗證→升為管理員→建立活動→名單」端到端流程。CI 已加入遷移重複執行檢查。

## 限制

- 已支援 SMTP（`MAIL_TRANSPORT=smtp`），自動測試以替身取代郵件伺服器；尚未以小組正式 SMTP 帳號實際寄信驗證。正式校園網域待小組確認。
- 登出只清除本分頁 Token，已複製的 JWT 在到期前仍有效（同 loginAndRegist 的限制）。
- 未做登入嘗試次數限制；重寄節流以帳號為單位，未做來源 IP 節流。
- 首頁尚無報名按鈕（US-03 前端未完成）。後端報名 API 已檢查 Email 驗證、活動公開狀態與報名期間。
