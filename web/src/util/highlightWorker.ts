import { createHighlighterCore, stringifyTokenStyle, type HighlighterCore, type LanguageInput, type ThemedToken } from 'shiki/core';
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';
import githubDark from 'shiki/themes/github-dark.mjs';
import githubLight from 'shiki/themes/github-light.mjs';
import { parseShikiTheme, type HighlightRequest } from './highlightTheme.js';

type Request = HighlightRequest & { lines?: boolean };

interface Response {
  id: number;
  html: string | null;
  lines?: string[] | null;
}

// The DOM lib types `self` as a Window; in here it's the worker scope.
const ctx = self as unknown as {
  addEventListener(type: 'message', listener: (e: MessageEvent<Request>) => void): void;
  postMessage(message: Response): void;
};

/**
 * Curated on-demand grammar loaders instead of importing the full `shiki` bundle
 * (200+ languages + 60+ themes + onig.wasm). Covers every language mapped in
 * `fileKind.ts` plus common code-fence languages; anything unknown renders plain text.
 */
const LANG_LOADERS: Record<string, () => Promise<{ default: LanguageInput }>> = {
  typescript: () => import('shiki/langs/typescript.mjs'),
  tsx: () => import('shiki/langs/tsx.mjs'),
  javascript: () => import('shiki/langs/javascript.mjs'),
  jsx: () => import('shiki/langs/jsx.mjs'),
  json: () => import('shiki/langs/json.mjs'),
  jsonc: () => import('shiki/langs/jsonc.mjs'),
  yaml: () => import('shiki/langs/yaml.mjs'),
  markdown: () => import('shiki/langs/markdown.mjs'),
  html: () => import('shiki/langs/html.mjs'),
  xml: () => import('shiki/langs/xml.mjs'),
  css: () => import('shiki/langs/css.mjs'),
  scss: () => import('shiki/langs/scss.mjs'),
  less: () => import('shiki/langs/less.mjs'),
  python: () => import('shiki/langs/python.mjs'),
  rust: () => import('shiki/langs/rust.mjs'),
  go: () => import('shiki/langs/go.mjs'),
  java: () => import('shiki/langs/java.mjs'),
  c: () => import('shiki/langs/c.mjs'),
  cpp: () => import('shiki/langs/cpp.mjs'),
  csharp: () => import('shiki/langs/csharp.mjs'),
  ruby: () => import('shiki/langs/ruby.mjs'),
  php: () => import('shiki/langs/php.mjs'),
  kotlin: () => import('shiki/langs/kotlin.mjs'),
  swift: () => import('shiki/langs/swift.mjs'),
  zig: () => import('shiki/langs/zig.mjs'),
  lua: () => import('shiki/langs/lua.mjs'),
  latex: () => import('shiki/langs/latex.mjs'),
  toml: () => import('shiki/langs/toml.mjs'),
  ini: () => import('shiki/langs/ini.mjs'),
  bash: () => import('shiki/langs/bash.mjs'),
  docker: () => import('shiki/langs/docker.mjs'),
  make: () => import('shiki/langs/make.mjs'),
  sql: () => import('shiki/langs/sql.mjs'),
  diff: () => import('shiki/langs/diff.mjs'),
  vue: () => import('shiki/langs/vue.mjs'),
  svelte: () => import('shiki/langs/svelte.mjs'),
  proto: () => import('shiki/langs/proto.mjs'),
  graphql: () => import('shiki/langs/graphql.mjs'),
  powershell: () => import('shiki/langs/powershell.mjs'),
  hcl: () => import('shiki/langs/hcl.mjs'),
  terraform: () => import('shiki/langs/terraform.mjs'),
  dotenv: () => import('shiki/langs/dotenv.mjs'),
  nginx: () => import('shiki/langs/nginx.mjs'),
  mermaid: () => import('shiki/langs/mermaid.mjs'),
  prisma: () => import('shiki/langs/prisma.mjs'),
  dart: () => import('shiki/langs/dart.mjs'),
  regex: () => import('shiki/langs/regex.mjs'),
  csv: () => import('shiki/langs/csv.mjs'),
  log: () => import('shiki/langs/log.mjs'),
};

const LANG_ALIASES: Record<string, string> = {
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  py: 'python',
  rs: 'rust',
  rb: 'ruby',
  kt: 'kotlin',
  kts: 'kotlin',
  cs: 'csharp',
  'c++': 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  h: 'c',
  hpp: 'cpp',
  sh: 'bash',
  zsh: 'bash',
  shell: 'bash',
  shellscript: 'bash',
  fish: 'bash',
  ps1: 'powershell',
  pwsh: 'powershell',
  yml: 'yaml',
  md: 'markdown',
  dockerfile: 'docker',
  makefile: 'make',
  patch: 'diff',
  tf: 'terraform',
  tfvars: 'terraform',
  protobuf: 'proto',
  env: 'dotenv',
  tex: 'latex',
  svg: 'xml',
  htm: 'html',
  gql: 'graphql',
  jsonl: 'json',
};

function resolveLang(raw: string): string {
  const key = raw.trim().toLowerCase();
  if (!key || key === 'text' || key === 'plaintext' || key === 'txt') return 'text';
  const canonical = LANG_ALIASES[key] ?? key;
  return canonical in LANG_LOADERS ? canonical : 'text';
}

/**
 * One highlighter with NO languages up front: grammars load on demand so the worker
 * only fetches chunks actually rendered. Both app themes are bundled directly so
 * switching themes never waits on a network request.
 */
let highlighterPromise: Promise<HighlighterCore> | null = null;

function base(): Promise<HighlighterCore> {
  if (!highlighterPromise) {
    highlighterPromise = createHighlighterCore({
      themes: [githubDark, githubLight],
      langs: [],
      engine: createJavaScriptRegexEngine({ forgiving: true }),
    });
  }
  return highlighterPromise;
}

const loaded = new Set<string>();
const failed = new Set<string>();

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** One line of Shiki tokens as an HTML fragment, without the surrounding `<span class="line">`. */
function tokenLineToHtml(tokens: ThemedToken[]): string {
  return tokens
    .map((token) => {
      const content = escapeHtml(token.content);
      if (!token.htmlStyle) return content;
      const style = stringifyTokenStyle(token.htmlStyle);
      return style ? `<span style="${escapeHtml(style)}">${content}</span>` : content;
    })
    .join('');
}

async function highlightLines(
  hl: HighlighterCore,
  code: string,
  lang: string,
  theme: ReturnType<typeof parseShikiTheme>,
): Promise<string[]> {
  const result = hl.codeToTokens(code, { lang, theme });
  return result.tokens.map(tokenLineToHtml);
}

ctx.addEventListener('message', (e) => {
  const { id, code, lang, lines } = e.data;
  const theme = parseShikiTheme(e.data.theme);
  void (async () => {
    try {
      const hl = await base();
      const canonical = resolveLang(lang);
      let useLang = 'text';
      if (canonical !== 'text' && !failed.has(canonical)) {
        if (!loaded.has(canonical)) {
          const loader = LANG_LOADERS[canonical];
          if (loader) {
            try {
              const mod = await loader();
              await hl.loadLanguage(mod.default);
              loaded.add(canonical);
            } catch {
              failed.add(canonical);
            }
          }
        }
        if (loaded.has(canonical)) useLang = canonical;
      }
      if (lines) {
        const out = await highlightLines(hl, code, useLang, theme);
        ctx.postMessage({ id, html: null, lines: out });
      } else {
        ctx.postMessage({ id, html: hl.codeToHtml(code, { lang: useLang, theme }) });
      }
    } catch {
      ctx.postMessage({ id, html: null, lines: null });
    }
  })();
});
