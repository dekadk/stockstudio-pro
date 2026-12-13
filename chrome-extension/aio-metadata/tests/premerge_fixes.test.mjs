/**
 * Verification test for Phase 1 Pre-Merge Remediations & Force Stop UX
 */
import assert from 'node:assert/strict';
import { isFatalAiError } from '../src/overlay/AutomationOrchestrator.js';
import { DreamstimeAdapter } from '../src/adapters/DreamstimeAdapter.js';
import { StorageService, DEFAULT_CONFIG } from '../src/services/StorageService.js';
import { buildProviderRequestParams } from '../src/background/service_worker.js';

console.log('--- STARTING PRE-MERGE FIXES TEST SUITE ---');

// Test 1: Fatal Circuit Breaker Classification
console.log('\n[TEST 1] isFatalAiError classification');
assert.equal(isFatalAiError(new Error('401 Unauthorized - Invalid API key')), true, '401 should be fatal');
assert.equal(isFatalAiError({ status: 401, message: 'Unauthorized' }), true, 'status 401 should be fatal');
assert.equal(isFatalAiError(new Error('404 Model not found')), true, '404 should be fatal');
assert.equal(isFatalAiError(new Error('Model does not support vision / multimodal inputs')), true, 'vision error should be fatal');

// Transient errors should NOT be fatal
assert.equal(isFatalAiError(new Error('429 Too Many Requests')), false, '429 rate limit must NOT be fatal');
assert.equal(isFatalAiError({ status: 429, message: 'Rate limit reached' }), false, 'status 429 must NOT be fatal');
assert.equal(isFatalAiError(new Error('500 Internal Server Error')), false, '500 must NOT be fatal');
assert.equal(isFatalAiError(new Error('503 Service Unavailable')), false, '503 must NOT be fatal');
assert.equal(isFatalAiError(new Error('Network request timed out')), false, 'timeout must NOT be fatal');
console.log('  [PASS] isFatalAiError accurately distinguishes fatal from transient errors');

// Test 2: Gemini API Key in URL Query Parameter
console.log('\n[TEST 2] Gemini buildProviderRequestParams URL check');
const geminiParams = buildProviderRequestParams({
  provider: {
    id: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/'
  },
  activeKey: 'AIzaSyFakeKey123',
  payload: { model: 'models/gemini-2.5-flash', messages: [] }
});
assert.equal(geminiParams.endpointUrl.includes('?key='), false, 'Gemini endpoint URL must not contain query param ?key=');
assert.equal(geminiParams.headers['Authorization'], 'Bearer AIzaSyFakeKey123', 'Bearer header must be set');
assert.equal(geminiParams.headers['x-goog-api-key'], 'AIzaSyFakeKey123', 'x-goog-api-key header must be set');
console.log('  [PASS] Gemini endpoint URL omits query parameter ?key= and uses authorization headers');

// Test 3: DreamstimeAdapter prepareAutomation Reset
console.log('\n[TEST 3] DreamstimeAdapter prepareAutomation reset');
const dt = new DreamstimeAdapter();
dt.processedAssetIds.add('1234567');
dt.firstAssetId = '1234567';
assert.equal(dt.processedAssetIds.size, 1);
dt.prepareAutomation();
assert.equal(dt.processedAssetIds.size, 0, 'prepareAutomation must clear processedAssetIds');
assert.equal(dt.firstAssetId, null, 'prepareAutomation must reset firstAssetId to null');
console.log('  [PASS] DreamstimeAdapter prepareAutomation resets singleton state');

// Test 4: StorageService Schema Version & Migration
console.log('\n[TEST 4] StorageService Schema Version 5');
assert.equal(DEFAULT_CONFIG._schemaVersion, 5, 'DEFAULT_CONFIG._schemaVersion must be 5');

const migrated = StorageService._processLoadedConfig({
  _schemaVersion: 4,
  platformSettings: {
    dreamstime: {
      keywordCount: 70
    }
  }
});
assert.equal(migrated._schemaVersion, 5, 'Migrated schema version must be 5');
assert.equal(migrated.platformSettings.dreamstime.keywordCount, 80, 'Legacy Dreamstime keywordCount 70 must be migrated to 80');
console.log('  [PASS] StorageService schema 5 migration upgrades legacy Dreamstime keywordCount to 80');

console.log('\n--- ALL PRE-MERGE FIXES VERIFIED SUCCESSFULLY ---');
