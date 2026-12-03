import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { validateUploadedFile } from './validators.js';
import {
  extractNoteContent,
  extractSourceContent,
  isUsableExtractedText,
} from './extractors.js';
import {
  buildVerifiedCitation,
  resolveFollowUpQuery,
  retrieveRelevantPassages,
} from './retrieval.js';
import type { ChatMessage, SourceDocument } from './types.js';

describe('validateUploadedFile', () => {
  it('rejects empty files', () => {
    const res = validateUploadedFile(Buffer.alloc(0), 'empty.txt');
    assert.equal(res.valid, false);
    assert.match(res.error || '', /empty/i);
  });

  it('detects PDF by magic bytes even if named .txt, and rejects binary disguised as .txt', () => {
    const pdfAsTxt = Buffer.from('%PDF-1.7\n1 0 obj', 'ascii');
    const pdfRes = validateUploadedFile(pdfAsTxt, 'notes.txt');
    assert.equal(pdfRes.valid, true);
    assert.equal(pdfRes.kind, 'pdf');

    const exeAsTxt = Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00]);
    const exeRes = validateUploadedFile(exeAsTxt, 'notes.txt');
    assert.equal(exeRes.valid, false);
  });

  it('accepts valid PDF header', () => {
    const pdf = Buffer.from('%PDF-1.7\n...', 'ascii');
    const res = validateUploadedFile(pdf, 'doc.pdf');
    assert.equal(res.valid, true);
    assert.equal(res.kind, 'pdf');
  });

  it('accepts valid PNG header', () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
    const res = validateUploadedFile(png, 'scan.png');
    assert.equal(res.valid, true);
    assert.equal(res.kind, 'image');
  });

  it('rejects plain ZIP renamed to .docx', () => {
    const zip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);
    const res = validateUploadedFile(zip, 'fake.docx');
    assert.equal(res.valid, false);
    assert.match(res.error || '', /ZIP archive/i);
  });
});

describe('extractors and retrieval', () => {
  it('extracts notes and retrieves relevant passages', () => {
    const res = extractNoteContent('Project Apollo launches on Tuesday at 9am.\nLunch is at noon.');
    assert.equal(res.status, 'ready');
    assert.equal(res.pages.length, 1);

    const doc: SourceDocument = {
      id: 's1',
      name: 'Schedule Note',
      kind: 'note',
      mimeType: 'text/plain',
      sizeBytes: 60,
      status: 'ready',
      statusMessage: 'Ready',
      createdAt: new Date().toISOString(),
      pageCount: 1,
      pages: res.pages,
    };

    const passages = retrieveRelevantPassages([doc], 'When does Project Apollo launch?');
    assert.equal(passages.length, 1);
    assert.match(passages[0].text, /Tuesday at 9am/);
  });

  it('extracts TXT files', async () => {
    const buf = Buffer.from('Line 1: Budget is $500.\nLine 2: Approved by Maya.', 'utf-8');
    const res = await extractSourceContent(buf, 'txt', 'text/plain');
    assert.equal(res.status, 'ready');
    assert.equal(res.pages[0].pageLabel, 'Lines 1–2');
  });

  it('verifies real citations with rects and rejects fabricated quotes', () => {
    const doc: SourceDocument = {
      id: 'pdf1',
      name: 'Report.pdf',
      kind: 'pdf',
      mimeType: 'application/pdf',
      sizeBytes: 100,
      status: 'ready',
      statusMessage: 'Ready',
      createdAt: new Date().toISOString(),
      pageCount: 2,
      pages: [
        {
          pageNumber: 2,
          pageLabel: 'Page 2',
          text: 'The solar array produced 420 kilowatts in July.',
          hasExactPositions: true,
          spans: [
            {
              text: 'produced 420 kilowatts',
              rect: { x: 0.2, y: 0.3, width: 0.3, height: 0.03 },
              startOffset: 16,
              endOffset: 38,
            },
          ],
        },
      ],
    };

    const validCit = buildVerifiedCitation(
      doc,
      doc.pages[0],
      'produced 420 kilowatts in July',
      'c1',
    );
    assert.ok(validCit);
    assert.equal(validCit.pageNumber, 2);
    assert.equal(validCit.hasExactHighlight, true);
    assert.equal(validCit.rects.length, 1);

    const fakeCit = buildVerifiedCitation(
      doc,
      doc.pages[0],
      'The wind turbine produced 900 megawatts.',
      'c2',
    );
    assert.equal(fakeCit, null);
  });

  it('extracts multi-page clear-text PDFs with accurate page numbers and spans', async () => {
    // Build a valid 2-page PDF with distinct text on Page 1 and Page 2
    const objects = [
      '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
      '2 0 obj << /Type /Pages /Kids [3 0 R 6 0 R] /Count 2 >> endobj',
      '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj',
      '4 0 obj << /Length 51 >> stream\nBT /F1 18 Tf 72 720 Td (Page One Biology) Tj ET\nendstream endobj',
      '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj',
      '6 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 7 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj',
      '7 0 obj << /Length 51 >> stream\nBT /F1 18 Tf 72 720 Td (Page Two History) Tj ET\nendstream endobj',
    ];
    let pdf = '%PDF-1.4\n';
    const offsets: number[] = [0];
    for (const obj of objects) {
      offsets.push(Buffer.byteLength(pdf, 'ascii'));
      pdf += `${obj}\n`;
    }
    const xrefStart = Buffer.byteLength(pdf, 'ascii');
    pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    for (let i = 1; i < offsets.length; i++) {
      pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
    }
    pdf += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`;

    const res = await extractSourceContent(
      Buffer.from(pdf, 'ascii'),
      'pdf',
      'application/pdf',
    );
    assert.equal(res.status, 'ready');
    assert.equal(res.pages.length, 2);
    assert.equal(res.pages[0].pageNumber, 1);
    assert.match(res.pages[0].text, /Page One Biology/);
    assert.equal(res.pages[0].hasExactPositions, true);
    assert.equal(res.pages[1].pageNumber, 2);
    assert.match(res.pages[1].text, /Page Two History/);
    assert.equal(res.pages[1].hasExactPositions, true);
  });

  it('accepts short/non-English text and rejects garbled text', () => {
    assert.equal(isUsableExtractedText('प्रकाश संश्लेषण'), true);
    assert.equal(isUsableExtractedText('pH 7.4'), true);
    assert.equal(isUsableExtractedText('   '), false);
    assert.equal(isUsableExtractedText('\uFFFD\uFFFD\uFFFD\uFFFD'), false);
  });

  it('resolves short follow-up questions like "Define." using chat history', () => {
    const history: ChatMessage[] = [
      {
        id: 'm1',
        role: 'user',
        content: 'Tell me about osmosis from my notes.',
        createdAt: new Date().toISOString(),
      },
      {
        id: 'm2',
        role: 'assistant',
        content: 'Your notes mention osmosis in the transport section.',
        createdAt: new Date().toISOString(),
      },
    ];
    const resolved = resolveFollowUpQuery('Define.', history);
    assert.equal(resolved.isShortFollowUp, true);
    assert.ok(resolved.topicKeywords.includes('osmosis'));

    const doc: SourceDocument = {
      id: 'bio1',
      name: 'Biology.txt',
      kind: 'txt',
      mimeType: 'text/plain',
      sizeBytes: 200,
      status: 'ready',
      statusMessage: 'Ready',
      createdAt: new Date().toISOString(),
      pageCount: 2,
      pages: [
        {
          pageNumber: 1,
          pageLabel: 'Lines 1–2',
          text: 'Mitosis is cell division that results in two identical daughter cells.',
          hasExactPositions: false,
        },
        {
          pageNumber: 2,
          pageLabel: 'Lines 3–4',
          text: 'Osmosis is the movement of water molecules across a semi-permeable membrane.',
          hasExactPositions: false,
        },
      ],
    };

    const passages = retrieveRelevantPassages([doc], resolved.retrievalQuery, 2);
    assert.equal(passages[0].pageNumber, 2);
    assert.match(passages[0].text, /Osmosis is the movement/);
  });
});
