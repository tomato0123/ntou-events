-- Existing events retain NULL until the organizer is provided.
ALTER TABLE events ADD COLUMN IF NOT EXISTS organizer VARCHAR(100);
