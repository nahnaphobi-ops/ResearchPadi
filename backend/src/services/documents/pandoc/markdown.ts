/**
 * The released text of a v2 paper (papers.final_content: the student copy or
 * the supervisor's edit), made ready for Pandoc. The chapters are already
 * Markdown; the abstract and the reference list are plain lines, so they become
 * unnumbered headings here, which puts them in the table of contents.
 */
const HEADING = /^#{1,6}\s/;
const ABSTRACT_LINE = /^\s*abstract\s*:?\s*$/i;
const REFERENCES_LINE = /^\s*(references|reference list|bibliography)\s*:?\s*$/i;
const KEYWORDS_LINE = /^\s*keywords\s*:\s*(.*)$/i;

export function exportMarkdown(text: string): string {
  const out: string[] = [];
  let abstractHeading = false;
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (ABSTRACT_LINE.test(line)) {
      abstractHeading = true;
      out.push('', '# Abstract {.unnumbered}', '');
      continue;
    }
    if (REFERENCES_LINE.test(line)) {
      out.push('', '# References {.unnumbered}', '');
      continue;
    }
    const keywords = line.match(KEYWORDS_LINE);
    if (keywords) {
      // The abstract prompt puts "Keywords:" on the line after the paragraph.
      out.push('', `*Keywords:* ${keywords[1].trim()}`);
      continue;
    }
    // Figure placeholders: "Figure: caption" with the description on the next line.
    if (line.startsWith('[Diagram to be added:')) {
      out.push('', line);
      continue;
    }
    out.push(line);
  }

  let md = out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  // The abstract comes first, before the first chapter heading, without a heading of its own.
  if (!abstractHeading && md && !HEADING.test(md)) md = `# Abstract {.unnumbered}\n\n${md}`;
  return `${md}\n`;
}
