'use strict';

// Plain-node unit test for buildAiRequest and parseAiResponse in src/shared/aiProviders.js.
// Run: node test/airequest-test.js
// Exits 0 on full pass, 1 on any failure.

const path = require('path');
const { PROVIDERS, buildAiRequest, resolveAnthropicEndpoint, parseAiResponse } = require(
  path.join(__dirname, '..', 'src', 'shared', 'aiProviders')
);

let passed = 0;
let failed = 0;

function check(label, condition) {
  if (condition) {
    passed++;
  } else {
    console.error('FAIL:', label);
    failed++;
  }
}

// ── PROVIDERS array ────────────────────────────────────────────────────────────
const ids = PROVIDERS.map((p) => p.id);
check('PROVIDERS is array', Array.isArray(PROVIDERS));
check('has anthropic', ids.includes('anthropic'));
check('has openai', ids.includes('openai'));
check('has gemini', ids.includes('gemini'));

const anth = PROVIDERS.find((p) => p.id === 'anthropic');
check('anthropic label', anth.label === 'Claude (Anthropic)');
check('anthropic defaultModel', anth.defaultModel === 'claude-sonnet-4-6');
check('anthropic models includes claude-opus-4-8', anth.models.includes('claude-opus-4-8'));
check('anthropic models includes claude-sonnet-4-6', anth.models.includes('claude-sonnet-4-6'));
check('anthropic models includes claude-haiku-4-5-20251001', anth.models.includes('claude-haiku-4-5-20251001'));
check('anthropic auth', anth.auth === 'header-x-api-key');
check('anthropic hosts', Array.isArray(anth.hosts) && anth.hosts.includes('api.anthropic.com'));

const oai = PROVIDERS.find((p) => p.id === 'openai');
check('openai label', oai.label === 'ChatGPT (OpenAI)');
check('openai defaultModel', oai.defaultModel === 'gpt-4o');
check('openai models includes gpt-4o-mini', oai.models.includes('gpt-4o-mini'));
check('openai models includes o3-mini', oai.models.includes('o3-mini'));
check('openai auth', oai.auth === 'bearer');

const gem = PROVIDERS.find((p) => p.id === 'gemini');
check('gemini label', gem.label === 'Gemini (Google)');
check('gemini defaultModel', gem.defaultModel === 'gemini-1.5-pro');
check('gemini models includes gemini-1.5-flash', gem.models.includes('gemini-1.5-flash'));
check('gemini auth', gem.auth === 'query-key');
check('gemini hosts', Array.isArray(gem.hosts) && gem.hosts.includes('generativelanguage.googleapis.com'));

// ── buildAiRequest: anthropic ─────────────────────────────────────────────────
const anthReq = buildAiRequest(
  'anthropic',
  'claude-sonnet-4-6',
  { system: 'You are helpful.', prompt: 'Hello!', maxTokens: 1024 },
  'test-key-anth'
);
check('anthropic url', anthReq.url === 'https://api.anthropic.com/v1/messages');
check('anthropic method', anthReq.method === 'POST');
check('anthropic x-api-key header', anthReq.headers['x-api-key'] === 'test-key-anth');
check('anthropic version header', anthReq.headers['anthropic-version'] === '2023-06-01');
check('anthropic content-type', anthReq.headers['content-type'] === 'application/json');

const anthBody = JSON.parse(anthReq.body);
check('anthropic body.model', anthBody.model === 'claude-sonnet-4-6');
check('anthropic body.max_tokens', anthBody.max_tokens === 1024);
check('anthropic body.system', anthBody.system === 'You are helpful.');
check('anthropic body messages[0].role = user', anthBody.messages[0].role === 'user');
check('anthropic body messages[0].content = Hello!', anthBody.messages[0].content === 'Hello!');

// Default maxTokens should fall back to 4096 when not provided
const anthDefault = buildAiRequest('anthropic', 'claude-opus-4-8', { prompt: 'hi' }, 'k');
check('anthropic default max_tokens=4096', JSON.parse(anthDefault.body).max_tokens === 4096);

// ── resolveAnthropicEndpoint ──────────────────────────────────────────────────
// Bare host/base URL -> appends /v1/messages
check(
  'resolveAnthropicEndpoint bare host',
  resolveAnthropicEndpoint('https://x.example.com') === 'https://x.example.com/v1/messages'
);
// Trailing slash on bare host is stripped before appending
check(
  'resolveAnthropicEndpoint bare host trailing slash',
  resolveAnthropicEndpoint('https://x.example.com/') === 'https://x.example.com/v1/messages'
);
// Full /v1/messages URL -> returned unchanged
check(
  'resolveAnthropicEndpoint full /v1/messages url',
  resolveAnthropicEndpoint('https://x/v1/messages') === 'https://x/v1/messages'
);
// Any path ending with /messages -> returned unchanged
check(
  'resolveAnthropicEndpoint path ending /messages',
  resolveAnthropicEndpoint('https://x/anything/messages') === 'https://x/anything/messages'
);
// Path containing /v<digit> (e.g. /v1) -> returned unchanged (already versioned)
check(
  'resolveAnthropicEndpoint versioned base',
  resolveAnthropicEndpoint('https://proxy.example.com/v1') === 'https://proxy.example.com/v1'
);

// ── buildAiRequest: anthropic custom URL ──────────────────────────────────────
// When opts.url is provided, the request must go to the resolved custom endpoint.
const anthCustom = buildAiRequest(
  'anthropic',
  'claude-sonnet-4-6',
  { system: 'sys', prompt: 'hi', url: 'https://gw.example.com' },
  'k'
);
check(
  'anthropic custom url resolves to /v1/messages',
  anthCustom.url === 'https://gw.example.com/v1/messages'
);
// When opts.url is absent, must fall back to the canonical Anthropic endpoint.
const anthNoUrl = buildAiRequest('anthropic', 'claude-sonnet-4-6', { prompt: 'hi' }, 'k');
check(
  'anthropic no url falls back to api.anthropic.com',
  anthNoUrl.url === 'https://api.anthropic.com/v1/messages'
);
// Full endpoint URL passed via opts.url -> not modified
const anthFullUrl = buildAiRequest(
  'anthropic',
  'claude-sonnet-4-6',
  { prompt: 'hi', url: 'https://gw.example.com/v1/messages' },
  'k'
);
check(
  'anthropic full custom url returned unchanged',
  anthFullUrl.url === 'https://gw.example.com/v1/messages'
);

// ── buildAiRequest: openai ────────────────────────────────────────────────────
const oaiReq = buildAiRequest(
  'openai',
  'gpt-4o',
  { system: 'Be concise.', prompt: 'What is 2+2?' },
  'test-key-oai'
);
check('openai url', oaiReq.url === 'https://api.openai.com/v1/chat/completions');
check('openai method', oaiReq.method === 'POST');
check('openai Authorization header', oaiReq.headers['Authorization'] === 'Bearer test-key-oai');
check('openai content-type', oaiReq.headers['content-type'] === 'application/json');

const oaiBody = JSON.parse(oaiReq.body);
check('openai body.model', oaiBody.model === 'gpt-4o');
check('openai messages[0] is system', oaiBody.messages[0].role === 'system');
check('openai messages[0] content', oaiBody.messages[0].content === 'Be concise.');
check('openai messages[1] is user', oaiBody.messages[1].role === 'user');
check('openai messages[1] content', oaiBody.messages[1].content === 'What is 2+2?');

// Omitting system should produce an empty-string system message (not undefined)
const oaiNoSys = buildAiRequest('openai', 'gpt-4o-mini', { prompt: 'hi' }, 'k');
check('openai no-system -> empty string', JSON.parse(oaiNoSys.body).messages[0].content === '');

// ── buildAiRequest: gemini ────────────────────────────────────────────────────
const gemReq = buildAiRequest(
  'gemini',
  'gemini-1.5-pro',
  { system: 'Think step by step.', prompt: 'Explain recursion.' },
  'test-key-gem'
);
const gemExpectedUrlPrefix =
  'https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-pro:generateContent?key=';
check('gemini url prefix', gemReq.url.startsWith(gemExpectedUrlPrefix));
check('gemini url contains encoded key', gemReq.url.includes(encodeURIComponent('test-key-gem')));
check('gemini method', gemReq.method === 'POST');
check('gemini content-type', gemReq.headers['content-type'] === 'application/json');

const gemBody = JSON.parse(gemReq.body);
check('gemini systemInstruction text', gemBody.systemInstruction.parts[0].text === 'Think step by step.');
check('gemini contents[0].role = user', gemBody.contents[0].role === 'user');
check('gemini contents[0] text', gemBody.contents[0].parts[0].text === 'Explain recursion.');

// Keys with special chars must be percent-encoded in the query string
const gemSpecial = buildAiRequest('gemini', 'gemini-1.5-flash', { prompt: 'hi' }, 'key=a&b c');
check('gemini special key url-encoded', gemSpecial.url.includes(encodeURIComponent('key=a&b c')));
check('gemini special key NOT raw in url', !gemSpecial.url.includes('key=a&b c'));

// No system -> empty string in systemInstruction
const gemNoSys = buildAiRequest('gemini', 'gemini-1.5-pro', { prompt: 'hi' }, 'k');
check('gemini no-system -> empty string', JSON.parse(gemNoSys.body).systemInstruction.parts[0].text === '');

// Unknown provider throws
let threw = false;
try { buildAiRequest('unknown', 'x', {}, 'k'); } catch { threw = true; }
check('unknown provider throws', threw);

// ── parseAiResponse ───────────────────────────────────────────────────────────
// anthropic happy path
const anthRespObj = { content: [{ type: 'text', text: 'Hello from Claude' }] };
check('parseAiResponse anthropic happy', parseAiResponse('anthropic', anthRespObj) === 'Hello from Claude');

// openai happy path
const oaiRespObj = { choices: [{ message: { role: 'assistant', content: 'Hello from GPT' } }] };
check('parseAiResponse openai happy', parseAiResponse('openai', oaiRespObj) === 'Hello from GPT');

// gemini happy path
const gemRespObj = { candidates: [{ content: { parts: [{ text: 'Hello from Gemini' }] } }] };
check('parseAiResponse gemini happy', parseAiResponse('gemini', gemRespObj) === 'Hello from Gemini');

// Defensive: null input -> ''
check('parseAiResponse anthropic null -> ""', parseAiResponse('anthropic', null) === '');
check('parseAiResponse openai null -> ""', parseAiResponse('openai', null) === '');
check('parseAiResponse gemini null -> ""', parseAiResponse('gemini', null) === '');

// Defensive: missing nested fields -> ''
check('parseAiResponse anthropic empty content -> ""', parseAiResponse('anthropic', { content: [] }) === '');
check('parseAiResponse openai no choices -> ""', parseAiResponse('openai', {}) === '');
check('parseAiResponse gemini no candidates -> ""', parseAiResponse('gemini', {}) === '');

// Unknown provider -> ''
check('parseAiResponse unknown -> ""', parseAiResponse('unknown', anthRespObj) === '');

// ── Final result ──────────────────────────────────────────────────────────────
if (failed === 0) {
  console.log('AIREQUEST TEST: PASS (' + passed + ' checks)');
  process.exit(0);
} else {
  console.error('AIREQUEST TEST: FAIL (' + failed + ' failed, ' + passed + ' passed)');
  process.exit(1);
}
