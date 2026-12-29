import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import linkCheck from 'link-check';
import MarkdownIt from 'markdown-it';

const markdown = new MarkdownIt({ html: true, linkify: true });
const htmlTarget =
  /<(?:a|area|link)\b[^>]*?\shref=["']([^"']+)["']|<(?:img|source|video)\b[^>]*?\ssrc=["']([^"']+)["']/gi;

function walk(tokens, visit) {
  for (const token of tokens) {
    visit(token);
    walk(token.children ?? [], visit);
  }
}

/** Unique link and image targets, excluding code and HTML comments. */
export function extractLinks(source) {
  const links = new Set();
  walk(markdown.parse(source, {}), (token) => {
    if (token.type === 'link_open') {
      links.add(token.attrGet('href'));
    } else if (token.type === 'image') {
      links.add(token.attrGet('src'));
    } else if (token.type === 'html_block' || token.type === 'html_inline') {
      for (const match of token.content.replace(/<!--[\s\S]*?-->/g, '').matchAll(htmlTarget)) {
        links.add(markdown.utils.unescapeAll(match[1] ?? match[2]));
      }
    }
  });
  return [...links].filter(Boolean);
}

/** GitHub-style heading anchors, including suffixes for repeated headings. */
export function headingAnchors(source) {
  const anchors = new Set();
  const tokens = markdown.parse(source, {});
  tokens.forEach((token, index) => {
    if (token.type !== 'heading_open') {
      return;
    }
    const text = tokens[index + 1].children.map((child) => child.content).join('');
    const slug = text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, '')
      .replace(/\s/g, '-');
    let anchor = slug;
    for (let count = 1; anchors.has(anchor); count++) {
      anchor = `${slug}-${count}`;
    }
    anchors.add(anchor);
  });
  return anchors;
}

function check(link, baseUrl) {
  return new Promise((accept) => {
    try {
      linkCheck(link, { baseUrl }, (error, result) =>
        accept({ link, alive: !error && result.status === 'alive', detail: error?.message ?? result.statusCode })
      );
    } catch (error) {
      accept({ link, alive: false, detail: error.message });
    }
  });
}

/** Returns the dead links of one Markdown file, checking two at a time. */
export async function checkFile(file) {
  const source = await readFile(file, 'utf8');
  const baseUrl = pathToFileURL(`${dirname(resolve(file))}/`).href;
  const anchors = headingAnchors(source);
  const queue = extractLinks(source);
  const total = queue.length;
  const dead = [];
  async function worker() {
    for (let link = queue.shift(); link !== undefined; link = queue.shift()) {
      const result = link.startsWith('#')
        ? { link, alive: anchors.has(decodeURIComponent(link.slice(1))), detail: 'missing heading' }
        : await check(link, baseUrl);
      if (!result.alive) {
        dead.push(result);
      }
    }
  }
  await Promise.all([worker(), worker()]);
  return { total, dead };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const files = process.argv.slice(2);
  if (files.length === 0) {
    throw new Error('Usage: node scripts/check-links.mjs <file.md> ...');
  }
  for (const file of files) {
    const { total, dead } = await checkFile(file);
    console.log(`${file}: ${total} links checked, ${dead.length} dead`);
    for (const { link, detail } of dead) {
      console.error(`  dead: ${link} (${detail})`);
      process.exitCode = 1;
    }
  }
}
