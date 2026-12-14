// Adapted from T3 Code 18890592 (MIT). See ../../../T3-LICENSE.txt.
export function shouldPreserveAssistantLineBreaks(text: string): boolean {
  return /^★ Insight(?:\s|─)|(?<![^\r\n])`★ Insight[ \t]+─{3,}`[ \t]*(?![^\r\n])/mu.test(
    text.replace(/^\uFEFF/u, ""),
  );
}

export const GITHUB_ALERT_MARKER = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:\r\n|\r|\n|$)/i;

export function expandIndentedCodeTabs(value: string, source: string, start: number): string {
  if (!value.includes("\t")) return value;
  const columns = (text: string, from = 0) =>
    [...text].reduce((col, c) => col + (c === "\t" ? 4 - (col % 4) : 1), from);
  const marker = /^([-*+]|\d{1,9}[.)])/.exec(source.slice(start))?.[0];
  if (marker === undefined) return value;
  const before = source.slice(0, start);
  const prefix = before.slice(Math.max(before.lastIndexOf("\n"), before.lastIndexOf("\r")) + 1);
  const base = columns(prefix + marker) + 5;
  const end = columns(/^[\t ]*/.exec(value)![0], base);
  // Not the `m` flag: its `^` also matches after U+2028/U+2029, which Markdown treats as text.
  return value.replace(/(?<=^|[\r\n])[\t ]+/g, (indent) => {
    let col = base;
    let at = 0;
    while (at < indent.length && col < end) col = columns(indent[at++]!, col);
    return " ".repeat(col - base) + indent.slice(at);
  });
}

// Only link file-shaped absolute paths in prose. Project membership is checked by the host.
export function* absoluteFilePathMatches(value: string) {
  for (const match of value.matchAll(/(?:^|[\s(["'‘“（【])((?:\/(?:Users|private|tmp|Volumes|var|opt)\/)[^\s<>"'`，。；！？、（）【】]+?\.[\w-]+(?::\d+(?::\d+)?)?)(?=$|[\s,.:;!?'"\])，。；！？、）】”’])/gu)) {
    const path = match[1]!;
    yield { index: match.index + match[0].length - path.length, path };
  }
}

export function resolveCodexFileCitationLink(attributes: Record<string, string>) {
  const path = attributes.path?.trim();
  if (!path) return null;
  const line = attributes.line_range_start;
  const suffix = line && /^\d+$/.test(line) && !path.includes("#") ? "#L" + line : "";
  return { href: path + suffix, label: path.split("/").pop() || path };
}

const LEADING_FRONTMATTER =
  /^\uFEFF?---[ \t]*(?:\r\n|\r|\n)(?:[\s\S]*?(?:\r\n|\r|\n))??(?:---|\.\.\.)[ \t]*(?=\r\n|\r|\n|$)/;

/**
 * Blanks a leading YAML frontmatter block so rendered previews skip it instead
 * of showing a rule and a setext heading. Masked characters become spaces and
 * line breaks stay, so source offsets (task checkbox edits) stay valid.
 */
export function maskMarkdownFrontmatter(markdown: string): string {
  return markdown.replace(LEADING_FRONTMATTER, (block) => block.replace(/[^\r\n]/g, " "));
}
