import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

async function load(entry) {
  const result = await build({ entryPoints: [entry], bundle: true, write: false, platform: 'node', format: 'cjs' });
  const module = { exports: {} };
  new Function('require', 'module', 'exports', result.outputFiles[0].text)(createRequire(import.meta.url), module, module.exports);
  return module.exports;
}

const quiz = await load('services/learningSessionUtils.ts');
assert.equal(quiz.createFallbackQuiz('디도서 2:11', '2:11 하심이니라 하였느니라'), null);
const generated = quiz.createFallbackQuiz('디도서 2:11', '2:11 구원을 주시는 은혜가 나타나');
assert.ok(generated);
const question = generated.questions[0];
assert.equal(question.answers.length, 1);
assert.ok(['구원', '은혜'].includes(question.answers[0]));
assert.equal(question.verseTextParts.map(part => part === '___' ? question.answers[0] : part).join(''), '구원을 주시는 은혜가 나타나');
assert.ok(quiz.isValidQuiz(generated, '2:11 구원을 주시는 은혜가 나타나', '디도서 2:11'));
const named = quiz.createFallbackQuiz('창세기 1:1', '1:1 여호와.');
assert.equal(named.questions[0].answers[0], '여호와');
assert.equal(named.questions[0].verseTextParts.join(''), '___.');
assert.equal(quiz.isValidQuiz({ topic: 'test', questions: [{ ...question, answers: ['하심이니라'], verseTextParts: ['___'] }] }, '하심이니라'), false);

const { hasSupportedCalvinCitations: supported } = await load('services/calvinCitationValidation.ts');
const sources = [{ page_from: 12, page_to: 13 }];
assert.equal(supported('근거 [기독교강요 p.12]', sources), true);
assert.equal(supported('근거 [기독교 강요 p.12]', sources), true);
assert.equal(supported('근거 [기독교강요 p.12-13]', sources), true);
assert.equal(supported('근거 [기독교강요 p.14]', sources), false);
assert.equal(supported('근거 [기독교강요 p.12] [기독교강요 p.99]', sources), false);
assert.equal(supported('근거 [Inst.3.2.1]', sources), false);
assert.equal(supported('근거 [기독교강요 p.12]', []), false);
console.log('Priority regression checks passed.');
