import test from 'node:test';
import assert from 'node:assert/strict';

import { parseFilenameContext } from '../src/services/FilenameParser.js';
import { buildPrompt } from '../src/services/AiPrompt.js';
import { sanitizeMetadata } from '../src/services/SanitizerService.js';
import { DEFAULT_CONFIG, StorageService } from '../src/services/StorageService.js';
import { handleGenerateVisionMetadata } from '../src/background/service_worker.js';
import { getUniversalControlsHtml } from '../src/popup/platform_forms.js';
import { AdobeStockAdapter } from '../src/adapters/AdobeStockAdapter.js';
import { ShutterstockAdapter } from '../src/adapters/ShutterstockAdapter.js';
import { FreepikAdapter } from '../src/adapters/FreepikAdapter.js';
import { VecteezyAdapter } from '../src/adapters/VecteezyAdapter.js';
import { DreamstimeAdapter } from '../src/adapters/DreamstimeAdapter.js';
import { DepositphotosAdapter } from '../src/adapters/DepositphotosAdapter.js';
import { MiriCanvasAdapter } from '../src/adapters/MiriCanvasAdapter.js';
import { YayImagesAdapter } from '../src/adapters/YayImagesAdapter.js';

test('FilenameParser extracts meaningful words and strips dates, numbers, extensions, and noise', () => {
  const res1 = parseFilenameContext('2026-11_pattern_parang-diagonal-abstract_01.svg');
  assert.equal(res1.cleanPhrase, 'pattern parang diagonal abstract');
  assert.deepEqual(res1.keywords, ['pattern', 'parang', 'diagonal', 'abstract']);

  const resLeopard = parseFilenameContext('2026-11_pattern_leopard-rosettes-flat_01.eps');
  assert.equal(resLeopard.cleanPhrase, 'pattern leopard rosettes flat');
  assert.deepEqual(resLeopard.keywords, ['pattern', 'leopard', 'rosettes', 'flat']);

  const res2 = parseFilenameContext('E:\\Assets\\cute-purple-wolf-esports-mascot-logo_v2_final_4k.eps');
  assert.deepEqual(res2.keywords, ['cute', 'purple', 'wolf', 'esports', 'mascot', 'logo']);
  assert.ok(!res2.keywords.includes('v2'));
  assert.ok(!res2.keywords.includes('final'));
  assert.ok(!res2.keywords.includes('eps'));

  const res3 = parseFilenameContext('3dGoldenRamadanLanternVectorIsolated.png');
  assert.deepEqual(res3.keywords, ['3d', 'golden', 'ramadan', 'lantern']);
  assert.ok(!res3.keywords.includes('vector'));
  assert.ok(!res3.keywords.includes('isolated'));
});

test('FilenameParser ignores camera codes, UUIDs, hashes, and generic placeholders', () => {
  const noisySamples = [
    'IMG_8492.JPG',
    'DSC00124_edited.jpg',
    'PXL_20261130_091522.mp4',
    'a3f98c12-4b10-4e99-91aa-001122334455.png',
    '0f8a991c4e77b21099ac12.webp',
    'Screenshot 2026-11-30 142210.png',
    'Untitled-1_final_copy.ai',
    'vector-optimized',
    'vector-optimized.eps',
    ''
  ];

  for (const sample of noisySamples) {
    const parsed = parseFilenameContext(sample);
    assert.equal(parsed.cleanPhrase, '', `Expected empty cleanPhrase for "${sample}"`);
    assert.deepEqual(parsed.keywords, [], `Expected empty keywords for "${sample}"`);
  }
});

test('AiPrompt injects FILENAME CONTEXT when ON and omits it when OFF or meaningless', () => {
  const promptOn = buildPrompt({
    platformId: 'adobestock',
    fileName: '2026-11_pattern_leopard-rosettes-flat_01.eps',
    useFilenameContext: true
  });
  assert.ok(promptOn.userInstruction.includes('FILENAME CONTEXT (AUTHORITATIVE SUBJECT FOR TITLE & KEYWORDS)'));
  assert.ok(promptOn.userInstruction.includes('pattern leopard rosettes flat'));

  const promptOff = buildPrompt({
    platformId: 'adobestock',
    fileName: '2026-11_pattern_parang-diagonal-abstract_01.svg',
    useFilenameContext: false
  });
  assert.ok(!promptOff.userInstruction.includes('FILENAME CONTEXT'));

  const promptCamera = buildPrompt({
    platformId: 'adobestock',
    fileName: 'IMG_8492.JPG',
    useFilenameContext: true
  });
  assert.ok(!promptCamera.userInstruction.includes('FILENAME CONTEXT'));
});

test('SanitizerService places filename keywords right after customKeywords without duplicates', () => {
  const rawAiResponse = {
    title: 'Seamless traditional Indonesian parang geometric ornament background',
    category: 'Graphic Resources',
    keywords: ['geometric', 'parang', 'ornament', 'seamless', 'batik', 'ethnic', 'textile', 'fabric']
  };

  const sanitizedOn = sanitizeMetadata(rawAiResponse, {
    platformId: 'adobestock',
    targetKeywordCount: 20,
    customKeywords: ['indonesia', 'heritage'],
    fileName: '2026-11_pattern_parang-diagonal-abstract_01.svg',
    useFilenameContext: true,
    language: 'en'
  });

  // Index 0-1: customKeywords ('indonesia', 'heritage')
  // Index 2-5: filenameKeywords ('pattern', 'parang', 'diagonal', 'abstract')
  // Remainder: deduplicated AI keywords ('geometric', 'ornament', 'seamless', 'batik', ...)
  assert.deepEqual(sanitizedOn.keywords.slice(0, 6), [
    'indonesia',
    'heritage',
    'pattern',
    'parang',
    'diagonal',
    'abstract'
  ]);
  assert.equal(sanitizedOn.keywords.filter(k => k === 'parang').length, 1);

  const sanitizedOff = sanitizeMetadata(rawAiResponse, {
    platformId: 'adobestock',
    targetKeywordCount: 20,
    customKeywords: ['indonesia'],
    fileName: '2026-11_pattern_parang-diagonal-abstract_01.svg',
    useFilenameContext: false,
    language: 'en'
  });
  assert.equal(sanitizedOff.keywords[0], 'indonesia');
  assert.ok(!sanitizedOff.keywords.includes('diagonal'));

  // Non-English Adobe Stock guard: do not prepend raw English filename words into Japanese tag list
  const sanitizedJa = sanitizeMetadata(
    { title: '伝統的な幾何学模様の背景', category: 'Graphic Resources', keywords: ['模様', '幾何学', '背景', '伝統', 'パターン', '装飾', 'デザイン', '抽象'] },
    {
      platformId: 'adobestock',
      targetKeywordCount: 20,
      fileName: '2026-11_pattern_parang-diagonal-abstract_01.svg',
      useFilenameContext: true,
      language: 'ja'
    }
  );
  assert.ok(!sanitizedJa.keywords.includes('diagonal'));
});

test('Storage defaults, Popup form controls, and all 8 Platform Adapters support filename context', () => {
  const platforms = ['adobestock', 'shutterstock', 'freepik', 'vecteezy', 'dreamstime', 'depositphotos', 'miricanvas', 'yayimages'];
  for (const p of platforms) {
    assert.equal(DEFAULT_CONFIG.platformSettings[p].useFilenameContext, true, `Default useFilenameContext should be true on ${p}`);
  }

  const htmlDefault = getUniversalControlsHtml('adobestock', { useFilenameContext: true }).html;
  assert.ok(htmlDefault.includes('id="useFilenameContextToggle" checked'));

  const htmlDisabled = getUniversalControlsHtml('adobestock', { useFilenameContext: false }).html;
  assert.ok(htmlDisabled.includes('id="useFilenameContextToggle" '));
  assert.ok(!htmlDisabled.includes('id="useFilenameContextToggle" checked'));

  // Mock card element with filename selector / img alt for adapter verification
  const makeMockCard = (selectorMatchMap = {}, attrs = {}) => ({
    getAttribute: (name) => attrs[name] || null,
    querySelector: (sel) => {
      for (const [key, val] of Object.entries(selectorMatchMap)) {
        if (sel.includes(key)) return val;
      }
      return null;
    },
    querySelectorAll: () => []
  });

  const mcCard = makeMockCard({
    'CF-3d96': { textContent: 'batik-parang-seamless_01.svg', getAttribute: () => null }
  });
  assert.equal(new MiriCanvasAdapter().getAssetFilename(mcCard), 'batik-parang-seamless_01.svg');

  const dpCard = makeMockCard({
    'itemeditor__name': { textContent: 'cute-mascot-tiger.eps', getAttribute: () => null }
  });
  assert.equal(new DepositphotosAdapter().getAssetFilename(dpCard), 'cute-mascot-tiger.eps');

  const imgAltCard = makeMockCard({
    'img': { getAttribute: (a) => (a === 'alt' ? 'minimalist_geometric_leaf_pattern.svg' : null) }
  });
  assert.equal(new AdobeStockAdapter().getAssetFilename(imgAltCard), 'minimalist_geometric_leaf_pattern.svg');
  assert.equal(new ShutterstockAdapter().getAssetFilename(imgAltCard), 'minimalist_geometric_leaf_pattern.svg');
  assert.equal(new FreepikAdapter().getAssetFilename(imgAltCard), 'minimalist_geometric_leaf_pattern.svg');
  assert.equal(new VecteezyAdapter().getAssetFilename(imgAltCard), 'minimalist_geometric_leaf_pattern.svg');
  assert.equal(new DreamstimeAdapter().getAssetFilename(imgAltCard), 'minimalist_geometric_leaf_pattern.svg');
  assert.equal(new YayImagesAdapter().getAssetFilename(imgAltCard), 'minimalist_geometric_leaf_pattern.svg');

  // Verify AdobeStockAdapter extracts real sidebar Original filename (.eps) even when title/alt says "vector-optimized"
  const prevDoc = globalThis.document;
  try {
    const sidebarDetailLeaf = {
      children: [],
      textContent: 'Original file name: 2026-11_pattern_leopard-rosettes-flat_01.eps',
      getAttribute: () => null
    };
    const taggerPanel = {
      querySelectorAll: () => [sidebarDetailLeaf]
    };
    globalThis.document = {
      querySelector: (sel) => {
        if (sel.includes('asset-title-content-tagger')) return { value: 'vector-optimized' };
        return null;
      },
      querySelectorAll: (sel) => {
        if (sel.includes('mobile-tagger-details')) return [taggerPanel];
        return [];
      }
    };
    const placeholderCard = makeMockCard({
      'img': { getAttribute: (a) => (a === 'alt' ? 'vector-optimized' : null) }
    });
    assert.equal(
      new AdobeStockAdapter().getAssetFilename(placeholderCard),
      '2026-11_pattern_leopard-rosettes-flat_01.eps'
    );
  } finally {
    globalThis.document = prevDoc;
  }
});

test('pickRandomKeyStartOffset selects random starting line and rotates sequentially from that offset', async () => {
  assert.equal(StorageService.pickRandomKeyStartOffset(''), 0);
  assert.equal(StorageService.pickRandomKeyStartOffset('only-one-key'), 0);

  const pool = ['key-1', 'key-2', 'key-3', 'key-4', 'key-5'].join('\n');
  const seenStarts = new Set();
  for (let i = 0; i < 60; i++) {
    const idx = StorageService.pickRandomKeyStartOffset(pool);
    assert.ok(idx >= 0 && idx < 5, `Index ${idx} must be within [0..4]`);
    seenStarts.add(idx);
  }
  assert.ok(seenStarts.size > 1, 'Expected random starting offsets across multiple lines, not always 0');

  // Verify handleGenerateVisionMetadata uses keyIndex (e.g. starting at line #4 = index 3, then wrapping to 4, 0)
  const seenBearers = [];
  const providerConfig = {
    activeProvider: 'openai',
    providers: {
      openai: {
        name: 'OpenAI',
        baseUrl: 'https://api.openai.com/v1',
        apiKey: pool,
        selectedModel: 'gpt-4o-mini'
      }
    }
  };
  for (const offset of [3, 4, 5]) {
    const res = await handleGenerateVisionMetadata(
      {
        payload: { model: 'gpt-4o-mini', messages: [] },
        assetIndex: offset - 3,
        keyIndex: offset,
        providerConfig
      },
      {
        fetchFn: async (_url, opts) => {
          seenBearers.push(opts.headers['Authorization']);
          return {
            ok: true,
            status: 200,
            json: async () => ({ choices: [{ message: { content: '{"title":"ok"}' } }] })
          };
        }
      }
    );
    assert.equal(res.usedKeyIndex, offset % 5);
  }
  assert.deepEqual(seenBearers, ['Bearer key-4', 'Bearer key-5', 'Bearer key-1']);
});
