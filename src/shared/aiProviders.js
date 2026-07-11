'use strict';

// AI provider metadata and pure request/response utilities for the MarkView AI integration.
// No network I/O here — safe to require from preload, main, or tests.

const { estimateTokens, formatTokens } = require('./tokenEstimate');

// Provider descriptors: exposed to the renderer (via preload) so it can build provider/model
// pickers without knowing about keys or network details. buildAiRequest is intentionally NOT
// re-exported through the contextBridge — it stays main-process-only for security.
const PROVIDERS = [
  {
    id: 'anthropic',
    label: 'Claude (Anthropic)',
    hosts: ['api.anthropic.com'],
    defaultModel: 'claude-sonnet-4-6',
    models: ['claude-opus-4-8', 'claude-sonnet-4-6', 'claude-haiku-4-5-20251001'],
    auth: 'header-x-api-key',
  },
  {
    id: 'openai',
    label: 'ChatGPT (OpenAI)',
    hosts: ['api.openai.com'],
    defaultModel: 'gpt-4o',
    models: ['gpt-4o', 'gpt-4o-mini', 'o3-mini'],
    auth: 'bearer',
  },
  {
    id: 'gemini',
    label: 'Gemini (Google)',
    hosts: ['generativelanguage.googleapis.com'],
    defaultModel: 'gemini-1.5-pro',
    models: ['gemini-1.5-pro', 'gemini-1.5-flash'],
    auth: 'query-key',
  },
];

/**
 * resolveAnthropicEndpoint(input) -> string
 *
 * Normalises a user-supplied Claude gateway URL into a full /v1/messages endpoint.
 * - Trims whitespace and strips trailing slashes.
 * - If the result already looks like a full path (contains /v<digit> or ends with /messages),
 *   it is returned as-is so callers can pass a literal endpoint such as
 *   'https://proxy.example.com/v1/messages' without doubling the path.
 * - Otherwise '/v1/messages' is appended, treating the input as a bare host/base URL.
 */
function resolveAnthropicEndpoint(input) {
  const s = (input || '').trim().replace(/\/+$/, '');
  if (/\/v\d|\/messages$/i.test(s)) return s;
  return s + '/v1/messages';
}

/**
 * buildAiRequest(provider, model, { system, prompt, maxTokens, url }, key)
 * -> { url, method:'POST', headers:{...}, body:'<json string>' }
 *
 * Pure function: assembles the HTTP request spec for a given provider.
 * Throws on unknown provider so callers fail fast rather than sending malformed requests.
 * For 'anthropic', opts.url (when provided) is resolved through resolveAnthropicEndpoint
 * so callers may pass either a bare host or a full endpoint URL.
 */
function buildAiRequest(provider, model, opts, key) {
  const { system, prompt, maxTokens } = opts || {};

  switch (provider) {
    case 'anthropic':
      return {
        url: (opts && opts.url && resolveAnthropicEndpoint(opts.url)) || 'https://api.anthropic.com/v1/messages',
        method: 'POST',
        headers: {
          'x-api-key': key,
          'anthropic-version': '2023-06-01',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model,
          max_tokens: maxTokens || 4096,
          system,
          messages: [{ role: 'user', content: prompt }],
        }),
      };

    case 'openai':
      return {
        url: 'https://api.openai.com/v1/chat/completions',
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + key,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: system || '' },
            { role: 'user', content: prompt },
          ],
        }),
      };

    case 'gemini':
      return {
        url:
          'https://generativelanguage.googleapis.com/v1beta/models/' +
          encodeURIComponent(model) +
          ':generateContent?key=' +
          encodeURIComponent(key),
        method: 'POST',
        headers: {
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system || '' }] },
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
        }),
      };

    default:
      throw new Error('Unknown AI provider: ' + provider);
  }
}

/**
 * parseAiResponse(provider, jsonObj) -> string
 *
 * Extracts the assistant text from a parsed API response object.
 * Returns '' defensively if the expected path is absent or malformed, so callers never
 * have to guard against undefined propagation.
 */
function parseAiResponse(provider, jsonObj) {
  try {
    if (provider === 'anthropic') {
      return (
        (jsonObj &&
          jsonObj.content &&
          jsonObj.content[0] &&
          jsonObj.content[0].text) ||
        ''
      );
    }
    if (provider === 'openai') {
      return (
        (jsonObj &&
          jsonObj.choices &&
          jsonObj.choices[0] &&
          jsonObj.choices[0].message &&
          jsonObj.choices[0].message.content) ||
        ''
      );
    }
    if (provider === 'gemini') {
      return (
        (jsonObj &&
          jsonObj.candidates &&
          jsonObj.candidates[0] &&
          jsonObj.candidates[0].content &&
          jsonObj.candidates[0].content.parts &&
          jsonObj.candidates[0].content.parts[0] &&
          jsonObj.candidates[0].content.parts[0].text) ||
        ''
      );
    }
    return '';
  } catch (_) {
    return '';
  }
}

/**
 * buildContextPackMarkdown({ files, instructions, includeManifest })
 * -> { markdown, totalTokens, files:[{name, tokens}] }
 *
 * Pure assembler for the AI context pack. Accepts pre-read file objects so it can be
 * unit-tested without touching the filesystem. main.js reads the actual files then
 * delegates here, adding 'path' back to the returned files array for its own response.
 *
 * @param {Array<{name:string, content:string, tokens:number}>} files  - pre-read file data
 * @param {string=}  instructions    - optional user instructions block
 * @param {boolean=} includeManifest - whether to prepend a table-of-contents list
 */
function buildContextPackMarkdown({ files = [], instructions, includeManifest } = {}) {
  const parts = [];

  // Leading header: signals to the LLM that this is a structured context payload.
  parts.push('# Context Pack');

  // Optional instructions block (omit entirely when empty to avoid a blank section).
  if (instructions && instructions.trim()) {
    parts.push('\n\n## Instructions\n\n' + instructions.trim());
  }

  // Optional manifest: a quick-scan list of what's included with per-file token estimates.
  if (includeManifest && files.length > 0) {
    const rows = files
      .map((f) => '- ' + f.name + ' (' + formatTokens(f.tokens) + ')')
      .join('\n');
    parts.push('\n\n## Manifest\n\n' + rows);
  }

  // Per-file content blocks: horizontal rule + labelled heading makes them easy to parse.
  for (const f of files) {
    parts.push('\n\n---\n\n## FILE: ' + f.name + '\n\n' + f.content);
  }

  const markdown = parts.join('');
  // Total tokens covers the full assembled blob, not just individual files.
  const totalTokens = estimateTokens(markdown);
  // Files summary strips 'content' so callers don't get a bloated return value.
  const filesSummary = files.map((f) => ({ name: f.name, tokens: f.tokens }));

  return { markdown, totalTokens, files: filesSummary };
}

module.exports = { PROVIDERS, buildAiRequest, resolveAnthropicEndpoint, parseAiResponse, buildContextPackMarkdown };
