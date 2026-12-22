import type { InterviewDocument } from '../shared/types';
import { MAX_PAGES, parseDocumentCore, type PdfPageText } from './document-core';

// The Node-only PDF engine is isolated from the Workers-compatible parser core.
export * from './document-core';
async function extractPdf(buffer: Buffer): Promise<PdfPageText[]> {
  const { PDFParse } = await import('pdf-parse');
  const parser = new PDFParse({ data: new Uint8Array(buffer), isEvalSupported: false, verbosity: 0 });
  try {
    const info = await parser.getInfo();
    if (info.total > MAX_PAGES) throw new Error('PDF는 100페이지 이내로 나누어 올려 주세요.');
    const result = await parser.getText();
    return result.pages.map(page => ({ text: page.text, pageNumber: page.num }));
  } catch (error) {
    if (error instanceof Error && error.message.includes('100페이지')) throw error;
    throw new Error('PDF 텍스트를 읽을 수 없습니다. 암호를 해제하거나 텍스트 PDF/TXT로 다시 저장해 주세요.', { cause: error });
  } finally {
    await parser.destroy();
  }
}
export async function parseDocument(buffer: Buffer, name: string): Promise<InterviewDocument> {
  return parseDocumentCore(buffer, name, extractPdf);
}
