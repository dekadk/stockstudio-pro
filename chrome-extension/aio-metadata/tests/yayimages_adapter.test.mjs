/**
 * YayImagesAdapter Test Suite — Verification & Regression Prevention
 *
 * Validates YayImagesAdapter implementation for Yay Images Contributor (contributors.yayimages.com/uploads):
 * 1. Platform Identity & BaseAdapter Inheritance
 * 2. URL Matching (contributors.yayimages.com)
 * 3. Pre-automation hook (sticky header Select All uncheck)
 * 4. Card Query & Thumbnail Extraction (getAssetCards, getThumbnailUrl, getCurrentAssetId)
 * 5. Row Activation & Editor Readiness (selectCard, waitForEditorReady, closeCard)
 * 6. Granular Metadata Clearing (clearMetadata, clearKeywords)
 * 7. Metadata Injection (fillMetadata with sequential delays, clamping, tag limiter, country & license dropdowns)
 * 8. Category Resolution Logic (resolveYayImagesCategory)
 * 9. Draft Persistence (saveDraft toast appearance without disappear wait)
 * 10. Review Submission Guard & Bulk Save
 */

import { YayImagesAdapter, resolveYayImagesCategory } from '../src/adapters/YayImagesAdapter.js';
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

  get value() {
    return this._value;
  }

  set value(val) {
    this._value = String(val ?? '');
  }

  get classList() {
    const self = this;
    const getClasses = () => (self.getAttribute('class') || '').split(/\s+/).filter(Boolean);
    return {
      contains(c) {
        return getClasses().includes(c);
      },
      add(c) {
        const classes = getClasses();
        if (!classes.includes(c)) {
          classes.push(c);
          self.setAttribute('class', classes.join(' '));
        }
      },
      remove(c) {
        const classes = getClasses();
        const idx = classes.indexOf(c);
        if (idx !== -1) {
          classes.splice(idx, 1);
          self.setAttribute('class', classes.join(' '));
        }
      }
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
    if (this.attributes.type === 'checkbox') {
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

      const idMatch = remaining.match(/#([a-zA-Z0-9_\-]+)/);
      if (idMatch) {
        if (el.getAttribute('id') !== idMatch[1]) return false;
        remaining = remaining.replace(idMatch[0], '');
      }

      const classMatches = remaining.match(/\.([a-zA-Z0-9_\-]+)/g);
      if (classMatches) {
        const elClasses = (el.getAttribute('class') || '').split(/\s+/);
        for (const c of classMatches) {
          if (!elClasses.includes(c.slice(1))) return false;
          remaining = remaining.replace(c, '');
        }
      }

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
      for (const child of node.children) {
        for (const p of parts) {
          if (matchesSingle(child, p)) {
            if (!results.includes(child)) results.push(child);
            break;
          }
        }
        traverse(child);
      }
    };

    traverse(this);
    return results;
  }
}

class MockDocument {
  constructor() {
    this.body = new MockElement('body');
  }

  createElement(tagName, attrs = {}) {
    return new MockElement(tagName, attrs);
  }

  querySelector(selector) {
    return this.body.querySelector(selector);
  }

  querySelectorAll(selector) {
    return this.body.querySelectorAll(selector);
  }
}

// Set up global document
const mockDoc = new MockDocument();
globalThis.document = mockDoc;

// Helper to build a complete Yay Images row card fixture
function createYayImagesCardFixture(assetId = '105625842', { isExpanded = false, existingTitle = '', existingDesc = '', existingTags = [] } = {}) {
  // Container: <div id="{assetId}">
  const card = new MockElement('div', { id: assetId, class: 'w-full my-3' });

  // 1. Collapsed Bar / Summary Row: div.flex.p-1.border-b
  const summaryRow = new MockElement('div', { class: 'flex p-1 border-b' });
  const cbWrapper = new MockElement('div', { class: 'w-20 pl-3 my-auto' });
  const mdCb = new MockElement('div', { class: 'md-checkbox md-theme-default' });
  const rowCb = new MockElement('input', { type: 'checkbox', value: 'true' });
  mdCb.appendChild(rowCb);
  cbWrapper.appendChild(mdCb);
  summaryRow.appendChild(cbWrapper);

  const thumbWrapper = new MockElement('div', { class: 'w-12 my-auto' });
  const thumbImg = new MockElement('img', {
    class: 'w-12 h-12 object-cover rounded cursor-pointer',
    src: `https://thumbnails.yayimages.com/${assetId}.jpg`
  });
  thumbWrapper.appendChild(thumbImg);
  summaryRow.appendChild(thumbWrapper);

  const titlePreviewWrapper = new MockElement('div', { class: 'w-1/4 my-auto pl-2 text-left' });
  const titlePreviewP = new MockElement('p', { textContent: existingTitle || 'Preview title' });
  titlePreviewWrapper.appendChild(titlePreviewP);
  summaryRow.appendChild(titlePreviewWrapper);

  const actionsWrapper = new MockElement('div', { class: 'w-1/4 my-auto' });
  const editBtn = new MockElement('a', { class: 'btn btn-primary cursor-pointer btn-xs', textContent: 'Edit' });
  const deleteBtn = new MockElement('a', { class: 'btn btn-danger cursor-pointer btn-xs', textContent: 'Delete' });
  actionsWrapper.appendChild(editBtn);
  actionsWrapper.appendChild(deleteBtn);
  summaryRow.appendChild(actionsWrapper);

  card.appendChild(summaryRow);

  // 2. Inline Form Wrapper: div (class "hidden" when collapsed)
  const formWrapper = new MockElement('div', { class: isExpanded ? '' : 'hidden' });
  const form = new MockElement('form', { class: 'w-full p-3 mt-2 flex border rounded mb-3 text-xs' });

  // Panel 1: Large Preview Image (160x160)
  const leftPanel = new MockElement('div', { class: 'w-1/5' });
  const largeImg = new MockElement('img', {
    class: 'w-40 h-40 object-cover rounded',
    src: `https://thumbnails.yayimages.com/${assetId}-large.jpg`
  });
  leftPanel.appendChild(largeImg);
  form.appendChild(leftPanel);

  // Panel 2: Title, Description, Tags (w-3/5)
  const midPanel = new MockElement('div', { class: 'ml-1 w-3/5' });
  const titleGroup = new MockElement('div', { class: 'relative mb-2' });
  const titleInput = new MockElement('input', {
    type: 'text',
    class: 'form-input w-full',
    value: existingTitle
  });
  titleGroup.appendChild(titleInput);
  midPanel.appendChild(titleGroup);

  const descGroup = new MockElement('div', { class: 'relative mb-2' });
  const descTextarea = new MockElement('textarea', {
    id: `description.${assetId}`,
    class: 'form-textarea w-full',
    value: existingDesc
  });
  descGroup.appendChild(descTextarea);
  midPanel.appendChild(descGroup);

  // Tags input root
  const tagsRoot = new MockElement('div', { class: 'tags-input-root tags-input-wrapper-default' });
  for (const tag of existingTags) {
    const badge = new MockElement('span', { class: 'tags-input-badge' });
    badge.textContent = tag;
    const removeBtn = new MockElement('a', { class: 'tags-input-remove' });
    badge.appendChild(removeBtn);
    tagsRoot.appendChild(badge);
  }
  const tagInput = new MockElement('input', { type: 'text', class: 'tags-input-text' });
  tagsRoot.appendChild(tagInput);
  midPanel.appendChild(tagsRoot);
  form.appendChild(midPanel);

  // Panel 3: Dropdowns (Country, License) & Save button (w-1/5)
  const rightPanel = new MockElement('div', { class: 'w-1/5 pl-3' });
  const countryGroup = new MockElement('div', { class: 'relative mb-2' });
  const countrySelect = new MockElement('select', { class: 'form-select w-full' });
  countrySelect.appendChild(new MockElement('option', { value: '', textContent: 'Not Selected' }));
  countrySelect.appendChild(new MockElement('option', { value: '13', textContent: 'Aruba' }));
  countrySelect.appendChild(new MockElement('option', { value: '102', textContent: 'Indonesia' }));
  countryGroup.appendChild(countrySelect);
  rightPanel.appendChild(countryGroup);

  const licenseGroup = new MockElement('div', { class: 'relative mb-2' });
  const licenseSelect = new MockElement('select', { class: 'form-select w-full' });
  licenseSelect.appendChild(new MockElement('option', { value: '1', textContent: 'Royalty Free' }));
  licenseSelect.appendChild(new MockElement('option', { value: '2', textContent: 'Editorial' }));
  licenseSelect.appendChild(new MockElement('option', { value: '6', textContent: 'Generative/AI' }));
  licenseGroup.appendChild(licenseSelect);
  rightPanel.appendChild(licenseGroup);

  const btnGroup = new MockElement('div', { class: 'flex mt-4' });
  const saveBtn = new MockElement('button', { type: 'submit', class: 'btn btn-primary mr-2', textContent: 'SAVE CHANGES' });
  const closeBtn = new MockElement('button', { type: 'button', class: 'btn btn-danger', textContent: 'CLOSE' });
  btnGroup.appendChild(saveBtn);
  btnGroup.appendChild(closeBtn);
  rightPanel.appendChild(btnGroup);

  form.appendChild(rightPanel);
  formWrapper.appendChild(form);
  card.appendChild(formWrapper);

  // Hook editBtn click to expand
  editBtn.click = () => {
    editBtn.clickCount++;
    formWrapper.classList.remove('hidden');
    editBtn.dispatchEvent(new globalThis.MouseEvent('click', { bubbles: true }));
  };

  return {
    card,
    summaryRow,
    rowCb,
    thumbImg,
    editBtn,
    formWrapper,
    form,
    titleInput,
    descTextarea,
    tagsRoot,
    tagInput,
    countrySelect,
    licenseSelect,
    saveBtn,
    closeBtn
  };
}

console.log('--- STARTING YAY IMAGES ADAPTER FULL TEST SUITE ---\n');

// ===========================================================================
// TEST GROUP 1: Platform Identification & Inheritance
// ===========================================================================
console.log('[TEST GROUP 1] Platform Identification & Inheritance');
{
  const adapter = new YayImagesAdapter();
  assert(adapter.platformId === 'yayimages', 'platformId is "yayimages"');
  assert(adapter.platformName === 'Yay Images', 'platformName is "Yay Images"');
  assert(adapter instanceof BaseAdapter, 'YayImagesAdapter extends BaseAdapter');
}

// ===========================================================================
// TEST GROUP 2: URL Matching (isMatch)
// ===========================================================================
console.log('\n[TEST GROUP 2] URL Matching (isMatch)');
{
  const adapter = new YayImagesAdapter();
  assert(adapter.isMatch('https://contributors.yayimages.com/uploads') === true, 'Matches /uploads');
  assert(adapter.isMatch('https://contributors.yayimages.com/uploads/describe') === true, 'Matches /uploads/describe');
  assert(adapter.isMatch('https://contributors.yayimages.com/uploads/pending') === true, 'Matches /uploads/pending');
  assert(adapter.isMatch('https://contributors.yayimages.com/uploads/rejected') === true, 'Matches /uploads/rejected');
  assert(adapter.isMatch('https://contributors.yayimages.com/uploads/approved') === true, 'Matches /uploads/approved');
  assert(adapter.isMatch('https://contributors.yayimages.com/uploads/105625842') === true, 'Matches asset upload ID URL');
  assert(adapter.isMatch('https://stock.adobe.com/contributor') === false, 'Rejects Adobe Stock URL');
  assert(adapter.isMatch('https://submit.shutterstock.com') === false, 'Rejects Shutterstock URL');
  assert(adapter.isMatch('https://www.dreamstime.com/upload') === false, 'Rejects Dreamstime URL');
  assert(adapter.isMatch(null) === false, 'Safely returns false for null');
  assert(adapter.isMatch(undefined) === false, 'Safely returns false for undefined');
  assert(adapter.isMatch(12345) === false, 'Safely returns false for number');
}

// ===========================================================================
// TEST GROUP 3: Pre-automation Hook (prepareAutomation)
// ===========================================================================
console.log('\n[TEST GROUP 3] Pre-automation Hook (prepareAutomation)');
{
  const adapter = new YayImagesAdapter();

  // Case A: Sticky header Select All checkbox is checked -> uncheck
  mockDoc.body.children = [];
  const header = new MockElement('div', { class: 'sticky top-0' });
  const mdCb = new MockElement('div', { class: 'md-checkbox md-theme-default md-checked' });
  const selectAllInput = new MockElement('input', { type: 'checkbox', checked: true });
  mdCb.appendChild(selectAllInput);
  header.appendChild(mdCb);
  mockDoc.body.appendChild(header);

  let clicked = false;
  selectAllInput.click = () => {
    clicked = true;
    selectAllInput.checked = false;
  };

  const resA = await adapter.prepareAutomation();
  assert(resA === true, 'prepareAutomation returns true');
  assert(clicked === true, 'Clicked sticky header Select All checkbox to uncheck');
  assert(selectAllInput.checked === false, 'Checkbox is now unchecked');

  // Case B: Sticky header Select All checkbox is already unchecked -> no click
  mdCb.classList.remove('md-checked');
  selectAllInput.checked = false;
  clicked = false;
  const resB = await adapter.prepareAutomation();
  assert(resB === true, 'prepareAutomation returns true when already unchecked');
  assert(clicked === false, 'Did not click checkbox when already unchecked');

  // Case C: No sticky header in DOM -> returns true safely
  mockDoc.body.children = [];
  const resC = await adapter.prepareAutomation();
  assert(resC === true, 'prepareAutomation returns true when no header present');
}

// ===========================================================================
// TEST GROUP 4: Asset Card Query & Extraction
// ===========================================================================
console.log('\n[TEST GROUP 4] Asset Card Query & Extraction');
{
  const adapter = new YayImagesAdapter();
  mockDoc.body.children = [];

  const container = new MockElement('div', { class: 'w-full my-3' });
  const fixture1 = createYayImagesCardFixture('105625841');
  const fixture2 = createYayImagesCardFixture('105625842');
  container.appendChild(fixture1.card);
  container.appendChild(fixture2.card);
  mockDoc.body.appendChild(container);

  const cards = adapter.getAssetCards();
  assert(cards.length === 2, `getAssetCards finds 2 row containers (found: ${cards.length})`);
  assert(cards[0].id === '105625841', 'First card ID matches "105625841"');
  assert(cards[1].id === '105625842', 'Second card ID matches "105625842"');

  const thumbUrl1 = adapter.getThumbnailUrl(fixture1.card);
  assert(thumbUrl1 === 'https://thumbnails.yayimages.com/105625841.jpg', 'getThumbnailUrl extracts correct thumbnail src');

  const id1 = adapter.getCurrentAssetId(fixture1.card);
  assert(id1 === '105625841', 'getCurrentAssetId extracts asset ID from card id');

  // Fallback ID from textarea id="description.105625842"
  const fakeCardWithoutId = new MockElement('div');
  const fakeTextarea = new MockElement('textarea', { id: 'description.999888' });
  fakeCardWithoutId.appendChild(fakeTextarea);
  const fallbackId = adapter.getCurrentAssetId(fakeCardWithoutId);
  assert(fallbackId === '999888', 'getCurrentAssetId extracts ID from description textarea id fallback');
}

// ===========================================================================
// TEST GROUP 5: Row Activation & Editor Readiness
// ===========================================================================
console.log('\n[TEST GROUP 5] Row Activation & Editor Readiness (selectCard & waitForEditorReady)');
{
  const adapter = new YayImagesAdapter();
  const fixture = createYayImagesCardFixture('105625843', { isExpanded: false });

  assert(fixture.formWrapper.classList.contains('hidden') === true, 'Form wrapper initially has class "hidden"');

  // selectCard should click Edit button and remove "hidden"
  await adapter.selectCard(fixture.card);
  assert(fixture.editBtn.clickCount === 1, 'selectCard clicked row Edit button');
  assert(fixture.formWrapper.classList.contains('hidden') === false, 'Form wrapper "hidden" class removed');

  // Second selectCard call should skip click since form is already expanded
  await adapter.selectCard(fixture.card);
  assert(fixture.editBtn.clickCount === 1, 'selectCard skips click when form is already expanded');

  // waitForEditorReady returns true
  const isReady = await adapter.waitForEditorReady(fixture.card, 1000);
  assert(isReady === true, 'waitForEditorReady returns true when form is expanded with title input');

  // closeCard clicks Close button
  let closeClicked = false;
  fixture.closeBtn.click = () => { closeClicked = true; };
  await adapter.closeCard(fixture.card);
  assert(closeClicked === true, 'closeCard triggers Close button click');
}

// ===========================================================================
// TEST GROUP 6: Metadata Clearing
// ===========================================================================
console.log('\n[TEST GROUP 6] Metadata Clearing (clearMetadata & clearKeywords)');
{
  const adapter = new YayImagesAdapter();
  const fixture = createYayImagesCardFixture('105625844', {
    isExpanded: true,
    existingTitle: 'Old Sample Title',
    existingDesc: 'Old Sample Description',
    existingTags: ['oldtag1', 'oldtag2', 'oldtag3']
  });

  assert(fixture.titleInput.value === 'Old Sample Title', 'Fixture has old title');
  assert(fixture.descTextarea.value === 'Old Sample Description', 'Fixture has old description');

  let removedCount = 0;
  const removeButtons = fixture.tagsRoot.querySelectorAll('a.tags-input-remove');
  for (const btn of removeButtons) {
    btn.click = () => { removedCount++; };
  }

  const res = await adapter.clearMetadata(fixture.card);
  assert(res === true, 'clearMetadata returns true');
  assert(fixture.titleInput.value === '', 'Title input cleared to empty string');
  assert(fixture.descTextarea.value === '', 'Description textarea cleared to empty string');
  assert(removedCount === 3, 'Clicked all 3 tags-input-remove buttons');

  // clearKeywords alias
  const kwRes = await adapter.clearKeywords(fixture.card);
  assert(kwRes === true, 'clearKeywords alias returns true');
}

// ===========================================================================
// TEST GROUP 7: Metadata Injection (fillMetadata)
// ===========================================================================
console.log('\n[TEST GROUP 7] Metadata Injection (fillMetadata with Delays & Clamping)');
{
  const adapter = new YayImagesAdapter();
  const fixture = createYayImagesCardFixture('105625845', {
    isExpanded: true,
    existingTitle: 'Old Title',
    existingDesc: 'Old Desc',
    existingTags: ['tagA']
  });

  const tagRemoveBtn = fixture.tagsRoot.querySelector('a.tags-input-remove');
  let oldTagRemoved = false;
  tagRemoveBtn.click = () => { oldTagRemoved = true; };

  const tagsEntered = [];
  fixture.tagInput.dispatchEvent = (ev) => {
    if (ev.type === 'keydown' && ev.key === 'Enter') {
      tagsEntered.push(fixture.tagInput.value);
    }
    return true;
  };

  const longTitle = 'Super long title '.repeat(20); // > 200 chars
  const longDesc = 'Detailed description '.repeat(40); // > 600 chars (840 chars)
  const testKeywords = Array.from({ length: 60 }, (_, i) => `keyword_${i + 1}`);

  const fillSuccess = await adapter.fillMetadata({
    title: longTitle,
    description: longDesc,
    keywords: testKeywords
  }, {
    countryId: '13',
    licenseType: '6' // Generative/AI
  }, fixture.card);

  assert(fillSuccess === true, 'fillMetadata returns true');
  assert(fixture.titleInput.value.length <= 200, `Title clamped to <= 200 chars (got ${fixture.titleInput.value.length})`);
  assert(fixture.descTextarea.value.length <= 600, `Description clamped to <= 600 chars (got ${fixture.descTextarea.value.length})`);
  assert(fixture.descTextarea.value.length === 600, `Description clamped to exactly 600 chars (got ${fixture.descTextarea.value.length})`);
  assert(oldTagRemoved === true, 'Old tag was removed via simulateClick');
  assert(tagsEntered.length === 50, `Keywords clamped to exactly 50 tags (entered ${tagsEntered.length})`);
  assert(tagsEntered[0] === 'keyword_1', 'First keyword matches');
  assert(tagsEntered[49] === 'keyword_50', '50th keyword matches');
  assert(fixture.countrySelect.value === '13', 'Country select value set to "13" (Aruba)');
  assert(fixture.licenseSelect.value === '6', 'License select set to "6" (Generative/AI)');
}

// ===========================================================================
// TEST GROUP 8: Category Resolution Logic (resolveYayImagesCategory)
// ===========================================================================
console.log('\n[TEST GROUP 8] Category Resolution Logic (resolveYayImagesCategory)');
{
  assert(resolveYayImagesCategory() === '1', 'Default category resolves to "1" (Creative Royalty Free)');
  assert(resolveYayImagesCategory({ licenseType: '1' }) === '1', 'Explicit licenseType "1" resolves to "1"');
  assert(resolveYayImagesCategory({ licenseType: '2' }) === '2', 'Explicit licenseType "2" resolves to "2"');
  assert(resolveYayImagesCategory({ licenseType: '6' }) === '6', 'Explicit licenseType "6" resolves to "6"');
  assert(resolveYayImagesCategory({ isAiGenerated: true, licenseType: '1' }) === '6', 'isAiGenerated overrides licenseType "1" to "6"');
  assert(resolveYayImagesCategory({ isEditorial: true, licenseType: '1' }) === '2', 'isEditorial overrides licenseType "1" to "2"');
  assert(resolveYayImagesCategory({ isAiGenerated: true, isEditorial: true }) === '6', 'AI priority overrides editorial to "6"');
}

// ===========================================================================
// TEST GROUP 9: Draft Persistence (saveDraft Toast Wait)
// ===========================================================================
console.log('\n[TEST GROUP 9] Draft Persistence (saveDraft Toast Confirmation)');
{
  const adapter = new YayImagesAdapter();
  const fixture = createYayImagesCardFixture('105625846', { isExpanded: true });

  mockDoc.body.children = [];
  mockDoc.body.appendChild(fixture.card);

  // Setup flash wrapper
  const flashWrapper = new MockElement('div', { class: 'flash__wrapper' });
  mockDoc.body.appendChild(flashWrapper);

  let submitClicked = false;
  fixture.saveBtn.click = () => {
    submitClicked = true;
    // Simulate server response toast appearing after 100ms
    setTimeout(() => {
      const toast = new MockElement('div', {
        role: 'alert',
        class: 'success flash__message',
        textContent: 'Image successfully updated!'
      });
      flashWrapper.appendChild(toast);
    }, 100);
  };

  const saveRes = await adapter.saveDraft({}, fixture.card);
  assert(saveRes === true, 'saveDraft returns true');
  assert(submitClicked === true, 'Submit button was clicked');
  assert(flashWrapper.querySelector('div[role="alert"].flash__message') !== null, 'Flash toast was detected');

  // Test Case: Save completion detected via button spinner / re-enabling
  const fixtureSpinner = createYayImagesCardFixture('105625847', { isExpanded: true });
  mockDoc.body.appendChild(fixtureSpinner.card);
  let spinnerClicked = false;
  fixtureSpinner.saveBtn.click = () => {
    spinnerClicked = true;
    fixtureSpinner.saveBtn.disabled = true;
    setTimeout(() => {
      fixtureSpinner.saveBtn.disabled = false;
    }, 350);
  };
  const spinnerRes = await adapter.saveDraft({}, fixtureSpinner.card);
  assert(spinnerRes === true, 'saveDraft returns true when button re-enables after saving');
  assert(spinnerClicked === true, 'Submit button with spinner was clicked');

  // Test Case: Missing submit button
  fixture.saveBtn.disabled = true;
  const failRes = await adapter.saveDraft({}, fixture.card);
  assert(failRes === false, 'saveDraft safely returns false when submit button is disabled');

  // Test Case: AbortSignal cancellation
  const ac = new AbortController();
  ac.abort();
  const abortRes = await adapter.saveDraft({ signal: ac.signal }, fixture.card);
  assert(abortRes === false, 'saveDraft immediately exits false on aborted signal');
}

// ===========================================================================
// TEST GROUP 10: Review Submission Guard & Bulk Save
// ===========================================================================
console.log('\n[TEST GROUP 10] Review Submission Guard & Bulk Save');
{
  const adapter = new YayImagesAdapter();
  const submitRes = await adapter.submitForReview();
  assert(submitRes === false, 'submitForReview safely returns false to prevent accidental user submission');

  const bulkSaveRes = await adapter.bulkSave();
  assert(bulkSaveRes === true, 'bulkSave returns true (safe no-op for Yay Images per-item persistence)');

  // hasExistingMetadata check
  const fixtureCheck = createYayImagesCardFixture('999001', { isExpanded: true });
  mockDoc.body.appendChild(fixtureCheck.card);
  assert(adapter.hasExistingMetadata(fixtureCheck.card) === false, 'hasExistingMetadata returns false when fields are empty');
  fixtureCheck.titleInput.value = 'Pre-filled Yay Title';
  fixtureCheck.descTextarea.value = 'Pre-filled Yay Description';
  const badge = new MockElement('span', { class: 'tags-input-badge', textContent: 'nature' });
  fixtureCheck.tagsRoot.appendChild(badge);
  assert(adapter.hasExistingMetadata(fixtureCheck.card) === true, 'hasExistingMetadata returns true when title, description, and chips exist');
}

console.log(`\n------------------------------------------------------------`);
console.log(`Test Suite Completed: ${passed} passed, ${failed} failed.`);
console.log(`------------------------------------------------------------\n`);

if (failed > 0) {
  process.exit(1);
}
