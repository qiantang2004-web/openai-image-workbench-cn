#!/usr/bin/env bash
set -euo pipefail
umask 077

# Exercise the real packaging script with a disposable source tree and mocked
# image build/export. Caddy itself is real, isolated and never pulled here.
repo_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
caddy_image="${CADDY_TEST_IMAGE:-caddy:2.11.9-alpine}"
for command in docker git tar sha256sum mktemp; do
    command -v "$command" >/dev/null || { printf 'Missing command: %s\n' "$command" >&2; exit 1; }
done
[[ "$(id -u)" != 0 ]] || { printf 'Run as a non-root packaging user.\n' >&2; exit 1; }
real_docker="$(command -v docker)"
# Prevent Git Bash from rewriting Linux container paths on Windows.
docker_native() { MSYS_NO_PATHCONV=1 "$real_docker" "$@"; }
docker_native image inspect "$caddy_image" >/dev/null

temporary_dir="$(mktemp -d "${TMPDIR:-/tmp}/openapi-package-test.XXXXXXXX")"
container_id=''
cleanup() {
    if [[ -n "$container_id" ]]; then
        docker_native rm -f "$container_id" >/dev/null 2>&1 || true
    fi
    rm -rf -- "$temporary_dir"
}
trap cleanup EXIT
fixture="$temporary_dir/source"
capture="$temporary_dir/capture"
output="$temporary_dir/releases"
mkdir -p "$fixture/scripts" "$fixture/deploy/ipv6" "$fixture/docs" "$fixture/src" "$fixture/public" "$temporary_dir/bin" "$capture" "$output"
for file in scripts/package-ipv6.sh .dockerignore package.json package-lock.json next.config.ts tsconfig.json postcss.config.mjs LICENSE deploy/ipv6/Dockerfile deploy/ipv6/compose.yaml deploy/ipv6/Caddyfile deploy/ipv6/.env.example docs/deploy-ipv6.md; do
    cp -- "$repo_dir/$file" "$fixture/$file"
done
printf 'export const fixture = 1;\n' > "$fixture/src/fixture.ts"
printf 'fixture public asset\n' > "$fixture/public/fixture.txt"
cat > "$fixture/.gitignore" <<'IGNORE'
.env*
!.env.example
.local/
generated-images/
node_modules/
IGNORE
mkdir -p "$fixture/src/.local" "$fixture/src/generated-images" "$fixture/src/node_modules"
printf 'non-secret excluded fixture\n' > "$fixture/.env.local"
printf 'non-secret excluded fixture\n' > "$fixture/src/.env.local"
printf 'non-secret excluded fixture\n' > "$fixture/src/.local/key"
printf 'non-secret excluded fixture\n' > "$fixture/src/generated-images/sample"
printf 'non-secret excluded fixture\n' > "$fixture/src/node_modules/sample"
# This disposable repository tests actual clean/dirty detection; it never
# reads or writes the project's Git configuration or history.
git -C "$fixture" init --quiet
git -C "$fixture" -c core.autocrlf=false add .
git -C "$fixture" -c user.name='Release fixture' -c user.email='fixture@example.invalid' -c commit.gpgsign=false commit --quiet -m 'Disposable packaging fixture'

cat > "$temporary_dir/bin/docker" <<'DOCKER'
#!/usr/bin/env bash
set -euo pipefail
case "$1" in
    version|pull|tag) ;;
    build)
        [[ "${!#}" == - ]] || { printf 'Build must consume the recorded stdin snapshot.\n' >&2; exit 1; }
        cat > "$PACK_TEST_CAPTURE/context.tar"
        ;;
    save)
        while (($#)); do
            if [[ "$1" == -o ]]; then
                printf 'mock image export; no real images\n' > "$2"
                exit 0
            fi
            shift
        done
        exit 1
        ;;
    *) printf 'Unexpected Docker command: %s\n' "$1" >&2; exit 1 ;;
esac
DOCKER
# The same fixtures can run in Git Bash; production still requires Linux.
printf '#!/usr/bin/env bash\nprintf "Linux\\n"\n' > "$temporary_dir/bin/uname"
chmod 0755 "$temporary_dir/bin/docker" "$temporary_dir/bin/uname"

package_fixture() {
    PATH="$temporary_dir/bin:$PATH" PACK_TEST_CAPTURE="$capture" bash "$fixture/scripts/package-ipv6.sh" \
        --version "$1" --storage-mode "${2:-fs}" --output-dir "$output"
    local archive="$output/openapi-workbench-$1.tar.gz"
    local unpacked="$temporary_dir/$1"
    mkdir "$unpacked"
    tar -xzf "$archive" -C "$unpacked"
    (cd "$output" && sha256sum -c "openapi-workbench-$1.tar.gz.sha256")
    (cd "$unpacked" && sha256sum -c manifest.sha256)
    local digest
    digest="$(sha256sum "$capture/context.tar")"
    grep -Fx "source_context_sha256=${digest%% *}" "$unpacked/RELEASE.txt" >/dev/null
    if tar -tf "$capture/context.tar" | grep -Eq '(^|/)(\.env[^/]*|\.local|generated-images|node_modules)(/|$)'; then
        printf 'Private or generated fixture leaked into the build context.\n' >&2
        exit 1
    fi
    while read -r mode owner _size _date _time _name; do
        [[ "$owner" == 0/0 ]] || { printf 'Unexpected archive ownership: %s\n' "$owner" >&2; exit 1; }
        [[ "$mode" == -rw-r--r-- || "$mode" == drwxr-xr-x ]] || { printf 'Unexpected archive permissions: %s\n' "$mode" >&2; exit 1; }
    done < <(tar --numeric-owner -tvzf "$archive")
}

package_fixture fixture-clean
grep -Fx 'source_dirty=false' "$temporary_dir/fixture-clean/RELEASE.txt" >/dev/null
clean_digest="$(sha256sum "$capture/context.tar")"
printf 'export const fixture = 2;\n' > "$fixture/src/fixture.ts"
package_fixture fixture-dirty
grep -Fx 'source_dirty=true' "$temporary_dir/fixture-dirty/RELEASE.txt" >/dev/null
dirty_digest="$(sha256sum "$capture/context.tar")"
[[ "$clean_digest" != "$dirty_digest" ]]
printf 'changed non-secret excluded fixture\n' > "$fixture/src/.local/key"
printf 'changed non-secret excluded fixture\n' > "$fixture/src/.env.local"
package_fixture fixture-private indexeddb
grep -Fx 'storage_mode=indexeddb' "$temporary_dir/fixture-private/RELEASE.txt" >/dev/null
[[ "$dirty_digest" == "$(sha256sum "$capture/context.tar")" ]]

# Root extracts the actual release archive while lacking DAC_OVERRIDE/CHOWN,
# matching Compose's gateway capabilities. No host directory is mounted.
container_id="$(docker_native run -d --rm --pull=never --network none \
    --cap-drop ALL --cap-add NET_BIND_SERVICE --security-opt no-new-privileges:true \
    --entrypoint sh "$caddy_image" -c 'sleep 120')"
docker_native exec "$container_id" sh -c 'mkdir /tmp/release'
docker_native exec -i "$container_id" tar -xzf - -C /tmp/release < "$output/openapi-workbench-fixture-dirty.tar.gz"
[[ "$(docker_native exec "$container_id" stat -c '%u:%g:%a' /tmp/release/Caddyfile)" == 0:0:644 ]]
[[ "$(docker_native exec "$container_id" stat -c '%u:%g:%a' /tmp/release)" == 0:0:755 ]]
password_hash="$(docker_native exec "$container_id" caddy hash-password --plaintext release-permission-fixture)"
validate_caddy() {
    docker_native exec --env OPENAPI_IPV6=2001:db8::1234 --env "OPENAPI_PASSWORD_HASH=$password_hash" \
        "$container_id" caddy validate --config "$1" --adapter caddyfile
}
# Negative control proves this environment would catch the former 0600/uid1000 bug.
docker_native exec --user 1000:1000 "$container_id" sh -c \
    'umask 077; mkdir -m 755 /tmp/unreadable; cp /tmp/release/Caddyfile /tmp/unreadable/Caddyfile'
[[ "$(docker_native exec "$container_id" stat -c '%u:%g:%a' /tmp/unreadable/Caddyfile)" == 1000:1000:600 ]]
if validate_caddy /tmp/unreadable/Caddyfile > "$temporary_dir/negative.log" 2>&1; then
    printf 'Negative control unexpectedly accepted an unreadable Caddyfile.\n' >&2
    exit 1
fi
grep -F 'permission denied' "$temporary_dir/negative.log" >/dev/null
validate_caddy /tmp/release/Caddyfile
docker_native rm -f "$container_id" >/dev/null
container_id=''
printf 'PASS: context digest, dirty state, exclusions, checksums, normalized permissions and restricted Caddy validation.\n'
