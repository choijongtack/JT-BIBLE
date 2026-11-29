# JT Bible 구조 가이드 및 개선 검토

검토일: 2026-11-27. 로컬 소스와 SQL 정의를 기준으로 작성했다. 실제 Supabase 데이터 건수, 운영 RLS, 배포된 함수 버전은 이번 검토에서 조회하지 않았다. 아래 테이블 설명은 앱이 기대하는 구조이며 운영 DB 검증을 대신하지 않는다.

## 1. 앱을 이해하는 출발점

JT Bible은 성경 본문으로 단계별 AI 학습을 진행하고, 암송 퀴즈와 학습 이력을 제공하는 웹 앱이다. 기독교 강요 원문 검색과 해석 기능도 포함한다.

React 18·TypeScript로 화면을 만들고 Vite로 실행·빌드한다. Tailwind v4는 Vite 플러그인으로 CSS를 생성한다. Supabase는 로그인, 데이터 저장, AI 호출 중계를 담당한다. Next.js 서버는 없다.

```mermaid
flowchart TD
  U[사용자] --> R[React 화면 / App.tsx]
  R --> H[hooks: 로그인·본문·AI 대화 상태]
  H --> S[services: DB 조회·AI 요청·퀴즈 검증]
  S --> A[Supabase Auth]
  S --> D[Supabase PostgreSQL]
  S --> E[Supabase Edge Functions]
  E --> M[Gemini / OpenAI]
  E --> W[웹 검색 서비스]
```

브라우저는 로그인 토큰과 공개 프로젝트 키로 Supabase에 접근한다. DB 접근 권한은 운영 RLS 정책에 의존한다. 공개 키를 service role 키로 교체해서는 안 된다.

## 2. 주요 파일과 역할

| 위치 | 역할 |
|---|---|
| `index.html`, `index.tsx`, `index.css` | 문서, React 실행, Tailwind 로드 |
| `App.tsx` | 로그인·홈·학습·결과 화면 전환, 학습 시작·복귀·완료·저장 조정 |
| `types.ts`, `constants.tsx` | 세션·퀴즈 자료형, 학습 단계·성경책 등 공통 정의 |
| `components/WelcomeScreen.tsx` | 성경책·구절·모드·모델 선택, API 키 관리 |
| `components/LearningSession.tsx` | 학습 대화, 단계 이동, 본문 패널, 퀴즈 화면 조정 |
| `components/QuizCard.tsx` | 빈칸/서술형 입력과 피드백 표시 |
| `components/CalvinChatModal.tsx` | 기독교 강요 원문 검색 및 모델별 해석 |
| `hooks/useProfileSession.ts` | 인증 상태·프로필·비밀번호 복구 |
| `hooks/useBibleVerse.ts` | 학습 본문 로드 상태 |
| `hooks/useAIConversation.ts` | AI 요청, 응답 해석, 퀴즈 및 인용 검사 |
| `services/bibleService.ts` | `verses` 조회, 장·절 탐색 |
| `services/userDataService.ts` | 인증 요청·프로필·진도·세션 저장 |
| `services/instructionTemplate.ts` | 일반/심화 학습 프롬프트 |
| `services/learningSessionUtils.ts` | 원문 강제, 퀴즈 검사, fallback 문제 생성 |
| `services/*Service.ts` | 모델별 통신과 기독교 강요·웹 검색 연결 |
| `supabase/functions/` | 배포할 Edge Function 소스 |
| `supabase/sql/` | 테이블·검색 RPC·완료 처리 RPC 정의 |
| `scripts/ingest-calvin-pdf.mjs` | PDF 텍스트를 기독교 강요 DB에 적재 |
| `public/` | favicon, PWA manifest, 배포용 서비스 워커 |

## 3. 사용자 흐름

1. Supabase Auth로 로그인하고 `profiles`를 조회한다. 회원가입·비밀번호 재설정·계정 삭제 흐름도 있다.
2. 홈에서 성경책 또는 직접 구절, 학습 모드, AI 제공자를 선택한다. 저장된 세션이 있으면 이어서 학습한다.
3. `verses`에서 책·장·절에 맞는 본문을 가져온다. AI 요청에 본문과 학습 지침을 전달한다.
4. 모델 응답을 해석해 대화와 단계를 갱신한다. 일반 모드는 관찰·해석·적용·요약/표현을 안내한다. 실제 단계 전환과 시험 진입은 모드별 분기를 따른다.
5. 암송/시험에서는 AI 문제의 구조와 원문 일치 여부를 검사하고, 유효한 문제가 없으면 로컬 fallback 생성기를 사용한다.
6. 저장 후 종료하면 재개 가능한 상태를 저장한다. 완료 시에는 완료 RPC가 프로필 진도·완료 구간·세션 상태를 한 트랜잭션에서 처리한다.

## 4. DB 데이터 지도

| 테이블 | 앱에서 사용하는 내용 | 핵심 구분 |
|---|---|---|
| `verses` | `book`, `chapter`, `verse`, `text` | 성경 원문, 책·장·절 기준 조회 |
| `profiles` | 사용자 ID, `progress` JSONB, 암호화한 Gemini/ChatGPT 키 | 사용자 설정 및 기존 진도 구조 |
| `study_sessions` | 주제, 모드, 제공자, 단계, 대화, 본문, 퀴즈, 점수 | 사용자·성경책별 최신 세션 하나 |
| `completed_passages` | 사용자별 책·장·시작절·끝절 | 완료 구간 기록 |
| `calvin_chunks` | 원문 파일명, PDF 페이지, 조각 순번, 본문, 검색 벡터 | 기독교 강요 검색 자료 |

진도는 기존 `profiles.progress`와 별도 테이블을 함께 사용하는 이행 구조다. 별도 테이블 조회 실패 시 기존 JSONB로 되돌아가는 경로가 있다. 완료 저장은 `complete_study_session()` RPC를 사용한다.

`study_sessions`의 고유키는 `(user_id, book)`이다. 같은 책에서 여러 세션을 동시에 보관하는 전체 이력 구조는 아니다. 저장하는 `ai_model`도 제공자 구분이며 실제 모델 ID는 포함하지 않는다.

## 5. AI와 키 관리

브라우저의 모델별 서비스가 로그인 토큰을 포함해 Edge Function을 호출한다. 함수는 사용자를 확인하고 외부 AI에 요청한다.

| 함수 | 역할 |
|---|---|
| `gemini-proxy` | 사용자 키 저장·삭제, 암호화·복호화, Gemini 요청 중계 |
| `chatgpt-proxy` | 사용자 키 저장·삭제, 암호화·복호화, OpenAI 요청 중계 |
| `web-search-proxy` | 인증 후 외부 웹 검색 중계 |
| `delete-user` | 인증한 사용자의 계정 삭제 |

Gemini/ChatGPT 키 암호화에는 서버의 `ENCRYPTION_SECRET`을 사용한다. 이 값을 변경하면 기존 암호문 복호화에 영향이 있으므로 키 회전 절차가 필요하다. 실제 운영 비밀값이나 DB 암호문은 이번에 열람하지 않았다.

모델 선택과 fallback은 서비스 코드에 구현되어 있지만, 모든 HTTP 오류에서 동일하게 동작하는 것은 아니다. 로컬 함수 수정은 운영 배포를 의미하지 않는다.

## 6. 기독교 강요 검색 흐름

영어 PDF `assets/docs/calvin_institutes_en.pdf`를 페이지별로 추출하고 기본 1,400자, 중복 220자 단위로 나누어 `calvin_chunks`에 upsert한다. 페이지 번호는 PDF 물리 페이지다. 책의 인쇄 페이지와 일치한다고 보장할 수 없다.

한국어 질문은 Gemini로 영어 검색어로 변환한다. `search_calvin_chunks()`가 PostgreSQL 영어 전문 검색으로 관련 조각을 반환한다. 임베딩 검색은 구현되어 있지 않다.

일반 학습 대화는 검색 결과 3개를 근거로 전달하며, 별도 기독교 강요 창은 5개를 검색하고 웹 검색 자료도 추가한다. 답변은 AI가 한국어로 작성한다. 따라서 DB 원문, 웹 자료, AI 해석을 구분해서 읽어야 한다.

## 7. 실행과 확인

```powershell
npm.cmd run dev
npm.cmd run typecheck
npm.cmd run build
npm.cmd run preview
```

접속 주소는 실행 터미널의 `Local:` 값을 따른다. `preview`는 빌드 산출물을 확인하는 용도다. 프런트엔드 빌드 성공만으로 Edge Function 부팅, 운영 DB 정책, 실제 AI 요청까지 검증되지는 않는다.

## 8. 개선 검토

### P1: 퀴즈 fallback의 필터 우회

근거: `services/learningSessionUtils.ts`의 `eligibleWords.length === 0` 분기. 명사 후보가 없으면 두 글자 이상·숫자 아님·불용어 아님만 다시 검사한다. 앞에서 제외한 동사·성경체 종결형이 이 경로로 재선택될 수 있다. 앞선 수정으로 동사 차단이 모든 경로에 적용됐다는 설명은 정확하지 않았다.

개선: fallback에서도 같은 품사 기준을 강제하고 후보가 없으면 해당 절을 건너뛰거나 문제를 다시 요청한다. `하심이니라` 등 후보가 전부 부적합한 문장을 회귀 사례로 삼는다.

### P1: 기독교 강요 인용의 실재 여부 검증

근거: `hooks/useAIConversation.ts`의 `hasCalvinCitation()`. 정규식에 맞는 인용 태그 하나가 있으면 통과한다. 해당 페이지가 검색된 자료인지, 주장별 근거인지 확인하지 않는다. DB에는 권·장·절 정보도 없는데 `[Inst.x.x.x]` 형식이 허용된다.

개선: 검색된 chunk ID와 허용 페이지 목록에 답변 인용을 연결한다. 근거가 없으면 출처 미확인 상태를 표시한다. 권·장·절 메타데이터를 구축한 뒤 해당 인용을 검증한다.

### P1: 오래된 화면을 제공할 수 있는 캐시

근거: `public/service-worker.js`는 HTML·스크립트까지 cache-first이며 버전은 수동 문자열이다. `index.html`은 개발 환경에서도 워커를 등록한다. 새 빌드가 있어도 이전 HTML을 먼저 제공할 수 있다. 루트의 `service-worker.js`도 별도 존재한다.

개선: 개발 환경 워커 등록을 끄고, HTML은 네트워크 우선·해시 자산은 캐시 우선으로 설계한다. 빌드 버전으로 캐시를 관리하고 업데이트 알림을 제공한다.

### P2: 조사 분리의 오인식

근거: `splitKoreanParticle()`은 접미사 목록으로 끝 글자를 제거한다. 명사 자체가 조사와 같은 글자로 끝나도 잘릴 수 있고, 복합 조사 전체도 보장하지 않는다. `normalizeSavedQuiz()`도 같은 추정으로 저장된 단일 정답을 변경한다.

개선: 검증된 핵심어 사전과 문장 맥락을 활용하고, 불확실한 단어는 제외한다. 원문 복원 일치뿐 아니라 정답이 독립 명사인지 검사해야 한다. 모든 조사를 인식하는 형태소 분석기로 설명해서는 안 된다.

### P2: Gemini 모델 fallback의 HTTP 오류 처리

근거: `services/geminiService.ts`는 `functions.invoke()`의 `error`가 있으면 즉시 throw한다. `gemini-proxy`는 외부 모델의 HTTP 상태를 그대로 반환하므로 비정상 HTTP 응답은 뒤의 `data.error` 모델 fallback 판단까지 도달하지 못할 수 있다.

개선: HTTP 상태와 구조화한 오류 코드를 함께 처리해 모델 없음·권한 오류·요청 제한·서버 오류를 구분한다. 제공자별 계약을 통일한다.

### P2: 프런트엔드 비밀값 주입 설정

근거: `vite.config.ts`의 `define`에 `env.GEMINI_API_KEY`를 브라우저 코드 치환 값으로 설정한다. 현재 배포 번들에 실제 비밀키가 유출됐다는 확인은 아니다. 그러나 참조 코드가 생기면 번들에 포함될 수 있는 설정이다.

개선: Gemini 키는 Edge Function 환경변수로만 관리하고 프런트엔드의 비밀값 치환 설정을 제거한다.

### P2: 검색 실패와 자료 없음의 구분

근거: `calvinCitationService.ts`는 번역 실패 시 한국어로 영어 검색을 계속하고, RPC 실패 시 빈 배열을 반환한다. 사용자는 자료가 없는지 서버가 실패했는지 구분하기 어렵다. PDF 페이지별 분할은 문단과 장·절 맥락도 끊을 수 있다.

개선: 검색 상태를 명시적으로 반환하고, 검색어 확장과 재검색을 제공한다. 권·장·절 단위 분할과 다국어 검색은 검색 평가 자료를 만든 뒤 도입한다.

### P3: 유지보수와 재현성

`App.tsx`, `LearningSession.tsx`에 저장·화면·학습 조정 책임이 모여 있다. 기능별 훅으로 나누고 진도 저장의 기준 데이터를 정리할 필요가 있다. 실제 모델 ID·프롬프트 버전·퀴즈 생성 버전을 저장하면 재개와 오류 재현이 쉬워진다. Edge Function에는 별도 Deno 검사와 배포 후 부팅·인증·키 저장 점검이 필요하다.

## 9. 이번 검증의 범위

- `npm.cmd run typecheck`: 통과.
- `npm.cmd run build`: 통과. CSS 약 39.11 kB, JS 약 486.82 kB 생성.
- 코드 및 SQL 정적 검토 수행. 기능 코드 수정 없음.
- 운영 Supabase 데이터·RLS·함수 배포 및 로그인 이후 종단 간 동작은 이번에 검증하지 않음.

권장 순서는 퀴즈 필터 우회 해소, 인용 근거 검증, 캐시 정책 개선, 모델 오류 처리 통일이다.

## 10. 후속 수정 상태

2026-11-27 우선순위 수정 적용:

- fallback은 검증된 핵심어 사전에서만 후보를 선택하고 후보가 없으면 절을 건너뛴다. 조사 분리와 기존 단일 정답 보정도 사전에 있는 어근에만 적용한다. 전체 형태소 분석은 아니다.
- 일반 대화와 기독교 강요 창의 인용 페이지를 검색된 페이지 범위에 대조한다. Inst 인용은 차단한다. 문장별 주장이 원문에 의해 뒷받침되는지까지 자동 판정하지는 않는다.
- 개발 환경에서 서비스 워커 등록을 중단하고 해당 앱의 기존 워커·캐시를 정리한다. 운영은 HTML·비해시 자산 네트워크 우선, 해시 JS/CSS 캐시 우선으로 변경했다. 중복 루트 워커 소스는 삭제하고 public 소스로 통일했다. 자동 빌드 버전 및 업데이트 알림은 후속 과제다.
- Gemini 비정상 HTTP 응답의 JSON을 읽어 모델 오류 fallback에 연결했다. 인증·한도·서버 오류는 분리해 표시한다. 운영 API 호출 검증은 별도 필요하다.
- Vite의 Gemini 비밀키 define 주입 설정을 제거했다.
- `node scripts/verify-priority-fixes.mjs`, 타입 검사, 프로덕션 빌드 통과. Edge Function 코드는 변경하지 않았다.

검색 실패/자료 없음의 명시적 구분, PDF 장·절 메타데이터, 진도 저장 구조 정리, 모델·프롬프트 버전 저장, 배포 후 운영 검증은 후속 과제로 남는다.
