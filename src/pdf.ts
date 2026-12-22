import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { frontendAssetUrl } from './api';

GlobalWorkerOptions.workerSrc = workerUrl;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_PAGES = 100;
const MAX_TEXT_CHARACTERS = 250_000;
export interface ExtractedPdf { name: string; pages: { pageNumber: number; text: string }[] }

/** Parse locally so the hosted API never needs Node-only PDF/native canvas modules. */
export async function extractPdfText(file: File): Promise<ExtractedPdf> {
  if (!file.name.toLowerCase().endsWith('.pdf')) throw new Error('PDF 파일을 선택해 주세요.');
  if (!file.size) throw new Error('빈 파일은 올릴 수 없습니다.');
  if (file.size > MAX_FILE_BYTES) throw new Error('파일은 20MB 이하로 올려 주세요.');
  const data = new Uint8Array(await file.arrayBuffer());
  if (!new TextDecoder('latin1').decode(data.subarray(0, 1024)).includes('%PDF-')) throw new Error('PDF 파일 형식이 올바르지 않습니다.');
  const task = getDocument({
    data,
    isEvalSupported: false,
    enableXfa: false,
    disableFontFace: true,
    useSystemFonts: false,
    cMapUrl: frontendAssetUrl('pdfjs/cmaps/'),
    cMapPacked: true,
    standardFontDataUrl: frontendAssetUrl('pdfjs/standard_fonts/'),
    verbosity: 0,
  });
  let document: PDFDocumentProxy | undefined;
  try {
    document = await task.promise;
    if (document.numPages > MAX_PAGES) throw new Error('PDF는 100페이지 이내로 나누어 올려 주세요.');
    const pages: ExtractedPdf['pages'] = [];
    let characters = 0;
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber++) {
      const page = await document.getPage(pageNumber);
      try {
        const content = await page.getTextContent();
        const text = content.items.flatMap(item => 'str' in item ? [item.str, item.hasEOL ? '\n' : ' '] : []).join('').trim();
        characters += text.length;
        if (characters > MAX_TEXT_CHARACTERS) throw new Error('문서 텍스트가 너무 깁니다. 25만 자 이내로 나누어 올려 주세요.');
        pages.push({ pageNumber, text });
      } finally { page.cleanup(); }
    }
    if (!pages.some(page => page.text.trim())) throw new Error('추출할 수 있는 텍스트가 없습니다. 스캔 PDF라면 OCR 처리 후 올리거나 TXT로 저장해 주세요.');
    return { name: file.name, pages };
  } catch (problem) {
    if (problem instanceof Error && /100페이지|25만 자|스캔 PDF/.test(problem.message)) throw problem;
    throw new Error('PDF 텍스트를 읽을 수 없습니다. 암호를 해제하거나 텍스트 PDF/TXT로 다시 저장해 주세요.', { cause: problem });
  } finally {
    if (document) await document.destroy(); else await task.destroy();
  }
}
