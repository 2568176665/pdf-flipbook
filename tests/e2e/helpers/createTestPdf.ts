/**
 * Generates a valid, deterministic multi-page PDF 1.4 buffer in-memory
 * with distinct colored headers and Helvetica text, so Playwright tests run
 * offline without external fixtures.
 */
export interface SamplePdfOptions {
  /** Optional MediaBox per page (zero-based index), e.g. to mix orientations. */
  pageMediaBoxes?: ReadonlyArray<readonly [number, number, number, number]>;
  /** 1-based page numbers whose /Kids entries point at a non-page object. */
  invalidPages?: readonly number[];
}

export function buildSamplePdf(pageCount = 8, options: SamplePdfOptions = {}): Buffer {
  const objects: string[] = [];

  // 1: Catalog
  objects.push('<< /Type /Catalog /Pages 2 0 R >>');
  // 2: Pages (kids filled below)
  const pageObjNums: number[] = [];
  for (let i = 0; i < pageCount; i++) {
    pageObjNums.push(4 + i * 2);
  }
  objects.push(`<< /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(' ')}] /Count ${pageCount} >>`);
  // 3: Standard Helvetica font
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');

  const palette: Array<[number, number, number]> = [
    [0.14, 0.39, 0.92],
    [0.06, 0.55, 0.45],
    [0.82, 0.33, 0.16],
    [0.45, 0.25, 0.78],
    [0.12, 0.45, 0.68],
    [0.72, 0.18, 0.38],
    [0.2, 0.52, 0.28],
    [0.18, 0.22, 0.3],
  ];

  const defaultBox = [0, 0, 595, 842] as const;

  for (let i = 0; i < pageCount; i++) {
    const pageNum = i + 1;
    const contentObjNum = 5 + i * 2;
    const [r, g, b] = palette[i % palette.length]!;
    const box = options.pageMediaBoxes?.[i] ?? defaultBox;
    if (options.invalidPages?.includes(pageNum) === true) {
      // Keep the /Kids object references and xref offsets stable, but point the
      // page tree entry at a non-dictionary so PDF.js rejects getPage(pageNum).
      objects.push('42');
      objects.push('null');
      continue;
    }
    const isDefaultBox =
      box[0] === defaultBox[0] &&
      box[1] === defaultBox[1] &&
      box[2] === defaultBox[2] &&
      box[3] === defaultBox[3];

    const width = Math.max(1, box[2] - box[0]);
    const height = Math.max(1, box[3] - box[1]);
    const contentY = isDefaultBox ? 120 : Math.min(120, height - 302);
    const contentHeight = isDefaultBox ? 540 : Math.max(80, height - 300);
    const headerY = isDefaultBox ? 700 : height - 142;
    const titleY = isDefaultBox ? 735 : height - 107;
    const bodyY = isDefaultBox ? 620 : height - 222;
    const streamLines = [
      'q',
      `${r.toFixed(2)} ${g.toFixed(2)} ${b.toFixed(2)} rg`,
      `40 ${headerY} ${width - 80} 90 re f`,
      '0.94 0.95 0.97 rg',
      `40 ${contentY} ${width - 80} ${contentHeight} re f`,
      'Q',
      'BT',
      '/F1 28 Tf',
      '1 1 1 rg',
      `60 ${titleY} Td (Flipbook Fixture Page ${pageNum}) Tj`,
      'ET',
      'BT',
      '/F1 16 Tf',
      '0.12 0.14 0.18 rg',
      `60 ${bodyY} Td (Great-Will Flipbook Test Text - Page ${pageNum}) Tj`,
      '0 -28 Td (Selectable PDF TextLayer verification line.) Tj',
      'ET',
    ];
    const stream = streamLines.join('\n');

    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [${box.join(' ')}] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentObjNum} 0 R >>`,
    );
    objects.push(`<< /Length ${Buffer.byteLength(stream, 'utf8')} >>\nstream\n${stream}\nendstream`);
  }

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }

  const xrefOffset = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  return Buffer.from(pdf, 'utf8');
}

/** Five-page document ending on a two-page spread instead of a single back page. */
export function buildOddPagePdf(): Buffer {
  return buildSamplePdf(5);
}

/** Alternating portrait (595 × 842) and landscape (842 × 595) pages, odd count. */
export function buildMixedOrientationPdf(pageCount = 5): Buffer {
  const portrait = [0, 0, 595, 842] as const;
  const landscape = [0, 0, 842, 595] as const;
  return buildSamplePdf(pageCount, {
    pageMediaBoxes: Array.from({ length: pageCount }, (_, index) =>
      index % 2 === 0 ? portrait : landscape,
    ),
  });
}

/** Document whose selected page-tree entries resolve to a non-page object. */
export function buildFailedPagePdf(failedPage = 2, pageCount = 5): Buffer {
  return buildSamplePdf(pageCount, { invalidPages: [failedPage] });
}
