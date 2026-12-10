#!/usr/bin/env node
// The next release's version and changelog, from the commits since the last
// release tag (v*), for the draft-release workflow. Commits are grouped by
// their Conventional Commits type (`feat(backend): ...`); others go under
// "Other changes". Merge commits are left out: the commits they bring are listed.
//
//   node .github/scripts/release-notes.mjs [<ref>]   (default HEAD)
//
// Prints JSON: { "previous": "v0.1.0" | null, "version": "v0.2.0", "notes": "..." }.
// The version bump: a breaking change (`feat!:` or a `BREAKING CHANGE:`
// footer) is major (minor while below 1.0), a `feat` minor, anything else a
// patch. The first release is v0.0.1.
import { execFileSync } from 'node:child_process';

const ref = process.argv[2] ?? 'HEAD';
const repoUrl = process.env.REPO_URL ?? '';
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();

const SEMVER = /^v(\d+)\.(\d+)\.(\d+)$/;
const previous =
  git('tag', '--list', 'v*', '--merged', ref, '--sort=-v:refname')
    .split('\n')
    .find((tag) => SEMVER.test(tag)) ?? null;

const SEP = '\u001f';
const END = '\u001e';
const log = git(
  'log',
  '--no-merges',
  `--format=%H${SEP}%s${SEP}%b${END}`,
  previous ? `${previous}..${ref}` : ref,
);
const commits = log
  .split(END)
  .map((entry) => entry.trim())
  .filter(Boolean)
  .map((entry) => {
    const [sha, subject, body = ''] = entry.split(SEP);
    const match = /^(\w+)(?:\(([^)]+)\))?(!)?:\s*(.+)$/.exec(subject);
    return {
      sha,
      type: match ? match[1].toLowerCase() : null,
      scope: match?.[2] ?? null,
      breaking: Boolean(match?.[3]) || /^BREAKING[ -]CHANGE:/m.test(body),
      text: match ? match[4] : subject,
    };
  });

const SECTIONS = [
  ['Breaking changes', (c) => c.breaking],
  ['Features', (c) => c.type === 'feat'],
  ['Fixes', (c) => c.type === 'fix'],
  ['Performance', (c) => c.type === 'perf'],
  ['Security', (c) => c.type === 'security'],
  ['Documentation', (c) => c.type === 'docs'],
  ['CI and build', (c) => c.type === 'ci' || c.type === 'build'],
  ['Other changes', () => true],
];

const line = (c) => {
  const short = c.sha.slice(0, 7);
  const link = repoUrl ? `[\`${short}\`](${repoUrl}/commit/${c.sha})` : `\`${short}\``;
  return `- ${c.scope ? `**${c.scope}:** ` : ''}${c.text} (${link})`;
};

const placed = new Set();
const parts = [];
for (const [title, test] of SECTIONS) {
  const items = commits.filter((c) => !placed.has(c) && test(c));
  if (items.length === 0) continue;
  items.forEach((c) => placed.add(c));
  parts.push(`### ${title}\n\n${items.map(line).join('\n')}`);
}

let version = 'v0.0.1';
if (previous) {
  let [major, minor, patch] = SEMVER.exec(previous).slice(1).map(Number);
  const breaking = commits.some((c) => c.breaking);
  const feature = commits.some((c) => c.type === 'feat');
  if (breaking && major > 0) [major, minor, patch] = [major + 1, 0, 0];
  else if (breaking || feature) [minor, patch] = [minor + 1, 0];
  else patch += 1;
  version = `v${major}.${minor}.${patch}`;
}

const compare =
  previous && repoUrl ? `\n\n**Full changelog:** ${repoUrl}/compare/${previous}...${version}` : '';
const notes =
  (parts.length ? parts.join('\n\n') : 'No changes since the last release.') + compare;

process.stdout.write(JSON.stringify({ previous, version, notes, commits: commits.length }));
