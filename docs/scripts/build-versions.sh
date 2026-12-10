#!/usr/bin/env bash
# Builds the whole docs site into one folder: main's docs at the root, and the
# docs of every release tag (v*) in a folder of its own, /<tag>/. Each version
# is built from its own commit, with its own dependencies, so a release's docs
# say what that release does. Tags from before the docs existed are skipped.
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

has_docs() { git cat-file -e "$1:docs/.vitepress/config.ts" 2>/dev/null; }

versions=()
for tag in $(git tag --list 'v*' --sort=-v:refname); do
  if has_docs "$tag"; then versions+=("$tag"); fi
done
list=$(IFS=,; echo "${versions[*]}")
echo "Released versions: ${list:-none}"

build() { # <ref> <folder under the site, empty for the root> <version or empty>
  local ref=$1 folder=$2 version=$3 dir="$work/${2:-latest}"
  git worktree add --detach "$dir" "$ref" >/dev/null
  (
    cd "$dir"
    pnpm install --frozen-lockfile --filter docs >/dev/null
    DOCS_BASE="$base_path/${folder:+$folder/}" \
    DOCS_VERSION="$version" \
    DOCS_VERSIONS="$list" \
    DOCS_SITE_URL="$site_url" \
      pnpm --filter docs docs:build
  )
  mkdir -p "$out/$folder"
  cp -r "$dir/docs/.vitepress/dist/." "$out/$folder"
}

rm -rf "$out"
build "${DOCS_LATEST_REF:-origin/main}" "" ""
for tag in "${versions[@]}"; do
  build "$tag" "$tag" "$tag"
done
