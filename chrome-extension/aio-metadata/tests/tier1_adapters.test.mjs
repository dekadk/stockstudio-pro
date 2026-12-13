/**
 * Test Suite for Tier 1 Platform Adapters
 * Validates AdobeStockAdapter and ShutterstockAdapter implementations:
 * - AdobeStockAdapter: Spectrum prototype setter, 21 numeric category IDs, AI & fictional release checkboxes, language select, bulk save.
 * - ShutterstockAdapter: MUI prototype setter, Photo/Video categories, editorial prefix, chip Enter simulation, spelling warning approval, bulk save.
 */

import { AdobeStockAdapter, ADOBE_LANGUAGE_MAP } from '../src/adapters/AdobeStockAdapter.js';
import { ShutterstockAdapter, resolveShutterstockCategoryId } from '../src/adapters/ShutterstockAdapter.js';
import { BaseAdapter } from '../src/adapters/BaseAdapter.js';

let passed = 0;
let failed = 0;

function assert(condition, message) {
  if (condition) {
    console.log(`  [PASS] ${message}`);
    passed++;
  } else {
    console.error(`  [FAIL] ${message}`);
    failed++;
  }
}

// ---------------------------------------------------------------------------
// Mock DOM Infrastructure
// ---------------------------------------------------------------------------

if (typeof globalThis.Event === 'undefined') {
  globalThis.Event = class Event {
    constructor(type, init = {}) {
      this.type = type;
      this.bubbles = !!init.bubbles;
      this.cancelable = !!init.cancelable;
    }
  };
}

if (typeof globalThis.KeyboardEvent === 'undefined') {
  globalThis.KeyboardEvent = class KeyboardEvent extends globalThis.Event {
    constructor(type, init = {}) {
      super(type, init);
      this.key = init.key || '';
      this.code = init.code || '';
      this.keyCode = init.keyCode || 0;
      this.which = init.which || 0;
    }
  };
}

if (typeof globalThis.MouseEvent === 'undefined') {
  globalThis.MouseEvent = class MouseEvent extends globalThis.Event {
    constructor(type, init = {}) {
      super(type, init);
      this.view = init.view || null;
    }
  };
}

class MockElement {
  constructor(tagName = 'div', attrs = {}) {
    this.tagName = tagName.toUpperCase();
    this.attributes = { ...attrs };
    this._value = attrs.value || '';
    this.checked = attrs.checked || false;
    this.disabled = attrs.disabled || false;
    this.textContent = attrs.textContent || '';
    this.dataset = { ...attrs.dataset };
    this.children = [];
    this.eventsDispatched = [];
    this.clickCount = 0;
    this.focusCount = 0;
  }

  get src() {
    return this.attributes.src;
  }

  set src(val) {
    this.attributes.src = val;
  }

  getAttribute(name) {
    return this.attributes[name] ?? null;
  }

  setAttribute(name, val) {
    this.attributes[name] = String(val);
  }

  hasAttribute(name) {
    return name in this.attributes;
  }

  click() {
    this.clickCount++;
    if (this.attributes.type === 'radio') {
      this.checked = true;
    } else if (this.attributes.type === 'checkbox') {
      this.checked = !this.checked;
    }
    this.dispatchEvent(new globalThis.MouseEvent('click', { bubbles: true }));
  }

  focus() {
    this.focusCount++;
  }

  dispatchEvent(ev) {
    this.eventsDispatched.push(ev);
    return true;
  }

  appendChild(child) {
    child.parentElement = this;
    child.parent = this;
    this.children.push(child);
    return child;
  }

  querySelector(selector) {
    const list = this.querySelectorAll(selector);
    return list.length > 0 ? list[0] : null;
  }

  querySelectorAll(selector) {
    const results = [];
    const parts = selector.split(',').map((s) => s.trim());

    const matchesAtom = (el, atom) => {
      // ID selector e.g. #content-keywords-ui-textarea
      if (atom.startsWith('#')) {
        const id = atom.slice(1);
        return el.getAttribute('id') === id;
      }

      // Attribute selector or tag with attributes e.g. input[name="category"], [data-t="..."], etc.
      if (atom.includes('[')) {
        const tagMatch = atom.match(/^([a-zA-Z0-9_\-]+)?/);
        const tag = tagMatch && tagMatch[1] ? tagMatch[1] : null;
        if (tag && el.tagName !== tag.toUpperCase()) return false;

        const attrRegex = /\[([a-zA-Z0-9_\-]+)(?:([*^$]?=)"([^"]*)")?\]/g;
        let match;
        let matchedAny = false;
        while ((match = attrRegex.exec(atom)) !== null) {
          matchedAny = true;
          const [, attrName, op, expectedVal] = match;
          const actualVal = el.getAttribute(attrName);
          if (actualVal === null) return false;
          if (expectedVal !== undefined) {
            if (op === '^=' && !actualVal.startsWith(expectedVal)) return false;
            if (op === '$=' && !actualVal.endsWith(expectedVal)) return false;
            if (op === '*=' && !actualVal.includes(expectedVal)) return false;
            if ((!op || op === '=') && actualVal !== expectedVal) return false;
          }
        }
        return matchedAny;
      }

      // Class selector e.g. div.upload-tile or .upload-tile
      if (atom.includes('.')) {
        const [t, ...classes] = atom.split('.');
        if (t && el.tagName !== t.toUpperCase()) return false;
        const elClasses = (el.getAttribute('class') || '').split(/\s+/);
        return classes.every((c) => elClasses.includes(c));
      }

      // Tag name selector e.g. img, textarea, select, button
      if (/^[a-zA-Z0-9_\-]+$/.test(atom)) {
        return el.tagName === atom.toUpperCase();
      }

      return false;
    };

    const matchesSingle = (el, sel) => {
      const tokens = sel.trim().split(/\s+/);
      if (tokens.length === 1) {
        return matchesAtom(el, tokens[0]);
      }

      if (!matchesAtom(el, tokens[tokens.length - 1])) {
        return false;
      }

      let current = el.parentElement || el.parent;
      let tokenIdx = tokens.length - 2;
      while (current && tokenIdx >= 0) {
        if (matchesAtom(current, tokens[tokenIdx])) {
          tokenIdx--;
        }
        current = current.parentElement || current.parent;
      }
      return tokenIdx < 0;
    };

    const traverse = (node) => {
      for (const p of parts) {
        if (matchesSingle(node, p)) {
          if (!results.includes(node)) results.push(node);
          break;
        }
      }
      for (const c of node.children) {
        traverse(c);
      }
    };

    for (const c of this.children) {
      traverse(c);
    }

    return results;
  }
}

class MockHTMLInputElement extends MockElement {
  constructor(attrs = {}) {
    super('input', attrs);
  }
  get value() {
    return this._value;
  }
  set value(v) {
    this._value = v;
  }
}
Object.defineProperty(MockHTMLInputElement.prototype, 'value', {
  get() { return this._value; },
  set(v) { this._value = v; },
  configurable: true
});
globalThis.HTMLInputElement = MockHTMLInputElement;

class MockHTMLTextAreaElement extends MockElement {
  constructor(attrs = {}) {
    super('textarea', attrs);
  }
  get value() {
    return this._value;
  }
  set value(v) {
    this._value = v;
  }
}
Object.defineProperty(MockHTMLTextAreaElement.prototype, 'value', {
  get() { return this._value; },
  set(v) { this._value = v; },
  configurable: true
});
globalThis.HTMLTextAreaElement = MockHTMLTextAreaElement;

class MockHTMLSelectElement extends MockElement {
  constructor(attrs = {}) {
    super('select', attrs);
  }
  get value() {
    return this._value;
  }
  set value(v) {
    this._value = v;
  }
}
Object.defineProperty(MockHTMLSelectElement.prototype, 'value', {
  get() { return this._value; },
  set(v) { this._value = v; },
  configurable: true
});
globalThis.HTMLSelectElement = MockHTMLSelectElement;

class MockDocument extends MockElement {
  constructor() {
    super('#document');
    this.body = new MockElement('body');
    this.children.push(this.body);
  }

  createElement(tagName) {
    if (tagName.toLowerCase() === 'input') return new MockHTMLInputElement();
    if (tagName.toLowerCase() === 'textarea') return new MockHTMLTextAreaElement();
    if (tagName.toLowerCase() === 'select') return new MockHTMLSelectElement();
    return new MockElement(tagName);
  }
}

console.log('--- STARTING TIER 1 PLATFORM ADAPTERS TEST SUITE ---\n');

// =========================================================================
// TEST GROUP 1: AdobeStockAdapter
// =========================================================================
console.log('[TEST GROUP 1] AdobeStockAdapter Verification');

const adobe = new AdobeStockAdapter();

// 1A. Identity & Inheritance
assert(adobe.platformId === 'adobestock', 'adobe.platformId === "adobestock"');
assert(adobe.platformName === 'Adobe Stock', 'adobe.platformName === "Adobe Stock"');
assert(adobe instanceof BaseAdapter, 'AdobeStockAdapter extends BaseAdapter');

// 1B. isMatch URL Matching
assert(adobe.isMatch('https://contributor.stock.adobe.com/en/uploads') === true, 'Matches contributor.stock.adobe.com');
assert(adobe.isMatch('https://stock.adobe.com/contributor/dashboard') === true, 'Matches stock.adobe.com');
assert(adobe.isMatch('https://submit.shutterstock.com/portfolio') === false, 'Does not match submit.shutterstock.com');
assert(adobe.isMatch('https://www.freepik.com/contributor') === false, 'Does not match freepik.com');
assert(adobe.isMatch(null) === false, 'Safely returns false for null URL');
assert(adobe.isMatch(123) === false, 'Safely returns false for numeric URL');

// 1C. Language Map
assert(ADOBE_LANGUAGE_MAP['en'] === '1', 'ADOBE_LANGUAGE_MAP maps "en" to "1"');
assert(ADOBE_LANGUAGE_MAP['japanese'] === '9', 'ADOBE_LANGUAGE_MAP maps "japanese" to "9"');
assert(ADOBE_LANGUAGE_MAP['de'] === '4', 'ADOBE_LANGUAGE_MAP maps "de" to "4"');
assert(ADOBE_LANGUAGE_MAP['fr'] === '2', 'ADOBE_LANGUAGE_MAP maps "fr" to "2"');
assert(ADOBE_LANGUAGE_MAP['korean'] === '14', 'ADOBE_LANGUAGE_MAP maps "korean" to "14"');

// Set up mock document for Adobe Stock
const docAdobe = new MockDocument();
globalThis.document = docAdobe;

// 1D. getAssetCards & getThumbnailUrl
const tile1 = new MockElement('div', { class: 'upload-tile', 'data-t': 'upload-tile' });
const tileImg1 = new MockElement('img', { class: 'upload-tile__thumbnail', src: 'https://as.ftcdn.net/thumb1.jpg' });
tile1.appendChild(tileImg1);

const tile2 = new MockElement('div', { class: 'upload-tile' });
const tileImg2 = new MockElement('img', { dataset: { src: 'https://as.ftcdn.net/thumb2.jpg' } });
tile2.appendChild(tileImg2);

docAdobe.body.appendChild(tile1);
docAdobe.body.appendChild(tile2);

const cards = adobe.getAssetCards();
assert(cards.length === 2, `getAssetCards returned 2 upload tiles (found: ${cards.length})`);
assert(adobe.getThumbnailUrl(tile1) === 'https://as.ftcdn.net/thumb1.jpg', 'getThumbnailUrl extracts direct src');
assert(adobe.getThumbnailUrl(tile2) === 'https://as.ftcdn.net/thumb2.jpg', 'getThumbnailUrl extracts dataset.src fallback');
assert(adobe.getThumbnailUrl(null) === null, 'getThumbnailUrl returns null for null card');

// 1E. selectCard
let cardClicked = false;
tile1.click = () => { cardClicked = true; };
adobe.selectCard(tile1);
assert(cardClicked === true, 'selectCard triggered element.click()');

// 1F. waitForEditorReady & clearMetadata
const titleTextarea = new MockHTMLTextAreaElement({
  'data-t': 'asset-title-content-tagger',
  name: 'title',
  value: 'Old Stale Title'
});
const kwTextarea = new MockHTMLTextAreaElement({
  id: 'content-keywords-ui-textarea',
  name: 'keywordsUITextArea',
  value: 'old, tags, stale'
});
docAdobe.body.appendChild(titleTextarea);
docAdobe.body.appendChild(kwTextarea);

const readyResult = await adobe.waitForEditorReady(tile1, 100);
assert(readyResult === true, 'waitForEditorReady resolved true when title textarea is present');

const cleared = await adobe.clearMetadata();
assert(cleared === true, 'clearMetadata returned true');
assert(titleTextarea.value === '', 'clearMetadata emptied title textarea');
assert(kwTextarea.value === '', 'clearMetadata emptied keywords textarea');

// 1G. fillMetadata (Commercial mode, AI declaration, Language, 21 Category ID, 49 Tags)
const catSelect = new MockHTMLSelectElement({ name: 'category', value: '10001' });
const aiCheckbox = new MockHTMLInputElement({
  id: 'content-tagger-generative-ai-checkbox',
  type: 'checkbox',
  checked: false
});
const propCheckbox = new MockHTMLInputElement({
  id: 'content-tagger-generative-ai-property-release-checkbox',
  type: 'checkbox',
  checked: false
});
const langSelect = new MockHTMLSelectElement({ name: 'language', value: '1' });
const editorialCheckbox = new MockHTMLInputElement({
  'data-t': 'content-tagger-illustrative-editorial-checkbox',
  type: 'checkbox',
  checked: true // simulated accidental check
});

docAdobe.body.appendChild(catSelect);
docAdobe.body.appendChild(aiCheckbox);
docAdobe.body.appendChild(propCheckbox);
docAdobe.body.appendChild(langSelect);
docAdobe.body.appendChild(editorialCheckbox);

const testMetadataAdobe = {
  title: 'Futuristic Cyberpunk Skyline with Neon Holograms at Night',
  category: 10927, // Technology
  keywords: Array.from({ length: 60 }, (_, i) => `techtag${i + 1}`)
};

const fillRes = await adobe.fillMetadata(testMetadataAdobe, {
  isAiGenerated: true,
  language: 'ja'
});

assert(fillRes === true, 'fillMetadata returned true');
assert(titleTextarea.value === testMetadataAdobe.title, 'Single-string title injected directly');
assert(catSelect.value === '10927', 'Category ID set to 10927 (Technology)');
assert(aiCheckbox.checked === true, 'Generative AI checkbox checked');
assert(propCheckbox.checked === true, 'Fictional people/property release checkbox automatically checked');
assert(langSelect.value === '9', 'Language mapped to Japanese ("9")');
assert(editorialCheckbox.checked === false, 'Commercial mode ensured illustrative editorial is unchecked');

const kwTags = kwTextarea.value.split(', ');
assert(kwTags.length === 49, `Keywords clamped to exactly 49 tags (found: ${kwTags.length})`);
assert(kwTags[0] === 'techtag1', 'First keyword tag matches');
assert(kwTags[48] === 'techtag49', '49th keyword tag matches');

// 1H. bulkSave Strategy
const selectAllCheckbox = new MockHTMLInputElement({
  'data-t': 'select-all-checkbox',
  type: 'checkbox',
  checked: false
});
const noReleaseRadio = new MockHTMLInputElement({
  name: 'hasReleases',
  value: 'no',
  type: 'radio',
  checked: false
});
const saveWorkBtn = new MockElement('button', {
  'data-t': 'save-work',
  class: 'button button--action',
  textContent: 'Save work'
});

docAdobe.body.appendChild(selectAllCheckbox);
docAdobe.body.appendChild(noReleaseRadio);
docAdobe.body.appendChild(saveWorkBtn);

let saveWorkClicked = false;
saveWorkBtn.click = () => { saveWorkClicked = true; };

// Bulk save for non-AI: triggers select all + releases to "no" + save work
const bulkNonAi = await adobe.bulkSave(false);
assert(bulkNonAi === true, 'bulkSave returned true');
assert(selectAllCheckbox.checked === true, 'bulkSave clicked Select All checkbox');
assert(noReleaseRadio.checked === true, 'bulkSave set releases to "no" for non-AI');
assert(saveWorkClicked === true, 'bulkSave clicked "Save work" button');

// Reset and bulk save for AI: should NOT switch releases to "no"
noReleaseRadio.checked = false;
saveWorkClicked = false;
await adobe.bulkSave(true);
assert(noReleaseRadio.checked === false, 'bulkSave does not force release to "no" for AI assets');
assert(saveWorkClicked === true, 'bulkSave triggered Save work for AI assets');

// 1H. _setSpectrumOrNativeDropdown ID-based matching and scrollbar centering
const testSelect = new MockHTMLSelectElement({ name: 'test_language', value: '1' });
const optPolish = new MockElement('option', { value: '10' });
optPolish.text = 'Polski';
optPolish.index = 0;
const optKorean = new MockElement('option', { value: '14' });
optKorean.text = '한국';
optKorean.index = 1;
testSelect.options = [optPolish, optKorean];
testSelect.selectedIndex = 0;
docAdobe.body.appendChild(testSelect);

// Primary test: Direct select injection sets value without opening dropdown
const directInjectSuccess = await adobe._setSpectrumOrNativeDropdown({
  buttonSelector: 'button[data-t="test-dropdown-button"]',
  selectSelector: 'select[name="test_language"]',
  targetKey: '14'
});

assert(directInjectSuccess === true, '_setSpectrumOrNativeDropdown returned true via direct select injection');
assert(testSelect.value === '14', 'nativeSelect set strictly to 14 (Korean) ignoring earlier 10 (Polski)');

// Fallback test: When native select is not found, fallback to button dropdown and scroll container
const testTrigger = new MockElement('button', {
  'data-t': 'test-dropdown-button',
  'aria-expanded': 'false'
});
docAdobe.body.appendChild(testTrigger);

const testListbox = new MockElement('div', {
  role: 'listbox',
  class: 'spectrum-Menu'
});
testListbox.scrollHeight = 500;
testListbox.clientHeight = 200;
testListbox.scrollTop = 0;

const testOptionKorean = new MockElement('div', {
  role: 'option',
  'data-key': '14'
});
testOptionKorean.offsetTop = 420;
testOptionKorean.offsetHeight = 32;

let optionKoreanClicked = false;
testOptionKorean.click = () => { optionKoreanClicked = true; };

testListbox.appendChild(testOptionKorean);
docAdobe.body.appendChild(testListbox);

const fallbackSuccess = await adobe._setSpectrumOrNativeDropdown({
  buttonSelector: 'button[data-t="test-dropdown-button"]',
  selectSelector: 'select[name="non_existent_select"]',
  targetKey: '14'
});

assert(fallbackSuccess === true, '_setSpectrumOrNativeDropdown returned true via button fallback');
assert(testListbox.scrollTop > 0, 'listbox container scrolled down to center bottom item');
assert(optionKoreanClicked === true, 'option Korean clicked successfully');

// 1G. hasExistingMetadata (Adobe Stock)
const adobeTitleCheckEl = docAdobe.querySelector('textarea[data-t="asset-title-content-tagger"]');
const adobeKwCheckEl = docAdobe.querySelector('#content-keywords-ui-textarea');
if (adobeTitleCheckEl && adobeKwCheckEl) {
  adobeTitleCheckEl.value = 'Already filled title';
  adobeKwCheckEl.value = '';
  assert(adobe.hasExistingMetadata() === false, 'AdobeStock hasExistingMetadata returns false when keywords empty');
  adobeKwCheckEl.value = 'mountain, sunset, nature';
  assert(adobe.hasExistingMetadata() === true, 'AdobeStock hasExistingMetadata returns true when title and keywords populated');
}

// =========================================================================
// TEST GROUP 2: ShutterstockAdapter
// =========================================================================
console.log('\n[TEST GROUP 2] ShutterstockAdapter Verification');

const shutter = new ShutterstockAdapter();

// 2A. Identity & Inheritance
assert(shutter.platformId === 'shutterstock', 'shutter.platformId === "shutterstock"');
assert(shutter.platformName === 'Shutterstock', 'shutter.platformName === "Shutterstock"');
assert(shutter instanceof BaseAdapter, 'ShutterstockAdapter extends BaseAdapter');

// 2B. isMatch URL Matching
assert(shutter.isMatch('https://submit.shutterstock.com/portfolio/not_submitted/photo') === true, 'Matches photo submit URL');
assert(shutter.isMatch('https://submit.shutterstock.com/portfolio/not_submitted/video') === true, 'Matches video submit URL');
assert(shutter.isMatch('https://contributor.stock.adobe.com') === false, 'Does not match Adobe Stock');
assert(shutter.isMatch('https://www.dreamstime.com') === false, 'Does not match Dreamstime');
assert(shutter.isMatch(null) === false, 'Safely returns false for null URL');
assert(shutter.isMatch(undefined) === false, 'Safely returns false for undefined URL');

// Set up mock document for Shutterstock
const docShutter = new MockDocument();
globalThis.document = docShutter;

// 2C. getAssetCards & getThumbnailUrl
const scard1 = new MockElement('div', { 'data-testid': 'asset-card' });
const scardImg1 = new MockElement('img', { 'data-testid': 'card-media-123', src: 'https://image.shutterstock.com/thumb1.jpg' });
const scardCb1 = new MockHTMLInputElement({ type: 'checkbox', checked: false });
scard1.appendChild(scardImg1);
scard1.appendChild(scardCb1);

const scard2 = new MockElement('div', { 'data-testid': 'asset-card' });
const scardImg2 = new MockElement('img', { 'data-testid': 'card-media-456', dataset: { src: 'https://image.shutterstock.com/thumb2.jpg' } });
const scardCb2 = new MockHTMLInputElement({ type: 'checkbox', checked: false });
scard2.appendChild(scardImg2);
scard2.appendChild(scardCb2);

docShutter.body.appendChild(scard1);
docShutter.body.appendChild(scard2);

const scards = shutter.getAssetCards();
assert(scards.length === 2, `getAssetCards returned 2 cards (found: ${scards.length})`);
assert(shutter.getThumbnailUrl(scard1) === 'https://image.shutterstock.com/thumb1.jpg', 'getThumbnailUrl extracts direct src');
assert(shutter.getThumbnailUrl(scard2) === 'https://image.shutterstock.com/thumb2.jpg', 'getThumbnailUrl extracts dataset.src fallback');
assert(shutter.getThumbnailUrl(null) === null, 'getThumbnailUrl returns null for null card');

// 2D. selectCard (clicks card body, avoids clicking checkbox)
let scardClicked = false;
scard1.click = () => { scardClicked = true; };
shutter.selectCard(scard1);
assert(scardClicked === true, 'selectCard clicked card element');
assert(scardCb1.checked === false, 'selectCard did NOT toggle card checkbox');

// 2E. waitForEditorReady
const descTextarea = new MockHTMLTextAreaElement({
  name: 'description',
  value: 'Old Description'
});
docShutter.body.appendChild(descTextarea);

const sReady = await shutter.waitForEditorReady(scard1, 100);
assert(sReady === true, 'waitForEditorReady resolved true when textarea[name="description"] exists');

// 2F. clearMetadata & clearKeywords (3-dots menu)
let moreBtnClicked = false;
let clearActionClicked = false;
const moreBtn = new MockElement('button', {
  'data-testid': 'more-keyword-actions-button'
});
moreBtn.click = () => { moreBtnClicked = true; };

const clearAction = new MockElement('li', {
  'data-testid': 'clear-action',
  textContent: 'Clear keywords'
});
clearAction.click = () => { clearActionClicked = true; };

docShutter.body.appendChild(moreBtn);
docShutter.body.appendChild(clearAction);

// 2F-1. When no keyword chips exist, clearKeywords skips clearing
const sNoChipCleared = await shutter.clearKeywords();
assert(sNoChipCleared === true, 'clearKeywords returns true when no chips exist');
assert(moreBtnClicked === false, 'clearKeywords does NOT click 3-dots button when no chips exist');
assert(clearActionClicked === false, 'clearKeywords does NOT click clear action when no chips exist');

// 2F-2. When keyword chips exist, clearMetadata and clearKeywords clear chips
const existingChip = new MockElement('div', {
  'data-testid': 'selected-keyword-oldtag',
  class: 'MuiChip-root'
});
docShutter.body.appendChild(existingChip);

const sCleared = await shutter.clearMetadata();
assert(sCleared === true, 'clearMetadata returned true');
assert(descTextarea.value === '', 'clearMetadata cleared description textarea');
assert(moreBtnClicked === true, 'clearMetadata clicked 3-dots more actions button');
assert(clearActionClicked === true, 'clearMetadata clicked "Clear keywords" menu action');

// 2G. fillMetadata (Commercial vs Editorial prefix, Categories, Chip Input, Spelling approval)
const cat1Input = new MockHTMLInputElement({ name: 'category1', value: '' });
const cat1Trigger = new MockElement('div', { 'data-testid': 'category1' });
const cat2Input = new MockHTMLInputElement({ name: 'category2', value: '' });
const cat2Trigger = new MockElement('div', { 'data-testid': 'category2' });

// MUI Menu items in listbox with numeric IDs
const muiItem1 = new MockElement('li', { class: 'MuiMenuItem-root', value: '16', 'data-value': '16', textContent: 'Technology' });
const muiItem2 = new MockElement('li', { class: 'MuiMenuItem-root', value: '15', 'data-value': '15', textContent: 'Science' });

docShutter.body.appendChild(cat1Input);
docShutter.body.appendChild(cat1Trigger);
docShutter.body.appendChild(cat2Input);
docShutter.body.appendChild(cat2Trigger);
docShutter.body.appendChild(muiItem1);
docShutter.body.appendChild(muiItem2);

const kwChipWrapper = new MockElement('div', { 'data-testid': 'keyword-input-text' });
const kwChipInput = new MockHTMLInputElement({ placeholder: 'Add keyword' });
kwChipWrapper.appendChild(kwChipInput);
docShutter.body.appendChild(kwChipWrapper);

const markCorrectBtn = new MockElement('button', {
  'data-testid': 'mark-all-correct-button',
  textContent: 'Mark all as correct'
});
let markCorrectClicked = false;
markCorrectBtn.click = () => { markCorrectClicked = true; };
docShutter.body.appendChild(markCorrectBtn);

const editorialSwitch = new MockHTMLInputElement({
  name: 'isEditorial',
  type: 'checkbox',
  checked: false
});
docShutter.body.appendChild(editorialSwitch);

const testMetadataShutter = {
  description: 'Crowd of commuters boarding modern electric train at transit hub.',
  category_1: 'Technology',
  category_2: 'Science',
  keywords: Array.from({ length: 55 }, (_, i) => `tag${i + 1}`)
};

let enterDispatched = false;
kwChipInput.dispatchEvent = (ev) => {
  if (ev.type === 'keydown' && (ev.key === 'Enter' || ev.keyCode === 13)) {
    enterDispatched = true;
  }
  return true;
};

// Fill with Editorial mode & prefix
const sFillRes = await shutter.fillMetadata(testMetadataShutter, {
  isEditorial: true,
  editorialPrefix: 'JAKARTA, INDONESIA - SEPTEMBER 1, 2026:'
});

assert(sFillRes === true, 'fillMetadata returned true');
assert(
  descTextarea.value.startsWith('JAKARTA, INDONESIA - SEPTEMBER 1, 2026:'),
  'Editorial caption prefix prepended to description'
);
assert(
  descTextarea.value.includes('Crowd of commuters boarding modern electric train'),
  'Original description preserved after editorial prefix'
);
assert(cat1Input.value === '16' || cat1Input.value === 'Technology', 'Category 1 selected and numeric ID or name injected');
assert(cat2Input.value === '15' || cat2Input.value === 'Science', 'Category 2 selected and numeric ID or name injected');
assert(enterDispatched === true, 'Enter key event dispatched on keyword chip input');
assert(markCorrectClicked === true, 'Auto-approved spelling warnings by clicking "Mark all as correct"');
assert(editorialSwitch.checked === true, 'Editorial switch set to checked');

// Check keyword string formatting (50 max + trailing comma)
const kwVal = kwChipInput.value;
assert(kwVal.endsWith(','), 'Keyword injection string has trailing comma');
const rawTags = kwVal.slice(0, -1).split(', ');
assert(rawTags.length === 50, `Keywords clamped to exactly 50 tags (found: ${rawTags.length})`);
assert(rawTags[0] === 'tag1', 'First keyword tag matches');
assert(rawTags[49] === 'tag50', '50th keyword tag matches');

// Test commercial mode without prefix
await shutter.fillMetadata(testMetadataShutter, {
  isEditorial: false
});
assert(
  !descTextarea.value.startsWith('JAKARTA,'),
  'Commercial mode does not prepend editorial prefix'
);
assert(editorialSwitch.checked === false, 'Commercial mode reverted editorial switch to unchecked');

// 2H. bulkSave Strategy
const selectPageBtn = new MockElement('button', {
  'data-testid': 'select-page-button',
  textContent: 'Select page'
});
let selectPageClicked = false;
selectPageBtn.click = () => { selectPageClicked = true; };

const saveDraftBtn = new MockElement('button', {
  'data-testid': 'edit-dialog-save-button',
  textContent: 'Save'
});
let saveDraftClicked = false;
saveDraftBtn.click = () => { saveDraftClicked = true; };

const deselectPageBtn = new MockElement('button', {
  'data-testid': 'deselect-page-button',
  textContent: 'Deselect page'
});
let deselectPageClicked = false;
deselectPageBtn.click = () => { deselectPageClicked = true; };

docShutter.body.appendChild(selectPageBtn);
docShutter.body.appendChild(saveDraftBtn);
docShutter.body.appendChild(deselectPageBtn);

const sBulkRes = await shutter.bulkSave(scard2);
assert(sBulkRes === true, 'bulkSave returned true');
assert(scardCb2.checked === true, 'bulkSave checked the last card checkbox');
assert(selectPageClicked === true, 'bulkSave clicked "Select page" on toolbar');
assert(saveDraftClicked === true, 'bulkSave clicked "Save" on sidebar');
assert(deselectPageClicked === true, 'bulkSave clicked "Deselect page" on toolbar');

// 2I. approveSpellingWarnings helper directly
markCorrectClicked = false;
const approveRes = await shutter.approveSpellingWarnings();
assert(approveRes === true, 'approveSpellingWarnings returns true when button exists');
assert(markCorrectClicked === true, 'approveSpellingWarnings clicked button');

// 2I-2. hasExistingMetadata (Shutterstock)
const shutterDescCheckEl = docShutter.querySelector('div[data-testid="description"] textarea.MuiInputBase-input');
if (shutterDescCheckEl) {
  shutterDescCheckEl.value = 'Pre-filled description';
  assert(shutter.hasExistingMetadata() === false, 'Shutterstock hasExistingMetadata returns false when no keyword chips exist');
  const existingChip = new MockElement('div', { class: 'MuiChip-root', 'data-testid': 'selected-keyword-0', textContent: 'nature' });
  docShutter.body.appendChild(existingChip);
  assert(shutter.hasExistingMetadata() === true, 'Shutterstock hasExistingMetadata returns true when description and chips exist');
}

// 2J. resolveShutterstockCategoryId Unit Tests
console.log('\n--- 2J. resolveShutterstockCategoryId Unit Tests ---');
// Numeric passthrough
assert(resolveShutterstockCategoryId('19') === '19', 'Numeric string passthrough "19"');
assert(resolveShutterstockCategoryId(21) === '21', 'Numeric number passthrough 21');
assert(resolveShutterstockCategoryId('0') === '0', 'Numeric string "0" passthrough');

// Transportation photo ('0') vs video ('19')
assert(resolveShutterstockCategoryId('Transportation', false) === '0', 'Transportation photo resolves to "0"');
assert(resolveShutterstockCategoryId('Transportation', true) === '19', 'Transportation video resolves to "19"');
assert(resolveShutterstockCategoryId('Transportasi', false) === '0', 'Indonesian Transportasi photo resolves to "0"');
assert(resolveShutterstockCategoryId('Transportasi', true) === '19', 'Indonesian Transportasi video resolves to "19"');
assert(resolveShutterstockCategoryId('transport', false) === '0', 'Lowercase transport resolves to "0"');

// Canonical English category normalization
assert(resolveShutterstockCategoryId('Animals/Wildlife') === '1', 'Animals/Wildlife resolves to "1"');
assert(resolveShutterstockCategoryId('The Arts') === '11', 'The Arts strips leading "The " and resolves to "11"');
assert(resolveShutterstockCategoryId('Technology') === '16', 'Technology photo resolves to "16"');
assert(resolveShutterstockCategoryId('Science') === '15', 'Science photo resolves to "15"');
assert(resolveShutterstockCategoryId('Interiors') === '21', 'Interiors photo resolves to "21"');
assert(resolveShutterstockCategoryId('signs symbols') === '17', 'Slash/space normalized signs symbols resolves to "17"');

// Video-specific categories
assert(resolveShutterstockCategoryId('Technology', true) === '16', 'Technology video resolves to "16"');
assert(resolveShutterstockCategoryId('Science', true) === '15', 'Science video resolves to "15"');

// Indonesian translation mappings
assert(resolveShutterstockCategoryId('hewan/satwa liar') === '1', 'Indonesian hewan/satwa liar resolves to "1"');
assert(resolveShutterstockCategoryId('hewan') === '1', 'Indonesian short hewan resolves to "1"');
assert(resolveShutterstockCategoryId('gedung/bangunan terkenal') === '2', 'Indonesian gedung/bangunan terkenal resolves to "2"');
assert(resolveShutterstockCategoryId('makanan dan minuman') === '6', 'Indonesian makanan dan minuman resolves to "6"');
assert(resolveShutterstockCategoryId('bisnis/keuangan') === '4', 'Indonesian bisnis/keuangan resolves to "4"');
assert(resolveShutterstockCategoryId('sains') === '15', 'Indonesian sains resolves to "15"');
assert(resolveShutterstockCategoryId('teknologi') === '16', 'Indonesian teknologi resolves to "16"');
assert(resolveShutterstockCategoryId('olahraga/rekreasi') === '18', 'Indonesian olahraga/rekreasi resolves to "18"');

// Null, undefined, empty, and unresolvable
assert(resolveShutterstockCategoryId(null) === null, 'null category returns null');
assert(resolveShutterstockCategoryId(undefined) === null, 'undefined category returns null');
assert(resolveShutterstockCategoryId('') === null, 'empty string category returns null');
assert(resolveShutterstockCategoryId('NonExistentCategoryUnknown') === null, 'unresolvable category returns null');

// Cleanup global document
delete globalThis.document;

// =========================================================================
// SUMMARY
// =========================================================================
console.log('\n--- TIER 1 PLATFORM ADAPTERS TEST SUITE COMPLETE ---');
console.log(`Passed: ${passed}`);
console.log(`Failed: ${failed}`);

if (failed > 0) {
  process.exit(1);
} else {
  console.log('[ALL TESTS PASSED]');
}
