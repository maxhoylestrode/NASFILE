-- Per-user UI preferences (branding, theme, accent, layout, columns...).
-- Additive only: one new table, nothing existing is touched. The blob is
-- opaque to the server on purpose -- the frontend owns the shape and
-- sanitizes whatever it reads back, so adding a new setting never needs
-- another migration.

BEGIN;

CREATE TABLE user_preferences (
    user_id     UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    preferences JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMIT;
