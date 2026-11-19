// Builds src/services/documents/pandoc/assets/reference.docx, the Word styles
// Pandoc copies into every study draft (--reference-doc). It starts from
// Pandoc's own default reference.docx, as the Pandoc manual advises, and gives
// it the layout of today's Word export (services/documents/docx.service.ts):
// Times New Roman 12, 1.5 line spacing, A4 with 1 inch margins and 1.5 inches
// on the binding side, and page numbers. No page header: since 2026-11-19 the
// page shows no AI notice (the file's details still say it is AI-generated).
// The paper's own abstract is a heading in the body.
//
// Run from backend/ after changing it, then commit the .docx:
//   PANDOC_PATH=/path/to/pandoc node scripts/make-pandoc-reference.mjs
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';

const backend = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(backend, 'src/services/documents/pandoc/assets/reference.docx');

const FONT = 'Times New Roman';

const pandoc = process.env.PANDOC_PATH || 'pandoc';
const base = execFileSync(pandoc, ['--print-default-data-file', 'reference.docx'], { maxBuffer: 16 * 1024 * 1024 });
const zip = await JSZip.loadAsync(base);
const read = (path) => {
  const file = zip.file(path);
  if (!file) throw new Error(`reference.docx has no ${path}`);
  return file.async('string');
};
const mustReplace = (text, from, to, what) => {
  const out = text.replace(from, to);
  if (out === text) throw new Error(`could not patch ${what}`);
  return out;
};

// 1. Theme fonts: every style that names the theme font becomes Times New Roman.
let theme = await read('word/theme/theme1.xml');
theme = mustReplace(theme, /(<a:majorFont>\s*<a:latin typeface=")[^"]*"/, `$1${FONT}"`, 'the theme heading font');
theme = mustReplace(theme, /(<a:minorFont>\s*<a:latin typeface=")[^"]*"/, `$1${FONT}"`, 'the theme body font');
zip.file('word/theme/theme1.xml', theme);

// 2. Styles.
let styles = await read('word/styles.xml');
const HEADING_SIZE = { Title: 32, Heading1: 28, Heading2: 26, Heading3: 24, TOCHeading: 28 };
const BODY_PPR = '<w:pPr><w:spacing w:before="0" w:after="160" w:line="360" w:lineRule="auto" /><w:jc w:val="both" /></w:pPr>';
const patched = new Set();
styles = styles.replace(/<w:style\b[^>]*w:styleId="([^"]+)"[^>]*>[\s\S]*?<\/w:style>/g, (block, id) => {
  if (id in HEADING_SIZE) {
    patched.add(id);
    const size = HEADING_SIZE[id];
    return block
      .replace(/<w:color\b[^>]*\/>/g, '<w:color w:val="000000" />')
      .replace(/<w:sz w:val="\d+" \/>/, `<w:b /><w:bCs /><w:sz w:val="${size}" />`)
      .replace(/<w:szCs w:val="\d+" \/>/, `<w:szCs w:val="${size}" />`);
  }
  if (id === 'BodyText') {
    patched.add(id);
    return block.replace(/<w:pPr>[\s\S]*?<\/w:pPr>/, BODY_PPR);
  }
  if (id === 'Bibliography') {
    patched.add(id);
    return block.replace(/<w:pPr \/>/, '<w:pPr><w:spacing w:before="0" w:after="160" w:line="360" w:lineRule="auto" /><w:ind w:left="720" w:hanging="720" /></w:pPr>');
  }
  return block;
});
for (const id of [...Object.keys(HEADING_SIZE), 'BodyText', 'Bibliography']) {
  if (!patched.has(id)) throw new Error(`could not patch the ${id} style`);
}
zip.file('word/styles.xml', styles);

// 3. Footer (page number).
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
zip.file('word/footer1.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  + `<w:ftr ${W}><w:p><w:pPr><w:jc w:val="center" /></w:pPr>`
  + '<w:r><w:fldChar w:fldCharType="begin" /></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>'
  + '<w:r><w:fldChar w:fldCharType="separate" /></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end" /></w:r></w:p></w:ftr>');

const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
let rels = await read('word/_rels/document.xml.rels');
rels = mustReplace(rels, /<\/Relationships>\s*$/,
  `<Relationship Type="${REL}/footer" Id="rIdRpFooter" Target="footer1.xml" /></Relationships>`, 'the relationships');
zip.file('word/_rels/document.xml.rels', rels);

const CT = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
let types = await read('[Content_Types].xml');
types = mustReplace(types, /<\/Types>\s*$/,
  `<Override PartName="/word/footer1.xml" ContentType="${CT}.footer+xml" /></Types>`, 'the content types');
zip.file('[Content_Types].xml', types);

// 4. The page: A4, today's margins, the footer on every page.
let doc = await read('word/document.xml');
if (!/xmlns:r="/.test(doc)) throw new Error('document.xml does not declare the r namespace');
doc = mustReplace(doc, /<w:sectPr>([\s\S]*?)<\/w:sectPr>/, (_m, inner) =>
  '<w:sectPr><w:footerReference w:type="default" r:id="rIdRpFooter" />'
  + `${inner}<w:pgSz w:w="11906" w:h="16838" />`
  + '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="2160" w:header="720" w:footer="720" w:gutter="0" /></w:sectPr>', 'the page section');
zip.file('word/document.xml', doc);

// 5. Pandoc writes the contents as an empty field. Word fills it, with page
//    numbers, when it opens the file. Pandoc keeps this setting from here.
let settings = await read('word/settings.xml');
settings = mustReplace(settings, /<w:zoom [^>]*\/>/, (zoom) => `${zoom}<w:updateFields w:val="true" />`, 'the update-fields setting');
zip.file('word/settings.xml', settings);

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
console.log(`wrote ${OUT}`);
