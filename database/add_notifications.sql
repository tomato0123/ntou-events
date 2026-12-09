BEGIN;

CREATE TABLE IF NOT EXISTS public.notifications (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id INTEGER NOT NULL,
    event_id INTEGER NOT NULL,
    type VARCHAR(30) NOT NULL,
    title VARCHAR(200) NOT NULL,
    message TEXT NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL
        DEFAULT CURRENT_TIMESTAMP,
    -- NULL 表示未讀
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

COMMIT;
