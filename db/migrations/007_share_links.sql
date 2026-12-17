-- "Anyone with the link" upgrades. Additive / relaxing only: existing
-- rows and existing public links keep working unchanged.
--
-- * Public links for folders, not just files: drop the files-only check
--   (a pure relaxation) and add the matching one-link-per-folder index.
-- * token: the raw link token, kept so the owner can copy the link again
--   later (the way Drive/OneDrive work) instead of it being shown once.
--   Lookup still goes through token_hash. Links created before this
--   migration have token = NULL and stay hash-only; resetting one gives
--   a copyable link.
-- * expires_at: optional expiry; NULL = never.
-- * download_count: bumped on explicit downloads (not embeds/previews).

BEGIN;

ALTER TABLE shares DROP CONSTRAINT shares_public_link_files_only;

CREATE UNIQUE INDEX idx_shares_unique_public_folder ON shares(folder_id) WHERE share_type = 'public';

ALTER TABLE shares
    ADD COLUMN token TEXT,
    ADD COLUMN expires_at TIMESTAMPTZ,
    ADD COLUMN download_count INTEGER NOT NULL DEFAULT 0;

COMMIT;
