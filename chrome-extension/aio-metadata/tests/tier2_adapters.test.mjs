/**
 * Test Suite for Tier 2 Platform Adapters
 * Validates FreepikAdapter and VecteezyAdapter implementations:
 * - FreepikAdapter: Catalog items, thumbnail extraction, title single-string injection (max 100),
 *   keyword chip Enter simulation, category omission, AI switch + 47 base models + prompt injection,
 *   mandatory per-item save draft with spinner disappearance, and submit for review.
 * - VecteezyAdapter: Resource cards, thumbnail extraction, license radios (Pro, Free, Editorial),
 *   category auto-handling, AI checkbox + software dropdown (Midjourney, Stable Diffusion, DALL·E)
 *   and "Other" custom software text injection, title single-string injection (max 200),
 *   keyword chip Enter simulation, prohibited terms modal dismissal, and bulk save strategy.
 */

import { FreepikAdapter } from '../src/adapters/FreepikAdapter.js';
import { VecteezyAdapter } from '../src/adapters/VecteezyAdapter.js';
import { BaseAdapter } from '../src/adapters/BaseAdapter.js';
import { FREEPIK_BASE_MODELS, VECTEEZY_AI_SOFTWARE } from '../src/services/StorageService.js';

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

  get classList() {
    const self = this;
    const classes = (this.getAttribute('class') || '').split(/\s+/).filter(Boolean);
    return {
      contains(c) { return classes.includes(c); },
      add(c) { if (!classes.includes(c)) { classes.push(c); self.setAttribute('class', classes.join(' ')); } },
      remove(c) { const idx = classes.indexOf(c); if (idx !== -1) { classes.splice(idx, 1); self.setAttribute('class', classes.join(' ')); } }
    };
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

  removeAttribute(name) {
    delete this.attributes[name];
  }

  click() {
    this.clickCount++;
    if (this.attributes.type === 'radio') {
      this.checked = true;
    } else if (this.attributes.type === 'checkbox') {
      this.checked = !this.checked;
    }
    const evt = new globalThis.MouseEvent('click', { bubbles: true });
    this.dispatchEvent(evt);
    let p = this.parentElement;
    while (p) {
      p.clickCount = (p.clickCount || 0) + 1;
      p.dispatchEvent(evt);
      p = p.parentElement;
    }
  }

  focus() {
    this.focusCount++;
  }

  blur() {
    this.blurCount = (this.blurCount || 0) + 1;
    this.dispatchEvent(new globalThis.Event('blur', { bubbles: false }));
  }

  dispatchEvent(ev) {
    this.eventsDispatched.push(ev);
    return true;
  }

  closest(selector) {
    let curr = this;
    const norm = selector ? selector.toLowerCase() : '';
    while (curr) {
      if (curr.tagName && curr.tagName.toLowerCase() === norm) return curr;
      if (selector && selector.startsWith('.') && curr.classList?.contains(selector.slice(1))) return curr;
      if (selector && selector.startsWith('[') && selector.endsWith(']')) {
        const attrName = selector.slice(1, -1).split('=')[0];
        if (curr.hasAttribute(attrName)) return curr;
      }
      curr = curr.parentElement || curr.parent;
    }
    return null;
  }

  appendChild(child) {
    child.parentElement = this;
    child.parent = this;
    this.children.push(child);
    return child;
  }

  removeChild(child) {
    const idx = this.children.indexOf(child);
    if (idx !== -1) {
      this.children.splice(idx, 1);
      child.parentElement = null;
      child.parent = null;
    }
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
      // ID selector or compound tag#id e.g. #inputTag, input#title-input, textarea#aiPrompt
      if (atom.includes('#')) {
        const [tag, id] = atom.split('#');
        if (tag && el.tagName !== tag.toUpperCase()) return false;
        return el.getAttribute('id') === id;
      }

      // Attribute selector e.g. div[data-testid="..."] or input[value="Pro"]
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

      // Class selector e.g. div.catalog__item or .spinner
      if (atom.includes('.')) {
        const [t, ...classes] = atom.split('.');
        if (t && el.tagName !== t.toUpperCase()) return false;
        const elClasses = (el.getAttribute('class') || '').split(/\s+/);
        return classes.every((c) => elClasses.includes(c));
      }

      // Tag name selector e.g. img, textarea, select, button, svg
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

console.log('--- STARTING TIER 2 PLATFORM ADAPTERS TEST SUITE ---\n');

async function runTests() {
  // =========================================================================
  // TEST GROUP 1: FreepikAdapter
  // =========================================================================
  console.log('[TEST GROUP 1] FreepikAdapter Verification');

  const freepik = new FreepikAdapter();

  // 1A. Identity & Inheritance
  assert(freepik.platformId === 'freepik', 'freepik.platformId === "freepik"');
  assert(freepik.platformName === 'Freepik', 'freepik.platformName === "Freepik"');
  assert(freepik instanceof BaseAdapter, 'FreepikAdapter extends BaseAdapter');

  // 1B. isMatch URL Matching
  assert(freepik.isMatch('https://contributor.freepik.com/catalog/pending-files/1') === true, 'Matches contributor.freepik.com');
  assert(freepik.isMatch('https://contributor.magnific.com/upload/batch') === true, 'Matches contributor.magnific.com');
  assert(freepik.isMatch('https://submit.shutterstock.com/portfolio') === false, 'Does not match submit.shutterstock.com');
  assert(freepik.isMatch('https://contributors.vecteezy.com') === false, 'Does not match contributors.vecteezy.com');
  assert(freepik.isMatch('https://contributor.stock.adobe.com') === false, 'Does not match contributor.stock.adobe.com');
  assert(freepik.isMatch(null) === false, 'Safely returns false for null URL');
  assert(freepik.isMatch(undefined) === false, 'Safely returns false for undefined URL');
  assert(freepik.isMatch(456) === false, 'Safely returns false for numeric URL');

  // 1C. Storage Taxonomy Integration
  assert(Array.isArray(FREEPIK_BASE_MODELS) && FREEPIK_BASE_MODELS.length === 47, 'FREEPIK_BASE_MODELS contains 47 verified models');
  assert(FREEPIK_BASE_MODELS.includes('Midjourney 6'), 'FREEPIK_BASE_MODELS includes "Midjourney 6"');
  assert(FREEPIK_BASE_MODELS.includes('Freepik Flux'), 'FREEPIK_BASE_MODELS includes "Freepik Flux"');
  assert(FREEPIK_BASE_MODELS.includes('Dall-e 3'), 'FREEPIK_BASE_MODELS includes "Dall-e 3"');

  // Set up mock document for Freepik
  const docFreepik = new MockDocument();
  globalThis.document = docFreepik;

  // 1D. getAssetCards & getThumbnailUrl
  const card1 = new MockElement('div', { class: 'catalog__item' });
  const aiIconSpan = new MockElement('span', { class: 'aiIcon' });
  const aiIconImg = new MockElement('img', { src: 'https://contributor.magnific.com/media/img/aiGenerated.svg' });
  aiIconSpan.appendChild(aiIconImg);
  card1.appendChild(aiIconSpan);
  
  const thumbWrap = new MockElement('div', { class: 'thumbnail' });
  const img1 = new MockElement('img', { src: 'https://freepik.cdnpk.net/preview1.jpg', 'data-cy': 'preitemImg-grid' });
  thumbWrap.appendChild(img1);
  card1.appendChild(thumbWrap);

  const card2 = new MockElement('div', { class: 'catalog__item' });
  const img2 = new MockElement('img', { dataset: { src: 'https://freepik.cdnpk.net/preview2.jpg' } });
  card2.appendChild(img2);

  const fakeCard = new MockElement('div', { class: 'catalog__item relative success catalog__item--fake' });

  docFreepik.body.appendChild(card1);
  docFreepik.body.appendChild(card2);
  docFreepik.body.appendChild(fakeCard);

  const cards = freepik.getAssetCards();
  assert(cards.length === 2, 'getAssetCards returns 2 catalog items and excludes catalog__item--fake');
  assert(freepik.getThumbnailUrl(card1) === 'https://freepik.cdnpk.net/preview1.jpg', 'getThumbnailUrl extracts src from .thumbnail img and avoids aiGenerated.svg');
  assert(freepik.getThumbnailUrl(card2) === 'https://freepik.cdnpk.net/preview2.jpg', 'getThumbnailUrl extracts dataset.src fallback');
  assert(freepik.getThumbnailUrl(null) === null, 'getThumbnailUrl safely returns null for null element');

  // 1E. selectCard
  freepik.selectCard(card1);
  assert(card1.clickCount === 1, 'selectCard triggers click on card container');
  freepik.selectCard(null); // Null-safe
  assert(true, 'selectCard is null-safe');

  // 1F. waitForEditorReady
  const sidebar = new MockElement('aside', { class: 'catalog__sidebar' });
  docFreepik.body.appendChild(sidebar);
  const readyResult = await freepik.waitForEditorReady(card1, 500);
  assert(readyResult === true, 'waitForEditorReady resolves true when sidebar is present');

  // 1G. clearMetadata (Trash buttons and text clearing)
  const titleContainer = new MockElement('div', { class: 'inputTitle' });
  const titleTrashBtn = new MockElement('button', { class: 'icon--trash', 'data-cy': 'deleteTitle' });
  const titleInput = new MockHTMLTextAreaElement();
  titleInput.value = 'Existing Freepik Title';
  titleContainer.appendChild(titleInput);
  titleContainer.appendChild(titleTrashBtn);

  const tagContainer = new MockElement('div', { class: 'inputTag' });
  const chip1 = new MockElement('div', { class: 'inputTag__item', 'data-cy': 'commonTag' });
  const tagTrashBtn = new MockElement('button', { class: 'icon--trash', 'data-cy': 'deleteTags' });
  const tagRemoveBtn1 = new MockElement('button', { class: 'inputTag__remove', 'data-cy': 'deleteTag' });
  const tagRemoveBtn2 = new MockElement('button', { class: 'inputTag__remove', 'data-cy': 'deleteTag' });
  tagContainer.appendChild(chip1);
  tagContainer.appendChild(tagTrashBtn);
  tagContainer.appendChild(tagRemoveBtn1);
  tagContainer.appendChild(tagRemoveBtn2);

  docFreepik.body.appendChild(titleContainer);
  docFreepik.body.appendChild(tagContainer);

  await freepik.clearMetadata();
  assert(titleTrashBtn.clickCount === 1, 'clearMetadata clicks title trash button');
  assert(tagTrashBtn.clickCount === 1, 'clearMetadata clicks keyword trash button');

  // Clear without trash buttons (fallback to individual remove buttons)
  titleContainer.removeChild(titleTrashBtn);
  tagContainer.removeChild(tagTrashBtn);
  titleInput.value = 'Stale Title';

  await freepik.clearMetadata();
  assert(titleInput.value === '', 'clearMetadata sets title value to empty string when trash absent');
  assert(tagRemoveBtn1.clickCount === 1, 'clearMetadata clicks tagRemoveBtn1');
  assert(tagRemoveBtn2.clickCount === 1, 'clearMetadata clicks tagRemoveBtn2');

  // Clear with 0 chips: skips tag trash
  tagContainer.removeChild(chip1);
  tagContainer.removeChild(tagRemoveBtn1);
  tagContainer.removeChild(tagRemoveBtn2);
  tagContainer.appendChild(tagTrashBtn);
  const prevClickCount = tagTrashBtn.clickCount;
  await freepik.clearMetadata();
  assert(tagTrashBtn.clickCount === prevClickCount, 'clearMetadata skips keyword trash button when no chips exist');

  const clearKwResult = await freepik.clearKeywords();
  assert(clearKwResult === true, 'clearKeywords returns true');

  // 1H. fillMetadata (AI Declaration, Base Model, Title clamp, Keyword chip Enter)
  // Form elements
  const aiContainer = new MockElement('div', { class: 'aiSelector--container' });
  const aiSwitch = new MockHTMLInputElement({ type: 'checkbox', class: 'switch__input' });
  const aiIndicator = new MockElement('span', { class: 'switch__indicator' });
  aiContainer.appendChild(aiSwitch);
  aiContainer.appendChild(aiIndicator);

  const modelContainer = new MockElement('div', { class: 'selector_base_model' });
  const modelSelect = new MockHTMLSelectElement();
  modelContainer.appendChild(modelSelect);

  const promptInput = new MockHTMLTextAreaElement({ id: 'aiPrompt' });

  const tagInputEl = new MockHTMLInputElement({ id: 'inputTag' });
  tagContainer.appendChild(tagInputEl);

  docFreepik.body.appendChild(aiContainer);
  docFreepik.body.appendChild(modelContainer);
  docFreepik.body.appendChild(promptInput);

  const testMetadata = {
    title: 'Magnificent Golden Eagle Soaring Over Dramatic Mountain Peaks During Autumn Sunset At Golden Hour In The Alps',
    keywords: ['eagle', 'golden eagle', 'bird of prey', 'mountain', 'wildlife', 'alps', 'sunset', 'nature'],
    aiPrompt: 'Cinematic photo of a golden eagle soaring over snow-capped mountains at sunset'
  };

  // Run fillMetadata with isAiGenerated: true
  const fillResult = await freepik.fillMetadata(testMetadata, {
    isAiGenerated: true,
    aiModel: 'Midjourney 6'
  });

  assert(fillResult === true, 'fillMetadata returns true');
  assert(aiIndicator.clickCount >= 1 || aiSwitch.clickCount >= 1, 'fillMetadata clicks AI indicator when isAiGenerated: true');
  assert(modelSelect.value === 'Midjourney 6', 'fillMetadata selects "Midjourney 6" base model');
  assert(promptInput.value === testMetadata.aiPrompt, 'fillMetadata injects AI prompt into textarea#aiPrompt');
  assert(titleInput.value.length <= 100, `fillMetadata clamps title to <= 100 chars (actual: ${titleInput.value.length})`);
  assert(titleInput.value === testMetadata.title.slice(0, 100), 'fillMetadata matches exact clamped title');
  assert(tagInputEl.value.includes('eagle, golden eagle'), 'fillMetadata formats comma-separated keywords into input#inputTag');
  assert(tagInputEl.value.endsWith(','), 'fillMetadata tags string ends with comma');

  // Verify Enter key was simulated on tag input
  const enterDispatched = tagInputEl.eventsDispatched.some(
    (e) => e.type === 'keydown' && e.key === 'Enter'
  );
  assert(enterDispatched, 'simulateEnterKey dispatched keydown Enter on tag input');

  // Verify 49 keyword clamp on AI assets
  const fiftyFiveTags = Array.from({ length: 55 }, (_, i) => `aiTag${i + 1}`);
  await freepik.fillMetadata({ title: 'AI Asset Test', keywords: fiftyFiveTags }, { isAiGenerated: true });
  const injectedAiTags = tagInputEl.value.split(',').map((s) => s.trim()).filter(Boolean);
  assert(injectedAiTags.length === 49, `fillMetadata clamps AI keywords to exactly 49 tags (actual: ${injectedAiTags.length})`);

  // Test AI disabled flow (allows 50 tags and toggles off active AI switch)
  aiSwitch.checked = true; // Simulate pre-active AI switch on card
  await freepik.fillMetadata({ title: 'Nature Photo', keywords: fiftyFiveTags }, { isAiGenerated: false });
  const injectedNonAiTags = tagInputEl.value.split(',').map((s) => s.trim()).filter(Boolean);
  assert(injectedNonAiTags.length === 50, `fillMetadata clamps non-AI keywords to 50 tags (actual: ${injectedNonAiTags.length})`);
  assert(aiSwitch.checked === false, 'fillMetadata turns OFF active AI toggle when isAiGenerated is false');

  // Test custom dropdown prioritization for AI base model (EVEN WHEN native select is present in DOM)
  const dropdownBtn = new MockElement('div', { class: 'dropdown__button' });
  const dropLi1 = new MockElement('li', { 'data-value': 'Adobe Firefly', textContent: 'Adobe Firefly' });
  const dropLi2 = new MockElement('li', { 'data-value': 'Freepik Flux', textContent: 'Freepik Flux' });
  modelContainer.appendChild(dropdownBtn);
  modelContainer.appendChild(dropLi1);
  modelContainer.appendChild(dropLi2);

  await freepik.fillMetadata({ title: 'Flux Creation' }, {
    isAiGenerated: true,
    aiModel: 'Freepik Flux'
  });
  assert(dropdownBtn.clickCount >= 1, 'fillMetadata clicks custom dropdown button even when select is present');
  assert(dropLi2.clickCount >= 1, 'fillMetadata clicks matching "Freepik Flux" list item');

  // 1H-2. prepareAutomation (Pre-automation select-all deselection hook)
  const filterSelectWrap = new MockElement('div', { 'data-cy': 'filterSelect', class: 'checkbox-dropdown' });
  const filterContent = new MockElement('div', { class: 'checkbox-dropdown__content full' });
  const filterLabel = new MockElement('label', { 'data-v-f08075b8': '' });
  const filterInput = new MockHTMLInputElement({ type: 'checkbox', 'data-v-f08075b8': '', checked: true });
  filterLabel.appendChild(filterInput);
  filterContent.appendChild(filterLabel);
  filterSelectWrap.appendChild(filterContent);
  docFreepik.body.appendChild(filterSelectWrap);

  const prepRes1 = await freepik.prepareAutomation();
  assert(prepRes1 === true, 'prepareAutomation returns true when header select-all is active');
  assert(filterLabel.clickCount >= 1 || filterInput.clickCount >= 1, 'prepareAutomation clicks label/input when select-all is full/checked');

  // Test inactive state
  filterContent.setAttribute('class', 'checkbox-dropdown__content');
  filterInput.checked = false;
  filterInput.removeAttribute('checked');
  const initialClickCount = filterLabel.clickCount;
  const prepRes2 = await freepik.prepareAutomation();
  assert(prepRes2 === true, 'prepareAutomation returns true when header select-all is inactive');
  assert(filterLabel.clickCount === initialClickCount, 'prepareAutomation does NOT click when select-all is already inactive');

  // 1I. saveDraft (MANDATORY PER-ITEM PERSISTENCE: data-cy="savePreitems" / icon--save)
  const saveBtn = new MockElement('button', { 'data-cy': 'savePreitems' });
  const saveIcon = new MockElement('i', { class: 'icon--save' });
  saveBtn.appendChild(saveIcon);
  docFreepik.body.appendChild(saveBtn);

  const draftResult = await freepik.saveDraft();
  assert(saveBtn.clickCount === 1, 'saveDraft clicks button[data-cy="savePreitems"]');
  assert(draftResult === true, 'saveDraft returns true on successful save');

  // 1J. submitForReview
  const submitBtn = new MockElement('button', { class: 'button--submit', textContent: 'Send to review' });
  docFreepik.body.appendChild(submitBtn);

  const submitResult = await freepik.submitForReview();
  assert(submitBtn.clickCount === 1, 'submitForReview clicks button.button--submit');
  assert(submitResult === true, 'submitForReview returns true');

  submitBtn.disabled = true;
  const submitDisabledResult = await freepik.submitForReview();
  assert(submitDisabledResult === false, 'submitForReview returns false when button is disabled');

  // =========================================================================
  // TEST GROUP 1B: FreepikAdapter New Magnific Files Manager UI
  // =========================================================================
  console.log('\n[TEST GROUP 1B] FreepikAdapter Redesigned Magnific UI Verification');
  const docMagnific = new MockDocument();
  globalThis.document = docMagnific;

  const magClearBtn = new MockElement('button', { 'data-cy': 'clearSelection', textContent: 'Clear' });
  const magSelectAll = new MockElement('span', { class: 'uploads-filterbar__select-all', 'aria-checked': 'mixed' });
  docMagnific.body.appendChild(magSelectAll);
  docMagnific.body.appendChild(magClearBtn);

  const magCard1 = new MockElement('article', {
    'data-cy': 'uploadCard',
    class: 'upload-card upload-card--processing upload-card--selectable upload-card--selected',
    'aria-pressed': 'true'
  });
  const magThumbWrap1 = new MockElement('div', { class: 'upload-card__thumbnail' });
  const magImg1 = new MockElement('img', { src: 'https://img-contributor.magnific.com/data/ftp/preview1.jpg' });
  magThumbWrap1.appendChild(magImg1);
  magCard1.appendChild(magThumbWrap1);

  const magCard2 = new MockElement('article', {
    'data-cy': 'uploadCard',
    class: 'upload-card upload-card--processing upload-card--selectable',
    'aria-pressed': 'false'
  });
  const magThumbWrap2 = new MockElement('div', { class: 'upload-card__thumbnail' });
  const magImg2 = new MockElement('img', { src: 'https://img-contributor.magnific.com/data/ftp/preview2.jpg' });
  magThumbWrap2.appendChild(magImg2);
  magCard2.appendChild(magThumbWrap2);

  docMagnific.body.appendChild(magCard1);
  docMagnific.body.appendChild(magCard2);

  const magCards = freepik.getAssetCards();
  assert(magCards.length === 2, 'Magnific: getAssetCards finds 2 article[data-cy="uploadCard"] elements');
  assert(freepik.getThumbnailUrl(magCard1) === 'https://img-contributor.magnific.com/data/ftp/preview1.jpg', 'Magnific: getThumbnailUrl extracts .upload-card__thumbnail img');

  // prepareAutomation uses button[data-cy="clearSelection"] when cards are selected
  await freepik.prepareAutomation();
  assert(magClearBtn.clickCount === 1, 'Magnific: prepareAutomation clicks button[data-cy="clearSelection"]');

  // selectCard skips already selected card and clicks unselected card thumbnail
  freepik.selectCard(magCard1);
  assert(magImg1.clickCount === 0, 'Magnific: selectCard does not re-click already selected card');
  freepik.selectCard(magCard2);
  assert(magImg2.clickCount === 1, 'Magnific: selectCard clicks .upload-card__thumbnail img on unselected card');

  // Sidebar + editor readiness
  const magSidebar = new MockElement('aside', { 'data-cy': 'uploadsSidebar', class: 'uploads-sidebar' });
  const magTitleHeading = new MockElement('p', { 'data-cy': 'selectionCount', textContent: 'Details' });
  const magSaveStatus = new MockElement('span', { 'data-cy': 'saveStatus', textContent: 'Saved' });
  const magTitleInput = new MockHTMLInputElement({ id: 'filesManagerTitleInput', 'data-cy': 'editTitle' });
  magTitleInput.value = 'Old Title';
  const magTitleTrash = new MockElement('button', { 'data-cy': 'deleteTitle' });

  const magTagInput = new MockHTMLInputElement({ id: 'filesManagerTagsInput', 'data-cy': 'editTags' });
  const magExistingChip = new MockElement('span', { 'data-cy': 'commonTag', class: 'uploads-sidebar__tag' });
  const magTagTrash = new MockElement('button', { 'data-cy': 'deleteTags' });

  const magAiYes = new MockElement('button', { 'data-cy': 'aiYes', 'aria-pressed': 'false', class: 'uploads-sidebar__ai-option' });
  const magAiNo = new MockElement('button', { 'data-cy': 'aiNo', 'aria-pressed': 'false', class: 'uploads-sidebar__ai-option' });
  const magModelSelect = new MockHTMLSelectElement({ id: 'filesManagerAiModelSelect', 'data-cy': 'aiModelSelect' });
  const opt0 = new MockElement('option', { value: '0', textContent: 'Select the base model' });
  const opt20 = new MockElement('option', { value: '20', textContent: 'Midjourney 6' });
  const opt24 = new MockElement('option', { value: '24', textContent: 'Freepik Flux' });
  magModelSelect.appendChild(opt0);
  magModelSelect.appendChild(opt20);
  magModelSelect.appendChild(opt24);
  const magPromptInput = new MockHTMLTextAreaElement({ id: 'filesManagerAiPromptInput', 'data-cy': 'aiPromptInput' });
  const magSubmitBtn = new MockElement('button', { 'data-cy': 'action-submit', textContent: 'Submit 1 file' });

  magSidebar.appendChild(magTitleHeading);
  magSidebar.appendChild(magSaveStatus);
  magSidebar.appendChild(magTitleTrash);
  magSidebar.appendChild(magTitleInput);
  magSidebar.appendChild(magTagTrash);
  magSidebar.appendChild(magTagInput);
  magSidebar.appendChild(magExistingChip);
  magSidebar.appendChild(magAiYes);
  magSidebar.appendChild(magAiNo);
  magSidebar.appendChild(magModelSelect);
  magSidebar.appendChild(magPromptInput);
  magSidebar.appendChild(magSubmitBtn);
  docMagnific.body.appendChild(magSidebar);

  const magReady = await freepik.waitForEditorReady(magCard1, 600);
  assert(magReady === true, 'Magnific: waitForEditorReady resolves true for uploadsSidebar + input[data-cy="editTitle"]');

  // Inject metadata with AI enabled -> clicks aiYes, picks numeric option "20" for Midjourney 6, fills prompt, title, and tags
  await freepik.fillMetadata({
    title: 'Redesigned Magnific Vector Test Title',
    keywords: ['vector', 'ramadan', 'astrolabe', 'brass', 'islamic'],
    aiPrompt: 'Golden brass astrolabe illustration'
  }, {
    isAiGenerated: true,
    aiModel: 'Midjourney 6'
  });

  assert(magTitleTrash.clickCount === 1, 'Magnific: clearMetadata clicks deleteTitle when title exists');
  assert(magTagTrash.clickCount === 1, 'Magnific: clearMetadata clicks deleteTags when chips exist');
  assert(magAiYes.clickCount === 1, 'Magnific: fillMetadata clicks button[data-cy="aiYes"] when isAiGenerated is true');
  assert(magModelSelect.value === '20', `Magnific: fillMetadata selects numeric option value "20" for Midjourney 6 (actual: ${magModelSelect.value})`);
  assert(magPromptInput.value === 'Golden brass astrolabe illustration', 'Magnific: fillMetadata fills textarea[data-cy="aiPromptInput"]');
  assert(magTitleInput.value === 'Redesigned Magnific Vector Test Title', 'Magnific: fillMetadata fills input[data-cy="editTitle"]');
  assert(magTagInput.value.includes('vector, ramadan'), 'Magnific: fillMetadata injects keywords into input[data-cy="editTags"]');

  // Autosave (no explicit save button in new Magnific UI)
  const magSaveRes = await freepik.saveDraft();
  assert(magSaveRes === true, 'Magnific: saveDraft settles via [data-cy="saveStatus"] autosave and returns true');

  // Submit button
  const magSubmitRes = await freepik.submitForReview();
  assert(magSubmitBtn.clickCount === 1 && magSubmitRes === true, 'Magnific: submitForReview clicks button[data-cy="action-submit"]');

  // hasExistingMetadata on Magnific UI
  assert(freepik.hasExistingMetadata() === true, 'Magnific: hasExistingMetadata returns true when title and chips are populated');
  magTitleInput.value = '';
  assert(freepik.hasExistingMetadata() === false, 'Magnific: hasExistingMetadata returns false when title is empty');
  magTitleInput.value = 'Valid Title';
  magSidebar.removeChild(magExistingChip);
  assert(freepik.hasExistingMetadata() === false, 'Magnific: hasExistingMetadata returns false when keyword chips are empty');


  // =========================================================================
  // TEST GROUP 2: VecteezyAdapter
  // =========================================================================
  console.log('\n[TEST GROUP 2] VecteezyAdapter Verification');

  const vecteezy = new VecteezyAdapter();

  // 2A. Identity & Inheritance
  assert(vecteezy.platformId === 'vecteezy', 'vecteezy.platformId === "vecteezy"');
  assert(vecteezy.platformName === 'Vecteezy', 'vecteezy.platformName === "Vecteezy"');
  assert(vecteezy instanceof BaseAdapter, 'VecteezyAdapter extends BaseAdapter');

  // 2B. isMatch URL Matching
  assert(vecteezy.isMatch('https://contributors.vecteezy.com/portfolio/add_data') === true, 'Matches contributors.vecteezy.com');
  assert(vecteezy.isMatch('https://contributors.vecteezy.com/content') === true, 'Matches contributors.vecteezy.com/content');
  assert(vecteezy.isMatch('https://contributor.freepik.com') === false, 'Does not match contributor.freepik.com');
  assert(vecteezy.isMatch('https://submit.shutterstock.com') === false, 'Does not match submit.shutterstock.com');
  assert(vecteezy.isMatch(null) === false, 'Safely returns false for null URL');
  assert(vecteezy.isMatch(undefined) === false, 'Safely returns false for undefined URL');
  assert(vecteezy.isMatch(789) === false, 'Safely returns false for numeric URL');

  // 2C. Storage Taxonomy Integration
  assert(Array.isArray(VECTEEZY_AI_SOFTWARE) && VECTEEZY_AI_SOFTWARE.length === 4, 'VECTEEZY_AI_SOFTWARE contains 4 options');
  assert(VECTEEZY_AI_SOFTWARE.includes('Midjourney'), 'VECTEEZY_AI_SOFTWARE includes "Midjourney"');
  assert(VECTEEZY_AI_SOFTWARE.includes('Stable Diffusion'), 'VECTEEZY_AI_SOFTWARE includes "Stable Diffusion"');
  assert(VECTEEZY_AI_SOFTWARE.includes('DALL·E'), 'VECTEEZY_AI_SOFTWARE includes "DALL·E"');
  assert(VECTEEZY_AI_SOFTWARE.includes('Other'), 'VECTEEZY_AI_SOFTWARE includes "Other"');

  // Set up mock document for Vecteezy
  const docVecteezy = new MockDocument();
  globalThis.document = docVecteezy;

  // 2D. prepareAutomation (Sidebar collapse + Toolbar Deselect all reset)
  const filterAside = new MockElement('aside');
  const sortPanel = new MockElement('div', { 'data-testid': 'filters-sort-panel' });
  const asideCollapseBtn = new MockElement('button', { 'data-testid': 'button' });
  const asideSvg = new MockElement('svg');
  asideCollapseBtn.appendChild(asideSvg);
  filterAside.appendChild(sortPanel);
  filterAside.appendChild(asideCollapseBtn);
  docVecteezy.body.appendChild(filterAside);

  const initialFilterBar = new MockElement('div', { 'data-testid': 'filter-bar' });
  const initialDeselectBtn = new MockElement('button', { textContent: 'Deselect all (2)' });
  initialFilterBar.appendChild(initialDeselectBtn);
  docVecteezy.body.appendChild(initialFilterBar);

  const prepResult1 = await vecteezy.prepareAutomation();
  assert(prepResult1 === true, 'prepareAutomation returns true when filter open and cards selected');
  assert(asideCollapseBtn.clickCount === 1, 'prepareAutomation clicks collapse button on open filter sidebar');
  assert(initialDeselectBtn.clickCount === 1, 'prepareAutomation clicks "Deselect all" to reset selection state');

  // Test prepareAutomation when filter is already closed and toolbar is already "Select all"
  docVecteezy.body.removeChild(filterAside);
  initialDeselectBtn.textContent = 'Select all';
  initialDeselectBtn.clickCount = 0;
  const prepResult2 = await vecteezy.prepareAutomation();
  assert(prepResult2 === true, 'prepareAutomation returns true when already clean');
  assert(initialDeselectBtn.clickCount === 0, 'prepareAutomation does not click when already "Select all"');
  docVecteezy.body.removeChild(initialFilterBar);

  // 2E. getAssetCards & getThumbnailUrl
  const vCard1 = new MockElement('div', { 'data-testid': 'resource-card' });
  const vPreviewWrap = new MockElement('div', { 'data-testid': 'resource-card-preview' });
  const vImg1 = new MockElement('img', { src: 'https://vecteezy.com/thumb1.jpg' });
  vPreviewWrap.appendChild(vImg1);
  vCard1.appendChild(vPreviewWrap);

  const vCard2 = new MockElement('div', { 'data-testid': 'resource-card' });
  const vImg2 = new MockElement('img', { dataset: { src: 'https://vecteezy.com/thumb2.jpg' } });
  vCard2.appendChild(vImg2);

  docVecteezy.body.appendChild(vCard1);
  docVecteezy.body.appendChild(vCard2);

  const vCards = vecteezy.getAssetCards();
  assert(vCards.length === 2, 'getAssetCards returns 2 resource cards');
  assert(vecteezy.getThumbnailUrl(vCard1) === 'https://vecteezy.com/thumb1.jpg', 'getThumbnailUrl extracts preview src');
  assert(vecteezy.getThumbnailUrl(vCard2) === 'https://vecteezy.com/thumb2.jpg', 'getThumbnailUrl extracts dataset.src fallback');
  assert(vecteezy.getThumbnailUrl(null) === null, 'getThumbnailUrl safely returns null for null element');

  // 2F. selectCard
  vecteezy.selectCard(vCard1);
  assert(vCard1.clickCount === 1, 'selectCard triggers click on resource card');
  vecteezy.selectCard(null); // Null-safe
  assert(true, 'selectCard is null-safe');

  // 2G. Scoped Right Panel Editor Setup & waitForEditorReady
  // Simulate the real Vecteezy DOM where MuiGrid-grid-xs-9 (.right) precedes MuiGrid-grid-xs-3 (.right)
  const vAssetGridPanel = new MockElement('div', { class: 'MuiGrid-grid-xs-9 right' });
  const vPaginationWrap = new MockElement('div', { 'data-testid': 'text-input' });
  const vPaginationInput = new MockHTMLInputElement({ id: 'undefined-input', value: '1' });
  vPaginationWrap.appendChild(vPaginationInput);
  vAssetGridPanel.appendChild(vPaginationWrap);
  docVecteezy.body.appendChild(vAssetGridPanel);

  const vRightPanel = new MockElement('div', { class: 'MuiGrid-grid-xs-3 right' });
  const vHeaderH6 = new MockElement('h6', { textContent: '(1) Files selected' });
  vRightPanel.appendChild(vHeaderH6);
  const vTitleWrap = new MockElement('div', { 'data-testid': 'text-input' });
  const vTitleInput = new MockHTMLInputElement({ id: 'title-input' });
  const vTitleClearIcon = new MockElement('svg', { position: 'end' });
  vTitleWrap.appendChild(vTitleInput);
  vTitleWrap.appendChild(vTitleClearIcon);
  vRightPanel.appendChild(vTitleWrap);
  docVecteezy.body.appendChild(vRightPanel);

  const vResolvedForm = vecteezy.getEditorForm();
  assert(vResolvedForm === vRightPanel, 'getEditorForm resolves MuiGrid-grid-xs-3 and ignores MuiGrid-grid-xs-9');

  const vReadyResult = await vecteezy.waitForEditorReady(vCard1, 500);
  assert(vReadyResult === true, 'waitForEditorReady resolves true when #title-input is present in right panel');

  // 2H. clearMetadata (Title clear X icon & Keywords bulk ClearIcon)
  vTitleInput.value = 'Old Vecteezy Title';
  const vKwContainer = new MockElement('div');
  const vTaggerWrap = new MockElement('div', { 'data-testid': 'tagger-input' });
  const vKwInput = new MockHTMLInputElement();
  vTaggerWrap.appendChild(vKwInput);
  const vKwClearWrap = new MockElement('div', { class: 'sc-irCEUn' });
  const vKwClearIcon = new MockElement('svg', { 'data-testid': 'ClearIcon' });
  vKwClearWrap.appendChild(vKwClearIcon);
  vKwContainer.appendChild(vTaggerWrap);
  vKwContainer.appendChild(vKwClearWrap);
  vRightPanel.appendChild(vKwContainer);

  await vecteezy.clearMetadata();
  assert(vTitleClearIcon.clickCount === 1, 'clearMetadata clicks title clear X icon');
  assert(vKwClearIcon.clickCount === 1, 'clearMetadata clicks keywords bulk ClearIcon');

  const vClearKwResult = await vecteezy.clearKeywords();
  assert(vClearKwResult === true, 'clearKeywords returns true');

  // 2I. dismissProhibitedModal
  const prohibitedModal = new MockElement('div', { 'data-testid': 'prohibited-terms-modal' });
  const modalActions = new MockElement('div', { 'data-testid': 'modal-actions' });
  const closeBtn = new MockElement('button', { textContent: 'Close' });
  modalActions.appendChild(closeBtn);
  prohibitedModal.appendChild(modalActions);
  docVecteezy.body.appendChild(prohibitedModal);

  const dismissed = vecteezy.dismissProhibitedModal();
  assert(dismissed === true, 'dismissProhibitedModal finds modal and returns true');
  assert(closeBtn.clickCount === 1, 'dismissProhibitedModal clicks Close button');

  docVecteezy.body.removeChild(prohibitedModal);
  assert(vecteezy.dismissProhibitedModal() === false, 'dismissProhibitedModal returns false when modal absent');

  // 2J. fillMetadata (Scoped to right panel: License, AI checkbox, Software, Title, Keywords)
  // License radios inside radio-group
  const vRadioGroup = new MockElement('div', { 'data-testid': 'radio-group' });
  const labelPro = new MockElement('label', { 'data-testid': 'radio-input' });
  const radioPro = new MockHTMLInputElement({ type: 'radio', value: 'pro' });
  labelPro.appendChild(radioPro);

  const labelFree = new MockElement('label', { 'data-testid': 'radio-input' });
  const radioFree = new MockHTMLInputElement({ type: 'radio', value: 'free', checked: true });
  labelFree.appendChild(radioFree);

  const labelEditorial = new MockElement('label', { 'data-testid': 'radio-input' });
  const radioEditorial = new MockHTMLInputElement({ type: 'radio', value: 'editorial' });
  labelEditorial.appendChild(radioEditorial);

  vRadioGroup.appendChild(labelPro);
  vRadioGroup.appendChild(labelFree);
  vRadioGroup.appendChild(labelEditorial);
  vRightPanel.appendChild(vRadioGroup);

  // AI elements inside right panel
  const vAiSection = new MockElement('div', { 'data-testid': 'ai-generated-section' });
  const vAiCheckbox = new MockHTMLInputElement({ type: 'checkbox', value: 'ai_generated' });
  const vDropdownTrigger = new MockElement('div', { role: 'button' });
  const vCustomInput = new MockHTMLInputElement({ id: 'undefined-input', type: 'text' });
  vAiSection.appendChild(vAiCheckbox);
  vAiSection.appendChild(vDropdownTrigger);
  vAiSection.appendChild(vCustomInput);
  vRightPanel.appendChild(vAiSection);

  const liMidjourney = new MockElement('li', { 'data-value': 'midjourney', textContent: 'Midjourney' });
  const liStable = new MockElement('li', { 'data-value': 'stable_diffusion', textContent: 'Stable Diffusion' });
  const liDalle = new MockElement('li', { 'data-value': 'dall_e', textContent: 'DALL·E' });
  const liOther = new MockElement('li', { 'data-value': 'other', textContent: 'Other' });
  docVecteezy.body.appendChild(liMidjourney);
  docVecteezy.body.appendChild(liStable);
  docVecteezy.body.appendChild(liDalle);
  docVecteezy.body.appendChild(liOther);

  // Run fillMetadata with Pro license and Midjourney
  const vzMetadata1 = {
    title: 'Modern Minimalist Architecture Building Exterior with Geometric Lines and Blue Sky Background',
    keywords: ['architecture', 'building', 'exterior', 'modern', 'minimalist', 'geometric', 'facade']
  };

  const vzResult1 = await vecteezy.fillMetadata(vzMetadata1, {
    licenseType: 'pro',
    isAiGenerated: true,
    aiSoftware: 'Midjourney'
  });

  assert(vzResult1 === true, 'fillMetadata returns true');
  assert(radioPro.checked === true, 'fillMetadata clicks Pro license radio');
  assert(vAiCheckbox.checked === true, 'fillMetadata checks AI checkbox');
  assert(liMidjourney.clickCount >= 1, 'fillMetadata selects Midjourney software');
  assert(vTitleInput.value === vzMetadata1.title, 'fillMetadata injects single-string title');
  assert(vKwInput.value === 'facade', 'fillMetadata sets last tag sequentially without comma delimiter error');

  const vEnterDispatchedCount = vKwInput.eventsDispatched.filter(
    (e) => e.type === 'keydown' && e.key === 'Enter'
  ).length;
  assert(vEnterDispatchedCount === vzMetadata1.keywords.length, `simulateEnterKey dispatched for every tag (${vEnterDispatchedCount}/${vzMetadata1.keywords.length})`);

  const vCommaDispatchedCount = vKwInput.eventsDispatched.filter(
    (e) => e.type === 'keydown' && e.key === ','
  ).length;
  assert(vCommaDispatchedCount === vzMetadata1.keywords.length, `Comma key dispatched for every tag (${vCommaDispatchedCount}/${vzMetadata1.keywords.length})`);

  // Test Editorial license and "Other" custom tool name flow
  const vzResult2 = await vecteezy.fillMetadata({
    title: 'Press Conference Event in Geneva'
  }, {
    licenseType: 'editorial',
    isAiGenerated: true,
    aiSoftware: 'Other',
    customAiSoftware: 'Flux.1 Pro'
  });

  assert(radioEditorial.checked === true, 'fillMetadata clicks Editorial license radio');
  assert(liOther.clickCount >= 1, 'fillMetadata clicks "Other" software option');
  assert(vCustomInput.value === 'Flux.1 Pro', 'fillMetadata injects custom software name into input#undefined-input');

  const customEnterDispatched = vCustomInput.eventsDispatched.some(
    (e) => e.type === 'keydown' && e.key === 'Enter'
  );
  assert(customEnterDispatched === true, 'fillMetadata dispatches Enter key on custom software input');
  assert((vCustomInput.blurCount || 0) >= 1, 'fillMetadata blurs custom software input after Enter');

  // Test AI disabled flow
  await vecteezy.fillMetadata({ title: 'Stock Vector' }, { isAiGenerated: false });
  assert(vAiCheckbox.checked === false, 'fillMetadata unchecks AI checkbox when isAiGenerated: false');

  // 2K. bulkSave Strategy (Deselect all -> Select all -> Save changes -> Deselect all)
  const filterBar = new MockElement('div', { 'data-testid': 'filter-bar' });
  const deselectBtn = new MockElement('button', { textContent: 'Deselect all' });
  const selectAllBtn = new MockElement('button', { textContent: 'Select all' });
  filterBar.appendChild(deselectBtn);
  filterBar.appendChild(selectAllBtn);

  const saveChangesIcon = new MockElement('div', { 'data-testid': 'save-changes-icon' });
  docVecteezy.body.appendChild(filterBar);
  docVecteezy.body.appendChild(saveChangesIcon);

  const bulkSaveResult = await vecteezy.bulkSave();
  assert(deselectBtn.clickCount === 2, 'bulkSave clicks "Deselect all" button before and after save');
  assert(selectAllBtn.clickCount === 1, 'bulkSave clicks "Select all" button');
  assert(saveChangesIcon.clickCount === 1, 'bulkSave clicks "Save changes" icon');
  assert(bulkSaveResult === true, 'bulkSave returns true');

  // 2L. saveDraft & submitForReview
  saveChangesIcon.clickCount = 0;
  const vSaveDraftResult = await vecteezy.saveDraft();
  assert(saveChangesIcon.clickCount === 1, 'saveDraft clicks save-changes-icon');
  assert(vSaveDraftResult === true, 'saveDraft returns true');

  const vSubmitBtn = new MockElement('button', { 'data-testid': 'submit-button', textContent: 'Submit' });
  docVecteezy.body.appendChild(vSubmitBtn);
  const vSubmitResult = await vecteezy.submitForReview();
  assert(vSubmitBtn.clickCount === 1, 'submitForReview clicks submit-button');
  assert(vSubmitResult === true, 'submitForReview returns true');

  // 2M. hasExistingMetadata (Vecteezy)
  const vTitleCheck = (vecteezy.getEditorForm() || docVecteezy).querySelector('input#title-input');
  vTitleCheck.value = 'Existing Vecteezy Title';
  assert(vecteezy.hasExistingMetadata() === false, 'Vecteezy: hasExistingMetadata returns false when no tag chips exist');
  const vChip = new MockElement('div', { 'data-testid': 'tag', textContent: 'vector' });
  (vecteezy.getEditorForm() || docVecteezy).appendChild(vChip);
  assert(vecteezy.hasExistingMetadata() === true, 'Vecteezy: hasExistingMetadata returns true when title and tag chips exist');


  // =========================================================================
  // SUMMARY
  // =========================================================================
  console.log(`\n--- TIER 2 ADAPTERS TEST SUITE COMPLETE ---`);
  console.log(`Passed: ${passed}`);
  console.log(`Failed: ${failed}`);

  if (failed > 0) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error('Unhandled error during test run:', err);
  process.exit(1);
});
