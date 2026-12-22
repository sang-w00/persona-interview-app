import { randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import { unzipSync } from 'fflate';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import type { CandidateProfile, InterviewDocument, Segment, Source } from '../shared/types';

export const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_EXPANDED_BYTES = 30 * 1024 * 1024;
const MAX_XML_BYTES = 6 * 1024 * 1024;
export const MAX_TEXT_CHARACTERS = 250_000;
export const MAX_PAGES = 100;
const CHUNK_CHARACTERS = 700;
const decoder = new TextDecoder('utf-8', { fatal: true });

function safeName(name: string): string {
  // eslint-disable-next-line no-control-regex -- Deliberately remove control bytes from untrusted filenames.
  const cleaned = name.replace(/\\/g, '/').split('/').at(-1)?.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!cleaned || cleaned.length > 180) throw new Error('파일 이름은 1~180자로 입력해 주세요.');
  return cleaned;
}

function clean(text: string): string {
  return text.replace(/\r\n?/g, '\n').replaceAll('\0', '').replace(/[ \t]+/g, ' ').replace(/\n[ \t]+/g, '\n').trim();
}

function segmentsFrom(parts: { text: string; location: string }[]): Segment[] {
  const segments: Segment[] = [];
  let characters = 0;
  for (const part of parts) {
    const text = clean(part.text);
    characters += text.length;
    if (characters > MAX_TEXT_CHARACTERS) throw new Error('문서 텍스트가 너무 깁니다. 25만 자 이내로 나누어 올려 주세요.');
    for (let start = 0; start < text.length; start += CHUNK_CHARACTERS) {
      const excerpt = text.slice(start, start + CHUNK_CHARACTERS).trim();
      if (excerpt) segments.push({ id: randomUUID(), text: excerpt, location: start ? `${part.location} · 이어지는 내용 ${Math.floor(start / CHUNK_CHARACTERS) + 1}` : part.location });
    }
  }
  if (!segments.length) throw new Error('추출할 수 있는 텍스트가 없습니다. 스캔 PDF라면 OCR 처리 후 올리거나 TXT로 저장해 주세요.');
  return segments;
}

// Read the ZIP directory before inflation. No archive paths are ever written to disk.
function checkArchive(buffer: Buffer): { names: Set<string>; data: Buffer } {
  let end = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65_557); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50 && i + 22 + buffer.readUInt16LE(i + 20) === buffer.length) { end = i; break; }
  }
  if (end < 0) throw new Error('올바른 Office 문서 압축 형식이 아닙니다.');
  const count = buffer.readUInt16LE(end + 10);
  const directorySize = buffer.readUInt32LE(end + 12);
  let cursor = buffer.readUInt32LE(end + 16);
  const directoryEnd = cursor + directorySize;
  if (buffer.readUInt16LE(end + 4) !== 0 || buffer.readUInt16LE(end + 6) !== 0 || buffer.readUInt16LE(end + 8) !== count || count > 2048 || count === 0xffff || cursor === 0xffffffff || directoryEnd > end || (end >= 20 && buffer.readUInt32LE(end - 20) === 0x07064b50)) {
    throw new Error('분할 압축, ZIP64 또는 항목이 너무 많은 문서는 지원하지 않습니다.');
  }
  const names = new Set<string>();
  let expanded = 0;
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > end || buffer.readUInt32LE(cursor) !== 0x02014b50) throw new Error('문서 압축 디렉터리가 손상되었습니다.');
    const flags = buffer.readUInt16LE(cursor + 8);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const size = buffer.readUInt32LE(cursor + 24);
    const nameSize = buffer.readUInt16LE(cursor + 28);
    const extraSize = buffer.readUInt16LE(cursor + 30);
    const commentSize = buffer.readUInt16LE(cursor + 32);
    const offset = buffer.readUInt32LE(cursor + 42);
    if (cursor + 46 + nameSize + extraSize + commentSize > end || offset + 30 > buffer.length) throw new Error('문서 압축 항목이 손상되었습니다.');
    const name = buffer.subarray(cursor + 46, cursor + 46 + nameSize).toString('utf8');
    expanded += size;
    if (flags & 1) throw new Error('암호화된 Office 문서는 지원하지 않습니다.');
    if (size === 0xffffffff || compressedSize === 0xffffffff || expanded > MAX_EXPANDED_BYTES || (name.endsWith('.xml') && size > MAX_XML_BYTES)) throw new Error('압축 해제 용량이 너무 큽니다. 문서를 작게 나누어 올려 주세요.');
    if (name.startsWith('/') || name.includes('\\') || name.split('/').includes('..') || names.has(name)) throw new Error('안전하지 않거나 중복된 문서 압축 경로입니다.');
    if (buffer.readUInt32LE(offset) !== 0x04034b50 || buffer.readUInt16LE(offset + 6) & 1) throw new Error('문서 압축 헤더가 손상되었습니다.');
    names.add(name);
    cursor += 46 + nameSize + extraSize + commentSize;
  }
  if (cursor !== directoryEnd) throw new Error('문서 압축 디렉터리 크기가 일치하지 않습니다.');
  // fflate locates EOCD by signature without validating its comment length. Strip the
  // validated comment so a forged signature inside it cannot bypass our directory checks.
  return { names, data: buffer.subarray(0, end + 22) };
}

type XmlNode = Record<string, unknown>;
function nodeArray(value: unknown): XmlNode[] {
  return Array.isArray(value) ? value.filter((item): item is XmlNode => typeof item === 'object' && item !== null) : [];
}
function xmlParagraphs(bytes: Uint8Array, paragraphTag: string, textTag: string): string[] {
  const xml = decoder.decode(bytes);
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('외부 엔티티 또는 DTD가 포함된 문서는 지원하지 않습니다.');
  if (XMLValidator.validate(xml) !== true) throw new Error('문서 XML 구조가 손상되었습니다.');
  const parsed: unknown = new XMLParser({ preserveOrder: true, ignoreAttributes: true, parseTagValue: false, processEntities: true, trimValues: false }).parse(xml);
  function text(nodes: XmlNode[]): string {
    let output = '';
    for (const node of nodes) {
      for (const [key, children] of Object.entries(node)) {
        if (key === textTag) output += nodeArray(children).map(child => String(child['#text'] ?? '')).join('');
        else if (key === 'w:tab') output += ' ';
        else if (key === 'w:br' || key === 'a:br') output += '\n';
        else output += text(nodeArray(children));
      }
    }
    return output;
  }
  function paragraphs(nodes: XmlNode[]): string[] {
    const output: string[] = [];
    for (const node of nodes) for (const [key, children] of Object.entries(node)) {
      if (key === paragraphTag) output.push(text(nodeArray(children)));
      else output.push(...paragraphs(nodeArray(children)));
    }
    return output;
  }
  return paragraphs(nodeArray(parsed));
}

export interface PdfPageText { pageNumber: number; text: string }
export type PdfExtractor = (buffer: Buffer) => Promise<PdfPageText[]>;

/** Rebuild a document from browser-extracted PDF text; all limits remain server-enforced. */
export function documentFromPdfPages(name: string, pages: PdfPageText[]): InterviewDocument {
  if (typeof name !== 'string') throw new Error('PDF 파일 이름을 확인해 주세요.');
  const filename = safeName(name);
  if (extname(filename).toLowerCase() !== '.pdf') throw new Error('PDF 파일 이름을 확인해 주세요.');
  if (!Array.isArray(pages) || pages.length === 0 || pages.length > MAX_PAGES) throw new Error('PDF는 1~100페이지 이내로 나누어 올려 주세요.');
  let characters = 0;
  const parts = pages.map((page, index) => {
    if (!page || typeof page.text !== 'string' || !Number.isInteger(page.pageNumber) || page.pageNumber !== index + 1) throw new Error('PDF 페이지 번호와 텍스트 형식을 확인해 주세요.');
    characters += page.text.length;
    if (characters > MAX_TEXT_CHARACTERS) throw new Error('문서 텍스트가 너무 깁니다. 25만 자 이내로 나누어 올려 주세요.');
    // eslint-disable-next-line no-control-regex -- Reject control bytes in client-extracted text.
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(page.text)) throw new Error('PDF 추출 텍스트에 올바르지 않은 제어 문자가 있습니다.');
    return { text: page.text, location: `${page.pageNumber}페이지` };
  });
  const segments = segmentsFrom(parts);
  return { id: randomUUID(), name: filename, type: 'pdf', text: segments.map(segment => segment.text).join('\n\n'), segments, included: true, createdAt: Date.now() };
}

export async function parseDocumentCore(buffer: Buffer, name: string, pdfExtractor?: PdfExtractor): Promise<InterviewDocument> {
  if (!buffer.length) throw new Error('빈 파일은 올릴 수 없습니다.');
  if (buffer.length > MAX_FILE_BYTES) throw new Error('파일은 20MB 이하로 올려 주세요.');
  const filename = safeName(name);
  const extension = extname(filename).toLowerCase();
  let parts: { text: string; location: string }[];
  if (extension === '.txt' || extension === '.md') {
    let text: string;
    try { text = decoder.decode(buffer); } catch { throw new Error('텍스트 파일은 UTF-8로 저장해 주세요.'); }
    // eslint-disable-next-line no-control-regex -- Detect binary control bytes while allowing ordinary text whitespace.
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)) throw new Error('일반 텍스트 파일이 아닙니다. UTF-8 TXT 또는 MD를 올려 주세요.');
    let heading = '';
    parts = text.replace(/^\uFEFF/, '').split(/\n\s*\n/).map((paragraph, index) => {
      const title = paragraph.match(/^#{1,6}\s+(.+)/m)?.[1];
      if (title) heading = title;
      return { text: paragraph, location: `${heading ? `${heading.slice(0, 70)} · ` : ''}${index + 1}문단` };
    });
  } else if (extension === '.pdf') {
    if (!buffer.subarray(0, 1024).includes(Buffer.from('%PDF-'))) throw new Error('PDF 파일 형식이 올바르지 않습니다.');
    if (!pdfExtractor) throw new Error('PDF는 브라우저에서 텍스트를 추출한 뒤 업로드해 주세요.');
    return documentFromPdfPages(filename, await pdfExtractor(buffer));
  } else if (extension === '.docx' || extension === '.pptx') {
    if (buffer.length < 22 || buffer.readUInt32LE(0) !== 0x04034b50) throw new Error('Office 파일 형식이 올바르지 않습니다.');
    const { names, data: archiveData } = checkArchive(buffer);
    if (!names.has('[Content_Types].xml')) throw new Error('Office 문서 정보가 없습니다. DOCX/PPTX로 다시 저장해 주세요.');
    const wanted = extension === '.docx' ? ['word/document.xml'] : [...names].filter(path => /^ppt\/slides\/slide\d+\.xml$/.test(path)).sort((a, b) => Number(a.match(/slide(\d+)/)?.[1]) - Number(b.match(/slide(\d+)/)?.[1]));
    if (!wanted.length || wanted.length > MAX_PAGES || wanted.some(path => !names.has(path))) throw new Error('지원하는 문서 본문이 없거나 100개 슬라이드를 초과했습니다.');
    const selected = new Set(wanted);
    let archive: Record<string, Uint8Array>;
    try { archive = unzipSync(new Uint8Array(archiveData), { filter: entry => selected.has(entry.name) }); } catch { throw new Error('Office 문서 압축을 읽을 수 없습니다.'); }
    if (Object.values(archive).some(value => value.length > MAX_XML_BYTES)) throw new Error('문서 XML 용량이 너무 큽니다.');
    parts = wanted.flatMap(path => {
      const data = archive[path];
      if (!data) throw new Error('문서 본문을 읽을 수 없습니다.');
      const isDocx = extension === '.docx';
      const paragraphs = xmlParagraphs(data, isDocx ? 'w:p' : 'a:p', isDocx ? 'w:t' : 'a:t');
      return paragraphs.map((text, index) => ({ text, location: isDocx ? `${index + 1}문단` : `${path.match(/slide(\d+)/)?.[1]}슬라이드 · ${index + 1}문단` }));
    });
  } else {
    throw new Error('PDF, DOCX, PPTX, TXT, MD 파일을 지원합니다.');
  }
  const segments = segmentsFrom(parts);
  return { id: randomUUID(), name: filename, type: extension.slice(1), text: segments.map(segment => segment.text).join('\n\n'), segments, included: true, createdAt: Date.now() };
}

function tokens(text: string): Set<string> {
  const words = text.toLocaleLowerCase().normalize('NFKC').match(/[\p{L}\p{N}]+/gu) ?? [];
  const result = new Set<string>();
  for (const word of words) {
    if (word.length > 1) result.add(word);
    if (/[가-힣]/.test(word)) for (let i = 0; i < word.length - 1; i++) result.add(word.slice(i, i + 2));
  }
  return result;
}
function source(document: InterviewDocument, segment: Segment): Source {
  return { documentId: document.id, name: document.name, segmentId: segment.id, excerpt: segment.text, location: segment.location };
}

export function retrieve(docs: InterviewDocument[], query: string, limit = 3): Source[] {
  const terms = tokens(query);
  const candidates = docs.filter(document => document.included).flatMap(document => document.segments.map(segment => {
    const content = tokens(`${document.name} ${segment.text}`);
    const matches = [...terms].filter(term => content.has(term)).length;
    return { source: source(document, segment), score: matches / Math.sqrt(Math.max(1, content.size)) };
  }));
  // Stable source order is the deterministic fallback when query terms do not overlap.
  candidates.sort((a, b) => b.score - a.score);
  return candidates.slice(0, Math.min(5, Math.max(0, Math.floor(limit)))).map(item => item.source);
}

export function buildCandidateProfile(docs: InterviewDocument[]): CandidateProfile {
  const included = docs.filter(document => document.included);
  const facts = included.flatMap(document => document.segments.slice(0, 3).map(segment => ({ text: segment.text, source: source(document, segment) }))).slice(0, 12);
  return {
    summary: included.length ? `사용자가 확인한 문서 ${included.length}개에서 발췌한 배경 자료입니다. 아래 내용은 문서의 주장으로, 검증된 자격이나 실적으로 해석하지 않습니다.` : '개인 문서가 없습니다. 면접 답변으로 확인된 내용만 사용합니다.',
    facts,
  };
}
