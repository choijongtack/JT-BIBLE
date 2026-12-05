export interface CitationSource { page_from: number; page_to: number }

/** Accept only PDF page citations backed by the retrieved sources. */
export const hasSupportedCalvinCitations = (text: string, sources: CitationSource[]): boolean => {
  if (/\[Inst\.\d+\.\d+\.\d+\]/i.test(text)) return false;
  const tags = [...text.matchAll(/\[기독교\s*강요\s*p\.\s*(\d+)(?:\s*[-–]\s*(\d+))?\]/g)];
  return tags.length > 0 && tags.every(tag => {
    const from = Number(tag[1]);
    const to = Number(tag[2] || tag[1]);
    if (from < 1 || to < from || to - from > 100) return false;
    for (let page = from; page <= to; page++) {
      if (!sources.some(source => source.page_from <= page && source.page_to >= page)) return false;
    }
    return true;
  });
};
