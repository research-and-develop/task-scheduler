/**
 * Shared source reading for guard tests ("the suite is the linter").
 *
 * Guards must scan code, not documentation: always run text through `stripComments` first,
 * or a comment that names a banned pattern flags itself. Pass `{ blank: true }` to also blank
 * string, template and regex contents for guards that look for code constructs.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

const SKIPPED_DIRS = new Set(['node_modules', 'dist', '.git', 'tmp']);

export interface SourceFile {
    /** Repo-relative path with forward slashes, e.g. `packages/core/src/errors.ts`. */
    readonly path: string;
    readonly text: string;
}

function walk(dir: string, extension: string): string[] {
    return readdirSync(dir).flatMap(entry => {
        if (SKIPPED_DIRS.has(entry)) return [];
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) return walk(full, extension);
        return full.endsWith(extension) ? [full] : [];
    });
}

/** Every `.ts` file under the given repo-relative directories (globbing `packages/*` only). */
export function readSources(dirs: readonly string[], extension = '.ts'): SourceFile[] {
    const roots = dirs.flatMap(dir => {
        if (!dir.startsWith('packages/*/')) return [dir];
        const rest = dir.slice('packages/*/'.length);
        return readdirSync(join(ROOT, 'packages')).map(pkg => `packages/${pkg}/${rest}`);
    });
    return roots
        .filter(dir => {
            try {
                return statSync(join(ROOT, dir)).isDirectory();
            } catch {
                return false;
            }
        })
        .flatMap(dir => walk(join(ROOT, dir), extension))
        .map(full => ({ path: relative(ROOT, full).split(sep).join('/'), text: readFileSync(full, 'utf8') }))
        .sort((a, b) => a.path.localeCompare(b.path));
}

/** 1-based line number of a character index. */
export function lineAt(text: string, index: number): number {
    let line = 1;
    for (let i = 0; i < index && i < text.length; i++) {
        if (text[i] === '\n') line++;
    }
    return line;
}

const REGEX_KEYWORDS = new Set(['return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'new', 'delete', 'void', 'throw', 'yield', 'await']);

/**
 * Replaces comments (and, with `blank`, the contents of strings, templates and regexes) with
 * spaces. Every newline is kept, so line and column numbers still point at the original code.
 */
export function stripComments(source: string, options: { blank?: boolean } = {}): string {
    const out = source.split('');
    const n = source.length;
    const blankRange = (from: number, to: number) => {
        for (let k = from; k < to && k < n; k++) {
            if (out[k] !== '\n' && out[k] !== '\r') out[k] = ' ';
        }
    };
    const templateDepths: number[] = []; // brace depth at each open `${`
    let depth = 0;

    /** Whether a `/` at `index` starts a regex, judged by the code before it. */
    const regexCanStart = (index: number): boolean => {
        let j = index - 1;
        while (j >= 0 && /\s/.test(out[j] ?? '')) j--;
        if (j < 0) return true;
        const prev = out[j] ?? '';
        if (/[\w$]/.test(prev)) {
            let start = j;
            while (start > 0 && /[\w$]/.test(out[start - 1] ?? '')) start--;
            return REGEX_KEYWORDS.has(out.slice(start, j + 1).join(''));
        }
        return prev !== ')' && prev !== ']';
    };

    /** Scans template text from `from`; returns the index after the closing backtick or after `${`. */
    const scanTemplate = (from: number): number => {
        let j = from;
        while (j < n) {
            const ch = source[j];
            if (ch === '\\') {
                j += 2;
                continue;
            }
            if (ch === '`') {
                if (options.blank) blankRange(from, j);
                return j + 1;
            }
            if (ch === '$' && source[j + 1] === '{') {
                if (options.blank) blankRange(from, j);
                templateDepths.push(depth);
                depth++;
                return j + 2;
            }
            j++;
        }
        return n;
    };

    let i = 0;
    while (i < n) {
        const ch = source[i];
        const next = source[i + 1];
        if (ch === '/' && next === '/') {
            const end = source.indexOf('\n', i);
            const stop = end === -1 ? n : end;
            blankRange(i, stop);
            i = stop;
        } else if (ch === '/' && next === '*') {
            const end = source.indexOf('*/', i + 2);
            const stop = end === -1 ? n : end + 2;
            blankRange(i, stop);
            i = stop;
        } else if (ch === '"' || ch === "'") {
            let j = i + 1;
            while (j < n && source[j] !== ch && source[j] !== '\n') {
                j += source[j] === '\\' ? 2 : 1;
            }
            if (options.blank) blankRange(i + 1, j);
            i = j + 1;
        } else if (ch === '`') {
            i = scanTemplate(i + 1);
        } else if (ch === '}' && templateDepths.length > 0 && depth - 1 === templateDepths[templateDepths.length - 1]) {
            templateDepths.pop();
            depth--;
            i = scanTemplate(i + 1);
        } else if (ch === '/' && regexCanStart(i)) {
            let j = i + 1;
            let inClass = false;
            while (j < n && source[j] !== '\n') {
                const c = source[j];
                if (c === '\\') {
                    j += 2;
                    continue;
                }
                if (c === '[') inClass = true;
                else if (c === ']') inClass = false;
                else if (c === '/' && !inClass) break;
                j++;
            }
            if (options.blank) blankRange(i + 1, j);
            i = j + 1;
            while (i < n && /[a-z]/i.test(source[i] ?? '')) i++;
        } else {
            if (ch === '{') depth++;
            else if (ch === '}') depth--;
            i++;
        }
    }
    return out.join('');
}

export interface Match {
    readonly path: string;
    readonly line: number;
    readonly text: string;
}

/** Every match of `pattern` (must be global) in the files, reported as `path:line`. */
export function findAll(files: readonly SourceFile[], pattern: RegExp, prepare: (text: string) => string): Match[] {
    if (!pattern.global) throw new Error(`pattern ${pattern} must have the g flag`);
    return files.flatMap(file => {
        const code = prepare(file.text);
        return [...code.matchAll(pattern)].map(match => ({
            path: file.path,
            line: lineAt(code, match.index),
            text: (file.text.split('\n')[lineAt(code, match.index) - 1] ?? '').trim()
        }));
    });
}

/** Formats matches for an assertion message. */
export const describeMatches = (matches: readonly Match[]) => matches.map(m => `${m.path}:${m.line}  ${m.text}`);
