-- Groundwork for desktop sync (device sign-in, change feed, safe
-- replace-in-place uploads, "My Computers"). Additive: new tables and
-- nullable/defaulted columns. Two unique indexes are recreated with an
-- extra condition (a file can coexist with its in-progress replacement;
-- the Computers folder can sit at the top level beside the root). No
-- data changes.

BEGIN;

-- ---------------------------------------------------------------------
-- Devices: desktop apps signed in with their own revocable token.
-- ---------------------------------------------------------------------
CREATE TABLE devices (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name          TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
    platform      TEXT NOT NULL DEFAULT 'unknown' CHECK (char_length(platform) <= 32),
    token_hash    TEXT NOT NULL UNIQUE,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen_at  TIMESTAMPTZ,
    revoked_at    TIMESTAMPTZ
);
CREATE INDEX idx_devices_user ON devices(user_id);

-- Pending "sign in this device" requests (the code you approve in a browser).
CREATE TABLE device_links (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code              TEXT NOT NULL UNIQUE,
    poll_secret_hash  TEXT NOT NULL,
    name              TEXT NOT NULL,
    platform          TEXT NOT NULL,
    status            TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'denied', 'delivered')),
    user_id           UUID REFERENCES users(id) ON DELETE CASCADE,
    device_id         UUID REFERENCES devices(id) ON DELETE CASCADE,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at        TIMESTAMPTZ NOT NULL
);

-- ---------------------------------------------------------------------
-- "My Computers": one system folder per user, one folder per device.
-- ---------------------------------------------------------------------
ALTER TABLE folders
    ADD COLUMN system TEXT CHECK (system IS NULL OR system = 'computers'),
    ADD COLUMN device_id UUID REFERENCES devices(id) ON DELETE SET NULL,
    ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
CREATE UNIQUE INDEX idx_folders_one_computers_root ON folders(owner_id) WHERE system = 'computers';

-- "Exactly one top-level folder per owner" (001) becomes "exactly one
-- top-level *normal* folder": Computers is also top-level, and has its own
-- one-per-owner rule just above. Same rows, same guarantee for the root.
DROP INDEX idx_folders_one_root_per_owner;
CREATE UNIQUE INDEX idx_folders_one_root_per_owner ON folders(owner_id) WHERE parent_id IS NULL AND system IS NULL;

-- ---------------------------------------------------------------------
-- Files: version + client-supplied content hash, and replacement uploads.
-- ---------------------------------------------------------------------
ALTER TABLE files
    ADD COLUMN version INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN content_hash TEXT CHECK (content_hash IS NULL OR content_hash ~ '^[0-9a-f]{64}$'),
    -- A pending upload that will replace another file's contents when it
    -- completes; invisible in listings until then.
    ADD COLUMN replaces_file_id UUID REFERENCES files(id) ON DELETE CASCADE,
    ADD COLUMN replaces_version INTEGER;

DROP INDEX idx_files_unique_name_per_folder;
CREATE UNIQUE INDEX idx_files_unique_name_per_folder
    ON files(folder_id, name) WHERE deleted_at IS NULL AND replaces_file_id IS NULL;

-- ---------------------------------------------------------------------
-- Versions bump automatically on any change a sync client cares about,
-- so no code path can forget to.
-- ---------------------------------------------------------------------
CREATE FUNCTION sync_bump_file_version() RETURNS trigger AS $$
BEGIN
    IF NEW.name IS DISTINCT FROM OLD.name
       OR NEW.folder_id IS DISTINCT FROM OLD.folder_id
       OR NEW.storage_key IS DISTINCT FROM OLD.storage_key
       OR NEW.deleted_at IS DISTINCT FROM OLD.deleted_at THEN
        NEW.version := OLD.version + 1;
    END IF;
    RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER files_bump_version BEFORE UPDATE ON files
    FOR EACH ROW EXECUTE FUNCTION sync_bump_file_version();

CREATE FUNCTION sync_bump_folder_version() RETURNS trigger AS $$
BEGIN
    IF NEW.name IS DISTINCT FROM OLD.name
       OR NEW.parent_id IS DISTINCT FROM OLD.parent_id
       OR NEW.deleted_at IS DISTINCT FROM OLD.deleted_at THEN
        NEW.version := OLD.version + 1;
    END IF;
    RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER folders_bump_version BEFORE UPDATE ON folders
    FOR EACH ROW EXECUTE FUNCTION sync_bump_folder_version();

-- ---------------------------------------------------------------------
-- Change feed: every relevant insert/update/delete gets a sequence
-- number. Clients ask "what changed since N?". Written by triggers, so
-- uploads, renames, moves, Bin, restores and the purge scripts are all
-- covered. NOTIFY wakes long-polling clients immediately.
-- ---------------------------------------------------------------------
CREATE TABLE sync_changes (
    seq        BIGSERIAL PRIMARY KEY,
    owner_id   UUID NOT NULL,
    item_type  TEXT NOT NULL CHECK (item_type IN ('file', 'folder')),
    item_id    UUID NOT NULL,
    at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_sync_changes_owner_seq ON sync_changes(owner_id, seq);

-- Old feed entries are pruned (scripts/purge-trash.ts). A client whose
-- cursor is at or below pruned_through has missed history and must
-- re-read a full snapshot.
CREATE TABLE sync_meta (
    id              INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    pruned_through  BIGINT NOT NULL DEFAULT 0
);
INSERT INTO sync_meta (id) VALUES (1);

CREATE FUNCTION sync_log_file_change() RETURNS trigger AS $$
DECLARE r files%ROWTYPE;
BEGIN
    IF TG_OP = 'DELETE' THEN r := OLD; ELSE r := NEW; END IF;
    -- Replacement uploads are invisible until they complete (at which
    -- point the original row changes and is logged).
    IF r.replaces_file_id IS NOT NULL THEN RETURN NULL; END IF;
    IF TG_OP = 'UPDATE'
       AND NEW.name IS NOT DISTINCT FROM OLD.name
       AND NEW.folder_id IS NOT DISTINCT FROM OLD.folder_id
       AND NEW.storage_key IS NOT DISTINCT FROM OLD.storage_key
       AND NEW.status IS NOT DISTINCT FROM OLD.status
       AND NEW.deleted_at IS NOT DISTINCT FROM OLD.deleted_at THEN
        RETURN NULL; -- thumbnails etc.: nothing a sync client cares about
    END IF;
    -- Serialise per owner until commit, so for any one owner the order of
    -- seq numbers matches commit order: a client that has read up to N
    -- can never later miss a smaller N committed by a slower transaction.
    PERFORM pg_advisory_xact_lock(90210, hashtext(r.owner_id::text));
    INSERT INTO sync_changes (owner_id, item_type, item_id) VALUES (r.owner_id, 'file', r.id);
    PERFORM pg_notify('sync_changes', r.owner_id::text);
    RETURN NULL;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER files_log_change AFTER INSERT OR UPDATE OR DELETE ON files
    FOR EACH ROW EXECUTE FUNCTION sync_log_file_change();

CREATE FUNCTION sync_log_folder_change() RETURNS trigger AS $$
DECLARE r folders%ROWTYPE;
BEGIN
    IF TG_OP = 'DELETE' THEN r := OLD; ELSE r := NEW; END IF;
    IF TG_OP = 'UPDATE'
       AND NEW.name IS NOT DISTINCT FROM OLD.name
       AND NEW.parent_id IS NOT DISTINCT FROM OLD.parent_id
       AND NEW.deleted_at IS NOT DISTINCT FROM OLD.deleted_at THEN
        RETURN NULL; -- icon/colour only
    END IF;
    -- Serialise per owner until commit, so for any one owner the order of
    -- seq numbers matches commit order: a client that has read up to N
    -- can never later miss a smaller N committed by a slower transaction.
    PERFORM pg_advisory_xact_lock(90210, hashtext(r.owner_id::text));
    INSERT INTO sync_changes (owner_id, item_type, item_id) VALUES (r.owner_id, 'folder', r.id);
    PERFORM pg_notify('sync_changes', r.owner_id::text);
    RETURN NULL;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER folders_log_change AFTER INSERT OR UPDATE OR DELETE ON folders
    FOR EACH ROW EXECUTE FUNCTION sync_log_folder_change();

COMMIT;
