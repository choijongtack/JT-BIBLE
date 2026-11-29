// FIX: Added Deno type declaration to resolve "Cannot find name 'Deno'".
declare var Deno: {
  env: {
    get(key: string): string | undefined;
  };
};

import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { encodeBase64 as base64Encode, decodeBase64 as base64Decode } from "https://deno.land/std@0.224.0/encoding/base64.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const DEFAULT_GEMINI_MODEL = "gemini-3.7-flash";
const GEMINI_ALLOWED_MODELS = new Set([
  "gemini-3.7-flash",
  "gemini-3.6-flash",
  "gemini-3.5-flash",
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
  "gemini-3.1-pro-preview",
  "gemini-3-flash-preview",
  "gemini-2.5-pro",
  "gemini-2.5-flash",
  "gemini-2.5-flash-lite",
]);

const ENC_SECRET = Deno.env.get("ENCRYPTION_SECRET");
if (!ENC_SECRET) {
  console.error("ENCRYPTION_SECRET 환경 변수가 설정되지 않았습니다.");
  throw new Error("서버 설정 오류: ENCRYPTION_SECRET이 누락되었습니다.");
}

async function getKey(secret: string): Promise<CryptoKey> {
  const enc = new TextEncoder();
  const keyData = enc.encode(secret.trim());
  const hash = await crypto.subtle.digest("SHA-256", keyData);
  return await crypto.subtle.importKey(
    "raw",
    hash,
    { name: "AES-GCM" },
    false,
    ["encrypt", "decrypt"]
  );
}

const cryptoKeyPromise = getKey(ENC_SECRET);

async function encrypt(text: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await cryptoKeyPromise;
  const enc = new TextEncoder();
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    enc.encode(text)
  );

  const buff = new Uint8Array(ciphertext);
  const result = new Uint8Array(iv.length + buff.length);
  result.set(iv, 0);
  result.set(buff, iv.length);

  return base64Encode(result);
}

async function decrypt(base64: string): Promise<string> {
  try {
    const raw = base64Decode(base64);
    const iv = raw.slice(0, 12);
    const data = raw.slice(12);
    const key = await cryptoKeyPromise;
    const decrypted = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, data);
    return new TextDecoder().decode(decrypted);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error("복호화 실패:", message);
    if ((e instanceof Error && e.name === 'DOMException') || message.includes('decryption failed')) {
      throw new Error("API 키 복호화에 실패했습니다. 데이터가 손상되었거나 암호화 키(ENCRYPTION_SECRET)가 변경되었을 수 있습니다.");
    }
    throw new Error(`API 키 복호화에 실패했습니다. (${message})`);
  }
}

const getGeminiApiUrl = (model: string) =>
  `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

const validateGeminiApiKey = async (apiKey: string): Promise<void> => {
  const response = await fetch(
    "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1",
    {
      method: "GET",
      headers: { "x-goog-api-key": apiKey },
    }
  );

  if (!response.ok) {
    let errorDetail = "";
    try {
      const errorBody = await response.json();
      errorDetail = errorBody?.error?.message || "";
    } catch {
      try {
        errorDetail = await response.text();
      } catch {
        errorDetail = "";
      }
    }
    const suffix = errorDetail ? ` (${errorDetail})` : "";
    throw new Error(`제공된 Gemini API 키가 유효하지 않습니다. Google AI Studio에서 키를 확인해 주세요.${suffix}`);
  }
};

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY');

    if (!supabaseUrl || !supabaseAnonKey) {
      throw new Error('Internal server configuration error');
    }

    const supabaseClient = createClient(
      supabaseUrl,
      supabaseAnonKey,
      { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } }
    );
    const { data: { user } } = await supabaseClient.auth.getUser();
    if (!user) {
      return new Response(JSON.stringify({ error: { message: 'User not authenticated.' } }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const url = new URL(req.url);

    if (url.pathname.endsWith("/save-gemini-key")) {
      const { apiKey } = await req.json();
      if (!apiKey || typeof apiKey !== 'string' || apiKey.trim() === '') {
        throw new Error("유효한 Gemini API 키를 입력해야 합니다.");
      }

      const trimmedApiKey = apiKey.trim();
      await validateGeminiApiKey(trimmedApiKey);

      const encryptedKey = await encrypt(trimmedApiKey);
      const { data, error } = await supabaseClient
        .from("profiles")
        .update({ gemini_api_key: encryptedKey, updated_at: new Date().toISOString() })
        .eq("id", user.id)
        .select("id")
        .single();

      if (error) throw error;
      if (!data) throw new Error("사용자 프로필을 찾을 수 없습니다.");

      return new Response(JSON.stringify({ message: "Gemini API 키가 성공적으로 저장되었습니다." }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 200,
      });
    }

    if (url.pathname.endsWith("/delete-gemini-key")) {
      if (req.method !== "POST") {
        throw new Error("API 키 삭제는 POST 요청만 허용됩니다.");
      }
      const { data, error } = await supabaseClient
        .from("profiles")
        .update({ gemini_api_key: null, updated_at: new Date().toISOString() })
        .eq("id", user.id)
        .select("id")
        .single();

      if (error) throw error;
      if (!data) throw new Error("사용자 프로필을 찾을 수 없습니다.");

      return new Response(JSON.stringify({ message: "Gemini API 키가 삭제되었습니다." }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 200,
      });
    }

    if (
      url.pathname.endsWith("/gemini-completion") ||
      url.pathname.endsWith("/gemini-proxy") ||
      url.pathname === "/"
    ) {
      const { payload, model } = await req.json();

      if (!payload || !payload.contents) {
        throw new Error("Request body must contain a 'payload' property with a valid Gemini 'contents' object.");
      }

      const { data: userProfile, error: profileError } = await supabaseClient
        .from("profiles")
        .select("gemini_api_key")
        .eq("id", user.id)
        .single();

      if (profileError || !userProfile?.gemini_api_key) {
        throw new Error("Gemini API 키를 찾을 수 없습니다. 먼저 키를 저장해주세요.");
      }

      const decryptedKey = await decrypt(userProfile.gemini_api_key);
      const requestedModel = typeof model === 'string' ? model.trim() : DEFAULT_GEMINI_MODEL;
      const geminiModel = GEMINI_ALLOWED_MODELS.has(requestedModel) ? requestedModel : DEFAULT_GEMINI_MODEL;

      const response = await fetch(getGeminiApiUrl(geminiModel), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": decryptedKey,
        },
        body: JSON.stringify(payload),
      });

      const rawText = await response.text();
      let data: unknown;
      try {
        data = JSON.parse(rawText);
      } catch {
        return new Response(
          JSON.stringify({
            error: {
              message: rawText.trim() || `Gemini API request failed with status ${response.status}`,
            },
          }),
          {
            headers: { ...corsHeaders, "Content-Type": "application/json" },
            status: response.status,
          }
        );
      }

      return new Response(JSON.stringify(data), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
        status: response.status,
      });
    }

    return new Response(JSON.stringify({ error: { message: "유효하지 않은 엔드포인트입니다." } }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
      status: 404,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return new Response(JSON.stringify({ error: { message } }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
      status: 400,
    });
  }
});
