-- 001_add_event_category.sql
-- 為既有的 events 資料表新增 category（活動分類）欄位。
-- 可重複執行：已升級過的資料庫再跑一次不會出錯。
--
-- 執行方式：
--   psql -X -v ON_ERROR_STOP=1 -d ntou_events -f server/db/migrations/001_add_event_category.sql
--
-- 允許值須與 server/event-service.js、database/schema.sql 及分類規格一致。
--   lecture = 講座、club = 社團、sports = 體育、other = 其他

BEGIN;

-- 1. 新增欄位（先允許 NULL，才能處理既有資料）
ALTER TABLE public.events ADD COLUMN IF NOT EXISTS category VARCHAR(20);

-- 2. 既有活動沒有分類，一律先歸為「其他」，之後再由主辦人逐筆修正
UPDATE public.events SET category = 'other' WHERE category IS NULL;

-- 3. 之後每筆活動都必須有分類
--    （刻意不設 DEFAULT：新增活動時沒給分類就應該失敗，而不是默默變成「其他」）
ALTER TABLE public.events
  ALTER COLUMN category SET NOT NULL,
  ALTER COLUMN category DROP DEFAULT;

-- 4. 保留已套用的限制。分類值變更應另外撰寫遷移。
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.events'::regclass AND conname = 'events_category_check'
  ) THEN
    ALTER TABLE public.events
      ADD CONSTRAINT events_category_check
      CHECK (category IN ('lecture', 'club', 'sports', 'other'));
  END IF;
END;
$$;

-- 5. 依分類篩選並依時間排序時使用的索引
CREATE INDEX IF NOT EXISTS idx_events_category_starts_at
  ON public.events (category, starts_at, id);

COMMIT;
