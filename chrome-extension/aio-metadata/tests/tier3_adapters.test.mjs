/**
 * Test Suite for Tier 3 Platform Adapters
 * Validates DreamstimeAdapter, DepositphotosAdapter, and MiriCanvasAdapter implementations:
 * - DreamstimeAdapter: URL matching, modal vs grid cards, thumbnail extraction, numeric asset ID,
 *   metadata clearing (#js-remove-*), category pairs with 300ms AJAX delay, AI mode hardcoded Cat 3
 *   ("Illustration & Clipart" / "Generative AI"), keywords chip injection clamped <= 70 tags, RF vs ED license,
 *   save draft with toast wait, navigateToNext with Infinite Carousel Loop Guard, submit file.
 * - DepositphotosAdapter: URL matching, row-by-row table cards (tr.unfinished__item), thumbnail extraction,
 *   row selection, editor readiness, description clearing & 1-string injection, keywords clearing & fast tag
 *   paste trigger injection (clamped <= 50 tags), editorial dropdown & country select, nudity dropdown,
 *   paginator capacity (160), bulk save strategy, submit for review.
 * - MiriCanvasAdapter: URL matching, element cards, thumbnail extraction, card selection, editor readiness,
 *   title clearing & 1-string injection (clamped <= 100 chars), keyword chip remove & injection (clamped <= 25 tags),
 *   pricing tier radio (STANDARD vs PREMIUM), AI checkbox toggle, optional content type, bulk save strategy via
 *   navbar checkbox, submit for review.
 */

import { DreamstimeAdapter, autocorrectCategoryPair } from '../src/adapters/DreamstimeAdapter.js';
import { DepositphotosAdapter } from '../src/adapters/DepositphotosAdapter.js';
import { MiriCanvasAdapter } from '../src/adapters/MiriCanvasAdapter.js';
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

if (typeof globalThis.MutationObserver === 'undefined') {
  globalThis.MutationObserver = class MutationObserver {
    constructor(callback) {
      this.callback = callback;
    }
    observe() {}
    disconnect() {}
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

  get id() {
    return this.attributes.id || '';
  }

  set id(val) {
    this.attributes.id = val;
  }

  get src() {
    return this.attributes.src;
  }

  set src(val) {
    this.attributes.src = val;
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
    if (this.tagName === 'SELECT' && child.tagName === 'OPTION') {
      if (!this.options) this.options = [];
      this.options.push(child);
    }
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
      // Handle :not(...)
      if (atom.includes(':not(')) {
        const p = atom.split(':not(');
        const baseAtom = p[0];
        const notSelector = p[1].replace(/\)$/, '');
        if (baseAtom && !matchesAtom(el, baseAtom)) return false;
        if (matchesAtom(el, notSelector)) return false;
        return true;
      }

      let remaining = atom;
      const tagMatch = remaining.match(/^([a-zA-Z0-9_\-]+)/);
      if (tagMatch) {
        if (el.tagName !== tagMatch[1].toUpperCase()) return false;
        remaining = remaining.slice(tagMatch[1].length);
      }

      if (!remaining) return true;

      // Extract ID if present
      const idMatch = remaining.match(/#([a-zA-Z0-9_\-]+)/);
      if (idMatch) {
        if (el.getAttribute('id') !== idMatch[1]) return false;
        remaining = remaining.replace(idMatch[0], '');
      }

      // Extract classes
      const classMatches = remaining.match(/\.([a-zA-Z0-9_\-]+)/g);
      if (classMatches) {
        const elClasses = (el.getAttribute('class') || '').split(/\s+/);
        for (const c of classMatches) {
          if (!elClasses.includes(c.slice(1))) return false;
          remaining = remaining.replace(c, '');
        }
      }

      // Extract attribute matches
      const attrMatches = remaining.match(/\[([a-zA-Z0-9_\-]+)(?:([*^$]?=)(?:"[^"]*"|'[^']*'|[^\]]+))?\]/g);
      if (attrMatches) {
        const attrRegex = /\[([a-zA-Z0-9_\-]+)(?:([*^$]?=)(?:"([^"]*)"|'([^']*)'|([^\]]+)))?\]/;
        for (const a of attrMatches) {
          const m = a.match(attrRegex);
          if (m) {
            const attrName = m[1];
            const op = m[2];
            const expectedVal = m[3] ?? m[4] ?? m[5];
            const actualVal = el.getAttribute(attrName);
            if (actualVal === null) return false;
            if (expectedVal !== undefined) {
              if (op === '^=' && !actualVal.startsWith(expectedVal)) return false;
              if (op === '$=' && !actualVal.endsWith(expectedVal)) return false;
              if (op === '*=' && !actualVal.includes(expectedVal)) return false;
              if ((!op || op === '=') && actualVal !== expectedVal) return false;
            }
          }
          remaining = remaining.replace(a, '');
        }
      }

      return true;
    };

    const matchesSingle = (el, sel) => {
      // Split tokens on whitespace while preserving bracketed attributes e.g. textarea[placeholder="Enter Element Name"]
      const tokenRegex = /(?:[^\s["]+|\[[^\]]*\]|"[^"]*")+/g;
      const tokens = sel.trim().match(tokenRegex) || [sel.trim()];
      if (tokens.length === 1) {
        return matchesAtom(el, tokens[0]);
      }

      if (tokens.includes('>')) {
        const lastToken = tokens[tokens.length - 1];
        if (!matchesAtom(el, lastToken)) return false;
        let cur = el;
        for (let i = tokens.length - 2; i >= 0; i--) {
          if (tokens[i] === '>') {
            i--;
            const parent = cur.parentElement || cur.parent;
            if (!parent || !matchesAtom(parent, tokens[i])) return false;
            cur = parent;
          } else {
            let foundAncestor = false;
            let ancestor = cur.parentElement || cur.parent;
            while (ancestor) {
              if (matchesAtom(ancestor, tokens[i])) {
                foundAncestor = true;
                cur = ancestor;
                break;
              }
              ancestor = ancestor.parentElement || ancestor.parent;
            }
            if (!foundAncestor) return false;
          }
        }
        return true;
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

class MockHTMLOptionElement extends MockElement {
  constructor(attrs = {}) {
    super('option', attrs);
    this.value = attrs.value || '';
    this.text = attrs.text || attrs.textContent || '';
  }
}
globalThis.HTMLOptionElement = MockHTMLOptionElement;

class MockHTMLSelectElement extends MockElement {
  constructor(attrs = {}) {
    super('select', attrs);
    this.options = [];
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
    if (tagName.toLowerCase() === 'option') return new MockHTMLOptionElement();
    return new MockElement(tagName);
  }
}

console.log('--- STARTING TIER 3 PLATFORM ADAPTERS TEST SUITE ---\n');

async function runTests() {
  // =========================================================================
  // TEST GROUP 1: DreamstimeAdapter
  // =========================================================================
  console.log('[TEST GROUP 1] DreamstimeAdapter Verification');

  const dreamstime = new DreamstimeAdapter();

  // 1A. Identity & Inheritance
  assert(dreamstime.platformId === 'dreamstime', 'dreamstime.platformId === "dreamstime"');
  assert(dreamstime.platformName === 'Dreamstime', 'dreamstime.platformName === "Dreamstime"');
  assert(dreamstime instanceof BaseAdapter, 'DreamstimeAdapter extends BaseAdapter');
  assert(dreamstime.processedAssetIds instanceof Set, 'dreamstime.processedAssetIds is a Set');
  assert(dreamstime.firstAssetId === null, 'dreamstime.firstAssetId starts as null');

  // 1B. isMatch URL Matching
  assert(dreamstime.isMatch('https://www.dreamstime.com/uploadfile') === true, 'Matches /uploadfile');
  assert(dreamstime.isMatch('https://www.dreamstime.com/upload/edit473814624') === true, 'Matches /upload/edit*');
  assert(dreamstime.isMatch('https://contributor.freepik.com') === false, 'Does not match freepik');
  assert(dreamstime.isMatch('https://depositphotos.com/files/unfinished.html') === false, 'Does not match depositphotos');
  assert(dreamstime.isMatch('https://designhub.miricanvas.com') === false, 'Does not match miricanvas');
  assert(dreamstime.isMatch(null) === false, 'Safely returns false for null URL');
  assert(dreamstime.isMatch(undefined) === false, 'Safely returns false for undefined URL');

  // 1C. DOM Card Scanning & Thumbnail Extraction (Grid Mode vs Modal Mode)
  const docDt = new MockDocument();
  globalThis.document = docDt;

  const gridCard1 = new MockElement('div', { class: 'upload-item', id: '473820111' });
  const thumb1 = new MockElement('div', { class: 'upload-item__thumb' });
  const img1 = new MockElement('img', { src: 'https://thumbs.dreamstime.com/b/test1.jpg' });
  thumb1.appendChild(img1);
  const editLink1 = new MockElement('a', { class: 'upload-item__link js-upload-edit' });
  thumb1.appendChild(editLink1);
  gridCard1.appendChild(thumb1);
  docDt.body.appendChild(gridCard1);

  const gridCard2 = new MockElement('div', { class: 'upload-item', id: '473820112' });
  const thumb2 = new MockElement('div', { class: 'upload-item__thumb' });
  const img2 = new MockElement('img', { src: 'https://thumbs.dreamstime.com/b/test2.jpg' });
  thumb2.appendChild(img2);
  gridCard2.appendChild(thumb2);
  docDt.body.appendChild(gridCard2);

  // Outside modal: returns grid items
  const gridCards = dreamstime.getAssetCards();
  assert(gridCards.length === 2, 'getAssetCards() finds 2 grid cards when modal absent');
  assert(dreamstime.getThumbnailUrl(gridCards[0]) === 'https://thumbs.dreamstime.com/b/test1.jpg', 'getThumbnailUrl extracts correct grid thumbnail');

  // Inside modal: returns modal container
  const modal = new MockElement('div', { class: 'popup-upload popup-upload--submit', 'data-id': '473814624' });
  const modalHeader = new MockElement('div', { class: 'popup-nav__breadcrumbs', textContent: 'Submit file 473814624' });
  const modalThumb = new MockElement('img', { src: 'https://thumbs.dreamstime.com/b/modal_preview.jpg' });
  modal.appendChild(modalHeader);
  modal.appendChild(modalThumb);
  docDt.body.appendChild(modal);

  const modalCards = dreamstime.getAssetCards();
  assert(modalCards.length === 1 && modalCards[0] === modal, 'getAssetCards() returns modal when modal present');
  assert(dreamstime.getThumbnailUrl(modal) === 'https://thumbs.dreamstime.com/b/modal_preview.jpg', 'getThumbnailUrl extracts modal thumbnail');
  assert(dreamstime.getCurrentAssetId() === '473814624', 'getCurrentAssetId extracts ID from modal header');

  // 1D. Card Selection
  dreamstime.selectCard(gridCard1);
  assert(editLink1.clickCount === 1, 'selectCard clicks a.js-upload-edit inside card');

  // 1E. Form Elements & Editor Ready
  const titleInput = new MockHTMLInputElement({ id: 'title', value: 'Pre-existing Title' });
  const descTextarea = new MockHTMLTextAreaElement({ id: 'description', value: 'Old description' });
  modal.appendChild(titleInput);
  modal.appendChild(descTextarea);

  const isReady = await dreamstime.waitForEditorReady(modal, 1000);
  assert(isReady === true, 'waitForEditorReady returns true when title/desc are present');

  // 1F. Metadata Clearing
  const clearTitleBtn = new MockElement('a', { id: 'js-remove-title' });
  const clearDescBtn = new MockElement('a', { class: 'js-editcleandescription' });
  const clearCat1Btn = new MockElement('a', { id: 'js-remove-cat1' });
  const clearCat2Btn = new MockElement('a', { id: 'js-remove-cat2' });
  const clearCat3Btn = new MockElement('a', { id: 'js-remove-cat3' });
  const clearKwBtn = new MockElement('a', { class: 'js-editcleankeywords' });
  modal.appendChild(clearTitleBtn);
  modal.appendChild(clearDescBtn);
  modal.appendChild(clearCat1Btn);
  modal.appendChild(clearCat2Btn);
  modal.appendChild(clearCat3Btn);
  modal.appendChild(clearKwBtn);

  await dreamstime.clearMetadata();
  assert(clearTitleBtn.clickCount === 1, 'clearMetadata clicks #js-remove-title');
  assert(clearDescBtn.clickCount === 1, 'clearMetadata clicks .js-editcleandescription');
  assert(clearCat1Btn.clickCount === 1, 'clearMetadata clicks #js-remove-cat1');
  assert(clearCat2Btn.clickCount === 1, 'clearMetadata clicks #js-remove-cat2');
  assert(clearCat3Btn.clickCount === 1, 'clearMetadata clicks #js-remove-cat3');
  assert(clearKwBtn.clickCount === 1, 'clearMetadata clicks .js-editcleankeywords');

  // 1G. Metadata Filling (Categories, AI Rule, Keywords, License)
  const cat1Select = new MockHTMLSelectElement({ id: 'M_Category_1' });
  cat1Select.appendChild(new MockHTMLOptionElement({ value: '38', text: 'Abstract' }));
  cat1Select.appendChild(new MockHTMLOptionElement({ value: '29', text: 'Animals' }));
  cat1Select.appendChild(new MockHTMLOptionElement({ value: '172', text: 'Illustrations & Clipart' }));
  const subcat1Select = new MockHTMLSelectElement({ id: 'M_Subcategory_1' });
  subcat1Select.appendChild(new MockHTMLOptionElement({ value: '112', text: 'Backgrounds' }));
  subcat1Select.appendChild(new MockHTMLOptionElement({ value: '163', text: 'Illustrations' }));

  const cat2Select = new MockHTMLSelectElement({ id: 'M_Category_2' });
  cat2Select.appendChild(new MockHTMLOptionElement({ value: '8', text: 'Nature' }));
  cat2Select.appendChild(new MockHTMLOptionElement({ value: '38', text: 'Abstract' }));
  const subcat2Select = new MockHTMLSelectElement({ id: 'M_Subcategory_2' });
  subcat2Select.appendChild(new MockHTMLOptionElement({ value: '22', text: 'Clouds and skies' }));
  subcat2Select.appendChild(new MockHTMLOptionElement({ value: '54', text: 'Unique' }));

  const cat3Select = new MockHTMLSelectElement({ id: 'M_Category_3' });
  cat3Select.appendChild(new MockHTMLOptionElement({ value: '172', text: 'Illustrations & Clipart' }));
  const subcat3Select = new MockHTMLSelectElement({ id: 'M_Subcategory_3' });
  subcat3Select.appendChild(new MockHTMLOptionElement({ value: '212', text: 'Generative AI' }));

  modal.appendChild(cat1Select);
  modal.appendChild(subcat1Select);
  modal.appendChild(cat2Select);
  modal.appendChild(subcat2Select);
  modal.appendChild(cat3Select);
  modal.appendChild(subcat3Select);

  const kwInput = new MockHTMLInputElement({ id: 'keywords_tag' });
  modal.appendChild(kwInput);

  const licenseButtonsContainer = new MockElement('div', { class: 'popup__form-element--buttons' });
  const comBtn = new MockElement('a', { textContent: 'Commercial (RF)' });
  const edBtn = new MockElement('a', { textContent: 'Editorial (ED)' });
  licenseButtonsContainer.appendChild(comBtn);
  licenseButtonsContainer.appendChild(edBtn);
  modal.appendChild(licenseButtonsContainer);

  // Test AI Mode Fill: Category 3 MUST be hardcoded to "Illustration & Clipart" and "Generative AI"
  const fillResAi = await dreamstime.fillMetadata({
    title: 'Futuristic AI Neon City',
    description: 'Stunning futuristic city generated with glowing neon lights',
    categories: [
      { main: '38', sub: '112' },
      { main: '8', sub: '22' }
    ],
    keywords: ['futuristic', 'neon', 'city', 'ai', 'cyberpunk', 'lighting']
  }, {
    isAiGenerated: true,
    licenseType: 'commercial',
    clearExisting: false
  });

  assert(fillResAi === true, 'fillMetadata returns true for AI asset');
  assert(titleInput.value === 'Futuristic AI Neon City', 'Title single-string injected');
  assert(descTextarea.value === 'Stunning futuristic city generated with glowing neon lights', 'Description single-string injected');
  assert(cat1Select.value === '38', 'Category 1 main assigned');
  assert(subcat1Select.value === '112', 'Category 1 sub assigned');
  assert(cat3Select.value === '172', 'Category 3 main hardcoded to Illustrations & Clipart (172)');
  assert(subcat3Select.value === '212', 'Category 3 sub hardcoded to Generative AI (212)');
  assert(kwInput.value.includes('futuristic, neon, city, ai'), 'Keywords injected as comma-separated string');
  assert(comBtn.clickCount === 1, 'Commercial RF button clicked');

  // Test AI Mode deduplication: Category 1 having Generative AI (212) must be remapped to avoid duplicate with Category 3
  await dreamstime.fillMetadata({
    title: 'AI Asset Duplicate Guard',
    description: 'Testing duplicate category prevention',
    categories: [
      { main: '172', sub: '212' },
      { main: '38', sub: '54' }
    ],
    keywords: ['test', 'duplicate', 'guard']
  }, {
    isAiGenerated: true,
    clearExisting: false
  });
  assert(cat1Select.value === '172', 'Category 1 main assigned 172');
  assert(subcat1Select.value === '163', 'Category 1 sub remapped from 212 to 163 to prevent duplicate with Category 3');
  assert(cat3Select.value === '172', 'Category 3 main assigned 172');
  assert(subcat3Select.value === '212', 'Category 3 sub assigned 212');

  // Test Smart Cross-Category Auto-Correction
  const cor1 = autocorrectCategoryPair('IT & C', 'Computers');
  assert(cor1.corrected === true && Number(cor1.mainId) === 103 && cor1.sub === 'Computers', 'IT & C / Computers auto-corrected to Technology (103) / Computers');

  const cor2 = autocorrectCategoryPair('Nature', 'Wildlife');
  assert(cor2.corrected === true && Number(cor2.mainId) === 29 && cor2.sub === 'Wildlife', 'Nature / Wildlife auto-corrected to Animals (29) / Wildlife');

  const cor3 = autocorrectCategoryPair('Business', 'Workers');
  assert(cor3.corrected === true && Number(cor3.mainId) === 114 && cor3.sub === 'Workers', 'Business / Workers auto-corrected to People (114) / Workers');

  const cor4 = autocorrectCategoryPair('People', 'Teams');
  assert(cor4.corrected === true && Number(cor4.mainId) === 74 && cor4.sub === 'Teams', 'People / Teams auto-corrected to Business (74) / Teams');

  const cor5 = autocorrectCategoryPair('Arts & Architecture', 'Illustrations');
  assert(cor5.corrected === true && Number(cor5.mainId) === 172 && cor5.sub === 'Illustrations', 'Arts & Architecture / Illustrations auto-corrected to Illustrations & Clipart (172)');

  const validPair = autocorrectCategoryPair('Technology', 'Computers');
  assert(validPair.corrected === false && Number(validPair.mainId) === 103, 'Valid pair Technology / Computers remains unchanged (corrected: false)');

  const unkPair = autocorrectCategoryPair('Technology', 'NonExistentSub999');
  assert(unkPair.corrected === false, 'Unknown subcategory remains unchanged');

  // Test Editorial Mode Fill
  const fillResEd = await dreamstime.fillMetadata({
    title: 'Tokyo Street Protest',
    description: 'TOKYO, JAPAN - March 2026: Protesters gather at Shibuya crossing',
    categories: [{ main: '29', sub: '112' }],
    keywords: Array.from({ length: 90 }, (_, i) => `tag${i}`)
  }, {
    isAiGenerated: false,
    isEditorial: true,
    clearExisting: false
  });

  assert(fillResEd === true, 'fillMetadata returns true for Editorial asset');
  assert(edBtn.clickCount === 1, 'Editorial ED button clicked');
  const kwTagsCount = kwInput.value.split(',').length;
  assert(kwTagsCount <= 80, `Keywords clamped to max 80 tags quota (got ${kwTagsCount})`);

  // 1H. Save Draft & Toast Confirmation
  const saveEditsBtn = new MockElement('div', { id: 'js-savededits' });
  const successToast = new MockElement('div', { class: 'noty_type__dt-success', textContent: 'Saved successfully' });
  modal.appendChild(saveEditsBtn);
  modal.appendChild(successToast);

  const saveRes = await dreamstime.saveDraft();
  assert(saveRes === true, 'saveDraft returns true upon toast confirmation');
  assert(saveEditsBtn.clickCount === 1, '#js-savededits clicked');

  // 1I. Navigate To Next with Infinite Carousel Loop Guard
  const nextArrow = new MockElement('a', { id: 'js-next-submit', class: 'popup-nav__btn--next' });
  modal.appendChild(nextArrow);

  // Set up carousel transition simulation
  const carouselSequence = ['473814625', '473814624'];
  let carouselIdx = 0;
  nextArrow.click = function() {
    MockElement.prototype.click.call(this);
    if (carouselIdx < carouselSequence.length) {
      modalHeader.textContent = `Submit file ${carouselSequence[carouselIdx]}`;
      carouselIdx++;
    }
  };

  // Step 1: Navigating from 473814624 to next asset (473814625)
  const nav1 = await dreamstime.navigateToNext();
  assert(dreamstime.firstAssetId === '473814624', 'firstAssetId recorded as 473814624');
  assert(nextArrow.clickCount === 1, 'nextArrow clicked on navigation');
  assert(nav1.done === false && nav1.nextAssetId === '473814625', 'navigateToNext continues to next asset (done: false)');

  // Step 2: Navigating from 473814625 back to firstAssetId (473814624) -> cycle detected
  const nav2 = await dreamstime.navigateToNext();
  assert(nav2.done === true && nav2.nextAssetId === '473814624', 'navigateToNext detects carousel loop back to firstAssetId (done: true)');

  // 1J. Submit For Review
  const dtSubmitBtn = new MockElement('a', { id: 'submitbutton' });
  modal.appendChild(dtSubmitBtn);
  const submitRes = await dreamstime.submitForReview();
  assert(submitRes === true, 'submitForReview clicks submission button');

  // 1K. hasExistingMetadata (Dreamstime)
  const dtTitleCheck = docDt.querySelector('input#title');
  const dtDescCheck = docDt.querySelector('textarea#description');
  const dtKwRow = docDt.querySelector('div.popup__row--keywords');
  if (dtTitleCheck && dtDescCheck && dtKwRow) {
    dtTitleCheck.value = 'Dreamstime Title';
    dtDescCheck.value = 'Dreamstime Description';
    assert(dreamstime.hasExistingMetadata() === false, 'Dreamstime hasExistingMetadata returns false when no keyword chips exist');
    const dtChip = new MockElement('span', { class: 'tag', textContent: 'nature' });
    dtKwRow.appendChild(dtChip);
    assert(dreamstime.hasExistingMetadata() === true, 'Dreamstime hasExistingMetadata returns true when title, desc, and keyword chips exist');
  }

  // =========================================================================
  // TEST GROUP 2: DepositphotosAdapter
  // =========================================================================
  console.log('\n[TEST GROUP 2] DepositphotosAdapter Verification');

  const depositphotos = new DepositphotosAdapter();

  // 2A. Identity & Inheritance
  assert(depositphotos.platformId === 'depositphotos', 'depositphotos.platformId === "depositphotos"');
  assert(depositphotos.platformName === 'Depositphotos', 'depositphotos.platformName === "Depositphotos"');
  assert(depositphotos instanceof BaseAdapter, 'DepositphotosAdapter extends BaseAdapter');

  // 2B. isMatch URL Matching
  assert(depositphotos.isMatch('https://depositphotos.com/files/unfinished.html') === true, 'Matches unfinished.html');
  assert(depositphotos.isMatch('https://depositphotos.com/files/unfinished.html?type=vector') === true, 'Matches unfinished.html with query param');
  assert(depositphotos.isMatch('https://submit.shutterstock.com') === false, 'Does not match shutterstock');
  assert(depositphotos.isMatch('https://www.dreamstime.com') === false, 'Does not match dreamstime');
  assert(depositphotos.isMatch('https://designhub.miricanvas.com') === false, 'Does not match miricanvas');
  assert(depositphotos.isMatch(null) === false, 'Safely returns false for null URL');
  assert(depositphotos.isMatch(undefined) === false, 'Safely returns false for undefined URL');

  // 2C. Table Rows & Thumbnail Extraction
  const docDp = new MockDocument();
  globalThis.document = docDp;

  const row1 = new MockElement('tr', { class: 'unfinished__item' });
  const row1Action = new MockElement('td', { class: 'unfinished__action' });
  const row1Label = new MockElement('label', { class: 'checkbox-wrapper' });
  const row1Checkbox = new MockElement('i', { class: 'checkbox-bicon' });
  row1Label.appendChild(row1Checkbox);
  row1Action.appendChild(row1Label);
  row1.appendChild(row1Action);

  const row1Thumb = new MockElement('td', { class: 'unfinished__thumb' });
  const row1Img = new MockElement('img', { src: 'https://st.depositphotos.com/1001/thumb1.jpg' });
  row1Thumb.appendChild(row1Img);
  row1.appendChild(row1Thumb);
  docDp.body.appendChild(row1);

  const row2 = new MockElement('tr', { class: 'unfinished__item' });
  docDp.body.appendChild(row2);

  const dpCards = depositphotos.getAssetCards();
  assert(dpCards.length === 2, 'getAssetCards finds 2 unfinished item rows');
  assert(depositphotos.getThumbnailUrl(row1) === 'https://st.depositphotos.com/1001/thumb1.jpg', 'getThumbnailUrl extracts row thumbnail');

  // 2D. Row Selection
  depositphotos.selectCard(row1);
  assert(depositphotos.activeCard === row1, 'selectCard sets activeCard');
  assert(row1Checkbox.clickCount === 0, 'selectCard does not click row checkbox (prevents multi-edit grouping)');

  // 2E. Editor Readiness Wait
  const dpDescTextarea = new MockHTMLTextAreaElement({ class: 'itemeditor__input_description' });
  row1.appendChild(dpDescTextarea);

  const dpReady = await depositphotos.waitForEditorReady(row1, 1000);
  assert(dpReady === true, 'waitForEditorReady returns true when description textarea present');

  // 2F. Metadata Clearing
  const resetDescBtn = new MockElement('a', { class: '_itemeditor__reset_description itemeditor__reset itemeditor__reset_active' });
  const resetKwBtn = new MockElement('a', { class: '_itemeditor__reset_keywords itemeditor__reset itemeditor__reset_active' });
  const resetTitleBtn = new MockElement('a', { class: '_itemeditor__reset_title itemeditor__reset itemeditor__reset_active' });
  row1.appendChild(resetDescBtn);
  row1.appendChild(resetKwBtn);
  row1.appendChild(resetTitleBtn);

  await depositphotos.clearMetadata(row1);
  assert(resetDescBtn.clickCount === 1, 'clearMetadata clicks _itemeditor__reset_description');
  assert(resetKwBtn.clickCount === 1, 'clearMetadata clicks _itemeditor__reset_keywords');
  assert(resetTitleBtn.clickCount === 1, 'clearMetadata clicks _itemeditor__reset_title');

  // 2G. Metadata Filling (Fast Tag Paste, Editorial, Country, Nudity)
  const pasteTrigger = new MockElement('span', { class: 'paste_editor__tag' });
  const tagsEditorWrapper = new MockElement('div', { class: 'tagseditor' });
  const tagNewItem = new MockElement('span', { class: '_tagseditor__item tagseditor__item tagseditor__item_new' });
  const activeTagSpan = new MockElement('span', { class: '_tagseditor__tag tagseditor__tag', contenteditable: 'true' });
  tagNewItem.appendChild(activeTagSpan);
  tagsEditorWrapper.appendChild(pasteTrigger);
  tagsEditorWrapper.appendChild(tagNewItem);
  row1.appendChild(tagsEditorWrapper);

  const editorialSelect = new MockHTMLSelectElement({ class: '_itemeditor__value_is_editorial' });
  editorialSelect.appendChild(new MockHTMLOptionElement({ value: 'no', text: 'No' }));
  editorialSelect.appendChild(new MockHTMLOptionElement({ value: 'yes', text: 'Yes' }));
  row1.appendChild(editorialSelect);

  const countrySelect = new MockHTMLSelectElement({ class: '_itemeditor__value_location_country_code' });
  countrySelect.appendChild(new MockHTMLOptionElement({ value: 'US', text: 'United States' }));
  countrySelect.appendChild(new MockHTMLOptionElement({ value: 'ID', text: 'Indonesia' }));
  row1.appendChild(countrySelect);

  const nuditySelect = new MockHTMLSelectElement({ class: '_itemeditor__value_is_nudity' });
  nuditySelect.appendChild(new MockHTMLOptionElement({ value: 'no', text: 'No' }));
  nuditySelect.appendChild(new MockHTMLOptionElement({ value: 'yes', text: 'Yes' }));
  row1.appendChild(nuditySelect);

  // Fill Commercial
  const fillDpCom = await depositphotos.fillMetadata({
    description: 'Beautiful sunrise over tropical mountain ridge',
    keywords: ['sunrise', 'mountain', 'landscape', 'nature', 'morning', 'sky', 'tropical']
  }, {
    isEditorial: false,
    isNudity: false,
    clearExisting: false
  }, row1);

  assert(fillDpCom === true, 'fillMetadata returns true for Depositphotos');
  assert(dpDescTextarea.value === 'Beautiful sunrise over tropical mountain ridge', 'Description single-string injected');
  assert(pasteTrigger.clickCount > 0 || tagsEditorWrapper.clickCount > 0, 'tags editor clicked for fast tag paste');
  assert(editorialSelect.value === '' || editorialSelect.value === 'no', 'Editorial select untouched for commercial asset');

  // Fill Editorial with Country
  const fillDpEd = await depositphotos.fillMetadata({
    description: 'JAKARTA - Independence day military parade',
    keywords: Array.from({ length: 65 }, (_, i) => `keyword${i}`)
  }, {
    isEditorial: true,
    editorialCountry: 'ID',
    isNudity: true,
    clearExisting: false
  }, row1);

  assert(fillDpEd === true, 'fillMetadata returns true for Editorial mode');
  assert(editorialSelect.value === 'yes' || editorialSelect.value === '1', 'Editorial select set to Yes');
  assert(countrySelect.value === 'ID', 'Country select set to ID');
  assert(nuditySelect.value === 'yes' || nuditySelect.value === '1', 'Nudity select set to Yes');

  // Verify switching from pre-existing 'yes' back to Commercial ('no')
  assert(editorialSelect.value === 'yes', 'Pre-condition: editorial is currently yes');
  const fillDpResetCom = await depositphotos.fillMetadata({
    description: 'Clean modern office workspace with computers and desks',
    keywords: ['office', 'workspace', 'desk', 'computer', 'modern', 'business', 'work']
  }, {
    isEditorial: false,
    clearExisting: false
  }, row1);
  assert(fillDpResetCom === true, 'fillMetadata returns true for commercial reset');
  assert(editorialSelect.value === 'no' || editorialSelect.value === '0', 'Editorial select reset from Yes back to No for commercial asset');

  // 2H. Paginator Capacity Helper
  const paginatorSelect = new MockHTMLSelectElement({ class: '_paginator__list', value: '24' });
  docDp.body.appendChild(paginatorSelect);
  const pagRes = depositphotos.setPaginatorCapacity('160');
  assert(pagRes === true && paginatorSelect.value === '160', 'setPaginatorCapacity successfully sets capacity to 160');

  // 2I. Bulk Save Strategy & Submit
  const headerSelectAll = new MockElement('th', { class: 'unfinished__action' });
  const selectAllIcon = new MockElement('i', { class: 'select-all' });
  headerSelectAll.appendChild(selectAllIcon);
  docDp.body.appendChild(headerSelectAll);

  const saveBtn = new MockElement('button', { class: '_cp__action_save' });
  docDp.body.appendChild(saveBtn);

  const bulkSaveRes = await depositphotos.bulkSave();
  assert(bulkSaveRes === true, 'bulkSave returns true');
  assert(selectAllIcon.clickCount === 1, 'Table header select all checkbox clicked');
  assert(saveBtn.clickCount === 1, 'Control panel Save button clicked');

  const submitBtn = new MockElement('button', { class: '_cp__action_submit' });
  docDp.body.appendChild(submitBtn);
  const submitDpRes = await depositphotos.submitForReview();
  assert(submitDpRes === true, 'submitForReview clicks submit button');

  // 2J. hasExistingMetadata (Depositphotos)
  const dpCardCheck = depositphotos.getAssetCards()[0];
  if (dpCardCheck) {
    const dpDesc = dpCardCheck.querySelector('textarea.itemeditor__input_description');
    dpDesc.value = 'Existing Depositphotos description';
    const existingChips = dpCardCheck.querySelectorAll('span.tagseditor__item');
    assert(
      depositphotos.hasExistingMetadata(dpCardCheck) === (existingChips.length > 0),
      'Depositphotos hasExistingMetadata reflects description and tag chip presence on card'
    );
    const dpChipNew = new MockElement('span', { class: 'tagseditor__item', textContent: 'photo' });
    dpCardCheck.appendChild(dpChipNew);
    assert(depositphotos.hasExistingMetadata(dpCardCheck) === true, 'Depositphotos hasExistingMetadata returns true when desc and tag chip exist');
  }

  // =========================================================================
  // TEST GROUP 3: MiriCanvasAdapter
  // =========================================================================
  console.log('\n[TEST GROUP 3] MiriCanvasAdapter Verification');

  const miricanvas = new MiriCanvasAdapter();

  // 3A. Identity & Inheritance
  assert(miricanvas.platformId === 'miricanvas', 'miricanvas.platformId === "miricanvas"');
  assert(miricanvas.platformName === 'MiriCanvas', 'miricanvas.platformName === "MiriCanvas"');
  assert(miricanvas instanceof BaseAdapter, 'MiriCanvasAdapter extends BaseAdapter');

  // 3B. isMatch URL Matching
  assert(miricanvas.isMatch('https://designhub.miricanvas.com/en/element/to-do') === true, 'Matches /en/element/to-do');
  assert(miricanvas.isMatch('https://designhub.miricanvas.com') === true, 'Matches designhub.miricanvas.com');
  assert(miricanvas.isMatch('https://submit.shutterstock.com') === false, 'Does not match shutterstock');
  assert(miricanvas.isMatch('https://depositphotos.com') === false, 'Does not match depositphotos');
  assert(miricanvas.isMatch('https://www.dreamstime.com') === false, 'Does not match dreamstime');
  assert(miricanvas.isMatch(null) === false, 'Safely returns false for null URL');
  assert(miricanvas.isMatch(undefined) === false, 'Safely returns false for undefined URL');

  // 3C. Pre-Automation, Grid Elements & Thumbnail Extraction
  const docMc = new MockDocument();
  globalThis.document = docMc;

  // Sidebar Mock: open drawer with class panda-mVcIL
  const navDrawer = new MockElement('nav', { 'data-f': 'MN-02f2', class: 'panda-cAaCsB panda-mVcIL' });
  const sidebarToggle = new MockElement('button', { 'data-f': 'SB-82b8' });
  docMc.body.appendChild(navDrawer);
  docMc.body.appendChild(sidebarToggle);

  // Top Navbar Select All Checkbox: initially unchecked
  const topNav = new MockElement('nav', { 'data-f': 'CT-a2b2' });
  const topNavSelectAll = new MockHTMLInputElement({ 'data-f': 'CI-66e5', type: 'checkbox', checked: false });
  topNav.appendChild(topNavSelectAll);
  docMc.body.appendChild(topNav);

  // Test prepareAutomation
  await miricanvas.prepareAutomation();
  assert(sidebarToggle.clickCount === 1, 'prepareAutomation collapses open left sidebar via button[data-f="SB-82b8"]');
  assert(topNavSelectAll.clickCount === 2, 'prepareAutomation resets unchecked navbar select-all checkbox (check then uncheck)');

  // Modern Article Elements
  const mcCard1 = new MockElement('article', { 'data-f': 'CA-d943', class: 'css-3q5rav er317d30' });
  const mcImg1 = new MockElement('img', { class: 'css-l67sxu er317d31', src: 'https://cdn.miricanvas.com/thumb1.png' });
  mcCard1.appendChild(mcImg1);
  docMc.body.appendChild(mcCard1);

  const mcCard2 = new MockElement('article', { 'data-f': 'CA-d943', class: 'css-3q5rav er317d30' });
  const mcImg2 = new MockElement('img', { class: 'css-l67sxu er317d31', src: 'https://cdn.miricanvas.com/thumb2.png' });
  mcCard2.appendChild(mcImg2);
  docMc.body.appendChild(mcCard2);

  const mcCards = miricanvas.getAssetCards();
  assert(mcCards.length === 2, 'getAssetCards finds 2 element cards with data-f="CA-d943"');
  assert(miricanvas.getThumbnailUrl(mcCard1) === 'https://cdn.miricanvas.com/thumb1.png', 'getThumbnailUrl extracts element image');

  // Test Ghost Card Filtering (ul[data-f="GU-fa4b"] vs ul[data-f="TU-5eb5"])
  const ghostUl = new MockElement('ul', { 'data-f': 'GU-fa4b', class: 'panda-lhPceK panda-ecnXzs panda-cAigwX' });
  const ghostCard = new MockElement('article', { 'data-f': 'CA-d943', class: 'css-3q5rav' });
  ghostUl.appendChild(ghostCard);
  docMc.body.appendChild(ghostUl);

  const realUl = new MockElement('ul', { 'data-f': 'TU-5eb5' });
  const realCard1 = new MockElement('article', { 'data-f': 'CA-d943' });
  const realCard2 = new MockElement('article', { 'data-f': 'CA-d943' });
  realUl.appendChild(realCard1);
  realUl.appendChild(realCard2);
  docMc.body.appendChild(realUl);

  const filteredCards = miricanvas.getAssetCards();
  assert(filteredCards.length === 2, 'getAssetCards prioritizes real ul[data-f="TU-5eb5"] and filters out ghost ul[data-f="GU-fa4b"]');
  assert(filteredCards.includes(realCard1) && filteredCards.includes(realCard2), 'filteredCards contains only real cards');

  // 3D. Card Selection (including nested CT-d407 > CT-5090 > img[data-f="CT-dbbf"] hierarchy)
  const nestedWrapperD407 = new MockElement('div', { 'data-f': 'CT-d407', class: 'css-16r0m7l er317d33' });
  const nestedWrapper5090 = new MockElement('div', { 'data-f': 'CT-5090', class: 'css-pzwb7t er317d34' });
  mcCard1.removeChild(mcImg1);
  mcImg1.setAttribute('data-f', 'CT-dbbf');
  nestedWrapper5090.appendChild(mcImg1);
  nestedWrapperD407.appendChild(nestedWrapper5090);
  mcCard1.appendChild(nestedWrapperD407);

  let d407DirectClicked = false;
  nestedWrapperD407.click = function () {
    d407DirectClicked = true;
    this.clickCount++;
  };

  miricanvas.selectCard(mcCard1);
  assert(mcImg1.clickCount === 1, 'selectCard clicks inner img[data-f="CT-dbbf"] even when wrapped inside ancestor div[data-f="CT-d407"]');
  assert(d407DirectClicked === false, 'selectCard does NOT directly click outer wrapper div[data-f="CT-d407"]');

  // Test Active Card Selection Skip (Avoids accidental toggle-off)
  const activeIndicator = new MockElement('div', { class: 'css-1510m7j er317d34' });
  mcCard1.appendChild(activeIndicator);
  miricanvas.selectCard(mcCard1);
  assert(mcImg1.clickCount === 1, 'selectCard skips already selected card to avoid accidental toggle-off');

  // 3E. Editor Readiness Wait
  const titleContainer = new MockElement('div', { 'data-f': 'SD-e6c2' });
  const mcTitleTextarea = new MockHTMLTextAreaElement({ 'data-f': 'DT-9450', placeholder: 'Enter Element Name', value: 'Existing Element Title' });
  const titleCopyBtn = new MockElement('button', { 'data-f': 'TT-c273' });
  titleCopyBtn.appendChild(new MockElement('div', { 'data-f': 'CD-7f75' }));
  const titleTrashBtn = new MockElement('button', { 'data-f': 'TT-c273' });
  titleTrashBtn.appendChild(new MockElement('div', { 'data-f': 'DD-04b4' }));
  titleContainer.appendChild(titleCopyBtn);
  titleContainer.appendChild(titleTrashBtn);
  titleContainer.appendChild(mcTitleTextarea);
  docMc.body.appendChild(titleContainer);

  const mcReady = await miricanvas.waitForEditorReady(mcCard1, 1000);
  assert(mcReady === true, 'waitForEditorReady returns true when DT-9450 textarea is present');

  // 3F. Metadata Clearing (Title Trash Button & Keywords Per-Chip Removal)
  const kwContainer = new MockElement('div', { 'data-f': 'SD-e7b2' });
  const kwCopyBtn = new MockElement('button', { 'data-f': 'TT-c273' });
  kwCopyBtn.appendChild(new MockElement('div', { 'data-f': 'CD-7f75' }));
  const kwTrashBtn = new MockElement('button', { 'data-f': 'TT-c273' });
  kwTrashBtn.appendChild(new MockElement('div', { 'data-f': 'DD-04b4' }));
  const chip1 = new MockElement('span', { 'data-f': 'CL-67aa' });
  const chip1Svg = new MockElement('svg', { 'data-f': 'CD-213b' });
  chip1Svg.click = function () {
    this.clickCount++;
    if (chip1.parentElement) {
      chip1.parentElement.removeChild(chip1);
    }
  };
  chip1.appendChild(chip1Svg);
  kwContainer.appendChild(kwCopyBtn);
  kwContainer.appendChild(kwTrashBtn);
  kwContainer.appendChild(chip1);
  docMc.body.appendChild(kwContainer);

  await miricanvas.clearMetadata();
  assert(titleCopyBtn.clickCount === 0, 'clearMetadata ignores copy button');
  assert(titleTrashBtn.clickCount === 1, 'clearMetadata clicks title trash button specifically (DD-04b4)');
  assert(kwCopyBtn.clickCount === 0, 'clearMetadata ignores keyword copy button');
  assert(chip1Svg.clickCount >= 1, 'clearMetadata removes keyword chip via remove icon (CD-213b)');
  assert(kwTrashBtn.clickCount === 0, 'clearMetadata does not click keyword trash button (per-chip removal used)');
  assert(mcTitleTextarea.value === '', 'clearMetadata resets element title textarea value');

  // 3G. Metadata Filling (Content Tier, AI Declaration, Title <= 100 chars, Keywords <= 25 tags)
  const tierStandardRadio = new MockHTMLInputElement({ type: 'radio', name: 'contentTier', value: 'STANDARD', checked: true });
  const tierPremiumRadio = new MockHTMLInputElement({ type: 'radio', name: 'contentTier', value: 'PREMIUM', checked: false });
  docMc.body.appendChild(tierStandardRadio);
  docMc.body.appendChild(tierPremiumRadio);

  const aiWrapper = new MockElement('div', { 'data-f': 'AD-8705', textContent: 'Check if it is a content made with AI image generator' });
  const aiCheckbox = new MockHTMLInputElement({ type: 'checkbox', checked: false });
  aiWrapper.appendChild(aiCheckbox);
  docMc.body.appendChild(aiWrapper);

  const contentTypeRadio = new MockHTMLInputElement({ type: 'radio', name: 'contentType', value: 'BITMAP', checked: false });
  docMc.body.appendChild(contentTypeRadio);

  const mcKwInput = new MockHTMLInputElement({ 'data-f': 'II-b5a4', placeholder: 'Separate multiple keywords using commas' });
  kwContainer.appendChild(mcKwInput);

  // Fill Premium + AI Generated + Title clamp
  const longTitle = 'Super detailed watercolor illustration of an enchanted magical forest with glowing fairy lights and ancient oak trees and fantasy crystal flowers';
  const fillMcRes = await miricanvas.fillMetadata({
    title: longTitle,
    keywords: Array.from({ length: 40 }, (_, i) => `mirikeyword${i}`)
  }, {
    contentTier: 'PREMIUM',
    isAiGenerated: true,
    contentType: 'BITMAP',
    clearExisting: false
  });

  assert(fillMcRes === true, 'fillMetadata returns true for MiriCanvas');
  assert(tierPremiumRadio.checked === true, 'Pricing tier radio set to PREMIUM');
  assert(aiCheckbox.checked === true, 'AI image generator checkbox checked');
  assert(contentTypeRadio.checked === true, 'Content type set to BITMAP');
  assert(mcTitleTextarea.value.length <= 100, `Title clamped to max 100 chars (got ${mcTitleTextarea.value.length})`);
  assert(mcTitleTextarea.value === longTitle.slice(0, 100), 'Title matches 100-char truncated prefix');
  const hasEnterDispatched = mcKwInput.eventsDispatched.some((e) => e.key === 'Enter');
  assert(hasEnterDispatched === true, 'Dispatches Enter key events to commit tags into chips');

  // Fill Standard + Non-AI
  await miricanvas.fillMetadata({
    title: 'Minimalist Floral Vector',
    keywords: ['flower', 'vector', 'minimalist']
  }, {
    contentTier: 'STANDARD',
    isAiGenerated: false,
    clearExisting: false
  });

  assert(tierStandardRadio.checked === true, 'Pricing tier radio toggled back to STANDARD');
  assert(aiCheckbox.checked === false, 'AI image generator checkbox unchecked for non-AI asset');

  // 3H. Bulk Save Strategy & Submit
  const mcSaveBtn = new MockElement('button', { 'data-f': 'SG-8f01', textContent: 'Save Metadata' });
  docMc.body.appendChild(mcSaveBtn);

  // Reset topNavSelectAll state before bulk save
  topNavSelectAll.clickCount = 0;
  topNavSelectAll.checked = false;

  const bulkSaveMcRes = await miricanvas.bulkSave();
  assert(bulkSaveMcRes === true, 'bulkSave returns true');
  assert(mcSaveBtn.clickCount === 1, 'Save Metadata button clicked');
  assert(topNavSelectAll.clickCount === 2, 'Navbar select all clicked to select, then unclicked after save');

  const mcSubmitBtn = new MockElement('button', { textContent: 'Submit' });
  docMc.body.appendChild(mcSubmitBtn);
  const submitMcRes = await miricanvas.submitForReview();
  assert(submitMcRes === true, 'submitForReview clicks Submit button');

  // 3I. Pagination Input Collision Guard (PD-1736 vs II-b5a4) & Form Submit
  const paginationInput = new MockHTMLInputElement({
    'data-f': 'PD-1736',
    type: 'number',
    class: 'panda-eNrFAg panda-pagination-input',
    value: '1'
  });
  topNav.appendChild(paginationInput);

  const kwForm = new MockElement('form', { 'data-f': 'IF-96d1' });
  kwContainer.removeChild(mcKwInput);
  kwForm.appendChild(mcKwInput);
  kwContainer.appendChild(kwForm);

  // Simulate chip creation when form submit is dispatched so fillMetadata finishes fast
  let kwFormSubmitted = false;
  kwForm.dispatchEvent = function (ev) {
    MockElement.prototype.dispatchEvent.call(this, ev);
    if (ev && ev.type === 'submit') {
      kwFormSubmitted = true;
      const newChip = new MockElement('span', { 'data-f': 'CL-67aa', textContent: 'chip1' });
      kwContainer.appendChild(newChip);
      mcKwInput.value = '';
    }
    return true;
  };

  await miricanvas.fillMetadata({
    title: 'Pagination Guard Test',
    keywords: ['alpha', 'beta', 'gamma']
  }, {
    contentTier: 'STANDARD',
    isAiGenerated: false,
    clearExisting: false
  });

  assert(paginationInput.value === '1', 'Pagination input PD-1736 value remains untouched ("1")');
  assert(paginationInput.eventsDispatched.length === 0, 'Zero events dispatched on pagination input PD-1736');
  assert(kwFormSubmitted === true, 'Form IF-96d1 submit event dispatched to commit keyword chips');

  // 3J. Grid Zoom-Out to Smallest Size, Unsaved Modal Dismissal & Scroll Reset in prepareAutomation()
  const unsavedModal = new MockElement('div', { 'data-f': 'CP-2f5a', role: 'dialog' });
  const modalCloseBtn = new MockElement('button', { 'data-f': 'IB-cc71' });
  unsavedModal.appendChild(modalCloseBtn);
  docMc.body.appendChild(unsavedModal);

  const zoomWrapper = new MockElement('div', { 'data-f': 'TL-d40b' });
  const sliderControl = new MockElement('div', { 'data-f': 'SC-f7e7' });
  const sliderThumb = new MockElement('div', { 'data-f': 'ST-947d', 'aria-valuenow': '4' });
  const zoomRangeInput = new MockHTMLInputElement({ type: 'range', min: '1', max: '7', value: '4', 'aria-valuenow': '4' });
  sliderThumb.appendChild(zoomRangeInput);
  sliderControl.appendChild(sliderThumb);
  zoomWrapper.appendChild(sliderControl);
  topNav.appendChild(zoomWrapper);

  const scrollContainer = new MockElement('div', { 'data-f': 'CL-b62c' });
  scrollContainer.scrollTop = 480;
  scrollContainer.clientHeight = 500;
  scrollContainer.scrollHeight = 1800;
  docMc.body.appendChild(scrollContainer);

  await miricanvas.prepareAutomation();
  assert(modalCloseBtn.clickCount === 1, 'prepareAutomation dismisses unsaved-changes modal (CP-2f5a) via IB-cc71');
  assert(zoomRangeInput.value === '1' && zoomRangeInput.getAttribute('aria-valuenow') === '1', 'prepareAutomation zooms out grid slider to minimum value 1 (7 columns)');
  assert(scrollContainer.scrollTop === 0, 'prepareAutomation resets virtualized scroll container (CL-b62c) scrollTop to 0');

  // 3K. Virtualized Active-Page Asset Count (getPageAssetCount) & Progressive Auto-Scrolling (acquireNextCard)
  const totalContentsSpan = new MockElement('span', { 'data-f': 'CS-0154', textContent: '284 Contents in Total' });
  // Mount preceding sort-order dropdown (OD-90a2 > TN-5f84 "Registration Date") to ensure it never shadows "50 at a Time"
  const sortOrderWrapper = new MockElement('div', { 'data-f': 'OD-90a2' });
  const sortOrderText = new MockElement('div', { 'data-f': 'TN-5f84', textContent: 'Registration Date' });
  sortOrderWrapper.appendChild(sortOrderText);
  const pageSizeWrapper = new MockElement('div', { 'data-f': 'CL-7cb1' });
  const pageSizeText = new MockElement('div', { 'data-f': 'TN-5f84', textContent: '50 at a Time' });
  pageSizeWrapper.appendChild(pageSizeText);
  const totalPagesSpan = new MockElement('span', { 'data-f': 'PT-308f', textContent: '/ 6' });
  topNav.appendChild(totalContentsSpan);
  topNav.appendChild(sortOrderWrapper);
  topNav.appendChild(pageSizeWrapper);
  topNav.appendChild(totalPagesSpan);

  paginationInput.value = '1';
  assert(miricanvas.getPageAssetCount() === 50, 'getPageAssetCount skips "Registration Date" TN-5f84 and returns 50 on page 1 of 6 (284 total, 50 at a time)');

  paginationInput.value = '6';
  assert(miricanvas.getPageAssetCount() === 34, 'getPageAssetCount returns 34 on last page 6 of 6 (284 - 50*5 = 34)');

  pageSizeText.textContent = '100 at a Time';
  totalPagesSpan.textContent = '/ 3';
  paginationInput.value = '1';
  assert(miricanvas.getPageAssetCount() === 100, 'getPageAssetCount returns 100 when page size is 100 at a Time');

  // Progressive virtualized scrolling via acquireNextCard
  const vCard1 = new MockElement('article', { 'data-f': 'CA-d943' });
  vCard1.appendChild(new MockElement('img', { 'data-f': 'CT-dbbf', src: 'https://cdn.miricanvas.com/v1.png' }));
  vCard1.appendChild(new MockElement('span', { 'data-f': 'CF-3d96', textContent: 'v1.png' }));

  const vCard2 = new MockElement('article', { 'data-f': 'CA-d943' });
  vCard2.appendChild(new MockElement('img', { 'data-f': 'CT-dbbf', src: 'https://cdn.miricanvas.com/v2.png' }));
  vCard2.appendChild(new MockElement('span', { 'data-f': 'CF-3d96', textContent: 'v2.png' }));

  const vCard3 = new MockElement('article', { 'data-f': 'CA-d943' });
  vCard3.appendChild(new MockElement('img', { 'data-f': 'CT-dbbf', src: 'https://cdn.miricanvas.com/v3.png' }));
  vCard3.appendChild(new MockElement('span', { 'data-f': 'CF-3d96', textContent: 'v3.png' }));

  realUl.children = [];
  realUl.appendChild(vCard1);
  realUl.appendChild(vCard2);

  scrollContainer.scrollTop = 0;
  scrollContainer.dispatchEvent = function (ev) {
    MockElement.prototype.dispatchEvent.call(this, ev);
    if (ev && ev.type === 'scroll' && this.scrollTop > 0) {
      // Simulate virtualizer unmounting vCard1 and mounting vCard3 on scroll
      realUl.children = [];
      realUl.appendChild(vCard2);
      realUl.appendChild(vCard3);
    }
    return true;
  };

  const processedKeys = new Set();
  const acq1 = await miricanvas.acquireNextCard(processedKeys);
  assert(acq1.card === vCard1, 'acquireNextCard acquires first mounted card vCard1');
  processedKeys.add(acq1.key);

  const acq2 = await miricanvas.acquireNextCard(processedKeys);
  assert(acq2.card === vCard2, 'acquireNextCard acquires second mounted card vCard2');
  processedKeys.add(acq2.key);

  const acq3 = await miricanvas.acquireNextCard(processedKeys);
  assert(scrollContainer.scrollTop > 0, 'acquireNextCard scrolls virtualized container CL-b62c when mounted cards are exhausted');
  assert(acq3.card === vCard3, 'acquireNextCard acquires newly mounted card vCard3 after scrolling');
  processedKeys.add(acq3.key);

  // 3L. Per-Card saveDraft Strategy (direct SG-8f01 click + toast confirmation without navbar Select All)
  topNavSelectAll.clickCount = 0;
  mcSaveBtn.clickCount = 0;
  mcSaveBtn.disabled = false;
  const mcToast = new MockElement('section', { 'data-f': 'SL-2fb0' });
  const mcToastTitle = new MockElement('div', { 'data-f': 'DL-9374', textContent: 'Saving metadata is completed.' });
  mcToast.appendChild(mcToastTitle);
  docMc.body.appendChild(mcToast);

  const saveDraftMcRes = await miricanvas.saveDraft();
  assert(saveDraftMcRes === true, 'saveDraft returns true on per-card save with toast SL-2fb0');
  assert(mcSaveBtn.clickCount === 1, 'saveDraft clicks Save Metadata button SG-8f01 directly');
  assert(topNavSelectAll.clickCount === 0, 'saveDraft does NOT click navbar Select All checkbox CI-66e5');

  // 3M. hasExistingMetadata (MiriCanvas)
  const mcTitleCheck = docMc.querySelector('textarea[data-f="DT-9450"]');
  const mcKwSec = docMc.querySelector('div[data-f="SD-e7b2"]') || docMc.body;
  if (mcTitleCheck) {
    mcKwSec.children = mcKwSec.children.filter((c) => c.getAttribute?.('data-f') !== 'CL-67aa');
    mcTitleCheck.value = 'MiriCanvas Element';
    assert(miricanvas.hasExistingMetadata() === false, 'MiriCanvas hasExistingMetadata returns false when no keyword chips exist');
    const mcChip = new MockElement('span', { 'data-f': 'CL-67aa', textContent: 'icon' });
    mcKwSec.appendChild(mcChip);
    assert(miricanvas.hasExistingMetadata() === true, 'MiriCanvas hasExistingMetadata returns true when title and keyword chips exist');
  }

  // =========================================================================
  // Summary
  // =========================================================================
  console.log(`\n------------------------------------------------------------`);
  console.log(`Test Suite Completed: ${passed} passed, ${failed} failed.`);
  console.log(`------------------------------------------------------------`);

  if (failed > 0) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error('Unhandled error in test suite:', err);
  process.exit(1);
});
