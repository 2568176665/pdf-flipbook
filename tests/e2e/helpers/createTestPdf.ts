/**
 * Generates a valid, deterministic multi-page PDF 1.4 buffer in-memory
 * with distinct colored headers, Helvetica text, and a link annotation,
 * so Playwright tests run offline without external fixtures.
 */
export function buildSamplePdf(pageCount = 8): Buffer {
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

  for (let i = 0; i < pageCount; i++) {
    const pageNum = i + 1;
    const contentObjNum = 5 + i * 2;
    const [r, g, b] = palette[i % palette.length]!;

    const streamLines = [
      'q',
      `${r.toFixed(2)} ${g.toFixed(2)} ${b.toFixed(2)} rg`,
      '40 700 515 90 re f',
      '0.94 0.95 0.97 rg',
      '40 120 515 540 re f',
      'Q',
      'BT',
      '/F1 28 Tf',
      '1 1 1 rg',
      `60 735 Td (Flipbook Fixture Page ${pageNum}) Tj`,
      'ET',
      'BT',
      '/F1 16 Tf',
      '0.12 0.14 0.18 rg',
      `60 620 Td (Great-Will Flipbook Test Text - Page ${pageNum}) Tj`,
      '0 -28 Td (Selectable PDF TextLayer verification line.) Tj',
      'ET',
    ];
    const stream = streamLines.join('\n');

    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentObjNum} 0 R >>`,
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
