# Harness compatibility

> **English** | [中文](harness-compatibility.zh.md) | [Docs index](README.md)

## What this plugin supports

Inside `omnimux-client`, this plugin targets the pinned DSH `0.4.0-alpha.2` baseline. Current `package.json` `peerDependencies` cover `>=0.1.0-rc.1 <0.1.1-0 || >=0.1.1-rc.0 <0.1.2-0 || >=0.2.1-rc.3 <0.3.0-0 || >=0.2.2-rc.5 <0.3.0-0 || >=0.2.3-alpha.2 <0.3.0-0 || >=0.3.0-alpha.1 <0.4.0-0 || 0.4.0-alpha.2` (with `@deepseek-ai/cordis` `^4.0.2 || ~4.2.0-alpha.1 || ~4.2.0-alpha.4 || 4.2.2-alpha.4` and `@deepseek-ai/schemastery` `^3.18.5 || ^3.20.0-alpha.1 || 3.20.2-alpha.4`).

The notes below preserve the original upstream `0.1.x` / `0.2.x` transition rationale. "Coherent" is the operative word — a train counts only when every package this plugin needs is published on it.

The peer range now admits **two** generations at once. This plugin's own range is `>=0.1.0-rc.1 <0.1.1-0 || >=0.1.1-rc.0 <0.1.2-0 || >=0.2.1-rc.3 <0.3.0-0` — the original per-tuple branches are kept verbatim and one `>=0.2.1-rc.3 <0.3.0-0` branch is appended. The second branch is written as its own tuple because npm does not open `includePrerelease`: a single `>=0.1.5-rc.3 <0.3.0-0` range silently excludes `0.2.1-rc.3` (see "The prerelease trap" below). The 0.2.x runtime work has since landed in the same source: the settings section is the plugin's own `Config` projected by the harness's settings service (the helpers the 0.1.x generation exported are gone), and durable reads go through the session-scoped service. The peer range says "the host may be either", and both are exercised.

`0.1.2-alpha.2` is deliberately excluded on two grounds, both verified rather than assumed:

- It is **published incomplete**. `@deepseek-ai/dsh-client-runtime` has no build on that tag, so the set cannot install; `npm install` ends in `ERESOLVE`.
- It **removes API this plugin used**. `@deepseek-ai/dsh-settings` no longer exports `installSettingsSection` or `settingsNamespace`, and no subpath or sibling package exports them. (`0.2.1-rc.3` removed the same helpers but ships the replacement mechanism this plugin now uses, so that train is claimed.)

Claiming support for that incomplete train would hand users an install failure or a runtime crash, so it stays out of the range. The range widens on evidence, not optimism.

## The prerelease trap

node-semver lets a prerelease version satisfy a range **only if some comparator in that range shares its exact `major.minor.patch` tuple and itself carries a prerelease tag.** A range that looks generous does not help:

```jsonc
// looks broad, matches NO 0.1.x prerelease at all
">=0.0.1-rc.1 <0.2.0"

// explicit prerelease branch per tuple — this is what we use
">=0.1.0-rc.1 <0.1.1-0 || >=0.1.1-rc.0 <0.1.2-0"
```

The harness is on a prerelease train, so getting this wrong means every user hits `ERESOLVE` and works around it by hand. `npm run check` asserts that the peer range admits the version pinned in `devDependencies`, which is the cheapest way to keep the two in step.

## When the drift job opens an issue

(Upstream's standalone `.github/workflows/harness-compat.yml` workflow is not present in this monorepo; compatibility is gated by `omnimux-client` workspace checks.)

Work it in this order:

1. **Read the typecheck output.** A renamed or removed export names itself there.
2. **Decide whether the train is coherent.** Check that every harness package this plugin depends on actually publishes that version. An incomplete train is not something to adapt to yet.
3. **Adapt, then widen.** Fix the code first, verify against the tag, and only then extend the peer range — with a comparator that carries a prerelease tag on the new tuple.
4. **Ship it as a patch release.** The peer range is part of the package contract; changing it needs a version.

Never widen the range to silence the job. The range is a promise about what works, and the job exists to keep that promise honest.
