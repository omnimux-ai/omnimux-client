# Remove the retired desktop settings HTTP client

Keep the settings types and their import path. Renderer settings and the native UI already use `NextSettingsAdapter` through the `desktopNext` bridge. Remove the unused HTTP client, parsers, route table and dormant renderer actions contract. Keep one copy of the equivalent desktop browser access test suite.

## Acceptance

1. Open the desktop settings from the normal toolbar and inspect an existing profile. Verify profile selection, ordered changes, and state refresh on rejection or cancellation.
2. Check the LAN confirmation and browser link open and copy actions. Verify the live Electron bridge and the browser authorization rules with the existing distinct tests.
3. Run desktop typecheck, targeted unit tests and the legacy profile check. Compare any failures with the same dependencies at the parent commit and verify the assembled desktop when the required checks pass.

## 旧标准变更

- `app/dsh-desktop-next/tests/shared/desktop-browser-access.spec.ts` :: `*`
  - The deleted file runs the same six scenarios against the same module as `app/dsh-desktop-next/tests/desktop-browser-access.spec.ts`. Its only difference is the relative import path.
  - The retained file checks generation-scoped capabilities, invalid capabilities, changes to browser access, Electron access, marker-free browser traffic and rejection of malformed URLs. Both paths were collected by the same Vitest configuration.
