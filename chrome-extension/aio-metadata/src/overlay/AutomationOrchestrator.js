/**
 * StockStudio Pro AIO Metadata — Automation Batch Orchestrator
 * Encapsulates the multi-platform automation execution loop, per-card metadata injection,
 * Dreamstime carousel workflows, bulk saving, and graceful stop coordination.
 * Reference: ADR-002, ADR-007
 */

import { getAdapterForUrl, getAdapterForPlatform } from '../adapters/index.js';
import { generateMetadata } from '../services/AiService.js';
import { parseFilenameContext } from '../services/FilenameParser.js';
import { StorageService } from '../services/StorageService.js';
import { sleep } from '../adapters/utils/dom_helpers.js';
import { logger } from '../services/LoggerService.js';
import { pillSpinnerSvg, pillReadySvg } from './overlay.js';

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function' && !window.__rj_unload_listener_attached) {
  window.__rj_unload_listener_attached = true;
  window.addEventListener('beforeunload', () => {
    window.__rj_is_unloading = true;
  });
}

/**
 * Determines whether an AI error is fatal/non-retryable across assets
 * (e.g., unauthorized key, non-existent model, missing vision capability).
 * Transient errors (HTTP 429 rate limit, 500/503 server error, network timeout) return false.
 * @param {Error|Object} err
 * @returns {boolean}
 */
export function isFatalAiError(err) {
  if (!err) return false;
  const msg = String(err.message || '').toLowerCase();
  const status = Number(err.status || err.statusCode || 0);

  // Authentication errors: 401 Unauthorized / Invalid Key / 400 Invalid argument API key
  if (
    status === 401 ||
    msg.includes('401') ||
    msg.includes('unauthorized') ||
    msg.includes('invalid api key') ||
    msg.includes('valid api key') ||
    msg.includes('api_key_invalid') ||
    msg.includes('invalid_api_key')
  ) {
    return true;
  }

  // Model not found: 404
  if (
    status === 404 ||
    msg.includes('404') ||
    msg.includes('model not found') ||
    msg.includes('does not exist')
  ) {
    return true;
  }

  // Model vision incompatibility
  if (
    msg.includes('vision') &&
    (msg.includes('not supported') || msg.includes('does not support') || msg.includes('unsupported'))
  ) {
    return true;
  }

  return false;
}

export class AutomationOrchestrator {
  /**
   * @param {import('./overlay.js').OverlayHUD} hud
   */
  constructor(hud) {
    this.hud = hud;
    this.abortController = null;
    this.isCardProcessing = false;
    this.isExecutionLoopActive = false;
    this.isForceStopped = false;
    this.activeExecutionPromise = null;
    this.processedCount = 0;
  }

  /**
   * Checks if the orchestrator is currently executing automation.
   * @returns {boolean}
   */
  get isRunning() {
    return Boolean(this.isExecutionLoopActive || this.activeExecutionPromise || this.hud?.isAutomationRunning);
  }

  /**
   * Checks if the orchestrator is in the graceful stop phase.
   * @returns {boolean}
   */
  get isStopping() {
    return Boolean(this.hud?.isStopping);
  }

  /**
   * Checks if the orchestrator is processing cards or in active execution.
   * @returns {boolean}
   */
  get isProcessing() {
    return Boolean(
      this.hud?.isAutomationRunning ||
      this.isExecutionLoopActive ||
      this.activeExecutionPromise ||
      this.isCardProcessing
    );
  }

  /**
   * Determines whether the automation loop should immediately abort.
   * @param {AbortSignal} [signal]
   * @returns {boolean}
   */
  _shouldAbort(signal) {
    return Boolean(
      this.isForceStopped ||
      signal?.aborted ||
      (this.hud && !this.hud.isAutomationRunning && !this.hud.isStopping)
    );
  }

  /**
   * Updates rj_automation_state in chrome.storage.local with tabId and platformId scoping.
   * @param {Object} patch
   */
  _setAutomationState(patch) {
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      chrome.storage.local.set({
        rj_automation_state: {
          isRunning: Boolean(patch.isRunning),
          isStopping: Boolean(patch.isStopping),
          status: patch.status || 'idle',
          platformId: this.hud?.platformId || null,
          tabId: this.hud?.tabId || null,
          progressText: patch.progressText || '',
          processedCount: patch.processedCount !== undefined ? patch.processedCount : (patch.isRunning ? (this.processedCount || 0) : 0),
          timestamp: Date.now()
        }
      });
    }
  }

  /**
   * Generates AI metadata with a single auto-retry fallback on failure.
   * If initial attempt fails, displays 'Retrying AI...' on the HUD badge,
   * waits 1500ms, and retries once before throwing.
   *
   * @param {Object} params - Arguments for generateMetadata
   * @param {AbortSignal} signal - Cancellation signal
   * @param {Function} setStatusBadge - Badge updater function
   * @returns {Promise<Object>} Sanitized metadata
   */
  async _generateMetadataWithRetry(params, signal, setStatusBadge) {
    const nextKeyIdx = () => {
      if (typeof this._keyRotationCursor === 'number') {
        const current = this._keyRotationCursor;
        this._keyRotationCursor += 1;
        return current;
      }
      return typeof params?.keyIndex === 'number' ? params.keyIndex : params?.assetIndex;
    };

    try {
      return await generateMetadata({ ...params, keyIndex: nextKeyIdx(), signal });
    } catch (firstErr) {
      if (signal?.aborted || firstErr?.message === 'ABORTED' || firstErr?.name === 'AbortError') {
        throw firstErr;
      }
      logger.warn(`AI generation attempt 1 failed (${firstErr?.message || firstErr}), retrying in 1.5s...`);
      if (typeof setStatusBadge === 'function') {
        setStatusBadge(
          this.hud?.isStopping ? 'Stopping...' : 'Retrying AI...',
          this.hud?.isStopping ? 'Stopping automation (saving work)...' : 'Retrying AI metadata generation...'
        );
      }
      await sleep(1500, signal);
      if (signal?.aborted) {
        const abortErr = new Error('ABORTED');
        abortErr.code = 'ABORTED';
        throw abortErr;
      }
      return await generateMetadata({ ...params, keyIndex: nextKeyIdx(), signal });
    }
  }

  /**
   * Main automation entry point.
   * Executes provider verification, card scanning, batch loop iteration, and bulk saving.
   * Prevents concurrent execution via activeExecutionPromise guard.
   * @param {number} [initialCount=0] - Initial processed asset counter for cross-page continuations.
   * @returns {Promise<void>}
   */
  async start(initialCount = 0) {
    if (this.activeExecutionPromise || this.isExecutionLoopActive || this.hud.isStopping) {
      logger.warn('Automation loop is already executing or stopping. Rejecting concurrent start.');
      return;
    }

    this.isForceStopped = false;
    this.activeExecutionPromise = this._runExecution(initialCount);
    try {
      await this.activeExecutionPromise;
    } finally {
      this.activeExecutionPromise = null;
    }
  }

  /**
   * Internal runner for batch execution loop.
   * @private
   * @param {number} initialCount
   * @returns {Promise<void>}
   */
  async _runExecution(initialCount = 0) {
    if (this.isForceStopped) {
      logger.warn('Force stop already active. Aborting run before start.');
      return;
    }

    // 1. Resolve active platform adapter
    const currentUrl = typeof window !== 'undefined' ? window.location?.href : '';
    let adapter = getAdapterForUrl(currentUrl);
    if (!adapter && this.hud.platformId && this.hud.platformId !== 'unknown') {
      adapter = getAdapterForPlatform(this.hud.platformId);
    }
    if (adapter && (!this.hud.platformId || this.hud.platformId === 'unknown')) {
      this.hud.platformId = adapter.platformId;
    }

    if (!adapter) {
      logger.warn('No platform adapter matched for URL:', currentUrl);
      this.hud.setStatusBadge('Unsupported Page');
      return;
    }

    // 2. Validate active provider credentials
    if (!this.hud.currentConfig) {
      await this.hud.syncFromStorage();
    }
    if (this.isForceStopped) return;
    if (!this.hud.isProviderReady(this.hud.currentConfig)) {
      logger.warn('AI Provider is not ready. Configure in popup first.');
      this.hud.setStatusBadge('Setup Model');
      return;
    }

    // 3. Initialize AbortController
    this.abortController = new AbortController();
    this.hud.abortController = this.abortController;
    if (this.isForceStopped) {
      this.abortController.abort();
      return;
    }
    const signal = this.abortController.signal;

    // 4. Update HUD UI state to Running
    this.isExecutionLoopActive = true;
    this.hud.isAutomationRunning = true;
    this.hud.isStopping = false;
    this.hud.setErrorLog?.('');
    this.hud.updateAutomationUI(true);

    this._setAutomationState({ isRunning: true, isStopping: false, status: 'running' });

    const progressFill = this.hud.shadow?.querySelector('#rjProgressFill');
    const countText = this.hud.shadow?.querySelector('#rjAssetCountText');
    const pillStatus = this.hud.shadow?.querySelector('#rjPillStatus');
    const badge = this.hud.shadow?.querySelector('#rjAutomationBadge');

    const setStatusBadge = (text, tooltip = text) => {
      this.hud.setStatusBadge(text, tooltip);
    };

    try {
      // 5. Query asset cards on the page
      let rawCards = adapter.getAssetCards();
      let cards = Array.isArray(rawCards) ? rawCards : (rawCards ? Array.from(rawCards) : []);
      let total = (this.hud.platformId === 'miricanvas' && typeof adapter.getPageAssetCount === 'function')
        ? Math.max(cards.length, adapter.getPageAssetCount())
        : cards.length;

      if (total === 0) {
        this.isExecutionLoopActive = false;
        this.hud.isStopping = false;
        this.hud.isAutomationRunning = false;
        this.hud.updateAutomationUI(false);
        const finishMsg = (typeof initialCount === 'number' && initialCount > 0)
          ? `Finished ${initialCount} assets`
          : '0 Assets Detected';
        if (countText) countText.textContent = finishMsg;
        this.hud.lastCompletedAssetLabel = finishMsg;
        setStatusBadge(finishMsg);
        this._setAutomationState({ isRunning: false, isStopping: false, status: 'idle', progressText: '', processedCount: 0 });
        return;
      }

      logger.banner(`Automation started on ${this.hud.platformId} with ${total} assets`);

      // Initialize API Key round-robin cursor at a random line (instead of always starting at line 1)
      const activeProvId = this.hud.currentConfig?.activeProvider || 'gemini';
      const rawApiKeyPool = this.hud.currentConfig?.providers?.[activeProvId]?.apiKey || '';
      const parsedKeyPool = StorageService.parseApiKeys(rawApiKeyPool);
      this._keyRotationCursor = StorageService.pickRandomKeyStartOffset(rawApiKeyPool);
      if (parsedKeyPool.length > 1) {
        logger.info(`API Key round-robin starting from random line #${this._keyRotationCursor + 1} of ${parsedKeyPool.length}`);
      }

      // Pre-automation initialization (e.g. deselecting header select-all checkboxes, zooming out MiriCanvas grid)
      if (typeof adapter.prepareAutomation === 'function') {
        await adapter.prepareAutomation();
        if (this._shouldAbort(signal) || this.hud?.isStopping) return;
        await sleep(300, signal);

        if (this.hud.platformId === 'miricanvas') {
          rawCards = adapter.getAssetCards();
          cards = Array.isArray(rawCards) ? rawCards : (rawCards ? Array.from(rawCards) : []);
          if (typeof adapter.getPageAssetCount === 'function') {
            total = Math.max(cards.length, adapter.getPageAssetCount());
          }
        }
      }

      if (this._shouldAbort(signal) || this.hud?.isStopping) return;

      this.hud.isCardProcessing = false;
      this.isCardProcessing = false;
      let processedCount = typeof initialCount === 'number' ? initialCount : 0;
      this.processedCount = processedCount;

      // 6A. Dreamstime In-Page Carousel Loop
      if (this.hud.platformId === 'dreamstime') {
        let assetIdx = processedCount;
        let skippedCount = 0;
        let consecutiveErrors = 0;
        let consecutiveFatalErrors = 0;
        let lastAssetError = null;
        let lastAssetErrorStep = '';

        while (!this._shouldAbort(signal) && !this.hud?.isStopping) {
          const currentCards = adapter.getAssetCards();
          const card = currentCards && currentCards.length > 0 ? currentCards[0] : null;
          if (!card) break;

          const currentId = adapter.getCurrentAssetId();
          const progressStr = currentId ? `#${currentId}` : `Asset ${assetIdx + 1}`;
          if (countText) countText.textContent = `Asset ${assetIdx + 1}${currentId ? ` (ID ${currentId})` : ''}`;
          setStatusBadge(this.hud.isStopping ? 'Stopping...' : 'Processing...');
          if (pillStatus) {
            pillStatus.innerHTML = `${pillSpinnerSvg}<span>Asset ${assetIdx + 1}</span>`;
            pillStatus.title = `Processing Asset ${assetIdx + 1}`;
          }
          if (this.hud.updateHudSupportProgress) {
            this.hud.updateHudSupportProgress(progressStr);
          }
          this._setAutomationState({
            isRunning: true,
            isStopping: Boolean(this.hud.isStopping),
            status: this.hud.isStopping ? 'stopping' : 'running',
            progressText: progressStr,
            processedCount
          });

          logger.asset(assetIdx + 1, 'Carousel');

          const platformSettings = this.hud.currentConfig?.platformSettings?.dreamstime || {};
          const isEditorial = Boolean(platformSettings.isEditorial);

          this.hud.isCardProcessing = true;
          this.isCardProcessing = true;
          let submitSucceeded = false;
          let currentStep = 'init';

          try {
            if (this._shouldAbort(signal)) break;

            // Step 1: Wait for Editor Ready (or open modal if starting from batch grid)
            currentStep = 'selectCard';
            if (typeof document !== 'undefined' && !document.querySelector('div.popup-upload.popup-upload--submit, div.popup-upload, input#title')) {
              adapter.selectCard(card);
              await sleep(600, signal);
            }
            if (this._shouldAbort(signal)) break;

            currentStep = 'waitForEditorReady';
            await adapter.waitForEditorReady(card, 4000);
            if (this._shouldAbort(signal)) break;
            await sleep(300, signal);

            // Step 1.5: Skip if metadata is already populated (saves AI API tokens)
            currentStep = 'checkExistingMetadata';
            const alreadyFilled = typeof adapter.hasExistingMetadata === 'function'
              ? await adapter.hasExistingMetadata(card)
              : false;

            if (alreadyFilled) {
              skippedCount++;
              processedCount++;
              this.processedCount = processedCount;
              consecutiveErrors = 0;
              consecutiveFatalErrors = 0;
              setStatusBadge('Skipping...', `Asset ${assetIdx + 1}${currentId ? ` (ID ${currentId})` : ''} already has metadata`);
              this._setAutomationState({
                isRunning: true,
                isStopping: Boolean(this.hud.isStopping),
                status: this.hud.isStopping ? 'stopping' : 'running',
                progressText: progressStr,
                processedCount
              });
              logger.info(`Skipped Dreamstime asset ${assetIdx + 1}${currentId ? ` (ID: ${currentId})` : ''}: metadata already populated (saving API tokens).`);
            } else {
              // Step 2: Extract preview thumbnail
              currentStep = 'getThumbnailUrl';
              const thumb = adapter.getThumbnailUrl(card);

              // Step 3: AI Metadata Generation
              currentStep = 'generateMetadata';
              setStatusBadge(this.hud.isStopping ? 'Stopping...' : 'Generating...', this.hud.isStopping ? 'Stopping automation (saving work)...' : 'Generating AI metadata...');

              let keywordCount = Number(this.hud.shadow?.querySelector('#rjInputKeywordCount')?.value) || 80;
              const specificKeywordsRaw = this.hud.shadow?.querySelector('#rjInputSpecificKeywords')?.value || '';
              const customKeywords = specificKeywordsRaw.split(',').map(s => s.trim()).filter(Boolean);
              const aiGuidance = this.hud.shadow?.querySelector('#rjInputAiGuidance')?.value?.trim() || platformSettings.aiGuidance || '';
              const useFilenameToggleEl = this.hud.shadow?.querySelector('#rjToggleUseFilename');
              const useFilenameContext = useFilenameToggleEl
                ? Boolean(useFilenameToggleEl.checked)
                : (platformSettings.useFilenameContext !== false);
              const fileName = (useFilenameContext && typeof adapter.getAssetFilename === 'function')
                ? (adapter.getAssetFilename(card) || '')
                : '';
              if (useFilenameContext && fileName) {
                const parsedFn = parseFilenameContext(fileName);
                if (parsedFn.cleanPhrase) {
                  logger.info(`Filename context detected: "${parsedFn.cleanPhrase}" -> [${parsedFn.keywords.join(', ')}]`);
                }
              }
              const isAiGenerated = Boolean(this.hud.shadow?.querySelector('#rjToggleAiDeclaration')?.checked);
              const language = platformSettings.language || 'en';

              if (this._shouldAbort(signal)) break;

              const sanitizedData = await this._generateMetadataWithRetry({
                image: thumb,
                platformId: 'dreamstime',
                assetType: 'image',
                targetKeywordCount: keywordCount,
                customKeywords,
                aiGuidance,
                fileName,
                useFilenameContext,
                isAiGenerated,
                editorialPrefix: '',
                language,
                assetIndex: assetIdx,
                providerConfig: this.hud.currentConfig
              }, signal, setStatusBadge);

              if (this._shouldAbort(signal)) break;
              await sleep(400, signal);

              // Step 4: Inject sanitized metadata
              currentStep = 'fillMetadata';
              setStatusBadge(this.hud.isStopping ? 'Stopping...' : 'Injecting...', this.hud.isStopping ? 'Stopping automation (saving work)...' : 'Injecting metadata...');

              const platformOptions = {
                ...platformSettings,
                isAiGenerated,
                isEditorial,
                language,
                signal
              };

              await adapter.fillMetadata(sanitizedData, platformOptions);
              if (this._shouldAbort(signal)) break;

              this._setAutomationState({
                isRunning: true,
                isStopping: Boolean(this.hud.isStopping),
                status: this.hud.isStopping ? 'stopping' : 'running',
                progressText: progressStr,
                processedCount
              });

              // Step 5: Save edits (waits for toast appear & disappear)
              currentStep = 'saveDraft';
              setStatusBadge('Saving...', 'Saving edits...');
              await adapter.saveDraft({ signal });
              if (this._shouldAbort(signal)) break;

              // Step 6: If Mode B (submit_direct), submit for review
              if (platformSettings.mode === 'submit_direct') {
                currentStep = 'submitForReview';
                setStatusBadge('Submitting...', 'Submitting file for review...');
                await adapter.submitForReview(isEditorial, { signal });
                submitSucceeded = true;
              }

              processedCount++;
              this.processedCount = processedCount;
              consecutiveErrors = 0;
              consecutiveFatalErrors = 0;
              this._setAutomationState({
                isRunning: true,
                isStopping: Boolean(this.hud.isStopping),
                status: this.hud.isStopping ? 'stopping' : 'running',
                progressText: progressStr,
                processedCount
              });
              logger.success(`Completed asset ${assetIdx + 1}${currentId ? ` (ID: ${currentId})` : ''}`);
            }
          } catch (assetErr) {
            if (this._shouldAbort(signal) || assetErr?.message === 'ABORTED' || assetErr?.name === 'AbortError') {
              break;
            }
            consecutiveErrors++;
            lastAssetError = assetErr;
            lastAssetErrorStep = currentStep;
            const errMsg = assetErr?.message || String(assetErr || 'Unknown error');
            logger.error(`Error processing Dreamstime asset ${assetIdx + 1} at step [${currentStep}]: ${errMsg}`, assetErr);
            this.hud.setErrorLog?.(`Asset ${assetIdx + 1} [${currentStep}]: ${errMsg}`);
            if (isFatalAiError(assetErr)) {
              consecutiveFatalErrors++;
              logger.warn(`Fatal AI error detected (streak: ${consecutiveFatalErrors}/3): ${errMsg}`);
            }
            if (consecutiveFatalErrors >= 3 || consecutiveErrors >= 3) {
              const reason = consecutiveFatalErrors >= 3
                ? '3 consecutive fatal AI errors'
                : '3 consecutive asset failures';
              logger.error(`Circuit breaker tripped: ${reason} encountered. Halting automation.`);
              setStatusBadge('Halted', `Halted: ${reason}`);
              this._setAutomationState({ isRunning: false, isStopping: false, status: 'halted', progressText: '', processedCount: 0 });
              break;
            }
          } finally {
            this.hud.isCardProcessing = false;
            this.isCardProcessing = false;
          }

          if (this._shouldAbort(signal)) break;

          // Graceful stop check: Halt loop immediately after active asset completion
          if (this.hud?.isStopping) {
            logger.info(`Graceful stop: Asset ${assetIdx + 1} completed. Halting before next navigation.`);
            break;
          }

          // Step 7: Navigate to Next Asset ONLY IF no high error streak and NOT stopping
          if (consecutiveErrors >= 3 || consecutiveFatalErrors >= 3) {
            break;
          }

          setStatusBadge('Next asset...');
          let navResult;
          if (platformSettings.mode === 'submit_direct' && submitSucceeded && typeof adapter.handlePostSubmitTransition === 'function') {
            navResult = await adapter.handlePostSubmitTransition(currentId, { signal });
          } else {
            navResult = await adapter.navigateToNext({ signal });
          }

          if (navResult?.done || this._shouldAbort(signal) || this.hud?.isStopping) {
            break;
          }

          assetIdx++;
          await sleep(500, signal);
        }

        if (this.isForceStopped || signal.aborted) {
          logger.banner('Dreamstime automation force stopped.');
          if (typeof sessionStorage !== 'undefined') {
            sessionStorage.setItem('rj_force_stopped', 'true');
          }
          this.hud.isStopping = false;
          this.hud.isAutomationRunning = false;
          this.processedCount = 0;
          this.hud.updateAutomationUI(false);
          this.hud.updateHudSupportProgress?.('');
          setStatusBadge('Stopped');
          this._setAutomationState({ isRunning: false, isStopping: false, status: 'idle', progressText: '', processedCount: 0 });
        } else if (this.hud.isStopping) {
          logger.banner('Dreamstime automation gracefully stopped.');
          this.hud.isStopping = false;
          this.hud.isAutomationRunning = false;
          this.processedCount = 0;
          this.hud.updateAutomationUI(false);
          this.hud.updateHudSupportProgress?.('');
          setStatusBadge('Stopped');
          this._setAutomationState({ isRunning: false, isStopping: false, status: 'idle', progressText: '', processedCount: 0 });
        } else if (consecutiveErrors >= 3 || consecutiveFatalErrors >= 3) {
          this.hud.isStopping = false;
          this.hud.isAutomationRunning = false;
          this.hud.updateAutomationUI(false);
          this.hud.updateHudSupportProgress?.('');
          setStatusBadge('Halted');
          this._setAutomationState({ isRunning: false, isStopping: false, status: 'halted', progressText: '', processedCount: 0 });
        } else if (processedCount === 0 && lastAssetError) {
          const errMsg = lastAssetError?.message || String(lastAssetError || 'Unknown error');
          logger.error(`Dreamstime automation finished with 0 assets processed. Last error [${lastAssetErrorStep}]: ${errMsg}`);
          this.processedCount = 0;
          if (countText) countText.textContent = 'Finished 0 assets';
          this.hud.lastCompletedAssetLabel = 'Finished 0 assets';
          if (badge) badge.classList.remove('rj-running');
          setStatusBadge('Failed', `[${lastAssetErrorStep}] ${errMsg}`);
          this.hud.setErrorLog?.(`[${lastAssetErrorStep}] ${errMsg}`);
          if (pillStatus) {
            pillStatus.innerHTML = `${pillReadySvg}<span>Failed</span>`;
            pillStatus.title = `[${lastAssetErrorStep}] ${errMsg}`;
          }

          const finishWait = this.hud._completionWait ?? 3000;
          await sleep(finishWait, signal);
          this.hud.isStopping = false;
          this.hud.isAutomationRunning = false;
          this.hud.updateAutomationUI(false);
          this.hud.updateHudSupportProgress?.('');
          this._setAutomationState({ isRunning: false, isStopping: false, status: 'idle', progressText: '' });
        } else {
          const skipSuffix = skippedCount > 0 ? ` (${skippedCount} skipped)` : '';
          logger.success(`Dreamstime automation finished ${processedCount} assets${skipSuffix}.`);
          this.processedCount = 0;
          if (progressFill) progressFill.style.width = '100%';
          const dtCompletionLabel = `Finished ${processedCount} assets${skipSuffix}`;
          if (countText) countText.textContent = dtCompletionLabel;
          this.hud.lastCompletedAssetLabel = dtCompletionLabel;
          if (badge) badge.classList.remove('rj-running');
          setStatusBadge('Completed');
          if (pillStatus) {
            pillStatus.innerHTML = `${pillReadySvg}<span>Finished</span>`;
            pillStatus.title = 'Automation completed';
          }

          const finishWait = this.hud._completionWait ?? 3000;
          await sleep(finishWait, signal);
          this.hud.isStopping = false;
          this.hud.isAutomationRunning = false;
          this.hud.updateAutomationUI(false);
          this.hud.updateHudSupportProgress?.('');
          this._setAutomationState({ isRunning: false, isStopping: false, status: 'idle', progressText: '' });
        }

        return;
      }

      // 6B. Standard Microstock Grid Loop (Adobe Stock, Shutterstock, Freepik, Vecteezy, Depositphotos, MiriCanvas, Yay Images)
      let consecutiveErrors = 0;
      let consecutiveFatalErrors = 0;
      let skippedCount = 0;
      let filledCount = 0;
      let lastAssetError = null;
      let lastAssetErrorStep = '';
      let lastProcessedIsAiGenerated = Boolean(this.hud.shadow?.querySelector('#rjToggleAiDeclaration')?.checked);
      const processedCardKeys = new Set();

      for (let i = 0; i < total; i++) {
        if (this._shouldAbort(signal) || this.hud?.isStopping) break;

        let card = cards[i];
        let cardKey = null;
        if (this.hud.platformId === 'miricanvas' && typeof adapter.acquireNextCard === 'function') {
          const acquired = await adapter.acquireNextCard(processedCardKeys, { signal });
          if (acquired?.card) {
            card = acquired.card;
            cardKey = acquired.key || null;
          } else if (!card) {
            logger.info(`No additional unprocessed cards found in MiriCanvas virtualized grid after ${processedCount} assets.`);
            break;
          }
        }
        if (!card) break;
        if (cardKey) {
          processedCardKeys.add(cardKey);
        }

        // Update HUD progress
        const pct = Math.round((i / total) * 100);
        const progressStr = `${i + 1}/${total} (${pct}%)`;
        if (progressFill) progressFill.style.width = `${pct}%`;
        if (countText) countText.textContent = `Asset ${i + 1} of ${total}`;
        setStatusBadge(this.hud.isStopping ? 'Stopping...' : 'Processing...');
        if (pillStatus) {
          pillStatus.innerHTML = `${pillSpinnerSvg}<span>${progressStr}</span>`;
          pillStatus.title = `Processing ${i + 1} of ${total} (${pct}%)`;
        }
        if (this.hud.updateHudSupportProgress) {
          this.hud.updateHudSupportProgress(progressStr);
        }
        this._setAutomationState({
          isRunning: true,
          isStopping: Boolean(this.hud.isStopping),
          status: this.hud.isStopping ? 'stopping' : 'running',
          progressText: progressStr
        });

        logger.asset(i + 1, total);

        this.hud.isCardProcessing = true;
        this.isCardProcessing = true;
        let currentStep = 'init';
        try {
          if (this._shouldAbort(signal)) break;

          // Step 1: Select Card
          currentStep = 'selectCard';
          await adapter.selectCard(card);
          if (this._shouldAbort(signal)) break;
          await sleep(600, signal);

          // Step 2: Wait for Editor Ready
          currentStep = 'waitForEditorReady';
          let isEditorReady = await adapter.waitForEditorReady(card, 4000);
          if (this._shouldAbort(signal)) break;
          if (!isEditorReady && (this.hud.platformId === 'miricanvas' || this.hud.platformId === 'freepik')) {
            logger.warn(`Editor not ready for asset ${i + 1} on ${this.hud.platformId}, retrying card selection...`);
            await adapter.selectCard(card);
            isEditorReady = await adapter.waitForEditorReady(card, 2000);
          }
          if (!isEditorReady) {
            logger.warn(`Editor readiness timeout for asset ${i + 1}/${total} (${this.hud.platformId}); proceeding with best-effort injection.`);
          }
          if (this._shouldAbort(signal)) break;
          await sleep(300, signal);

          // Step 2.5: Skip asset if metadata is already populated (saves AI API tokens)
          currentStep = 'checkExistingMetadata';
          const alreadyFilled = typeof adapter.hasExistingMetadata === 'function'
            ? await adapter.hasExistingMetadata(card)
            : false;

          if (alreadyFilled) {
            skippedCount++;
            processedCount++;
            this.processedCount = processedCount;
            consecutiveErrors = 0;
            consecutiveFatalErrors = 0;
            setStatusBadge('Skipping...', `Asset ${i + 1}/${total} already has metadata`);
            this._setAutomationState({
              isRunning: true,
              isStopping: Boolean(this.hud.isStopping),
              status: this.hud.isStopping ? 'stopping' : 'running',
              progressText: `${processedCount}/${total}`,
              processedCount
            });
            logger.info(`Skipped asset ${i + 1} of ${total} (${this.hud.platformId}): metadata already populated (saving API tokens).`);
          } else {
            // Step 3: Extract preview thumbnail
            currentStep = 'getThumbnailUrl';
            const thumb = adapter.getThumbnailUrl(card);
            if (!thumb) {
              logger.warn(`No thumbnail URL extracted for asset ${i + 1}/${total} (${this.hud.platformId}).`);
            }

            // Step 4: AI Metadata Generation
            currentStep = 'generateMetadata';
            setStatusBadge(this.hud.isStopping ? 'Stopping...' : 'Generating...', this.hud.isStopping ? 'Stopping automation (saving work)...' : 'Generating AI metadata...');

            let keywordCount = Number(this.hud.shadow?.querySelector('#rjInputKeywordCount')?.value) || 50;
            const specificKeywordsRaw = this.hud.shadow?.querySelector('#rjInputSpecificKeywords')?.value || '';
            const customKeywords = specificKeywordsRaw.split(',').map(s => s.trim()).filter(Boolean);
            const platCfg = this.hud.currentConfig?.platformSettings?.[this.hud.platformId] || {};
            const aiGuidance = this.hud.shadow?.querySelector('#rjInputAiGuidance')?.value?.trim() || platCfg.aiGuidance || '';
            const useFilenameToggleEl = this.hud.shadow?.querySelector('#rjToggleUseFilename');
            const useFilenameContext = useFilenameToggleEl
              ? Boolean(useFilenameToggleEl.checked)
              : (platCfg.useFilenameContext !== false);
            const fileName = (useFilenameContext && typeof adapter.getAssetFilename === 'function')
              ? (adapter.getAssetFilename(card) || '')
              : '';
            if (useFilenameContext && fileName) {
              const parsedFn = parseFilenameContext(fileName);
              if (parsedFn.cleanPhrase) {
                logger.info(`Filename context detected: "${parsedFn.cleanPhrase}" -> [${parsedFn.keywords.join(', ')}]`);
              }
            }
            const isYayImagesAi = this.hud.platformId === 'yayimages' && this.hud.currentConfig?.platformSettings?.yayimages?.licenseType === '6';
            const isAiGenerated = (this.hud.platformId !== 'shutterstock' && this.hud.platformId !== 'depositphotos' && this.hud.platformId !== 'yayimages')
              ? Boolean(this.hud.shadow?.querySelector('#rjToggleAiDeclaration')?.checked)
              : isYayImagesAi;
            lastProcessedIsAiGenerated = isAiGenerated;
            if (this.hud.platformId === 'freepik' && isAiGenerated) {
              keywordCount = Math.min(keywordCount, 49);
            }
            const isShutterstockEditorial = this.hud.platformId === 'shutterstock' && Boolean(this.hud.currentConfig?.platformSettings?.shutterstock?.isEditorial);
            const editorialPrefix = isShutterstockEditorial ? (this.hud.currentConfig?.platformSettings?.shutterstock?.editorialPrefix || '') : '';
            const language = platCfg.language || 'en';
            const isVideo = this.hud.platformId === 'shutterstock' && typeof window !== 'undefined' && window.location?.pathname?.includes('/video');
            const assetType = isVideo ? 'video' : 'image';

            if (this._shouldAbort(signal)) break;

            const sanitizedData = await this._generateMetadataWithRetry({
              image: thumb,
              platformId: this.hud.platformId,
              assetType,
              targetKeywordCount: keywordCount,
              customKeywords,
              aiGuidance,
              fileName,
              useFilenameContext,
              isAiGenerated,
              editorialPrefix,
              language,
              assetIndex: i,
              providerConfig: this.hud.currentConfig
            }, signal, setStatusBadge);

            if (this._shouldAbort(signal)) break;
            await sleep(500, signal);

            // Step 5: Inject sanitized metadata
            currentStep = 'fillMetadata';
            setStatusBadge(this.hud.isStopping ? 'Stopping...' : 'Injecting...', this.hud.isStopping ? 'Stopping automation (saving work)...' : 'Injecting metadata...');

            const platformSettings = this.hud.currentConfig?.platformSettings?.[this.hud.platformId] || {};
            const platformOptions = {
              ...platformSettings,
              countryId: platformSettings.countryId,
              licenseType: platformSettings.licenseType,
              isAiGenerated,
              language,
              signal
            };

            const filled = await adapter.fillMetadata(sanitizedData, platformOptions, card);
            if (filled === false) {
              throw new Error(`fillMetadata returned false on ${this.hud.platformId}`);
            }
            if (this._shouldAbort(signal)) break;

            filledCount++;
            processedCount++;
            this.processedCount = processedCount;
            this._setAutomationState({
              isRunning: true,
              isStopping: Boolean(this.hud.isStopping),
              status: this.hud.isStopping ? 'stopping' : 'running',
              progressText: `${processedCount}/${total}`,
              processedCount
            });

            // Step 6: Per-item save (for Freepik, Shutterstock, Vecteezy, Yay Images, and MiriCanvas)
            if (
              this.hud.platformId === 'freepik' ||
              this.hud.platformId === 'shutterstock' ||
              this.hud.platformId === 'vecteezy' ||
              this.hud.platformId === 'yayimages' ||
              this.hud.platformId === 'miricanvas'
            ) {
              if (this._shouldAbort(signal)) break;
              currentStep = 'saveDraft';
              setStatusBadge(this.hud.isStopping ? 'Stopping...' : 'Saving...', this.hud.isStopping ? 'Stopping automation (saving work)...' : 'Saving draft metadata...');
              await adapter.saveDraft({ signal }, card);
            }

            logger.success(`Completed asset ${i + 1} of ${total}`);
            consecutiveErrors = 0;
            consecutiveFatalErrors = 0;
          }
        } catch (assetErr) {
          if (this._shouldAbort(signal) || assetErr?.message === 'ABORTED' || assetErr?.name === 'AbortError') {
            break;
          }
          consecutiveErrors++;
          lastAssetError = assetErr;
          lastAssetErrorStep = currentStep;
          const errMsg = assetErr?.message || String(assetErr || 'Unknown error');
          logger.error(`Error processing asset ${i + 1}/${total} at step [${currentStep}]: ${errMsg}`, assetErr);
          this.hud.setErrorLog?.(`Asset ${i + 1}/${total} [${currentStep}]: ${errMsg}`);
          if (isFatalAiError(assetErr)) {
            consecutiveFatalErrors++;
            logger.warn(`Fatal AI error detected (streak: ${consecutiveFatalErrors}/3): ${errMsg}`);
          }
          if (consecutiveFatalErrors >= 3 || consecutiveErrors >= 3) {
            const reason = consecutiveFatalErrors >= 3
              ? '3 consecutive fatal AI errors'
              : '3 consecutive asset failures';
            logger.error(`Circuit breaker tripped: ${reason} encountered. Halting automation.`);
            setStatusBadge('Halted', `Halted: ${reason}`);
            this._setAutomationState({ isRunning: false, isStopping: false, status: 'halted', progressText: '', processedCount: 0 });
            break;
          }
        } finally {
          this.hud.isCardProcessing = false;
          this.isCardProcessing = false;
        }

        // Graceful stop check: Halt loop immediately after active card completion to trigger bulk save
        if (this.hud?.isStopping) {
          logger.info(`Graceful stop: Asset ${i + 1} completed. Halting loop to trigger bulk save.`);
          break;
        }

        // Platform-specific card cooldown
        if (i < total - 1 && !this._shouldAbort(signal)) {
          const cooldown = (this.hud._cooldownMin !== undefined)
            ? this.hud._cooldownMin
            : (this.hud.platformId === 'miricanvas' ? 1200 : (this.hud.platformId === 'adobestock' ? 800 : 500));
          setStatusBadge('Cooldown...');
          await sleep(cooldown, signal);
        }
      }

      // Step 7: Post-loop Bulk Save (Triggered on completion or graceful stop, NEVER on force stop)
      if (
        !this.isForceStopped &&
        !signal.aborted &&
        this.hud.platformId !== 'yayimages' &&
        this.hud.platformId !== 'miricanvas' &&
        typeof adapter.bulkSave === 'function' &&
        filledCount > 0
      ) {
        const saveLabel = 'Saving...';
        const saveTooltip = this.hud.isStopping ? 'Stopping automation (saving work)...' : `Saving all assets (${filledCount} filled)...`;
        logger.banner(
          `${this.hud.isStopping ? 'Stop requested. Triggering bulk save' : 'All assets processed. Triggering bulk save'} for ${this.hud.platformId} (${filledCount} filled assets)...`
        );
        setStatusBadge(saveLabel, saveTooltip);
        await sleep(1000, signal);
        if (!this.isForceStopped && !signal.aborted) {
          await adapter.bulkSave(lastProcessedIsAiGenerated, { signal });
          await sleep(1000, signal);
        }
      } else if (this.isForceStopped || signal.aborted) {
        logger.warn('Force stop active: Skipping bulk save for immediate exit.');
      }

      if (this.isForceStopped || signal.aborted) {
        logger.banner('Automation force stopped immediately.');
        this.hud.isStopping = false;
        this.hud.isAutomationRunning = false;
        this.hud.updateAutomationUI(false);
        this.hud.updateHudSupportProgress?.('');
        setStatusBadge('Stopped');
        this._setAutomationState({ isRunning: false, isStopping: false, status: 'idle', progressText: '' });
      } else if (this.hud.isStopping) {
        logger.banner('Automation gracefully saved and stopped.');
        this.hud.isStopping = false;
        this.hud.isAutomationRunning = false;
        this.hud.updateAutomationUI(false);
        this.hud.updateHudSupportProgress?.('');
        setStatusBadge('Stopped');
        this._setAutomationState({ isRunning: false, isStopping: false, status: 'idle', progressText: '' });
      } else if (consecutiveErrors >= 3 || consecutiveFatalErrors >= 3) {
        this.hud.isStopping = false;
        this.hud.isAutomationRunning = false;
        this.hud.updateAutomationUI(false);
        this.hud.updateHudSupportProgress?.('');
        setStatusBadge('Halted');
        this._setAutomationState({ isRunning: false, isStopping: false, status: 'halted', progressText: '', processedCount: 0 });
      } else if (processedCount === 0 && total > 0 && lastAssetError) {
        const errMsg = lastAssetError?.message || String(lastAssetError || 'Unknown error');
        logger.error(`Automation finished with 0 of ${total} assets processed. Last error [${lastAssetErrorStep}]: ${errMsg}`);
        const completionLabel = `Finished 0 of ${total} assets`;
        if (countText) countText.textContent = completionLabel;
        this.hud.lastCompletedAssetLabel = completionLabel;
        if (badge) badge.classList.remove('rj-running');
        setStatusBadge('Failed', `[${lastAssetErrorStep}] ${errMsg}`);
        this.hud.setErrorLog?.(`[${lastAssetErrorStep}] ${errMsg}`);
        if (pillStatus) {
          pillStatus.innerHTML = `${pillReadySvg}<span>Failed (0/${total})</span>`;
          pillStatus.title = `[${lastAssetErrorStep}] ${errMsg}`;
        }

        const finishWait = this.hud._completionWait ?? 3000;
        await sleep(finishWait, signal);
        this.hud.isStopping = false;
        this.hud.isAutomationRunning = false;
        this.hud.updateAutomationUI(false);
        this.hud.updateHudSupportProgress?.('');
        this._setAutomationState({ isRunning: false, isStopping: false, status: 'idle', progressText: '' });
      } else {
        logger.success(`Automation completed successfully!${skippedCount > 0 ? ` (${skippedCount} already filled, skipped)` : ''}`);

        // Completion status
        if (progressFill) progressFill.style.width = '100%';
        const skipSuffix = skippedCount > 0 ? ` (${skippedCount} skipped)` : '';
        const completionLabel = (processedCount === total ? `Finished ${total} assets` : `Finished ${processedCount} of ${total} assets`) + skipSuffix;
        if (countText) countText.textContent = completionLabel;
        this.hud.lastCompletedAssetLabel = completionLabel;
        if (badge) badge.classList.remove('rj-running');
        setStatusBadge('Completed');
        if (pillStatus) {
          pillStatus.innerHTML = `${pillReadySvg}<span>Finished</span>`;
          pillStatus.title = 'Automation completed';
        }

        const finishWait = this.hud._completionWait ?? 3000;
        await sleep(finishWait, signal);
        this.hud.isStopping = false;
        this.hud.isAutomationRunning = false;
        this.hud.updateAutomationUI(false);
        this.hud.updateHudSupportProgress?.('');
        this._setAutomationState({ isRunning: false, isStopping: false, status: 'idle', progressText: '' });
      }
    } catch (err) {
      if (typeof window !== 'undefined' && window.__rj_is_unloading && this.hud.platformId === 'dreamstime') {
        return;
      }
      this.isExecutionLoopActive = false;
      this.hud.isStopping = false;
      this.hud.isAutomationRunning = false;
      this.hud.updateAutomationUI(false);
      this.hud.updateHudSupportProgress?.('');
      this._setAutomationState({ isRunning: false, isStopping: false, status: 'idle', progressText: '', processedCount: 0 });
      if (err.message === 'ABORTED' || signal.aborted || this.isForceStopped) {
        logger.info('Automation stopped.');
        setStatusBadge('Stopped');
      } else {
        logger.error('Automation error:', err);
        const fullErr = 'Error: ' + (err.message || 'Failed');
        const conciseErr = (err.message && err.message.toLowerCase().includes('api')) ? 'API Error' : 'Failed';
        setStatusBadge(conciseErr, fullErr);
        this.hud.setErrorLog?.(err.message || 'Automation failed');
      }
    } finally {
      this.isExecutionLoopActive = false;
      this.hud.isStopping = false;
      this.hud.isCardProcessing = false;
      this.isCardProcessing = false;
      this.abortController = null;
      this.hud.abortController = null;
      const isUnloading = typeof window !== 'undefined' && window.__rj_is_unloading;
      if (!isUnloading || this.hud.platformId !== 'dreamstime') {
        this.hud.isAutomationRunning = false;
        this.hud.updateAutomationUI(false);
        this._setAutomationState({ isRunning: false, isStopping: false, status: 'idle', progressText: '', processedCount: 0 });
      }
    }
  }

  /**
   * Stops automation gracefully with saving, or force aborts if clicked again.
   * @param {boolean} [force=false]
   */
  stop(force = false) {
    if (!this.hud.isAutomationRunning && !this.hud.isStopping && !this.isExecutionLoopActive) {
      this.hud.updateAutomationUI(false);
      return;
    }

    if (this.hud.isStopping && !force) {
      return; // Already in graceful stopping process; button is disabled to prevent double-clicks
    }

    if (force) {
      logger.warn('Force stop requested. Aborting immediately...');
      this.isForceStopped = true;
      if (this.abortController) {
        try {
          this.abortController.abort();
        } catch { }
      }
      // Note: do not set isExecutionLoopActive = false here.
      // Let the executing _runExecution loop detect isForceStopped / signal.aborted,
      // break out cleanly, skip bulkSave, and reset in its finally block.
      if (this.hud) {
        this.hud.isStopping = false;
        this.hud.setStatusBadge('Stopping...', 'Force aborting automation...');
      }
      this._setAutomationState({ isRunning: false, isStopping: false, status: 'idle', progressText: '', processedCount: 0 });
    } else {
      this.hud.isStopping = true;
      this.hud.isAutomationRunning = true;
      this.hud.updateAutomationUI(true);
      logger.warn('Stop requested. Waiting for active card to finish then saving work...');
      this._setAutomationState({ isRunning: true, isStopping: true, status: 'stopping' });
    }
  }
}
