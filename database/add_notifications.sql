-- 既有資料庫升級：新增活動異動通知（US-09、AFR-01、NFR-07）
-- 活動管理者修改活動的名稱、時間或地點時，系統為每位正式與候補報名者寫入一則站內通知，
-- 並排入一封待寄 Email；寄送失敗會自動重試。
-- 新資料庫請直接執行 schema.sql，不需要執行本檔。
-- 本檔可重複執行；只新增資料表與索引，不修改既有活動、報名或使用者資料。
-- 執行前請先備份資料庫。
BEGIN;

-- 站內通知；read_at 為 NULL 表示未讀
CREATE TABLE IF NOT EXISTS public.notifications (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id INTEGER NOT NULL,
    event_id INTEGER NOT NULL,
    type VARCHAR(30) NOT NULL,
    title VARCHAR(200) NOT NULL,
    message TEXT NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL
        DEFAULT CURRENT_TIMESTAMP,
    read_at TIMESTAMP WITH TIME ZONE,

    CONSTRAINT notifications_user_id_fkey
        FOREIGN KEY (user_id) REFERENCES public.users (id),
    CONSTRAINT notifications_event_id_fkey
        FOREIGN KEY (event_id) REFERENCES public.events (id),
    CONSTRAINT notifications_type_check
        CHECK (type IN ('event_updated'))
);

-- 「我的通知」依時間由新到舊列出
CREATE INDEX IF NOT EXISTS notifications_user_created
    ON public.notifications (user_id, created_at DESC, id DESC);

-- 計算未讀數量
CREATE INDEX IF NOT EXISTS notifications_user_unread
    ON public.notifications (user_id)
    WHERE read_at IS NULL;

-- 活動負責人查詢 Email 寄送狀態
CREATE INDEX IF NOT EXISTS notifications_event
    ON public.notifications (event_id);

-- Email 待寄佇列：每則站內通知對應一封 Email，與通知在同一交易內寫入，交易提交後才寄出。
-- 寄送失敗不影響活動修改；依 next_attempt_at 自動重試，
-- 嘗試 5 次仍失敗即標為 failed，可由活動負責人手動重試（NFR-07）。
CREATE TABLE IF NOT EXISTS public.notification_emails (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    notification_id INTEGER NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'pending',
    attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    next_attempt_at TIMESTAMP WITH TIME ZONE NOT NULL
        DEFAULT CURRENT_TIMESTAMP,
    sent_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL
        DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT notification_emails_notification_id_fkey
        FOREIGN KEY (notification_id) REFERENCES public.notifications (id),
    CONSTRAINT notification_emails_notification_unique
        UNIQUE (notification_id),
    CONSTRAINT notification_emails_status_check
        CHECK (status IN ('pending', 'sent', 'failed')),
    CONSTRAINT notification_emails_attempts_check
        CHECK (attempts >= 0)
);

-- 重試排程只掃描待寄信件
CREATE INDEX IF NOT EXISTS notification_emails_due
    ON public.notification_emails (next_attempt_at, id)
    WHERE status = 'pending';

COMMIT;

-- 回復用，必要時手動執行（會刪除所有通知與寄送紀錄）：
-- DROP TABLE IF EXISTS public.notification_emails;
-- DROP TABLE IF EXISTS public.notifications;
