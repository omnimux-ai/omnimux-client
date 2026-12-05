# Remove retired product creation prompts

The product package exports the Host entry and the assets stage UI. Those entry graphs use the product library, the `products:ops` section and the two bundled analysis skills. The old create-prompt module, its nine text resources and the tests that call it are outside both runtime graphs. This follows the removal approach in [the retired plugin paths spec](prune-retired-plugin-paths.spec.md).

Delete the module and its unused resources. The product skill tests will check the two current skill names and the existing brand strategy fields. The mounted tool tests will also verify the operation prompt section.

## Acceptance

- Verify the seven registered tools and their schemas, the product routes, the `products:ops` section, and both analysis skill registrations.
- Exercise physical and digital records in the isolated product library. Verify that link import fills the draft, save and subsequent edits preserve record identity, strategy and media, and `products_get` reads the saved record.
- Verify duplicate names, empty source pages, and analysis service or schema failures through the existing paths.
- Compare the published file set before and after. Run the affected package tests, plugin build and workspace gates. Report source, tests, and removed text resources separately.

## 旧标准变更

The retired prompt assembly sanitized placeholder syntax, defined two draft sections and concatenated text for a superseded analysis flow. The two live skills are checked for clean bodies and their field vocabulary. The headless input uses the actual URL and page body, and schema tests cover digital fields and the physical category limit. The tools suite checks the live registered prompt. The archived resource check exercised only files being removed.

- `plugins/plugins/omnimux-products/src/create-prompts.test.js` :: `sanitizeDshPromptVars`
- `plugins/plugins/omnimux-products/src/create-prompts.test.js` :: `rewrites complete {{name}} groups to guillemet markers`
- `plugins/plugins/omnimux-products/src/create-prompts.test.js` :: `leaves lone {{ without }} and already-sanitized text alone`
- `plugins/plugins/omnimux-products/src/create-prompts.test.js` :: `create prompt sections (pure)`
- `plugins/plugins/omnimux-products/src/create-prompts.test.js` :: `exports CREATE_PROMPT_SECTIONS with stable name/order`
- `plugins/plugins/omnimux-products/src/create-prompts.test.js` :: `digital text carries YAML anchors + CoT appendix`
- `plugins/plugins/omnimux-products/src/create-prompts.test.js` :: `assembled digital/physical text has no DSH-shaped Mustache`
- `plugins/plugins/omnimux-products/src/create-prompts.test.js` :: `physical text carries import / semantic / enhancement when-to-use`
- `plugins/plugins/omnimux-products/src/create-prompts.test.js` :: `import-from-link.v9.txt itself never contains 请访问`
- `plugins/plugins/omnimux-products/src/create-prompts.test.js` :: `archive fallback is on disk but never registered`
- `plugins/plugins/omnimux-products/src/products-skills.test.js` :: `wires bundled skill provider registration inside plugin apply(ctx)`
  - The old assertion read the expected names from plugin constants. The expected public names are now literals so a shared rename will fail the test. The provider count and rank checks still apply.
