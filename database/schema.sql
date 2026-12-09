-- US-09 站內通知（與 database/add_notifications.sql 相同，供新資料庫使用）
-- 活動時間、地點或名稱異動時寫入；read_at 為 NULL 表示未讀。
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
CREATE INDEX IF NOT EXISTS notifications_user_created
    ON public.notifications (user_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS notifications_user_unread
    ON public.notifications (user_id)
    WHERE read_at IS NULL;
