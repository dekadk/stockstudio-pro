/**
 * MiriCanvasAdapter — Platform Adapter for MiriCanvas DesignHub
 *
 * Implements BaseAdapter interface for MiriCanvas (designhub.miricanvas.com):
 * - URL matching for designhub.miricanvas.com.
 * - Element card extraction from batch grid (article[data-f="CA-d943"], ul > li > article, article.er317d30, article.css-3q5rav).
 * - Thumbnail extraction (img.css-l67sxu.er317d31, div[data-f="DT-1ecb"] img, img).
 * - Pre-automation preparation:
 *   1. Check left navigation sidebar: if open, collapse via button[data-f="SB-82b8"].
 *   2. Navbar select all checkbox (CI-66e5): reset selection state (if unchecked: check -> uncheck; if checked: uncheck).
 * - Card selection: clicks thumbnail/card body to open right inspector panel.
 * - Editor readiness wait (textarea[data-f="DT-9450"], textarea[placeholder*="Element Name"], div[data-f="SD-e6c2"]).
 * - Title clearing via trash button (div[data-f="SD-e6c2"] button[data-f="TT-c273"]) and single-string injection clamped <= 100 chars.
 * - Keywords clearing via trash button (div[data-f="SD-e7b2"] button[data-f="TT-c273"]) and single-batch comma-delimited tag entry clamped <= 25 tags + Enter key commit.
 * - Content Tier (Pricing) selection: STANDARD (Free) vs PREMIUM (Paid).
 * - AI Generated Declaration: checkbox toggle in AI image generator container (div[data-f="AD-8705"] span[data-f="CC-bb45"][role="checkbox"]).
 * - Bulk Save Strategy:
 *   1. Select all elements via navbar checkbox (input[data-f="CI-66e5"]).
 *   2. Click Save Metadata button (button[data-f="SG-8f01"]).
 *   3. Wait for save confirmation (button disabled or toast section[data-f="SL-2fb0"]).
 *   4. Uncheck navbar select all checkbox to restore clean state.
 * - Submit for review: clicks Submit button.
 */

import { BaseAdapter } from './BaseAdapter.js';
import {
  setNativeValue,
  waitForElement,
  simulateClick,
  simulateEnterKey,
  simulateCommaKey,
  extractThumbnailUrl,
  scrollIntoViewSmooth,
  sleep
} from './utils/dom_helpers.js';
import { logger } from '../services/LoggerService.js';

export class MiriCanvasAdapter extends BaseAdapter {
  constructor() {
    super('miricanvas', 'MiriCanvas');
    this.logger = logger;
  }

  /**
   * Matches MiriCanvas DesignHub URLs.
   * @param {string} url - Target URL to evaluate.
   * @returns {boolean} True if matching, false otherwise.
   */
  isMatch(url) {
    if (typeof url !== 'string') return false;
    return url.includes('designhub.miricanvas.com');
  }

  /**
   * Performs pre-automation initialization:
   * 1. Dismisses any lingering unsaved-changes modal dialog (div[data-f="CP-2f5a"]).
   * 2. Checks left navigation sidebar: collapses if open via button[data-f="SB-82b8"].
   * 3. Zooms out grid to smallest thumbnail size (7 columns / slider min=1) via div[data-f="TL-d40b"].
   * 4. Resets navbar Select All checkbox (input[data-f="CI-66e5"]):
   *    if unchecked: checks then unchecks to flush active grid selection;
   *    if checked: unchecks.
   * 5. Scrolls virtualized grid container (div[data-f="CL-b62c"]) to top (scrollTop = 0).
   * @returns {Promise<void>}
   */
  async prepareAutomation() {
    if (typeof document === 'undefined') return;

    (this.logger || logger).banner('MiriCanvas: Initializing automation pre-flight checks...');

    // 0. Dismiss any lingering unsaved-changes modal dialog
    await this.dismissUnsavedModal();

    // 1. Check left navigation sidebar
    try {
      const sidebarToggle = document.querySelector('button[data-f="SB-82b8"], header button[data-f="SB-82b8"]');
      const navDrawer = document.querySelector('nav[data-f="MN-02f2"], nav.panda-cAaCsB');
      const hasOpenIcon = Boolean(sidebarToggle?.querySelector?.('svg[data-f="SM-0144"]'));
      const hasClosedIcon = Boolean(sidebarToggle?.querySelector?.('svg[data-f="SM-9f55"]'));
      const isSidebarOpen = hasOpenIcon || (
        !hasClosedIcon && navDrawer && (
          navDrawer.classList?.contains('panda-mVcIL') ||
          (typeof navDrawer.offsetWidth === 'number' && navDrawer.offsetWidth > 100)
        )
      );

      if (isSidebarOpen) {
        (this.logger || logger).step('sidebar', 'Left sidebar is open. Collapsing sidebar...');
        const targetBtn = sidebarToggle || document.querySelector('button[data-f="SB-82b8"], header button');
        if (targetBtn) {
          simulateClick(targetBtn);
          await sleep(300);
        }
      }
    } catch (err) {
      (this.logger || logger).warn('Failed to check/collapse sidebar:', err);
    }

    // 2. Reset navbar Select All checkbox state (must run BEFORE grid zoom-out because checking CI-66e5 unmounts the slider)
    try {
      const selectAllCheckbox =
        document.querySelector('nav[data-f="CT-a2b2"] input[data-f="CI-66e5"]') ||
        document.querySelector('nav input[type="checkbox"][data-f="CI-66e5"]') ||
        document.querySelector('nav input[type="checkbox"]');

      if (selectAllCheckbox) {
        if (!selectAllCheckbox.checked) {
          (this.logger || logger).step('Select All', 'Resetting navbar Select All checkbox (check -> uncheck)...');
          simulateClick(selectAllCheckbox);
          await sleep(200);

          const selectedSpan = document.querySelector('nav[data-f="CT-a2b2"] span[data-f="ST-0738"], span[data-f="ST-0738"]');
          const selectedMatch = selectedSpan?.textContent?.match(/(\d+)\s*elements?\s*on\s*this\s*page/i);
          if (selectedMatch) {
            this._cachedPageAssetCount = parseInt(selectedMatch[1], 10);
          }

          simulateClick(selectAllCheckbox);
          await sleep(250);
        } else {
          const selectedSpan = document.querySelector('nav[data-f="CT-a2b2"] span[data-f="ST-0738"], span[data-f="ST-0738"]');
          const selectedMatch = selectedSpan?.textContent?.match(/(\d+)\s*elements?\s*on\s*this\s*page/i);
          if (selectedMatch) {
            this._cachedPageAssetCount = parseInt(selectedMatch[1], 10);
          }

          (this.logger || logger).step('Select All', 'Navbar Select All checkbox is already checked. Unchecking...');
          simulateClick(selectAllCheckbox);
          await sleep(250);
        }
      }
    } catch (err) {
      (this.logger || logger).warn('Failed to toggle initial navbar Select All checkbox:', err);
    }

    // 3. Zoom out grid to smallest size (max columns: repeat(7, 1fr), slider value = 1)
    await this.zoomOutGridToSmallest();

    // 4. Reset virtualized grid scroll container to top
    try {
      const scrollContainer = document.querySelector('div[data-f="CL-b62c"]');
      if (scrollContainer && typeof scrollContainer.scrollTop === 'number' && scrollContainer.scrollTop > 0) {
        scrollContainer.scrollTop = 0;
        scrollContainer.dispatchEvent?.(new Event('scroll', { bubbles: true }));
        await sleep(150);
      }
    } catch {}

    (this.logger || logger).success('MiriCanvas pre-flight checks completed');
  }

  /**
   * Dismisses the MiriCanvas "The content information you entered hasn't been saved yet"
   * confirmation modal (div[data-f="CP-2f5a"][role="dialog"]) if present in the DOM.
   * Clicks the close button (button[data-f="IB-cc71"]) to stay on the current page.
   * @returns {Promise<boolean>} True if a modal was found and dismissed.
   */
  async dismissUnsavedModal() {
    if (typeof document === 'undefined') return false;
    try {
      const modal = document.querySelector('div[data-f="CP-2f5a"][role="dialog"], div[data-f="CP-2f5a"]');
      if (!modal) return false;

      (this.logger || logger).warn('Detected unsaved-changes modal (CP-2f5a). Dismissing modal...');
      const closeBtn = modal.querySelector('button[data-f="IB-cc71"], header button');
      if (closeBtn) {
        simulateClick(closeBtn);
        await sleep(150);
        return true;
      }
    } catch (err) {
      (this.logger || logger).warn('Failed to dismiss unsaved modal:', err);
    }
    return false;
  }

  /**
   * Zooms out the MiriCanvas asset grid to the smallest thumbnail size (7 columns, slider value = 1).
   * Targets the Base UI Slider inside nav[data-f="CT-a2b2"] div[data-f="TL-d40b"] (control SC-f7e7,
   * thumb ST-947d, and input[type="range"][min="1"][max="7"]).
   * @returns {Promise<boolean>} True if zoom-out was applied or already at minimum.
   */
  async zoomOutGridToSmallest() {
    if (typeof document === 'undefined') return false;
    try {
      const zoomWrapper = document.querySelector('nav[data-f="CT-a2b2"] div[data-f="TL-d40b"], div[data-f="TL-d40b"], div[data-f="SR-e156"]');
      if (!zoomWrapper) return false;

      const sliderControl = zoomWrapper.querySelector('div[data-f="SC-f7e7"], div[data-f="ST-d955"]');
      const sliderThumb = zoomWrapper.querySelector('div[data-f="ST-947d"]');
      const rangeInput = zoomWrapper.querySelector('input[type="range"]');

      const currentVal = rangeInput?.value ?? rangeInput?.getAttribute?.('aria-valuenow') ?? sliderThumb?.getAttribute?.('aria-valuenow');
      const currentCols = rangeInput?.getAttribute?.('name');
      if (String(currentVal) === '1' && (!currentCols || currentCols === '7')) {
        (this.logger || logger).step('grid zoom', 'Grid zoom is already at smallest size (value=1, 7 columns).');
        return true;
      }

      (this.logger || logger).step('grid zoom', 'Zooming out grid to smallest thumbnail size (7 columns)...');

      // 1. Async Pointer/Mouse drag lifecycle on Base UI Slider control (SC-f7e7) so React commits onValueCommitted
      if (sliderControl) {
        let clientX = 2;
        let clientY = 8;
        if (typeof sliderControl.getBoundingClientRect === 'function') {
          const rect = sliderControl.getBoundingClientRect();
          if (rect && (rect.width > 0 || rect.left > 0)) {
            clientX = Math.round(rect.left + 2);
            clientY = Math.round(rect.top + (rect.height || 16) / 2);
          }
        }

        const pointerDownOpts = {
          bubbles: true,
          cancelable: true,
          pointerId: 1,
          isPrimary: true,
          clientX,
          clientY,
          button: 0,
          buttons: 1
        };

        const downTarget = sliderThumb || sliderControl;
        try {
          if (typeof PointerEvent !== 'undefined') {
            downTarget.dispatchEvent(new PointerEvent('pointerdown', pointerDownOpts));
            if (downTarget !== sliderControl) {
              sliderControl.dispatchEvent(new PointerEvent('pointerdown', pointerDownOpts));
            }
          }
        } catch {}
        try {
          if (typeof MouseEvent !== 'undefined') {
            downTarget.dispatchEvent(new MouseEvent('mousedown', pointerDownOpts));
          }
        } catch {}

        // Allow React to flush data-dragging state and attach window pointermove/pointerup listeners
        await sleep(60);

        try {
          if (typeof PointerEvent !== 'undefined') {
            sliderControl.dispatchEvent(new PointerEvent('pointermove', pointerDownOpts));
          }
        } catch {}
        try {
          if (typeof MouseEvent !== 'undefined') {
            sliderControl.dispatchEvent(new MouseEvent('mousemove', pointerDownOpts));
          }
        } catch {}

        await sleep(60);

        const pointerUpOpts = {
          ...pointerDownOpts,
          buttons: 0
        };
        try {
          if (typeof PointerEvent !== 'undefined') {
            sliderControl.dispatchEvent(new PointerEvent('pointerup', pointerUpOpts));
          }
        } catch {}
        try {
          if (typeof MouseEvent !== 'undefined') {
            sliderControl.dispatchEvent(new MouseEvent('mouseup', pointerUpOpts));
            sliderControl.dispatchEvent(new MouseEvent('click', pointerUpOpts));
          }
        } catch {}

        await sleep(80);
      }

      // 2. Fallback: Native range input value setter + Home key navigation if value did not reach minVal (e.g. JSDOM)
      const updatedVal = rangeInput?.value ?? rangeInput?.getAttribute?.('aria-valuenow');
      if (rangeInput && String(updatedVal) !== '1') {
        const minVal = rangeInput.getAttribute?.('min') || '1';
        setNativeValue(rangeInput, minVal);
        rangeInput.setAttribute?.('value', minVal);
        rangeInput.setAttribute?.('aria-valuenow', minVal);
      }

      const keyTarget = sliderThumb || rangeInput;
      if (keyTarget && typeof KeyboardEvent !== 'undefined' && String(rangeInput?.value) !== '1') {
        try {
          keyTarget.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Home', code: 'Home', keyCode: 36, which: 36 }));
          keyTarget.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, cancelable: true, key: 'Home', code: 'Home', keyCode: 36, which: 36 }));
        } catch {}
      }

      await sleep(200);
      return true;
    } catch (err) {
      (this.logger || logger).warn('Failed to zoom out grid to smallest size:', err);
      return false;
    }
  }

  /**
   * Computes the total number of assets on the currently active page by reading
   * MiriCanvas's top toolbar metadata (ST-0738 selected count, CS-0154 total contents,
   * TN-5f84 page size, PD-1736 current page, PT-308f total pages), compensating for DOM grid virtualization.
   * Falls back to currently mounted getAssetCards().length if toolbar metadata is absent.
   * @returns {number} Asset count for the current page.
   */
  getPageAssetCount() {
    if (typeof document === 'undefined') return 0;

    const mountedCount = this.getAssetCards().length;

    try {
      // 1. If Select All is active, ST-0738 directly reports "50 elements on this page were selected."
      const selectedSpan = document.querySelector('nav[data-f="CT-a2b2"] span[data-f="ST-0738"], span[data-f="ST-0738"]');
      const selectedMatch = selectedSpan?.textContent?.match(/(\d+)\s*elements?\s*on\s*this\s*page/i);
      if (selectedMatch) {
        const selectedOnPage = parseInt(selectedMatch[1], 10);
        if (selectedOnPage > 0) {
          this._cachedPageAssetCount = selectedOnPage;
          return selectedOnPage;
        }
      }

      const totalSpan = document.querySelector('nav[data-f="CT-a2b2"] span[data-f="CS-0154"], span[data-f="CS-0154"]');
      const totalMatch = totalSpan?.textContent?.match(/(\d+)\s*Contents?\s*in\s*Total/i) ||
        totalSpan?.textContent?.match(/(\d+)/);
      const totalContents = totalMatch ? parseInt(totalMatch[1], 10) : 0;

      if (totalContents > 0) {
        // Scan all TN-5f84 dropdown labels so we match "50 at a Time" instead of "Registration Date" (OD-90a2)
        const tnElements = Array.from(
          document.querySelectorAll(
            'nav[data-f="CT-a2b2"] div[data-f="PD-4730"] div[data-f="TN-5f84"], div[data-f="PD-4730"] div[data-f="TN-5f84"], nav[data-f="CT-a2b2"] div[data-f="TN-5f84"], div[data-f="TN-5f84"]'
          )
        );
        let pageSize = 0;
        for (const el of tnElements) {
          const txt = el.textContent || '';
          const m = txt.match(/(\d+)\s*at\s*a\s*Time/i);
          if (m) {
            pageSize = parseInt(m[1], 10);
            break;
          }
        }
        if (!pageSize) {
          for (const el of tnElements) {
            const m = (el.textContent || '').match(/(\d+)/);
            if (m) {
              pageSize = parseInt(m[1], 10);
              break;
            }
          }
        }

        const pageInput = document.querySelector(
          'nav[data-f="CT-a2b2"] input[data-f="PD-1736"], input[data-f="PD-1736"]'
        );
        const currentPage = pageInput ? parseInt(pageInput.value || pageInput.getAttribute?.('value') || '1', 10) : 1;

        const totalPagesSpan = document.querySelector(
          'nav[data-f="CT-a2b2"] span[data-f="PT-308f"], span[data-f="PT-308f"]'
        );
        const totalPagesMatch = totalPagesSpan?.textContent?.match(/(\d+)/);
        const totalPages = totalPagesMatch ? parseInt(totalPagesMatch[1], 10) : 1;

        if (pageSize > 0 && totalPages > 1) {
          if (currentPage < totalPages) {
            return Math.min(totalContents, pageSize);
          }
          const remainder = totalContents - pageSize * (totalPages - 1);
          return remainder > 0 ? remainder : Math.min(totalContents, pageSize);
        }

        if (pageSize > 0) {
          return Math.min(totalContents, pageSize);
        }

        if (this._cachedPageAssetCount > 0) {
          return Math.min(totalContents, this._cachedPageAssetCount);
        }

        return totalContents;
      }
    } catch {}

    return mountedCount;
  }

  /**
   * Generates or retrieves a stable unique key for a card element across virtualized DOM re-renders.
   * Uses the thumbnail image URL and filename label (span[data-f="CF-3d96"]) when present,
   * or assigns a persistent data-rj-card-key attribute for mock/static elements.
   * @param {HTMLElement} cardElement - Card element to identify.
   * @returns {string} Unique card key.
   */
  getCardKey(cardElement) {
    if (!cardElement) return '';

    const thumbUrl = this.getThumbnailUrl(cardElement) || '';
    const fileName = cardElement.querySelector?.('span[data-f="CF-3d96"]')?.textContent?.trim() || '';
    if (thumbUrl || fileName) {
      return `${thumbUrl}::${fileName}`;
    }

    const existingKey = cardElement.getAttribute?.('data-rj-card-key') || cardElement.id || cardElement.getAttribute?.('data-id');
    if (existingKey) return existingKey;

    if (!this._cardSeq) this._cardSeq = 0;
    this._cardSeq += 1;
    const generatedKey = `mc-card-${this._cardSeq}`;
    cardElement.setAttribute?.('data-rj-card-key', generatedKey);
    return generatedKey;
  }

  /**
   * Extracts the original filename from MiriCanvas's grid card label (span[data-f="CF-3d96"])
   * or right-hand inspector header (div[data-f="RE-fc0c"]).
   * @param {HTMLElement|null} [cardElement=null] - Card element.
   * @returns {string} Raw filename or empty string.
   */
  getAssetFilename(cardElement = null) {
    if (cardElement) {
      const cardFn = cardElement.querySelector?.('span[data-f="CF-3d96"], div[data-f="CF-3ff5"] span');
      const cleanedCard = this._cleanFilenameCandidate(
        cardFn?.getAttribute?.('title') || cardFn?.textContent
      );
      if (cleanedCard) return cleanedCard;
    }

    if (typeof document !== 'undefined') {
      const sidebarFn = document.querySelector(
        'aside[data-f="CA-afa1"] div[data-f="RE-fc0c"], div[data-f="RE-fc0c"]'
      );
      const cleanedSidebar = this._cleanFilenameCandidate(
        sidebarFn?.getAttribute?.('title') || sidebarFn?.textContent
      );
      if (cleanedSidebar) return cleanedSidebar;
    }

    return super.getAssetFilename(cardElement);
  }

  /**
   * Acquires the next unprocessed card in the MiriCanvas virtualized grid.
   * If all currently mounted cards in ul[data-f="TU-5eb5"] have already been processed,
   * progressively scrolls the virtualized scroll container (div[data-f="CL-b62c"]) downward
   * to mount subsequent rows until a new unprocessed card appears or the bottom is reached.
   *
   * @param {Set<string>} processedKeys - Set of card keys already processed.
   * @param {Object} [options={}] - Options including AbortSignal.
   * @returns {Promise<{ card: HTMLElement|null, key: string|null }>}
   */
  async acquireNextCard(processedKeys = new Set(), options = {}) {
    if (typeof document === 'undefined') return { card: null, key: null };

    const findUnprocessed = () => {
      const cards = this.getAssetCards();
      for (const card of cards) {
        const key = this.getCardKey(card);
        if (key && !processedKeys.has(key)) {
          return { card, key };
        }
      }
      return null;
    };

    let match = findUnprocessed();
    if (match) return match;

    const scrollContainer = document.querySelector('div[data-f="CL-b62c"]');
    if (!scrollContainer) return { card: null, key: null };

    const maxScrollAttempts = 12;
    for (let attempt = 0; attempt < maxScrollAttempts; attempt++) {
      if (options?.signal?.aborted) return { card: null, key: null };

      const prevScrollTop = scrollContainer.scrollTop || 0;
      const clientHeight = scrollContainer.clientHeight || 600;
      const scrollHeight = scrollContainer.scrollHeight || 0;

      if (scrollHeight > 0 && prevScrollTop + clientHeight >= scrollHeight - 5) {
        break;
      }

      const step = Math.max(250, Math.round(clientHeight * 0.65));
      scrollContainer.scrollTop = prevScrollTop + step;
      scrollContainer.dispatchEvent?.(new Event('scroll', { bubbles: true }));

      await sleep(220, options?.signal);

      match = findUnprocessed();
      if (match) return match;

      if (scrollContainer.scrollTop === prevScrollTop) {
        break;
      }
    }

    return { card: null, key: null };
  }

  /**
   * Scans and retrieves all element cards in the grid.
   * Prioritizes the visible grid list (ul[data-f="TU-5eb5"]) and filters out
   * the virtualizer ghost sizer container (ul[data-f="GU-fa4b"] / ul.panda-ecnXzs).
   * @returns {HTMLElement[]} Array of element card containers.
   */
  getAssetCards() {
    if (typeof document === 'undefined') return [];

    // Prioritize visible grid list items in real MiriCanvas DOM
    const visibleGridArticles = Array.from(
      document.querySelectorAll(
        'ul[data-f="TU-5eb5"] article[data-f="CA-d943"], ul[data-f="TU-5eb5"] > li > article, ul[data-f="TU-5eb5"] article'
      )
    );
    if (visibleGridArticles.length > 0) return visibleGridArticles;

    // Fallback: Query all article cards and filter out hidden sizer containers
    const allArticles = Array.from(
      document.querySelectorAll(
        'article[data-f="CA-d943"], ul > li > article, article.er317d30, article.css-3q5rav, article'
      )
    ).filter((a) => {
      // Exclude hidden sizer containers
      if (typeof a.closest === 'function' && a.closest('ul[data-f="GU-fa4b"], ul.panda-ecnXzs')) {
        return false;
      }
      return true;
    });

    if (allArticles.length > 0) return allArticles;

    return Array.from(
      document.querySelectorAll('div.css-1qnaji9.e1pyeb4g3, div.css-1qnaji9')
    );
  }

  /**
   * Extracts the thumbnail image URL from an element card.
   * @param {HTMLElement} cardElement - Element card container.
   * @returns {string|null} Image URL or null.
   */
  getThumbnailUrl(cardElement) {
    if (!cardElement) return null;
    const img = cardElement.querySelector?.(
      'img[data-f="CT-dbbf"], img.css-l67sxu.er317d31, div[data-f="DT-1ecb"] img, img.css-l67sxu, div.panda-ehlNbj img, img'
    );
    return extractThumbnailUrl(img || cardElement);
  }

  /**
   * Resolves the inner clickable thumbnail element for a card in strict priority order.
   * Uses sequential querySelector calls instead of a single comma-separated selector group
   * so ancestor wrappers (like div[data-f="CT-d407"]) never preempt descendant <img> elements
   * in DOM pre-order traversal.
   * @param {HTMLElement} cardElement - Card container element.
   * @returns {HTMLElement|null}
   */
  _getCardClickTarget(cardElement) {
    if (!cardElement) return null;
    return (
      cardElement.querySelector?.('img[data-f="CT-dbbf"]') ||
      cardElement.querySelector?.('img.css-l67sxu.er317d31') ||
      cardElement.querySelector?.('div[data-f="CT-5090"] img, div[data-f="DT-1ecb"] img, img') ||
      cardElement.querySelector?.('div[data-f="CT-5090"], div[data-f="DT-1ecb"], .er317d31') ||
      cardElement
    );
  }

  /**
   * Selects an element card in the grid to open the sidebar editor.
   * Checks whether the card is already active/selected to prevent toggling it off.
   * Scrolls into view and clicks the thumbnail image (avoids clicking the card checkbox).
   * @param {HTMLElement} cardElement - Element card to select.
   */
  selectCard(cardElement) {
    if (!cardElement) return;
    scrollIntoViewSmooth(cardElement, { block: 'center' });

    // Check if card is already active/selected (.css-1510m7j or active indicator)
    const hasActiveIndicator = Boolean(
      cardElement.querySelector?.('.css-1510m7j, [data-f="CT-5090"].css-1510m7j') ||
      cardElement.classList?.contains?.('selected') ||
      cardElement.getAttribute?.('data-selected') === 'true'
    );

    // If card has a filename (CF-3d96) and sidebar has a filename (RE-fc0c), verify they match
    const cardFilename = cardElement.querySelector?.('span[data-f="CF-3d96"]')?.textContent?.trim();
    const sidebarFilename = typeof document !== 'undefined'
      ? document.querySelector?.('aside[data-f="CA-afa1"] div[data-f="RE-fc0c"], div[data-f="RE-fc0c"]')?.textContent?.trim()
      : null;
    const filenameMismatch = Boolean(cardFilename && sidebarFilename && cardFilename !== sidebarFilename);

    if (hasActiveIndicator && !filenameMismatch) {
      (this.logger || logger).step('selectCard', 'Card is already selected/active. Skipping click to prevent toggle-off.');
      return;
    }

    const clickTarget = this._getCardClickTarget(cardElement);
    simulateClick(clickTarget);
  }

  /**
   * Waits for the sidebar editor form to become interactive.
   * If editor is not ready and card is not selected, retries clicking the card once.
   * @param {HTMLElement} [cardElement=null] - Selected element card.
   * @param {number} [timeoutMs=4000] - Timeout in milliseconds.
   * @returns {Promise<boolean>} True if ready, false on timeout.
   */
  async waitForEditorReady(cardElement = null, timeoutMs = 4000) {
    try {
      await waitForElement(
        'textarea[data-f="DT-9450"], textarea[placeholder*="Element Name"], textarea[placeholder*="Multiple names"], div[data-f="SD-e6c2"]',
        typeof document !== 'undefined' ? document : null,
        timeoutMs
      );
      return true;
    } catch {
      // Fallback: If not ready and cardElement exists, try clicking once more if unselected
      if (cardElement && typeof document !== 'undefined') {
        const isSelected = Boolean(
          cardElement.querySelector?.('.css-1510m7j, [data-f="CT-5090"].css-1510m7j')
        );
        if (!isSelected) {
          const clickTarget = this._getCardClickTarget(cardElement);
          simulateClick(clickTarget);
          await sleep(500);
          try {
            await waitForElement(
              'textarea[data-f="DT-9450"], textarea[placeholder*="Element Name"], textarea[placeholder*="Multiple names"], div[data-f="SD-e6c2"]',
              document,
              2000
            );
            return true;
          } catch {
            return false;
          }
        }
      }
      return false;
    }
  }

  /**
   * Checks whether the selected MiriCanvas asset already has both element name/title and keyword chips.
   * @returns {boolean} True if metadata is already filled.
   */
  hasExistingMetadata() {
    if (typeof document === 'undefined') return false;
    const titleInput = document.querySelector(
      'div[data-f="SD-e6c2"] textarea, textarea[data-f="DT-9450"], textarea[placeholder*="Element Name"], textarea[placeholder*="Multiple names"]'
    );
    const hasTitle = Boolean(titleInput?.value && String(titleInput.value).trim().length > 0);
    const kwSection = document.querySelector('div[data-f="SD-e7b2"]');
    const chips = kwSection
      ? kwSection.querySelectorAll('span[data-f="CL-67aa"]')
      : document.querySelectorAll('span[data-f="CL-67aa"]');
    return hasTitle && chips.length > 0;
  }

  /**
   * Helper to locate the trash/delete button inside a section header.
   * Distinguishes the trash button (containing div[data-f="DD-04b4"] or svg[data-f="DD-e725"])
   * from the copy button (which also has data-f="TT-c273").
   * @param {HTMLElement|null} container - Section container element.
   * @param {string} fallbackSelector - Fallback selector if container is not found.
   * @returns {HTMLElement|null}
   */
  _findTrashButton(container, fallbackSelector = '') {
    if (!container && fallbackSelector && typeof document !== 'undefined') {
      container = document.querySelector(fallbackSelector);
    }
    if (!container) return null;

    // 1. Direct match: search for container with DD-04b4 or DD-e725 and find its button
    const trashIcon = container.querySelector?.('div[data-f="DD-04b4"], svg[data-f="DD-e725"]');
    if (trashIcon) {
      let cur = trashIcon;
      while (cur && cur !== container) {
        if (cur.tagName === 'BUTTON' || (typeof cur.matches === 'function' && cur.matches('button'))) {
          return cur;
        }
        cur = cur.parentElement || cur.parent;
      }
    }

    const buttons = Array.from(container.querySelectorAll('button[data-f="TT-c273"], button'));

    // 2. Search by inner elements or SVG path
    for (const btn of buttons) {
      if (btn.querySelector?.('div[data-f="DD-04b4"], svg[data-f="DD-e725"]')) {
        return btn;
      }
      const path = btn.querySelector?.('path')?.getAttribute?.('d') || '';
      if (path.startsWith('M17 6') || path.includes('h5v2')) {
        return btn;
      }
    }

    // 3. Filter out copy buttons (which contain CD-7f75 or ID-430b)
    const nonCopyButtons = buttons.filter(
      (btn) => !btn.querySelector?.('div[data-f="CD-7f75"], svg[data-f="ID-430b"]')
    );

    if (nonCopyButtons.length > 0) {
      // In MiriCanvas DOM, button[0] is Copy (CD-7f75) and button[1] is Trash (DD-04b4)
      return nonCopyButtons[nonCopyButtons.length - 1];
    }

    // If 2 buttons present, button 1 is trash
    if (buttons.length >= 2) {
      return buttons[1];
    }

    return buttons[0] || null;
  }

  /**
   * Clears old metadata fields (title textarea and keyword chips) prior to injection.
   * Uses trash buttons as mandated by platform design.
   * @returns {Promise<boolean>} True if cleared.
   */
  async clearMetadata() {
    if (typeof document === 'undefined') return true;

    await this.clearTitle();
    await this.clearKeywords();

    await sleep(60);
    return true;
  }

  /**
   * Clears the title field using the trash button if present.
   * @returns {Promise<boolean>}
   */
  async clearTitle() {
    if (typeof document === 'undefined') return true;

    const titleSection = document.querySelector('div[data-f="SD-e6c2"]');
    const titleInput = document.querySelector(
      'div[data-f="SD-e6c2"] textarea, textarea[data-f="DT-9450"], textarea[placeholder*="Element Name"], textarea[placeholder*="Multiple names"]'
    );

    const trashBtn = this._findTrashButton(titleSection, 'div[data-f="FA-93a1"], div[data-f="SD-e6c2"]');

    if (trashBtn && !trashBtn.disabled && !trashBtn.hasAttribute?.('disabled')) {
      (this.logger || logger).step('title', 'Clearing pre-existing title via trash button...');

      const innerIcon = trashBtn.querySelector?.('div[data-f="DD-04b4"], svg[data-f="DD-e725"], svg, path');
      if (innerIcon) {
        simulateClick(innerIcon);
        try {
          innerIcon.dispatchEvent?.(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
        } catch {}
      }

      simulateClick(trashBtn);
      try {
        trashBtn.dispatchEvent?.(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
      } catch {}

      await sleep(100);
    }

    if (titleInput && titleInput.value) {
      setNativeValue(titleInput, '');
    }

    return true;
  }

  /**
   * Clears existing keyword chips sequentially using per-chip remove ('x') icons.
   * Eliminates the bulk trash button approach completely for keywords as requested,
   * relying entirely on reactive, verified per-chip removal with active disappearance polling
   * to accommodate container scrolling and React 18 state reconciler unmounting.
   *
   * @returns {Promise<boolean>}
   */
  async clearKeywords() {
    if (typeof document === 'undefined') return true;

    const getExistingChips = () => {
      const kwSection = document.querySelector('div[data-f="SD-e7b2"]');
      if (kwSection) {
        return Array.from(kwSection.querySelectorAll('span[data-f="CL-67aa"]'));
      }
      return Array.from(document.querySelectorAll('span[data-f="CL-67aa"]'));
    };

    let existingChips = getExistingChips();
    if (existingChips.length === 0) {
      return true;
    }

    (this.logger || logger).step(
      'keywords',
      `Clearing ${existingChips.length} pre-existing keywords individually via remove icon...`
    );

    let consecutiveFailures = 0;
    const maxIterations = 60;
    let iteration = 0;

    while (iteration < maxIterations && consecutiveFailures < 4) {
      iteration++;
      const currentChips = getExistingChips();
      if (currentChips.length === 0) {
        break;
      }

      const prevCount = currentChips.length;

      // Handle scrollable chip container:
      // Deleting bottom-up (last chip first, matching human interaction in recording)
      // naturally shrinks scroll height. On failure, alternate to top chip (first chip).
      const targetChip = (consecutiveFailures % 2 === 0)
        ? currentChips[currentChips.length - 1]
        : currentChips[0];

      if (!targetChip) break;

      // Ensure chip is scrolled into view within the scrollable container
      try {
        if (typeof targetChip.scrollIntoView === 'function') {
          targetChip.scrollIntoView({ block: 'nearest', behavior: 'instant' });
        }
      } catch {}

      const removeIcon =
        targetChip.querySelector?.('svg[data-f="CD-213b"], svg:has(path[d*="10.587"]), path[d*="10.587"], svg') ||
        targetChip;

      const innerPath = removeIcon.querySelector?.('path') || (removeIcon.tagName === 'path' ? removeIcon : null);

      if (innerPath) {
        simulateClick(innerPath);
        try {
          innerPath.dispatchEvent?.(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
        } catch {}
      }

      simulateClick(removeIcon);
      try {
        removeIcon.dispatchEvent?.(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
      } catch {}

      // Active polling: wait for chip count to decrease before moving to next chip
      // Gives React 18 state reconciler time to unmount without dropping concurrent clicks
      let chipRemoved = false;
      for (let poll = 0; poll < 8; poll++) {
        await sleep(75);
        const updatedCount = getExistingChips().length;
        if (updatedCount < prevCount) {
          chipRemoved = true;
          consecutiveFailures = 0;
          break;
        }
      }

      if (!chipRemoved) {
        consecutiveFailures++;
        await sleep(100);
      }
    }

    // Final verification
    const remaining = getExistingChips().length;
    if (remaining === 0) {
      (this.logger || logger).step('keywords', 'Verified: All keyword chips successfully cleared.');
    } else {
      (this.logger || logger).warn(`Keyword clearing: ${remaining} chips still remain in DOM after removal attempts.`);
    }

    return true;
  }

  /**
   * Injects sanitized metadata into MiriCanvas sidebar editor.
   * - AI Generated Declaration: checkbox toggle.
   * - Content Tier: Standard (STANDARD) vs Premium (PREMIUM).
   * - Element Name (Title): single-string instant injection clamped <= 100 chars.
   * - Keywords: comma-separated injection clamped <= 25 tags max + Enter key simulation.
   *
   * @param {Object} metadata - Sanitized metadata payload.
   * @param {Object} [options={}] - Options (contentTier, isAiGenerated, licenseType, contentType, clearExisting).
   * @param {HTMLElement} [cardElement=null] - Optional element card reference.
   * @returns {Promise<boolean>} True if injection succeeded.
   */
  async fillMetadata(metadata, options = {}, cardElement = null) {
    if (typeof document === 'undefined' || !metadata) return false;

    // Check if editor is mounted; if not, wait for it
    const hasEditor = document.querySelector(
      'div[data-f="SD-e6c2"], textarea[data-f="DT-9450"], textarea[placeholder*="Element Name"], textarea[placeholder*="Multiple names"]'
    );
    if (!hasEditor) {
      await this.waitForEditorReady(cardElement, 3000);
    }

    // 1. AI Generated Content Checkbox Toggle
    try {
      const aiContainer = document.querySelector('div[data-f="AD-8705"]') ||
        Array.from(document.querySelectorAll('div, label')).find(
          (el) => el.textContent && el.textContent.includes('AI image generator')
        );

      if (aiContainer) {
        scrollIntoViewSmooth(aiContainer, { block: 'nearest' });
        const checkboxSpan = aiContainer.querySelector(
          'span[data-f="CC-bb45"][role="checkbox"], span[role="checkbox"]'
        );
        const checkboxInput = aiContainer.querySelector('input[type="checkbox"]');

        const isCurrentlyChecked = checkboxSpan
          ? checkboxSpan.getAttribute('aria-checked') === 'true'
          : Boolean(checkboxInput?.checked);

        const shouldBeChecked = Boolean(options.isAiGenerated);
        if (isCurrentlyChecked !== shouldBeChecked) {
          (this.logger || logger).step(
            'AI declaration',
            `Setting AI declaration to ${shouldBeChecked ? 'checked' : 'unchecked'}...`
          );
          simulateClick(checkboxSpan || checkboxInput);
          await sleep(120);
        }
      }
    } catch (err) {
      (this.logger || logger).warn('Failed to set AI generated checkbox:', err);
    }

    // 2. Content Tier (Pricing) Radio Selection
    try {
      const wantPremium = options.contentTier === 'PREMIUM' ||
        options.licenseType === 'paid' ||
        options.isPremium === true;
      const targetTier = wantPremium ? 'PREMIUM' : 'STANDARD';

      const tierRadio =
        document.querySelector(`input[name="contentTier"][value="${targetTier}"]`) ||
        Array.from(document.querySelectorAll('label')).find(
          (l) => l.textContent && l.textContent.toLowerCase().includes(wantPremium ? 'premium' : 'standard')
        )?.querySelector('input');

      if (tierRadio) {
        scrollIntoViewSmooth(tierRadio.closest?.('label') || tierRadio, { block: 'nearest' });
        if (!tierRadio.checked) {
          (this.logger || logger).step('Content Tier', `Setting Content Tier to ${targetTier}...`);
          simulateClick(tierRadio);
          await sleep(100);
        }
      }
    } catch (err) {
      (this.logger || logger).warn('Failed to set Content Tier:', err);
    }

    // 3. Content Type Radio Selection (Optional)
    if (options.contentType) {
      try {
        const typeRadio = document.querySelector(
          `input[name="contentType"][value="${options.contentType}"]`
        );
        if (typeRadio && !typeRadio.checked) {
          simulateClick(typeRadio);
          await sleep(100);
        }
      } catch (err) {
        (this.logger || logger).warn('Failed to set content type:', err);
      }
    }

    // 4. Element Name (Title): Clamped to <= 100 characters
    if (options.clearExisting !== false) {
      await this.clearTitle();
    }
    if (metadata.title) {
      const nameTextarea = document.querySelector(
        'aside[data-f="CA-afa1"] div[data-f="SD-e6c2"] textarea, div[data-f="SD-e6c2"] textarea, textarea[data-f="DT-9450"], textarea[placeholder*="Element Name"], textarea[placeholder*="Multiple names"]'
      );
      if (nameTextarea) {
        scrollIntoViewSmooth(nameTextarea, { block: 'nearest' });
        const clampedTitle = String(metadata.title).trim().slice(0, 100);
        (this.logger || logger).step('title', `Injecting Title (${clampedTitle.length} chars): "${clampedTitle.slice(0, 40)}..."`);
        setNativeValue(nameTextarea, clampedTitle);
        await sleep(100);
      }
    }

    // 5. Keywords: Clamped to <= 25 tags max, injected as comma-delimited batch and committed via Enter
    if (options.clearExisting !== false) {
      await this.clearKeywords();
    }
    if (metadata.keywords && metadata.keywords.length > 0) {
      // Strictly scope to right sidebar / keyword section (SD-e7b2 / IF-96d1 / II-b5a4)
      // and NEVER match input.panda-eNrFAg which collides with navbar pagination input[data-f="PD-1736"][type="number"]
      const kwSection = document.querySelector('aside[data-f="CA-afa1"] div[data-f="SD-e7b2"], div[data-f="SD-e7b2"]');
      const kwInput =
        kwSection?.querySelector(
          'input[data-f="II-b5a4"], form[data-f="IF-96d1"] input, input:not([type="number"]):not([type="checkbox"]):not([type="radio"])'
        ) ||
        document.querySelector(
          'aside[data-f="CA-afa1"] input[data-f="II-b5a4"], form[data-f="IF-96d1"] input[data-f="II-b5a4"], input[data-f="II-b5a4"]:not([type="number"]), input[placeholder*="Separate multiple keywords"]'
        );
      if (kwInput) {
        scrollIntoViewSmooth(kwInput, { block: 'nearest' });
        const rawKeywords = Array.isArray(metadata.keywords)
          ? metadata.keywords
          : String(metadata.keywords).split(',');

        const cleanTags = rawKeywords
          .map((k) => (typeof k === 'string' ? k.trim() : ''))
          .filter((k) => k.length > 0)
          .slice(0, 25);

        (this.logger || logger).step('keywords', `Injecting ${cleanTags.length} keywords as comma-delimited batch...`);

        if (typeof kwInput.focus === 'function') {
          kwInput.focus();
        }

        const tagBatchString = cleanTags.join(', ');

        // Safely set native value WITHOUT triggering premature blur
        const prototype = (typeof HTMLInputElement !== 'undefined' && kwInput instanceof HTMLInputElement)
          ? HTMLInputElement.prototype
          : Object.getPrototypeOf(kwInput);
        const descriptor = prototype ? Object.getOwnPropertyDescriptor(prototype, 'value') : null;
        if (descriptor?.set) {
          descriptor.set.call(kwInput, tagBatchString);
        } else {
          kwInput.value = tagBatchString;
        }

        // Dispatch input event mimicking paste
        try {
          const inputEvt = typeof InputEvent !== 'undefined'
            ? new InputEvent('input', { bubbles: true, cancelable: true, inputType: 'insertFromPaste', data: tagBatchString })
            : new Event('input', { bubbles: true });
          kwInput.dispatchEvent(inputEvt);
        } catch {
          kwInput.dispatchEvent(new Event('input', { bubbles: true }));
        }

        // Helper to dispatch keyboard events safely without mutating read-only Event getters
        const dispatchKeyEvent = (type, key, code, keyCode) => {
          let evt;
          const options = { bubbles: true, cancelable: true, key, code, keyCode, which: keyCode };
          try {
            if (typeof KeyboardEvent !== 'undefined') {
              evt = new KeyboardEvent(type, options);
            }
          } catch {}

          if (!evt && typeof Event !== 'undefined') {
            try {
              evt = new Event(type, { bubbles: true, cancelable: true });
            } catch {}
          }

          if (evt) {
            try { evt.keyCode = keyCode; } catch {}
            try { evt.which = keyCode; } catch {}
            try { evt.key = key; } catch {}
            try { evt.code = code; } catch {}
            kwInput.dispatchEvent(evt);
          }
        };

        const kwForm =
          (typeof kwInput.closest === 'function' ? kwInput.closest('form[data-f="IF-96d1"], form') : null) ||
          kwSection?.querySelector?.('form[data-f="IF-96d1"], form') ||
          document.querySelector('aside[data-f="CA-afa1"] form[data-f="IF-96d1"], form[data-f="IF-96d1"]');

        const dispatchFormSubmit = () => {
          if (!kwForm) return;
          try {
            kwForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
          } catch {}
        };

        // Dispatch Enter key sequence (keydown -> submit -> change -> keyup)
        dispatchKeyEvent('keydown', 'Enter', 'Enter', 13);
        dispatchFormSubmit();
        kwInput.dispatchEvent(new Event('change', { bubbles: true }));
        dispatchKeyEvent('keyup', 'Enter', 'Enter', 13);

        const getChipCount = () =>
          document.querySelectorAll('div[data-f="SD-e7b2"] span[data-f="CL-67aa"], span[data-f="CL-67aa"]').length;

        // Polling wait for chips to appear (up to 1200ms)
        let chipsCreated = false;
        for (let attempt = 0; attempt < 8; attempt++) {
          await sleep(150);
          if (getChipCount() > 0) {
            chipsCreated = true;
            break;
          }
        }

        // Fallback 1: If chips not formed or input still contains text, simulate Comma key then Enter
        if (!chipsCreated || kwInput.value) {
          dispatchKeyEvent('keydown', ',', 'Comma', 188);
          kwInput.dispatchEvent(new Event('change', { bubbles: true }));
          dispatchKeyEvent('keyup', ',', 'Comma', 188);

          dispatchKeyEvent('keydown', 'Enter', 'Enter', 13);
          dispatchFormSubmit();
          kwInput.dispatchEvent(new Event('change', { bubbles: true }));
          dispatchKeyEvent('keyup', 'Enter', 'Enter', 13);

          await sleep(200);
          if (getChipCount() > 0) {
            chipsCreated = true;
          }
        }

        // Fallback 2: If chips still 0, inject tags sequentially with comma and enter
        if (getChipCount() === 0) {
          (this.logger || logger).step('keywords', 'Batch commit fallback: entering tags sequentially...');
          for (const tag of cleanTags) {
            if (descriptor?.set) {
              descriptor.set.call(kwInput, tag + ',');
            } else {
              kwInput.value = tag + ',';
            }
            kwInput.dispatchEvent(new Event('input', { bubbles: true }));
            dispatchKeyEvent('keydown', ',', 'Comma', 188);
            dispatchKeyEvent('keydown', 'Enter', 'Enter', 13);
            dispatchFormSubmit();
            kwInput.dispatchEvent(new Event('change', { bubbles: true }));
            dispatchKeyEvent('keyup', 'Enter', 'Enter', 13);
            dispatchKeyEvent('keyup', ',', 'Comma', 188);
            await sleep(40);
          }
        }

        // Additional Verification: Check and log chips active in DOM
        const finalChips = getChipCount();
        if (finalChips > 0) {
          (this.logger || logger).step('keywords', `Verified: ${finalChips} keyword chips active in editor.`);
        } else {
          (this.logger || logger).warn(`Keyword verification: 0 chips detected after batch injection.`);
        }

        // Clean up leftover uncommitted text in input if any
        if (kwInput.value) {
          if (descriptor?.set) {
            descriptor.set.call(kwInput, '');
          } else {
            kwInput.value = '';
          }
          kwInput.dispatchEvent(new Event('input', { bubbles: true }));
        }

        if (typeof kwInput.blur === 'function') {
          kwInput.blur();
        }
        await sleep(60);
      }
    }

    return true;
  }

  /**
   * Bulk Save Strategy:
   * 1. Checks navbar Select All checkbox (CI-66e5).
   * 2. Clicks Save Metadata button (SG-8f01).
   * 3. Waits until Save Metadata button becomes disabled or toast notification appears.
   * 4. Unchecks navbar Select All checkbox to restore clean state.
   *
   * @returns {Promise<boolean>} True if bulk save executed successfully.
   */
  async bulkSave(options = {}) {
    if (options?.signal?.aborted) return false;
    if (typeof document === 'undefined') return false;

    (this.logger || logger).banner('MiriCanvas: Initiating bulk save...');

    // 1. Check top navbar "Select all" checkbox
    const selectAllCheckbox = document.querySelector(
      'nav[data-f="CT-a2b2"] input[data-f="CI-66e5"], nav input[type="checkbox"][data-f="CI-66e5"], nav div.panda-cVAOOe input[type="checkbox"], nav input[type="checkbox"]'
    );

    if (selectAllCheckbox && !selectAllCheckbox.checked) {
      (this.logger || logger).step('bulkSave', 'Checking navbar Select All checkbox...');
      simulateClick(selectAllCheckbox);
      await sleep(250);
    }

    // 2. Click "Save Metadata" button
    const saveBtn =
      document.querySelector('button[data-f="SG-8f01"]') ||
      Array.from(document.querySelectorAll('button')).find((b) =>
        b.querySelector('svg path[d^="M7 19v-6h10v6"], svg path[d*="19v-6"]')
      ) ||
      Array.from(document.querySelectorAll('button')).find(
        (b) => b.textContent && (b.textContent.includes('Save') || b.textContent.includes('저장'))
      ) ||
      document.querySelector('button.panda-YJgQP');

    if (!saveBtn) {
      (this.logger || logger).warn('Save Metadata button not found');
      return false;
    }

    (this.logger || logger).step('bulkSave', 'Clicking Save Metadata button...');
    simulateClick(saveBtn);

    // 3. Wait until button becomes disabled or toast notification appears (max 8000ms)
    const startTime = Date.now();
    let saveConfirmed = false;
    while (Date.now() - startTime < 8000) {
      await sleep(200);
      const isBtnDisabled = Boolean(
        saveBtn.disabled ||
        saveBtn.hasAttribute?.('disabled') ||
        saveBtn.getAttribute?.('aria-disabled') === 'true'
      );
      const toast = document.querySelector(
        'section[data-f="SL-2fb0"], div[role="alert"], section.panda-HgOzd'
      );
      if (isBtnDisabled || toast) {
        saveConfirmed = true;
        (this.logger || logger).step('bulkSave', 'Save confirmed via button disabled state or toast notification');
        break;
      }
    }

    if (!saveConfirmed) {
      (this.logger || logger).warn('Save confirmation timeout reached (8000ms), continuing buffer wait...');
    }

    // Allow 2000ms buffer for background synchronization / network persistence
    await sleep(2000);

    // 4. Re-query fresh navbar Select All checkbox to restore clean unselected state
    const currentSelectAllCheckbox = document.querySelector(
      'nav[data-f="CT-a2b2"] input[data-f="CI-66e5"], nav input[type="checkbox"][data-f="CI-66e5"], nav div.panda-cVAOOe input[type="checkbox"], nav input[type="checkbox"]'
    );
    if (currentSelectAllCheckbox && currentSelectAllCheckbox.checked) {
      (this.logger || logger).step('bulkSave', 'Unchecking navbar Select All checkbox...');
      simulateClick(currentSelectAllCheckbox);
      await sleep(200);
    }

    (this.logger || logger).success('MiriCanvas bulk save completed');
    return true;
  }

  /**
   * Per-card Save Metadata strategy:
   * Clicks the right sidebar "Save Metadata" button (button[data-f="SG-8f01"]) directly
   * for the currently selected asset card without toggling the navbar Select All checkbox.
   * Waits for either button disabled state or toast confirmation (section[data-f="SL-2fb0"] / div[data-f="DL-9374"]).
   *
   * @param {Object} [options={}] - Options including AbortSignal.
   * @param {HTMLElement} [_cardElement=null] - Currently selected card element.
   * @returns {Promise<boolean>} True if saved.
   */
  async saveDraft(options = {}, _cardElement = null) {
    if (options?.signal?.aborted) return false;
    if (typeof document === 'undefined') return false;

    await this.dismissUnsavedModal();

    const saveBtn =
      document.querySelector('aside[data-f="CA-afa1"] button[data-f="SG-8f01"], button[data-f="SG-8f01"]') ||
      Array.from(document.querySelectorAll('aside[data-f="CA-afa1"] button, button')).find((b) =>
        b.querySelector('svg path[d^="M7 19v-6h10v6"], svg path[d*="19v-6"]')
      ) ||
      Array.from(document.querySelectorAll('aside[data-f="CA-afa1"] button, button')).find(
        (b) => b.textContent && (b.textContent.includes('Save Metadata') || b.textContent.includes('Save') || b.textContent.includes('저장'))
      );

    if (!saveBtn) {
      (this.logger || logger).warn('MiriCanvasAdapter: Save Metadata button (SG-8f01) not found');
      return false;
    }

    const checkBtnDisabled = () => Boolean(
      saveBtn.disabled ||
      saveBtn.hasAttribute?.('disabled') ||
      saveBtn.getAttribute?.('aria-disabled') === 'true'
    );

    // Allow up to 600ms for MiriCanvas's input debounce to enable SG-8f01 after metadata injection
    if (checkBtnDisabled()) {
      for (let waitEnable = 0; waitEnable < 4; waitEnable++) {
        if (options?.signal?.aborted) return false;
        await sleep(150, options?.signal);
        if (!checkBtnDisabled()) break;
      }
    }

    if (checkBtnDisabled()) {
      (this.logger || logger).step('saveDraft', 'Save Metadata button is already disabled (no unsaved changes).');
      return true;
    }

    (this.logger || logger).step('saveDraft', 'Clicking Save Metadata button (SG-8f01) for active card...');
    simulateClick(saveBtn);

    const startTime = Date.now();
    let saveConfirmed = false;
    while (Date.now() - startTime < 6000) {
      if (options?.signal?.aborted) return false;
      await sleep(150, options?.signal);

      const isBtnDisabled = checkBtnDisabled();
      const toast = document.querySelector(
        'section[data-f="SL-2fb0"] div[data-f="DL-9374"], section[data-f="SL-2fb0"] [data-f="TP-0a2e"], section[data-f="SL-2fb0"], div[role="alert"]'
      );
      if (isBtnDisabled || toast) {
        // In real browser DOM, toast appears after POST (~600ms) while SG-8f01 disables after follow-up GET (~1500ms)
        if (!isBtnDisabled && typeof Element !== 'undefined' && saveBtn instanceof Element) {
          for (let waitDisable = 0; waitDisable < 6; waitDisable++) {
            if (options?.signal?.aborted) break;
            await sleep(150, options?.signal);
            if (checkBtnDisabled()) break;
          }
        }
        saveConfirmed = true;
        (this.logger || logger).step('saveDraft', 'Per-card metadata save confirmed via toast or button disabled state.');
        break;
      }
    }

    if (!saveConfirmed) {
      (this.logger || logger).warn('MiriCanvas per-card save confirmation timed out after 6000ms.');
    }

    await sleep(250, options?.signal);
    return true;
  }

  /**
   * Submits selected elements for moderation review.
   * @returns {Promise<boolean>} True if submitted.
   */
  async submitForReview() {
    if (typeof document === 'undefined') return false;

    const submitBtn =
      Array.from(document.querySelectorAll('button')).find(
        (b) => b.textContent && (b.textContent.trim() === 'Submit' || b.textContent.includes('Submit'))
      ) || document.querySelector('button.panda-YJgQP');

    if (submitBtn && !submitBtn.disabled) {
      (this.logger || logger).step('submit', 'Clicking Submit button...');
      simulateClick(submitBtn);
      return true;
    }
    return false;
  }
}
