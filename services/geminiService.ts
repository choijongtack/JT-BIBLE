import type { ChatMessage } from '../types';
import { supabase, supabaseUrl } from './supabaseClient';
import { buildSystemInstruction } from './instructionTemplate';
import { BIBLE_METADATA } from './bibleData';

const PROXY_URL = `${supabaseUrl}/functions/v1/gemini-proxy`;
const PREFERRED_GEMINI_MODEL_KEY = 'jt-bible-gemini-model';

export const GEMINI_ALLOWED_MODELS = [
    { value: 'gemini-3.7-flash', label: 'Gemini 3.7 Flash' },
    { value: 'gemini-3.6-flash', label: 'Gemini 3.6 Flash' },
    { value: 'gemini-3.5-flash', label: 'Gemini 3.5 Flash' },
    { value: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite' },
    { value: 'gemini-3.1-flash-lite', label: 'Gemini 3.1 Flash-Lite' },
    { value: 'gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro Preview' },
    { value: 'gemini-3-flash-preview', label: 'Gemini 3 Flash Preview' },
    { value: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro' },
    { value: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash' },
    { value: 'gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash-Lite' },
] as const;

const DEFAULT_GEMINI_MODEL = (import.meta.env.VITE_GEMINI_MODEL as string | undefined)?.trim() || 'gemini-3.7-flash';
const GEMINI_FALLBACK_MODELS = GEMINI_ALLOWED_MODELS.map(model => model.value);

type GeminiModel = typeof GEMINI_ALLOWED_MODELS[number]['value'];

let sessionWorkingGeminiModel: GeminiModel | null = null;

const isAllowedGeminiModel = (model: string): model is GeminiModel =>
    GEMINI_ALLOWED_MODELS.some(option => option.value === model);

export const setPreferredGeminiModel = (model: string) => {
    const nextModel = model?.trim();
    if (!nextModel || !isAllowedGeminiModel(nextModel)) return;
    sessionWorkingGeminiModel = null;
    if (typeof window !== 'undefined') {
        window.localStorage.setItem(PREFERRED_GEMINI_MODEL_KEY, nextModel);
    }
};

export const getGeminiModel = (): GeminiModel => {
    if (typeof window !== 'undefined') {
        const stored = window.localStorage.getItem(PREFERRED_GEMINI_MODEL_KEY);
        const normalizedStored = stored?.trim();
        if (normalizedStored && isAllowedGeminiModel(normalizedStored)) {
            return normalizedStored;
        }
    }
    if (DEFAULT_GEMINI_MODEL && isAllowedGeminiModel(DEFAULT_GEMINI_MODEL)) {
        return DEFAULT_GEMINI_MODEL;
    }
    return 'gemini-3.7-flash';
};

export const getGeminiModelDisplayName = (model = getGeminiModel()) =>
    GEMINI_ALLOWED_MODELS.find(option => option.value === model)?.label || model;

const getModelCandidateList = (preferred: string) => {
    const pref = preferred?.trim();
    const candidates = [sessionWorkingGeminiModel, pref, ...GEMINI_FALLBACK_MODELS];
    return Array.from(new Set(candidates.filter((item): item is GeminiModel => Boolean(item) && isAllowedGeminiModel(item))));
};

const getAuthHeaders = async (): Promise<HeadersInit> => {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) throw new Error('User not authenticated.');
    return {
        'Authorization': `Bearer ${session.access_token}`,
        'Content-Type': 'application/json',
    };
};

/**
 * Calls the Supabase Edge Function which securely proxies the request to the Gemini API.
 * @param payload The request body to be sent to the Gemini API.
 * @returns The text content from the Gemini API response.
 */
const callGeminiProxy = async (payload: object): Promise<string> => {
    let lastError: Error | null = null;
    for (const model of getModelCandidateList(getGeminiModel())) {
        let response: Response;
        try {
            const headers = await getAuthHeaders();
            response = await fetch(`${PROXY_URL}/gemini-completion`, {
                method: 'POST',
                headers,
                body: JSON.stringify({ payload, model }),
            });
        } catch (e) {
            if (e instanceof TypeError && e.message.includes('Failed to fetch')) {
                throw new Error('네트워크 오류: Gemini 서비스에 연결할 수 없습니다. 인터넷 연결 상태를 확인하거나, 잠시 후 다시 시도해 주세요.');
            }
            throw e;
        }

        let data: any = null;
        try {
            data = await response.json();
        } catch {
            const errorText = await response.text();
            throw new Error(`Gemini 프록시 오류: ${response.status} ${response.statusText}. 세부 정보: ${errorText.substring(0, 200)}`);
        }

        if (!response.ok || data?.error) {
            const originalMessage = typeof data?.error === 'string'
                ? data.error
                : data?.error?.message || 'Gemini 프록시에서 응답을 가져오는 데 실패했습니다.';
            const lowerMessage = originalMessage.toLowerCase();
            const modelFailure = lowerMessage.includes('model') && (
                lowerMessage.includes('not found') ||
                lowerMessage.includes('does not exist') ||
                lowerMessage.includes('unavailable') ||
                lowerMessage.includes('invalid') ||
                lowerMessage.includes('deprecated')
            );
            if (modelFailure) {
                lastError = new Error(`Gemini API 오류: ${originalMessage}`);
                console.warn(`Gemini 모델 '${model}'에서 실패했습니다. 다음 후보 모델을 시도합니다.`, originalMessage);
                continue;
            }
            if (response.status === 401 || response.status === 403) {
                throw new Error('Gemini 인증 또는 접근 권한 오류입니다. 로그인과 저장된 Gemini API 키를 확인해 주세요.');
            }
            if (response.status === 429) {
                throw new Error('Gemini 요청 한도를 초과했습니다. 잠시 후 다시 시도해 주세요.');
            }
            if (response.status >= 500) {
                throw new Error('Gemini 서버가 일시적으로 응답하지 않습니다. 잠시 후 다시 시도해 주세요.');
            }
            console.error("Gemini API Error:", data?.error ?? originalMessage);
            throw new Error(originalMessage);
        }

        if (!data?.candidates || !data.candidates[0]?.content?.parts?.[0]?.text) {
            console.error("Invalid response structure from Gemini API:", data);
            if (data?.promptFeedback?.blockReason) {
                 throw new Error(`요청이 Gemini의 안전 설정에 의해 차단되었습니다. 이유: ${data.promptFeedback.blockReason}`);
            }
            throw new Error('Gemini API로부터 유효한 텍스트 응답을 받지 못했습니다.');
        }

        sessionWorkingGeminiModel = model;
        return data.candidates[0].content.parts[0].text;
    }

    throw lastError || new Error('Gemini 모델 요청에 실패했습니다. 모델 설정을 확인해주세요.');
};

export const saveGeminiApiKey = async (apiKey: string): Promise<void> => {
    if (!apiKey || typeof apiKey !== 'string') {
        throw new Error('유효한 API 키를 입력해야 합니다.');
    }

    let response: Response;
    try {
        const headers = await getAuthHeaders();
        response = await fetch(`${PROXY_URL}/save-gemini-key`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ apiKey: apiKey.trim() }),
        });
    } catch (e) {
        if (e instanceof TypeError && e.message.includes('Failed to fetch')) {
            throw new Error('네트워크 오류: API 키 저장 서버에 연결할 수 없습니다. 인터넷 연결 상태를 확인하거나, 잠시 후 다시 시도해 주세요.');
        }
        throw e;
    }

    if (!response.ok) {
        let errorData;
        try {
            errorData = await response.json();
        } catch {
            const errorText = await response.text();
            throw new Error(`API 키 저장에 실패했습니다. 서버 응답: ${response.status} ${response.statusText}. 세부 정보: ${errorText.substring(0, 100)}`);
        }
        throw new Error(errorData.error?.message || 'API 키를 저장하는 데 실패했습니다.');
    }
};

export const deleteGeminiApiKey = async (): Promise<void> => {
    let response: Response;
    try {
        const headers = await getAuthHeaders();
        response = await fetch(`${PROXY_URL}/delete-gemini-key`, { method: 'POST', headers });
    } catch (e) {
        if (e instanceof TypeError && e.message.includes('Failed to fetch')) {
            throw new Error('네트워크 오류: API 키 삭제 서버에 연결할 수 없습니다. 인터넷 연결 상태를 확인하거나, 잠시 후 다시 시도해 주세요.');
        }
        throw e;
    }

    if (!response.ok) {
        let errorData: { error?: { message?: string } } | null = null;
        try {
            errorData = await response.json();
        } catch {
            const errorText = await response.text();
            throw new Error(`Gemini API 키 삭제에 실패했습니다. 서버 응답: ${response.status} ${response.statusText}. 세부 정보: ${errorText.substring(0, 100)}`);
        }
        throw new Error(errorData?.error?.message || 'Gemini API 키 삭제에 실패했습니다.');
    }
};

export const translateTextWithGemini = async (prompt: string): Promise<string> => {
    const text = await callGeminiProxy({
        contents: [{ parts: [{ text: prompt }] }],
    });
    return text.trim();
};

const toGeminiHistory = (history: ChatMessage[]) => {
    // FIX: Filter out system messages. The Gemini API expects system instructions
    // to be passed in a separate `systemInstruction` parameter, not within the message history.
    return history.filter(msg => msg.role !== 'system').map(msg => ({
        // The REST API uses 'model' for the assistant's role.
        role: msg.role === 'model' ? 'model' : 'user',
        parts: [{ text: msg.content }]
    }));
};


export const getStudyTopicForBook = async (book: string): Promise<string> => {
    try {
        const prompt = `당신은 전문 신학자이고 법률학자이며 로스쿨 교수입니다. 저는 '${book}'을(를) 공부하기 시작하려고 합니다. 이 책의 시작 부분(1장 1절부터)을 분석하여, 첫 학습 세션에 적합한, 내용상 자연스럽게 구분되는 첫 번째 단락(pericope)을 추천해주세요. 응답은 오직 '성경책 이름 장:절-절' 형식으로만 제공해주세요. 예를 들어, '에베소서'를 선택했다면 '에베소서 1:1-2' 또는 '에베소서 1:1-14'와 같이 제안할 수 있습니다. 다른 어떤 설명이나 텍스트도 추가하지 마세요.`;

        const payload = {
            contents: [{ parts: [{ text: prompt }] }]
        };
        const topic = await callGeminiProxy(payload);

        if (!topic || !topic.includes(':')) {
            throw new Error('AI가 유효한 주제를 반환하지 않았습니다.');
        }
        return topic.trim();
    } catch (error) {
        console.error(`Error getting study topic for ${book}:`, error);
        const errorMessage = error instanceof Error ? error.message : "알 수 없는 오류가 발생했습니다.";
        throw new Error(`학습 주제를 가져오지 못했습니다: ${errorMessage}`);
    }
};

export const getNextStudyTopic = async (currentTopic: string, bookName: string): Promise<string> => {
    try {
        const bookMeta = BIBLE_METADATA[bookName];
        let prompt = `현재 학습 주제는 '${currentTopic}'입니다. 이 구절 바로 다음에 이어지는, 내용상 자연스럽게 구분되는 다음 단락(pericope)을 추천해주세요.`;

        if (bookMeta) {
            prompt += ` 참고로, '${bookName}'은 총 ${bookMeta.chapters}장으로 되어 있으며, 마지막 장은 ${bookMeta.versesInLastChapter}절까지 있습니다. 이 정보를 바탕으로 추천해주세요.`;
        }
        
        prompt += ` 응답은 오직 '성경책 이름 장:절-절' 형식으로만 제공해주세요. 다른 어떤 설명이나 텍스트도 추가하지 마세요.`;

        const payload = {
            contents: [{ parts: [{ text: prompt }] }]
        };
        const topic = await callGeminiProxy(payload);

        if (!topic || !topic.includes(':')) {
            throw new Error('AI가 유효한 다음 주제를 반환하지 않았습니다.');
        }
        return topic.trim();
    } catch (error) {
        console.error(`Error getting next study topic after ${currentTopic}:`, error);
        const errorMessage = error instanceof Error ? error.message : "알 수 없는 오류가 발생했습니다.";
        throw new Error(`다음 학습 주제를 가져오지 못했습니다: ${errorMessage}`);
    }
};

export const continueLearningConversation = async (
    currentHistory: ChatMessage[],
    message: string,
    topic: string,
    mode: 'general' | 'advanced',
    extraSystemInstruction?: string
): Promise<string> => {
    try {
        const baseSystemInstruction = buildSystemInstruction(topic, mode);
        const systemInstruction = extraSystemInstruction?.trim()
            ? `${baseSystemInstruction}\n\n${extraSystemInstruction.trim()}`
            : baseSystemInstruction;
        const newUserMessage: ChatMessage = { role: 'user', content: message };
        
        const payload = {
            contents: toGeminiHistory([...currentHistory, newUserMessage]),
            systemInstruction: {
                parts: [{ text: systemInstruction }]
            }
        };

        return await callGeminiProxy(payload);
    } catch (error) {
        console.error("Error continuing conversation with Gemini:", error);
        const errorMessage = error instanceof Error ? error.message : "알 수 없는 오류가 발생했습니다.";
        throw new Error(`대화를 이어가지 못했습니다: ${errorMessage}`);
    }
};

export const generatePrayerForTopic = async (topic: string, mode: 'general' | 'advanced'): Promise<string> => {
    try {
        const prompt = `
당신은 깊은 영성을 지닌 목회자이자 신학자입니다.
제시된 성경 주제("${topic}")의 핵심 메시지를 깊이 묵상하여, 사용자가 하나님께 감사하고 자신의 삶을 다짐하며 나아갈 수 있는 3~4 문장의 짧고 진실된 기도문을 작성해주세요.
학습 모드가 '${mode === 'advanced' ? '심화 학습' : '일반 학습'}'이었음을 고려하여 기도문의 톤을 조절해주세요:
- 심화 학습: 본문의 논리적 구조와 신학적 원리가 드러나는 지적인 성찰이 담긴 기도문.
- 일반 학습: 본문의 교훈을 실제 삶에 적용하고 감사하는 내용의 따뜻하고 실천적인 기도문.
다른 어떤 설명이나 인사말 없이, 오직 기도문 텍스트만을 반환해야 합니다.
`.trim();

        const payload = {
            contents: [{ parts: [{ text: prompt }] }]
        };
        const prayer = await callGeminiProxy(payload);

        if (!prayer) {
            throw new Error('AI가 유효한 기도문을 반환하지 않았습니다.');
        }
        return prayer.trim();
    } catch (error) {
        console.error(`Error generating prayer for ${topic}:`, error);
        const errorMessage = error instanceof Error ? error.message : "알 수 없는 오류가 발생했습니다.";
        throw new Error(`기도문을 생성하지 못했습니다: ${errorMessage}`);
    }
};

export const getCalvinInterpretationFromGemini = async (
    koreanQuestion: string,
    englishQuery: string,
    sourceChunks: { page_from: number; page_to: number; content: string }[],
    webSourcesText: string = '',
    extraInstruction: string = ''
): Promise<string> => {
    const allowedPages = sourceChunks
        .map((c) => (c.page_from === c.page_to ? `p.${c.page_from}` : `p.${c.page_from}-${c.page_to}`))
        .join(', ');

    const sourceBlock = sourceChunks
        .map((c, idx) => {
            const p = c.page_from === c.page_to ? `p.${c.page_from}` : `p.${c.page_from}-${c.page_to}`;
            return `[${idx + 1}] [기독교강요 ${p}]\n${c.content}`;
        })
        .join('\n\n');

    const prompt = [
        'You are a theology assistant.',
        'Use the provided Calvin Institutes excerpts as primary source and respond in Korean.',
        'Output exactly two sections with these headings:',
        '원본 내용:',
        '해석 내용:',
        '',
        '[Citation Rules - Mandatory]',
        '- In both "원본 내용:" and "해석 내용:", whenever summarizing/citing excerpts or making theological claims, include at least one citation tag in the exact format [기독교강요 p.숫자] or [기독교강요 p.시작-끝].',
        `- Only cite PDF pages from the provided excerpts (${allowedPages || 'none'}). Never guess or invent other page numbers.`,
        '- Never use book/chapter/section citations such as [Inst.3.11.1].',
        '',
        `한국어 질문: ${koreanQuestion}`,
        `영어 검색 질의: ${englishQuery}`,
        '',
        '[Calvin source excerpts]',
        sourceBlock || '(no local source excerpts found)',
        '',
        '[Web interpretation sources]',
        webSourcesText || '(no web interpretation sources)',
        extraInstruction.trim() ? `\n[Additional Instruction]\n${extraInstruction.trim()}` : '',
    ].filter(Boolean).join('\n');

    const payload = {
        contents: [{ parts: [{ text: prompt }] }]
    };
    const content = await callGeminiProxy(payload);
    if (!content?.trim()) {
        throw new Error('Gemini interpretation response was empty.');
    }
    return content.trim();
};
