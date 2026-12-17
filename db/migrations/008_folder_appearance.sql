-- Per-folder icon and colour, picked from a fixed set in the UI.
-- Additive only: two nullable columns, NULL = the default folder look.
-- Stored as short keys (e.g. 'gamepad', 'rose'), not SVG or hex, so the
-- frontend owns what each key looks like in light and dark mode.

BEGIN;

ALTER TABLE folders
    ADD COLUMN icon TEXT CHECK (icon IS NULL OR icon ~ '^[a-z0-9-]{1,32}$'),
    ADD COLUMN color TEXT CHECK (color IS NULL OR color ~ '^[a-z]{1,16}$');

COMMIT;
