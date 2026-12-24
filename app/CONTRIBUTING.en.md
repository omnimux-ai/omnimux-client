# Contributing (Desktop Subtree)

Thank you for wanting to contribute to **OmniMux Desktop** (for the full-repository guide, see the root [`CONTRIBUTING.md`](../CONTRIBUTING.md)). Whether you are a regular user, a plugin author, or a developer, there is a way to contribute that fits you.

## Regular users: use, report, and spread the word

- Report problems or odd behavior in an [issue](https://github.com/omnimux-ai/omnimux-client/issues): include your operating system (macOS / Windows), application version, and reproduction steps.
- Feature ideas and improvement suggestions are welcome in issues or [GitHub Discussions](https://github.com/omnimux-ai/omnimux-client/discussions).
- Join the [community channels](../README.md#community) (Discord, WeChat group, GitHub Discussions) and help other users.
- Write tutorials or experience posts, or help improve and translate the documentation.
- Suggest ecosystem projects for the [related links](README.en.md#related-links-deepseek-harness-ecosystem) section.

## Plugin authors: extend the ecosystem

DSH is built around plugins. If you write plugins, start with:

- [Plugin development](docs/plugin-development.en.md): how to write ordinary DSH plugins and Desktop plugins.
- [DSH plugin ecosystem manifesto](docs/plugin-ecosystem.en.md): our vision of an open, composable, sustainable ecosystem, and the three principles — composition first, declare clearly, compatibility first.
- [DSH Community Fabric Draft](dsh-community-fabric/README.md): join the public discussion of manifests, capabilities, Host Descriptors, and event contracts.
- [Community Market design](dsh-community-market/docs/market-shell.md): how the built-in market discovers plugins and why listing is not a security review.

Plugins that follow the manifesto coexist better with other plugins and are easier to discover and trust in the marketplace.

## Developers: contribute code

### Development environment

Run `git submodule update --init --recursive` at the repository root, then run Yarn commands inside `app/`:

```sh
cd app
corepack yarn install --immutable
corepack yarn check   # full headless gate: build, typecheck, tests, and smokes
corepack yarn dev     # launch the application when a graphical session is available
```

### Repository boundaries (please read before starting)

- `deepseek-harness/` is the pinned upstream submodule. **Desktop development never edits files inside it**; upstream updates land through separate pin commits.
- Desktop code lives in `dsh-desktop-next/`; `dsh-community-market/` is the active, built-in Community Market Host/Client workspace package, while `dsh-community-fabric/` remains a documentation-only community-standard Draft. All three owned packages share the `app/` Yarn workspace.
- Builds, typechecks, unit tests, and smoke checks must stay headless-safe.

### Commits and pull requests

- Use conventional commit messages (for example `fix(desktop): ...`, `docs: ...`).
- Run `yarn check` and keep it green before committing.
- After changing production dependencies, run `yarn workspace dsh-desktop-next verify:notices` to refresh the third-party notices and commit the updated `dsh-desktop-next/THIRD_PARTY_NOTICES.md`.
- Documentation changes should stay bilingual and update the corresponding `*.i18n.yaml` hash records (`corepack yarn check:bilingual-docs`).
- Describe the change, its motivation, and how it was verified in the PR; merge after CI passes.

## Contact

If you would like to join the team or discuss technical collaboration, contact us at [hello@omnimux.ai](mailto:hello@omnimux.ai).

## Code of conduct

Be kind and respectful, and stick to the topic. We want a community that welcomes newcomers. The [Contributor Covenant](CODE_OF_CONDUCT.en.md) applies to all project spaces.
