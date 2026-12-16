-- 海大活動報名系統：US-11／AFR-03 名額與候補機制
-- 適用：已依舊版 schema.sql 建立的資料庫（新資料庫直接執行 schema.sql 即可）。
-- 只新增欄位、放寬狀態值並重建索引，不刪除或修改既有資料；可重複執行。
--
-- 變更內容：
--   1. events.capacity：活動人數上限；NULL = 不限名額（既有活動維持不限，與 MVP 行為相同）
--   2. registrations.status 新增 'waitlisted'（候補中）
--   3. registrations.promoted_at：候補遞補為正式報名的時間；NULL = 非遞補而來
--   4. registrations_one_active 改為涵蓋 registered 與 waitlisted：
--      同一人對同一活動最多一筆「正式或候補」紀錄；cancelled 不受限，取消後可重新報名
--   5. registrations_waitlist_order：候補順位查詢用（依加入時間、編號排序）
--
-- 執行方式：psql -d ntou_events -f database/add_capacity_waitlist.sql

BEGIN;

ALTER TABLE public.events ADD COLUMN IF NOT EXISTS capacity INTEGER;
ALTER TABLE public.events DROP CONSTRAINT IF EXISTS events_capacity_positive;
ALTER TABLE public.events ADD CONSTRAINT events_capacity_positive
    CHECK (capacity IS NULL OR capacity > 0);

ALTER TABLE public.registrations ADD COLUMN IF NOT EXISTS promoted_at TIMESTAMPTZ;
ALTER TABLE public.registrations DROP CONSTRAINT IF EXISTS registrations_status_check;
ALTER TABLE public.registrations ADD CONSTRAINT registrations_status_check
    CHECK (status IN ('registered', 'waitlisted', 'cancelled'));

-- 舊索引只涵蓋 registered；既有資料不會有 waitlisted，重建不會因重複而失敗
DROP INDEX IF EXISTS public.registrations_one_active;
CREATE UNIQUE INDEX registrations_one_active
    ON public.registrations (user_id, event_id)
    WHERE status IN ('registered', 'waitlisted');

CREATE INDEX IF NOT EXISTS registrations_waitlist_order
    ON public.registrations (event_id, registered_at, id)
    WHERE status = 'waitlisted';

COMMIT;
