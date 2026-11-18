-- 既有資料庫升級：新增權限異動紀錄表（UI-07、BFR-05、NFR-08）
-- 新資料庫請直接執行 schema.sql，不需要執行本檔。
-- 本檔可重複執行；只新增資料表與索引，不修改既有使用者或角色。
-- 執行前請先備份資料庫。
BEGIN;

CREATE TABLE IF NOT EXISTS public.role_change_logs (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    operator_id INTEGER NOT NULL,
    target_user_id INTEGER NOT NULL,
    old_role VARCHAR(20) NOT NULL,
    new_role VARCHAR(20) NOT NULL,
    changed_at TIMESTAMP WITH TIME ZONE NOT NULL
        DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT role_change_logs_operator_id_fkey
        FOREIGN KEY (operator_id) REFERENCES public.users (id),
    CONSTRAINT role_change_logs_target_user_id_fkey
        FOREIGN KEY (target_user_id) REFERENCES public.users (id),
    CONSTRAINT role_change_logs_old_role_check
        CHECK (old_role IN ('user', 'event_manager', 'admin')),
    CONSTRAINT role_change_logs_new_role_check
        CHECK (new_role IN ('user', 'event_manager', 'admin')),
    CONSTRAINT role_change_logs_role_changed
        CHECK (old_role <> new_role)
);

CREATE INDEX IF NOT EXISTS role_change_logs_changed_at
    ON public.role_change_logs (changed_at DESC, id DESC);

COMMIT;
