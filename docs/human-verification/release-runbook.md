# First signed release runbook

Closes the deferral "release signing and publishing: an exercised run" (`docs/IMPLEMENTATION_STATUS.md`, `docs/SECURITY_VERIFICATION.md` last row of the checklist, `docs/DEVELOPER_GUIDE.md` "Release workflow"). The workflow already exists: `.github/workflows/release.yml`. Nothing here is automated away on purpose: a person with admin rights on `ramanacr/icon-forge`, an npm account and a terminal with `gh`, `git`, `npm`, `docker` and `cosign` runs it. Placeholders: `X.Y.Z` is the version you choose (SemVer, for example `0.1.0`), `$TAG` is `vX.Y.Z`.

## What the workflow does (read before you start)

A push of a tag matching `v[0-9]+.[0-9]+.[0-9]+*` starts four jobs:

| Job | What it does | Effect of `RELEASE_PUBLISH` |
| --- | --- | --- |
| `verify` | Calls `ci.yml` (foundations, outline, parity, perf, devserver, web-container) | none |
| `cli` | Builds the CLI, `scripts/prepare-cli-package.mjs ${tag#v}` stages `dist/npm-cli` (`@iconforge/cli`) | `true`: `npm publish --provenance --access public` using secret `NPM_TOKEN`. Otherwise `npm publish --dry-run` |
| `image` | Builds `deploy/web/Dockerfile` with SBOM and provenance (`mode=max`) as `ghcr.io/ramanacr/icon-forge/web:$TAG` | `true`: logs in to GHCR with `GITHUB_TOKEN`, pushes, and signs the digest keyless with `cosign sign --yes`. Otherwise it only builds locally and runs the Trivy scan (CRITICAL/HIGH, fixable) |
| `release` | `gh release create "$TAG" --generate-notes --verify-tag` | **Runs in both modes**: even a dry-run tag creates a GitHub release |

Consequences: do not use a tag on the real repository as a dry run unless you are prepared to delete the release and tag afterwards. Use the local and fork dry runs below first.

Known gap to decide before the real run: the `image` job grants `attestations: write` but has no `actions/attest-build-provenance` step. The registry therefore holds BuildKit SBOM and provenance attestations and a cosign signature, but **no GitHub artifact attestation**, so `gh attestation verify` for the image will find nothing. Either accept that (verify with `cosign` and `docker buildx imagetools inspect`, section 5) or add the step (after `Sign the image by digest`, only when `RELEASE_PUBLISH == 'true'`):

```yaml
      - uses: actions/attest-build-provenance@v2
        if: ${{ vars.RELEASE_PUBLISH == 'true' }}
        with:
          subject-name: ${{ env.IMAGE }}
          subject-digest: ${{ steps.build.outputs.digest }}
          push-to-registry: true
```

Test any workflow change through the fork dry run before the real tag.

## 1. Preconditions (checklist)

- [ ] `main` is at the commit you will release and its CI is green (six jobs completed: foundations, outline, parity, perf, devserver, web-container). `git fetch && git status -sb` shows nothing ahead or behind.
- [ ] Other human-verification kits you want finished before GA are closed or consciously deferred ([usability study](usability-study.md), [timings](reference-hardware-timings.md), [accessibility audit](at-audit.md), [pen test](pentest-brief.md)).
- [ ] The repository is public (npm provenance and keyless cosign transparency need it; private repositories cannot publish provenance).
- [ ] An npm account with 2FA, and the scope `@iconforge` exists or you can create it (`npm org create` or the npm website). If the scope is taken, change `name` in `scripts/prepare-cli-package.mjs` first, and update the docs.
- [ ] Docker and cosign installed locally for verification: `cosign version`, `docker version`, `gh auth status`.
- [ ] Choose the version. The tag, the npm version and the image tag all derive from it. SemVer pre-releases (`0.1.0-rc.1`) publish to npm under the `latest` tag by default; if you use one, add `--tag next` yourself or accept it.

## 2. Dry run (no credentials, nothing published)

### 2a. Local, safe

```bash
pnpm install --frozen-lockfile
pnpm --filter @iconforge/cli build
node scripts/prepare-cli-package.mjs X.Y.Z-dryrun         # stages dist/npm-cli
(cd dist/npm-cli && npm pack --dry-run && npm publish --dry-run --access public)   # lists files, no upload
docker build -f deploy/web/Dockerfile -t ghcr.io/ramanacr/icon-forge/web:dryrun .
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock aquasec/trivy:0.58.0 image \
  --severity CRITICAL,HIGH --exit-code 1 --ignore-unfixed ghcr.io/ramanacr/icon-forge/web:dryrun
```

Expect: the package lists only `dist/iconforge.mjs`, `LICENSE`, `package.json`, `README.md`; the Trivy scan exits 0.

### 2b. Workflow dry run in a fork (recommended, first time)

1. Fork `ramanacr/icon-forge` to a personal account, enable Actions on the fork. Do **not** set `RELEASE_PUBLISH` or `NPM_TOKEN` there.
2. `git push <fork> main:main` then `git tag vX.Y.Z-dryrun.1 && git push <fork> vX.Y.Z-dryrun.1` (the tag goes to the fork only: `git push <fork> ...`, never `origin`).
3. Watch `gh run watch --repo <you>/icon-forge`. Expect `verify` green, `cli` "dry run" step green, `image` build and Trivy green, signing steps skipped, `release` creating a release in the fork.
4. Delete: `gh release delete vX.Y.Z-dryrun.1 --repo <you>/icon-forge --cleanup-tag --yes`.

### 2c. Dry run on the real repository (only if you accept the side effect)

Leave `RELEASE_PUBLISH` unset, push `vX.Y.Z-dryrun.1` to `origin`, and afterwards run `gh release delete vX.Y.Z-dryrun.1 --cleanup-tag --yes`. A release and tag will be visible briefly and notifications may go to watchers.

## 3. Configure publishing (once, by an admin)

1. **npm token.** On npmjs.com: Access Tokens, Generate New Token, Granular. Permissions: Read and write; Packages and scopes limited to the `@iconforge` scope; **bypass two-factor authentication** enabled (required for CI); expiry 30 to 90 days. Copy it once.
2. **Repository secret.** `gh secret set NPM_TOKEN --repo ramanacr/icon-forge` (paste the token when asked). Settings: Secrets and variables, Actions, Secrets.
3. **GitHub Actions settings** (Settings, Actions, General): Workflow permissions can stay "Read repository contents"; the workflow's `permissions:` blocks request `packages: write`, `id-token: write` and `contents: write` per job. Make sure Actions are allowed to run on tags and that reusable-workflow calls are permitted.
4. **Publish switch.** Only when you are ready to push the tag: `gh variable set RELEASE_PUBLISH --body true --repo ramanacr/icon-forge`. (Settings, Secrets and variables, Actions, Variables.) Without it everything stays a dry run.
5. **GHCR visibility.** The first push creates the package `ghcr.io/ramanacr/icon-forge/web` as private, linked to the repository. After the first successful run, set its visibility to Public under the package settings if consumers should pull without logging in.

## 4. Cut the release

```bash
git switch main && git pull --ff-only
git rev-parse HEAD                      # confirm this is the commit CI verified
git tag -s vX.Y.Z -m "IconForge X.Y.Z"  # -a if you do not sign commits; the workflow does not require a signed tag
git push origin vX.Y.Z
gh run list --workflow release.yml --limit 1
gh run watch                            # all of: verify, cli, image, release must finish successfully
```

If a job fails: do not re-push the same tag. Fix forward on `main`, delete the failed tag (`git push origin :refs/tags/vX.Y.Z`, `gh release delete vX.Y.Z --cleanup-tag --yes` if a release exists) only if nothing was published; if something was published, release a new patch version instead (npm versions cannot be reused).

## 5. Verify what was published

Set `V=X.Y.Z`, `TAG=vX.Y.Z`, `IMAGE=ghcr.io/ramanacr/icon-forge/web`.

**GitHub release:** `gh release view $TAG` shows generated notes and the tag.

**npm package and provenance:**

```bash
npm view @iconforge/cli@$V version dist.tarball dist.attestations
mkdir /tmp/verify-cli && cd /tmp/verify-cli && npm init -y >/dev/null && npm install @iconforge/cli@$V
npm audit signatures                    # expect: "verified registry signatures" and "verified attestations"
npx iconforge --help
```

The npm package page also shows "Built and signed on GitHub Actions" with a link to the workflow run. The attestation must name `ramanacr/icon-forge`, the workflow `.github/workflows/release.yml` and the tag ref.

**Container image signature (keyless cosign):**

```bash
DIGEST=$(docker buildx imagetools inspect $IMAGE:$TAG --format '{{json .Manifest.Digest}}' | tr -d '"')
cosign verify "$IMAGE@$DIGEST" \
  --certificate-identity-regexp '^https://github.com/ramanacr/icon-forge/\.github/workflows/release\.yml@refs/tags/v' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
cosign tree "$IMAGE@$DIGEST"
```

Expect a JSON result listing the claims, the certificate identity and the transparency-log entry, exit 0. Verifying a tag instead of the digest is weaker; always verify by digest.

**BuildKit SBOM and provenance attached to the image:**

```bash
docker buildx imagetools inspect $IMAGE:$TAG --format '{{json .Provenance}}' | head -c 1500
docker buildx imagetools inspect $IMAGE:$TAG --format '{{json .SBOM}}' | head -c 1500
```

The provenance `buildType` should be the BuildKit/GitHub Actions one and its source should be this repository at the tagged commit.

**GitHub artifact attestation (only if you added the attest step from the gap above):**

```bash
gh attestation verify oci://$IMAGE:$TAG --repo ramanacr/icon-forge
gh attestation verify "$(npm pack @iconforge/cli@$V)" --repo ramanacr/icon-forge   # not expected to pass: npm provenance is stored with npm/Sigstore, use npm audit signatures
```

**Run the image as deployed:**

```bash
docker run --rm --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges -p 8080:8080 $IMAGE@$DIGEST &
curl -sI http://127.0.0.1:8080/ | grep -i -E "content-security-policy|cross-origin|strict-transport|x-content-type"
curl -s http://127.0.0.1:8080/healthz
```

## 6. Record the evidence

1. Save the outputs of section 5 (commands and results, with the run URL and image digest) in `docs/human-verification/results/release-$TAG.md`.
2. Update the docs: `docs/IMPLEMENTATION_STATUS.md` (add "First signed release (date)" with tag, run URL, digest, npm version; remove "release signing and publishing" from the remaining items in the summary), `docs/SECURITY_VERIFICATION.md` (last row of the threat-model checklist: "exercised", with the evidence link), `docs/DEVELOPER_GUIDE.md` (replace "Release signing has not been exercised yet."), `docs/BLOCKERS.md` (resolved row).
3. Housekeeping: delete or rotate `NPM_TOKEN` if it was short-lived; confirm the token is not printed in any run log; confirm `RELEASE_PUBLISH` stays `true` only while you want tags to publish.

## 7. Rollback and mistakes

- npm: `npm unpublish @iconforge/cli@$V` is allowed within 72 hours when nothing depends on it; otherwise `npm deprecate @iconforge/cli@$V "reason"` and publish a patch.
- Image: delete the version in the GHCR package settings (or `gh api -X DELETE /user/packages/container/icon-forge%2Fweb/versions/<id>`), then publish a patch. Signatures stay in the public transparency log; that is expected.
- GitHub release and tag: `gh release delete $TAG --cleanup-tag --yes`.
- Leaked token: revoke it on npm immediately, then rotate and check run logs.
