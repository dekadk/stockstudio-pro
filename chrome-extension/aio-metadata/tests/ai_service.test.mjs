/**
 * test_ai_service.mjs — Comprehensive test suite for AiService.js & service_worker.js
 *
 * Verifies:
 * 1. imageToBase64: passes through existing Data URL, wraps raw base64 strings with header.
 * 2. generateMetadata validation guards: throws API_KEY_REQUIRED and MODEL_SELECTION_REQUIRED.
 * 3. Multi-key round-robin rotation: verifies assetIndex (0, 1, 2, ...) selects sequential keys.
 * 4. Provider authentication mapping: verifies Gemini, OpenRouter, OpenAI, Mistral, Custom request headers & URLs.
 * 5. Exponential retry simulation: verifies backoff calculation (1s, 2s, 4s), 429 retry & recovery, 429 exhausted, and 401/404 immediate rejections without retry.
 * 6. End-to-end pipeline simulation: verifies clean metadata generated for all 7 platforms (Adobe Stock, Shutterstock, Dreamstime, Depositphotos, Vecteezy, Freepik, MiriCanvas).
 * 7. Clean zero-emoji output.
 */

import {
  imageToBase64,
  generateMetadata,
  setVisionDispatcher
} from '../src/services/AiService.js';

import {
  calculateBackoffDelay,
  buildProviderRequestParams,
  executeVisionRequestWithRetry,
  handleGenerateVisionMetadata
} from '../src/background/service_worker.js';

import { StorageService } from '../src/services/StorageService.js';

let totalTests = 0;
let passedTests = 0;

function assert(condition, message) {
  totalTests++;
  if (condition) {
    passedTests++;
    console.log(`  [PASS] ${message}`);
  } else {
    console.error(`  [FAIL] ${message}`);
    process.exitCode = 1;
  }
}

console.log('--- STARTING AI VISION SERVICE & PROXY WORKER TESTS ---');

// ==========================================
// TEST GROUP 1: imageToBase64
// ==========================================
console.log('\n[TEST GROUP 1] Image to Base64 Conversion Utility');

const sampleRawBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const samplePngDataUrl = `data:image/png;base64,${sampleRawBase64}`;
const sampleJpegDataUrl = `data:image/jpeg;base64,${sampleRawBase64}`;

// 1.1 Existing Data URL pass-through
const resPng = await imageToBase64(samplePngDataUrl);
assert(resPng === samplePngDataUrl, 'Passes through existing image/png Data URL unchanged');

const resJpeg = await imageToBase64(sampleJpegDataUrl);
assert(resJpeg === sampleJpegDataUrl, 'Passes through existing image/jpeg Data URL unchanged');

// 1.2 Raw base64 string auto-wrapping
const resRaw = await imageToBase64(sampleRawBase64);
assert(
  resRaw === `data:image/jpeg;base64,${sampleRawBase64}`,
  'Wraps raw base64 string with default data:image/jpeg;base64, prefix'
);

// 1.3 Empty / null input handling
const resEmpty = await imageToBase64('');
assert(resEmpty === '', 'Returns empty string for empty input');
const resNull = await imageToBase64(null);
assert(resNull === '', 'Returns empty string for null input');

// ==========================================
// TEST GROUP 2: generateMetadata Validation Guards
// ==========================================
console.log('\n[TEST GROUP 2] Provider Validation Guards');

// 2.1 Missing API Key guard
let caughtApiKeyErr = null;
const configMissingApiKey = {
  activeProvider: 'gemini',
  providers: {
    gemini: {
      name: 'Google Gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
      apiKey: '',
      selectedModel: 'gemini-2.5-flash'
    }
  }
};

try {
  await generateMetadata({
    platformId: 'adobestock',
    providerConfig: configMissingApiKey
  });
} catch (err) {
  caughtApiKeyErr = err;
}
assert(caughtApiKeyErr !== null, 'Throws error when provider API key is missing');
assert(caughtApiKeyErr?.code === 'API_KEY_REQUIRED', 'Error code is API_KEY_REQUIRED');

// 2.2 Missing Model Selection guard
let caughtModelErr = null;
const configMissingModel = {
  activeProvider: 'gemini',
  providers: {
    gemini: {
      name: 'Google Gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
      apiKey: 'valid-gemini-api-key',
      selectedModel: ''
    }
  }
};

try {
  await generateMetadata({
    platformId: 'adobestock',
    providerConfig: configMissingModel
  });
} catch (err) {
  caughtModelErr = err;
}
assert(caughtModelErr !== null, 'Throws error when provider selectedModel is missing');
assert(caughtModelErr?.code === 'MODEL_SELECTION_REQUIRED', 'Error code is MODEL_SELECTION_REQUIRED');

// 2.3 Provider not configured guard
let caughtProviderErr = null;
const configMissingProvider = {
  activeProvider: 'nonexistent',
  providers: {}
};

try {
  await generateMetadata({
    platformId: 'adobestock',
    providerConfig: configMissingProvider
  });
} catch (err) {
  caughtProviderErr = err;
}
assert(caughtProviderErr !== null, 'Throws error when active provider is not in providers list');
assert(caughtProviderErr?.code === 'PROVIDER_NOT_CONFIGURED', 'Error code is PROVIDER_NOT_CONFIGURED');

// ==========================================
// TEST GROUP 3: Multi-Key Round-Robin Rotation
// ==========================================
console.log('\n[TEST GROUP 3] Multi-Key Round-Robin Rotation');

// 3.1 Comma-separated keys
const commaKeys = 'key-alpha, key-beta, key-gamma';
assert(StorageService.getRoundRobinApiKey(commaKeys, 0) === 'key-alpha', 'Index 0 selects first key (key-alpha)');
assert(StorageService.getRoundRobinApiKey(commaKeys, 1) === 'key-beta', 'Index 1 selects second key (key-beta)');
assert(StorageService.getRoundRobinApiKey(commaKeys, 2) === 'key-gamma', 'Index 2 selects third key (key-gamma)');
assert(StorageService.getRoundRobinApiKey(commaKeys, 3) === 'key-alpha', 'Index 3 loops back to first key (key-alpha)');
assert(StorageService.getRoundRobinApiKey(commaKeys, 4) === 'key-beta', 'Index 4 loops back to second key (key-beta)');

// 3.2 Newline-separated keys
const multiLineKeys = `key-1\nkey-2\nkey-3`;
assert(StorageService.getRoundRobinApiKey(multiLineKeys, 0) === 'key-1', 'Multi-line Index 0 selects key-1');
assert(StorageService.getRoundRobinApiKey(multiLineKeys, 1) === 'key-2', 'Multi-line Index 1 selects key-2');
assert(StorageService.getRoundRobinApiKey(multiLineKeys, 2) === 'key-3', 'Multi-line Index 2 selects key-3');
assert(StorageService.getRoundRobinApiKey(multiLineKeys, 3) === 'key-1', 'Multi-line Index 3 loops back to key-1');

// 3.3 Single key fallback
const singleKey = 'sole-api-key';
assert(StorageService.getRoundRobinApiKey(singleKey, 0) === 'sole-api-key', 'Single key Index 0 selects sole key');
assert(StorageService.getRoundRobinApiKey(singleKey, 10) === 'sole-api-key', 'Single key Index 10 selects sole key');

// ==========================================
// TEST GROUP 4: Provider Authentication Mapping
// ==========================================
console.log('\n[TEST GROUP 4] Provider Authentication & Header Routing');

// 4.1 Google Gemini
const geminiParams = buildProviderRequestParams({
  provider: {
    key: 'gemini',
    name: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/'
  },
  activeKey: 'gemini-secret-key-123',
  payload: { model: 'gemini-2.5-flash' }
});
assert(
  geminiParams.endpointUrl.endsWith('/chat/completions'),
  'Gemini OpenAI endpoint routes to /chat/completions'
);
assert(
  geminiParams.headers['x-goog-api-key'] === 'gemini-secret-key-123',
  'Gemini headers include x-goog-api-key'
);
assert(
  geminiParams.headers['Content-Type'] === 'application/json',
  'Gemini headers include Content-Type application/json'
);

// 4.2 OpenRouter
const openRouterParams = buildProviderRequestParams({
  provider: {
    key: 'openrouter',
    name: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1'
  },
  activeKey: 'sk-or-v1-openrouter-key',
  payload: { model: 'google/gemini-2.5-flash' }
});
assert(
  openRouterParams.headers['Authorization'] === 'Bearer sk-or-v1-openrouter-key',
  'OpenRouter headers include Bearer authorization'
);
assert(
  !('HTTP-Referer' in openRouterParams.headers),
  'OpenRouter headers omit legacy third-party HTTP-Referer'
);
assert(
  openRouterParams.headers['X-Title'] === 'StockStudio Pro AIO Metadata',
  'OpenRouter headers include StockStudio Pro AIO Metadata X-Title'
);
assert(
  openRouterParams.endpointUrl === 'https://openrouter.ai/api/v1/chat/completions',
  'OpenRouter endpoint is /v1/chat/completions'
);

// 4.3 OpenAI
const openaiParams = buildProviderRequestParams({
  provider: {
    key: 'openai',
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1'
  },
  activeKey: 'sk-openai-key-999',
  payload: { model: 'gpt-4o-mini' }
});
assert(
  openaiParams.headers['Authorization'] === 'Bearer sk-openai-key-999',
  'OpenAI headers include Bearer authorization'
);
assert(
  openaiParams.endpointUrl === 'https://api.openai.com/v1/chat/completions',
  'OpenAI endpoint is /v1/chat/completions'
);

// 4.4 Mistral AI
const mistralParams = buildProviderRequestParams({
  provider: {
    key: 'mistral',
    name: 'Mistral AI',
    baseUrl: 'https://api.mistral.ai/v1'
  },
  activeKey: 'mistral-api-key-888',
  payload: { model: 'pixtral-12b' }
});
assert(
  mistralParams.headers['Authorization'] === 'Bearer mistral-api-key-888',
  'Mistral headers include Bearer authorization'
);
assert(
  mistralParams.endpointUrl === 'https://api.mistral.ai/v1/chat/completions',
  'Mistral endpoint is /v1/chat/completions'
);

// 4.5 Custom Endpoint
const customParams = buildProviderRequestParams({
  provider: {
    key: 'custom',
    name: 'Custom Endpoint',
    baseUrl: 'http://localhost:11434/v1/'
  },
  activeKey: 'ollama-dummy-key',
  payload: { model: 'llava:latest' }
});
assert(
  customParams.headers['Authorization'] === 'Bearer ollama-dummy-key',
  'Custom endpoint headers include Bearer authorization'
);
assert(
  customParams.endpointUrl === 'http://localhost:11434/v1/chat/completions',
  'Custom endpoint normalizes trailing slash to /v1/chat/completions'
);

// ==========================================
// TEST GROUP 5: Exponential Retry Simulation
// ==========================================
console.log('\n[TEST GROUP 5] Exponential Retry & Error Classification');

// 5.1 Backoff calculation formula: delay = baseDelay * (2 ** attempt)
assert(calculateBackoffDelay(0, 1000) === 1000, 'Attempt 0 delay is 1000ms (1s)');
assert(calculateBackoffDelay(1, 1000) === 2000, 'Attempt 1 delay is 2000ms (2s)');
assert(calculateBackoffDelay(2, 1000) === 4000, 'Attempt 2 delay is 4000ms (4s)');
assert(calculateBackoffDelay(3, 1000) === 8000, 'Attempt 3 delay is 8000ms (8s)');

// 5.2 Simulation: HTTP 429 retry and eventual success on attempt 3
const retryDelays = [];
let attemptCount429 = 0;

const mockFetch429ThenSuccess = async (url, opts) => {
  attemptCount429++;
  if (attemptCount429 <= 3) {
    return {
      ok: false,
      status: 429,
      text: async () => 'Rate limit reached'
    };
  }
  return {
    ok: true,
    status: 200,
    json: async () => ({
      choices: [{ message: { content: '{"title":"Recovered After 429"}' } }]
    })
  };
};

const mockSleep = async (ms) => {
  retryDelays.push(ms);
};

const recoveryResult = await executeVisionRequestWithRetry({
  endpointUrl: 'https://api.openai.com/v1/chat/completions',
  headers: {},
  payload: { model: 'test' },
  fetchFn: mockFetch429ThenSuccess,
  sleepFn: mockSleep,
  maxRetries: 3,
  baseDelay: 1000
});

assert(
  recoveryResult?.choices?.[0]?.message?.content === '{"title":"Recovered After 429"}',
  'Recovers and returns JSON after 3 HTTP 429 retries'
);
assert(
  JSON.stringify(retryDelays) === JSON.stringify([1000, 2000, 4000]),
  'Retries followed exponential backoff pattern [1000, 2000, 4000]'
);

// 5.3 Simulation: HTTP 429 retries exhausted -> RATE_LIMIT_EXCEEDED
let exhaustedErr = null;
const mockFetch429Always = async () => ({
  ok: false,
  status: 429,
  text: async () => 'Quota exceeded'
});

try {
  await executeVisionRequestWithRetry({
    endpointUrl: 'https://api.openai.com/v1/chat/completions',
    headers: {},
    payload: { model: 'test' },
    fetchFn: mockFetch429Always,
    sleepFn: async () => {},
    maxRetries: 3,
    baseDelay: 1000
  });
} catch (err) {
  exhaustedErr = err;
}
assert(exhaustedErr !== null, 'Throws error when HTTP 429 retries are exhausted');
assert(exhaustedErr?.code === 'RATE_LIMIT_EXCEEDED', 'Error code is RATE_LIMIT_EXCEEDED');

// 5.4 Simulation: HTTP 401 Unauthorized -> immediate API_KEY_INVALID (no retry)
let authErr = null;
let sleepCalledFor401 = false;
const mockFetch401 = async () => ({
  ok: false,
  status: 401,
  text: async () => 'Invalid API key'
});

try {
  await executeVisionRequestWithRetry({
    endpointUrl: 'https://api.openai.com/v1/chat/completions',
    headers: {},
    payload: { model: 'test' },
    fetchFn: mockFetch401,
    sleepFn: async () => { sleepCalledFor401 = true; },
    maxRetries: 3
  });
} catch (err) {
  authErr = err;
}
assert(authErr?.code === 'API_KEY_INVALID', 'HTTP 401 classifies immediately as API_KEY_INVALID');
assert(!sleepCalledFor401, 'HTTP 401 terminates immediately without sleeping or retrying');

// 5.5 Simulation: HTTP 404 Model Not Found -> immediate MODEL_NOT_FOUND (no retry)
let modelErr = null;
const mockFetch404 = async () => ({
  ok: false,
  status: 404,
  text: async () => 'Model gpt-99 not found'
});

try {
  await executeVisionRequestWithRetry({
    endpointUrl: 'https://api.openai.com/v1/chat/completions',
    headers: {},
    payload: { model: 'gpt-99' },
    fetchFn: mockFetch404,
    sleepFn: async () => {},
    maxRetries: 3
  });
} catch (err) {
  modelErr = err;
}
assert(modelErr?.code === 'MODEL_NOT_FOUND', 'HTTP 404 classifies immediately as MODEL_NOT_FOUND');

// 5.6 Simulation: HTTP 503 Service Unavailable with transient retry
let attemptCount503 = 0;
const mockFetch503ThenSuccess = async () => {
  attemptCount503++;
  if (attemptCount503 === 1) {
    return {
      ok: false,
      status: 503,
      text: async () => 'Service Unavailable'
    };
  }
  return {
    ok: true,
    status: 200,
    json: async () => ({
      choices: [{ message: { content: '{"title":"Recovered 503"}' } }]
    })
  };
};

const res503 = await executeVisionRequestWithRetry({
  endpointUrl: 'https://api.openai.com/v1/chat/completions',
  headers: {},
  payload: { model: 'test' },
  fetchFn: mockFetch503ThenSuccess,
  sleepFn: async () => {},
  maxRetries: 3
});
assert(
  res503?.choices?.[0]?.message?.content === '{"title":"Recovered 503"}',
  'Transient HTTP 503 server error retries and recovers successfully'
);

// ==========================================
// TEST GROUP 6: End-to-End Pipeline Simulation (All 7 Platforms)
// ==========================================
console.log('\n[TEST GROUP 6] End-to-End Pipeline Simulation (7 Platforms)');

const validProviderConfig = {
  activeProvider: 'gemini',
  providers: {
    gemini: {
      name: 'Google Gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
      apiKey: 'gemini-test-key-1, gemini-test-key-2',
      selectedModel: 'gemini-2.5-flash'
    }
  }
};

// 6.1 Adobe Stock Pipeline
setVisionDispatcher(async ({ payload }) => ({
  success: true,
  rawContent: '```json\n{\n  "title": "Modern corporate office glass architecture building",\n  "category": "Buildings and Architecture",\n  "keywords": ["architecture", "skyscraper", "office building", "glass facade", "modern city", "business center", "exterior", "urban landscape"]\n}\n```'
}));

const adobeResult = await generateMetadata({
  image: sampleRawBase64,
  platformId: 'adobestock',
  providerConfig: validProviderConfig,
  targetKeywordCount: 49,
  customKeywords: ['corporate headquarters']
});

assert(adobeResult.title.endsWith('.'), 'Adobe Stock title ends with period');
assert(adobeResult.category === 'Buildings and Architecture', 'Adobe Stock category name preserved');
assert(adobeResult.categoryId === 10092, 'Adobe Stock category mapped to numeric ID 10092');
assert(!('description' in adobeResult), 'Adobe Stock metadata omits description field');
assert(adobeResult.keywords[0] === 'corporate headquarters', 'Adobe Stock custom keyword at Index 0');
assert(adobeResult.keywords.length <= 49, 'Adobe Stock keywords clamped to <= 49');

// 6.2 Shutterstock Pipeline
setVisionDispatcher(async ({ payload }) => ({
  success: true,
  rawContent: '```json\n{\n  "description": "High angle panoramic view of busy urban street intersection with commuters and traffic",\n  "category_1": "Transportation",\n  "category_2": "Technology",\n  "keywords": ["intersection", "urban", "street", "commuters", "traffic", "city life", "transit"]\n}\n```'
}));

const ssResult = await generateMetadata({
  image: sampleRawBase64,
  platformId: 'shutterstock',
  editorialPrefix: 'TOKYO, JAPAN - OCTOBER 2026',
  providerConfig: validProviderConfig,
  targetKeywordCount: 50
});

assert(
  ssResult.description.startsWith('TOKYO, JAPAN - OCTOBER 2026: '),
  'Shutterstock description has normalized editorial prefix'
);
assert(ssResult.category_1 === 'Transportation', 'Shutterstock category_1 preserved');
assert(ssResult.category_2 === 'Technology', 'Shutterstock category_2 preserved');
assert(!('title' in ssResult), 'Shutterstock metadata omits title field');
assert(ssResult.keywords.length <= 50, 'Shutterstock keywords within limit');

// 6.3 Dreamstime Pipeline
setVisionDispatcher(async ({ payload }) => ({
  success: true,
  rawContent: '```json\n{\n  "title": "Glacial alpine lake and snowy peaks",\n  "description": "Turquoise glacial mountain lake reflecting snow capped summits in autumn.",\n  "categories": [\n    { "main": "Nature", "sub": "Landscapes" },\n    { "main": "Travel", "sub": "Destination scenics" }\n  ],\n  "keywords": ["alpine", "lake", "mountain", "glacial", "reflection", "nature", "scenic"]\n}\n```'
}));

const dtResult = await generateMetadata({
  image: sampleRawBase64,
  platformId: 'dreamstime',
  isAiGenerated: true,
  providerConfig: validProviderConfig,
  targetKeywordCount: 70
});

assert(dtResult.title.endsWith('.'), 'Dreamstime title sanitized with period');
assert(dtResult.description.endsWith('.'), 'Dreamstime description sanitized with period');
assert(Array.isArray(dtResult.categories) && dtResult.categories.length === 2, 'Dreamstime preserves category pairs');

// 6.4 Depositphotos Pipeline
setVisionDispatcher(async ({ payload }) => ({
  success: true,
  rawContent: '```json\n{\n  "description": "Roasted coffee beans scattered on vintage rustic wooden table background",\n  "keywords": ["coffee", "beans", "roasted", "aroma", "espresso", "table", "rustic"]\n}\n```'
}));

const dpResult = await generateMetadata({
  image: sampleRawBase64,
  platformId: 'depositphotos',
  providerConfig: validProviderConfig
});

assert(dpResult.description.endsWith('.'), 'Depositphotos description sanitized with period');
assert(!('title' in dpResult), 'Depositphotos omits title field');
assert(!('category' in dpResult), 'Depositphotos omits category field');

// 6.5 Vecteezy Pipeline
setVisionDispatcher(async ({ payload }) => ({
  success: true,
  rawContent: '```json\n{\n  "title": "Abstract geometric vector background with flowing wavy lines",\n  "description": "This description must be stripped completely",\n  "keywords": ["geometric", "vector", "abstract", "isolated", "flowing lines", "modern pattern", "photo"]\n}\n```'
}));

const vecResult = await generateMetadata({
  image: sampleRawBase64,
  platformId: 'vecteezy',
  providerConfig: validProviderConfig
});

assert(vecResult.title.endsWith('.'), 'Vecteezy title sanitized with period');
assert(!('description' in vecResult), 'Vecteezy STRICTLY OMITS description field');
assert(!vecResult.keywords.includes('vector'), 'Vecteezy filters prohibited keyword "vector"');
assert(!vecResult.keywords.includes('isolated'), 'Vecteezy filters prohibited keyword "isolated"');
assert(!vecResult.keywords.includes('photo'), 'Vecteezy filters prohibited keyword "photo"');
assert(vecResult.keywords.includes('geometric'), 'Vecteezy retains valid keyword "geometric"');

// 6.6 Freepik Pipeline
setVisionDispatcher(async ({ payload }) => ({
  success: true,
  rawContent: '```json\n{\n  "title": "Fresh red organic strawberries in rustic wooden bowl on sunny summer garden table",\n  "keywords": ["strawberries", "fresh", "organic", "berries", "summer", "fruit", "garden"]\n}\n```'
}));

const fpResult = await generateMetadata({
  image: sampleRawBase64,
  platformId: 'freepik',
  providerConfig: validProviderConfig
});

assert(fpResult.title.length <= 100, `Freepik title length (${fpResult.title.length}) <= 100 chars`);
assert(fpResult.title.endsWith('.'), 'Freepik title ends with period');
assert(!('description' in fpResult), 'Freepik omits description field');

// 6.7 MiriCanvas Pipeline (clamped to 25 keywords)
const dummy40Keywords = Array.from({ length: 40 }, (_, i) => `item ${i + 1}`);
setVisionDispatcher(async ({ payload }) => ({
  success: true,
  rawContent: JSON.stringify({
    title: 'Minimalist interior with comfortable armchair',
    keywords: dummy40Keywords
  })
}));

const miriResult = await generateMetadata({
  image: sampleRawBase64,
  platformId: 'miricanvas',
  providerConfig: validProviderConfig,
  targetKeywordCount: 50,
  customKeywords: ['miricanvas asset']
});

assert(miriResult.title.endsWith('.'), 'MiriCanvas title ends with period');
assert(miriResult.keywords[0] === 'miricanvas asset', 'MiriCanvas custom keyword at Index 0');
assert(miriResult.keywords.length === 25, 'MiriCanvas keywords strictly clamped to platform quota 25');

// Clean up dispatcher
setVisionDispatcher(null);

// ==========================================
// TEST SUMMARY
// ==========================================
console.log('\n--- TEST SUMMARY ---');
console.log(`Total assertions: ${totalTests}`);
console.log(`Passed: ${passedTests}`);
console.log(`Failed: ${totalTests - passedTests}`);

if (passedTests === totalTests) {
  console.log('STATUS: [ALL TESTS PASSED]');
} else {
  console.log('STATUS: [SOME TESTS FAILED]');
  process.exit(1);
}
