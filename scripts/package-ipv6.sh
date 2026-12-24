#!/usr/bin/env bash
set -euo pipefail
umask 077

usage() {
    cat <<'USAGE'
Usage: bash scripts/package-ipv6.sh [--dry-run] [--version TAG] [--output-dir DIR] [--storage-mode fs|indexeddb]

Build a Linux amd64 release with application and Caddy images, Compose files,
an environment template, license, deployment guide and SHA-256 checksums.
Requires Linux, Docker Engine 28+ with BuildKit, GNU tar and sha256sum.
--dry-run validates inputs and prints the commands without Docker or writes.
USAGE
}

repo_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
version=ipv6-1
storage_mode=fs
output_dir="$repo_dir/dist/releases"
dry_run=false
while (($#)); do
    case "$1" in
        --dry-run) dry_run=true; shift ;;
        --version|--output-dir|--storage-mode)
            [[ $# -ge 2 && -n "$2" ]] || { usage >&2; exit 2; }
            case "$1" in
                --version) version="$2" ;;
                --output-dir) output_dir="$2" ;;
                --storage-mode) storage_mode="$2" ;;
            esac
            shift 2
            ;;
        --help|-h) usage; exit 0 ;;
        *) printf 'Unknown argument: %s\n' "$1" >&2; usage >&2; exit 2 ;;
    esac
done

[[ "$version" =~ ^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$ ]] || {
    printf 'Invalid release tag: %s\n' "$version" >&2
    exit 2
}
[[ "$storage_mode" == fs || "$storage_mode" == indexeddb ]] || {
    printf 'Invalid storage mode: %s\n' "$storage_mode" >&2
    exit 2
}
[[ "$output_dir" = /* ]] || output_dir="$PWD/$output_dir"
release_name="openapi-workbench-$version"
archive="$output_dir/$release_name.tar.gz"
app_image="openapi-workbench:$version"
edge_image=openapi-workbench-edge:2.11.9
caddy_image=caddy:2.11.9-alpine
# This allowlist is the complete Docker context, not the entire working tree.
# Keep it aligned with COPY inputs in deploy/ipv6/Dockerfile.
context_paths=(.dockerignore package.json package-lock.json next.config.ts tsconfig.json postcss.config.mjs LICENSE deploy/ipv6/Dockerfile public src)
for file in "${context_paths[@]}" deploy/ipv6/compose.yaml deploy/ipv6/Caddyfile deploy/ipv6/.env.example docs/deploy-ipv6.md; do
    [[ -e "$repo_dir/$file" ]] || { printf 'Missing input: %s\n' "$file" >&2; exit 1; }
done
[[ ! -e "$archive" && ! -e "$archive.sha256" ]] || {
    printf 'Release already exists; choose another --version or --output-dir: %s\n' "$archive" >&2
    exit 1
}

print_command() { printf ' %q' "$@"; printf '\n'; }
if "$dry_run"; then
    printf 'Snapshot Docker context: %s\n' "${context_paths[*]}"
    printf 'Exclude .env* files, .local directories and generated-images directories at every depth.\n'
    print_command docker build --platform linux/amd64 --provenance=false --build-arg "NEXT_PUBLIC_IMAGE_STORAGE_MODE=$storage_mode" -f deploy/ipv6/Dockerfile -t "$app_image" -
    printf '  stdin: <temporary>/build-context.tar (the exact bytes recorded by source_context_sha256)\n'
    print_command docker pull --platform linux/amd64 "$caddy_image"
    print_command docker tag "$caddy_image" "$edge_image"
    print_command docker save --platform linux/amd64 -o '<temporary>/payload/images.tar' "$app_image" "$edge_image"
    printf 'Package: compose.yaml, Caddyfile, .env.example, LICENSE, DEPLOY.md, RELEASE.txt, images.tar, manifest.sha256\n'
    printf 'Archive ownership: 0:0; directories: 0755; non-secret files: 0644.\n'
    printf 'Write new files: %s and %s.sha256\n' "$archive" "$archive"
    exit 0
fi

[[ "$(uname -s)" == Linux ]] || { printf 'Build releases on Linux (WSL is supported).\n' >&2; exit 1; }
for command in docker tar sha256sum mktemp sed; do
    command -v "$command" >/dev/null || { printf 'Missing command: %s\n' "$command" >&2; exit 1; }
done
docker version >/dev/null

temporary_dir="$(mktemp -d "${TMPDIR:-/tmp}/openapi-release.XXXXXXXX")"
trap 'rm -rf -- "$temporary_dir"' EXIT
context_archive="$temporary_dir/build-context.tar"
payload_dir="$temporary_dir/payload"
mkdir -- "$payload_dir"
source_commit="$(git -C "$repo_dir" rev-parse --verify HEAD 2>/dev/null || printf unknown)"
source_dirty=unknown
if [[ "$source_commit" != unknown ]]; then
    source_dirty=false
    [[ -z "$(git -C "$repo_dir" status --porcelain --untracked-files=normal)" ]] || source_dirty=true
fi
# Normalize metadata so equal source bytes produce equal context hashes. Never
# dereference symlinks or include local keys, generated images, or host modules.
tar --sort=name --mtime='@0' --owner=0 --group=0 --numeric-owner \
    --exclude='.env*' --exclude='*/.env*' \
    --exclude='.local' --exclude='*/.local' \
    --exclude='generated-images' --exclude='*/generated-images' \
    --exclude='node_modules' --exclude='*/node_modules' \
    -cf "$context_archive" -C "$repo_dir" "${context_paths[@]}"
context_digest="$(sha256sum "$context_archive")"
context_digest="${context_digest%% *}"
if [[ "$source_commit" != unknown ]]; then
    [[ -z "$(git -C "$repo_dir" status --porcelain --untracked-files=normal)" ]] || source_dirty=true
    [[ "$source_commit" == "$(git -C "$repo_dir" rev-parse --verify HEAD)" ]] || source_dirty=true
fi
# Build from the immutable snapshot whose digest is recorded, rather than
# hashing one tree and asking Docker to read a potentially changed tree later.
docker build --platform linux/amd64 --provenance=false --build-arg "NEXT_PUBLIC_IMAGE_STORAGE_MODE=$storage_mode" \
    -f deploy/ipv6/Dockerfile -t "$app_image" - < "$context_archive"
docker pull --platform linux/amd64 "$caddy_image"
docker tag "$caddy_image" "$edge_image"
docker save --platform linux/amd64 -o "$payload_dir/images.tar" "$app_image" "$edge_image"
sed "s|image: openapi-workbench:ipv6-1|image: $app_image|" "$repo_dir/deploy/ipv6/compose.yaml" > "$payload_dir/compose.yaml"
cp -- "$repo_dir/deploy/ipv6/Caddyfile" "$payload_dir/Caddyfile"
cp -- "$repo_dir/deploy/ipv6/.env.example" "$payload_dir/.env.example"
cp -- "$repo_dir/LICENSE" "$payload_dir/LICENSE"
cp -- "$repo_dir/docs/deploy-ipv6.md" "$payload_dir/DEPLOY.md"
printf 'release=%s\napp_image=%s\ncaddy_image=%s\nplatform=linux/amd64\nsource_commit=%s\nsource_dirty=%s\nsource_context_sha256=%s\nstorage_mode=%s\n' \
    "$version" "$app_image" "$edge_image" "$source_commit" "$source_dirty" "$context_digest" "$storage_mode" > "$payload_dir/RELEASE.txt"
(
    cd -- "$payload_dir"
    sha256sum images.tar compose.yaml Caddyfile .env.example LICENSE DEPLOY.md RELEASE.txt > manifest.sha256
)
# These files contain no live credentials. The outer archive remains private,
# while Caddy can read its bind-mounted configuration with CAP_DAC_OVERRIDE dropped.
chmod 0755 "$payload_dir"
chmod 0644 "$payload_dir"/* "$payload_dir/.env.example"
tar --sort=name --mtime='@0' --owner=0 --group=0 --numeric-owner --mode='u=rwX,go=rX' \
    -czf "$temporary_dir/$release_name.tar.gz" -C "$payload_dir" .
mkdir -p -- "$output_dir"
# noclobber keeps an existing release safe if another build finished meanwhile.
(set -o noclobber; cat "$temporary_dir/$release_name.tar.gz" > "$archive")
(
    cd -- "$output_dir"
    set -o noclobber
    sha256sum "$release_name.tar.gz" > "$release_name.tar.gz.sha256"
)
printf 'Created %s\nCreated %s.sha256\n' "$archive" "$archive"
