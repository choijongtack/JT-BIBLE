import { supabase } from './supabaseClient';
import type { AiModel } from '../types';
import { translateTextWithGemini } from './geminiService';
import { translateTextWithChatGpt } from './chatgptService';

export interface CalvinChunk {
  id: string;
  page_from: number;
  page_to: number;
  content: string;
  rank: number;
}

const HANGUL_REGEX = /[가-힣]/;

export const translateKoreanQueryToEnglish = async (
  queryText: string,
  aiModel: AiModel = 'gemini'
): Promise<string> => {
  if (!HANGUL_REGEX.test(queryText)) return queryText;

  const prompt = [
    'Translate the Korean query into concise theological English keywords for document retrieval.',
    'Output only one line of English text, no quotes, no markdown.',
    `Korean query: ${queryText}`,
  ].join('\n');

  try {
    let translated = '';
    switch (aiModel) {
      case 'chatgpt':
        translated = await translateTextWithChatGpt(prompt);
        break;
      case 'gemini':
      default:
        translated = await translateTextWithGemini(prompt);
        break;
    }
    if (!translated) return queryText;
    return translated.trim();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn('Korean->English translation failed:', message);
    return queryText;
  }
};

export const searchCalvinChunks = async (
  queryText: string,
  matchCount = 3,
  aiModel: AiModel = 'gemini'
): Promise<CalvinChunk[]> => {
  const q = queryText.trim();
  if (!q) return [];
  const translatedQuery = await translateKoreanQueryToEnglish(q, aiModel);

  const { data, error } = await supabase.rpc('search_calvin_chunks', {
    query_text: translatedQuery,
    match_count: matchCount,
  });

  if (error) {
    console.warn('search_calvin_chunks failed:', error.message);
    return [];
  }

  return (data || []) as CalvinChunk[];
};

export const searchCalvinChunksWithTranslation = async (
  queryText: string,
  matchCount = 5,
  aiModel: AiModel = 'gemini'
): Promise<{ translatedQuery: string; chunks: CalvinChunk[] }> => {
  const q = queryText.trim();
  if (!q) return { translatedQuery: '', chunks: [] };

  const translatedQuery = await translateKoreanQueryToEnglish(q, aiModel);
  const { data, error } = await supabase.rpc('search_calvin_chunks', {
    query_text: translatedQuery,
    match_count: matchCount,
  });

  if (error) {
    console.warn('search_calvin_chunks failed:', error.message);
    return { translatedQuery, chunks: [] };
  }

  return { translatedQuery, chunks: (data || []) as CalvinChunk[] };
};

export const buildCalvinContextBlock = (chunks: CalvinChunk[]): string => {
  if (!chunks.length) return '';
  const lines = chunks.map((c, idx) => {
    const pageRef = c.page_from === c.page_to ? `p.${c.page_from}` : `p.${c.page_from}-${c.page_to}`;
    return `[${idx + 1}] (${pageRef}) ${c.content}`;
  });

  return [
    '[기독교 강요 검색 근거]',
    ...lines,
    '',
    '[응답 규칙]',
    '- 위 근거를 우선 사용하세요.',
    '- 신학적 주장 문장에는 검색된 PDF 페이지의 [기독교강요 p.xxx]를 붙이세요. Inst 권·장·절 인용은 사용하지 마세요.',
  ].join('\n');
};
