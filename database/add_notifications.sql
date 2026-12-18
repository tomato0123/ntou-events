-- 既有資料庫升級：新增活動異動通知（US-09、AFR-01、NFR-07）
-- 已公開活動的名稱、開始／結束時間或地點變更，或活動下架時，系統為每位正式與候補報名者
-- 寫入一則站內通知，並排入一封待寄 Email；寄送失敗會自動重試。
-- 新資料庫請直接執行 schema.sql，不需要執行本檔。
-- 本檔可重複執行；只新增資料表、索引，並放寬通知資料表的狀態限制，不修改既有活動、報名、使用者或通知資料。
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
        CHECK (type IN ('event_updated', 'event_unpublished'))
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
-- status：pending 待寄或等待重試；sent 已經由 SMTP 寄出；
--         logged 開發模式（MAIL_TRANSPORT=console）只印在主控台、未實際寄出；failed 嘗試 5 次仍失敗。
-- 寄送失敗不影響活動修改；依 next_attempt_at 自動重試，failed 可由活動負責人手動重試（NFR-07）。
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
        CHECK (status IN ('pending', 'sent', 'logged', 'failed')),
    CONSTRAINT notification_emails_attempts_check
        CHECK (attempts >= 0)
);

-- 重試排程只掃描待寄信件
CREATE INDEX IF NOT EXISTS notification_emails_due
    ON public.notification_emails (next_attempt_at, id)
    WHERE status = 'pending';

-- 舊版本檔建立的資料表：放寬狀態限制以支援活動下架通知（event_unpublished）與開發模式紀錄（logged）。
-- 只放寬允許值，既有資料一定符合；先刪除再建立，可重複執行。
ALTER TABLE public.notifications
    DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE public.notifications
    ADD CONSTRAINT notifications_type_check
        CHECK (type IN ('event_updated', 'event_unpublished'));
ALTER TABLE public.notification_emails
    DROP CONSTRAINT IF EXISTS notification_emails_status_check;
ALTER TABLE public.notification_emails
    ADD CONSTRAINT notification_emails_status_check
        CHECK (status IN ('pending', 'sent', 'logged', 'failed'));

COMMIT;

-- 回復用，必要時手動執行（會刪除所有通知與寄送紀錄）：
-- DROP TABLE IF EXISTS public.notification_emails;
-- DROP TABLE IF EXISTS public.notifications;
