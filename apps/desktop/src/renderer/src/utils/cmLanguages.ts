import type { Extension } from '@codemirror/state';
import { StreamLanguage } from '@codemirror/language';

function getFileNameAndExt(filePath: string): { fileName: string; ext: string } {
  const normalized = filePath.replace(/\\/g, '/');
  const fileName = (normalized.split('/').pop() ?? '').toLowerCase();
  const dotIdx = fileName.lastIndexOf('.');
  const ext = dotIdx > 0 ? fileName.slice(dotIdx + 1) : '';
  return { fileName, ext };
}

/**
 * Lazily loads the CodeMirror 6 language extension for a file path.
 * Each language package is dynamically imported so unused grammars stay out of the main bundle.
 */
export async function loadCodeMirrorLanguage(filePath: string): Promise<Extension | null> {
  const { fileName, ext } = getFileNameAndExt(filePath);

  if (fileName === 'dockerfile' || fileName === 'containerfile' || fileName.startsWith('dockerfile.')) {
    const { dockerFile } = await import('@codemirror/legacy-modes/mode/dockerfile');
    return StreamLanguage.define(dockerFile);
  }
  if (
    fileName === '.bashrc' ||
    fileName === '.bash_profile' ||
    fileName === '.zshrc' ||
    fileName === '.zprofile' ||
    fileName === '.profile'
  ) {
    const { shell } = await import('@codemirror/legacy-modes/mode/shell');
    return StreamLanguage.define(shell);
  }
  if (
    fileName === '.env' ||
    fileName.startsWith('.env.') ||
    fileName === '.editorconfig' ||
    fileName === '.npmrc' ||
    fileName === '.gitconfig'
  ) {
    const { properties } = await import('@codemirror/legacy-modes/mode/properties');
    return StreamLanguage.define(properties);
  }
  if (fileName === 'gemfile' || fileName === 'rakefile' || fileName === 'podfile' || fileName === 'vagrantfile') {
    const { ruby } = await import('@codemirror/legacy-modes/mode/ruby');
    return StreamLanguage.define(ruby);
  }
  if (fileName === '.prettierrc' || fileName === '.eslintrc' || fileName === '.babelrc') {
    const { json } = await import('@codemirror/lang-json');
    return json();
  }
  if (fileName === 'nginx.conf') {
    const { nginx } = await import('@codemirror/legacy-modes/mode/nginx');
    return StreamLanguage.define(nginx);
  }

  switch (ext) {
    case 'ts':
    case 'mts':
    case 'cts': {
      const { javascript } = await import('@codemirror/lang-javascript');
      return javascript({ typescript: true });
    }
    case 'tsx': {
      const { javascript } = await import('@codemirror/lang-javascript');
      return javascript({ typescript: true, jsx: true });
    }
    case 'js':
    case 'mjs':
    case 'cjs': {
      const { javascript } = await import('@codemirror/lang-javascript');
      return javascript();
    }
    case 'jsx': {
      const { javascript } = await import('@codemirror/lang-javascript');
      return javascript({ jsx: true });
    }
    case 'json':
    case 'jsonc':
    case 'json5': {
      const { json } = await import('@codemirror/lang-json');
      return json();
    }
    case 'css':
    case 'scss':
    case 'sass':
    case 'less': {
      const { css } = await import('@codemirror/lang-css');
      return css();
    }
    case 'html':
    case 'htm':
    case 'xhtml':
    case 'vue':
    case 'svelte':
    case 'astro': {
      const { html } = await import('@codemirror/lang-html');
      return html();
    }
    case 'xml':
    case 'svg':
    case 'plist':
    case 'csproj': {
      const { xml } = await import('@codemirror/lang-xml');
      return xml();
    }
    case 'md':
    case 'mdx':
    case 'markdown': {
      const { markdown } = await import('@codemirror/lang-markdown');
      return markdown();
    }
    case 'py':
    case 'pyw':
    case 'pyi': {
      const { python } = await import('@codemirror/lang-python');
      return python();
    }
    case 'rs': {
      const { rust } = await import('@codemirror/lang-rust');
      return rust();
    }
    case 'go': {
      const { go } = await import('@codemirror/lang-go');
      return go();
    }
    case 'yml':
    case 'yaml': {
      const { yaml } = await import('@codemirror/lang-yaml');
      return yaml();
    }
    case 'sql': {
      const { sql } = await import('@codemirror/lang-sql');
      return sql();
    }
    case 'c':
    case 'h':
    case 'cpp':
    case 'cc':
    case 'cxx':
    case 'hpp':
    case 'hh':
    case 'hxx': {
      const { cpp } = await import('@codemirror/lang-cpp');
      return cpp();
    }
    case 'java': {
      const { java } = await import('@codemirror/lang-java');
      return java();
    }
    case 'php': {
      const { php } = await import('@codemirror/lang-php');
      return php();
    }
    case 'sh':
    case 'bash':
    case 'zsh':
    case 'fish': {
      const { shell } = await import('@codemirror/legacy-modes/mode/shell');
      return StreamLanguage.define(shell);
    }
    case 'ps1':
    case 'psm1':
    case 'psd1': {
      const { powerShell } = await import('@codemirror/legacy-modes/mode/powershell');
      return StreamLanguage.define(powerShell);
    }
    case 'toml': {
      const { toml } = await import('@codemirror/legacy-modes/mode/toml');
      return StreamLanguage.define(toml);
    }
    case 'ini':
    case 'cfg':
    case 'conf':
    case 'properties':
    case 'env': {
      const { properties } = await import('@codemirror/legacy-modes/mode/properties');
      return StreamLanguage.define(properties);
    }
    case 'rb':
    case 'gemspec': {
      const { ruby } = await import('@codemirror/legacy-modes/mode/ruby');
      return StreamLanguage.define(ruby);
    }
    case 'diff':
    case 'patch': {
      const { diff } = await import('@codemirror/legacy-modes/mode/diff');
      return StreamLanguage.define(diff);
    }
    case 'lua': {
      const { lua } = await import('@codemirror/legacy-modes/mode/lua');
      return StreamLanguage.define(lua);
    }
    case 'swift': {
      const { swift } = await import('@codemirror/legacy-modes/mode/swift');
      return StreamLanguage.define(swift);
    }
    case 'pl':
    case 'pm': {
      const { perl } = await import('@codemirror/legacy-modes/mode/perl');
      return StreamLanguage.define(perl);
    }
    default:
      return null;
  }
}
