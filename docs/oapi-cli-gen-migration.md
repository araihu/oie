# oiectl generator migration

## Scope

Use `go.araihu.com/oapi-cli-gen/generator` from v0.2.0 in the tools module.
Keep the engine, standalone CLI and OpenAPI contracts at their existing paths.
The generator stays a build dependency. Consumers of the compiled CLI do not
need to change installation commands or regenerate anything.

Both desktop and oiectl corresponding-source archives must include the same
generator sources selected by the tools module. Resolve the actual generator
used by the checked-out source, including older tagged trees that used the
GitHub module. Preserve the Go proxy layout and the MIT notice. Historical
release notes and links to GitHub pull requests remain unchanged.

## Verification

- Check the tools module selects the vanity path at v0.2.0 without a replace.
- Regenerate through the repository wrapper and run its drift check. The
  wrapper owns the generator identity in the output. Investigate any changes
  to generated commands, flags, runtime or the OpenAPI bundle.
- Verify the source packaging path and version with both the new tools module
  and the previous pin. Check the generator license against the release.
- Build and test oiectl, run make check and submit through Required CI.

Rollback restores the previous tools imports, module metadata and any related
packaging or generated changes together. Do not change historical releases.
