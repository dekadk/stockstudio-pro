import assert from 'assert';
import { parseModelList, MODEL_DENYLIST_REGEX, isBlockedHostname, fetchImageAsBase64, buildProviderRequestParams } from '../src/background/service_worker.js';
import { buildPrompt, getPlatformOutputSchema } from '../src/services/AiPrompt.js';
import { setNativeValue } from '../src/adapters/utils/dom_helpers.js';
import { DEFAULT_CONFIG, StorageService } from '../src/services/StorageService.js';

console.log('--- STARTING PHASE 2 HARDENING VERIFICATION TEST SUITE ---');

// ==========================================
// TEST GROUP 1: 4-Tier Model Filtering
// ==========================================
console.log('\n[TEST GROUP 1] 4-Tier Model Filtering in parseModelList');
{
  // Test Tier 1: Mistral capabilities check
  const mistralJson = {
    data: [
      { id: 'pixtral-12b-2409', capabilities: { vision: true, completion_chat: true } },
      { id: 'mistral-large-2407', capabilities: { vision: false, completion_chat: true } },
      { id: 'mistral-embed', capabilities: { vision: false, completion_chat: false } }
    ]
  };
  const mistralRes = parseModelList(mistralJson);
  assert.strictEqual(mistralRes.models.length, 3, 'All 3 models preserved in models list');
  assert.strictEqual(mistralRes.recommendedModels.length, 1, 'Only vision model recommended for Mistral');
  assert.strictEqual(mistralRes.recommendedModels[0], 'pixtral-12b-2409');
  console.log('  [PASS] Tier 1 Mistral: filters models based on capabilities.vision && completion_chat');

  // Test Tier 1: OpenRouter architecture modalities check
  const openrouterJson = {
    data: [
      { id: 'google/gemini-2.5-flash', architecture: { input_modalities: ['text', 'image'], modality: 'text+image->text' } },
      { id: 'qwen/qwen-2.5-vl-72b-instruct', architecture: { modality: 'text+image->text' } },
      { id: 'meta-llama/llama-3.3-70b-instruct', architecture: { input_modalities: ['text'], modality: 'text->text' } }
    ]
  };
  const orRes = parseModelList(openrouterJson);
  assert.strictEqual(orRes.models.length, 3, 'All 3 models preserved in OpenRouter models list');
  assert.strictEqual(orRes.recommendedModels.length, 2, '2 multimodal models recommended for OpenRouter');
  assert(orRes.recommendedModels.includes('google/gemini-2.5-flash'));
  assert(orRes.recommendedModels.includes('qwen/qwen-2.5-vl-72b-instruct'));
  assert(!orRes.recommendedModels.includes('meta-llama/llama-3.3-70b-instruct'));
  console.log('  [PASS] Tier 1 OpenRouter: filters models based on architecture.input_modalities and modality');

  // Test Tier 1: Gemini Native supportedGenerationMethods check
  const geminiJson = {
    models: [
      { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent', 'countTokens'] },
      { name: 'models/gemini-1.5-pro', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] }
    ]
  };
  const geminiRes = parseModelList(geminiJson);
  assert.strictEqual(geminiRes.models.length, 3, 'All 3 models preserved in Gemini models list');
  assert.strictEqual(geminiRes.recommendedModels.length, 2, 'Embedding model filtered out from recommended');
  assert(geminiRes.recommendedModels.includes('gemini-2.5-flash'));
  assert(geminiRes.recommendedModels.includes('gemini-1.5-pro'));
  assert(!geminiRes.recommendedModels.includes('text-embedding-004'));
  console.log('  [PASS] Tier 1 Gemini: filters models based on supportedGenerationMethods');

  // Test Tier 1 OpenRouter: Filters out :batch, -image generation, and -chat models even if multimodal
  const openrouterBatchJson = {
    data: [
      { id: 'anthropic/claude-sonnet-4.5', architecture: { input_modalities: ['image'] } },
      { id: 'anthropic/claude-sonnet-4.5:batch', architecture: { input_modalities: ['image'] } },
      { id: 'openai/gpt-5-image', architecture: { input_modalities: ['image'] } },
      { id: 'google/gemini-2.5-flash-image', architecture: { input_modalities: ['image'] } },
      { id: 'openai/gpt-5.2-chat', architecture: { input_modalities: ['image'] } }
    ]
  };
  const orBatchRes = parseModelList(openrouterBatchJson);
  assert.strictEqual(orBatchRes.models.length, 5, 'All 5 models preserved in full catalog');
  assert.strictEqual(orBatchRes.recommendedModels.length, 1, 'Only claude-sonnet-4.5 recommended (batch, image-gen, chat filtered)');
  assert.strictEqual(orBatchRes.recommendedModels[0], 'anthropic/claude-sonnet-4.5');
  console.log('  [PASS] Tier 1 OpenRouter: successfully blocks :batch, -image generation, and -chat models');

  // Test Tier 1 Gemini: Filters out -image generation models
  const geminiImageJson = {
    models: [
      { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-3-pro-image', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-3.1-flash-image', supportedGenerationMethods: ['generateContent'] }
    ]
  };
  const geminiImageRes = parseModelList(geminiImageJson);
  assert.strictEqual(geminiImageRes.models.length, 3, 'All 3 models preserved in full catalog');
  assert.strictEqual(geminiImageRes.recommendedModels.length, 1, 'Only gemini-2.5-flash recommended');
  assert.strictEqual(geminiImageRes.recommendedModels[0], 'gemini-2.5-flash');
  console.log('  [PASS] Tier 1 Gemini: successfully filters out -image generation models');

  // Test Tier 2: Token Denylist + Vision Allowlist Fallback (OpenAI / Custom Gateways)
  const openaiJson = {
    data: [
      { id: 'gpt-4.1' },
      { id: 'gpt-4o' },
      { id: 'gpt-6-preview' },
      { id: 'gpt-5-preview' },
      { id: 'gpt-3.5-turbo' },
      { id: 'gpt-5-codex' },
      { id: 'gpt-image-1' },
      { id: 'gpt-5-chat-latest' },
      { id: 'dall-e-3' },
      { id: 'whisper-1' },
      { id: 'tts-1' },
      { id: 'text-embedding-3-small' },
      { id: 'text-moderation-latest' }
    ]
  };
  const openaiRes = parseModelList(openaiJson);
  assert.strictEqual(openaiRes.models.length, 13, 'All 13 models preserved in models list');
  assert.strictEqual(openaiRes.recommendedModels.length, 2, 'Only pure modern vision models recommended (gpt-5 and gpt-6)');
  assert(!openaiRes.recommendedModels.includes('gpt-4.1'), 'gpt-4.1 excluded from recommended (deprecated series 4)');
  assert(!openaiRes.recommendedModels.includes('gpt-4o'), 'gpt-4o excluded from recommended (deprecated series 4)');
  assert(openaiRes.recommendedModels.includes('gpt-6-preview'));
  assert(openaiRes.recommendedModels.includes('gpt-5-preview'));
  assert(!openaiRes.recommendedModels.includes('gpt-3.5-turbo'));
  assert(!openaiRes.recommendedModels.includes('gpt-5-codex'));
  assert(!openaiRes.recommendedModels.includes('gpt-image-1'));
  assert(!openaiRes.recommendedModels.includes('gpt-5-chat-latest'));
  console.log('  [PASS] Tier 2 Token Denylist + Allowlist: successfully filters text-only, codex, chat, gpt-4 series, and image models from OpenAI');

  // Test Tier 2 Tilde Prefix Denylist: ~google/gemini... and ~z-ai/glm... filtered
  const tildeJson = {
    data: [
      { id: '~google/gemini-2.5-flash' },
      { id: '~z-ai/glm-4v' },
      { id: 'google/gemini-2.5-flash' }
    ]
  };
  const tildeRes = parseModelList(tildeJson);
  assert.strictEqual(tildeRes.models.length, 3, 'All 3 models preserved in full catalog');
  assert.strictEqual(tildeRes.recommendedModels.length, 1, 'Only clean model recommended');
  assert.strictEqual(tildeRes.recommendedModels[0], 'google/gemini-2.5-flash');
  assert(!tildeRes.recommendedModels.includes('~google/gemini-2.5-flash'), 'Tilde-prefixed Gemini model denied');
  assert(!tildeRes.recommendedModels.includes('~z-ai/glm-4v'), 'Tilde-prefixed GLM model denied');
  console.log('  [PASS] Tier 2 Tilde Denylist: successfully filters ~-prefixed models from recommended');

  // Test Tier 2 Custom Gateway: ciora-vision-free recommended vs ciora-chat-free filtered
  const customGatewayJson = {
    data: [
      { id: 'ciora-vision-free' },
      { id: 'ciora-chat-free' },
      { id: 'ciora-coder' }
    ]
  };
  const customRes = parseModelList(customGatewayJson);
  assert.strictEqual(customRes.models.length, 3, 'All custom gateway models preserved');
  assert.strictEqual(customRes.recommendedModels.length, 1, 'Only ciora-vision-free recommended');
  assert.strictEqual(customRes.recommendedModels[0], 'ciora-vision-free');
  console.log('  [PASS] Tier 2 Custom Gateway: successfully filters chat/coder and recommends vision');

  // Test Tier 4: Fail-Open Safety Guard
  const allFilteredOutJson = {
    data: [
      { id: 'whisper-large-v3' },
      { id: 'tts-hd' }
    ]
  };
  const failOpenRes = parseModelList(allFilteredOutJson);
  assert.strictEqual(failOpenRes.recommendedModels.length, 2, 'Fails open to all models when recommended is empty');
  console.log('  [PASS] Tier 4 Fail-Open: fails open to preserve all models when filtered list is empty');
}

// ==========================================
// TEST GROUP 2: Keyword Quotas Harmonization
// ==========================================
console.log('\n[TEST GROUP 2] Harmonized Keyword Quotas (targetQuota + 5)');
{
  // 1. When targetKeywordCount is 25 (e.g. MiriCanvas)
  const prompt25 = buildPrompt({ platformId: 'miricanvas', targetKeywordCount: 25 });
  assert(prompt25.systemPrompt.includes('EXACTLY 30 keywords'), 'Prompt specifies 30 keywords (25 + 5)');
  assert(prompt25.userInstruction.includes('30 highly relevant microstock tags'), 'Schema instructs 30 keywords');
  console.log('  [PASS] targetKeywordCount: 25 generates exactly 30 keywords with +5 headroom');

  // 2. When targetKeywordCount is 49 (e.g. Adobe Stock or Freepik)
  const prompt49 = buildPrompt({ platformId: 'adobestock', targetKeywordCount: 49 });
  assert(prompt49.systemPrompt.includes('EXACTLY 54 keywords'), 'Prompt specifies 54 keywords (49 + 5)');
  assert(prompt49.userInstruction.includes('54 highly relevant microstock tags'), 'Schema instructs 54 keywords');
  console.log('  [PASS] targetKeywordCount: 49 generates exactly 54 keywords with +5 headroom');

  // 3. When targetKeywordCount is null/omitted (legacy default)
  const promptDefault = buildPrompt({ platformId: 'adobestock' });
  assert(promptDefault.systemPrompt.includes('EXACTLY 80 keywords'), 'Prompt preserves 80 keywords default');
  console.log('  [PASS] omitted targetKeywordCount maintains legacy 80 keywords fallback');

  // 4. Dreamstime maintains 90-100 keywords
  const promptDt = buildPrompt({ platformId: 'dreamstime', targetKeywordCount: 80 });
  assert(promptDt.systemPrompt.includes('between 90 and 100 keywords'), 'Dreamstime keeps 90-100 tags');
  console.log('  [PASS] Dreamstime maintains specialized single-word 90-100 tags calibration');
}

// ==========================================
// TEST GROUP 3: setNativeValue Focus Scoping
// ==========================================
console.log('\n[TEST GROUP 3] Scoped Focus Events in setNativeValue');
{
  class MockElement {
    constructor() {
      this.value = '';
      this.dispatched = [];
    }
    dispatchEvent(event) {
      this.dispatched.push(event.type);
      return true;
    }
  }

  // Without dispatchFocusEvents (default)
  const elDefault = new MockElement();
  setNativeValue(elDefault, 'test-val');
  assert.strictEqual(elDefault.value, 'test-val');
  assert.deepStrictEqual(elDefault.dispatched, ['input', 'change'], 'Default dispatches only input and change');
  console.log('  [PASS] Default setNativeValue dispatches only [input, change] without focus events');

  // With dispatchFocusEvents: true
  const elFocus = new MockElement();
  setNativeValue(elFocus, 'test-val-2', { dispatchFocusEvents: true });
  assert.strictEqual(elFocus.value, 'test-val-2');
  assert.deepStrictEqual(elFocus.dispatched, ['focusin', 'input', 'change', 'blur', 'focusout']);
  console.log('  [PASS] setNativeValue({ dispatchFocusEvents: true }) dispatches full focus cycle');
}

// ==========================================
// TEST GROUP 4: SSRF Blocking & HTTPS Enforcement in fetchImageAsBase64
// ==========================================
console.log('\n[TEST GROUP 4] SSRF Mitigation & Protocol Validation');
{
  // Blocked hosts
  assert(isBlockedHostname('localhost'), 'localhost is blocked');
  assert(isBlockedHostname('127.0.0.1'), '127.0.0.1 is blocked');
  assert(isBlockedHostname('0.0.0.0'), '0.0.0.0 is blocked');
  assert(isBlockedHostname('::1'), '::1 is blocked');
  assert(isBlockedHostname('10.0.0.1'), '10.0.0.1 is blocked');
  assert(isBlockedHostname('172.16.0.1'), '172.16.0.1 is blocked');
  assert(isBlockedHostname('172.31.255.255'), '172.31.255.255 is blocked');
  assert(isBlockedHostname('192.168.1.1'), '192.168.1.1 is blocked');
  assert(isBlockedHostname('169.254.169.254'), 'AWS metadata 169.254.169.254 is blocked');
  assert(isBlockedHostname('server.internal'), '.internal domain is blocked');
  assert(isBlockedHostname('device.local'), '.local domain is blocked');

  // Allowed public hosts
  assert(!isBlockedHostname('images.unsplash.com'), 'Public host is allowed');
  assert(!isBlockedHostname('t3.ftcdn.net'), 'Adobe Stock CDN is allowed');
  assert(!isBlockedHostname('image.shutterstock.com'), 'Shutterstock CDN is allowed');
  console.log('  [PASS] Private IP ranges, localhost, and internal domains strictly blocked');

  // Protocol enforcement
  let errorMsg = '';
  try {
    await fetchImageAsBase64('http://example.com/image.jpg');
  } catch (err) {
    errorMsg = err.message;
  }
  assert(errorMsg.includes('Insecure image protocol'), 'Insecure HTTP protocol is rejected');
  console.log('  [PASS] Plain http:// protocol rejected with Insecure image protocol error');
}

// ==========================================
// TEST GROUP 5: StorageService Defaults
// ==========================================
console.log('\n[TEST GROUP 5] StorageService Defaults & Sync Mirror');
{
  assert(Array.isArray(DEFAULT_CONFIG.providers.gemini.recommendedModels));
  assert.strictEqual(DEFAULT_CONFIG.providers.gemini.showAllModels, false);
  assert(Array.isArray(DEFAULT_CONFIG.providers.openrouter.recommendedModels));
  assert.strictEqual(DEFAULT_CONFIG.providers.openrouter.showAllModels, false);
  console.log('  [PASS] DEFAULT_CONFIG includes recommendedModels: [] and showAllModels: false');
}

console.log('\n------------------------------------------------------------');
console.log('ALL PHASE 2 HARDENING TESTS PASSED SUCCESSFULLY!');
console.log('------------------------------------------------------------');
