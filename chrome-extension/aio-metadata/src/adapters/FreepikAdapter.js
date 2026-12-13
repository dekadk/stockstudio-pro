/**
 * FreepikAdapter — Platform Adapter for Freepik Contributor
 *
 * Implements BaseAdapter interface for Freepik (contributor.freepik.com / contributor.magnific.com).
 * - URL matching for contributor.freepik.com and contributor.magnific.com.
 * - Card selection and thumbnail extraction from div.catalog__item.
 * - Title single-string instant injection (min 5 words, max 100 characters).
 * - Keyword clearing (trash icon / remove buttons) and comma-separated chip injection + Enter key simulation.
 * - AI declaration toggle switch, base model selection (from 47 official models), and prompt injection.
 * - Category is 100% omitted (automatically categorized by Freepik).
 * - MANDATORY PER-ITEM PERSISTENCE: Triggers button[data-cy="savePreitems"] (icon--save)
 *   and awaits save completion and button disabled state.
 */

import { BaseAdapter } from './BaseAdapter.js';
import { logger } from '../services/LoggerService.js';
import {
  setNativeValue,
  waitForElement,
  waitForElementToDisappear,
  simulateClick,
  simulateEnterKey,
  extractThumbnailUrl,
  scrollIntoViewSmooth,
  sleep
} from './utils/dom_helpers.js';

export class FreepikAdapter extends BaseAdapter {
  constructor() {
    super('freepik', 'Freepik');
  }

  /**
   * Matches Freepik contributor URLs.
   * @param {string} url - Target URL to evaluate.
   * @returns {boolean} True if matching, false otherwise.
   */
  isMatch(url) {
    if (typeof url !== 'string') return false;
    return url.includes('contributor.freepik.com') || url.includes('contributor.magnific.com');
  }

  /**
   * Scans and retrieves all real catalog item cards in the grid (excluding fake placeholders).
   * @returns {HTMLElement[]} Array of catalog item card elements.
   */
  getAssetCards() {
    if (typeof document === 'undefined') return [];
    return Array.from(document.querySelectorAll('article[data-cy="uploadCard"], article.upload-card, div.catalog__item, div.row.mg-none > div.catalog__item')).filter(
      (el) => !el.classList?.contains('catalog__item--fake') && !(el.getAttribute?.('class') || '').includes('catalog__item--fake')
    );
  }

  /**
   * Extracts the thumbnail image URL from an asset card.
   * Targets artwork thumbnail preview and strictly avoids AI badge icons (aiGenerated.svg).
   *
   * @param {HTMLElement} cardElement - Asset card element.
   * @returns {string|null} Image URL or null.
   */
  getThumbnailUrl(cardElement) {
    if (!cardElement) return null;
    const img = cardElement.querySelector?.(
      '.upload-card__thumbnail img, .thumbnail img[data-cy*="preitemImg"], div.thumbnail img, .thumbnail img, img[data-cy*="preitemImg"]'
    ) || cardElement.querySelector?.('img:not([src*="aiGenerated"]):not([src*=".svg"])')
      || cardElement.querySelector?.('img');
    return extractThumbnailUrl(img || cardElement);
  }

  /**
   * Extracts the original asset filename from Freepik's upload card, sidebar header,
   * or pre-populated untagged title input.
   * @param {HTMLElement|null} [cardElement=null] - Asset card element.
   * @returns {string} Raw filename or empty string.
   */
  getAssetFilename(cardElement = null) {
    if (cardElement) {
      const cardFn = cardElement.querySelector?.(
        '[data-cy*="filename"], [data-cy*="fileName"], .upload-card__filename, .upload-card__name, .catalog__item-name, [class*="filename"]'
      );
      const cleanedCard = this._cleanFilenameCandidate(
        cardFn?.getAttribute?.('title') || cardFn?.textContent
      );
      if (cleanedCard) return cleanedCard;

      const img = cardElement.querySelector?.(
        '.upload-card__thumbnail img, .thumbnail img[data-cy*="preitemImg"], div.thumbnail img, img:not([src*="aiGenerated"])'
      );
      const cleanedImg = this._cleanFilenameCandidate(
        img?.getAttribute?.('alt') || img?.getAttribute?.('title')
      );
      if (cleanedImg) return cleanedImg;

      const base = super.getAssetFilename(cardElement);
      if (base) return base;
    }

    if (typeof document !== 'undefined') {
      const sidebarFn = document.querySelector(
        'aside[data-cy="uploadsSidebar"] [data-cy*="filename"], aside[data-cy="uploadsSidebar"] [data-cy*="fileName"], aside.uploads-sidebar [class*="filename"], aside.catalog__sidebar [class*="filename"]'
      );
      const cleanedSidebar = this._cleanFilenameCandidate(
        sidebarFn?.getAttribute?.('title') || sidebarFn?.textContent
      );
      if (cleanedSidebar) return cleanedSidebar;

      const chips = document.querySelectorAll(
        'span[data-cy="commonTag"], div[data-cy="commonTag"], div.inputTag__item, .inputTag__item'
      );
      if (chips.length === 0) {
        const titleEl = document.querySelector(
          'input[data-cy="editTitle"], #filesManagerTitleInput, textarea[data-cy="editTitle"], div.inputTitle textarea'
        );
        const cleanedTitle = this._cleanFilenameCandidate(titleEl?.value);
        if (cleanedTitle) return cleanedTitle;
      }
    }

    return '';
  }

  /**
   * Selects an asset card in the catalog grid to open its sidebar editor.
   * Targets the thumbnail preview image to trigger Vue item selection.
   * Defensively guards against double-clicking an already selected card.
   *
   * @param {HTMLElement} cardElement - Card element to select.
   */
  selectCard(cardElement) {
    if (!cardElement) return;
    logger.step('Freepik: Selecting asset card');

    scrollIntoViewSmooth(cardElement, { block: 'center' });

    // Check if card is already selected; if so, do not re-click to avoid toggling off
    const isAlreadySelected = this._isCardSelected(cardElement);

    if (isAlreadySelected) {
      logger.info('Freepik: Asset card is already selected');
      return;
    }

    // Click innermost thumbnail image or container; bubbling handles card selection in Vue
    const clickTarget = cardElement.querySelector?.(
      '.upload-card__thumbnail img, .thumbnail img[data-cy*="preitemImg"], div.thumbnail img, .thumbnail img, div.thumbnail, .content'
    ) || cardElement;

    simulateClick(clickTarget);
  }

  /**
   * Whether a card is in selected state (new Magnific: aria-pressed; legacy: .selected class).
   * @param {HTMLElement} el - Card element.
   * @returns {boolean} True if selected.
   */
  _isCardSelected(el) {
    if (!el) return false;
    const cls = el.getAttribute?.('class') || '';
    return el.getAttribute?.('aria-pressed') === 'true' ||
      /(^|[\s_-])(selected|active)(\s|$)/.test(cls) ||
      Boolean(el.querySelector?.('input[type="checkbox"]:checked'));
  }

  /**
   * Waits for the catalog sidebar editor form to become interactive for the selected asset.
   * Verifies that the sidebar is visible, textarea is present, card is selected, and not "Select 0".
   *
   * @param {HTMLElement} [cardElement=null] - Selected asset card.
   * @param {number} [timeoutMs=4000] - Timeout in milliseconds.
   * @returns {Promise<boolean>} True if ready, false on timeout.
   */
  async waitForEditorReady(cardElement = null, timeoutMs = 4000) {
    if (typeof document === 'undefined') return true;
    const startTime = Date.now();

    while (Date.now() - startTime < timeoutMs) {
      const sidebar = document.querySelector('aside[data-cy="uploadsSidebar"], aside.uploads-sidebar, aside.catalog__sidebar');
      const textarea = document.querySelector(
        'input[data-cy="editTitle"], #filesManagerTitleInput, textarea[data-cy="editTitle"], div.inputTitle textarea, aside.uploads-sidebar textarea, aside.catalog__sidebar textarea'
      );

      const isCardSelected = cardElement ? this._isCardSelected(cardElement) : true;

      const sidebarText = sidebar?.textContent || '';
      const isZeroSelected = /select\s+0\s*\//i.test(sidebarText) ||
        /^\s*Requirements\s*$/.test(document.querySelector('[data-cy="selectionCount"]')?.textContent || '') ||
        Boolean(document.querySelector('[data-cy="panelRequirements"]'));

      // Guard against accidental multi-selection when switching between cards on new Magnific UI
      if (cardElement && isCardSelected) {
        const selectedCards = document.querySelectorAll('article[data-cy="uploadCard"][aria-pressed="true"], article.upload-card--selected');
        if (selectedCards.length > 1) {
          const clearBtn = document.querySelector('button[data-cy="clearSelection"]');
          if (clearBtn) {
            simulateClick(clearBtn);
            await sleep(200);
            this.selectCard(cardElement);
            await sleep(200);
            continue;
          }
        }
      }

      // Ready when sidebar & textarea exist, card is selected, and not "Select 0"
      if (sidebar && textarea && isCardSelected && !isZeroSelected) {
        await sleep(250);
        return true;
      }

      // If card was not selected and time is passing (>1s), try fallback click on card/checkbox indicator
      if (cardElement && !isCardSelected && Date.now() - startTime > 1000) {
        const fallbackTarget = cardElement.querySelector?.(
          'span.checkbox__indicator, label.checkbox, .upload-card__thumbnail img, .thumbnail img'
        ) || cardElement;
        if (fallbackTarget) {
          simulateClick(fallbackTarget);
          await sleep(250);
        }
      }

      await sleep(150);
    }

    // Fallback check after timeout
    const readyFallback = Boolean(document.querySelector('aside[data-cy="uploadsSidebar"] input[data-cy="editTitle"], aside.catalog__sidebar, div.inputTitle textarea'));
    if (!readyFallback) {
      logger.warn('Freepik: waitForEditorReady timed out', {
        hasSidebar: Boolean(document.querySelector('aside[data-cy="uploadsSidebar"], aside.catalog__sidebar')),
        hasTitleInput: Boolean(document.querySelector('input[data-cy="editTitle"], textarea[data-cy="editTitle"]')),
        isCardSelected: cardElement ? this._isCardSelected(cardElement) : null,
        hasRequirements: Boolean(document.querySelector('[data-cy="panelRequirements"]'))
      });
    }
    return readyFallback;
  }

  /**
   * Checks whether the selected Freepik/Magnific asset already has both title and keyword chips populated.
   * @returns {boolean} True if metadata is already filled.
   */
  hasExistingMetadata() {
    if (typeof document === 'undefined') return false;
    const titleEl = document.querySelector(
      'input[data-cy="editTitle"], #filesManagerTitleInput, textarea[data-cy="editTitle"], div.inputTitle textarea, textarea[placeholder*="title"], textarea[placeholder*="Enter the title"], input[placeholder*="Enter the title"]'
    );
    const hasTitle = Boolean(titleEl?.value && String(titleEl.value).trim().length > 0);
    const chips = document.querySelectorAll(
      'span[data-cy="commonTag"], div[data-cy="commonTag"], div.inputTag__item, .inputTag__item'
    );
    return hasTitle && chips.length > 0;
  }

  /**
   * Dismisses any unexpected "Create a draft" modal dialog that might have been opened.
   */
  dismissDraftModal() {
    if (typeof document === 'undefined') return;
    const modal = document.querySelector('div.modal, div.modal--dialog, div[data-cy="draftModal"]');
    if (modal) {
      const closeBtn = modal.querySelector(
        'button.modal__close, button[data-cy="closeModal"], button.modal__close--top-right, button:has(i.icon--cross), button.nostyle'
      ) || Array.from(modal.querySelectorAll('button')).find((b) => Boolean(b.querySelector?.('i.icon--cross')));
      if (closeBtn) {
        logger.info('Freepik: Dismissing unexpected draft modal');
        simulateClick(closeBtn);
      }
    }
  }

  /**
   * Pre-automation preparation hook executed once immediately after starting automation
   * and before beginning the sequential card processing loop.
   * Checks if the header select-all checkbox (<input data-v-f08075b8="" type="checkbox">)
   * is currently active (e.g. batch-selected state "Select 2/2").
   * If active, clicks it to deselect all assets before processing the first card.
   * If already inactive (e.g. "Select 0/2"), skips cleanly.
   *
   * @returns {Promise<boolean>} True if check completed.
   */
  async prepareAutomation() {
    if (typeof document === 'undefined') return true;

    try {
      const selectAllInput = document.querySelector(
        'span.uploads-filterbar__select-all input[type="checkbox"], div[data-cy="filterSelect"] input[type="checkbox"], input[data-v-f08075b8][type="checkbox"], div.checkbox-dropdown input[type="checkbox"]'
      );
      const dropdownContent = document.querySelector(
        'div[data-cy="filterSelect"] .checkbox-dropdown__content, .checkbox-dropdown__content'
      );
      const isFullOrPartial = Boolean(
        dropdownContent && (
          dropdownContent.classList.contains('full') ||
          dropdownContent.classList.contains('partial') ||
          (dropdownContent.getAttribute('class') || '').includes('full') ||
          (dropdownContent.getAttribute('class') || '').includes('partial')
        )
      );
      const isCatalogActive = Boolean(document.querySelector('.catalog__actions.active'));
      const isInputChecked = Boolean(
        selectAllInput && (
          typeof selectAllInput.checked === 'boolean'
            ? selectAllInput.checked
            : (selectAllInput.getAttribute?.('checked') === 'true' || selectAllInput.getAttribute?.('checked') === true)
        )
      );

      const newSelectAll = document.querySelector('span.uploads-filterbar__select-all');
      const isNewActive = Boolean(newSelectAll && newSelectAll.getAttribute('aria-checked') && newSelectAll.getAttribute('aria-checked') !== 'false');
      const hasCardSelected = this.getAssetCards().some((el) => this._isCardSelected(el));
      const isSelectAllActive = Boolean(isFullOrPartial || isCatalogActive || isInputChecked || isNewActive || hasCardSelected);

      const clearBtn = document.querySelector('button[data-cy="clearSelection"]');
      if (clearBtn && (isNewActive || hasCardSelected)) {
        logger.info('Freepik: Clearing existing selection via Clear button');
        simulateClick(clearBtn);
        await sleep(500);
      } else if (isSelectAllActive) {
        logger.info('Freepik: Header select-all checkbox is active, clicking to deselect all assets');
        const clickTarget = selectAllInput?.closest?.('label') ||
          document.querySelector('span.uploads-filterbar__select-all label, div[data-cy="filterSelect"] label, label[data-v-f08075b8]') ||
          selectAllInput;

        if (clickTarget) {
          simulateClick(clickTarget);
          if (selectAllInput) selectAllInput.checked = false;
          await sleep(500);
        }
      } else {
        logger.info('Freepik: Header select-all checkbox is already inactive, proceeding directly');
      }
    } catch (err) {
      logger.warn('Freepik: Pre-automation select-all check warning:', err.message);
    }

    return true;
  }

  /**
   * Clears old metadata fields (title, keywords) prior to new injection.
   * Strictly avoids clicking template draft buttons.
   * Only clears keywords if keyword chips exist and deleteTags button is active.
   *
   * @returns {Promise<boolean>} True if cleared.
   */
  async clearMetadata() {
    if (typeof document === 'undefined') return true;
    logger.step('Freepik: Checking and clearing existing title and keywords');

    // 0. Dismiss any unexpected draft modal first
    this.dismissDraftModal();

    // 1. Clear title: check if title delete button exists and is active
    const titleInput = document.querySelector(
      'input[data-cy="editTitle"], #filesManagerTitleInput, textarea[data-cy="editTitle"], div.inputTitle textarea, textarea[placeholder*="title"], textarea[placeholder*="Enter the title"], input[placeholder*="Enter the title"]'
    );
    const hasTitle = Boolean(titleInput && titleInput.value && titleInput.value.trim().length > 0);

    const titleTrash = document.querySelector(
      'button[data-cy="deleteTitle"], div.inputTitle button:has(i.icon--trash)'
    ) || Array.from(document.querySelectorAll('div.inputTitle button')).find((b) => {
      const cls = b.getAttribute?.('class') || b.className || '';
      if (cls.includes('disabled') || b.disabled || b.hasAttribute?.('disabled')) return false;
      return cls.includes('icon--trash') || Boolean(b.querySelector?.('i.icon--trash, .icon--trash'));
    });

    const isTitleTrashDisabled = titleTrash ? Boolean(
      titleTrash.disabled ||
      titleTrash.hasAttribute?.('disabled') ||
      titleTrash.classList?.contains('disabled') ||
      (titleTrash.getAttribute?.('class') || '').includes('disabled')
    ) : true;

    if (titleTrash && !isTitleTrashDisabled && hasTitle) {
      logger.info('Freepik: Clicking title trash button');
      simulateClick(titleTrash);
      await sleep(150);
    }
    if (titleInput && titleInput.value) {
      logger.info('Freepik: Clearing title field via native value');
      setNativeValue(titleInput, '', { dispatchFocusEvents: true });
      await sleep(100);
    }

    // 2. Clear keywords:
    // Check if chips are present in the DOM
    const chips = Array.from(document.querySelectorAll(
      'span[data-cy="commonTag"], div[data-cy="commonTag"], div.inputTag__item, .inputTag__item'
    ));

    const kwTrash = document.querySelector(
      'button[data-cy="deleteTags"], div.inputTag button:has(i.icon--trash)'
    ) || Array.from(document.querySelectorAll('div.inputTag button')).find((b) => {
      const cls = b.getAttribute?.('class') || b.className || '';
      if (cls.includes('disabled') || b.disabled || b.hasAttribute?.('disabled')) return false;
      return cls.includes('icon--trash') || Boolean(b.querySelector?.('i.icon--trash, .icon--trash'));
    });

    const isKwTrashDisabled = kwTrash ? Boolean(
      kwTrash.disabled ||
      kwTrash.hasAttribute?.('disabled') ||
      kwTrash.classList?.contains('disabled') ||
      (kwTrash.getAttribute?.('class') || '').includes('disabled')
    ) : true;

    if (chips.length > 0) {
      if (kwTrash && !isKwTrashDisabled) {
        logger.info(`Freepik: Clicking keyword trash button (${chips.length} chips present)`);
        simulateClick(kwTrash);
        await sleep(200);
      } else {
        // Fallback: Remove remaining individual tag chips if trash button is disabled or absent
        const removeButtons = Array.from(document.querySelectorAll(
          'button[data-cy="deleteTag"], button.uploads-sidebar__tag-remove, button.inputTag__remove'
        ));
        if (removeButtons.length > 0) {
          logger.info(`Freepik: Removing ${removeButtons.length} individual tag chips`);
          for (const btn of removeButtons) {
            simulateClick(btn);
          }
          await sleep(150);
        }
      }
    } else {
      logger.info('Freepik: No existing keyword chips found, skipping keyword clear');
    }

    // Clear any leftover raw text in the keyword input field
    const rawTagInput = document.querySelector(
      'input[data-cy="editTags"], #filesManagerTagsInput, #inputTag, div.inputTag input'
    );
    if (rawTagInput && rawTagInput.value) {
      setNativeValue(rawTagInput, '');
    }

    return true;
  }

  /**
   * Clears keyword chips. Alias for clearMetadata.
   * @returns {Promise<boolean>} True if cleared.
   */
  async clearKeywords() {
    return this.clearMetadata();
  }

  /**
   * Injects sanitized metadata into Freepik sidebar editor.
   * - Category: 100% omitted (automatically categorized by Freepik).
   * - AI declaration switch, base model selection, and prompt injection.
   * - Title single-string injection (clamped to max 100 characters).
   * - Keyword comma-separated injection (clamped to 49 for AI assets, 50 for non-AI) + Enter key simulation.
   *
   * @param {Object} metadata - Sanitized metadata payload.
   * @param {Object} [options={}] - Options (isAiGenerated, aiModel, aiPrompt, etc.).
   * @returns {Promise<boolean>} True if injection succeeded.
   */
  async fillMetadata(metadata, options = {}) {
    if (typeof document === 'undefined' || !metadata) return false;

    // 0. Dismiss any unexpected draft modal first
    this.dismissDraftModal();

    // Explicitly clear previous title & keywords before injecting new metadata
    await this.clearMetadata();
    await sleep(200);

    logger.step('Freepik: Injecting metadata into sidebar editor');

    // 1. Category: Strictly omitted (Freepik indexes assets automatically)

    // 2. Generative AI Declaration
    const isAi = Boolean(options.isAiGenerated ?? metadata.isAiGenerated);

    // New Magnific UI: Yes/No segmented buttons (aria-pressed). Legacy: switch toggle.
    const aiYesBtn = document.querySelector('button[data-cy="aiYes"]');
    const aiNoBtn = document.querySelector('button[data-cy="aiNo"]');

    if (aiYesBtn && aiNoBtn) {
      const wanted = isAi ? aiYesBtn : aiNoBtn;
      const alreadyOn = wanted.getAttribute('aria-pressed') === 'true' || wanted.classList?.contains('is-on');
      scrollIntoViewSmooth(wanted, { block: 'nearest' });
      if (!alreadyOn) {
        await sleep(300);
        logger.step('Generative AI', isAi ? 'Enabled' : 'Disabled');
        simulateClick(wanted);
        await sleep(500);
      }
      if (isAi) {
        const waitStart = Date.now();
        while (Date.now() - waitStart < 1500 && !document.querySelector('select[data-cy="aiModelSelect"], #filesManagerAiModelSelect, div.selector_base_model')) {
          await sleep(100);
        }
      }
    } else {
      const aiInput = document.querySelector(
        'div.aiSelector--container input.switch__input, label.switch.switch--sm input, label.switch input'
      );
      const aiSwitchIndicator = document.querySelector(
        'div.aiSelector--container span.switch__indicator, label.switch.aiSelector--check, div.aiSelector--container label.switch'
      );
      const isCurrentlyChecked = Boolean(
        aiInput?.checked ||
        aiInput?.getAttribute?.('checked') === 'true' ||
        aiInput?.value === 'true' ||
        aiInput?.closest?.('label.switch')?.classList?.contains('active')
      );
      if (aiSwitchIndicator || aiInput) {
        scrollIntoViewSmooth(aiSwitchIndicator || aiInput, { block: 'nearest' });
      }
      try {
        if (isAi !== isCurrentlyChecked) {
          await sleep(500);
          logger.step('Generative AI', isAi ? 'Enabled' : 'Disabled');
          const clickTarget = aiSwitchIndicator || aiInput;
          if (clickTarget) {
            simulateClick(clickTarget);
            if (aiInput) aiInput.checked = isAi;
            await sleep(500);
          }
        }
      } catch (err) {
        logger.warn('Freepik: AI declaration switch toggle warning', err.message);
      }
    }

    if (isAi) {
      const targetModel = options.aiModel || metadata.aiModel || 'Midjourney 6';
      logger.step('AI Model', targetModel);
      await sleep(500);

      const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
      const wantedModel = norm(targetModel);

      // Legacy custom Vue dropdown (still preferred when present)
      const dropdownBtn = document.querySelector(
        'div.selector_base_model div.dropdown__button, div.dropdown__container div.dropdown__button, div.selector_base_model p.line-height-xs'
      );
      if (dropdownBtn) {
        scrollIntoViewSmooth(dropdownBtn, { block: 'nearest' });
        if (!norm(dropdownBtn.textContent).includes(wantedModel)) {
          simulateClick(dropdownBtn);
          await sleep(300);
          const optionsList = Array.from(document.querySelectorAll(
            'div.selector_base_model li, ul.dropdown__list li, div.dropdown__select li'
          ));
          const matchingOption = optionsList.find(
            (li) => norm(li.getAttribute?.('data-value')) === wantedModel || norm(li.textContent) === wantedModel
          ) || optionsList.find(
            (li) => norm(li.getAttribute?.('data-value')).includes(wantedModel) || norm(li.textContent).includes(wantedModel)
          );
          if (matchingOption) {
            simulateClick(matchingOption);
            await sleep(500);
          }
          const activeBtn = document.querySelector('div.selector_base_model div.dropdown__button.active, div.dropdown__button.active');
          if (activeBtn) {
            simulateClick(activeBtn);
            await sleep(200);
          }
        } else {
          await sleep(500);
        }
      }

      // New Magnific UI: native <select data-cy="aiModelSelect"> with numeric option values.
      const modelSelect = document.querySelector(
        'select[data-cy="aiModelSelect"], #filesManagerAiModelSelect, div.selector_base_model select'
      );
      if (modelSelect) {
        scrollIntoViewSmooth(modelSelect, { block: 'nearest' });
        const opts = Array.from(modelSelect.options || modelSelect.querySelectorAll?.('option') || []);
        const getOptVal = (o) => (o.value !== undefined ? o.value : o.getAttribute?.('value')) ?? '';
        const opt = opts.find((o) => norm(o.textContent) === wantedModel || norm(getOptVal(o)) === wantedModel) ||
          opts.find((o) => norm(getOptVal(o)) !== '0' && norm(o.textContent).includes(wantedModel));
        const nextValue = opt ? getOptVal(opt) : targetModel;
        if (modelSelect.value !== nextValue) {
          if (opt) opt.selected = true;
          setNativeValue(modelSelect, nextValue, { dispatchFocusEvents: true });
          await sleep(400);
        }
        if (!opt && opts.length > 0) {
          logger.warn(`Freepik: AI base model "${targetModel}" not found in select`);
        }
      }
      // AI Prompt injection
      const promptText = options.aiPrompt || metadata.aiPrompt || options.prompt || '';
      if (promptText) {
        logger.step('AI Prompt', promptText.slice(0, 50) + (promptText.length > 50 ? '...' : ''));
        const promptInput = document.querySelector(
          'textarea[data-cy="aiPromptInput"], #filesManagerAiPromptInput, textarea#aiPrompt, textarea[placeholder*="prompt"], textarea[placeholder*="Enter your prompt"]'
        );
        if (promptInput) {
          setNativeValue(promptInput, String(promptText).slice(0, 500), { dispatchFocusEvents: true });
        }
      }
    }
    // 3. Title (Single-string instant injection, clamped to max 100 characters)
    if (metadata.title) {
      const titleInput = document.querySelector(
        'input[data-cy="editTitle"], #filesManagerTitleInput, textarea[data-cy="editTitle"], div.inputTitle textarea, textarea[placeholder*="title"], textarea[placeholder*="Enter the title"], input[placeholder*="Enter the title"]'
      );
      if (titleInput) {
        scrollIntoViewSmooth(titleInput, { block: 'nearest' });
        const cleanTitle = String(metadata.title).slice(0, 100);
        logger.step('Title', cleanTitle);
        setNativeValue(titleInput, cleanTitle, { dispatchFocusEvents: true });
      } else {
        logger.warn('Freepik: Title input not found in editor sidebar');
      }
    }

    // 4. Keywords (Comma-separated chip injection clamped to 49 tags for AI, 50 tags for non-AI + Enter key)
    if (metadata.keywords) {
      const tagInput = document.querySelector('input[data-cy="editTags"], #filesManagerTagsInput, #inputTag, div.inputTag input');
      if (tagInput) {
        scrollIntoViewSmooth(tagInput, { block: 'nearest' });
        const maxAllowedTags = isAi ? 49 : 50;
        const tagList = Array.isArray(metadata.keywords)
          ? metadata.keywords
          : String(metadata.keywords).split(',').map((t) => t.trim()).filter(Boolean);
        const clampedTags = tagList.slice(0, maxAllowedTags);
        const tagsString = clampedTags.join(', ') + ',';

        logger.step('Keywords', `${clampedTags.length} tags injected (max ${maxAllowedTags} for ${isAi ? 'AI asset' : 'standard asset'})`);
        if (typeof tagInput.focus === 'function') tagInput.focus();
        setNativeValue(tagInput, tagsString);
        simulateEnterKey(tagInput);

        // On the redesigned Magnific sidebar, verify chips were created; fall back to blur, paste, or per-tag Enter
        if (document.querySelector('aside[data-cy="uploadsSidebar"]') && clampedTags.length > 0) {
          await sleep(150);
          const countChips = () => document.querySelectorAll('span[data-cy="commonTag"], div[data-cy="commonTag"], div.inputTag__item').length;
          if (countChips() === 0 && tagInput.value && tagInput.value.trim().length > 0) {
            if (typeof Event !== 'undefined' && typeof tagInput.dispatchEvent === 'function') {
              tagInput.dispatchEvent(new Event('blur', { bubbles: true }));
              await sleep(100);
            }
          }
          if (countChips() === 0 && tagInput.value && tagInput.value.trim().length > 0) {
            try {
              if (typeof ClipboardEvent !== 'undefined' && typeof DataTransfer !== 'undefined') {
                setNativeValue(tagInput, '');
                const dt = new DataTransfer();
                dt.setData('text/plain', clampedTags.join(', '));
                tagInput.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
                await sleep(150);
              }
            } catch {
              // Ignore synthetic paste restriction errors
            }
          }
          if (countChips() === 0 && clampedTags.length > 0) {
            setNativeValue(tagInput, '');
            for (const tag of clampedTags) {
              setNativeValue(tagInput, tag);
              simulateEnterKey(tagInput);
              await sleep(25);
            }
          }
        }
      } else {
        logger.warn('Freepik: Keyword tag input not found in editor sidebar');
      }
    }

    return true;
  }

  /**
   * Saves metadata for currently selected asset.
   * MANDATORY PER-ITEM PERSISTENCE:
   * Triggers button[data-cy="savePreitems"] (containing i.icon--save) in sidebar header.
   * Strictly avoids button.button-paste-draft ("Create draft") which is a template management modal.
   *
   * @returns {Promise<boolean>} True if saved successfully.
   */
  async saveDraft(options = {}) {
    if (options?.signal?.aborted) return false;
    if (typeof document === 'undefined') return true;
    logger.step('Freepik: Saving item metadata');

    // First dismiss any unexpected draft modal if open
    this.dismissDraftModal();

    // Locate the actual save button (data-cy="savePreitems" with icon--save)
    let saveBtn = document.querySelector(
      'button[data-cy="savePreitems"], aside.catalog__sidebar button:has(i.icon--save), button:has(i.icon--save)'
    );

    if (!saveBtn) {
      saveBtn = Array.from(document.querySelectorAll('aside.catalog__sidebar button, button')).find(
        (b) => {
          const cls = b.getAttribute?.('class') || b.className || '';
          if (cls.includes('button-paste-draft') || cls.includes('catalog__draft')) return false;
          return Boolean(b.querySelector?.('i.icon--save, .icon--save'));
        }
      );
    }

    if (!saveBtn) {
      // New Magnific UI: no explicit Save button; edits autosave and report via [data-cy="saveStatus"].
      const status = document.querySelector('[data-cy="saveStatus"]');
      if (status) {
        logger.info('Freepik: No Save button, waiting for autosave status to settle');
        const start = Date.now();
        await sleep(600);
        while (
          !options?.signal?.aborted &&
          Date.now() - start < 5000 &&
          (/sav(ing|e in progress)|pending|syncing/i.test(status.textContent || '') || Boolean(status.querySelector?.('.spinner, .icon--loading')))
        ) {
          await sleep(150);
        }
        await sleep(300);
        logger.success('Freepik: Item metadata autosaved');
        return !options?.signal?.aborted;
      }
      logger.warn('Freepik: Save button not found');
      return false;
    }

    // Wait briefly if save button is still disabled while Vue processes input changes
    const isSaveDisabled = (btn) => Boolean(
      btn.disabled ||
      btn.classList?.contains('disabled') ||
      (btn.getAttribute?.('class') || '').includes('disabled')
    );

    if (isSaveDisabled(saveBtn)) {
      // Poll up to 1000ms for button to become enabled after input
      const startTime = Date.now();
      while (Date.now() - startTime < 1000) {
        await sleep(100);
        if (!isSaveDisabled(saveBtn)) break;
      }
    }

    simulateClick(saveBtn);
    logger.info('Freepik: Clicked Save button, waiting for save completion');

    // Wait for save spinner to complete if present
    try {
      await waitForElementToDisappear(
        'button[data-cy="savePreitems"] span.spinner, button[data-cy="savePreitems"] i.icon--loading, span.spinner',
        typeof document !== 'undefined' ? document : null,
        3000
      );
    } catch {
      // Continue if spinner wait times out
    }

    await sleep(350);
    logger.success('Freepik: Item metadata saved successfully');
    return true;
  }

  /**
   * Submits selected files for review moderation.
   * @returns {Promise<boolean>} True if submission button clicked.
   */
  async submitForReview() {
    if (typeof document === 'undefined') return false;
    logger.step('Freepik: Submitting selected assets for review');

    const submitBtn = document.querySelector('button[data-cy="action-submit"], button.button--submit') ||
      Array.from(document.querySelectorAll('button')).find(
        (b) => b.textContent && /Send to review|Submit all ready files|Submit/i.test(b.textContent)
      );

    if (submitBtn && !submitBtn.disabled) {
      simulateClick(submitBtn);
      logger.success('Freepik: Assets submitted for review');
      return true;
    }

    return false;
  }
}
