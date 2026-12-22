/**
 * Every package's current version has notes in its CHANGELOG.md, under `## <version> (<date>)`.
 *
 * The release workflow turns that section into the GitHub release (scripts/release-notes.ts) and won't publish
 * without it. This guard finds a missing one before the tag is pushed.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { releaseNotes, unwrap } from '../release-notes.ts';
import { ROOT } from './lib/source.ts';

const readJson = (path: string) => JSON.parse(readFileSync(join(ROOT, path), 'utf8')) as { version: string; workspaces?: string[] };
const packages = readJson('package.json').workspaces ?? [];

const CHANGELOG = [
    '# Changelog', '', '## Unreleased', '', '- Soon.', '', '## 0.2.0 (2026-12-21)', '', 'Two', 'lines.', '',
    '### Added', '', '- One', '  item.', '', '## 0.1.0 (2026-11-30)', '', 'First.', '', '## 0.0.1 (2026-11-01)', ''
].join('\n');

describe('release notes', () => {
    it('finds the packages (the guard is looking in the right place)', () => {
        expect(packages.length).toBeGreaterThan(0);
    });

    it.each(packages)('%s: its changelog has notes for its current version', dir => {
        const changelog = readFileSync(join(ROOT, dir, 'CHANGELOG.md'), 'utf8');
        expect(releaseNotes(changelog, readJson(`${dir}/package.json`).version)).not.toBe('');
    });

    it('takes one version, without its heading or the next version', () => {
        expect(releaseNotes(CHANGELOG, '0.2.0')).toBe('Two lines.\n\n### Added\n\n- One item.');
        expect(releaseNotes(CHANGELOG.replaceAll('\n', '\r\n'), '0.1.0')).toBe('First.');
    });

    it('fails for a version that is missing, has no date or has no notes', () => {
        expect(() => releaseNotes(CHANGELOG, '0.3.0')).toThrow('no "## 0.3.0 (YYYY-MM-DD)" heading');
        expect(() => releaseNotes(CHANGELOG, '0.2')).toThrow('heading');
        expect(() => releaseNotes(CHANGELOG, 'Unreleased')).toThrow('heading');
        expect(() => releaseNotes(CHANGELOG, '0.0.1')).toThrow('nothing under "## 0.0.1"');
    });

    it('joins wrapped lines, and leaves lists, tables, code and deliberate breaks alone', () => {
        expect(unwrap('a\nb\n- c\n  d\n  - e\n    f\n1. g\n2. h')).toBe('a b\n- c d\n  - e f\n1. g\n2. h');
        expect(unwrap('# T\ntext\n\n| a |\n| b |')).toBe('# T\ntext\n\n| a |\n| b |');
        expect(unwrap('x\n```sh\none\ntwo\n```\ny\nz')).toBe('x\n```sh\none\ntwo\n```\ny z');
        expect(unwrap('a  \nb\\\nc')).toBe('a  \nb\\\nc');
    });
});
