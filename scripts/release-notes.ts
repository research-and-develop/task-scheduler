/**
 * Prints one version's section of a package's CHANGELOG.md, as the text of its GitHub release:
 *   node scripts/release-notes.ts packages/core 0.2.0
 *
 * Used by .github/workflows/release.yml. Fails if the changelog has no notes for that version.
 *
 * GitHub shows every line break in a release as a break, so the changelog's wrapped lines are joined.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const FENCE = /^\s*(?:```|~~~)/;
/** A line that starts its own block, so it's never joined to the one above. */
const STARTS_BLOCK = /^\s*(?:$|#{1,6}\s|[-*+]\s|\d+[.)]\s|>|\||<|```|~~~)/;
/** A line that the next one never continues: blank, a heading, a table row, or one ending in a deliberate break. */
const ENDS_BLOCK = /^\s*(?:$|#{1,6}\s|\|)|(?: {2}|\\)$/;

/** Joins hard-wrapped lines of paragraphs and list items; code blocks stay as they are. */
export function unwrap(markdown: string): string {
    const lines: string[] = [];
    let inCode = false;
    let open = false;
    for (const line of markdown.split('\n')) {
        const fence = FENCE.test(line);
        if (open && !inCode && !STARTS_BLOCK.test(line)) {
            lines.push(`${lines.pop() ?? ''} ${line.trimStart()}`);
        } else {
            lines.push(line);
        }
        if (fence) inCode = !inCode;
        open = !inCode && !fence && !ENDS_BLOCK.test(line);
    }
    return lines.join('\n');
}

/** The notes under `## <version> (<date>)`, without the heading. Throws if there are none. */
export function releaseNotes(changelog: string, version: string): string {
    const lines = changelog.replace(/\r\n/g, '\n').split('\n');
    const start = lines.findIndex(line => /^## (\S+) \(\d{4}-\d{2}-\d{2}\)$/.exec(line)?.[1] === version);
    if (start === -1) throw new Error(`the changelog has no "## ${version} (YYYY-MM-DD)" heading; add it in the release commit`);
    const rest = lines.slice(start + 1);
    const end = rest.findIndex(line => line.startsWith('## '));
    const notes = (end === -1 ? rest : rest.slice(0, end)).join('\n').trim();
    if (notes === '') throw new Error(`the changelog has nothing under "## ${version}"; say what changed`);
    return unwrap(notes);
}

if (import.meta.main) {
    const [packageDir, version] = process.argv.slice(2);
    if (packageDir === undefined || version === undefined) {
        console.error('usage: node scripts/release-notes.ts <package folder> <version>');
        process.exit(1);
    }
    const path = join(packageDir, 'CHANGELOG.md');
    try {
        console.log(releaseNotes(readFileSync(path, 'utf8'), version));
    } catch (error) {
        console.error(`${path}: ${error instanceof Error ? error.message : String(error)}`);
        process.exit(1);
    }
}
