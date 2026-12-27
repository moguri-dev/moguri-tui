# Releasing the TUI

`@moguri-dev/tui` is published to the GitHub Packages npm registry
(`https://npm.pkg.github.com`) and as a GitHub release with the packed tarball
and its SHA-512. The package ships the `moguri` launcher, the built CLI and TUI
bundles, their third-party notices, the license and the README; dependencies,
including `@moguri-dev/sdk`, install normally beside it.

## Versions

- [SemVer 2.0.0](https://semver.org/spec/v2.0.0.html). Prerelease versions
  (for example `0.32.0-alpha.1`) publish under the npm dist-tag named by their
  prerelease identifier (`alpha`) and as a GitHub prerelease; stable versions
  use `latest`.
- The TUI, the SDK and the desktop app version independently. The SDK's
  `PROTOCOL_VERSION` is their compatibility contract: clients reuse a healthy
  service only when protocols match. This package pins an exact
  `@moguri-dev/sdk` version, so each TUI release speaks the protocol of the SDK
  release it pins.

## Steps

Every merge to `main` that changes more than Markdown ships a release (the SDK's
[D85](https://github.com/moguri-dev/moguri-sdk/blob/main/docs/architecture/decisions.md#d85-every-merge-ships-a-stable-release)):

1. When the release needs SDK changes, release `@moguri-dev/sdk` first (see
   [its releasing guide](https://github.com/moguri-dev/moguri-sdk/blob/main/docs/releasing.md))
   and bump the exact pin here in the same PR.
2. [`auto-release.yml`](../.github/workflows/auto-release.yml) runs
   [`scripts/auto-release.mjs`](../scripts/auto-release.mjs) on each push to
   `main`. A merge that changed the version is tagged as it is; any other merge
   gets a `release: X.Y.Z` patch bump PR that the workflow squash-merges and
   tags. A prerelease's patch step releases it as stable
   (`0.32.0-alpha.11` becomes `0.32.0`). The workflow then dispatches
   `release.yml`, because tags pushed with the workflow token never trigger it.
3. [`release.yml`](../.github/workflows/release.yml) runs on Ubuntu. It checks
   that the tag matches the package version, runs `npm ci`, the audit and
   typecheck, builds, packs the package without lifecycle scripts (so the
   `prepack` build output stays out of `npm pack --json`), and runs
   `verify:package` on that tarball. It then publishes the tarball to GitHub
   Packages with the matching dist-tag (`latest` for stable versions), unless
   that version already exists, and creates the GitHub release with the
   tarball and `SHA512SUMS`, unless the release already exists. Standalone TUIs
   update from these releases. It does not rerun the full suite: that runs on
   `main` CI.

Auto release needs **Allow GitHub Actions to create and approve pull
requests** (repository Settings > Actions > General) and a `main` ruleset that
requires no approving reviews. For a minor, major or exact version, cut it by
hand: `node scripts/release.mjs [--dry-run] minor` (or `major`, `patch`,
`0.33.0`) bumps it in a fresh worktree of `origin/main`, runs `npm ci`, the
audit, typecheck, build, `npm test` and `verify:package`, then opens and merges
the release PR with your GitHub login and waits for it to publish.

The build stamps the exact version and commit (`MOGURI_BUILD_COMMIT`, or
`git rev-parse HEAD`) into the CLI and TUI and into `dist/build-info.json`,
which the desktop's **Settings / About** reads.

When Actions cannot run, a maintainer may publish the same tag locally from a
clean checkout of the tag after the checks above, with a classic token that
has `write:packages`:

```sh
npm pack
shasum -a 512 moguri-dev-tui-<version>.tgz > SHA512SUMS
npm run verify:package -- moguri-dev-tui-<version>.tgz
npm publish moguri-dev-tui-<version>.tgz --tag <dist-tag>
gh release create v<version> moguri-dev-tui-<version>.tgz SHA512SUMS --title "Moguri TUI <version>" --generate-notes --prerelease
```

Drop `--prerelease` for a stable version. If the tag workflow runs later, it
re-verifies the tag and leaves the existing package version and release
unchanged.

## Consumers

Consumers pin the exact version and keep lockfile `sha512` integrity. Their
project `.npmrc` maps `@moguri-dev` to `https://npm.pkg.github.com`; the token
stays in the user `~/.npmrc`, or `NODE_AUTH_TOKEN` in CI. GitHub Packages
requires a token even for public packages.

The [Moguri desktop app](https://github.com/moguri-dev/moguri) bundles an
exact pin of `@moguri-dev/tui` to ship the CLI and TUI, and installs the
`moguri` command. Bump that pin after a release to deliver it in the app.
