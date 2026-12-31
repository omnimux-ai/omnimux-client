import { readFile } from "node:fs/promises";
import { basename, dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { defineConfig } from "tsdown";

const CSS_PREFIX = "\0dsh-ui-kit-css:";
const CSS_SUFFIX = ".mjs";
const EXTERNALS = [
  "react",
  "react/jsx-runtime",
  "react/jsx-dev-runtime",
  "react-dom",
  "react-dom/client",
  "@deepseek-ai/dsh-client-ui-primitives",
] as const;

function hashClass(file: string, local: string): string {
  const base = basename(file, ".module.css").replace(/[^A-Za-z0-9_-]/g, "-");
  return `dshUk-${base}-${local}`;
}

/**
 * Stable CSS Modules transform for the library build.
 * Local class selectors become `dshUk-<file>-<local>`; the mapping is
 * injected at module load so consumers do not need a CSS pipeline.
 */
function transformCssModule(file: string, source: string): { css: string; map: Record<string, string> } {
  const map: Record<string, string> = {};
  const css = source.replace(/\.([A-Za-z_][\w-]*)/g, (_full, local: string) => {
    const hashed = hashClass(file, local);
    map[local] = hashed;
    return `.${hashed}`;
  });
  return { css, map };
}

function cssModulesPlugin() {
  const injectHelper = resolve(
    dirname(fileURLToPath(import.meta.url)),
    "src/internal/injectCss.ts",
  );

  return {
    name: "dsh-ui-kit-css-modules",
    resolveId(source: string, importer?: string) {
      if (!source.endsWith(".module.css")) return null;
      const file = importer === undefined ? source : resolve(dirname(importer), source);
      // 产物的 #region 注释走包根相对路径：任意工作树构建产出与主检出逐字节一致。
      const rel = relative(dirname(fileURLToPath(import.meta.url)), file).split(sep).join('/');
      return `${CSS_PREFIX}${rel}${CSS_SUFFIX}`;
    },
    async load(id: string) {
      if (!id.startsWith(CSS_PREFIX)) return null;
      const file = id.slice(CSS_PREFIX.length, -CSS_SUFFIX.length);
      const raw = await readFile(file, "utf8");
      const { css, map } = transformCssModule(file, raw);
      return [
        `import { injectCss } from ${JSON.stringify(injectHelper)};`,
        `injectCss(${JSON.stringify(basename(file))}, ${JSON.stringify(css)});`,
        `export default ${JSON.stringify(map)};`,
      ].join("\n");
    },
  };
}

function externalizeRootUiKitPlugin() {
  return {
    name: "dsh-ui-kit-externalize-root",
    resolveId(source: string, importer?: string) {
      if (!importer || !importer.replace(/\\/g, "/").includes("/src/picker-dialog/")) return null;
      if (source === "../button/Button.tsx" || source === "../dialog/Dialog.tsx") {
        return { id: "dsh-ui-kit", external: true };
      }
      return null;
    },
  };
}

const sharedConfig = {
  format: "esm" as const,
  platform: "neutral" as const,
  target: "es2022" as const,
  dts: true,
  sourcemap: true,
  fixedExtension: false,
  deps: {
    neverBundle: [...EXTERNALS, "dsh-ui-kit"],
  },
  plugins: [cssModulesPlugin()],
};

function externalizeBaseInPrimitivesPlugin() {
  return {
    name: "dsh-ui-kit-externalize-button-base",
    resolveId(source: string, importer?: string) {
      if (!importer || !importer.replace(/\\/g, "/").includes("/src/picker-dialog/")) return null;
      if (source === "../button/Button.tsx") {
        return { id: "\0picker-primitives-noop-button", moduleSideEffects: false };
      }
      return null;
    },
    load(id: string) {
      if (id === "\0picker-primitives-noop-button") {
        return "export const Button = () => null;";
      }
      return null;
    },
  };
}

export default defineConfig([
  {
    ...sharedConfig,
    name: "dsh-ui-kit",
    entry: {
      index: "src/index.ts",
      "social-card": "src/social-card/index.ts",
    },
    outDir: "lib",
    clean: false,
  },
  {
    ...sharedConfig,
    name: "dsh-ui-kit-picker-dialog",
    entry: {
      "picker-dialog": "src/picker-dialog/index.ts",
    },
    outDir: "lib",
    clean: false,
    plugins: [externalizeRootUiKitPlugin(), cssModulesPlugin()],
  },
  {
    ...sharedConfig,
    name: "dsh-ui-kit-picker-primitives",
    entry: {
      "picker-primitives": "src/picker-dialog/primitives.ts",
    },
    outDir: "lib",
    clean: false,
    plugins: [externalizeBaseInPrimitivesPlugin(), cssModulesPlugin()],
  },
  {
    ...sharedConfig,
    name: "dsh-ui-kit-sidebar-entry",
    entry: {
      "sidebar-entry": "src/stage/createSidebarEntry.ts",
    },
    outDir: "lib",
    clean: false,
  },
  {
    ...sharedConfig,
    name: "dsh-ui-kit-duration-control",
    entry: {
      "duration-control": "src/duration-control-entry.ts",
    },
    outDir: "lib",
    clean: false,
  },
  {
    ...sharedConfig,
    name: "dsh-ui-kit-slim-entries",
    entry: {
      tokens: "src/tokens-entry.ts",
      button: "src/button-entry.ts",
      controls: "src/controls-entry.ts",
      "action-card": "src/action-card-entry.ts",
    },
    outDir: "lib",
    clean: false,
  },
]);
