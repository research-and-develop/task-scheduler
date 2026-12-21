/**
 * Project skills (docs/README.md#skills): one full copy that every agent harness can find.
 *
 * Codex, Gemini CLI and OpenCode read `.agents/skills/`; Claude Code reads only `.claude/skills/`, and symlinks are
 * unreliable on Windows. So each skill lives once in `.agents/skills/<name>/`, and `.claude/skills/<name>/SKILL.md`
 * is a stub with the same frontmatter that points at it. This guard keeps the two in step and every relative link
 * inside a skill resolving.
 */
import { existsSync } from 'node:fs';
import { join, posix } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readSources, ROOT, type SourceFile } from './lib/source.ts';

const full = readSources(['.agents/skills'], '.md');
const stubs = readSources(['.claude/skills'], '.md');

/** `<root>/<name>/SKILL.md` → name, for skill files directly in a skill's folder. */
const skillName = (file: SourceFile, root: string) => new RegExp(`^${root.replace(/\./g, '\\.')}/([^/]+)/SKILL\\.md$`).exec(file.path)?.[1];
const skills = new Map<string, SourceFile>();
for (const file of full) {
    const name = skillName(file, '.agents/skills');
    if (name !== undefined) skills.set(name, file);
}

const frontmatter = (text: string) => /^---\n[\s\S]*?\n---\n/.exec(text.replace(/\r\n/g, '\n'))?.[0];

/** Relative link targets in markdown, without anchors; code, template placeholders and URLs skipped. */
function relativeLinks(text: string): string[] {
    const prose = text.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
    return [...prose.matchAll(/\]\(([^)\s]+)\)/g)]
        .map(match => (match[1] ?? '').split('#')[0] ?? '')
        .filter(target => target !== '' && !/^[a-z]+:/i.test(target) && !target.includes('{{'));
}

describe('project skills', () => {
    it('finds the skills (the guard is looking in the right place)', () => {
        expect(skills.size).toBeGreaterThan(0);
    });

    it('reads links from prose only, skipping code, placeholders and URLs', () => {
        const sample = '[a](../a.md#x) `[b](b.md)` [c]({{c}}) [d](https://x.dev)\n```\n[e](e.md)\n```\n[f](f/)';
        expect(relativeLinks(sample)).toEqual(['../a.md', 'f/']);
    });

    it('has a Claude Code stub only for skills that exist (one source of truth)', () => {
        const orphans = stubs.map(file => file.path).filter(path => !skills.has(skillName({ path, text: '' }, '.claude/skills') ?? ''));
        expect(orphans, 'each .claude/skills/<name>/SKILL.md must stub an .agents/skills/<name>/ skill; delete the orphan').toEqual([]);
    });

    it.each([...skills.keys()])('%s: has frontmatter naming it', name => {
        const fm = frontmatter(skills.get(name)?.text ?? '');
        expect(fm, `.agents/skills/${name}/SKILL.md needs a --- frontmatter block`).toBeDefined();
        expect(fm).toMatch(new RegExp(`^name: ${name}$`, 'm'));
        expect(fm).toMatch(/^description: /m);
    });

    it.each([...skills.keys()])('%s: has a Claude Code stub with the same frontmatter that points at it', name => {
        const path = `.claude/skills/${name}/SKILL.md`;
        const stub = stubs.find(file => file.path === path);
        expect(stub, `missing ${path}: copy the frontmatter of .agents/skills/${name}/SKILL.md into a stub`).toBeDefined();
        expect(frontmatter(stub?.text ?? ''), `${path}: copy the frontmatter of the full skill exactly`).toBe(frontmatter(skills.get(name)?.text ?? ''));
        expect(stub?.text).toContain(`.agents/skills/${name}/SKILL.md`);
    });

    it('resolves every relative link inside a skill', () => {
        const broken = full.flatMap(file =>
            relativeLinks(file.text)
                .filter(target => !existsSync(join(ROOT, posix.join(posix.dirname(file.path), target))))
                .map(target => `${file.path} → ${target}: fix the path (links are relative to the file)`)
        );
        expect(broken).toEqual([]);
    });
});
