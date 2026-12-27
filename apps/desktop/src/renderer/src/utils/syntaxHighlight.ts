import hljs from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import c from 'highlight.js/lib/languages/c';
import cpp from 'highlight.js/lib/languages/cpp';
import csharp from 'highlight.js/lib/languages/csharp';
import css from 'highlight.js/lib/languages/css';
import dart from 'highlight.js/lib/languages/dart';
import diff from 'highlight.js/lib/languages/diff';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import elixir from 'highlight.js/lib/languages/elixir';
import go from 'highlight.js/lib/languages/go';
import graphql from 'highlight.js/lib/languages/graphql';
import ini from 'highlight.js/lib/languages/ini';
import java from 'highlight.js/lib/languages/java';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import kotlin from 'highlight.js/lib/languages/kotlin';
import less from 'highlight.js/lib/languages/less';
import lua from 'highlight.js/lib/languages/lua';
import makefile from 'highlight.js/lib/languages/makefile';
import markdown from 'highlight.js/lib/languages/markdown';
import nginx from 'highlight.js/lib/languages/nginx';
import perl from 'highlight.js/lib/languages/perl';
import php from 'highlight.js/lib/languages/php';
import powershell from 'highlight.js/lib/languages/powershell';
import protobuf from 'highlight.js/lib/languages/protobuf';
import python from 'highlight.js/lib/languages/python';
import ruby from 'highlight.js/lib/languages/ruby';
import rust from 'highlight.js/lib/languages/rust';
import scss from 'highlight.js/lib/languages/scss';
import sql from 'highlight.js/lib/languages/sql';
import swift from 'highlight.js/lib/languages/swift';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';

hljs.registerLanguage('bash', bash);
hljs.registerLanguage('c', c);
hljs.registerLanguage('cpp', cpp);
hljs.registerLanguage('csharp', csharp);
hljs.registerLanguage('css', css);
hljs.registerLanguage('dart', dart);
hljs.registerLanguage('diff', diff);
hljs.registerLanguage('dockerfile', dockerfile);
hljs.registerLanguage('elixir', elixir);
hljs.registerLanguage('go', go);
hljs.registerLanguage('graphql', graphql);
hljs.registerLanguage('ini', ini);
hljs.registerLanguage('java', java);
hljs.registerLanguage('javascript', javascript);
hljs.registerLanguage('json', json);
hljs.registerLanguage('kotlin', kotlin);
hljs.registerLanguage('less', less);
hljs.registerLanguage('lua', lua);
hljs.registerLanguage('makefile', makefile);
hljs.registerLanguage('markdown', markdown);
hljs.registerLanguage('nginx', nginx);
hljs.registerLanguage('perl', perl);
hljs.registerLanguage('php', php);
hljs.registerLanguage('powershell', powershell);
hljs.registerLanguage('protobuf', protobuf);
hljs.registerLanguage('python', python);
hljs.registerLanguage('ruby', ruby);
hljs.registerLanguage('rust', rust);
hljs.registerLanguage('scss', scss);
hljs.registerLanguage('sql', sql);
hljs.registerLanguage('swift', swift);
hljs.registerLanguage('typescript', typescript);
hljs.registerLanguage('xml', xml);
hljs.registerLanguage('yaml', yaml);

export interface HighlightToken {
  text: string;
  className?: string;
}

const FILENAME_TO_LANGUAGE: Record<string, string> = {
  dockerfile: 'dockerfile',
  containerfile: 'dockerfile',
  makefile: 'makefile',
  gnumakefile: 'makefile',
  justfile: 'makefile',
  gemfile: 'ruby',
  rakefile: 'ruby',
  podfile: 'ruby',
  vagrantfile: 'ruby',
  '.bashrc': 'bash',
  '.bash_profile': 'bash',
  '.zshrc': 'bash',
  '.zprofile': 'bash',
  '.profile': 'bash',
  '.env': 'ini',
  '.editorconfig': 'ini',
  '.npmrc': 'ini',
  '.gitconfig': 'ini',
  '.prettierrc': 'json',
  '.eslintrc': 'json',
  '.babelrc': 'json',
  'nginx.conf': 'nginx',
};

const EXTENSION_TO_LANGUAGE: Record<string, string> = {
  // TypeScript / JavaScript
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  tsx: 'typescript',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'javascript',
  // Web / Markup / Styles
  html: 'xml',
  htm: 'xml',
  xhtml: 'xml',
  xml: 'xml',
  svg: 'xml',
  vue: 'xml',
  svelte: 'xml',
  astro: 'xml',
  plist: 'xml',
  csproj: 'xml',
  xaml: 'xml',
  css: 'css',
  pcss: 'css',
  scss: 'scss',
  sass: 'scss',
  less: 'less',
  // Data / Config / Docs
  json: 'json',
  jsonc: 'json',
  json5: 'json',
  jsonl: 'json',
  yml: 'yaml',
  yaml: 'yaml',
  toml: 'ini',
  ini: 'ini',
  cfg: 'ini',
  conf: 'ini',
  env: 'ini',
  properties: 'ini',
  md: 'markdown',
  mdx: 'markdown',
  markdown: 'markdown',
  // Everyday Backend / Systems / Mobile
  py: 'python',
  pyw: 'python',
  pyi: 'python',
  go: 'go',
  rs: 'rust',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  hh: 'cpp',
  hxx: 'cpp',
  inl: 'cpp',
  cs: 'csharp',
  java: 'java',
  kt: 'kotlin',
  kts: 'kotlin',
  swift: 'swift',
  php: 'php',
  phtml: 'php',
  rb: 'ruby',
  gemspec: 'ruby',
  rake: 'ruby',
  sql: 'sql',
  ddl: 'sql',
  dml: 'sql',
  // Shell / DevOps / Misc
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  fish: 'bash',
  ksh: 'bash',
  ps1: 'powershell',
  psm1: 'powershell',
  psd1: 'powershell',
  dockerfile: 'dockerfile',
  mk: 'makefile',
  mak: 'makefile',
  graphql: 'graphql',
  gql: 'graphql',
  diff: 'diff',
  patch: 'diff',
  lua: 'lua',
  pl: 'perl',
  pm: 'perl',
  dart: 'dart',
  ex: 'elixir',
  exs: 'elixir',
  proto: 'protobuf',
};

export function detectLanguage(filePath: string | null | undefined): string | null {
  if (!filePath) return null;
  const normalized = filePath.replace(/\\/g, '/').trim();
  const base = (normalized.split('/').pop() ?? '').toLowerCase();
  if (!base) return null;

  if (FILENAME_TO_LANGUAGE[base]) return FILENAME_TO_LANGUAGE[base];
  if (base.startsWith('dockerfile.') || base.startsWith('containerfile.')) return 'dockerfile';
  if (base.startsWith('.env.')) return 'ini';

  const dotIdx = base.lastIndexOf('.');
  if (dotIdx <= 0 || dotIdx === base.length - 1) return null;
  const ext = base.slice(dotIdx + 1);
  return EXTENSION_TO_LANGUAGE[ext] ?? null;
}

const MAX_HIGHLIGHT_LINES = 4000;
const MAX_HIGHLIGHT_CHARS = 220_000;
const MAX_LINE_LENGTH_FOR_HIGHLIGHT = 2000;

function decodeHtmlEntities(raw: string): string {
  if (!raw.includes('&')) return raw;
  return raw
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&#x2F;/g, '/')
    .replace(/&amp;/g, '&');
}

function parseHljsHtmlToLines(html: string, expectedLines: number): HighlightToken[][] {
  const result: HighlightToken[][] = [[]];
  const classStack: string[] = [];
  const tagRe = /<span class="([^"]+)">|<\/span>/g;

  const pushText = (rawText: string) => {
    if (!rawText) return;
    const text = decodeHtmlEntities(rawText);
    const activeClass = classStack.length > 0 ? classStack[classStack.length - 1] : undefined;
    const parts = text.split('\n');
    for (let i = 0; i < parts.length; i++) {
      const segment = parts[i]!;
      if (segment.length > 0) {
        const currentLine = result[result.length - 1]!;
        const prev = currentLine[currentLine.length - 1];
        if (prev && prev.className === activeClass) {
          prev.text += segment;
        } else {
          currentLine.push(activeClass ? { text: segment, className: activeClass } : { text: segment });
        }
      }
      if (i < parts.length - 1) {
        result.push([]);
      }
    }
  };

  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(html)) !== null) {
    if (match.index > lastIndex) {
      pushText(html.slice(lastIndex, match.index));
    }
    if (match[1] !== undefined) {
      classStack.push(match[1]);
    } else if (classStack.length > 0) {
      classStack.pop();
    }
    lastIndex = tagRe.lastIndex;
  }

  if (lastIndex < html.length) {
    pushText(html.slice(lastIndex));
  }

  while (result.length < expectedLines) {
    result.push([]);
  }
  if (result.length > expectedLines) {
    result.length = expectedLines;
  }
  return result;
}

export function highlightLines(lines: string[], language: string | null): HighlightToken[][] {
  if (lines.length === 0) return [];
  const plain = (line: string): HighlightToken[] => (line.length > 0 ? [{ text: line }] : []);

  if (!language || !hljs.getLanguage(language)) {
    return lines.map(plain);
  }

  if (lines.length > MAX_HIGHLIGHT_LINES) {
    return lines.map(plain);
  }

  let totalChars = 0;
  let hasVeryLongLine = false;
  for (let i = 0; i < lines.length; i++) {
    const len = lines[i]!.length;
    totalChars += len + 1;
    if (len > MAX_LINE_LENGTH_FOR_HIGHLIGHT) {
      hasVeryLongLine = true;
    }
    if (totalChars > MAX_HIGHLIGHT_CHARS) {
      return lines.map(plain);
    }
  }

  if (hasVeryLongLine) {
    // Highlight normal lines individually and leave ultra-long (e.g. minified) lines plain
    return lines.map((line) => {
      if (!line || line.length > MAX_LINE_LENGTH_FOR_HIGHLIGHT) return plain(line);
      try {
        const html = hljs.highlight(line, { language, ignoreIllegals: true }).value;
        return parseHljsHtmlToLines(html, 1)[0] ?? plain(line);
      } catch {
        return plain(line);
      }
    });
  }

  try {
    const source = lines.join('\n');
    const html = hljs.highlight(source, { language, ignoreIllegals: true }).value;
    return parseHljsHtmlToLines(html, lines.length);
  } catch {
    return lines.map(plain);
  }
}

export function getLanguageLabel(language: string | null): string | null {
  if (!language) return null;
  const labels: Record<string, string> = {
    typescript: 'TypeScript',
    javascript: 'JavaScript',
    xml: 'HTML/XML',
    css: 'CSS',
    scss: 'SCSS',
    less: 'Less',
    json: 'JSON',
    yaml: 'YAML',
    ini: 'Config/TOML',
    markdown: 'Markdown',
    python: 'Python',
    go: 'Go',
    rust: 'Rust',
    c: 'C',
    cpp: 'C++',
    csharp: 'C#',
    java: 'Java',
    kotlin: 'Kotlin',
    swift: 'Swift',
    php: 'PHP',
    ruby: 'Ruby',
    sql: 'SQL',
    bash: 'Shell',
    powershell: 'PowerShell',
    dockerfile: 'Dockerfile',
    makefile: 'Makefile',
    graphql: 'GraphQL',
    nginx: 'Nginx',
    diff: 'Diff',
    lua: 'Lua',
    perl: 'Perl',
    dart: 'Dart',
    elixir: 'Elixir',
    protobuf: 'Protobuf',
  };
  return labels[language] ?? language;
}
