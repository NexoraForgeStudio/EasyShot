# Contributing to EasyShot

See the [build instructions](README.md#build-from-source) for platform prerequisites and setup. For security issues, use the [private reporting process](SECURITY.md).

## Development

1. Create a branch for one change. Reproduce the issue with synthetic media.
2. Keep comments in English. Retain localized UI strings and add matching English entries for new translation keys.
3. Run `npm run build` followed by `npm test` on macOS or `npm run test:windows` on Windows. For UI changes, also run the relevant Playwright specs in a graphical session. Live capture tests require explicit local consent.
4. For packaging changes, run `npm run package:mac` or `npm run package:win` on the target host. Verify the packaged media engine, source archives and licenses.
5. In the pull request, explain the behavior change and list the platforms, tests, and any remaining gaps. Use sanitized screenshots only.

## Rights and attribution

By submitting a contribution, you agree to license your own contribution under GPL-3.0-only. Submit only work you are entitled to share. For third-party material, include the upstream source, exact version, license, copyright notice, and any changes. Update [the inventory](THIRD_PARTY.md) and the binary notices when appropriate.

Do not commit credentials, signing identities, captures from personal devices, dependency folders, or generated installers.
