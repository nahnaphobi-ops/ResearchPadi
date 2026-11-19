import { draftBlocks } from './draft-text.js';
import { STUDY_DRAFT_METADATA, provenanceProperties, type DocxProvenance } from './docx.service.js';
import { inline, pdfTable, renderPdf, type PdfContent } from './pdf.service.js';

/**
 * A study draft as a PDF, laid out like the Word file: the title, then the
 * paper. Like the Word file it shows no AI notice on the page; the provenance
 * is in the file's details.
 */
// Word's page: 1 inch margins, 1.5 inches on the binding side.
const MARGINS = [108, 72, 72, 72];

function body(content: string): PdfContent[] {
  return draftBlocks(content).map((block): PdfContent => {
    if (block.kind === 'table') {
      return { ...pdfTable(block.rows, (text, header) => ({ text: inline(text, { bold: header }) })), fontSize: 9, margin: [0, 4, 0, 12] };
    }
    const heading = block.text.startsWith('CHAPTER') || /^\d\.\d/.test(block.text);
    return heading
      ? { text: inline(block.text, { bold: true }), fontSize: 12, headlineLevel: 1, margin: [0, 10, 0, 6] }
      : { text: inline(block.text), fontSize: 12, alignment: 'justify', lineHeight: 1.5, margin: [0, 0, 0, 10] };
  });
}

export async function generateStudyDraftPdf(title: string, content: string, provenance: DocxProvenance): Promise<Buffer> {
  const toolName = provenance.toolName || 'ResearchPadi';
  const toolVersion = provenance.toolVersion || '1.0';
  return renderPdf({
    pageMargins: MARGINS,
    info: {
      title,
      author: toolName,
      creator: `${toolName}/${toolVersion}`,
      producer: toolName,
      ...STUDY_DRAFT_METADATA,
      ...Object.fromEntries(provenanceProperties(provenance).map((p) => [p.name, p.value])),
    },
    content: [
      { text: inline(title, { bold: true }), fontSize: 16, alignment: 'center', margin: [0, 0, 0, 20] },
      ...body(content),
    ],
  });
}
