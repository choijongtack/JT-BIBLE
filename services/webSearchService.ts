import { supabase, supabaseUrl } from './supabaseClient';

export interface WebSearchItem {
  title: string;
  url: string;
  snippet: string;
}

export const searchInterpretationWeb = async (
  query: string,
  numResults = 5
): Promise<WebSearchItem[]> => {
  const q = query.trim();
  if (!q) return [];

  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) return [];

    const response = await fetch(`${supabaseUrl}/functions/v1/web-search-proxy`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${session.access_token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ query: q, numResults }),
    });

    if (!response.ok) {
      console.warn('web-search-proxy invoke failed:', response.status, response.statusText);
      return [];
    }

    const data = await response.json();
    const items = Array.isArray(data?.results) ? data.results : [];
    return items
      .map((i: unknown) => {
        const item = i as Partial<WebSearchItem>;
        return {
          title: String(item.title || ''),
          url: String(item.url || ''),
          snippet: String(item.snippet || ''),
        };
      })
      .filter((i: WebSearchItem) => i.title || i.url || i.snippet);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn('web-search-proxy invoke failed:', message);
    return [];
  }
};

export const buildWebSourcesBlock = (sources: WebSearchItem[]): string => {
  if (!sources.length) return '';
  return sources
    .map((s, idx) => `(${idx + 1}) ${s.title}\nURL: ${s.url}\n요약: ${s.snippet}`)
    .join('\n\n');
};
