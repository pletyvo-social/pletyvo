#!/usr/bin/env bash
# Builds the whole docs site into one folder: the newest release tag (v*) at
# the root, and the newest 8 releases, the newest too, each in a folder of
# its own, /<tag>/. Older releases drop off the site and its version menu.
# Each version is built from its own tag, with its own dependencies, so a
# release's docs say what that release does. Tags from before the docs
# existed are skipped.
#
#   docs/scripts/build-versions.sh <out dir> <base path> <site url>
#
# <base path> is where the site is served (`/pletyvo` on GitHub Pages, or
# empty for a domain of its own), <site url> its full address. Run from the
# repository's root, in a clone with every tag (fetch-depth: 0).
set -euo pipefail

out=$(realpath -m "$1")
base_path=${2%/}
site_url=${3%/}/
work=$(mktemp -d)
trap 'git worktree prune; rm -rf "$work"' EXIT

# How many releases the site keeps, newest first.
keep=8

has_docs() { git cat-file -e "$1:docs/.vitepress/config.ts" 2>/dev/null; }

versions=()
for tag in $(git tag --list 'v*' --sort=-v:refname); do
  [ ${#versions[@]} -lt "$keep" ] || break
  if has_docs "$tag"; then versions+=("$tag"); fi
done
list=$(IFS=,; echo "${versions[*]}")
echo "Released versions: ${list:-none}"
if [ ${#versions[@]} -eq 0 ]; then
  echo "No release tag has docs yet: nothing to publish." >&2
  exit 1
fi

build() { # <tag> <folder under the site, empty for the root>
  local tag=$1 folder=$2 dir="$work/${2:-root}"
  git worktree add --detach "$dir" "$tag" >/dev/null
  (
    cd "$dir"
    pnpm install --frozen-lockfile --filter docs >/dev/null
    DOCS_BASE="$base_path/${folder:+$folder/}" \
    DOCS_VERSION="$tag" \
    DOCS_VERSIONS="$list" \
    DOCS_SITE_URL="$site_url" \
      pnpm --filter docs docs:build
  )
  mkdir -p "$out/$folder"
  cp -r "$dir/docs/.vitepress/dist/." "$out/$folder"
}

rm -rf "$out"
build "${versions[0]}" ""
for tag in "${versions[@]}"; do
  build "$tag" "$tag"
done
