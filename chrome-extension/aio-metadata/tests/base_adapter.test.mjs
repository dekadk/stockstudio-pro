/**
 * BaseAdapter & DOM Helpers Verification Test Suite
 * Validates DOM utility functions, BaseAdapter abstract contract enforcement,
 * virtual lifecycle defaults, and executeCooldown AbortSignal handling.
 */

import {
  sleep,
  randomDelay,
  setNativeValue,
  simulateEnterKey,
  simulateClick,
  extractThumbnailUrl,
  waitForElement,
  waitForElementToDisappear
} from '../src/adapters/utils/dom_helpers.js';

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

// Ensure Event classes exist in Node.js environment for tests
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

console.log('--- STARTING BASE ADAPTER & DOM HELPERS TEST SUITE ---\n');

// =========================================================================
// TEST GROUP 1: Sleep & Cooldown Generators
// =========================================================================
console.log('[TEST GROUP 1] Sleep & Random Delay Generators');

const sleepStart = Date.now();
await sleep(50);
const sleepElapsed = Date.now() - sleepStart;
assert(sleepElapsed >= 40, `sleep(50) waited at least 40ms (elapsed: ${sleepElapsed}ms)`);

await sleep(0);
assert(true, 'sleep(0) resolved immediately');

let allWithinBounds = true;
for (let i = 0; i < 5; i++) {
  const start = Date.now();
  const ms = await randomDelay(20, 50);
  const elapsed = Date.now() - start;
  if (ms < 20 || ms > 50 || elapsed < 15) {
    allWithinBounds = false;
  }
}
assert(allWithinBounds, 'randomDelay(20, 50) consistently generates and delays within [20, 50]ms');

// =========================================================================
// TEST GROUP 2: setNativeValue (React Prototype Setter)
// =========================================================================
console.log('\n[TEST GROUP 2] setNativeValue (Controlled Input Setter)');

// Create mock HTMLInputElement prototype with native descriptor setter
class MockHTMLInputElement {
  constructor() {
    this._value = '';
    this.eventsDispatched = [];
  }
  get value() {
    return this._value;
  }
  set value(val) {
    this._value = val;
  }
  dispatchEvent(ev) {
    this.eventsDispatched.push(ev.type);
    return true;
  }
}
// Set up prototype property descriptor to simulate React controlled inputs
Object.defineProperty(MockHTMLInputElement.prototype, 'value', {
  get() { return this._value; },
  set(v) { this._value = v; },
  configurable: true
});

globalThis.HTMLInputElement = MockHTMLInputElement;

const mockInput = new MockHTMLInputElement();
const resInput = setNativeValue(mockInput, 'Magnificent Mountain Sunset');
assert(resInput === true, 'setNativeValue returns true for mock input element');
assert(mockInput.value === 'Magnificent Mountain Sunset', 'setNativeValue set .value correctly');
assert(mockInput.eventsDispatched.includes('input'), 'setNativeValue dispatched "input" event');
assert(mockInput.eventsDispatched.includes('change'), 'setNativeValue dispatched "change" event');
assert(!mockInput.eventsDispatched.includes('blur'), 'setNativeValue default does NOT dispatch "blur" event');

// Test with dispatchFocusEvents: true
const mockInputFocus = new MockHTMLInputElement();
setNativeValue(mockInputFocus, 'With Focus Events', { dispatchFocusEvents: true });
assert(mockInputFocus.eventsDispatched.includes('focusin'), 'setNativeValue with dispatchFocusEvents dispatched "focusin"');
assert(mockInputFocus.eventsDispatched.includes('blur'), 'setNativeValue with dispatchFocusEvents dispatched "blur"');
assert(mockInputFocus.eventsDispatched.includes('focusout'), 'setNativeValue with dispatchFocusEvents dispatched "focusout"');

// Create mock HTMLTextAreaElement prototype
class MockHTMLTextAreaElement {
  constructor() {
    this._value = '';
    this.eventsDispatched = [];
  }
  get value() {
    return this._value;
  }
  set value(val) {
    this._value = val;
  }
  dispatchEvent(ev) {
    this.eventsDispatched.push(ev.type);
    return true;
  }
}
Object.defineProperty(MockHTMLTextAreaElement.prototype, 'value', {
  get() { return this._value; },
  set(v) { this._value = v; },
  configurable: true
});

globalThis.HTMLTextAreaElement = MockHTMLTextAreaElement;

const mockTextArea = new MockHTMLTextAreaElement();
const resText = setNativeValue(mockTextArea, 'Detailed descriptive landscape text with mountains and blue sky.');
assert(resText === true, 'setNativeValue returns true for mock textarea element');
assert(mockTextArea.value.includes('Detailed descriptive landscape'), 'setNativeValue set textarea value correctly');
assert(mockTextArea.eventsDispatched.length === 2, 'setNativeValue default dispatched exactly 2 synthetic events');

// Edge cases
assert(setNativeValue(null, 'test') === false, 'setNativeValue returns false for null element');
assert(setNativeValue(undefined, 'test') === false, 'setNativeValue returns false for undefined element');

const mockNullValueInput = new MockHTMLInputElement();
setNativeValue(mockNullValueInput, null);
assert(mockNullValueInput.value === '', 'setNativeValue normalizes null value to empty string');

// =========================================================================
// TEST GROUP 3: simulateEnterKey & simulateClick
// =========================================================================
console.log('\n[TEST GROUP 3] simulateEnterKey & simulateClick');

let focused = false;
const keyEventsDispatched = [];
const mockTagInput = {
  focus() {
    focused = true;
  },
  dispatchEvent(ev) {
    keyEventsDispatched.push({ type: ev.type, key: ev.key, keyCode: ev.keyCode });
    return true;
  }
};

const enterResult = simulateEnterKey(mockTagInput);
assert(enterResult === true, 'simulateEnterKey returns true on valid element');
assert(focused === true, 'simulateEnterKey called element.focus()');
assert(keyEventsDispatched.length === 3, 'simulateEnterKey dispatched 3 keyboard events (keydown, keypress, keyup)');
assert(keyEventsDispatched[0].type === 'keydown' && keyEventsDispatched[0].keyCode === 13, 'Dispatched keydown with keyCode 13');
assert(keyEventsDispatched[1].type === 'keypress' && keyEventsDispatched[1].key === 'Enter', 'Dispatched keypress with key "Enter"');
assert(keyEventsDispatched[2].type === 'keyup' && keyEventsDispatched[2].keyCode === 13, 'Dispatched keyup with keyCode 13');
assert(simulateEnterKey(null) === false, 'simulateEnterKey returns false for null element');

let clicked = false;
let clickEventDispatched = false;
const mockButton = {
  click() {
    clicked = true;
  },
  dispatchEvent(ev) {
    if (ev.type === 'click') clickEventDispatched = true;
    return true;
  }
};

const clickResult = simulateClick(mockButton);
assert(clickResult === true, 'simulateClick returns true on valid element');
assert(clicked === true, 'simulateClick invoked element.click()');
assert(clickEventDispatched === true, 'simulateClick dispatched click MouseEvent');
assert(simulateClick(null) === false, 'simulateClick returns false for null element');

// =========================================================================
// TEST GROUP 4: extractThumbnailUrl
// =========================================================================
console.log('\n[TEST GROUP 4] extractThumbnailUrl (Fallback Hierarchy)');

// 1. Direct img with src
const directImg = { src: 'https://example.com/thumb1.jpg' };
assert(extractThumbnailUrl(directImg) === 'https://example.com/thumb1.jpg', 'Extracts direct img.src');

// 2. Direct img with data-src fallback
const dataSrcImg = {
  src: '',
  dataset: { src: 'https://example.com/lazy_thumb.jpg' }
};
assert(extractThumbnailUrl(dataSrcImg) === 'https://example.com/lazy_thumb.jpg', 'Extracts direct img dataset.src when src is empty');

// 3. Direct img with data-original fallback
const dataOrigImg = {
  src: 'about:blank',
  dataset: { original: 'https://example.com/original_thumb.jpg' }
};
assert(extractThumbnailUrl(dataOrigImg) === 'https://example.com/original_thumb.jpg', 'Extracts dataset.original when src is about:blank');

// 4. Direct img with currentSrc
const currentSrcImg = {
  src: '',
  currentSrc: 'https://example.com/current_thumb.jpg'
};
assert(extractThumbnailUrl(currentSrcImg) === 'https://example.com/current_thumb.jpg', 'Extracts currentSrc when src is empty');

// 5. Parent card container with nested img
const cardContainer = {
  querySelector(selector) {
    if (selector === 'img') {
      return {
        src: '',
        dataset: { src: 'https://example.com/nested_card_thumb.png' }
      };
    }
    return null;
  }
};
assert(extractThumbnailUrl(cardContainer) === 'https://example.com/nested_card_thumb.png', 'Extracts nested img thumbnail from card container');

// 6. Null / empty edge cases
assert(extractThumbnailUrl(null) === null, 'Returns null for null element');
assert(extractThumbnailUrl({}) === null, 'Returns null for empty element without image sources');
assert(extractThumbnailUrl({ src: 'about:blank' }) === null, 'Returns null for about:blank without alternatives');

// =========================================================================
// TEST GROUP 5: waitForElement & waitForElementToDisappear
// =========================================================================
console.log('\n[TEST GROUP 5] waitForElement & waitForElementToDisappear');

// Mock Parent Container & MutationObserver
class MockObserver {
  constructor(callback) {
    this.callback = callback;
    MockObserver.activeInstances.push(this);
  }
  observe(target, options) {
    this.target = target;
  }
  disconnect() {
    this.disconnected = true;
    MockObserver.activeInstances = MockObserver.activeInstances.filter(o => o !== this);
  }
  trigger() {
    if (!this.disconnected) {
      this.callback();
    }
  }
}
MockObserver.activeInstances = [];
globalThis.MutationObserver = MockObserver;

// 1. waitForElement immediate resolve if already present
const mockPresentParent = {
  querySelector(sel) {
    if (sel === '.item') return { id: 'item-1' };
    return null;
  }
};
const foundImmediate = await waitForElement('.item', mockPresentParent, 1000);
assert(foundImmediate.id === 'item-1', 'waitForElement resolves immediately when element is already present');

// 2. waitForElement resolves when element appears asynchronously
let dynamicItem = null;
const mockDynamicParent = {
  querySelector(sel) {
    if (sel === '.dynamic' && dynamicItem) return dynamicItem;
    return null;
  }
};

const waitDynamicPromise = waitForElement('.dynamic', mockDynamicParent, 2000);
// Trigger mutation after short sleep
setTimeout(() => {
  dynamicItem = { id: 'dynamic-revealed' };
  MockObserver.activeInstances.forEach(o => o.trigger());
}, 30);

const dynamicResult = await waitDynamicPromise;
assert(dynamicResult.id === 'dynamic-revealed', 'waitForElement resolves when element appears via MutationObserver');

// 3. waitForElement rejects on timeout
let timedOut = false;
try {
  await waitForElement('.nonexistent', mockDynamicParent, 60);
} catch (err) {
  timedOut = err.message.includes('Timeout waiting for element');
}
assert(timedOut, 'waitForElement rejects with descriptive error on timeout');

// 4. waitForElementToDisappear immediate resolve if already absent
const mockAbsentParent = {
  querySelector(sel) {
    return null;
  }
};
const disappearedImmediate = await waitForElementToDisappear('.spinner', mockAbsentParent, 1000);
assert(disappearedImmediate === true, 'waitForElementToDisappear resolves true immediately when element is already absent');

// 5. waitForElementToDisappear resolves when element is removed asynchronously
let spinnerPresent = { id: 'spinner-active' };
const mockSpinnerParent = {
  querySelector(sel) {
    if (sel === '.spinner' && spinnerPresent) return spinnerPresent;
    return null;
  }
};

const waitDisappearPromise = waitForElementToDisappear('.spinner', mockSpinnerParent, 2000);
setTimeout(() => {
  spinnerPresent = null; // Spinner disappears
  MockObserver.activeInstances.forEach(o => o.trigger());
}, 30);

const disappearResult = await waitDisappearPromise;
assert(disappearResult === true, 'waitForElementToDisappear resolves true when element is removed');

// 6. waitForElementToDisappear rejects on timeout if element stays present
let disappearTimedOut = false;
try {
  const mockPersistentParent = {
    querySelector() { return { id: 'persistent-spinner' }; }
  };
  await waitForElementToDisappear('.persistent-spinner', mockPersistentParent, 60);
} catch (err) {
  disappearTimedOut = err.message.includes('Timeout waiting for element to disappear');
}
assert(disappearTimedOut, 'waitForElementToDisappear rejects on timeout when element persists');

// =========================================================================
// TEST GROUP 6: BaseAdapter Abstract Contract Enforcement
// =========================================================================
console.log('\n[TEST GROUP 6] BaseAdapter Abstract Contract Enforcement');

const baseAdapter = new BaseAdapter('test_platform', 'Test Platform');
assert(baseAdapter.platformId === 'test_platform', 'BaseAdapter sets platformId');
assert(baseAdapter.platformName === 'Test Platform', 'BaseAdapter sets platformName');

let isMatchThrew = false;
try {
  baseAdapter.isMatch('https://example.com');
} catch (err) {
  isMatchThrew = err.message.includes('isMatch() must be implemented by subclass');
}
assert(isMatchThrew, 'isMatch() throws when called on un-implemented subclass');

let getCardsThrew = false;
try {
  baseAdapter.getAssetCards();
} catch (err) {
  getCardsThrew = err.message.includes('getAssetCards() must be implemented by subclass');
}
assert(getCardsThrew, 'getAssetCards() throws when called on un-implemented subclass');

let getThumbThrew = false;
try {
  baseAdapter.getThumbnailUrl({});
} catch (err) {
  getThumbThrew = err.message.includes('getThumbnailUrl() must be implemented by subclass');
}
assert(getThumbThrew, 'getThumbnailUrl() throws when called on un-implemented subclass');

let selectCardThrew = false;
try {
  baseAdapter.selectCard({});
} catch (err) {
  selectCardThrew = err.message.includes('selectCard() must be implemented by subclass');
}
assert(selectCardThrew, 'selectCard() throws when called on un-implemented subclass');

let fillMetadataThrew = false;
try {
  await baseAdapter.fillMetadata({});
} catch (err) {
  fillMetadataThrew = err.message.includes('fillMetadata() must be implemented by subclass');
}
assert(fillMetadataThrew, 'fillMetadata() throws when called on un-implemented subclass');

// =========================================================================
// TEST GROUP 7: Concrete Subclass Implementation & Virtual Lifecycle
// =========================================================================
console.log('\n[TEST GROUP 7] Concrete Subclass Implementation & Virtual Lifecycle Defaults');

class MockAdobeStockAdapter extends BaseAdapter {
  constructor() {
    super('adobestock', 'Adobe Stock');
  }

  isMatch(url) {
    return url.includes('contributor.stock.adobe.com');
  }

  getAssetCards() {
    return [{ id: 'card-1' }, { id: 'card-2' }];
  }

  getThumbnailUrl(cardElement) {
    return 'https://example.com/adobe_thumb.jpg';
  }

  selectCard(cardElement) {
    return true;
  }

  async fillMetadata(metadata, options = {}) {
    return true;
  }
}

const adobe = new MockAdobeStockAdapter();
assert(adobe.platformId === 'adobestock', 'Concrete adapter inherits platformId');
assert(adobe.platformName === 'Adobe Stock', 'Concrete adapter inherits platformName');
assert(adobe.isMatch('https://contributor.stock.adobe.com/uploads') === true, 'isMatch returns true for matching URL');
assert(adobe.isMatch('https://shutterstock.com') === false, 'isMatch returns false for non-matching URL');
assert(adobe.getAssetCards().length === 2, 'getAssetCards returns asset cards array');
assert(adobe.getThumbnailUrl({}) === 'https://example.com/adobe_thumb.jpg', 'getThumbnailUrl returns thumbnail string');
assert(adobe.selectCard({}) === true, 'selectCard executes successfully');
assert(await adobe.fillMetadata({}) === true, 'fillMetadata executes successfully');

// Virtual lifecycle methods
assert(await adobe.waitForEditorReady() === true, 'waitForEditorReady default resolves true');
assert(await adobe.clearMetadata() === true, 'clearMetadata default resolves true');
assert(await adobe.clearKeywords() === true, 'clearKeywords alias resolves true');
assert(await adobe.saveDraft() === true, 'saveDraft default resolves true');
assert(await adobe.bulkSave() === true, 'bulkSave default resolves true');
assert(await adobe.submitForReview() === false, 'submitForReview default safely returns false');

// =========================================================================
// TEST GROUP 8: executeCooldown & AbortSignal
// =========================================================================
console.log('\n[TEST GROUP 8] executeCooldown & AbortSignal Handling');

// 1. Normal cooldown execution
const cooldownStart = Date.now();
const elapsedMs = await adobe.executeCooldown(30, 70);
const wallElapsed = Date.now() - cooldownStart;
assert(elapsedMs >= 30 && elapsedMs <= 70, `executeCooldown returned duration within bounds [30, 70] (got ${elapsedMs}ms)`);
assert(wallElapsed >= 25, `executeCooldown waited real time (elapsed: ${wallElapsed}ms)`);

// 2. Immediate abort when signal is already aborted
const preAbortedCtrl = new AbortController();
preAbortedCtrl.abort();

let preAbortedThrew = false;
try {
  await adobe.executeCooldown(1000, 2000, preAbortedCtrl.signal);
} catch (err) {
  preAbortedThrew = err.message === 'ABORTED';
}
assert(preAbortedThrew, 'executeCooldown throws "ABORTED" immediately if AbortSignal is already aborted');

// 3. Mid-cooldown abort cancels delay immediately
const midAbortCtrl = new AbortController();
const midAbortStart = Date.now();
let midAbortedThrew = false;

// Schedule abort in 30ms during a 1000ms cooldown
setTimeout(() => {
  midAbortCtrl.abort();
}, 30);

try {
  await adobe.executeCooldown(1000, 2000, midAbortCtrl.signal);
} catch (err) {
  midAbortedThrew = err.message === 'ABORTED';
}
const midAbortElapsed = Date.now() - midAbortStart;
assert(midAbortedThrew, 'executeCooldown throws "ABORTED" when AbortSignal triggers mid-cooldown');
assert(midAbortElapsed < 300, `executeCooldown aborted immediately without waiting full duration (aborted in ${midAbortElapsed}ms)`);

// Default hasExistingMetadata contract
const baseDefault = new BaseAdapter('base', 'Base');
assert(baseDefault.hasExistingMetadata() === false, 'BaseAdapter.hasExistingMetadata returns false by default');

// =========================================================================
// TEST SUMMARY
// =========================================================================
console.log('\n--- TEST SUMMARY ---');
console.log(`Total assertions: ${passed + failed}`);
console.log(`Passed: ${passed}`);
console.log(`Failed: ${failed}`);

if (failed === 0) {
  console.log('STATUS: [ALL TESTS PASSED]');
  process.exit(0);
} else {
  console.error('STATUS: [SOME TESTS FAILED]');
  process.exit(1);
}
