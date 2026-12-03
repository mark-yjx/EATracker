# Publish the source release

The v1.0.2 source release links to three immutable files in the same private GitLab project. The release tag identifies the application commit, the SHA-256 of its tester ZIP and the separate Git commit containing the three assets.

## Build and verify

After the merge request is merged, check the successful pipeline for the exact commit on the main branch. Set `source_sha` to that commit and `out` to an empty directory outside the checkout. In the repository root run:

```bash
tag=v1.0.2
zip="EA-Tracker-Software-Quality-${tag}.zip"
git show "${source_sha}:docs/installation-manual.pdf" > "$out/Installation-Manual.pdf"
python3 scripts/release/package.py build --repo . --ref "$source_sha" \
  --manual "$out/Installation-Manual.pdf" --out "$out/$zip"
python3 scripts/release/package.py verify "$out/$zip" --repo . --ref "$source_sha" \
  --manual "$out/Installation-Manual.pdf"
(cd "$out" && shasum -a 256 "$zip" Installation-Manual.pdf > SHA256SUMS)
```

The ZIP places the print manual at the archive root. Its manifest identifies the source commit, per-file digests and executable modes. The ZIP can be rebuilt byte-for-byte from the same committed files.

## Publish

Configure the protected CI variables `RELEASE_SERVER_URL`, `RELEASE_PROJECT_PATH` and `RELEASE_PROJECT_ID` for the GitLab project that will receive the tagged release.

Commit exactly the ZIP, `Installation-Manual.pdf` and `SHA256SUMS` at the root of a separate asset branch in the release repository, and push that branch (for example `release-assets/v1.0.2`). Record its full 40-character Git commit as `asset_sha` and the ZIP's 64-character SHA-256 as `zip_sha256`.

```bash
git tag -a "$tag" "$source_sha" -m "EA Tracker $tag" \
  -m "Software-Quality-ZIP-SHA256: $zip_sha256" \
  -m "Software-Quality-Asset-Commit: $asset_sha"
git push origin "refs/tags/$tag"
```

The tag pipeline rebuilds the ZIP, compares the three published files byte-for-byte with that build and creates the release with download links pinned to the asset commit. The runner uses the same project's GitLab job token. A retry accepts an identical release. Existing release files and tags retain their original commit IDs.

Open the release, verify its three named downloads and use the published ZIP for host acceptance. Record the source commit, ZIP digest, pipeline links and the test result for each platform.
