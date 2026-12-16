-- US-10：舊資料的出席狀態保留 NULL，表示未登記。本遷移可重複執行。
BEGIN;

ALTER TABLE public.registrations
    ADD COLUMN IF NOT EXISTS attendance_status VARCHAR(20)
    CONSTRAINT registrations_attendance_status_check
        CHECK (attendance_status IN ('present', 'absent'));

CREATE TABLE IF NOT EXISTS public.attendance_change_logs (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    registration_id INTEGER NOT NULL REFERENCES public.registrations (id),
    operator_id INTEGER NOT NULL REFERENCES public.users (id),
    old_status VARCHAR(20) CHECK (old_status IN ('present', 'absent')),
    new_status VARCHAR(20) NOT NULL CHECK (new_status IN ('present', 'absent')),
    changed_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT attendance_change_logs_status_changed
        CHECK (old_status IS DISTINCT FROM new_status)
);

CREATE INDEX IF NOT EXISTS attendance_change_logs_registration_history
    ON public.attendance_change_logs (registration_id, id DESC);

COMMIT;
