#!/usr/bin/env bash
# Builds the MinIO server from its public source and installs it.
#
#   sudo scripts/install-minio.sh                 # -> /usr/local/bin/minio
#   scripts/install-minio.sh /some/where/minio    # any path you can write
#
# Why build it: MinIO no longer publishes ready-made downloads or Docker
# images for the free version (dl.min.io answers "410 Gone"). The source
# is still public (AGPLv3), so this downloads an official Go toolchain
# from Go's module proxy (checksum pinned below), compiles one pinned
# MinIO version with it, installs the binary and deletes everything else.
#
# Needs: curl, unzip, ~3 GB free disk in /var/tmp and ~2 GB RAM for the
# few minutes the build takes. 64-bit x86 (amd64) or ARM (arm64) Linux.
set -euo pipefail

# The MinIO source to build: the latest commit, 2026-02-12. CI builds and
# tests this same version (.github/workflows/web.yml).
MINIO_SOURCE_VERSION="v0.0.0-20260212201848-7aac2a2c5b7c"
GO_VERSION="1.24.8"

TARGET="${1:-/usr/local/bin/minio}"

case "$(uname -m)" in
  x86_64 | amd64)
    ARCH=amd64
    GO_SHA256=6e1961728670e727d7dfa4bf03474b4d797fa81a269263cb77b30b2f6323f062
    ;;
  aarch64 | arm64)
    ARCH=arm64
    GO_SHA256=682dafce0aa78d79f4a69c8f067b3865f0ea35c77a2b3a441dfa1dce145c6fcf
    ;;
  *)
    echo "Unsupported CPU '$(uname -m)': needs 64-bit x86 (amd64) or ARM (arm64)." >&2
    exit 1
    ;;
esac

for tool in curl unzip sha256sum; do
  command -v "$tool" >/dev/null || { echo "Missing '$tool' (on Debian/Ubuntu: apt-get install -y curl unzip)." >&2; exit 1; }
done

WORK="$(mktemp -d -p /var/tmp minio-build.XXXXXX)"
cleanup() {
  # The Go module cache is read-only by design; make it deletable first.
  chmod -R u+w "$WORK" 2>/dev/null || true
  rm -rf -- "$WORK"
}
trap cleanup EXIT

echo "Downloading Go ${GO_VERSION} (linux-${ARCH}) to build MinIO with..."
curl -fsSL -o "$WORK/go.zip" "https://proxy.golang.org/golang.org/toolchain/@v/v0.0.1-go${GO_VERSION}.linux-${ARCH}.zip"
echo "${GO_SHA256}  $WORK/go.zip" | sha256sum -c --quiet - || { echo "Go download failed its checksum check; not using it." >&2; exit 1; }
unzip -q "$WORK/go.zip" -d "$WORK"
GO="$WORK/golang.org/toolchain@v0.0.1-go${GO_VERSION}.linux-${ARCH}/bin/go"

echo "Building MinIO (${MINIO_SOURCE_VERSION}); this takes a few minutes..."
# -p 2 keeps memory use down on small machines; CGO off: no C compiler needed.
if ! GOTOOLCHAIN=local CGO_ENABLED=0 GOFLAGS="-p=2" \
  GOPATH="$WORK/gopath" GOCACHE="$WORK/cache" GOBIN="$WORK/bin" \
  "$GO" install "github.com/minio/minio@${MINIO_SOURCE_VERSION}" > "$WORK/build.log" 2>&1; then
  echo "MinIO build failed. Last lines of the build log:" >&2
  tail -30 "$WORK/build.log" >&2
  exit 1
fi

install -D -m 0755 "$WORK/bin/minio" "$TARGET"
echo "Installed $("$TARGET" --version | head -1) at $TARGET"
