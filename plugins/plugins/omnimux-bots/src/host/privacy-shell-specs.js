import { SHELL_ASSIGN_RE, isDangerousEnvVar } from './privacy-shell-expand.js'

export const STANDALONE_COMPOUND_HEADERS = new Set(['then', 'do', 'else', '{'])

export const STRICT_SHELL_WRAPPER_PREFIXES = new Set([
  'command', 'builtin', 'env', 'nohup', 'exec', 'timeout', 'time', 'nice',
  'stdbuf', 'arch', 'caffeinate',
])

export const SHELL_WRAPPER_PREFIXES = new Set([...STRICT_SHELL_WRAPPER_PREFIXES, 'script'])

export const SUBPROCESS_WRAPPER_PREFIXES = new Set([
  'env', 'nohup', 'exec', 'timeout', 'nice', 'stdbuf', 'arch', 'caffeinate', 'script',
])

export const STRICT_SHELL_NAMES = new Set([
  'sh', 'bash', 'zsh', 'dash', 'ksh', 'mksh', 'ash', 'csh', 'tcsh', 'fish',
  'rbash', 'osh', 'pwsh', 'powershell', 'cmd', 'cmd.exe', 'pwsh.exe', 'powershell.exe',
])

export const DYNAMIC_BUILTINS = new Set(['eval', 'source', '.', 'alias', 'read', 'mapfile', 'readarray', 'shopt', 'enable'])

export const STRICT_TTY_BUILTINS = new Set(['stty', 'bind', 'fc', 'history'])

export const SAFE_CLOSER_KEYWORDS = new Set(['done', 'fi', 'esac', '}'])

export const SAFE_NOOP_BUILTINS = new Set(['true', 'false', ':'])

export const SAFE_CORE_COMMANDS = new Set([
  'echo', 'printf', 'pwd', 'dirname', 'basename', 'realpath', 'readlink', 'stat',
  'file', 'which', 'type', 'ls', 'dir', 'cat', 'head', 'tail', 'wc', 'nl',
  'sort', 'uniq', 'cut', 'paste', 'comm', 'diff', 'cmp', 'tr', 'rev', 'fold',
  'fmt', 'column', 'grep', 'egrep', 'fgrep', 'rg',
])

export const SAFE_PWSH_CORE_COMMANDS = new Set([
  ...SAFE_CORE_COMMANDS,
  'get-content', 'gc', 'get-childitem', 'gci', 'write-output', 'select-string',
  'sls', 'get-location', 'gl', 'resolve-path', 'rvpa', 'test-path',
])

export const XARGS_PIPE_SAFE_TARGETS = new Set(['wc', 'echo', 'basename', 'dirname', 'true', 'false'])

export const SAFE_XARGS_WC_SOURCES = new Set(['ls'])

export const ALLOWED_RUNTIME_RE = /^(?:python(?:\d+(?:\.\d+)*)?|node|deno|bun|perl(?:\d+(?:\.\d+)*)?|ruby(?:\d+(?:\.\d+)*)?|php(?:\d+(?:\.\d+)*)?|lua(?:\d+(?:\.\d+)*)?)(?:\.exe)?$/

export const AWK_CMD_RE = /^(?:g?awk|[nm]awk)(?:\.exe)?$/

export function parseWrapperOptions(tokens, startIndex, spec, { strictShell = false } = {}) {
  let i = startIndex
  let violation = null
  const setViolation = (msg) => {
    if (!violation) violation = msg
  }

  while (i < tokens.length) {
    const tok = tokens[i]
    const a = tok.dequoted
    if (!a && !(strictShell && tok.hasUnquotedDollar)) break

    if (a === '--' && !tok.hasNonSystemDollar && !tok.hasUnquotedDollar) {
      i += 1
      break
    }

    if (
      strictShell
      && tok.hasUnquotedDollar
      && (tok.hasIfsMultiWord || (Array.isArray(tok.ifsWords) && tok.ifsWords.some(w => w.startsWith('-'))))
    ) {
      setViolation(`Dynamic or multi-word argument "${a}" in "${spec.name}" is blocked near protected scope.`)
      break
    }

    if (spec.acceptAssign && SHELL_ASSIGN_RE.test(a)) {
      const cands = [a, ...(tok.braceBranches ?? [])].filter(Boolean)
      for (const cand of cands) {
        const m = SHELL_ASSIGN_RE.exec(cand)
        if (m && isDangerousEnvVar(m[1])) {
          setViolation(`Dangerous environment assignment "${m[1]}" in "${spec.name}" is blocked near protected scope.`)
        }
      }
      i += 1
      continue
    }

    if (!a.startsWith('-')) {
      break
    }
    if (a === '-') {
      setViolation(`Unsupported "-" argument in "${spec.name}" is blocked near protected scope.`)
      break
    }
    if (tok.hasNonSystemDollar || (tok.braceBranches?.length ?? 1) > 1) {
      setViolation(`Dynamic option flag "${a}" in "${spec.name}" is blocked near protected scope.`)
      break
    }

    if (a.startsWith('--')) {
      const eqIdx = a.indexOf('=')
      const optName = eqIdx === -1 ? a : a.slice(0, eqIdx)
      const hasEq = eqIdx !== -1
      const inlineVal = hasEq ? a.slice(eqIdx + 1) : undefined

      if (spec.forbiddenLong?.has(optName)) {
        setViolation(`Option "${optName}" in "${spec.name}" is blocked near protected scope.`)
        break
      }
      if (spec.boolLong?.has(optName)) {
        if (hasEq) {
          setViolation(`Unexpected value for option "${optName}" in "${spec.name}" near protected scope.`)
          break
        }
        spec.onOption?.(optName, undefined, tok, setViolation)
        i += 1
        continue
      }
      if (spec.argLong?.has(optName)) {
        let argVal = inlineVal
        let argTok = tok
        if (!hasEq) {
          if (i + 1 >= tokens.length) {
            setViolation(`Missing argument for "${optName}" in "${spec.name}" near protected scope.`)
            break
          }
          argTok = tokens[i + 1]
          argVal = argTok.dequoted
          i += 2
        } else {
          i += 1
        }
        spec.onOption?.(optName, argVal, argTok, setViolation)
        continue
      }
      if (spec.optArgLong?.has(optName)) {
        spec.onOption?.(optName, hasEq ? inlineVal : undefined, tok, setViolation)
        i += 1
        continue
      }
      setViolation(`Unrecognized option "${a}" in "${spec.name}" is blocked near protected scope.`)
      break
    }

    if (spec.specialSingleDashArg?.has(a)) {
      if (i + 1 >= tokens.length) {
        setViolation(`Missing argument for "${a}" in "${spec.name}" near protected scope.`)
        break
      }
      const argTok = tokens[i + 1]
      spec.onOption?.(a, argTok.dequoted, argTok, setViolation)
      i += 2
      continue
    }

    if (
      spec.specialSingleDash?.has(a)
      || (spec.specialSingleDashRe && spec.specialSingleDashRe.test(a))
    ) {
      spec.onOption?.(a, undefined, tok, setViolation)
      i += 1
      continue
    }

    let consumedNext = false
    for (let pos = 1; pos < a.length; pos += 1) {
      const ch = a[pos]
      const shortOpt = `-${ch}`
      if (spec.forbiddenShort?.has(ch)) {
        setViolation(`Option "${shortOpt}" in "${spec.name}" is blocked near protected scope.`)
        break
      }
      if (spec.optArgShort?.has(ch)) {
        const inlineVal = pos + 1 < a.length ? a.slice(pos + 1) : undefined
        spec.onOption?.(shortOpt, inlineVal, tok, setViolation)
        i += 1
        consumedNext = true
        break
      }
      if (spec.argShort?.has(ch)) {
        if (pos + 1 < a.length) {
          const inlineVal = a.slice(pos + 1)
          spec.onOption?.(shortOpt, inlineVal, tok, setViolation)
          i += 1
        } else {
          if (i + 1 >= tokens.length) {
            setViolation(`Missing argument for "${shortOpt}" in "${spec.name}" near protected scope.`)
            break
          }
          const argTok = tokens[i + 1]
          spec.onOption?.(shortOpt, argTok.dequoted, argTok, setViolation)
          i += 2
        }
        consumedNext = true
        break
      }
      if (spec.boolShort?.has(ch)) {
        spec.onOption?.(shortOpt, undefined, tok, setViolation)
        continue
      }
      setViolation(`Unrecognized option "${shortOpt}" in "${spec.name}" is blocked near protected scope.`)
      break
    }
    if (violation) break
    if (!consumedNext) i += 1
  }

  return { nextIndex: i, violation }
}

export const WRAPPER_SPECS = {
  env: {
    name: 'env',
    boolShort: new Set(['i', '0', 'v']),
    argShort: new Set(['u', 'P', 'a']),
    forbiddenShort: new Set(['S', 'C']),
    boolLong: new Set(['--ignore-environment', '--null', '--debug', '--help', '--version']),
    argLong: new Set(['--unset', '--block-signal', '--ignore-signal', '--default-signal', '--argv0']),
    forbiddenLong: new Set(['--split-string', '--chdir']),
    acceptAssign: true,
    onOption: (opt, val, argTok, setViolation) => {
      if ((opt === '-u' || opt === '--unset') && argTok && (argTok.hasNonSystemDollar || (argTok.braceBranches?.length ?? 1) > 1)) {
        setViolation('Dynamic argument in "env" is blocked near protected scope.')
      }
    },
  },
  exec: {
    name: 'exec',
    boolShort: new Set(['c', 'l']),
    argShort: new Set(['a']),
  },
  timeout: {
    name: 'timeout',
    boolShort: new Set(['v', 'p']),
    argShort: new Set(['s', 'k']),
    boolLong: new Set(['--preserve-status', '--foreground', '--verbose', '--help', '--version']),
    argLong: new Set(['--signal', '--kill-after']),
  },
  time: {
    name: 'time',
    boolShort: new Set(['p', 'v', 'a', 'l', 'h']),
    argShort: new Set(['o', 'f']),
    boolLong: new Set(['--portability', '--verbose', '--append', '--quiet', '--help', '--version']),
    argLong: new Set(['--output', '--format']),
  },
  arch: {
    name: 'arch',
    specialSingleDash: new Set([
      '-32', '-64', '-c', '-h', '-i386', '-x86_64', '-x86_64h',
      '-arm64', '-arm64e', '-ppc', '-ppc64',
    ]),
    specialSingleDashArg: new Set(['-arch', '-d', '-e']),
    onOption: (opt, val, argTok, setViolation) => {
      if (opt === '-e') {
        const cands = [val, ...(argTok?.braceBranches ?? [])].filter(Boolean)
        for (const cand of cands) {
          const m = SHELL_ASSIGN_RE.exec(cand)
          const varName = m ? m[1] : cand.split('=')[0]
          if (isDangerousEnvVar(varName)) {
            setViolation(`Dangerous environment assignment "${varName}" in "arch -e" is blocked near protected scope.`)
          }
        }
        if (argTok?.hasNonSystemDollar) {
          setViolation('Dynamic environment assignment in "arch -e" is blocked near protected scope.')
        }
      }
    },
  },
  nice: {
    name: 'nice',
    specialSingleDashRe: /^-\d+$/,
    argShort: new Set(['n']),
    boolLong: new Set(['--help', '--version']),
    argLong: new Set(['--adjustment']),
  },
  stdbuf: {
    name: 'stdbuf',
    argShort: new Set(['i', 'o', 'e']),
    boolLong: new Set(['--help', '--version']),
    argLong: new Set(['--input', '--output', '--error']),
  },
  caffeinate: {
    name: 'caffeinate',
    boolShort: new Set(['d', 'i', 'm', 's', 'u']),
    argShort: new Set(['w', 't']),
  },
  nohup: {
    name: 'nohup',
    boolLong: new Set(['--help', '--version']),
  },
  command: {
    name: 'command',
    boolShort: new Set(['p', 'v', 'V']),
  },
  builtin: {
    name: 'builtin',
  },
  script: {
    name: 'script',
    boolShort: new Set(['a', 'd', 'e', 'f', 'F', 'k', 'p', 'q', 'r', 'u']),
    argShort: new Set(['t', 'T', 'O', 'I', 'B', 'm', 'o']),
    forbiddenShort: new Set(['c']),
    boolLong: new Set(['--append', '--echo', '--flush', '--force', '--return', '--quiet', '--help', '--version']),
    argLong: new Set(['--timing', '--log-out', '--log-in', '--log-io', '--logging-format', '--output-limit']),
    forbiddenLong: new Set(['--command']),
  },
}

const GREP_OPTION_SPEC = {
  name: 'grep',
  boolShort: new Set(['n', 'i', 'v', 'c', 'l', 'q', 'w', 'x', 'E', 'F', 'G', 'H', 'h', 's', 'a', 'b', 'I', 'L', 'o', 'u', 'z', 'Z']),
  argShort: new Set(['e', 'f', 'm', 'A', 'B', 'C']),
  pathArgShort: new Set(['f']),
  forbiddenShort: new Set(['r', 'R', 'd', 'D']),
  boolLong: new Set([
    '--extended-regexp', '--fixed-strings', '--basic-regexp', '--ignore-case',
    '--invert-match', '--word-regexp', '--line-regexp', '--count',
    '--files-with-matches', '--files-without-match', '--line-number',
    '--with-filename', '--no-filename', '--quiet', '--silent', '--no-messages',
    '--only-matching', '--text', '--null', '--line-buffered', '--help', '--version',
  ]),
  argLong: new Set(['--regexp', '--file', '--max-count', '--after-context', '--before-context', '--context', '--binary-files']),
  optArgLong: new Set(['--color', '--colour']),
  forbiddenLong: new Set(['--recursive', '--dereference-recursive', '--directories', '--devices']),
  stopOnPositional: false,
}

const LS_OPTION_SPEC = {
  name: 'ls',
  boolShort: new Set(['a', 'A', 'l', 'h', '1', 'd', 'F', 't', 'r', 'S', 'i', 'n', 'R', 'C', 'm', 'p', 'q', 's', 'u', 'U', 'x', 'c', 'g', 'o', 'B', 'f', 'k']),
  argShort: new Set(),
  pathArgShort: new Set(),
  forbiddenShort: new Set(['L', 'H']),
  boolLong: new Set([
    '--all', '--almost-all', '--classify', '--directory', '--human-readable',
    '--inode', '--numeric-uid-gid', '--recursive', '--reverse', '--size', '--help', '--version',
  ]),
  argLong: new Set(),
  optArgLong: new Set(['--color']),
  forbiddenLong: new Set(['--dereference', '--dereference-command-line', '--dereference-command-line-symlink-to-dir']),
  stopOnPositional: false,
}

export const STRICT_CORE_OPTION_SPECS = {
  grep: GREP_OPTION_SPEC,
  egrep: GREP_OPTION_SPEC,
  fgrep: GREP_OPTION_SPEC,
  rg: {
    name: 'rg',
    boolShort: new Set(['n', 'N', 'i', 'v', 'c', 'l', 'q', 'w', 'x', 'F', 'S', 's', 'H', 'I', 'o', 'a', 'b', 'h', 'V']),
    argShort: new Set(['e', 'f', 't', 'T', 'g', 'm', 'A', 'B', 'C', 'd', 'j', 'M', 'E']),
    pathArgShort: new Set(['f']),
    forbiddenShort: new Set(['L', 'z']),
    boolLong: new Set([
      '--line-number', '--no-line-number', '--ignore-case', '--invert-match',
      '--count', '--files-with-matches', '--quiet', '--word-regexp', '--line-regexp',
      '--fixed-strings', '--smart-case', '--case-sensitive', '--with-filename',
      '--no-filename', '--only-matching', '--text', '--byte-offset', '--files',
      '--heading', '--no-heading', '--json', '--vimgrep', '--help', '--version',
    ]),
    argLong: new Set([
      '--regexp', '--file', '--type', '--type-not', '--glob', '--iglob',
      '--max-count', '--after-context', '--before-context', '--context',
      '--max-depth', '--threads', '--max-columns', '--encoding', '--color', '--sort', '--sortr',
    ]),
    forbiddenLong: new Set(['--follow', '--search-zip', '--pre', '--pre-glob']),
    stopOnPositional: false,
  },
  ls: LS_OPTION_SPEC,
  dir: LS_OPTION_SPEC,
  sort: {
    name: 'sort',
    boolShort: new Set(['b', 'c', 'C', 'd', 'f', 'g', 'h', 'i', 'M', 'n', 'r', 'R', 's', 'u', 'V', 'z']),
    argShort: new Set(['k', 't', 'o', 'T', 'S']),
    pathArgShort: new Set(['o', 'T']),
    forbiddenShort: new Set(),
    boolLong: new Set([
      '--ignore-leading-blanks', '--check', '--dictionary-order', '--ignore-case',
      '--general-numeric-sort', '--human-numeric-sort', '--ignore-nonprinting',
      '--month-sort', '--numeric-sort', '--reverse', '--random-sort', '--stable',
      '--unique', '--version-sort', '--zero-terminated', '--help', '--version',
    ]),
    argLong: new Set(['--key', '--field-separator', '--output', '--temporary-directory', '--buffer-size']),
    forbiddenLong: new Set(['--compress-program', '--files0-from']),
    stopOnPositional: false,
  },
  printf: {
    name: 'printf',
    boolShort: new Set(),
    argShort: new Set(),
    pathArgShort: new Set(),
    forbiddenShort: new Set(['v']),
    boolLong: new Set(),
    argLong: new Set(),
    forbiddenLong: new Set(),
    stopOnPositional: true,
  },
  diff: {
    name: 'diff',
    boolShort: new Set(['a', 'B', 'b', 'c', 'd', 'e', 'f', 'i', 'N', 'n', 'p', 'P', 'q', 's', 'T', 't', 'u', 'w', 'y']),
    argShort: new Set(['A', 'C', 'D', 'F', 'I', 'L', 'U']),
    pathArgShort: new Set(),
    forbiddenShort: new Set(['r', 'l']),
    boolLong: new Set([
      '--brief', '--ed', '--expand-tabs', '--forward-ed',
      '--ignore-all-space', '--ignore-blank-lines', '--ignore-case',
      '--ignore-space-change', '--initial-tab', '--minimal', '--new-file',
      '--no-dereference', '--normal', '--rcs',
      '--report-identical-files', '--show-c-function', '--side-by-side',
      '--speed-large-files', '--strip-trailing-cr', '--suppress-common-lines',
      '--text', '--unidirectional-new-file', '--help', '--version',
    ]),
    argLong: new Set([
      '--algorithm', '--ifdef', '--ignore-matching-lines',
      '--label', '--show-function-line', '--tabsize', '--width',
    ]),
    optArgLong: new Set(['--color', '--context', '--unified']),
    forbiddenLong: new Set(['--recursive', '--paginate', '--from-file', '--to-file']),
    stopOnPositional: false,
  },
  file: {
    name: 'file',
    boolShort: new Set(['b', 'E', 'h', 'i', 'I', 'k', 'n', 'N', 'p', 'r', 's', 'v']),
    argShort: new Set(),
    pathArgShort: new Set(),
    forbiddenShort: new Set(['f', 'L', 'm', 'M', 'C', 'S', 'z', 'Z']),
    boolLong: new Set([
      '--brief', '--mime', '--mime-type', '--mime-encoding', '--no-dereference',
      '--keep-going', '--no-buffer', '--no-pad', '--preserve-date',
      '--raw', '--special-files', '--version', '--help',
    ]),
    argLong: new Set(),
    forbiddenLong: new Set([
      '--files-from', '--dereference', '--magic-file', '--compile',
      '--no-sandbox', '--uncompress', '--uncompress-noreport',
    ]),
    stopOnPositional: false,
  },
  wc: {
    name: 'wc',
    boolShort: new Set(['c', 'l', 'm', 'w', 'L']),
    argShort: new Set(),
    pathArgShort: new Set(),
    forbiddenShort: new Set(),
    boolLong: new Set([
      '--bytes', '--chars', '--lines', '--words',
      '--max-line-length', '--help', '--version',
    ]),
    argLong: new Set(['--total']),
    forbiddenLong: new Set(['--files0-from']),
    stopOnPositional: false,
  },
  stat: {
    name: 'stat',
    boolShort: new Set(['F', 'l', 'n', 'q', 'r', 's', 'x']),
    argShort: new Set(['f', 't', 'c']),
    pathArgShort: new Set(),
    forbiddenShort: new Set(['L']),
    boolLong: new Set(['--file-system', '--terse', '--help', '--version']),
    argLong: new Set(['--format', '--printf']),
    forbiddenLong: new Set(['--dereference']),
    stopOnPositional: false,
  },
  readlink: {
    name: 'readlink',
    boolShort: new Set(['f', 'e', 'm', 'n', 'q', 's', 'v', 'z']),
    argShort: new Set(),
    pathArgShort: new Set(),
    boolLong: new Set([
      '--canonicalize', '--canonicalize-existing', '--canonicalize-missing',
      '--no-newline', '--quiet', '--silent', '--verbose', '--zero', '--help', '--version',
    ]),
    stopOnPositional: false,
  },
  realpath: {
    name: 'realpath',
    boolShort: new Set(['q', 'e', 'E', 'L', 'm', 'P', 's', 'z']),
    argShort: new Set(),
    pathArgShort: new Set(),
    boolLong: new Set([
      '--canonicalize-existing', '--canonicalize-missing', '--logical',
      '--physical', '--quiet', '--no-symlinks', '--zero', '--help', '--version',
    ]),
    argLong: new Set(['--relative-to', '--relative-base']),
    stopOnPositional: false,
  },
  cat: {
    name: 'cat',
    boolShort: new Set(['A', 'b', 'e', 'E', 'l', 'n', 's', 't', 'T', 'u', 'v']),
    argShort: new Set(),
    pathArgShort: new Set(),
    boolLong: new Set([
      '--show-all', '--number-nonblank', '--show-ends', '--number',
      '--squeeze-blank', '--show-tabs', '--show-nonprinting', '--help', '--version',
    ]),
    stopOnPositional: false,
  },
  head: {
    name: 'head',
    specialSingleDashRe: /^-\d+[bckmwKMGTPEZY]?$/,
    boolShort: new Set(['q', 'v', 'z']),
    argShort: new Set(['n', 'c']),
    pathArgShort: new Set(),
    boolLong: new Set(['--quiet', '--silent', '--verbose', '--zero-terminated', '--help', '--version']),
    argLong: new Set(['--lines', '--bytes']),
    stopOnPositional: false,
  },
  tail: {
    name: 'tail',
    specialSingleDashRe: /^-\d+[bckmwKMGTPEZY]?$/,
    boolShort: new Set(['f', 'F', 'q', 'r', 'v', 'z']),
    argShort: new Set(['b', 'c', 'n']),
    pathArgShort: new Set(),
    boolLong: new Set(['--follow', '--quiet', '--silent', '--verbose', '--zero-terminated', '--help', '--version']),
    argLong: new Set(['--bytes', '--lines']),
    stopOnPositional: false,
  },
  nl: {
    name: 'nl',
    boolShort: new Set(['p']),
    argShort: new Set(['b', 'd', 'f', 'h', 'i', 'l', 'n', 's', 'v', 'w']),
    pathArgShort: new Set(),
    boolLong: new Set(['--no-renumber', '--help', '--version']),
    argLong: new Set([
      '--body-numbering', '--section-delimiter', '--footer-numbering',
      '--header-numbering', '--line-increment', '--join-blank-lines',
      '--number-format', '--number-separator', '--starting-line-number', '--number-width',
    ]),
    stopOnPositional: false,
  },
  uniq: {
    name: 'uniq',
    specialSingleDashRe: /^-\d+$/,
    boolShort: new Set(['c', 'd', 'D', 'i', 'u', 'z']),
    argShort: new Set(['f', 's', 'w']),
    pathArgShort: new Set(),
    boolLong: new Set([
      '--count', '--repeated', '--ignore-case', '--unique',
      '--zero-terminated', '--help', '--version',
    ]),
    optArgLong: new Set(['--all-repeated', '--group']),
    argLong: new Set(['--skip-fields', '--skip-chars', '--check-chars']),
    stopOnPositional: false,
  },
  cut: {
    name: 'cut',
    boolShort: new Set(['n', 's', 'w', 'z']),
    argShort: new Set(['b', 'c', 'd', 'f']),
    pathArgShort: new Set(),
    boolLong: new Set(['--complement', '--only-delimited', '--zero-terminated', '--help', '--version']),
    argLong: new Set(['--bytes', '--characters', '--fields', '--delimiter', '--output-delimiter']),
    stopOnPositional: false,
  },
  paste: {
    name: 'paste',
    boolShort: new Set(['s', 'z']),
    argShort: new Set(['d']),
    pathArgShort: new Set(),
    boolLong: new Set(['--serial', '--zero-terminated', '--help', '--version']),
    argLong: new Set(['--delimiters']),
    stopOnPositional: false,
  },
  comm: {
    name: 'comm',
    boolShort: new Set(['1', '2', '3', 'i', 'z']),
    argShort: new Set(),
    pathArgShort: new Set(),
    boolLong: new Set(['--check-order', '--nocheck-order', '--total', '--zero-terminated', '--help', '--version']),
    argLong: new Set(['--output-delimiter']),
    stopOnPositional: false,
  },
  cmp: {
    name: 'cmp',
    boolShort: new Set(['b', 'h', 'l', 's', 'x', 'z']),
    argShort: new Set(['i', 'n']),
    pathArgShort: new Set(),
    boolLong: new Set(['--print-bytes', '--verbose', '--quiet', '--silent', '--help', '--version']),
    argLong: new Set(['--ignore-initial', '--bytes']),
    stopOnPositional: false,
  },
  tr: {
    name: 'tr',
    boolShort: new Set(['c', 'C', 'd', 's', 'u']),
    argShort: new Set(),
    pathArgShort: new Set(),
    boolLong: new Set(['--complement', '--delete', '--squeeze-repeats', '--truncate-set1', '--help', '--version']),
    stopOnPositional: true,
  },
  rev: {
    name: 'rev',
    boolShort: new Set(['0', 'h', 'V']),
    argShort: new Set(),
    pathArgShort: new Set(),
    boolLong: new Set(['--zero', '--help', '--version']),
    stopOnPositional: false,
  },
  fold: {
    name: 'fold',
    specialSingleDashRe: /^-\d+$/,
    boolShort: new Set(['b', 's']),
    argShort: new Set(['w']),
    pathArgShort: new Set(),
    boolLong: new Set(['--bytes', '--spaces', '--help', '--version']),
    argLong: new Set(['--width']),
    stopOnPositional: false,
  },
  fmt: {
    name: 'fmt',
    specialSingleDashRe: /^-\d+$/,
    boolShort: new Set(['c', 'm', 'n', 'p', 's', 'u']),
    argShort: new Set(['d', 'g', 'l', 't', 'w']),
    pathArgShort: new Set(),
    boolLong: new Set(['--crown-margin', '--split-only', '--tagged-paragraph', '--uniform-spacing', '--help', '--version']),
    argLong: new Set(['--prefix', '--width', '--goal']),
    stopOnPositional: false,
  },
  column: {
    name: 'column',
    boolShort: new Set(['t', 'x', 'n', 'L']),
    argShort: new Set(['c', 's', 'o']),
    pathArgShort: new Set(),
    boolLong: new Set(['--table', '--fillrows', '--keep-empty-lines', '--help', '--version']),
    argLong: new Set(['--columns', '--separator', '--output-separator']),
    stopOnPositional: false,
  },
  which: {
    name: 'which',
    boolShort: new Set(['a', 's']),
    argShort: new Set(),
    pathArgShort: new Set(),
    boolLong: new Set(['--all', '--skip-alias', '--help', '--version']),
    stopOnPositional: true,
  },
  type: {
    name: 'type',
    boolShort: new Set(['a', 'f', 'p', 't', 'P']),
    argShort: new Set(),
    pathArgShort: new Set(),
    stopOnPositional: true,
  },
  pwd: {
    name: 'pwd',
    boolShort: new Set(['L', 'P']),
    argShort: new Set(),
    pathArgShort: new Set(),
    boolLong: new Set(['--logical', '--physical', '--help', '--version']),
    stopOnPositional: true,
  },
  basename: {
    name: 'basename',
    boolShort: new Set(['a', 'z']),
    argShort: new Set(['s']),
    pathArgShort: new Set(),
    boolLong: new Set(['--multiple', '--zero', '--help', '--version']),
    argLong: new Set(['--suffix']),
    stopOnPositional: false,
  },
  dirname: {
    name: 'dirname',
    boolShort: new Set(['z']),
    argShort: new Set(),
    pathArgShort: new Set(),
    boolLong: new Set(['--zero', '--help', '--version']),
    stopOnPositional: false,
  },
}

export const STRICT_PWSH_CMDLET_SPECS = {
  'get-childitem': {
    forbiddenExact: new Set(['r', 's']),
    forbiddenPrefixes: ['followsymlink', 'recurse'],
    allowedParams: [
      'path', 'literalpath', 'filter', 'include', 'exclude', 'depth',
      'directory', 'file', 'hidden', 'name', 'attributes', 'force',
      'readonly', 'erroraction', 'ea',
    ],
  },
  'get-content': {
    forbiddenExact: new Set(),
    forbiddenPrefixes: ['followsymlink', 'recurse'],
    allowedParams: [
      'path', 'literalpath', 'filter', 'include', 'exclude', 'totalcount',
      'head', 'first', 'tail', 'last', 'readcount', 'raw', 'encoding',
      'delimiter', 'wait', 'asbytestream', 'force', 'erroraction', 'ea',
    ],
  },
  'select-string': {
    forbiddenExact: new Set(),
    forbiddenPrefixes: ['followsymlink', 'recurse'],
    allowedParams: [
      'path', 'literalpath', 'pattern', 'simplematch', 'casesensitive',
      'quiet', 'list', 'notmatch', 'allmatches', 'context', 'encoding',
      'include', 'exclude', 'raw', 'noemphasis', 'culture', 'ordinal',
      'erroraction', 'ea',
    ],
  },
  'resolve-path': {
    forbiddenExact: new Set(),
    forbiddenPrefixes: ['followsymlink', 'recurse'],
    allowedParams: ['path', 'literalpath', 'relative', 'relativebasepath', 'erroraction', 'ea'],
  },
  'test-path': {
    forbiddenExact: new Set(),
    forbiddenPrefixes: ['followsymlink', 'recurse'],
    allowedParams: ['path', 'literalpath', 'filter', 'include', 'exclude', 'pathtype', 'isvalid', 'newerthan', 'olderthan', 'erroraction', 'ea'],
  },
  'get-location': {
    forbiddenExact: new Set(),
    forbiddenPrefixes: ['followsymlink', 'recurse'],
    allowedParams: ['stack', 'stackname', 'erroraction', 'ea'],
  },
}
STRICT_PWSH_CMDLET_SPECS.gci = STRICT_PWSH_CMDLET_SPECS['get-childitem']
STRICT_PWSH_CMDLET_SPECS.gc = STRICT_PWSH_CMDLET_SPECS['get-content']
STRICT_PWSH_CMDLET_SPECS.sls = STRICT_PWSH_CMDLET_SPECS['select-string']
STRICT_PWSH_CMDLET_SPECS.rvpa = STRICT_PWSH_CMDLET_SPECS['resolve-path']
STRICT_PWSH_CMDLET_SPECS.gl = STRICT_PWSH_CMDLET_SPECS['get-location']

export function checkStrictPwshCmdletOptions(argTokens, spec, displayName) {
  let endOfFlags = false
  for (const tok of argTokens) {
    const val = tok.dequoted
    if (!val && !tok.hasUnquotedDollar) continue
    if (!endOfFlags && (val === '--' || val === '--%') && !tok.hasNonSystemDollar && !tok.hasUnquotedDollar) {
      if (val === '--%') {
        return `PowerShell stop-parsing token "--%" in "${displayName}" is blocked near protected scope.`
      }
      endOfFlags = true
      continue
    }
    if (endOfFlags) continue
    const cands = [...new Set([val, ...(tok.braceBranches ?? [])].filter(Boolean))]
    for (const c of cands) {
      if (!c.startsWith('-') || c === '-') continue
      if (tok.hasNonSystemDollar || tok.hasUnquotedDollar) {
        return `Dynamic flag "${c}" in "${displayName}" is blocked near protected scope.`
      }
      const rawParam = c.replace(/^-+/, '').split(':')[0].toLowerCase()
      if (!rawParam) continue
      if (spec.forbiddenExact?.has(rawParam) || spec.forbiddenPrefixes?.some(fp => fp.startsWith(rawParam) || rawParam.startsWith(fp))) {
        return `Option "${c}" in "${displayName}" is blocked near protected scope.`
      }
      const matches = spec.allowedParams.filter(ap => ap.startsWith(rawParam))
      if (matches.length !== 1) {
        return `Unrecognized or ambiguous option "${c}" in "${displayName}" is blocked near protected scope.`
      }
    }
  }
  return null
}

export const AWK_ATTACHED_ARG_SHORT = new Set(['f', 'F', 'v'])

export const AWK_PATH_ARG_SHORT = new Set(['f'])

export const WRAPPER_PATH_ARG_SHORTS = {
  env: new Set(['P']),
  time: new Set(['o']),
  script: new Set(['t', 'T', 'O', 'I', 'B', 'o']),
}

function validateStrictCoreOptionToken(optStr, idx, argTokens, spec, displayName, { allowConsumeNext = true } = {}) {
  if (optStr.startsWith('--')) {
    const eqIdx = optStr.indexOf('=')
    const optName = eqIdx === -1 ? optStr : optStr.slice(0, eqIdx)
    const hasEq = eqIdx !== -1
    if (spec.forbiddenLong?.has(optName)) {
      return { violation: `Option "${optName}" in "${displayName}" is blocked near protected scope.` }
    }
    if (spec.boolLong?.has(optName)) {
      if (hasEq) {
        return { violation: `Unexpected value for option "${optName}" in "${displayName}" near protected scope.` }
      }
      return { consumeNext: false }
    }
    if (spec.optArgLong?.has(optName)) {
      return { consumeNext: false }
    }
    if (spec.argLong?.has(optName)) {
      if (!hasEq) {
        if (!allowConsumeNext) {
          return { violation: `Ambiguous multi-branch option "${optName}" in "${displayName}" is blocked near protected scope.` }
        }
        if (idx + 1 >= argTokens.length) {
          return { violation: `Missing argument for "${optName}" in "${displayName}" near protected scope.` }
        }
        return { consumeNext: true }
      }
      return { consumeNext: false }
    }
    return { violation: `Unrecognized option "${optStr}" in "${displayName}" is blocked near protected scope.` }
  }

  if (spec.specialSingleDashRe?.test(optStr)) {
    return { consumeNext: false }
  }

  for (let pos = 1; pos < optStr.length; pos += 1) {
    const ch = optStr[pos]
    const shortOpt = `-${ch}`
    if (spec.forbiddenShort?.has(ch)) {
      return { violation: `Option "${shortOpt}" in "${displayName}" is blocked near protected scope.` }
    }
    if (spec.argShort?.has(ch)) {
      if (pos + 1 < optStr.length) {
        return { consumeNext: false }
      }
      if (!allowConsumeNext) {
        return { violation: `Ambiguous multi-branch option "${shortOpt}" in "${displayName}" is blocked near protected scope.` }
      }
      if (idx + 1 >= argTokens.length) {
        return { violation: `Missing argument for "${shortOpt}" in "${displayName}" near protected scope.` }
      }
      return { consumeNext: true }
    }
    if (spec.boolShort?.has(ch)) {
      continue
    }
    return { violation: `Unrecognized option "${shortOpt}" in "${displayName}" is blocked near protected scope.` }
  }
  return { consumeNext: false }
}

export function checkStrictCoreOptions(argTokens, spec, displayName, { dialect = 'posix' } = {}) {
  const tokenBranches = (tok) => {
    if (!tok) return []
    const ifs = dialect === 'posix' && tok.hasUnquotedDollar && Array.isArray(tok.ifsWords)
      ? tok.ifsWords
      : []
    return [...new Set([tok.dequoted, ...(tok.braceBranches ?? []), ...ifs].filter(Boolean))]
  }

  let endOfFlags = false
  for (let i = 0; i < argTokens.length; i += 1) {
    const tok = argTokens[i]
    const val = tok.dequoted
    if (!val && !(dialect === 'posix' && tok.hasUnquotedDollar)) continue
    if (!endOfFlags && val === '--' && !tok.hasNonSystemDollar && !tok.hasUnquotedDollar && (tok.braceBranches?.length ?? 1) <= 1) {
      endOfFlags = true
      continue
    }
    if (endOfFlags) continue

    const cands = tokenBranches(tok)
    if (
      dialect === 'posix'
      && tok.hasUnquotedDollar
      && cands.some(c => c.startsWith('-') && c !== '-')
    ) {
      return `Dynamic flag "${val}" in "${displayName}" is blocked near protected scope.`
    }

    const flagCands = cands.filter(c => c.startsWith('-') && c !== '-')
    if (flagCands.length === 0) {
      if (spec.stopOnPositional) {
        endOfFlags = true
      }
      continue
    }

    if (cands.length > 1) {
      if (tok.hasNonSystemDollar) {
        return `Dynamic flag "${val}" in "${displayName}" is blocked near protected scope.`
      }
      if (flagCands.length !== cands.length) {
        return `Ambiguous multi-branch flag "${val}" in "${displayName}" is blocked near protected scope.`
      }
      for (const branch of flagCands) {
        const res = validateStrictCoreOptionToken(branch, i, argTokens, spec, displayName, { allowConsumeNext: false })
        if (res.violation) return res.violation
      }
      continue
    }

    const res = validateStrictCoreOptionToken(flagCands[0], i, argTokens, spec, displayName, { allowConsumeNext: true })
    if (res.violation) return res.violation
    if (res.consumeNext) i += 1
  }
  return null
}

export function extractDiffOperandTokens(argTokens) {
  const spec = STRICT_CORE_OPTION_SPECS.diff
  const operandTokens = []
  const extraArgStrings = []
  let hasNoDereference = false
  let hasRecursive = false
  let endOfFlags = false
  for (let i = 0; i < argTokens.length; i += 1) {
    const tok = argTokens[i]
    const val = tok.dequoted
    if (!val && !(tok.braceBranches?.length > 0) && !tok.hasUnquotedDollar) continue
    if (!endOfFlags && val === '--' && !tok.hasNonSystemDollar && !tok.hasUnquotedDollar && (tok.braceBranches?.length ?? 1) <= 1) {
      endOfFlags = true
      continue
    }
    if (!endOfFlags && val.startsWith('--')) {
      const eqIdx = val.indexOf('=')
      const optName = eqIdx === -1 ? val : val.slice(0, eqIdx)
      if (optName === '--no-dereference') hasNoDereference = true
      if (optName === '--recursive') hasRecursive = true
      if (optName === '--from-file' || optName === '--to-file') {
        if (eqIdx !== -1) {
          extraArgStrings.push(val.slice(eqIdx + 1))
        } else if (i + 1 < argTokens.length) {
          operandTokens.push(argTokens[i + 1])
          i += 1
        }
      } else if (eqIdx === -1 && spec.argLong?.has(optName) && i + 1 < argTokens.length) {
        i += 1
      }
      continue
    }
    if (!endOfFlags && val.startsWith('-') && val !== '-') {
      let consumedNext = false
      for (let pos = 1; pos < val.length; pos += 1) {
        const ch = val[pos]
        if (ch === 'r') hasRecursive = true
        if (spec.argShort?.has(ch)) {
          if (pos + 1 === val.length && i + 1 < argTokens.length) {
            consumedNext = true
          }
          break
        }
      }
      if (consumedNext) i += 1
      continue
    }
    operandTokens.push(tok)
  }
  return { operandTokens, extraArgStrings, hasNoDereference, hasRecursive }
}
