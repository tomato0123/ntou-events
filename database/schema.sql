-- 海大活動報名系統：初始資料表
-- 使用方式：
-- 1. 先建立一個空白的 ntou_events 資料庫。
-- 2. 在該資料庫中執行本檔案。
-- 本檔案只建立結構，不包含使用者、活動或報名資料。
-- 已有同名資料表的資料庫請勿重複執行。

BEGIN;

-- 使用者
CREATE TABLE public.users (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name VARCHAR(100),
    role VARCHAR(20) NOT NULL DEFAULT 'user',
    campus_identity VARCHAR(20),
    gender VARCHAR(20),
    email VARCHAR(100) NOT NULL,
    password_hash TEXT,

    CONSTRAINT users_email_unique UNIQUE (email),
    CONSTRAINT users_role_check
        CHECK (role IN ('user', 'event_manager', 'admin')),
    CONSTRAINT users_campus_identity_check
        CHECK (campus_identity IN ('student', 'teacher', 'staff'))
);

-- 活動
CREATE TABLE public.events (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    title VARCHAR(100) NOT NULL,
    description TEXT NOT NULL,
    location VARCHAR(200) NOT NULL,
    category VARCHAR(20) NOT NULL,
    -- 舊資料遷移期間允許 NULL；新活動由後端填入登入建立者。
    manager_id INTEGER,
    starts_at TIMESTAMP WITH TIME ZONE NOT NULL,
    ends_at TIMESTAMP WITH TIME ZONE NOT NULL,
    registration_opens_at TIMESTAMP WITH TIME ZONE NOT NULL,
    registration_closes_at TIMESTAMP WITH TIME ZONE NOT NULL,
    is_published BOOLEAN NOT NULL DEFAULT false,
    -- US-11 活動人數上限；NULL 表示不限名額。
    capacity INTEGER,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL
        DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT events_manager_id_fkey
        FOREIGN KEY (manager_id) REFERENCES public.users (id),
    CONSTRAINT events_category_check
        CHECK (category IN ('lecture', 'club', 'sports', 'other')),
    CONSTRAINT events_time_valid
        CHECK (ends_at > starts_at),
    CONSTRAINT events_registration_period_valid
        CHECK (registration_opens_at < registration_closes_at),
    CONSTRAINT events_registration_before_start
        CHECK (registration_closes_at <= starts_at),
    CONSTRAINT events_capacity_positive
        CHECK (capacity IS NULL OR capacity > 0)
);

CREATE INDEX idx_events_category_starts_at
    ON public.events (category, starts_at, id);

-- 報名紀錄
CREATE TABLE public.registrations (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id INTEGER NOT NULL,
    event_id INTEGER NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'registered',
    attendance_status VARCHAR(20),
    registered_at TIMESTAMP WITH TIME ZONE NOT NULL
        DEFAULT CURRENT_TIMESTAMP,
    -- US-11 候補遞補為正式報名的時間；NULL 表示非遞補而來。
    promoted_at TIMESTAMP WITH TIME ZONE,

    CONSTRAINT registrations_user_id_fkey
        FOREIGN KEY (user_id) REFERENCES public.users (id),
    CONSTRAINT registrations_event_id_fkey
        FOREIGN KEY (event_id) REFERENCES public.events (id),
    CONSTRAINT registrations_status_check
        CHECK (status IN ('registered', 'waitlisted', 'cancelled')),
    CONSTRAINT registrations_attendance_status_check
        CHECK (attendance_status IN ('present', 'absent'))
);

-- 同一使用者在同一活動最多只能有一筆有效（正式或候補）報名。
-- cancelled 不在索引範圍內，因此取消後可重新報名並保留舊紀錄。
CREATE UNIQUE INDEX registrations_one_active
    ON public.registrations (user_id, event_id)
    WHERE status IN ('registered', 'waitlisted');

-- US-11 候補順位：依加入時間、編號排序。
CREATE INDEX registrations_waitlist_order
    ON public.registrations (event_id, registered_at, id)
    WHERE status = 'waitlisted';

-- US-10／NFR-08：首次登記與後續修改皆保留操作者、報名編號、狀態及時間。
CREATE TABLE public.attendance_change_logs (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    registration_id INTEGER NOT NULL REFERENCES public.registrations (id),
    operator_id INTEGER NOT NULL REFERENCES public.users (id),
    old_status VARCHAR(20) CHECK (old_status IN ('present', 'absent')),
    new_status VARCHAR(20) NOT NULL CHECK (new_status IN ('present', 'absent')),
    changed_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT attendance_change_logs_status_changed
        CHECK (old_status IS DISTINCT FROM new_status)
);

CREATE INDEX attendance_change_logs_registration_history
    ON public.attendance_change_logs (registration_id, id DESC);

-- 權限異動紀錄（BFR-05、NFR-08）：保存操作者、變更對象、變更前後角色及時間。
-- 只新增不修改；角色變更與紀錄在同一條 SQL 陳述式內寫入。
CREATE TABLE public.role_change_logs (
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

CREATE INDEX role_change_logs_changed_at
    ON public.role_change_logs (changed_at DESC, id DESC);


-- US-02 校園 Email 驗證（與 database/add_auth_email_verification.sql 相同，供新資料庫使用）
-- email_verified_at 為 NULL 表示尚未驗證；Email 以 lower(trim()) 確保不分大小寫唯一。
-- 驗證碼只保存 SHA-256 摘要，不保存原始連結。
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMPTZ;
CREATE UNIQUE INDEX IF NOT EXISTS users_email_normalized_unique ON public.users(lower(trim(email)));
CREATE TABLE IF NOT EXISTS public.email_verification_tokens (
 id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 user_id INTEGER NOT NULL REFERENCES public.users(id),
 token_hash CHAR(64) NOT NULL UNIQUE,
 expires_at TIMESTAMPTZ NOT NULL,
 used_at TIMESTAMPTZ,
 created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE IF NOT EXISTS public.email_verification_deliveries (
 id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 user_id INTEGER NOT NULL REFERENCES public.users(id),
 created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS email_deliveries_user_time ON public.email_verification_deliveries(user_id,created_at);
CREATE TABLE IF NOT EXISTS public.email_verification_sources (
 source_hash CHAR(64) PRIMARY KEY,
 window_start TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 attempts INTEGER NOT NULL DEFAULT 0
);

COMMIT;
