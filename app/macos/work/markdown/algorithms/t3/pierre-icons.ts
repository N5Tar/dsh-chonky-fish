// Adapted from T3 Code 18890592 pierre-icons.ts and PierreEntryIcon.tsx (MIT).
// The host includes the complete sprite in the document at build time.
import { createFileTreeIconResolver, type FileTreeIcons } from "@pierre/trees";

declare const __WORK_PATH_LIMIT__: number;

const T3_PIERRE_ICONS = {
  set: "complete",
  colored: true,
  byFileName: {
    "package.json": "file-tree-builtin-npm",
    "tsconfig.json": "file-tree-builtin-typescript",
    "agents.md": "t3-file-icon-agents",
    "pnpm-lock.yaml": "t3-file-icon-pnpm",
    "pnpm-lock.yml": "t3-file-icon-pnpm",
    "pnpm-workspace.yaml": "t3-file-icon-pnpm",
    "pnpm-workspace.yml": "t3-file-icon-pnpm",
    "pnpmfile.js": "t3-file-icon-pnpm",
    "pnpmfile.cjs": "t3-file-icon-pnpm",
    "mix.lock": "t3-file-icon-elixir",
    "vitest.config.js": "t3-file-icon-vitest",
    "vitest.config.ts": "t3-file-icon-vitest",
    "vitest.config.mjs": "t3-file-icon-vitest",
    "vitest.config.mts": "t3-file-icon-vitest",
    "vitest.config.cjs": "t3-file-icon-vitest",
    "vitest.config.cts": "t3-file-icon-vitest",
    "vitest.workspace.js": "t3-file-icon-vitest",
    "vitest.workspace.ts": "t3-file-icon-vitest",
    "vitest.workspace.mjs": "t3-file-icon-vitest",
    "vitest.workspace.mts": "t3-file-icon-vitest",
    "rolldown.config.js": "t3-file-icon-rolldown",
    "rolldown.config.ts": "t3-file-icon-rolldown",
    "rolldown.config.mjs": "t3-file-icon-rolldown",
    "rolldown.config.mts": "t3-file-icon-rolldown",
    "rolldown.config.cjs": "t3-file-icon-rolldown",
    "rolldown.config.cts": "t3-file-icon-rolldown",
    ".oxlintrc.jsonc": "file-tree-builtin-oxc",
    "oxlint.config.ts": "file-tree-builtin-oxc",
    "oxlint.config.mts": "file-tree-builtin-oxc",
    ".oxfmtrc.json": "file-tree-builtin-oxc",
    ".oxfmtrc.jsonc": "file-tree-builtin-oxc",
    "oxfmt.config.ts": "file-tree-builtin-oxc",
    "oxfmt.config.mts": "file-tree-builtin-oxc",
  },
  byFileExtension: {
    ...Object.fromEntries(
      ["avi", "m2t", "m2ts", "m4v", "mkv", "mov", "mp4", "ogv", "webm"].map((extension) => [extension, "t3-file-icon-video"]),
    ),
    "test.js": "t3-file-icon-javascript-test",
    "spec.js": "t3-file-icon-javascript-test",
    "test.jsx": "t3-file-icon-javascript-test",
    "spec.jsx": "t3-file-icon-javascript-test",
    "test.ts": "t3-file-icon-typescript-test",
    "spec.ts": "t3-file-icon-typescript-test",
    "test.tsx": "t3-file-icon-typescript-test",
    "spec.tsx": "t3-file-icon-typescript-test",
    m: "t3-file-icon-objc",
    mm: "t3-file-icon-objc",
    pdf: "t3-file-icon-pdf",
    doc: "t3-file-icon-word",
    docx: "t3-file-icon-word",
    odt: "t3-file-icon-word",
    rtf: "t3-file-icon-word",
    xls: "t3-file-icon-spreadsheet",
    xlsx: "t3-file-icon-spreadsheet",
    ods: "t3-file-icon-spreadsheet",
    csv: "t3-file-icon-spreadsheet",
    tsv: "t3-file-icon-spreadsheet",
    ppt: "t3-file-icon-slides",
    pptx: "t3-file-icon-slides",
    odp: "t3-file-icon-slides",
    epub: "t3-file-icon-epub",
    cs: "t3-file-icon-csharp",
    csx: "t3-file-icon-csharp",
    dart: "t3-file-icon-dart",
    diff: "t3-file-icon-diff",
    patch: "t3-file-icon-diff",
    ex: "t3-file-icon-elixir",
    exs: "t3-file-icon-elixir",
    hs: "t3-file-icon-haskell",
    heic: "file-tree-builtin-image",
    heif: "file-tree-builtin-image",
    lhs: "t3-file-icon-haskell",
    java: "t3-file-icon-java",
    kt: "t3-file-icon-kotlin",
    kts: "t3-file-icon-kotlin",
    lua: "t3-file-icon-lua",
    luau: "t3-file-icon-lua",
    php: "t3-file-icon-php",
    ps1: "t3-file-icon-powershell",
    psm1: "t3-file-icon-powershell",
    psd1: "t3-file-icon-powershell",
    r: "t3-file-icon-r",
    scala: "t3-file-icon-scala",
    toml: "t3-file-icon-toml",
    xml: "t3-file-icon-xml",
    xsd: "t3-file-icon-xml",
    xsl: "t3-file-icon-xml",
    xslt: "t3-file-icon-xml",
  },
} satisfies FileTreeIcons;

const completeIconResolver = createFileTreeIconResolver(T3_PIERRE_ICONS);

const LANGUAGE_EXTENSION_ALIASES: Record<string, string> = {
  bash: "sh",
  csharp: "cs",
  elixir: "ex",
  haskell: "hs",
  javascript: "js",
  jsx: "jsx",
  kotlin: "kt",
  markdown: "md",
  mdx: "mdx",
  plaintext: "txt",
  powershell: "ps1",
  python: "py",
  ruby: "rb",
  rust: "rs",
  shell: "sh",
  shellscript: "sh",
  swift: "swift",
  typescript: "ts",
  tsx: "tsx",
  yaml: "yml",
};

const LANGUAGE_FILE_NAMES: Record<string, string> = {
  dockerfile: "Dockerfile",
};

export function syntheticFileNameForLanguageId(languageId: string): string {
  const normalized = languageId.toLowerCase();
  const lookup = (names: Record<string, string>) =>
    Object.hasOwn(names, normalized) ? names[normalized] : undefined;
  return lookup(LANGUAGE_FILE_NAMES) ?? `file.${lookup(LANGUAGE_EXTENSION_ALIASES) ?? normalized}`;
}

function resolveFileIcon(pathValue: string) {
  const icon = completeIconResolver.resolveIcon("file-tree-icon-file", pathValue);
  // @pierre/trees reads extensions from plain objects, so `.constructor` resolves to Object.prototype.
  const token: unknown = icon?.token;
  return token === undefined || typeof token === "string"
    ? icon
    : completeIconResolver.resolveIcon("file-tree-icon-file", "file");
}

const lightColors: Record<string, string> = {
  astro: "#a631be",
  babel: "#d5a910",
  bash: "#199f43",
  biome: "#1a85d4",
  bootstrap: "#693acf",
  browserslist: "#d5a910",
  bun: "#594c5b",
  c: "#1a85d4",
  claude: "#d47628",
  cpp: "#1a85d4",
  css: "#693acf",
  database: "#a631be",
  default: "#84848a",
  docker: "#1a85d4",
  eslint: "#693acf",
  git: "#ff8c5b",
  go: "#1ca1c7",
  graphql: "#d32a61",
  html: "#d47628",
  image: "#d32a61",
  javascript: "#d5a910",
  json: "#d47628",
  markdown: "#199f43",
  mcp: "#17a5af",
  nextjs: "#84848a",
  npm: "#d52c36",
  oxc: "#1ca1c7",
  postcss: "#d52c36",
  prettier: "#17a5af",
  python: "#1a85d4",
  react: "#1ca1c7",
  ruby: "#d52c36",
  rust: "#d47628",
  sass: "#d32a61",
  stylelint: "#84848a",
  svelte: "#d52c36",
  svg: "#d47628",
  svgo: "#199f43",
  swift: "#d47628",
  table: "#17a5af",
  tailwind: "#1ca1c7",
  terraform: "#693acf",
  text: "#84848a",
  typescript: "#1a85d4",
  vite: "#a631be",
  vscode: "#1a85d4",
  vue: "#199f43",
  wasm: "#693acf",
  webpack: "#1a85d4",
  yml: "#d52c36",
  zig: "#d47628",
  zip: "#d47628",
};

export function fileIcon(path: string) {
  const icon = resolveFileIcon(path.length <= __WORK_PATH_LIMIT__ ? path : "file");
  if (!icon) return null;
  const token = icon.name === "file-tree-builtin-image" ? "image" : icon.token;
  return { name: icon.name, token, color: lightColors[token ?? "default"] };
}
