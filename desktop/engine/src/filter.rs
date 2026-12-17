//! Files and folders RackNAS never backs up: OS clutter, temporary and
//! half-written files, and huge regenerable dependency folders.

const SKIP_NAMES: &[&str] = &[
    ".DS_Store",
    "Thumbs.db",
    "ehthumbs.db",
    "desktop.ini",
    ".localized",
    ".Spotlight-V100",
    ".Trashes",
    ".fseventsd",
    ".TemporaryItems",
    "$RECYCLE.BIN",
    "System Volume Information",
    // Regenerable from a lockfile; can be hundreds of thousands of files.
    "node_modules",
    "__pycache__",
];

/// `.racknas-tmp-` is RackNAS's own in-progress downloads.
const SKIP_PREFIXES: &[&str] = &["~$", ".~lock.", "._", ".racknas-tmp-"];

const SKIP_SUFFIXES: &[&str] = &[".tmp", ".temp", ".crdownload", ".part", ".partial", ".download", ".swp", "~"];

/// True if a file or folder with this name should be left out.
pub fn is_ignored(name: &str) -> bool {
    if SKIP_NAMES.iter().any(|n| n.eq_ignore_ascii_case(name)) {
        return true;
    }
    if SKIP_PREFIXES.iter().any(|p| name.starts_with(p)) {
        return true;
    }
    let lower = name.to_ascii_lowercase();
    SKIP_SUFFIXES.iter().any(|s| lower.ends_with(s))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn filters_junk() {
        for junk in [".DS_Store", "thumbs.db", "~$Report.docx", "film.mp4.crdownload", "node_modules", ".~lock.a.odt#", "x.tmp"] {
            assert!(is_ignored(junk), "{junk} should be ignored");
        }
        for keep in ["Report.docx", ".gitkeep", ".obsidian", "notes.md", "tmp", "partner.txt"] {
            assert!(!is_ignored(keep), "{keep} should be kept");
        }
    }
}
