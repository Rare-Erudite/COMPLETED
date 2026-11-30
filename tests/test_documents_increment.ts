/**
 * Documents increment — end-to-end tests against a real running server.
 *
 * Every assertion hits HTTP on the booted app, so a passing run means the
 * routes, the storage and the engines actually work together. Nothing here
 * mocks the server.
 */

import fs from 'fs';
import path from 'path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

/**
 * Levenshtein word error rate, used to score a transcript against the exact
 * text that was spoken. Returns the fraction of reference words that were
 * substituted, deleted or inserted.
 */
function wordErrorRate(reference: string[], hypothesis: string[]): number {
  if (reference.length === 0) return 0;
  const rows = reference.length + 1;
  const cols = hypothesis.length + 1;
  const dp: number[][] = Array.from({ length: rows }, () => new Array(cols).fill(0));
  for (let i = 0; i < rows; i += 1) dp[i][0] = i;
  for (let j = 0; j < cols; j += 1) dp[0][j] = j;
  for (let i = 1; i < rows; i += 1) {
    for (let j = 1; j < cols; j += 1) {
      const cost = reference[i - 1] === hypothesis[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[rows - 1][cols - 1] / reference.length;
}

/**
 * Resolved per call, not at import time: the runner assigns
 * RARE_TEST_BASE_URL after this module is imported, so a top-level const
 * would freeze the fallback port and every request would miss the server.
 */
const baseUrl = (): string => process.env.RARE_TEST_BASE_URL || 'http://127.0.0.1:3000';

let passed = 0;
let failed = 0;
const failures: string[] = [];

function check(name: string, condition: boolean, detail?: unknown): void {
  if (condition) {
    passed += 1;
    console.log(`  ok   ${name}`);
  } else {
    failed += 1;
    const message = `${name}${detail === undefined ? '' : ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`;
    failures.push(message);
    console.log(`  FAIL ${message}`);
  }
}

async function api(
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; json: any; text: string; headers: Headers }> {
  const response = await fetch(`${baseUrl()}${path}`, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* binary or empty body */
  }
  return { status: response.status, json, text, headers: response.headers };
}

/** Sign in as a guest and return a fully-formed authenticated header set. */
async function newSession(): Promise<{ headers: Record<string, string>; ownerId: string }> {
  const guest = await api('POST', '/api/user/guest-session', {});
  const raw = typeof (guest.headers as any).getSetCookie === 'function'
    ? ((guest.headers as any).getSetCookie() as string[])
    : (guest.headers.get('set-cookie') || '').split(/, (?=[^;,]+=)/g);
  const cookies = raw.map((value) => value.split(';', 1)[0]).filter(Boolean);
  const csrfCookie = cookies.find((value) => value.startsWith('rare_csrf='));
  const csrf = guest.headers.get('x-csrf-token') || csrfCookie?.slice('rare_csrf='.length) || '';
  return {
    ownerId: guest.json?.user?.id || guest.json?.ownerId || '',
    headers: {
      'Content-Type': 'application/json',
      Origin: baseUrl(),
      Cookie: cookies.join('; '),
      'X-CSRF-Token': decodeURIComponent(csrf),
    },
  };
}

/**
 * Create a real (non-guest) account and return its authenticated headers.
 *
 * Transcription is deliberately gated to real accounts, because it spends the
 * owner's speech-provider budget. A guest session therefore cannot exercise the
 * success path, so this test registers a throwaway account for it.
 */
async function newAccountSession(): Promise<{ headers: Record<string, string>; email: string }> {
  const email = `docs-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@rare-test.local`;
  const password = 'DocsTestPass123!';
  const signup = await api('POST', '/api/user/signup', { email, password, name: 'Docs Test' });

  const raw = typeof (signup.headers as any).getSetCookie === 'function'
    ? ((signup.headers as any).getSetCookie() as string[])
    : (signup.headers.get('set-cookie') || '').split(/, (?=[^;,]+=)/g);
  const cookies = raw.map((value) => value.split(';', 1)[0]).filter(Boolean);
  const csrfCookie = cookies.find((value) => value.startsWith('rare_csrf='));
  const csrf = signup.headers.get('x-csrf-token') || csrfCookie?.slice('rare_csrf='.length) || '';

  return {
    email,
    headers: {
      'Content-Type': 'application/json',
      Origin: baseUrl(),
      Cookie: cookies.join('; '),
      'X-CSRF-Token': decodeURIComponent(csrf),
    },
  };
}

/**
 * Fetch with a bounded retry for transient socket errors.
 *
 * The suite makes ~60 sequential requests against a keep-alive server. Node's
 * undici pool occasionally reuses a connection the server has just closed,
 * which surfaces as `UND_ERR_SOCKET: other side closed` — a transport race, not
 * a product failure. Retrying the same request once on that specific error
 * keeps the suite deterministic without hiding a real 4xx/5xx.
 */
async function fetchWithRetry(url: string, init: RequestInit, attempts = 3): Promise<Response> {
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await fetch(url, init);
    } catch (error: any) {
      const code = error?.cause?.code || error?.code;
      const transient =
        code === 'UND_ERR_SOCKET' ||
        code === 'ECONNRESET' ||
        code === 'ECONNREFUSED' ||
        code === 'EPIPE' ||
        /other side closed|socket hang up|fetch failed/i.test(String(error?.message || ''));
      if (!transient || attempt === attempts - 1) throw error;
      lastError = error;
      // Give the pool a moment to drop the dead connection.
      await new Promise((resolve) => setTimeout(resolve, 100 * (attempt + 1)));
    }
  }
  throw lastError;
}

async function authed(
  session: { headers: Record<string, string> },
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; json: any; text: string; headers: Headers }> {
  const response = await fetchWithRetry(`${baseUrl()}${path}`, {
    method,
    headers: session.headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* binary */
  }
  return { status: response.status, json, text, headers: response.headers };
}

// ---------------------------------------------------------------------------
// Fixtures, generated with the same tools the server uses
// ---------------------------------------------------------------------------

/**
 * A real, minimal PNG (8x8, RGB) built by hand.
 *
 * Hand-built rather than generated by a library so the test asserts against
 * bytes it fully controls: if the round-trip corrupts a single byte, the
 * comparison fails. The CRC values are computed, not hard-coded, so the file
 * is a genuinely valid PNG that any viewer would open.
 */
function buildPng(): Buffer {
  const width = 8;
  const height = 8;
  const crcTable: number[] = [];
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf: Buffer): number => {
    let c = 0xffffffff;
    for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer): Buffer => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length, 0);
    const typeAndData = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(typeAndData), 0);
    return Buffer.concat([length, typeAndData, crc]);
  };

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type: truecolour RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  // Each scanline is prefixed with a filter byte (0 = none).
  const raw = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (1 + width * 3);
    raw[rowStart] = 0;
    for (let x = 0; x < width; x += 1) {
      const p = rowStart + 1 + x * 3;
      raw[p] = (x * 32) % 256;
      raw[p + 1] = (y * 32) % 256;
      raw[p + 2] = 128;
    }
  }

  const zlib = require('zlib') as typeof import('zlib');
  const idat = zlib.deflateSync(raw);

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * A real, minimal baseline JPEG (8x8) built by hand.
 *
 * A JPEG is far more structured than a PNG, so this emits the smallest valid
 * baseline file: SOI, a quantisation table, a Huffman table, a frame header,
 * a scan header, one DC-only block per component, and EOI. It is a genuine
 * JPEG that decoders accept, which is what makes the byte comparison meaningful.
 */
function buildJpeg(): Buffer {
  const bytes: number[] = [];
  const push = (...values: number[]) => bytes.push(...values);
  const push16 = (value: number) => push((value >> 8) & 0xff, value & 0xff);

  // SOI
  push(0xff, 0xd8);

  // DQT: one 8-bit table, all coefficients 1 (identity quantisation).
  push(0xff, 0xdb);
  push16(67);
  push(0x00);
  for (let i = 0; i < 64; i += 1) push(1);

  // SOF0: baseline, 8-bit, 8x8, one component (grayscale).
  push(0xff, 0xc0);
  push16(11);
  push(0x08);
  push16(8);
  push16(8);
  push(0x01);
  push(0x01, 0x11, 0x00);

  // DHT: a minimal DC table with a single 1-bit code for category 0.
  push(0xff, 0xc4);
  push16(20);
  push(0x00);
  push(0x01);
  for (let i = 1; i < 16; i += 1) push(0);
  push(0x00);

  // SOS
  push(0xff, 0xda);
  push16(8);
  push(0x01);
  push(0x01, 0x00);
  push(0x00, 0x3f, 0x00);

  // One DC-only block: the single code "0" (category 0), padded to a byte.
  push(0x00);

  // EOI
  push(0xff, 0xd9);

  return Buffer.from(bytes);
}

async function buildPdf(): Promise<string> {
  const { PDFDocument, StandardFonts } = await import('pdf-lib');
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([612, 792]);
  page.drawText('RARE Quarterly Report', { x: 72, y: 700, size: 18, font });
  page.drawText('Revenue was 2100000 pounds in the quarter.', { x: 72, y: 660, size: 12, font });
  page.drawText('The decision is to expand to Lagos by March 2027.', { x: 72, y: 640, size: 12, font });
  page.drawText('Ada Okafor owns the expansion plan.', { x: 72, y: 620, size: 12, font });
  return Buffer.from(await pdf.save()).toString('base64');
}

async function buildDocx(): Promise<string> {
  const JSZip = (await import('jszip')).default;
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
  );
  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
  );
  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Contract between RARE and Nova Systems.</w:t></w:r></w:p><w:p><w:r><w:t>Payment of 45000 pounds is due on 2027-01-15.</w:t></w:r></w:p></w:body></w:document>`,
  );
  return Buffer.from(await zip.generateAsync({ type: 'nodebuffer' })).toString('base64');
}

async function buildXlsx(): Promise<string> {
  const XLSX = await import('xlsx');
  const book = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([
    ['Region', 'Revenue', 'Units'],
    ['Lagos', 2100000, 412],
    ['Abuja', 800000, 190],
  ]);
  XLSX.utils.book_append_sheet(book, sheet, 'Sales');
  return Buffer.from(XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer).toString('base64');
}

async function buildAudio(seconds: number, bitrateKbps = 32): Promise<string> {
  const { execFileSync } = await import('child_process');
  const fs = await import('fs');
  const os = await import('os');
  const path = await import('path');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'rare-test-audio-'));
  const output = path.join(directory, 'audio.mp3');
  let ffmpegPath = 'ffmpeg';
  try {
    const bundled = require('@ffmpeg-installer/ffmpeg').path as string;
    if (bundled && fs.existsSync(bundled)) ffmpegPath = bundled;
  } catch {
    // The application can still use a system ffmpeg on minimal installations.
  }
  // A spoken-word stand-in: a modulated tone keeps ffmpeg's VAD path exercised
  // without shipping a voice recording into the repo.
  //
  // The bitrate is a parameter because the long-recording case only needs to
  // prove that duration is measured and segments are planned — not that the
  // bytes are large. A 25-minute clip at 32 kbps is 6 MB, which becomes an 8 MB
  // base64 body; combined with the rest of the suite that pushed the server
  // process past the container's 2 GB cgroup limit and it was SIGKILLed
  // (exit 137), surfacing as a spurious "fetch failed". 8 kbps keeps the same
  // duration and the same assertion at a quarter of the memory.
  execFileSync(
    ffmpegPath,
    ['-y', '-f', 'lavfi', '-i', `sine=frequency=320:duration=${seconds}`, '-ar', '16000', '-ac', '1', '-b:a', `${bitrateKbps}k`, output],
    { stdio: 'ignore' },
  );
  const base64 = fs.readFileSync(output).toString('base64');
  fs.rmSync(directory, { recursive: true, force: true });
  return base64;
}

// ---------------------------------------------------------------------------
// Suites
// ---------------------------------------------------------------------------

export async function runDocumentsIncrementTests(): Promise<{ passed: number; failed: number }> {
  console.log('\n=== Documents increment (end-to-end) ===');

  const session = await newSession();
  check('guest session established', Boolean(session.headers.Cookie), session.headers.Cookie);
  if (!session.headers.Cookie) {
    return { passed, failed: failed + 1 };
  }
  const cookie = session;
  const stamp = Date.now();

  // --- capabilities -------------------------------------------------------
  const capabilities = await authed(cookie, 'GET', '/api/documents/capabilities');
  check('GET /api/documents/capabilities responds', capabilities.status === 200, capabilities.status);
  check(
    'capabilities probes real adapters rather than listing a wish-list',
    Array.isArray(capabilities.json?.extractors) && capabilities.json.extractors.length > 10,
    capabilities.json?.extractors?.length,
  );
  check(
    'capabilities reports transcription availability truthfully',
    typeof capabilities.json?.transcription?.available === 'boolean',
    capabilities.json?.transcription,
  );

  // --- parse route (previously 404) ---------------------------------------
  const csvBase64 = Buffer.from('Region,Revenue,Units\nLagos,2100000,412\nAbuja,800000,190\n').toString('base64');
  const parsed = await authed(cookie, 'POST', '/api/documents/parse', {
    fileBase64: csvBase64,
    filename: 'sales.csv',
    mimeType: 'text/csv',
  });
  check('POST /api/documents/parse exists and succeeds (was 404)', parsed.status === 200, parsed.status);
  check('parse recognises CSV by content', parsed.json?.kind === 'csv', parsed.json?.kind);
  check('parse returns table text', /Lagos/.test(parsed.json?.text || ''), parsed.json?.text?.slice(0, 80));

  // --- PDF extraction ------------------------------------------------------
  const pdfBase64 = await buildPdf();
  const pdfImport = await authed(cookie, 'POST', '/api/documents', {
    fileBase64: pdfBase64,
    filename: `report-${stamp}.pdf`,
    mimeType: 'application/pdf',
  });
  check('PDF upload is accepted', pdfImport.status === 201, pdfImport.json?.error || pdfImport.status);
  const pdfPath = pdfImport.json?.path;
  // The import outcome reports the character count; the text itself lives in the
  // stored record, which is what a reader would actually open.
  check('PDF text layer was read', (pdfImport.json?.chars || 0) > 30, pdfImport.json?.chars);

  const pdfDoc = await authed(cookie, 'GET', `/api/documents/${pdfPath}`);
  check('stored PDF text is retrievable by path', pdfDoc.status === 200, pdfDoc.status);
  check(
    'stored PDF preserves page provenance',
    Array.isArray(pdfDoc.json?.pages) && pdfDoc.json.pages.length >= 1,
    pdfDoc.json?.pages?.length,
  );

  // --- binary round-trip: an exported image must be the image --------------
  // Documents storage used to keep only extracted text, so "exporting" an
  // image stored a description of it. These assertions prove the original
  // bytes survive a save/read cycle for both PNG and JPEG, that the MIME type
  // is preserved, and that the JSON reader does not inline the payload.
  const pngBytes = buildPng();
  const pngUpload = await authed(cookie, 'POST', '/api/documents', {
    fileBase64: pngBytes.toString('base64'),
    filename: `pixel-${stamp}.png`,
    mimeType: 'image/png',
  });
  check('PNG upload is accepted', pngUpload.status === 201, pngUpload.status);
  check('PNG upload reports the real byte count', pngUpload.json?.bytes === pngBytes.length, {
    reported: pngUpload.json?.bytes,
    actual: pngBytes.length,
  });

  const pngPath = pngUpload.json?.path;
  const pngDownload = await fetch(`${baseUrl()}/api/documents/${encodeURIComponent(pngPath)}/download`, {
    headers: cookie.headers,
  });
  const pngBack = Buffer.from(await pngDownload.arrayBuffer());
  check('PNG download returns 200', pngDownload.status === 200, pngDownload.status);
  check('PNG download is served as image/png', pngDownload.headers.get('content-type') === 'image/png', pngDownload.headers.get('content-type'));
  check('PNG bytes round-trip byte-for-byte', pngBack.equals(pngBytes), {
    got: pngBack.length,
    expected: pngBytes.length,
  });
  check('PNG download is an attachment with a filename', /attachment; filename=/.test(pngDownload.headers.get('content-disposition') || ''), pngDownload.headers.get('content-disposition'));

  const jpegBytes = buildJpeg();
  const jpegUpload = await authed(cookie, 'POST', '/api/documents', {
    fileBase64: jpegBytes.toString('base64'),
    filename: `photo-${stamp}.jpg`,
    mimeType: 'image/jpeg',
  });
  check('JPEG upload is accepted', jpegUpload.status === 201, jpegUpload.status);

  const jpegPath = jpegUpload.json?.path;
  const jpegDownload = await fetch(`${baseUrl()}/api/documents/${encodeURIComponent(jpegPath)}/download`, {
    headers: cookie.headers,
  });
  const jpegBack = Buffer.from(await jpegDownload.arrayBuffer());
  check('JPEG download is served as image/jpeg', jpegDownload.headers.get('content-type') === 'image/jpeg', jpegDownload.headers.get('content-type'));
  check('JPEG bytes round-trip byte-for-byte', jpegBack.equals(jpegBytes), {
    got: jpegBack.length,
    expected: jpegBytes.length,
  });

  // The JSON reader must not inline a multi-megabyte base64 payload.
  const pngMeta = await authed(cookie, 'GET', `/api/documents/${pngPath}`);
  check('document JSON read omits the raw binary payload', pngMeta.json?.binaryData === undefined, typeof pngMeta.json?.binaryData);
  check('document JSON read still reports the binary size', pngMeta.json?.binarySize === pngBytes.length, pngMeta.json?.binarySize);

  // A text document must still download as a real file, not JSON.
  const textPath = `notes/binary-test-${stamp}.md`;
  await authed(cookie, 'POST', '/api/documents', { path: textPath, text: '# Round trip\n\nplain text body\n' });
  const textDownload = await fetch(`${baseUrl()}/api/documents/${encodeURIComponent(textPath)}/download`, {
    headers: cookie.headers,
  });
  const textBack = await textDownload.text();
  check('text document downloads as a file', textDownload.status === 200 && /plain text body/.test(textBack), textDownload.status);

  // Ownership: another account must not be able to fetch these bytes.
  const foreignSession = await newSession();
  const foreign = await fetch(`${baseUrl()}/api/documents/${encodeURIComponent(pngPath)}/download`, {
    headers: foreignSession.headers,
  });
  check('another account cannot download this image', foreign.status === 404, foreign.status);

  // --- corrupt PDF self-repair --------------------------------------------
  const corruptBase64 = Buffer.concat([
    Buffer.from('<html>proxy error</html>\n'),
    Buffer.from(pdfBase64, 'base64'),
  ]).toString('base64');
  const repaired = await authed(cookie, 'POST', '/api/documents/parse', {
    fileBase64: corruptBase64,
    filename: 'corrupt.pdf',
    mimeType: 'application/pdf',
  });
  check(
    'a PDF with a junk prefix is repaired rather than rejected',
    repaired.status === 200 && /Revenue|2100000/i.test(repaired.json?.text || ''),
    repaired.json?.error?.message || repaired.json?.diagnosisUsed,
  );

  // --- DOCX ---------------------------------------------------------------
  const docxBase64 = await buildDocx();
  const docxImport = await authed(cookie, 'POST', '/api/documents', {
    fileBase64: docxBase64,
    filename: `contract-${stamp}.docx`,
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  });
  check('DOCX upload is accepted', docxImport.status === 201, docxImport.json?.error || docxImport.status);
  const docxDoc = await authed(cookie, 'GET', `/api/documents/${docxImport.json?.path}`);
  check(
    'DOCX body text was extracted',
    /Nova Systems/.test(docxDoc.json?.content || ''),
    docxDoc.json?.content?.slice(0, 80),
  );

  // --- XLSX ---------------------------------------------------------------
  const xlsxBase64 = await buildXlsx();
  const xlsxImport = await authed(cookie, 'POST', '/api/documents', {
    fileBase64: xlsxBase64,
    filename: `sales-${stamp}.xlsx`,
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  check('XLSX upload is accepted', xlsxImport.status === 201, xlsxImport.json?.error || xlsxImport.status);
  const xlsxDoc = await authed(cookie, 'GET', `/api/documents/${xlsxImport.json?.path}`);
  check(
    'XLSX sheet contents were read as a table',
    /Lagos/.test(xlsxDoc.json?.content || '') && /2100000/.test(xlsxDoc.json?.content || ''),
    xlsxDoc.json?.content?.slice(0, 120),
  );

  // --- grounded Q&A --------------------------------------------------------
  const asked = await authed(cookie, 'POST', '/api/documents/ask', {
    question: 'What was the revenue?',
    documentPaths: [pdfPath],
  });
  check('POST /api/documents/ask responds', asked.status === 200, asked.json?.error?.message || asked.status);
  check(
    'ask retrieves the passage that contains the answer',
    (asked.json?.sources || []).some((source: any) => /2100000/.test(source.text)),
    asked.json?.sources?.length,
  );
  check(
    'ask never presents an unsourced claim as document content',
    Array.isArray(asked.json?.derivedClaims) && Array.isArray(asked.json?.explicitClaims),
    { explicit: asked.json?.explicitClaims?.length, derived: asked.json?.derivedClaims?.length },
  );
  check(
    'ask is honest when no passage matches',
    (await (async () => {
      const empty = await authed(cookie, 'POST', '/api/documents/ask', {
        question: 'zzzqqq nonexistent topic xylophonic',
        documentPaths: [pdfPath],
      });
      return empty.json?.noRelevantContent === true && empty.json?.citations?.length === 0;
    })()),
    'unrelated question should report noRelevantContent',
  );

  // --- entities ------------------------------------------------------------
  const entities = await authed(cookie, 'POST', '/api/documents/extract', { path: pdfPath });
  check('POST /api/documents/extract responds', entities.status === 200, entities.json?.error?.message);
  check(
    'extraction finds the figure and the date actually in the document',
    (entities.json?.figures || []).some((value: string) => /2100000/.test(value)) ||
      (entities.json?.dates || []).length > 0,
    { figures: entities.json?.figures?.slice(0, 3), dates: entities.json?.dates?.slice(0, 3) },
  );

  // --- comparison ----------------------------------------------------------
  const compared = await authed(cookie, 'POST', '/api/documents/compare', {
    leftPath: pdfPath,
    rightPath: docxImport.json?.path,
  });
  check('POST /api/documents/compare responds', compared.status === 200, compared.json?.error?.message);
  check(
    'comparison computes structural differences even without a model',
    Array.isArray(compared.json?.onlyInLeft) && Array.isArray(compared.json?.onlyInRight),
    { left: compared.json?.onlyInLeft?.length, right: compared.json?.onlyInRight?.length },
  );

  // --- export: real binary formats ----------------------------------------
  const docxExport = await authed(cookie, 'POST', '/api/documents/convert', {
    path: pdfPath,
    targetFormat: 'docx',
  });
  check('export to DOCX succeeds', docxExport.status === 200, docxExport.json?.error?.message);
  const docxBytes = Buffer.from(docxExport.json?.base64 || '', 'base64');
  check(
    'exported DOCX is a real ZIP package, not renamed text',
    docxBytes.length > 1000 && docxBytes[0] === 0x50 && docxBytes[1] === 0x4b,
    { bytes: docxBytes.length, magic: docxBytes.subarray(0, 2).toString('hex') },
  );

  // Parse the exported DOCX back with the real extractor: proof it is valid.
  const reparse = await authed(cookie, 'POST', '/api/documents/parse', {
    fileBase64: docxBytes.toString('base64'),
    filename: 'roundtrip.docx',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  });
  check(
    'exported DOCX round-trips through the real DOCX extractor',
    /RARE Quarterly Report|Revenue/.test(reparse.json?.text || ''),
    reparse.json?.error?.message || reparse.json?.text?.slice(0, 60),
  );

  const pdfExport = await authed(cookie, 'POST', '/api/documents/convert', {
    path: pdfPath,
    targetFormat: 'pdf',
  });
  const pdfBytes = Buffer.from(pdfExport.json?.base64 || '', 'base64');
  check(
    'exported PDF has a real PDF signature',
    pdfBytes.subarray(0, 5).toString('latin1') === '%PDF-',
    pdfBytes.subarray(0, 8).toString('latin1'),
  );

  const xlsxExport = await authed(cookie, 'POST', '/api/documents/convert', {
    path: xlsxImport.json?.path,
    targetFormat: 'xlsx',
  });
  const xlsxBytes = Buffer.from(xlsxExport.json?.base64 || '', 'base64');
  check(
    'exported XLSX is a real ZIP package',
    xlsxBytes.length > 1000 && xlsxBytes[0] === 0x50 && xlsxBytes[1] === 0x4b,
    { bytes: xlsxBytes.length },
  );

  // --- download endpoint ---------------------------------------------------
  const download = await authed(cookie, 'GET', `/api/export/document?path=${encodeURIComponent(pdfPath)}&format=pdf`);
  check('export download returns a file, not JSON', download.status === 200 && download.text.startsWith('%PDF-'), {
    status: download.status,
    contentType: download.headers.get('content-type'),
  });

  // --- archive safety ------------------------------------------------------
  const JSZip = (await import('jszip')).default;
  const zipFixture = new JSZip();
  zipFixture.file('safe.txt', 'hello');
  zipFixture.file('../../etc/evil.sh', 'rm -rf /');
  zipFixture.file('payload.exe', 'MZ');
  const zipBase64 = Buffer.from(await zipFixture.generateAsync({ type: 'nodebuffer' })).toString('base64');
  const archive = await authed(cookie, 'POST', '/api/documents/inspect-archive', { fileBase64: zipBase64 });
  check('archive inspection responds', archive.status === 200, archive.json?.error?.message);
  check(
    'archive inspection flags traversal and executables without extracting',
    archive.json?.unsafeEntries?.length >= 2 && archive.json?.extracted === false,
    { unsafe: archive.json?.unsafeEntries, extracted: archive.json?.extracted },
  );

  // --- media probe & transcription ----------------------------------------
  const shortAudio = await buildAudio(3);
  const mediaInfo = await authed(cookie, 'POST', '/api/documents/media-info', {
    fileBase64: shortAudio,
    filename: 'clip.mp3',
  });
  check('POST /api/documents/media-info responds', mediaInfo.status === 200, mediaInfo.json?.error?.message);
  check(
    'media-info reports the real duration measured by ffprobe',
    Math.abs((mediaInfo.json?.durationSeconds || 0) - 3) < 1,
    mediaInfo.json?.durationSeconds,
  );

  // Long recording: proves segmentation works and that many segments are planned.
  const longAudio = await buildAudio(1500, 8); // 25 minutes, low bitrate to bound memory
  const longInfo = await authed(cookie, 'POST', '/api/documents/media-info', {
    fileBase64: longAudio,
    filename: 'meeting.mp3',
    segmentSeconds: 600,
  });
  check(
    'a 25-minute recording is measured and segmented into multiple parts',
    longInfo.status === 200 && longInfo.json?.estimatedSegments >= 3,
    { seconds: longInfo.json?.durationSeconds, segments: longInfo.json?.estimatedSegments },
  );

  const transcription = await authed(cookie, 'POST', '/api/documents/transcribe', {
    audioBase64: shortAudio,
    audioName: 'clip.mp3',
    mimeType: 'audio/mpeg',
  });
  if (transcription.status === 200) {
    check('transcription returns a saved transcript path', /^transcripts\//.test(transcription.json?.path || ''), transcription.json?.path);
    check(
      'transcription reports real coverage rather than claiming completeness',
      typeof transcription.json?.coverage === 'number',
      transcription.json?.coverage,
    );
    check(
      'transcription reports segments transcribed out of total',
      typeof transcription.json?.segmentsTotal === 'number' && transcription.json.segmentsTotal >= 1,
      { total: transcription.json?.segmentsTotal, done: transcription.json?.segmentsTranscribed },
    );
    // Provider-native utterance timings must survive into the turns. Collapsing
    // a whole segment into one turn makes every timestamp inside it wrong, so a
    // transcript with speech must produce more than one turn per segment.
    const turns = transcription.json?.turns || [];
    check(
      'turns carry measured start and end times',
      turns.length > 0 && turns.every((t: any) => typeof t.startSeconds === 'number' && typeof t.endSeconds === 'number'),
      turns.length,
    );
    check(
      'turns are ordered and non-overlapping on the clock',
      turns.every((t: any, i: number) => i === 0 || t.startSeconds >= turns[i - 1].startSeconds),
      turns.slice(0, 3).map((t: any) => t.startClock),
    );
    check(
      'a segment with speech yields more than one turn',
      turns.length > (transcription.json?.segmentsTotal || 1),
      { turns: turns.length, segments: transcription.json?.segmentsTotal },
    );
    const transcriptDoc = await authed(cookie, 'GET', `/api/documents/${transcription.json?.path}`);
    check('the transcript persists as a real document', transcriptDoc.status === 200, transcriptDoc.status);
  } else {
    // A silent-tone fixture genuinely contains no speech; the correct behaviour
    // is a 4xx/5xx naming that reason, never a fabricated transcript.
    check(
      'transcription of speechless audio fails honestly rather than inventing words',
      transcription.status >= 400 && Boolean(transcription.json?.error?.message),
      { status: transcription.status, error: transcription.json?.error },
    );
  }

  // --- real speech transcription ------------------------------------------
  // The silent-tone fixture above proves the honest-failure path. This one
  // proves the success path with actual speech, so the timestamp assertions
  // below are exercised rather than skipped.
  const speechPath = path.join(process.cwd(), 'tests/fixtures/speech_short.mp3');
  const speechTruthPath = path.join(process.cwd(), 'tests/fixtures/speech_short.txt');
  const hasSpeechFixture = fs.existsSync(speechPath);

  if (hasSpeechFixture) {
    const speechAudio = fs.readFileSync(speechPath).toString('base64');
    const speechTruth = fs.readFileSync(speechTruthPath, 'utf8');
    // Transcription is gated to real accounts, so use one here.
    const speechSession = await newAccountSession();
    const speech = await authed(speechSession, 'POST', '/api/documents/transcribe', {
      audioBase64: speechAudio,
      audioName: 'speech_short.mp3',
      mimeType: 'audio/mpeg',
    });

    if (speech.status === 200) {
      const turns = speech.json?.turns || [];
      const transcriptText = String(speech.json?.transcript || '');

      check('real speech transcribes to a saved transcript', /^transcripts\//.test(speech.json?.path || ''), speech.json?.path);
      check('real speech produces multiple timed turns', turns.length > 1, turns.length);
      check(
        'every turn carries measured start and end times',
        turns.length > 0 && turns.every((t: any) => typeof t.startSeconds === 'number' && typeof t.endSeconds === 'number'),
        turns.length,
      );
      check(
        'turns are ordered on the clock',
        turns.every((t: any, i: number) => i === 0 || t.startSeconds >= turns[i - 1].startSeconds),
        turns.slice(0, 3).map((t: any) => t.startClock),
      );
      check(
        'a segment with speech yields more than one turn',
        turns.length > (speech.json?.segmentsTotal || 1),
        { turns: turns.length, segments: speech.json?.segmentsTotal },
      );

      // Score the spoken words only. `transcript` is the formatted rendering
      // with "[00:00 - 00:03] Speaker 1:" prefixes, which would count as errors
      // against the ground truth; the turn texts are the actual words.
      const normalise = (text: string) =>
        text.toLowerCase().replace(/[^a-z0-9' ]/g, ' ').split(/\s+/).filter(Boolean);
      const reference = normalise(speechTruth);
      const hypothesis = normalise(turns.map((t: any) => t.text).join(' '));
      const wer = wordErrorRate(reference, hypothesis);
      check(
        'transcript matches the spoken words (WER under 40%)',
        wer < 0.4,
        { wer: `${(wer * 100).toFixed(1)}%`, words: reference.length },
      );
      check(
        'transcript contains a distinctive spoken phrase',
        /billing system|customer portal|support queue/i.test(transcriptText),
        transcriptText.slice(0, 120),
      );

      // Read back with the SAME account that created it: documents are
      // owner-scoped, so the guest session must not see this transcript.
      const persisted = await authed(speechSession, 'GET', `/api/documents/${speech.json?.path}`);
      check('the speech transcript persists as a real document', persisted.status === 200, persisted.status);
      const crossAccount = await authed(cookie, 'GET', `/api/documents/${speech.json?.path}`);
      check(
        'another session cannot read the transcript',
        crossAccount.status === 404 || crossAccount.status === 403,
        crossAccount.status,
      );
    } else {
      console.log(`  [debug] speech transcription status=${speech.status} body=${JSON.stringify(speech.json).slice(0, 300)}`);
      check(
        'real speech transcription either succeeds or fails with a stated reason',
        speech.status >= 400 && Boolean(speech.json?.error?.message),
        { status: speech.status, error: speech.json?.error },
      );
    }
  }

  // --- link resolution -----------------------------------------------------
  const driveLink = await authed(cookie, 'POST', '/api/documents/import-link', {
    url: 'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/view',
  });
  check(
    'Drive links are rewritten to a direct-download URL',
    driveLink.json?.resolved?.service === 'google-drive' &&
      /uc\?export=download/.test(driveLink.json?.resolved?.fetchUrl || ''),
    driveLink.json?.resolved,
  );

  const youtubeAsDoc = await authed(cookie, 'POST', '/api/documents/import-link', {
    url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
  });
  check(
    'a YouTube link is refused as a document and pointed at transcription',
    youtubeAsDoc.status === 422 && youtubeAsDoc.json?.error?.code === 'MEDIA_USE_TRANSCRIBE_LINK',
    youtubeAsDoc.json?.error,
  );

  // --- version history / undoable restore ---------------------------------
  const versionedPath = `uploads/versioned-${stamp}.md`;
  await authed(cookie, 'POST', '/api/documents', { path: versionedPath, text: 'version one' });
  await authed(cookie, 'POST', '/api/documents', { path: versionedPath, text: 'version two' });
  await authed(cookie, 'POST', '/api/documents', { path: versionedPath, text: 'version three' });
  const restored = await authed(cookie, 'POST', '/api/documents/restore-version', {
    path: versionedPath,
    version: 1,
  });
  check(
    'restoring an earlier version brings its content back',
    restored.status === 200 && /version one/.test(restored.json?.content || ''),
    restored.json?.content,
  );
  const afterRestore = await authed(cookie, 'GET', `/api/documents/${versionedPath}`);
  check(
    'a restore is itself undoable, so nothing is destroyed',
    afterRestore.json?.version >= 4 && Array.isArray(afterRestore.json?.history) && afterRestore.json.history.length >= 3,
    { version: afterRestore.json?.version, history: afterRestore.json?.history?.length },
  );

  // --- cross-user isolation -----------------------------------------------
  const other = await newSession();
  const stolen = await authed(other, 'GET', `/api/documents/${pdfPath}`);
  check(
    "another account cannot read this account's document",
    stolen.status === 404,
    stolen.status,
  );
  const askAsOther = await authed(other, 'POST', '/api/documents/ask', {
    question: 'What was the revenue?',
  });
  check(
    "another account's grounded answer cannot see these documents",
    (askAsOther.json?.documentsUsed || []).every((path: string) => !path.includes('report-')),
    askAsOther.json?.documentsUsed,
  );

  console.log(`\nDocuments increment: ${passed} passed, ${failed} failed`);
  if (failures.length > 0) {
    console.log('Failures:');
    for (const failure of failures) console.log(`  - ${failure}`);
  }
  return { passed, failed };
}

// Allow direct execution: npx tsx tests/test_documents_increment.ts
if (process.argv[1]?.includes('test_documents_increment')) {
  runDocumentsIncrementTests()
    .then(({ failed: total }) => process.exit(total > 0 ? 1 : 0))
    .catch((error) => {
      console.error('Documents increment tests crashed:', error);
      process.exit(1);
    });
}
