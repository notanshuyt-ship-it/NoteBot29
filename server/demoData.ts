import crypto from 'node:crypto';
import { buildVerifiedCitation } from './retrieval.js';
import type { GroundedAnswerResult } from './llm.js';
import type { SourceDocument, StudyNote } from './types.js';

export function createDemoSources(): SourceDocument[] {
  const now = new Date().toISOString();
  return [
    {
      id: `demo-bio-${crypto.randomUUID().slice(0, 8)}`,
      name: '[Demo] Cell Biology Basics.txt',
      kind: 'note',
      mimeType: 'text/plain',
      sizeBytes: 420,
      status: 'ready',
      statusMessage: 'Demo source · 1 section',
      createdAt: now,
      pageCount: 1,
      pages: [
        {
          pageNumber: 1,
          pageLabel: 'Lines 1–6',
          hasExactPositions: false,
          text: [
            'Cell Biology Study Notes (Sample)',
            '1. Mitochondria are often called the powerhouses of the cell because they generate most of the cell’s supply of ATP through cellular respiration.',
            '2. Chloroplasts are found in plant cells and algae; they convert sunlight into chemical energy during photosynthesis.',
            '3. The cell membrane is a semi-permeable lipid bilayer that controls what enters and leaves the cell.',
          ].join('\n'),
        },
      ],
    },
    {
      id: `demo-hist-${crypto.randomUUID().slice(0, 8)}`,
      name: '[Demo] Printing Press Notes.txt',
      kind: 'note',
      mimeType: 'text/plain',
      sizeBytes: 360,
      status: 'ready',
      statusMessage: 'Demo source · 1 section',
      createdAt: now,
      pageCount: 1,
      pages: [
        {
          pageNumber: 1,
          pageLabel: 'Lines 1–4',
          hasExactPositions: false,
          text: [
            'History Study Notes (Sample)',
            'Johannes Gutenberg introduced the mechanical movable-type printing press in Europe around 1440.',
            'Movable type drastically lowered the cost of books and helped spread scientific ideas and literacy across Europe.',
          ].join('\n'),
        },
      ],
    },
  ];
}

export function generateDemoAnswer(
  question: string,
  selectedSources: SourceDocument[],
): GroundedAnswerResult & { studyNote?: StudyNote; isDemo: true } {
  const q = question.toLowerCase();

  const bioSource = selectedSources.find((s) =>
    s.pages.some((p) => p.text.toLowerCase().includes('mitochondria')),
  );
  const histSource = selectedSources.find((s) =>
    s.pages.some((p) => p.text.toLowerCase().includes('gutenberg')),
  );

  if (bioSource && /mitochondria|atp|powerhouse|chloroplast|membrane|cell/i.test(q)) {
    const page = bioSource.pages[0];
    const quote = /chloroplast|plant|sunlight|photosynthesis/i.test(q)
      ? 'Chloroplasts are found in plant cells and algae; they convert sunlight into chemical energy during photosynthesis.'
      : /membrane|bilayer/i.test(q)
        ? 'The cell membrane is a semi-permeable lipid bilayer that controls what enters and leaves the cell.'
        : 'Mitochondria are often called the powerhouses of the cell because they generate most of the cell’s supply of ATP through cellular respiration.';

    const cit = buildVerifiedCitation(bioSource, page, quote, crypto.randomUUID());
    return {
      answer: `In your sample biology notes, ${quote.charAt(0).toLowerCase()}${quote.slice(1)}`,
      insufficientEvidence: false,
      citations: cit ? [cit] : [],
      studyNote: {
        keyIdea: 'Mitochondria produce ATP energy; chloroplasts capture sunlight in plants.',
        memoryTip: 'Think "Mighty Mitochondria = Motor" (ATP energy) and "Chloro = Chlorophyll = Sun".',
        generatedAt: new Date().toISOString(),
        isDemo: true,
      },
      isDemo: true,
    };
  }

  if (histSource && /gutenberg|printing|press|1440|books/i.test(q)) {
    const page = histSource.pages[0];
    const quote =
      'Johannes Gutenberg introduced the mechanical movable-type printing press in Europe around 1440.';
    const cit = buildVerifiedCitation(histSource, page, quote, crypto.randomUUID());
    return {
      answer:
        'According to your sample history notes, Johannes Gutenberg introduced the mechanical movable-type printing press in Europe around 1440, which lowered book costs and spread literacy.',
      insufficientEvidence: false,
      citations: cit ? [cit] : [],
      studyNote: {
        keyIdea: 'Gutenberg (c. 1440) made books affordable and accelerated the spread of ideas.',
        memoryTip: 'Remember "1440 — Four-forty, four-letter word: BOOK."',
        generatedAt: new Date().toISOString(),
        isDemo: true,
      },
      isDemo: true,
    };
  }

  return {
    answer: 'I couldn’t find that in your documents.',
    insufficientEvidence: true,
    citations: [],
    isDemo: true,
  };
}
