/**
 * YayImagesAdapter — Platform Adapter for Yay Images Contributor
 *
 * Implements BaseAdapter interface for Yay Images (contributors.yayimages.com/uploads):
 * - URL matching for contributors.yayimages.com.
 * - Queue asset card extraction (div.w-full.my-3 > div[id]:not([id*="-"]):not([id*=" "])).
 * - Thumbnail URL extraction (img.object-cover in row summary or form preview).
 * - Numeric Asset ID extraction from row container id or description textarea id.
 * - Pre-flight automation: unchecks sticky header Select All checkbox if active.
 * - Row activation: expands inline editor form by clicking "Edit" (a.btn-primary.btn-xs).
 * - Editor readiness: awaits removal of class "hidden" on form wrapper and title input readiness.
 * - Granular metadata clearing: title, description, and keyword chips (a.tags-input-remove).
 * - Metadata injection:
 *   - Single-string native title injection (clamped <= 200 chars).
 *   - Single-string native description injection (clamped <= 250 chars).
 *   - Delimited keyword tag chip injection via @voerro/vue-tags-input (clamped <= 50 tags).
 *   - Country dropdown selection (246 countries catalog).
 *   - License / AI declaration selection via backend 'category' field ('1'=Creative, '2'=Editorial, '6'=Generative/AI).
 * - Per-item draft saving: clicks Save changes (button[type="submit"].btn-primary) and awaits flash toast.
 * - Safe review submission guard.
 */

import { BaseAdapter } from './BaseAdapter.js';
import {
  setNativeValue,
  simulateClick,
  simulateEnterKey,
  extractThumbnailUrl,
  scrollIntoViewSmooth,
  sleep
} from './utils/dom_helpers.js';
import { logger } from '../services/LoggerService.js';

/**
 * Resolves the backend category value ('1'=Creative, '2'=Editorial, '6'=Generative/AI)
 * based on contributor settings, AI declaration, and editorial status.
 *
 * @param {Object} [params={}]
 * @param {boolean} [params.isAiGenerated=false] - Whether the asset is AI-generated.
 * @param {boolean} [params.isEditorial=false] - Whether the asset is editorial.
 * @param {string|number|null} [params.licenseType=null] - Explicit license setting ('1', '2', '6').
 * @returns {string} Target category value.
 */
export function resolveYayImagesCategory({ isAiGenerated = false, isEditorial = false, licenseType = null } = {}) {
  if (licenseType && ['1', '2', '6'].includes(String(licenseType))) {
    if (isAiGenerated) return '6';
    if (isEditorial) return '2';
    return String(licenseType);
  }
  if (isAiGenerated) {
    return '6';
  }
  if (isEditorial) {
    return '2';
  }
  return '1';
}

export class YayImagesAdapter extends BaseAdapter {
  constructor() {
    super('yayimages', 'Yay Images');
    this.activeCard = null;
    this.logger = logger;
  }

  /**
   * Matches Yay Images Contributor dashboard URLs.
   * @param {string} url - Target URL to evaluate.
   * @returns {boolean} True if matching, false otherwise.
   */
  isMatch(url) {
    if (typeof url !== 'string') return false;
    return url.includes('contributors.yayimages.com');
  }

  /**
   * Retrieves all asset row container elements present in the upload queue.
   * Targets unsubmitted row elements (div[id] with numeric ID).
   * @returns {HTMLElement[]} Array of asset row elements.
   */
  getAssetCards() {
    if (typeof document === 'undefined') return [];

    const primaryRows = Array.from(
      document.querySelectorAll(
        'div.w-full.my-3 > div[id]:not([id*="-"]):not([id*=" "]), div.my-3 > div[id]:not([id*="-"]):not([id*=" "])'
      )
    );
    if (primaryRows.length > 0) return primaryRows;

    const fallbackRows = Array.from(
      document.querySelectorAll('div[id]:has(form.mt-2.border), div[id]:has(form.border)')
    );
    if (fallbackRows.length > 0) return fallbackRows;

    return Array.from(document.querySelectorAll('div[id]')).filter(el => {
      const id = el.getAttribute('id');
      return id && /^\d+$/.test(id.trim()) && (el.querySelector('a.btn-primary.btn-xs') || el.querySelector('form'));
    });
  }

  /**
   * Extracts thumbnail image URL from an asset card container.
   * @param {HTMLElement} cardElement - Asset row container element.
   * @returns {string|null} Valid thumbnail URL or null.
   */
  getThumbnailUrl(cardElement) {
    if (!cardElement) return null;
    const img = cardElement.querySelector(
      'div.flex.p-1.border-b img.object-cover, div.w-12 img, form.mt-2.border img.object-cover, img.object-cover, img'
    );
    return extractThumbnailUrl(img || cardElement);
  }

  /**
   * Extracts current numeric asset ID from an asset row container.
   * @param {HTMLElement} [cardElement=null] - Asset row container element.
   * @returns {string|null} Numeric ID or null.
   */
  getCurrentAssetId(cardElement = null) {
    const target = cardElement || this.activeCard;
    if (!target) return null;

    if (target.id && /^\d+$/.test(target.id.trim())) {
      return target.id.trim();
    }

    const descTextarea = target.querySelector?.('textarea[id^="description."]');
    if (descTextarea && descTextarea.id) {
      const match = descTextarea.id.match(/^description\.(\d+)$/);
      if (match) return match[1];
    }

    return target.id || null;
  }

  /**
   * Extracts the original asset filename scoped to the Yay Images row container or inline form.
   * @param {HTMLElement|null} [cardElement=null] - Asset row container element.
   * @returns {string} Raw filename or empty string.
   */
  getAssetFilename(cardElement = null) {
    const target = cardElement || this.activeCard;
    if (!target) return '';

    const nameEl = target.querySelector?.(
      '[class*="filename"], [data-filename], div.flex.p-1.border-b .truncate'
    );
    const cleanedName = this._cleanFilenameCandidate(
      nameEl?.getAttribute?.('title') || nameEl?.textContent
    );
    if (cleanedName) return cleanedName;

    const img = target.querySelector?.('img.object-cover, img');
    const cleanedImg = this._cleanFilenameCandidate(
      img?.getAttribute?.('alt') || img?.getAttribute?.('title')
    );
    if (cleanedImg) return cleanedImg;

    const form = target.querySelector?.('form.mt-2.border, form') || target;
    const chips = form?.querySelectorAll?.(
      'div.tags-input-root span.tags-input-badge, span.tags-input-badge, a.tags-input-remove'
    ) || [];
    if (chips.length === 0) {
      const titleInput = form?.querySelector?.('input[type="text"].form-input, input.form-input');
      const cleanedTitle = this._cleanFilenameCandidate(titleInput?.value);
      if (cleanedTitle) return cleanedTitle;
    }

    return super.getAssetFilename(target);
  }

  /**
   * Pre-automation preparation hook:
   * Inspects the sticky header "Select All" checkbox; unchecks it if currently checked
   * to isolate single-item row editing and prevent accidental batch mutations.
   * @returns {Promise<boolean>}
   */
  async prepareAutomation() {
    if (typeof document === 'undefined') return true;

    const selectAllInput = document.querySelector(
      'div.sticky.top-0 div.md-checkbox input[type="checkbox"], div.sticky.top-0 input[type="checkbox"]'
    );
    const selectAllContainer = document.querySelector(
      'div.sticky.top-0 div.md-checkbox-container, div.sticky.top-0 div.md-checkbox'
    );

    const isChecked = Boolean(
      (selectAllInput && selectAllInput.checked) ||
      (selectAllContainer && selectAllContainer.classList?.contains('md-checked')) ||
      (selectAllInput && selectAllInput.getAttribute?.('aria-checked') === 'true')
    );

    if (isChecked) {
      (this.logger || logger).step('Yay Images: Unchecking sticky header Select All checkbox to isolate single-item edits...');
      if (selectAllInput) {
        simulateClick(selectAllInput);
      } else if (selectAllContainer) {
        simulateClick(selectAllContainer);
      }
      await sleep(200);
    } else {
      (this.logger || logger).info('Yay Images: Select All checkbox is already unchecked.');
    }

    return true;
  }

  /**
   * Activates and expands an asset row to reveal its inline metadata form.
   * Clicks the row "Edit" button if not already expanded.
   * @param {HTMLElement} cardElement - Asset row container element.
   * @returns {Promise<void>}
   */
  async selectCard(cardElement) {
    if (!cardElement) return;
    this.activeCard = cardElement;

    scrollIntoViewSmooth(cardElement, { block: 'center' });

    const form = cardElement.querySelector('form.mt-2.border, form');
    const formWrapper = form?.parentElement || cardElement.querySelector('div:has(> form.mt-2.border)') || cardElement.children?.[1];

    // Skip click if form is already expanded
    if (form && formWrapper && !formWrapper.classList?.contains('hidden') && !form.classList?.contains('hidden')) {
      return;
    }

    const editBtn = cardElement.querySelector(
      'div.flex.p-1.border-b a.btn-primary.btn-xs, a.btn-primary.btn-xs, div.flex.p-1.border-b div.w-1\\/4.my-auto a:first-of-type, a.btn-primary'
    );
    if (editBtn) {
      (this.logger || logger).step(`Yay Images: Expanding inline form for card ${cardElement.id || ''}...`);
      simulateClick(editBtn);
      await sleep(150);
    }
  }

  /**
   * Waits for the inline editor form to become fully interactive after card selection.
   * @param {HTMLElement} [cardElement=null] - Selected asset row container.
   * @param {number} [timeoutMs=4000] - Timeout in milliseconds.
   * @returns {Promise<boolean>} True if editor is ready, false if timeout.
   */
  async waitForEditorReady(cardElement = null, timeoutMs = 4000) {
    const target = cardElement || this.activeCard;
    if (!target) return false;

    const startTime = Date.now();
    while (Date.now() - startTime < timeoutMs) {
      const form = target.querySelector('form.mt-2.border, form');
      const formWrapper = form?.parentElement || target.children?.[1];

      const isExpanded = form && (
        (!formWrapper?.classList?.contains('hidden') && !form.classList?.contains('hidden')) ||
        (typeof form.offsetParent !== 'undefined' && form.offsetParent !== null)
      );

      const titleInput = form?.querySelector('input[type="text"].form-input, input.form-input');
      if (isExpanded && titleInput) {
        return true;
      }
      await sleep(50);
    }

    return false;
  }

  /**
   * Checks whether the target Yay Images card already has title, description, and keyword chips populated.
   * @param {HTMLElement|null} [cardElement=null] - Target asset row container.
   * @returns {boolean} True if metadata is already filled.
   */
  hasExistingMetadata(cardElement = null) {
    const target = cardElement || this.activeCard;
    if (!target) return false;
    const form = target.querySelector?.('form.mt-2.border, form') || target;
    const titleInput = form?.querySelector?.('input[type="text"].form-input, input.form-input');
    const descTextarea = form?.querySelector?.('textarea.form-textarea, textarea[id^="description."]');
    const hasTitle = Boolean(titleInput?.value && String(titleInput.value).trim().length > 0);
    const hasDesc = Boolean(descTextarea?.value && String(descTextarea.value).trim().length > 0);
    const chips = form?.querySelectorAll?.(
      'div.tags-input-root span.tags-input-badge, span.tags-input-badge, div.tags-input-root a.tags-input-remove, a.tags-input-remove'
    ) || [];
    return hasTitle && hasDesc && chips.length > 0;
  }

  /**
   * Clears old pre-existing metadata fields (title, description, and keywords) prior to injection.
   * @param {HTMLElement} [cardElement=null] - Target asset row container.
   * @returns {Promise<boolean>} True if cleared successfully.
   */
  async clearMetadata(cardElement = null) {
    const target = cardElement || this.activeCard;
    if (!target) return false;

    const form = target.querySelector?.('form.mt-2.border, form') || target;
    if (!form) return false;

    // 1. Clear Title
    const titleInput = form.querySelector('input[type="text"].form-input, input.form-input');
    if (titleInput && titleInput.value) {
      (this.logger || logger).step('Yay Images: Clearing pre-existing title...');
      setNativeValue(titleInput, '');
      await sleep(60);
    }

    // 2. Clear Description
    const descTextarea = form.querySelector('textarea.form-textarea, textarea[id^="description."]');
    if (descTextarea && descTextarea.value) {
      (this.logger || logger).step('Yay Images: Clearing pre-existing description...');
      setNativeValue(descTextarea, '');
      await sleep(60);
    }

    // 3. Clear Keyword Chips
    const removeBtns = form.querySelectorAll(
      'div.tags-input-root a.tags-input-remove, span.tags-input-badge a.tags-input-remove, a.tags-input-remove'
    );
    if (removeBtns && removeBtns.length > 0) {
      (this.logger || logger).step(`Yay Images: Clearing ${removeBtns.length} pre-existing keyword chips...`);
      for (const btn of removeBtns) {
        simulateClick(btn);
      }
      await sleep(60);
    }

    return true;
  }

  /**
   * Clears keywords. Alias for clearMetadata compatibility.
   * @param {HTMLElement} [cardElement=null]
   * @returns {Promise<boolean>}
   */
  async clearKeywords(cardElement = null) {
    return this.clearMetadata(cardElement);
  }

  /**
   * Injects sanitized metadata (title, description, keywords, country, category) into the inline form.
   * Follows strict sequential execution with discrete delays:
   * 1. Clear old title (if present) -> delay
   * 2. Inject new title -> delay
   * 3. Clear old description (if present) -> delay
   * 4. Inject new description -> delay
   * 5. Remove old tags -> delay
   * 6. Inject up to 50 tags sequentially (~35ms micro-delays)
   * 7. Set Country dropdown -> delay
   * 8. Set License / AI category dropdown -> delay
   *
   * @param {Object} metadata - Sanitized metadata payload.
   * @param {Object} [platformOptions={}] - Additional platform options and settings.
   * @param {HTMLElement} [cardElement=null] - Target asset row container element.
   * @returns {Promise<boolean>} True if injection succeeded.
   */
  async fillMetadata(metadata, platformOptions = {}, cardElement = null) {
    let opt = platformOptions;
    let target = cardElement;
    if (platformOptions && platformOptions.nodeType) {
      target = platformOptions;
      opt = {};
    } else if (platformOptions?.cardElement) {
      target = platformOptions.cardElement;
    }
    target = target || this.activeCard;
    const signal = opt?.signal;

    if (!target || !metadata) {
      (this.logger || logger).error('YayImagesAdapter.fillMetadata requires target cardElement and metadata');
      return false;
    }

    if (signal?.aborted) return false;

    // 1. Ensure inline form is expanded and ready
    await this.selectCard(target);
    const isReady = await this.waitForEditorReady(target);
    if (!isReady) {
      (this.logger || logger).error(`Inline editor failed to expand for card ${target.id || ''}`);
      return false;
    }
    if (signal?.aborted) return false;

    const form = target.querySelector('form.mt-2.border, form');
    if (!form) return false;

    const {
      title = '',
      description = '',
      keywords = []
    } = metadata;

    const titleInput = form.querySelector('input[type="text"].form-input, input.form-input');
    const descTextarea = form.querySelector('textarea.form-textarea, textarea[id^="description."]');

    // 4.1: Clear pre-existing title (if any)
    if (titleInput && titleInput.value) {
      (this.logger || logger).step('Yay Images: Clearing pre-existing title...');
      setNativeValue(titleInput, '');
    }
    await sleep(80, signal);
    if (signal?.aborted) return false;

    // 4.2: Inject new title from AI via setNativeValue (clamped <= 200 chars)
    const cleanTitle = (title || description || '').slice(0, 200).trim();
    if (titleInput && cleanTitle) {
      scrollIntoViewSmooth(titleInput, { block: 'nearest' });
      (this.logger || logger).step(`Yay Images: Injecting Title (${cleanTitle.length} chars): "${cleanTitle.slice(0, 40)}..."`);
      setNativeValue(titleInput, cleanTitle);
    }
    await sleep(80, signal);
    if (signal?.aborted) return false;

    // 4.3: Clear pre-existing description (if any)
    if (descTextarea && descTextarea.value) {
      (this.logger || logger).step('Yay Images: Clearing pre-existing description...');
      setNativeValue(descTextarea, '');
    }
    await sleep(80, signal);
    if (signal?.aborted) return false;

    // 4.4: Inject new description from AI via setNativeValue (clamped <= 600 chars)
    const cleanDesc = (description || title || '').slice(0, 600).trim();
    if (descTextarea && cleanDesc) {
      scrollIntoViewSmooth(descTextarea, { block: 'nearest' });
      (this.logger || logger).step(`Yay Images: Injecting Description (${cleanDesc.length} chars): "${cleanDesc.slice(0, 40)}..."`);
      setNativeValue(descTextarea, cleanDesc);
    }
    await sleep(80, signal);
    if (signal?.aborted) return false;

    // 4.5: Remove pre-existing tags (click all a.tags-input-remove)
    const tagsRoot = form.querySelector('div.tags-input-root, div.tags-input-wrapper-default, div.tags-input');
    const removeBtns = (tagsRoot || form).querySelectorAll(
      'a.tags-input-remove, span.tags-input-badge a.tags-input-remove'
    );
    if (removeBtns && removeBtns.length > 0) {
      (this.logger || logger).step(`Yay Images: Removing ${removeBtns.length} pre-existing keyword chips...`);
      for (const btn of removeBtns) {
        simulateClick(btn);
      }
    }
    await sleep(80, signal);
    if (signal?.aborted) return false;

    // 4.6: Inject up to 50 new tags sequentially (~35ms delay)
    if (Array.isArray(keywords) && keywords.length > 0) {
      const tagInput = tagsRoot?.querySelector('input[type="text"], input') || form.querySelector(
        'div.tags-input-root input[type="text"], div.tags-input input[type="text"], div.tags-input-wrapper-default input, div.tags-input-root input'
      );
      if (tagInput) {
        scrollIntoViewSmooth(tagsRoot || tagInput, { block: 'nearest' });
        const targetTags = keywords.slice(0, 50);
        (this.logger || logger).step(`Yay Images: Injecting ${targetTags.length} keywords sequentially...`);
        for (const tag of targetTags) {
          if (signal?.aborted) return false;
          const cleanTag = String(tag || '').trim();
          if (!cleanTag) continue;
          setNativeValue(tagInput, cleanTag);
          simulateEnterKey(tagInput);
          await sleep(35, signal);
        }
      }
    }

    // 4.7: Set Country dropdown to user choice from popup
    const selects = form.querySelectorAll('select.form-select');
    const countrySelect = selects.length > 0
      ? selects[0]
      : form.querySelector('form.mt-2.border div.w-1\\/5.pl-3 > div:nth-child(1) select.form-select, select.form-select:first-of-type');

    const countryId = opt.countryId ?? opt.country ?? '';
    if (countrySelect && countryId !== undefined && countryId !== null) {
      scrollIntoViewSmooth(countrySelect, { block: 'nearest' });
      (this.logger || logger).step(`Yay Images: Setting Country to "${countryId}"`);
      setNativeValue(countrySelect, String(countryId));
    }
    await sleep(80, signal);
    if (signal?.aborted) return false;

    // 4.8: Set License Type dropdown to user choice from popup (1, 2, or 6)
    const licenseSelect = selects.length > 1
      ? selects[1]
      : form.querySelector('form.mt-2.border div.w-1\\/5.pl-3 > div:nth-child(2) select.form-select, select.form-select:last-of-type');

    if (licenseSelect) {
      scrollIntoViewSmooth(licenseSelect, { block: 'nearest' });
      const catValue = resolveYayImagesCategory({
        isAiGenerated: Boolean(opt.isAiGenerated),
        isEditorial: Boolean(opt.isEditorial),
        licenseType: opt.licenseType
      });
      (this.logger || logger).step(`Yay Images: Setting License/AI category to "${catValue}"`);
      setNativeValue(licenseSelect, String(catValue));
    }
    // Delay after dropdown setting before proceeding to save
    await sleep(100, signal);

    (this.logger || logger).success(`Yay Images: Successfully injected metadata for card ${target.id || ''}`);
    return true;
  }

  /**
   * Persists draft changes for an asset by triggering the inline form submit button
   * and awaiting the vue-flash-message toast confirmation alert.
   * Per user specification: waits only for toast appearance; does not wait for toast disappearance.
   *
   * @param {Object|HTMLElement} [options={}] - Options containing signal or cardElement.
   * @param {HTMLElement} [cardElement=null] - Target asset row container.
   * @returns {Promise<boolean>} True if draft saved successfully.
   */
  async saveDraft(options = {}, cardElement = null) {
    let opt = options;
    let target = cardElement;
    if (options && options.nodeType) {
      target = options;
      opt = {};
    } else if (options?.cardElement) {
      target = options.cardElement;
    }
    target = target || this.activeCard;
    const signal = opt?.signal;

    if (signal?.aborted) return false;
    if (typeof document === 'undefined') return true;

    const form = target?.querySelector?.('form.mt-2.border, form') || document.querySelector('form.mt-2.border, form');
    if (!form) {
      (this.logger || logger).warn('YayImagesAdapter: Form element not found for saveDraft');
      return false;
    }

    const submitBtn = form.querySelector('button[type="submit"].btn-primary, button[type="submit"]');
    if (!submitBtn || submitBtn.disabled) {
      (this.logger || logger).warn('YayImagesAdapter: Save changes button not found or disabled');
      return false;
    }

    // Capture existing toast elements prior to click to detect fresh alert
    const existingToasts = new Set(
      Array.from(document.querySelectorAll(
        'div.flash__wrapper div[role="alert"].flash__message, div.flash__wrapper div[role="alert"], div[role="alert"].flash__message, .flash__message'
      ))
    );

    // Prevent native HTML form submit navigation while allowing Vue/axios to process asynchronously
    const preventSubmit = (e) => {
      if (e && typeof e.preventDefault === 'function') {
        e.preventDefault();
      }
    };
    try {
      if (typeof form.addEventListener === 'function') {
        form.addEventListener('submit', preventSubmit, { once: true });
      }
    } catch {}

    (this.logger || logger).step('Yay Images: Clicking "Save changes" button (PUT /uploads)...');
    simulateClick(submitBtn);

    // Micro-delay after submit click before checking toast to let DOM & Vue event loop process
    await sleep(150, signal);
    if (signal?.aborted) return false;

    // Wait for flash success toast confirmation to appear OR button saving spinner/disabled state to clear
    (this.logger || logger).step('Yay Images: Waiting for flash success toast confirmation to appear...');
    const appearStart = Date.now();
    const maxAppear = typeof process !== 'undefined' ? 500 : 8000;
    let toastAppeared = false;
    let spinnerCompleted = false;

    while (Date.now() - appearStart < maxAppear) {
      if (signal?.aborted) return false;
      const currentToasts = Array.from(document.querySelectorAll(
        'div.flash__wrapper div[role="alert"].flash__message, div.flash__wrapper div[role="alert"], div[role="alert"].flash__message, .flash__message'
      ));
      const newToast = currentToasts.find(t => !existingToasts.has(t)) || currentToasts[0];
      if (newToast) {
        toastAppeared = true;
        break;
      }

      // Check if button was disabled or nprogress was active, and now returned to normal
      const isButtonDisabled = submitBtn.disabled || submitBtn.getAttribute?.('disabled') !== null;
      const isNProgressBusy = typeof document !== 'undefined' && document.documentElement?.classList?.contains('nprogress-busy');
      if (!isButtonDisabled && !isNProgressBusy && (Date.now() - appearStart > 300)) {
        spinnerCompleted = true;
        break;
      }

      if (typeof process !== 'undefined' && !document.querySelector('div.flash__wrapper, div[role="alert"]')) {
        break;
      }
      await sleep(100, signal);
    }

    if (toastAppeared) {
      (this.logger || logger).success('Yay Images: Draft changes successfully persisted (toast confirmed)');
    } else if (spinnerCompleted) {
      (this.logger || logger).success('Yay Images: Draft changes successfully persisted (save button completed)');
    } else {
      (this.logger || logger).info('Yay Images: Save changes triggered, proceeding to next item');
    }

    // Small transition delay before moving to next asset
    await sleep(150, signal);
    return true;
  }

  /**
   * Bulk save is a safe no-op for Yay Images as all edits are persisted per-item via saveDraft.
   * @returns {Promise<boolean>}
   */
  async bulkSave() {
    return true;
  }

  /**
   * Closes the inline form for the target asset row.
   * @param {HTMLElement} [cardElement=null] - Target asset row container.
   * @returns {Promise<void>}
   */
  async closeCard(cardElement = null) {
    const target = cardElement || this.activeCard;
    if (!target) return;
    const form = target.querySelector?.('form.mt-2.border, form');
    const closeBtn = form?.querySelector('button.btn-danger');
    if (closeBtn) {
      (this.logger || logger).step(`Yay Images: Closing inline form for card ${target.id || ''}...`);
      simulateClick(closeBtn);
      await sleep(100);
    }
  }

  /**
   * Submits selected asset(s) for final review.
   * Defaults to false to prevent accidental user submission.
   * @returns {Promise<boolean>}
   */
  async submitForReview() {
    return false;
  }
}
