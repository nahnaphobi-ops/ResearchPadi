import { Document, Packer, Paragraph, TextRun, HeadingLevel, AlignmentType } from 'docx';

/**
 * What a study draft is, as recorded in the file's details (ai.disclosureText).
 * Since 2026-11-19 the page itself shows no AI notice: the owner's survey found
 * that 7 in 10 students were put off by it. The file's details still say the
 * draft is AI-generated, and the app says so before download.
 */
export const STUDY_DRAFT_NOTICE =
  'This document was researched and written by artificial intelligence (ResearchPadi) from a brief supplied by the student. ' +
  "It is a study and reference draft, not the student's own work. Use it to understand the topic, plan your chapters and find sources, " +
  'then write your paper in your own words. Do not submit this draft, or any part of it, as your own work. ' +
  'AI can be wrong and can present a guess as fact: check every fact, figure, quotation and reference against the original source before you rely on it.';

export interface DocxProvenance {
  paperId: string;
  generatedAt: string;
  toolName?: string;
  toolVersion?: string;
}

/** The file details every study draft carries, in Word and PDF alike. */
export const STUDY_DRAFT_METADATA = {
  subject: 'AI-generated academic study draft',
  description: 'AI-generated study draft, not the student\'s own work. Marked for EU AI Act Article 50 transparency.',
  keywords: 'AI-generated, study draft, ResearchPadi, EU AI Act Article 50, provenance',
};

/** Machine-readable provenance: who generated the draft, when, and that it is AI-generated. */
export function provenanceProperties(provenance: DocxProvenance): { name: string; value: string }[] {
  const toolName = provenance.toolName || 'ResearchPadi';
  const toolVersion = provenance.toolVersion || '1.0';
  return [
    { name: 'c2pa.claimGenerator', value: `${toolName}/${toolVersion}` },
    { name: 'c2pa.digitalSourceType', value: 'http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia' },
    { name: 'schema.org.creativeWorkStatus', value: 'AI-generated' },
    { name: 'schema.org.additionalType', value: 'https://schema.org/DigitalDocument' },
    { name: 'eu.ai.act.article', value: '50' },
    { name: 'eu.ai.act.marked', value: 'true' },
    { name: 'eu.ai.act.machineReadable', value: 'true' },
    { name: 'ai.generated', value: 'true' },
    { name: 'ai.tool', value: toolName },
    { name: 'ai.toolVersion', value: toolVersion },
    { name: 'ai.generatedAt', value: provenance.generatedAt },
    { name: 'ai.paperId', value: provenance.paperId },
    { name: 'ai.documentType', value: 'study-draft' },
    { name: 'ai.disclosureText', value: STUDY_DRAFT_NOTICE.slice(0, 255) },
  ];
}

const FONT = 'Times New Roman';

function bodyParagraphs(content: string) {
  return content.split('\n').map(line => {
    const isHeading = line.startsWith('CHAPTER') || /^\d\.\d/.test(line);
    return new Paragraph({
      children: [
        new TextRun({
          text: line,
          size: 24,
          font: FONT,
          bold: !!isHeading
        })
      ],
      alignment: AlignmentType.JUSTIFIED,
      spacing: {
        line: 360,
        before: 200,
        after: 200
      }
    });
  });
}

export const generateDocx = async (title: string, content: string, provenance: DocxProvenance) => {
  const toolName = provenance.toolName || 'ResearchPadi';

  const doc = new Document({
    creator: toolName,
    lastModifiedBy: toolName,
    title,
    ...STUDY_DRAFT_METADATA,
    customProperties: provenanceProperties(provenance),
    sections: [
      {
        properties: {
          page: {
            margin: {
              top: 1440,
              bottom: 1440,
              left: 2160,
              right: 1440
            }
          }
        },
        children: [
          new Paragraph({
            text: title,
            heading: HeadingLevel.HEADING_1,
            alignment: AlignmentType.CENTER,
            spacing: { after: 400 }
          }),
          ...bodyParagraphs(content),
        ]
      }
    ]
  });

  return Packer.toBuffer(doc);
};
