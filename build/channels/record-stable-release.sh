#!/usr/bin/env bash
# Keep GitHub release notes and artifacts for a separately deployed stable build.
set -euo pipefail
plan=${1:?stable publication plan}
site="$(realpath "${2:?archive build directory}")/site"
: "${GITHUB_REPOSITORY:?}" "${GH_TOKEN:?}"
release_build=$(jq -er .target "$plan")
release_vencord=$(jq -er .vencordCommit "$plan")
release_plugin=$(jq -er .releaseCommit "$plan")
[[ "$release_build" =~ ^[0-9a-f]{7}-[0-9a-f]{7}$ ]]
[[ "$release_vencord" =~ ^[0-9a-f]{40}$ && "$release_plugin" =~ ^[0-9a-f]{40}$ ]]
SITE=https://builds.zolatau.com
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
# Cloudflare can briefly serve the previous manifest after a successful
# deployment. Never record the wrong build, but allow a bounded propagation
# window before treating the release record as failed.
matched=0
for delay in 0 2 4 8 16 30; do
    if [ "$delay" -ne 0 ]; then sleep "$delay"; fi
    if curl -fsS --max-time 15 -H 'Cache-Control: no-cache' "$SITE/build.json" -o "$work/live.json" \
        && cmp -s "$work/live.json" "$site/build.json"; then
        matched=1
        break
    fi
    echo "Public stable manifest has not matched $release_build yet; waiting for propagation." >&2
done
if [ "$matched" -ne 1 ]; then
    echo "Public stable manifest did not match $release_build after bounded retries; no GitHub release was recorded." >&2
    exit 1
fi
release_clone="$work/release"
git init -q "$release_clone"
git -C "$release_clone" fetch -q --depth=1 "https://github.com/$GITHUB_REPOSITORY.git" "$release_plugin"
git -C "$release_clone" checkout -q --detach FETCH_HEAD
release_built=1

# Nothing was released this run, so there is no new number to tag either.
version=""
if [ -n "$release_built" ]; then
    version=$(sed -n 's/^export const VERSION = "\(.*\)";$/\1/p' \
        "$release_clone/core/version.ts")
fi

if [ -z "$release_built" ]; then
    echo "The released channel did not move, so no release is made."
elif [ -z "$version" ]; then
    echo "Could not read the version out of core/version.ts. Has the line moved?"
elif gh release view --repo "$GITHUB_REPOSITORY" "v$version" >/dev/null 2>&1; then
    echo "Version v$version is already released; only the build is new."
else
    # What changed, in the words a person would use, out of the section of
    # CHANGELOG.md whose heading is this version. Commit subjects are written
    # for whoever reads the history, not for whoever installs the plugin, and
    # nothing in them says which were features and which were repairs.
    changes=$(awk -v want="## $version" '
        $0 == want { on = 1; next }
        on && /^## / { exit }
        on { print }
    ' "$release_clone/CHANGELOG.md" 2>/dev/null | sed -e :a -e '/^[[:space:]]*$/{$d;N;ba' -e '}' || true)

    # A version with no section of its own falls back to the subjects, which is
    # what every release before the file had. GitHub's own generator lists pull
    # requests, and this repository is pushed to directly, so it would leave
    # nothing but a link to the comparison.
    previous=$(gh release list --repo "$GITHUB_REPOSITORY" --limit 1 \
        --json tagName --jq '.[0].tagName' 2>/dev/null || true)

    if [ -z "$changes" ] && [ -n "$previous" ]; then
        changes=$(gh api "repos/$GITHUB_REPOSITORY/compare/$previous...$release_plugin" \
            --jq '.commits[].commit.message | split("\n")[0]' 2>/dev/null |
            grep -v "^v\?$version\$" | sed 's/^/* /' || true)
        [ -n "$changes" ] && changes=$(printf '## Changes since %s\n\n%s' "$previous" "$changes")
    fi

    # The first release has nothing to compare against, and a repository
    # without releases answers nothing above; GitHub's own link covers both.
    if [ -z "$changes" ]; then
        changes=$(gh api --method POST "repos/$GITHUB_REPOSITORY/releases/generate-notes" \
            -f tag_name="v$version" -f target_commitish="$release_plugin" --jq .body 2>/dev/null || true)
    fi

    cat > "$work/notes.md" <<NOTES
Built as \`$release_build\` and published on $SITE.

* Vencord [\`${release_vencord:0:7}\`](https://github.com/Vendicated/Vencord/tree/$release_vencord)
* AI Translate [\`${release_plugin:0:7}\`](https://github.com/$GITHUB_REPOSITORY/tree/$release_plugin)

The files below are the same ones the site hands out. The one-command install
and the plugin's own updater take them from $SITE rather than from here, so
nothing has to be downloaded by hand.

$changes
NOTES

    # A number that still carries a letter is an alpha or a beta, and GitHub
    # has a word for that of its own.
    early=""
    case "$version" in
        *[a-z]) early="--prerelease" ;;
    esac

    # shellcheck disable=SC2086
    # Named outright: the workflow runs this script on its own, with no
    # checkout anywhere, so gh has no git remote to work the repository out of.
    if gh release create "v$version" $early \
        --repo "$GITHUB_REPOSITORY" \
        --target "$release_plugin" \
        --title "v$version" \
        --notes-file "$work/notes.md" \
        "$site/$release_build/patcher.js" \
        "$site/$release_build/preload.js" \
        "$site/$release_build/renderer.js" \
        "$site/$release_build/renderer.css" \
        "$site/ai-translate.user.js" \
        "$site/ai-translate.meta.js"; then
        echo "Released v$version."
    else
        echo "Could not create the release for v$version. The build is out all the same."
    fi
fi

