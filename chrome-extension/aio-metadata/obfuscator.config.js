/**
 * obfuscator.config.js — StockStudio Pro AIO Metadata Obfuscation Configuration
 *
 * Configured specifically for Chromium Manifest V3 compatibility:
 * - disableConsoleOutput: false -> Preserves all developer and user activity logs.
 * - debugProtection: false -> Prevents DevTools freezing / infinite debugger loops.
 * - renameGlobals: false -> Protects Chrome Extensions API (chrome.*, window.*, document.*).
 * - selfDefending: false -> Guarantees ServiceWorker V3 background environment stability.
 * - stringArray & controlFlowFlattening -> Maximum protection for prompts, selectors, and business logic.
 */

export default {
  compact: true,
  controlFlowFlattening: true,
  controlFlowFlatteningThreshold: 0.75,
  deadCodeInjection: false,
  debugProtection: false,
  debugProtectionInterval: 0,
  disableConsoleOutput: false,
  identifierNamesGenerator: 'hexadecimal',
  log: false,
  numbersToExpressions: true,
  renameGlobals: false,
  selfDefending: false,
  simplify: true,
  splitStrings: true,
  splitStringsChunkLength: 10,
  stringArray: true,
  stringArrayCallsTransform: true,
  stringArrayCallsTransformThreshold: 0.75,
  stringArrayEncoding: ['base64'],
  stringArrayIndexShift: true,
  stringArrayRotate: true,
  stringArrayShuffle: true,
  stringArrayWrappersCount: 2,
  stringArrayWrappersChainedCalls: true,
  stringArrayWrappersParametersMaxCount: 4,
  stringArrayWrappersType: 'function',
  stringArrayThreshold: 0.75,
  target: 'browser',
  transformObjectKeys: true,
  unicodeEscapeSequence: false
};
