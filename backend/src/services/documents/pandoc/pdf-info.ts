import { PDFDict, PDFDocument, PDFHexString, PDFName } from 'pdf-lib';
import { STUDY_DRAFT_METADATA, provenanceProperties, type DocxProvenance } from '../docx.service.js';
import { RenderError } from './run.js';

/**
 * The machine-readable AI labels in the PDF's document info, the same as the
 * built-in PDF's: the subject, the description and every provenance property.
 * Typst writes the title, author, keywords and XMP, and has no setting for
 * other keys, so they are added here. What Typst wrote is kept, including
 * its Creator and dates (updateMetadata: false).
 */
export async function addPdfProvenance(pdf: Uint8Array, provenance: DocxProvenance): Promise<Buffer> {
  try {
    const doc = await PDFDocument.load(pdf, { updateMetadata: false });
    if (doc.getPageCount() < 1) throw new RenderError('bad_output');
    doc.setSubject(STUDY_DRAFT_METADATA.subject);
    const info = doc.context.lookupMaybe(doc.context.trailerInfo.Info, PDFDict);
    if (!info) throw new RenderError('bad_output');
    const entries = [{ name: 'description', value: STUDY_DRAFT_METADATA.description }, ...provenanceProperties(provenance)];
    for (const { name, value } of entries) info.set(PDFName.of(name), PDFHexString.fromText(value));
    return Buffer.from(await doc.save());
  } catch (err) {
    if (err instanceof RenderError) throw err;
    throw new RenderError('bad_output');
  }
}
