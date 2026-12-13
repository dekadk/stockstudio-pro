/**
 * yayimages_popup_forms.test.mjs — Comprehensive test suite for Yay Images Popup Form & Countries Catalog
 *
 * Verifies:
 * 1. YAYIMAGES_COUNTRIES catalog completeness (246 options, exact mapping).
 * 2. PLATFORM_LIMITS constraints for yayimages (min: 8, max: 50).
 * 3. getYayImagesFormHtml rendering (Country dropdown, License/AI select, omission of separate AI toggle).
 * 4. generatePlatformFormHtml integration for yayimages.
 * 5. PLATFORM_DISPLAY_NAMES inclusion of yayimages.
 * 6. Background evaluateTabPlatform recognition of contributors.yayimages.com.
 */

// Minimal node environment browser DOM mock for popup.js module import
if (typeof globalThis.document === 'undefined') {
  globalThis.document = {
    getElementById: (id) => ({
      id,
      addEventListener: () => {},
      options: [],
      classList: { add: () => {}, remove: () => {}, contains: () => false },
      style: {}
    }),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {}
  };
}
if (typeof globalThis.window === 'undefined') {
  globalThis.window = {
    location: { href: '' },
    addEventListener: () => {}
  };
}

import assert from 'assert';
import { YAYIMAGES_COUNTRIES } from '../src/popup/yayimages_countries.js';
import {
  PLATFORM_LIMITS,
  getYayImagesFormHtml,
  generatePlatformFormHtml
} from '../src/popup/platform_forms.js';
import { evaluateTabPlatform } from '../src/background/service_worker.js';

const { PLATFORM_DISPLAY_NAMES } = await import('../src/popup/popup.js');

console.log('--- STARTING YAY IMAGES POPUP FORMS & SETTINGS VERIFICATION ---');

// ==========================================
// TEST GROUP 1: Countries Catalog Integrity
// ==========================================
console.log('\n[TEST GROUP 1] YAYIMAGES_COUNTRIES Integrity');
{
  assert.strictEqual(Array.isArray(YAYIMAGES_COUNTRIES), true, 'YAYIMAGES_COUNTRIES is an array');
  assert.strictEqual(YAYIMAGES_COUNTRIES.length, 246, 'Contains exactly 246 country options');

  // Verify first default option
  assert.deepStrictEqual(
    YAYIMAGES_COUNTRIES[0],
    { id: '', name: 'Not Selected' },
    'First option is { id: "", name: "Not Selected" }'
  );

  // Verify Afghanistan (id "1")
  assert.deepStrictEqual(
    YAYIMAGES_COUNTRIES[1],
    { id: '1', name: 'Afghanistan' },
    'Second option is Afghanistan with id "1"'
  );

  // Verify Indonesia (id "102")
  const indonesia = YAYIMAGES_COUNTRIES.find(c => c.name === 'Indonesia');
  assert(indonesia, 'Indonesia is present in country catalog');
  assert.strictEqual(indonesia.id, '102', 'Indonesia has ID "102"');

  // Verify United States (id "233")
  const unitedStates = YAYIMAGES_COUNTRIES.find(c => c.name === 'United States');
  assert(unitedStates, 'United States is present in country catalog');
  assert.strictEqual(unitedStates.id, '233', 'United States has ID "233"');

  // Verify Zimbabwe (id "245")
  const zimbabwe = YAYIMAGES_COUNTRIES.find(c => c.name === 'Zimbabwe');
  assert(zimbabwe, 'Zimbabwe is present in country catalog');
  assert.strictEqual(zimbabwe.id, '245', 'Zimbabwe has ID "245"');

  console.log('  [PASS] Country catalog contains exactly 246 verified options with exact IDs');
}

// ==========================================
// TEST GROUP 2: Platform Constraints
// ==========================================
console.log('\n[TEST GROUP 2] PLATFORM_LIMITS for Yay Images');
{
  const limits = PLATFORM_LIMITS.yayimages;
  assert(limits, 'PLATFORM_LIMITS has yayimages definition');
  assert.strictEqual(limits.min, 8, 'Min keyword limit is 8');
  assert.strictEqual(limits.max, 50, 'Max keyword limit is 50');
  assert.strictEqual(limits.hint, 'Min 8, Max 50', 'Hint matches standard format');
  console.log('  [PASS] PLATFORM_LIMITS for yayimages correctly configured');
}

// ==========================================
// TEST GROUP 3: Form Template Rendering
// ==========================================
console.log('\n[TEST GROUP 3] getYayImagesFormHtml Template Rendering');
{
  // 1. Default settings rendering
  const defaultHtml = getYayImagesFormHtml({});
  assert(defaultHtml.includes('id="yayimages_countryId"'), 'Contains yayimages_countryId select');
  assert(defaultHtml.includes('id="yayimages_licenseType"'), 'Contains yayimages_licenseType select');
  assert(defaultHtml.includes('value="1" selected'), 'Default licenseType is "1" (Creative RF)');
  assert(!defaultHtml.includes('type="checkbox"'), 'Omit separate AI checkbox toggle');

  // 2. Preselected settings rendering
  const customHtml = getYayImagesFormHtml({
    countryId: '102',
    licenseType: '6'
  });
  assert(customHtml.includes('value="102" selected'), 'Preselects countryId 102 (Indonesia)');
  assert(customHtml.includes('value="6" selected'), 'Preselects licenseType 6 (Generative/AI)');

  // 3. Editorial mode preselected
  const editorialHtml = getYayImagesFormHtml({
    countryId: '233',
    licenseType: '2'
  });
  assert(editorialHtml.includes('value="233" selected'), 'Preselects countryId 233 (United States)');
  assert(editorialHtml.includes('value="2" selected'), 'Preselects licenseType 2 (Editorial)');

  console.log('  [PASS] getYayImagesFormHtml correctly renders country and license options');
}

// ==========================================
// TEST GROUP 4: Full Form Assembly
// ==========================================
console.log('\n[TEST GROUP 4] generatePlatformFormHtml for yayimages');
{
  const fullHtml = generatePlatformFormHtml('yayimages', {
    keywordCount: 45,
    specificKeywords: 'sunset, tropical',
    aiGuidance: 'shot during golden hour',
    countryId: '102',
    licenseType: '1'
  });

  // Universal controls check
  assert(fullHtml.includes('id="keywordCountInput"'), 'Includes keyword count stepper');
  assert(fullHtml.includes('value="45"'), 'Stepper reflects configured keywordCount 45');
  assert(fullHtml.includes('id="specificKeywordsInput"'), 'Includes specific keywords input');
  assert(fullHtml.includes('value="sunset, tropical"'), 'Specific keywords value injected');
  assert(fullHtml.includes('id="aiGuidanceInput"'), 'Includes AI guidance input');
  assert(fullHtml.includes('value="shot during golden hour"'), 'AI guidance value injected');

  // Yay Images specific controls check
  assert(fullHtml.includes('id="yayimages_countryId"'), 'Includes country dropdown');
  assert(fullHtml.includes('id="yayimages_licenseType"'), 'Includes license dropdown');

  console.log('  [PASS] generatePlatformFormHtml successfully integrates universal + specific controls');
}

// ==========================================
// TEST GROUP 5: Display Names & Tab Evaluation
// ==========================================
console.log('\n[TEST GROUP 5] Display Names & Tab Platform Evaluation');
{
  assert.strictEqual(PLATFORM_DISPLAY_NAMES.yayimages, 'Yay Images', 'PLATFORM_DISPLAY_NAMES includes yayimages');

  // Test service worker tab evaluation
  const matchResult = evaluateTabPlatform('https://contributors.yayimages.com/uploads');
  assert.strictEqual(matchResult.isMatched, true, 'Matches contributors.yayimages.com URL');
  assert.strictEqual(matchResult.detectedPlatform, 'yayimages', 'Detected platform is yayimages');
  assert.strictEqual(matchResult.platformDef?.name, 'Yay Images', 'Platform definition name matches');

  const pendingResult = evaluateTabPlatform('https://contributors.yayimages.com/uploads/pending');
  assert.strictEqual(pendingResult.isMatched, true, 'Matches uploads/pending subpath');
  assert.strictEqual(pendingResult.detectedPlatform, 'yayimages');

  const unrelatedResult = evaluateTabPlatform('https://example.com/other');
  assert.strictEqual(unrelatedResult.isMatched, false, 'Does not match unrelated URL');
  assert.strictEqual(unrelatedResult.detectedPlatform, null);

  console.log('  [PASS] Service worker evaluateTabPlatform correctly recognizes Yay Images tabs');
}

console.log('\n--- ALL YAY IMAGES POPUP FORMS TESTS PASSED ---\n');
