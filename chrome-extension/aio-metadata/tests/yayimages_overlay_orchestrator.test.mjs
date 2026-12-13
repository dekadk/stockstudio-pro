/**
 * yayimages_overlay_orchestrator.test.mjs — Comprehensive test suite for Yay Images Overlay HUD & Orchestrator Integration
 *
 * Verifies:
 * 1. PLATFORM_NAMES and PLATFORM_LIMITS registration for yayimages in overlay.js.
 * 2. detectAssetCount() for yayimages (row card query, fallback describe tab regex parser, zero assets).
 * 3. setupAdaptiveQuickForm() adaptive rules (omits/hides #rjAiDeclarationRow for yayimages, clamps limits).
 * 4. saveFormStateToStorage() excludes isAiGenerated for yayimages.
 * 5. AutomationOrchestrator loop 6B integration:
 *    - Passes countryId and licenseType from platformSettings.yayimages.
 *    - Resolves isAiGenerated based on licenseType === '6'.
 *    - Invokes adapter.saveDraft({ signal }, card) per-item.
 *    - Skips bulkSave on completion.
 */

import assert from 'assert';

// Browser globals mock for node environment
if (typeof globalThis.Event === 'undefined') {
  globalThis.Event = class Event {
    constructor(type, init = {}) {
      this.type = type;
      this.bubbles = !!init.bubbles;
      this.cancelable = !!init.cancelable;
    }
  };
}

let mockLocationHref = 'https://contributors.yayimages.com/uploads';
let mockLocationHostname = 'contributors.yayimages.com';

if (typeof globalThis.window === 'undefined') {
  globalThis.window = {
    location: {
      get href() { return mockLocationHref; },
      set href(v) { mockLocationHref = v; },
      get hostname() { return mockLocationHostname; },
      set hostname(v) { mockLocationHostname = v; },
      pathname: '/uploads'
    },
    innerWidth: 1920,
    innerHeight: 1080,
    addEventListener: () => {},
    removeEventListener: () => {}
  };
}

let mockDocumentStore = {};
if (typeof globalThis.document === 'undefined') {
  globalThis.document = {
    querySelector: (sel) => mockDocumentStore[sel] || null,
    querySelectorAll: (sel) => mockDocumentStore[sel] ? [mockDocumentStore[sel]] : [],
    addEventListener: () => {},
    removeEventListener: () => {}
  };
}

if (typeof globalThis.chrome === 'undefined') {
  globalThis.chrome = {
    runtime: {
      getURL: (path) => path,
      sendMessage: (_msg, cb) => { if (cb) cb({ tabId: 101 }); },
      lastError: null
    },
    storage: {
      local: {
        get: (_keys, cb) => { cb({}); },
        set: (_data, cb) => { if (cb) cb(); }
      },
      sync: {
        get: (_keys, cb) => { cb({}); },
        set: (_data, cb) => { if (cb) cb(); }
      },
      onChanged: {
        addListener: () => {},
        removeListener: () => {}
      }
    }
  };
}

import { PLATFORM_NAMES, OverlayHUD } from '../src/overlay/overlay.js';
import { AutomationOrchestrator } from '../src/overlay/AutomationOrchestrator.js';
import { getAdapterForPlatform } from '../src/adapters/index.js';

console.log('--- STARTING YAY IMAGES OVERLAY & ORCHESTRATOR VERIFICATION ---');

// ==========================================
// TEST GROUP 1: Platform Dictionary & Constraints
// ==========================================
console.log('\n[TEST GROUP 1] PLATFORM_NAMES & PLATFORM_LIMITS');
{
  assert.strictEqual(PLATFORM_NAMES.yayimages, 'Yay Images', 'PLATFORM_NAMES includes yayimages');

  const hud = new OverlayHUD();
  hud.platformId = 'yayimages';

  assert.strictEqual(hud.platformId, 'yayimages', 'HUD platformId initialized to yayimages');
  console.log('  [PASS] PLATFORM_NAMES includes yayimages: "Yay Images"');
}

// ==========================================
// TEST GROUP 2: detectAssetCount() for Yay Images
// ==========================================
console.log('\n[TEST GROUP 2] detectAssetCount() Multi-Selector Recognition');
{
  const hud = new OverlayHUD();
  globalThis.window.location.hostname = 'contributors.yayimages.com';

  // Case A: Primary row containers present
  const fakeCard1 = { id: '105564301', querySelector: () => ({ src: 'thumb1.jpg' }) };
  const fakeCard2 = { id: '105564302', querySelector: () => ({ src: 'thumb2.jpg' }) };
  const fakeCard3 = { id: '105564303', querySelector: () => ({ src: 'thumb3.jpg' }) };

  const origQuerySelectorAll = globalThis.document.querySelectorAll;
  const origQuerySelector = globalThis.document.querySelector;

  globalThis.document.querySelectorAll = (sel) => {
    if (sel.includes('div.w-full.my-3 > div[id]')) {
      return [fakeCard1, fakeCard2, fakeCard3];
    }
    return [];
  };

  const resA = hud.detectAssetCount();
  assert.strictEqual(resA.count, 3, 'Detects 3 assets from row cards');
  assert.strictEqual(resA.label, '3 Assets Found', 'Label formats correctly for 3 assets');

  // Case B: No row cards in DOM, but Describe tab has text "Describe (5)"
  globalThis.document.querySelectorAll = () => [];
  globalThis.document.querySelector = (sel) => {
    if (sel.includes('uploads/describe')) {
      return { textContent: 'Describe (5)' };
    }
    return null;
  };

  const resB = hud.detectAssetCount();
  assert.strictEqual(resB.count, 5, 'Extracts count 5 from Describe tab text');
  assert.strictEqual(resB.label, '5 Assets Found', 'Label formats correctly for 5 assets');

  // Case C: Describe tab has "Describe (0)"
  globalThis.document.querySelector = (sel) => {
    if (sel.includes('uploads/describe')) {
      return { textContent: 'Describe (0)' };
    }
    return null;
  };

  const resC = hud.detectAssetCount();
  assert.strictEqual(resC.count, 0, 'Detects 0 count when Describe tab has 0');
  assert.strictEqual(resC.label, '0 Assets Detected', 'Label indicates 0 Assets Detected');

  // Case D: Single asset
  globalThis.document.querySelector = (sel) => {
    if (sel.includes('uploads/describe')) {
      return { textContent: 'Describe (1)' };
    }
    return null;
  };
  const resD = hud.detectAssetCount();
  assert.strictEqual(resD.count, 1, 'Detects 1 asset');
  assert.strictEqual(resD.label, '1 Asset Found', 'Label is singular "1 Asset Found"');

  // Case E: MiriCanvas virtualized grid count calculation (50 at a Time vs last page remainder, skipping "Registration Date" TN-5f84)
  globalThis.window.location.hostname = 'designhub.miricanvas.com';
  globalThis.document.querySelectorAll = (sel) => {
    if (sel.includes('TU-5eb5')) {
      // Only 35 mounted in virtualized DOM
      return Array.from({ length: 35 }, () => ({}));
    }
    if (sel.includes('TN-5f84')) {
      return [{ textContent: 'Registration Date' }, { textContent: '50 at a Time' }];
    }
    return [];
  };
  let mockMiriPage = '1';
  globalThis.document.querySelector = (sel) => {
    if (sel.includes('CS-0154')) return { textContent: '284 Contents in Total' };
    if (sel.includes('TN-5f84')) return { textContent: 'Registration Date' };
    if (sel.includes('PD-1736')) return { value: mockMiriPage };
    if (sel.includes('PT-308f')) return { textContent: '/ 6' };
    return null;
  };
  const resMiriPage1 = hud.detectAssetCount();
  assert.strictEqual(resMiriPage1.count, 50, 'MiriCanvas detectAssetCount returns 50 on page 1 despite 35 mounted cards');
  assert.strictEqual(resMiriPage1.label, '50 Assets Found', 'MiriCanvas label shows 50 Assets Found');

  mockMiriPage = '6';
  const resMiriPage6 = hud.detectAssetCount();
  assert.strictEqual(resMiriPage6.count, 34, 'MiriCanvas detectAssetCount returns 34 on last page 6 of 284 items');

  // Restore document & hostname
  globalThis.window.location.hostname = 'contributors.yayimages.com';
  globalThis.document.querySelectorAll = origQuerySelectorAll;
  globalThis.document.querySelector = origQuerySelector;
  console.log('  [PASS] detectAssetCount() correctly scans rows, parses Describe tab count, and computes MiriCanvas virtualized page count');
}

// ==========================================
// TEST GROUP 3: setupAdaptiveQuickForm() for Yay Images
// ==========================================
console.log('\n[TEST GROUP 3] setupAdaptiveQuickForm() Adaptive Visibility');
{
  const hud = new OverlayHUD();
  const mockAiRow = { style: { display: '' } };
  const mockInputCount = { min: '', max: '', value: '' };
  const mockHintEl = { textContent: '' };
  const mockWarningBanner = { style: { display: '' } };

  hud.shadow = {
    querySelector: (sel) => {
      if (sel === '#rjAiDeclarationRow') return mockAiRow;
      if (sel === '#rjInputKeywordCount') return mockInputCount;
      if (sel === '#rjKeywordLimitHint') return mockHintEl;
      if (sel === '#rjHudWarningBanner') return mockWarningBanner;
      return null;
    }
  };

  // Test 1: For Yay Images, AI declaration row must be hidden
  hud.platformId = 'yayimages';
  hud.setupAdaptiveQuickForm();

  assert.strictEqual(mockAiRow.style.display, 'none', '#rjAiDeclarationRow is hidden for yayimages');
  assert.strictEqual(mockInputCount.min, '8', 'Keyword count min is set to 8');
  assert.strictEqual(mockInputCount.max, '50', 'Keyword count max is set to 50');
  assert.strictEqual(mockHintEl.textContent, 'Min 8, Max 50', 'Hint text matches Min 8, Max 50');

  // Test 2: For Adobe Stock, AI declaration row must be visible
  hud.platformId = 'adobestock';
  hud.setupAdaptiveQuickForm();
  assert.strictEqual(mockAiRow.style.display, 'flex', '#rjAiDeclarationRow is flex for adobestock');

  // Test 3: For Shutterstock, AI declaration row is hidden
  hud.platformId = 'shutterstock';
  hud.setupAdaptiveQuickForm();
  assert.strictEqual(mockAiRow.style.display, 'none', '#rjAiDeclarationRow is hidden for shutterstock');

  console.log('  [PASS] setupAdaptiveQuickForm() hides AI declaration switch and sets 8-50 limits');
}

// ==========================================
// TEST GROUP 4: saveFormStateToStorage() Excludes isAiGenerated
// ==========================================
console.log('\n[TEST GROUP 4] saveFormStateToStorage() Guard for Yay Images');
{
  const hud = new OverlayHUD();
  hud.platformId = 'yayimages';

  let savedConfig = null;
  const mockLocalStore = {
    get: (_k, cb) => {
      cb({
        platformSettings: {
          yayimages: {
            keywordCount: 50,
            specificKeywords: '',
            aiGuidance: '',
            countryId: '102',
            licenseType: '6'
          }
        }
      });
    },
    set: (data, cb) => {
      savedConfig = data;
      if (cb) cb();
    }
  };

  const origChromeStorage = globalThis.chrome.storage;
  globalThis.chrome.storage = {
    local: mockLocalStore,
    sync: null
  };

  hud.shadow = {
    querySelector: (sel) => {
      if (sel === '#rjInputKeywordCount') return { value: '45' };
      if (sel === '#rjInputSpecificKeywords') return { value: 'nature, forest' };
      if (sel === '#rjInputAiGuidance') return { value: 'morning dew' };
      if (sel === '#rjToggleAiDeclaration') return { checked: true };
      return null;
    }
  };

  hud.saveFormStateToStorage();

  // Wait for debounce timer (300ms)
  await new Promise(r => setTimeout(r, 350));

  assert(savedConfig, 'Config was saved to storage');
  const yaySettings = savedConfig.platformSettings.yayimages;
  assert.strictEqual(yaySettings.keywordCount, 45, 'keywordCount saved');
  assert.strictEqual(yaySettings.specificKeywords, 'nature, forest', 'specificKeywords saved');
  assert.strictEqual(yaySettings.aiGuidance, 'morning dew', 'aiGuidance saved');
  assert.strictEqual(yaySettings.countryId, '102', 'Preserves countryId');
  assert.strictEqual(yaySettings.licenseType, '6', 'Preserves licenseType');
  assert.strictEqual(yaySettings.isAiGenerated, undefined, 'Does NOT inject isAiGenerated property');

  globalThis.chrome.storage = origChromeStorage;
  console.log('  [PASS] saveFormStateToStorage() protects yayimages config without polluting isAiGenerated');
}

// ==========================================
// TEST GROUP 5: AutomationOrchestrator Execution Integration
// ==========================================
console.log('\n[TEST GROUP 5] AutomationOrchestrator Loop 6B Integration for Yay Images');
{
  const fakeCard = {
    id: '105564306',
    querySelector: () => ({ src: 'https://thumbnails.yayimages.com/test.jpg' })
  };

  const calls = {
    prepareAutomation: 0,
    selectCard: 0,
    waitForEditorReady: 0,
    getThumbnailUrl: 0,
    fillMetadata: [],
    saveDraft: [],
    bulkSave: 0
  };

  const realAdapter = getAdapterForPlatform('yayimages');
  const origMethods = {
    getAssetCards: realAdapter.getAssetCards,
    prepareAutomation: realAdapter.prepareAutomation,
    selectCard: realAdapter.selectCard,
    waitForEditorReady: realAdapter.waitForEditorReady,
    getThumbnailUrl: realAdapter.getThumbnailUrl,
    fillMetadata: realAdapter.fillMetadata,
    saveDraft: realAdapter.saveDraft
  };

  realAdapter.getAssetCards = () => [fakeCard];
  realAdapter.prepareAutomation = async () => {
    calls.prepareAutomation++;
    return true;
  };
  realAdapter.selectCard = async (c) => {
    calls.selectCard++;
  };
  realAdapter.waitForEditorReady = async (c, timeout) => {
    calls.waitForEditorReady++;
    return true;
  };
  realAdapter.getThumbnailUrl = (c) => {
    calls.getThumbnailUrl++;
    return 'https://thumbnails.yayimages.com/test.jpg';
  };
  realAdapter.fillMetadata = async (sanitized, platformOptions, card) => {
    calls.fillMetadata.push({ sanitized, platformOptions, card });
    return true;
  };
  realAdapter.saveDraft = async (opts, card) => {
    calls.saveDraft.push({ opts, card });
    return true;
  };

  const mockHud = {
    platformId: 'yayimages',
    platformName: 'Yay Images',
    isAutomationRunning: false,
    isStopping: false,
    isCardProcessing: false,
    currentConfig: {
      activeProvider: 'gemini',
      providers: {
        gemini: {
          name: 'Google Gemini',
          baseUrl: 'https://example.com',
          apiKey: 'test-key',
          selectedModel: 'gemini-2.5-flash',
          models: ['gemini-2.5-flash']
        }
      },
      platformSettings: {
        yayimages: {
          keywordCount: 40,
          specificKeywords: 'summer, beach',
          aiGuidance: 'shot on sunny day',
          countryId: '102',
          licenseType: '6' // Generative AI declaration
        }
      }
    },
    shadow: {
      querySelector: (sel) => {
        if (sel === '#rjInputKeywordCount') return { value: '40' };
        if (sel === '#rjInputSpecificKeywords') return { value: 'summer, beach' };
        if (sel === '#rjInputAiGuidance') return { value: 'shot on sunny day' };
        if (sel === '#rjToggleAiDeclaration') return { checked: false };
        if (sel === '#rjProgressFill') return { style: { width: '' } };
        if (sel === '#rjAssetCountText') return { textContent: '' };
        if (sel === '#rjPillStatus') return { innerHTML: '', title: '' };
        if (sel === '#rjAutomationBadge') return { classList: { add: () => {}, remove: () => {} } };
        return null;
      }
    },
    isProviderReady: () => true,
    setStatusBadge: () => {},
    updateAutomationUI: () => {},
    updateHudSupportProgress: () => {},
    syncFromStorage: async () => {},
    _cooldownMin: 10,
    _completionWait: 10
  };

  const orchestrator = new AutomationOrchestrator(mockHud);

  // Mock _generateMetadataWithRetry to return fixed metadata
  orchestrator._generateMetadataWithRetry = async (params) => {
    return {
      title: 'Sunny tropical beach with turquoise ocean water.',
      description: 'Clear sunny sky above tropical shore with calm blue water.',
      keywords: ['summer', 'beach', 'tropical', 'ocean', 'vacation', 'sea', 'sand', 'sky']
    };
  };

  // Temporarily replace getAdapterForUrl and getAdapterForPlatform
  const origWindowHref = globalThis.window.location.href;
  globalThis.window.location.href = 'https://contributors.yayimages.com/uploads';

  // Run execution
  await orchestrator._runExecution(0);

  // Assertions on orchestrator workflow for Yay Images:
  assert.strictEqual(calls.prepareAutomation, 1, 'Called prepareAutomation once before processing');
  assert.strictEqual(calls.selectCard, 1, 'Called selectCard for the asset card');
  assert.strictEqual(calls.waitForEditorReady, 1, 'Called waitForEditorReady');
  assert.strictEqual(calls.getThumbnailUrl, 1, 'Extracted thumbnail URL');
  assert.strictEqual(calls.fillMetadata.length, 1, 'Called fillMetadata once');

  const fillCall = calls.fillMetadata[0];
  assert.strictEqual(fillCall.card, fakeCard, 'Passed card element to fillMetadata');
  assert.strictEqual(fillCall.platformOptions.countryId, '102', 'Passed countryId "102" in platformOptions');
  assert.strictEqual(fillCall.platformOptions.licenseType, '6', 'Passed licenseType "6" in platformOptions');
  assert.strictEqual(fillCall.platformOptions.isAiGenerated, true, 'Computed isAiGenerated === true because licenseType is "6"');

  // Verify per-item saveDraft
  assert.strictEqual(calls.saveDraft.length, 1, 'Called saveDraft once per-item in loop 6B');
  assert.strictEqual(calls.saveDraft[0].card, fakeCard, 'Passed card element to saveDraft');

  // Verify bulkSave was NOT called (no bulkSave in YayImagesAdapter)
  assert.strictEqual(calls.bulkSave, 0, 'Did not call bulkSave (per-item saving used)');

  // Test Case 2: Non-AI asset (licenseType: '1')
  mockHud.currentConfig.platformSettings.yayimages.licenseType = '1';
  calls.fillMetadata = [];
  calls.saveDraft = [];

  await orchestrator._runExecution(0);

  assert.strictEqual(calls.fillMetadata.length, 1);
  assert.strictEqual(calls.fillMetadata[0].platformOptions.licenseType, '1');
  assert.strictEqual(calls.fillMetadata[0].platformOptions.isAiGenerated, false, 'Computed isAiGenerated === false because licenseType is "1"');
  assert.strictEqual(calls.saveDraft.length, 1, 'Called saveDraft for non-AI asset');

  // Test Case 3: Skip already-filled asset to save API tokens
  const filledCard = { id: '222333' };
  const unfilledCard = { id: '444555' };
  realAdapter.getAssetCards = () => [filledCard, unfilledCard];
  realAdapter.hasExistingMetadata = (c) => c === filledCard;
  let aiCallCount = 0;
  orchestrator._generateMetadataWithRetry = async () => {
    aiCallCount++;
    return {
      title: 'Unfilled card title.',
      description: 'Unfilled card description.',
      keywords: ['tag1', 'tag2', 'tag3', 'tag4', 'tag5', 'tag6', 'tag7', 'tag8']
    };
  };
  let lastCountLabel = '';
  const origShadowQuery = mockHud.shadow.querySelector;
  const countElMock = { textContent: '' };
  mockHud.shadow.querySelector = (sel) => {
    if (sel === '#rjAssetCountText') return countElMock;
    return origShadowQuery(sel);
  };
  calls.fillMetadata = [];
  calls.saveDraft = [];
  calls.getThumbnailUrl = 0;

  await orchestrator._runExecution(0);

  assert.strictEqual(aiCallCount, 1, 'Skips AI metadata generation on already-filled card (saves tokens)');
  assert.strictEqual(calls.getThumbnailUrl, 1, 'Extracts thumbnail only for unfilled card');
  assert.strictEqual(calls.fillMetadata.length, 1, 'Calls fillMetadata only for unfilled card');
  assert.strictEqual(calls.fillMetadata[0].card, unfilledCard, 'Processes only the unfilled card');
  assert.strictEqual(calls.saveDraft.length, 1, 'Calls saveDraft only for unfilled card');
  assert.ok(countElMock.textContent.includes('1 skipped'), `Completion label reports skipped count (got: "${countElMock.textContent}")`);

  // Restore original adapter methods
  Object.assign(realAdapter, origMethods);

  globalThis.window.location.href = origWindowHref;
  console.log('  [PASS] AutomationOrchestrator successfully executes Yay Images loop with per-item save & AI resolution');
}

console.log('\n--- ALL YAY IMAGES OVERLAY & ORCHESTRATOR TESTS PASSED ---\n');
