/**
 * Guards the monorepo's rules. Run after `npm run build`:
 *   node scripts/check-packages.ts
 *
 * Fails if a package
 * - declares a third-party runtime dependency (every package is zero-dependency),
 * - imports anything in its build output other than node: built-ins, relative files,
 *   or the sibling packages it's allowed to use (a bare 'crypto' without 'node:' also fails),
 * - points an `exports` entry at a file that doesn't exist.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripComments } from './guards/lib/source.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Which workspace packages each package may import. Packages not listed may import none. */
const ALLOWED_IMPORTS: Readonly<Record<string, readonly string[]>> = {
    '@research-and-develop/task-scheduler': [],
    '@research-and-develop/task-scheduler-store-sqlite': ['@research-and-develop/task-scheduler'],
    '@research-and-develop/task-scheduler-web': ['@research-and-develop/task-scheduler'],
    '@research-and-develop/task-scheduler-cli': [
        '@research-and-develop/task-scheduler',
        '@research-and-develop/task-scheduler-web',
        '@research-and-develop/task-scheduler-store-sqlite'
    ]
};

interface PackageJson {
    name: string;
    workspaces?: string[];
    dependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
    optionalDependencies?: Record<string, string>;
    exports?: Record<string, string | Record<string, string>>;
}

const readJson = (path: string): PackageJson => JSON.parse(readFileSync(path, 'utf8')) as PackageJson;

function filesUnder(dir: string, extension: string): string[] {
    if (!existsSync(dir)) return [];
    return readdirSync(dir).flatMap(entry => {
        const path = join(dir, entry);
        if (statSync(path).isDirectory()) return filesUnder(path, extension);
        return path.endsWith(extension) ? [path] : [];
    });
}

/** Module specifiers in static imports/exports, dynamic import() and require(). */
function specifiersIn(source: string): string[] {
    const patterns = [
        /\b(?:import|export)\s[^'"]*?\bfrom\s*['"]([^'"]+)['"]/g,
        /\bimport\s*['"]([^'"]+)['"]/g,
        /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g,
        /\brequire\(\s*['"]([^'"]+)['"]\s*\)/g
    ];
    return patterns.flatMap(pattern => [...source.matchAll(pattern)].map(match => match[1] ?? ''));
}

const packageNameOf = (specifier: string) =>
    specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : (specifier.split('/')[0] ?? '');

const problems: string[] = [];
const rootPackage = readJson(join(root, 'package.json'));
const workspaceDirs = rootPackage.workspaces ?? [];
const workspaceNames = new Set(workspaceDirs.map(dir => readJson(join(root, dir, 'package.json')).name));

for (const dir of workspaceDirs) {
    const packageDir = join(root, dir);
    const pkg = readJson(join(packageDir, 'package.json'));
    const allowed = new Set(ALLOWED_IMPORTS[pkg.name] ?? []);

    if (!(pkg.name in ALLOWED_IMPORTS)) {
        problems.push(`${pkg.name}: not listed in ALLOWED_IMPORTS in scripts/check-packages.ts`);
    }

    for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies'] as const) {
        for (const dependency of Object.keys(pkg[field] ?? {})) {
            if (!workspaceNames.has(dependency)) {
                problems.push(`${pkg.name}: ${field} has third-party package "${dependency}"; packages must stay zero-dependency`);
            } else if (!allowed.has(dependency)) {
                problems.push(`${pkg.name}: ${field} has "${dependency}", which it isn't allowed to depend on`);
            }
        }
    }

    const distDir = join(packageDir, 'dist');
    if (!existsSync(distDir)) {
        problems.push(`${pkg.name}: no dist/ folder; run \`npm run build\` first`);
        continue;
    }
    for (const file of filesUnder(distDir, '.js')) {
        // Comments are skipped: a doc comment may show an example import.
        for (const specifier of specifiersIn(stripComments(readFileSync(file, 'utf8')))) {
            if (specifier.startsWith('node:') || specifier.startsWith('./') || specifier.startsWith('../')) continue;
            const name = packageNameOf(specifier);
            if (allowed.has(name)) continue;
            problems.push(`${pkg.name}: ${relative(root, file)} imports "${specifier}" (only node:*, relative files and ${[...allowed].join(', ') || 'no sibling packages'} are allowed)`);
        }
    }

    for (const [subpath, target] of Object.entries(pkg.exports ?? {})) {
        const targets = typeof target === 'string' ? [target] : Object.values(target);
        for (const path of targets) {
            if (!existsSync(join(packageDir, path))) {
                problems.push(`${pkg.name}: exports["${subpath}"] points at missing file ${path}`);
            }
        }
    }
}

if (problems.length > 0) {
    console.error(`check-packages found ${problems.length} problem(s):\n${problems.map(p => `  - ${p}`).join('\n')}`);
    process.exit(1);
}
console.log(`check-packages: ${workspaceDirs.length} package(s) OK (zero third-party dependencies, import boundaries, exports)`);
