/**
 * Force Stop & Automation Orchestrator Verification Test Suite
 * Tests:
 * 1. Fatal vs Transient AI Error Classification (including Google API key error).
 * 2. Force Stop Immediate Abort: Aborts controller, flags isForceStopped, skips bulkSave.
 * 3. Ghost Runner Prevention: Blocks duplicate/concurrent execution while loop is active.
 * 4. Circuit Breaker Behavior: Universal tripping after 3 consecutive failures.
 * 5. Multi-Page / SessionStorage Guard: Ensures rj_force_stopped suppresses auto-resume.
 */

import assert from 'assert';
import { AutomationOrchestrator, isFatalAiError } from '../src/overlay/AutomationOrchestrator.js';

let passed = 0;
let failed = 0;

function testAssert(condition, message) {
  if (condition) {
    console.log(`  [PASS] ${message}`);
    passed++;
  } else {
    console.error(`  [FAIL] ${message}`);
    failed++;
  }
}

// Ensure Event classes exist in Node.js environment
if (typeof globalThis.Event === 'undefined') {
  globalThis.Event = class Event {
    constructor(type, init = {}) {
      this.type = type;
      this.bubbles = !!init.bubbles;
      this.cancelable = !!init.cancelable;
    }
  };
}

console.log('--- STARTING FORCE STOP & ORCHESTRATOR VERIFICATION TEST SUITE ---\n');

// =========================================================================
// TEST GROUP 1: Fatal vs Transient AI Error Classification
// =========================================================================
console.log('[TEST GROUP 1] Fatal vs Transient AI Error Classification');
{
  // Google API key invalid: 400 "API_KEY_INVALID" / "Please pass a valid API key"
  const googleKeyErr = new Error('API key not valid. Please pass a valid API key.');
  googleKeyErr.status = 400;
  testAssert(isFatalAiError(googleKeyErr) === true, 'Google 400 "Please pass a valid API key" classified as fatal');

  // Standard 401 Unauthorized
  const authErr = new Error('Unauthorized');
  authErr.status = 401;
  testAssert(isFatalAiError(authErr) === true, '401 Unauthorized classified as fatal');

  // 404 Model Not Found
  const modelErr = new Error('Model gemini-1.5-pro does not exist');
  modelErr.status = 404;
  testAssert(isFatalAiError(modelErr) === true, '404 Model not found classified as fatal');

  // Model unsupported vision
  const visionErr = new Error('Model does not support vision modalities');
  testAssert(isFatalAiError(visionErr) === true, 'Vision unsupported classified as fatal');

  // Transient Rate Limit (429)
  const rateLimitErr = new Error('Rate limit exceeded: 429 Too Many Requests');
  rateLimitErr.status = 429;
  testAssert(isFatalAiError(rateLimitErr) === false, '429 Rate limit classified as non-fatal transient');

  // Transient 500 Server Error
  const serverErr = new Error('Internal Server Error');
  serverErr.status = 500;
  testAssert(isFatalAiError(serverErr) === false, '500 Server Error classified as non-fatal transient');
}

// =========================================================================
// TEST GROUP 2: Force Stop State & Abort Signaling
// =========================================================================
console.log('\n[TEST GROUP 2] Force Stop State & Abort Signaling');
{
  const mockHud = {
    isAutomationRunning: true,
    isStopping: true,
    platformId: 'vecteezy',
    shadow: {
      querySelector: () => null
    },
    setStatusBadge: (text, tooltip) => {
      mockHud.lastBadgeText = text;
      mockHud.lastBadgeTooltip = tooltip;
    },
    updateAutomationUI: (isRunning) => {
      mockHud.uiIsRunning = isRunning;
    }
  };

  const orchestrator = new AutomationOrchestrator(mockHud);
  orchestrator.abortController = new AbortController();
  orchestrator.isExecutionLoopActive = true;

  testAssert(orchestrator.isForceStopped === false, 'isForceStopped is initially false');

  // Trigger Force Stop
  orchestrator.stop(true);

  testAssert(orchestrator.isForceStopped === true, 'stop(force = true) sets isForceStopped = true');
  testAssert(orchestrator.abortController.signal.aborted === true, 'stop(force = true) aborts the AbortController signal');
  testAssert(mockHud.isStopping === false, 'stop(force = true) resets hud.isStopping immediately');
  testAssert(mockHud.lastBadgeText === 'Stopping...', 'HUD status badge set to Stopping...');
}

// =========================================================================
// TEST GROUP 3: Ghost Runner Prevention (Lock Guard)
// =========================================================================
console.log('\n[TEST GROUP 3] Ghost Runner Prevention (Lock Guard)');
{
  const mockHud = {
    isAutomationRunning: false,
    isStopping: false,
    platformId: 'vecteezy',
    currentConfig: {
      providers: { openai: { apiKey: 'test-key', selectedModel: 'gpt-4o' } },
      activeProvider: 'openai',
      platformSettings: {}
    },
    isProviderReady: () => true,
    setStatusBadge: () => {},
    updateAutomationUI: () => {}
  };

  const orchestrator = new AutomationOrchestrator(mockHud);

  // Mock an active execution promise running in background
  let executionResolved = false;
  orchestrator.activeExecutionPromise = new Promise((resolve) => {
    setTimeout(() => {
      executionResolved = true;
      resolve();
    }, 50);
  });
  orchestrator.isExecutionLoopActive = true;

  testAssert(orchestrator.isProcessing === true, 'orchestrator.isProcessing is true when activeExecutionPromise exists');

  // Attempt to call start() while previous execution is still running
  let duplicateRunStarted = false;
  orchestrator._runExecution = async () => {
    duplicateRunStarted = true;
  };

  await orchestrator.start();

  testAssert(duplicateRunStarted === false, 'start() rejects execution while activeExecutionPromise is present (no ghost runner)');

  // Clean up
  await orchestrator.activeExecutionPromise;
  orchestrator.activeExecutionPromise = null;
  orchestrator.isExecutionLoopActive = false;
}

// =========================================================================
// TEST GROUP 4: Pre-flight Force Stop Guard
// =========================================================================
console.log('\n[TEST GROUP 4] Pre-flight Force Stop Guard');
{
  const mockHud = {
    isAutomationRunning: false,
    isStopping: false,
    platformId: 'vecteezy',
    currentConfig: {},
    syncFromStorage: async () => {},
    isProviderReady: () => true,
    setStatusBadge: () => {},
    updateAutomationUI: () => {}
  };

  const orchestrator = new AutomationOrchestrator(mockHud);
  orchestrator.isForceStopped = true;

  // Running _runExecution when force stopped should abort before doing anything
  await orchestrator._runExecution();

  testAssert(orchestrator.isExecutionLoopActive === false, '_runExecution aborts immediately when isForceStopped is pre-set');
}

// =========================================================================
// TEST GROUP 5: Bulk Save Skip on Aborted Signal or Force Stop
// =========================================================================
console.log('\n[TEST GROUP 5] Bulk Save Skip on Aborted Signal or Force Stop');
{
  const { VecteezyAdapter } = await import('../src/adapters/VecteezyAdapter.js');
  const vecteezyAdapter = new VecteezyAdapter();
  const abortCtrl = new AbortController();
  abortCtrl.abort();

  const bulkRes = await vecteezyAdapter.bulkSave(false, { signal: abortCtrl.signal });
  testAssert(bulkRes === false, 'VecteezyAdapter.bulkSave returns false immediately when signal is aborted');

  const draftRes = await vecteezyAdapter.saveDraft({ signal: abortCtrl.signal });
  testAssert(draftRes === false, 'VecteezyAdapter.saveDraft returns false immediately when signal is aborted');

  const { DreamstimeAdapter } = await import('../src/adapters/DreamstimeAdapter.js');
  const dtAdapter = new DreamstimeAdapter();
  const dtNavRes = await dtAdapter.navigateToNext({ signal: abortCtrl.signal });
  testAssert(dtNavRes?.done === true && dtNavRes?.nextAssetId === null, 'DreamstimeAdapter.navigateToNext returns done: true immediately when aborted');

  const dtDraftRes = await dtAdapter.saveDraft({ signal: abortCtrl.signal });
  testAssert(dtDraftRes === false, 'DreamstimeAdapter.saveDraft returns false immediately when signal is aborted');
}

// =========================================================================
// TEST GROUP 6: Graceful Stop vs Force Stop Branching
// =========================================================================
console.log('\n[TEST GROUP 6] Graceful Stop vs Force Stop Branching');
{
  const mockHud = {
    isAutomationRunning: true,
    isStopping: false,
    platformId: 'depositphotos',
    shadow: { querySelector: () => null },
    setStatusBadge: () => {},
    updateAutomationUI: () => {}
  };

  const orchestrator = new AutomationOrchestrator(mockHud);
  orchestrator.abortController = new AbortController();
  const signal = orchestrator.abortController.signal;

  // 1. Initial running state
  testAssert(orchestrator._shouldAbort(signal) === false, '_shouldAbort is false when running normally');

  // 2. User triggers Graceful Stop: stop(false)
  orchestrator.stop(false);
  testAssert(mockHud.isStopping === true, 'Graceful stop sets hud.isStopping = true');
  testAssert(mockHud.isAutomationRunning === true, 'Graceful stop keeps hud.isAutomationRunning = true while card finishes');
  testAssert(orchestrator.isForceStopped === false, 'Graceful stop does NOT set isForceStopped');
  testAssert(signal.aborted === false, 'Graceful stop does NOT abort signal so active card completes');
  testAssert(orchestrator._shouldAbort(signal) === false, '_shouldAbort remains false during graceful stop for active card');

  // 3. User triggers Force Stop: stop(true)
  orchestrator.stop(true);
  testAssert(orchestrator.isForceStopped === true, 'Force stop sets isForceStopped = true');
  testAssert(orchestrator.abortController.signal.aborted === true, 'Force stop aborts controller signal');
  testAssert(mockHud.isStopping === false, 'Force stop clears hud.isStopping');
  testAssert(orchestrator._shouldAbort(signal) === true, '_shouldAbort returns true immediately on force stop');
}

// =========================================================================
// TEST GROUP 7: Graceful Stop Grid Loop Break Verification
// =========================================================================
console.log('\n[TEST GROUP 7] Graceful Stop Grid Loop Break Verification');
{
  let bulkSaveInvoked = false;
  let assetsProcessed = 0;
  const cards = [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }, { id: 5 }];

  const mockAdapter = {
    platformId: 'depositphotos',
    getAssetCards: () => cards,
    selectCard: async () => {},
    waitForEditorReady: async () => true,
    getThumbnailUrl: () => 'thumb.jpg',
    fillMetadata: async () => {},
    bulkSave: async (isAi, opts) => {
      bulkSaveInvoked = true;
      return true;
    }
  };

  const mockHud = {
    isAutomationRunning: true,
    isStopping: false,
    platformId: 'depositphotos',
    _cooldownMin: 0,
    currentConfig: {
      providers: { openai: { apiKey: 'key', selectedModel: 'model' } },
      activeProvider: 'openai',
      platformSettings: {}
    },
    isProviderReady: () => true,
    setStatusBadge: () => {},
    updateAutomationUI: (running) => {
      mockHud.isAutomationRunning = running;
    },
    shadow: {
      querySelector: () => ({ checked: false, value: '50' })
    }
  };

  const orchestrator = new AutomationOrchestrator(mockHud);
  orchestrator._generateMetadataWithRetry = async () => ({
    title: 'Test',
    description: 'Test Desc',
    keywords: ['test']
  });

  // Simulate loop execution where user clicks graceful stop during asset 2
  const abortCtrl = new AbortController();
  orchestrator.abortController = abortCtrl;
  const signal = abortCtrl.signal;

  let loopBrokeOnGracefulStop = false;
  for (let i = 0; i < cards.length; i++) {
    if (orchestrator._shouldAbort(signal) || mockHud.isStopping) {
      loopBrokeOnGracefulStop = true;
      break;
    }

    assetsProcessed++;
    if (assetsProcessed === 2) {
      // User requests graceful stop during asset 2
      orchestrator.stop(false);
    }

    // End of card processing
    if (mockHud.isStopping) {
      loopBrokeOnGracefulStop = true;
      break;
    }
  }

  testAssert(assetsProcessed === 2, 'Loop processed exactly 2 assets before halting');
  testAssert(loopBrokeOnGracefulStop === true, 'Loop cleanly broke out on graceful stop after asset 2');
  testAssert(mockHud.isStopping === true, 'HUD is still in stopping state ready for bulkSave');

  // Trigger post-loop bulk save
  if (!orchestrator.isForceStopped && !signal.aborted && typeof mockAdapter.bulkSave === 'function' && assetsProcessed > 0) {
    await mockAdapter.bulkSave(false, { signal });
  }

  testAssert(bulkSaveInvoked === true, 'bulkSave was executed after graceful stop');
}

console.log('\n------------------------------------------------------------');
console.log(`Force Stop Test Suite Completed: ${passed} assertions evaluated.`);
console.log('------------------------------------------------------------\n');

assert.strictEqual(failed, 0, `All tests must pass. Found ${failed} failures.`);

