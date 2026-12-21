import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const SOURCES = 'docs/sources';

export function sourcePathToPage(sourcePath) {
  const rel = path.posix.relative(SOURCES, sourcePath);
  const dir = path.posix.dirname(rel);
  return dir === '.' ? '/' : `/${dir}/`;
}

function readFromGit(repoRoot, ref) {
  const names = execFileSync('git', ['ls-tree', '-r', '--name-only', ref, SOURCES], { cwd: repoRoot, encoding: 'utf8' })
    .split('\n')
    .filter((name) => name.endsWith('_index.md'));
  return names.map((name) => ({
    source: name,
    markdown: execFileSync('git', ['show', `${ref}:${name}`], { cwd: repoRoot, encoding: 'utf8' }),
  }));
}

function readFromDisk(repoRoot) {
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(path.join(repoRoot, dir), { withFileTypes: true })) {
      const rel = path.posix.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(rel);
      } else if (entry.name === '_index.md') {
        out.push({ source: rel, markdown: fs.readFileSync(path.join(repoRoot, rel), 'utf8') });
      }
    }
  };
  walk(SOURCES);
  return out;
}

export function splitFrontMatter(markdown) {
  const match = /^---\n([\s\S]*?)\n---\n?/.exec(markdown);
  if (!match) {
    return { meta: '', body: markdown };
  }
  return { meta: match[1], body: markdown.slice(match[0].length) };
}

function scalar(meta, key) {
  const match = new RegExp(`^${key}:\\s*(.+)$`, 'm').exec(meta);
  return match ? match[1].trim().replace(/^["']|["']$/g, '') : undefined;
}

function cardItems(meta) {
  const items = [];
  const re = /- title:\s*(.+)\n\s+description:\s*(.+)\n\s+href:\s*(.+)/g;
  let match;
  while ((match = re.exec(meta))) {
    items.push({ title: match[1].trim(), description: match[2].trim(), href: match[3].trim() });
  }
  return items;
}

export function resolveLink(fromPage, href) {
  if (/^[a-z]+:/i.test(href)) {
    return href;
  }
  const [target, anchor] = href.split('#');
  if (!target) {
    return `${fromPage}${anchor ? `#${anchor}` : ''}`;
  }
  let resolved = path.posix.normalize(path.posix.join(fromPage, target));
  if (!resolved.endsWith('/')) {
    resolved += '/';
  }
  return `${resolved}${anchor ? `#${anchor}` : ''}`;
}

// Approximates what a reader of the published site gets: front matter and Hugo
// shortcodes become visible text, relative links become site paths, and every
// page ends with the sidebar navigation, which the site shows on every page.
export function renderPage(page, markdown, nav) {
  const { meta, body } = splitFrontMatter(markdown);
  const title = scalar(meta, 'title') ?? page;
  const description = scalar(meta, 'description');
  const cards = cardItems(meta);

  let text = body
    .replace(/\{\{<\s*docs\/hero-simple[^>]*>\}\}/g, description ? `# ${title}\n\n${description}` : `# ${title}`)
    .replace(/\{\{<\s*card-grid[^>]*>\}\}/g, cards.map((c) => `- [${c.title}](${c.href}): ${c.description}`).join('\n'))
    .replace(
      /\{\{<\s*admonition type="([a-z]+)"\s*>\}\}\s*/g,
      (_, type) => `> **${type[0].toUpperCase()}${type.slice(1)}:** `
    )
    .replace(/\s*\{\{<\s*\/admonition\s*>\}\}/g, '')
    .replace(/\{\{<[^>]*>\}\}/g, '');

  text = text.replace(/\]\(([^)\s]+)\)/g, (_, href) => `](${resolveLink(page, href)})`);
  if (!/^#\s/m.test(text)) {
    text = `# ${title}\n\n${text}`;
  }
  const navText = nav.map((n) => `- [${n.title}](${n.page})`).join('\n');
  return `${text.trim()}\n\n---\nSite navigation:\n${navText}\n`;
}

function navEntries(pages) {
  return pages
    .map(({ page, markdown }) => {
      const { meta } = splitFrontMatter(markdown);
      return {
        page,
        title: scalar(meta, 'menuTitle') ?? scalar(meta, 'title') ?? page,
        weight: Number(scalar(meta, 'weight') ?? 100),
      };
    })
    .sort((a, b) => a.weight - b.weight);
}

export function buildCorpus(files) {
  const pages = files.map(({ source, markdown }) => ({ page: sourcePathToPage(source), markdown }));
  const nav = navEntries(pages);
  return new Map(pages.map(({ page, markdown }) => [page, renderPage(page, markdown, nav)]));
}

export function loadCorpus(repoRoot, variant) {
  if (variant.kind === 'git') {
    return buildCorpus(readFromGit(repoRoot, variant.ref));
  }
  if (variant.kind === 'disk') {
    return buildCorpus(readFromDisk(repoRoot));
  }
  return new Map();
}
