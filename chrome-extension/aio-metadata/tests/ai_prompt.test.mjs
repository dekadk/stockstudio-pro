/**
 * test_ai_prompt.mjs — Comprehensive test suite for AiPrompt.js
 *
 * Verifies:
 * 1. All 7 platforms generate valid prompts with expected target schemas.
 * 2. Adobe Stock prompt includes 21 official categories and non-English language support.
 * 3. Shutterstock switches between 26 Image categories and 19 Video categories.
 * 4. Dreamstime category count toggles (3 pairs for standard, 2 pairs for AI-generated).
 * 5. Platforms without categories (depositphotos, vecteezy, freepik, miricanvas) omit category fields.
 * 6. buildChatPayload omits temperature for strict models (gpt-5.4-mini, o1-preview, o3-mini).
 * 7. buildChatPayload includes temperature for non-strict models (gemini-2.5-flash, ministral-8b, gpt-4o-mini).
 * 8. Payload image URL detail is "low" and base64 prefix normalization is correct.
 * 9. Clean zero-emoji output.
 */

import {
  PLATFORM_CATEGORIES,
  ADOBE_LANGUAGES,
  getPlatformOutputSchema,
  buildPrompt,
  buildChatPayload,
  normalizeBase64Image
} from '../src/services/AiPrompt.js';

let passedTests = 0;
let totalTests = 0;

function assert(condition, message) {
  totalTests++;
  if (condition) {
    passedTests++;
    console.log(`  [PASS] ${message}`);
  } else {
    console.error(`  [FAIL] ${message}`);
    process.exitCode = 1;
  }
}

console.log('--- STARTING AI PROMPT ENGINE TESTS ---');

// Test 1: Category Dictionaries
console.log('\n[TEST GROUP 1] Category Dictionaries');
assert(
  Object.keys(PLATFORM_CATEGORIES.adobestock).length === 21,
  'Adobe Stock has exactly 21 category mappings'
);
assert(
  PLATFORM_CATEGORIES.shutterstock.image.length === 26,
  'Shutterstock image has exactly 26 categories'
);
assert(
  PLATFORM_CATEGORIES.shutterstock.video.length === 19,
  'Shutterstock video has exactly 19 categories'
);
assert(
  Object.keys(PLATFORM_CATEGORIES.dreamstime).length >= 15,
  'Dreamstime has 15 main category trees'
);
assert(
  Object.keys(PLATFORM_CATEGORIES.depositphotos).length === 0,
  'Depositphotos categories are empty'
);
assert(
  Object.keys(PLATFORM_CATEGORIES.vecteezy).length === 0,
  'Vecteezy categories are empty'
);
assert(
  Object.keys(PLATFORM_CATEGORIES.freepik).length === 0,
  'Freepik categories are empty'
);
assert(
  Object.keys(PLATFORM_CATEGORIES.miricanvas).length === 0,
  'MiriCanvas categories are empty'
);
assert(
  Object.keys(PLATFORM_CATEGORIES.yayimages).length === 0,
  'Yay Images categories are empty'
);

// Test 2: Platform Output Schemas
console.log('\n[TEST GROUP 2] Platform Output Schemas');
const platforms = [
  'adobestock',
  'shutterstock',
  'dreamstime',
  'depositphotos',
  'vecteezy',
  'freepik',
  'miricanvas',
  'yayimages'
];

for (const p of platforms) {
  const schema = getPlatformOutputSchema(p);
  assert(
    schema && typeof schema === 'object',
    `Schema for ${p} is a valid object`
  );
  assert(
    Array.isArray(schema.keywords),
    `Schema for ${p} includes keywords array`
  );
}

// Check Adobe Stock schema
const adobeSchema = getPlatformOutputSchema('adobestock');
assert('title' in adobeSchema && 'category' in adobeSchema, 'Adobe Stock schema has title and category');

// Check Shutterstock schema
const ssSchema = getPlatformOutputSchema('shutterstock');
assert('description' in ssSchema && 'category_1' in ssSchema && 'category_2' in ssSchema, 'Shutterstock schema has description, category_1, and category_2');

// Check Dreamstime schemas
const dtNormalSchema = getPlatformOutputSchema('dreamstime', { isAiGenerated: false });
const dtAiSchema = getPlatformOutputSchema('dreamstime', { isAiGenerated: true });
assert(
  Array.isArray(dtNormalSchema.categories) && dtNormalSchema.categories.length === 3,
  'Dreamstime standard schema requires 3 category pairs'
);
assert(
  Array.isArray(dtAiSchema.categories) && dtAiSchema.categories.length === 2,
  'Dreamstime AI-generated schema requires 2 category pairs'
);

// Check platforms without category requirements
for (const p of ['depositphotos', 'vecteezy', 'freepik', 'miricanvas', 'yayimages']) {
  const schema = getPlatformOutputSchema(p);
  const hasCategory = 'category' in schema || 'category_1' in schema || 'categories' in schema;
  assert(!hasCategory, `Platform ${p} schema does NOT contain any category fields`);
}

// Check Yay Images schema specifically has BOTH title and description
const yaySchema = getPlatformOutputSchema('yayimages');
assert('title' in yaySchema && 'description' in yaySchema && 'keywords' in yaySchema, 'Yay Images schema contains title, description, and keywords');

// Check Vecteezy schema specifically has NO description field
const vecteezySchema = getPlatformOutputSchema('vecteezy');
assert(!('description' in vecteezySchema), 'Vecteezy schema does NOT contain description field');
assert('title' in vecteezySchema && 'keywords' in vecteezySchema, 'Vecteezy schema contains title and keywords');

// Check Character Safety Margins in Output Schemas
console.log('\n[TEST GROUP 2B] Character Safety Margins in Schemas');
assert(adobeSchema.title.includes('<=185 characters'), 'Adobe Stock schema title limits to <=185 characters');
assert(vecteezySchema.title.includes('<=185 characters'), 'Vecteezy schema title limits to <=185 characters');
assert(getPlatformOutputSchema('freepik').title.includes('<=90 characters'), 'Freepik schema title limits to <=90 characters');
assert(dtNormalSchema.title.includes('<=125 characters'), 'Dreamstime schema title limits to <=125 characters');
assert(dtNormalSchema.description.includes('<=600 characters'), 'Dreamstime schema description limits to <=600 characters');
assert(dtNormalSchema.keywords[0].includes('90-100'), 'Dreamstime schema keywords instructs 90-100 keywords');
assert(ssSchema.description.includes('<=450 characters'), 'Shutterstock schema description limits to <=450 characters');
assert(getPlatformOutputSchema('depositphotos').description.includes('<=230 characters'), 'Depositphotos schema description limits to <=230 characters');

// Test 3: buildPrompt behavior
console.log('\n[TEST GROUP 3] Prompt Generation & Category Switching');

// Adobe Stock with English and German
const adobePromptEn = buildPrompt({ platformId: 'adobestock', language: 'en' });
assert(
  adobePromptEn.systemPrompt.includes('EXACTLY 80 keywords'),
  'Adobe prompt systemPrompt mandates 80 keywords'
);
assert(
  adobePromptEn.userInstruction.includes('Buildings and Architecture'),
  'Adobe prompt includes official categories'
);
assert(
  adobePromptEn.userInstruction.includes('Language: English'),
  'Adobe English prompt specifies English'
);

const adobePromptDe = buildPrompt({ platformId: 'adobestock', language: 'de' });
assert(
  adobePromptDe.userInstruction.includes('Deutsch (language code: de)'),
  'Adobe German prompt specifies Deutsch language code de'
);

// Shutterstock Image vs Video
const ssPromptImage = buildPrompt({ platformId: 'shutterstock', assetType: 'image' });
const ssPromptVideo = buildPrompt({ platformId: 'shutterstock', assetType: 'video' });
assert(
  ssPromptImage.userInstruction.includes('Vintage') && ssPromptImage.userInstruction.includes('Abstract'),
  'Shutterstock image prompt contains image-only categories (Vintage, Abstract)'
);
assert(
  !ssPromptVideo.userInstruction.includes('- Vintage') && !ssPromptVideo.userInstruction.includes('- Abstract'),
  'Shutterstock video prompt omits image-only categories (Vintage, Abstract)'
);
assert(
  ssPromptVideo.userInstruction.includes('category_1') && ssPromptVideo.userInstruction.includes('category_2'),
  'Shutterstock prompt instructs choosing 2 distinct categories'
);

// Dreamstime standard vs AI-generated
const dtPromptStd = buildPrompt({ platformId: 'dreamstime', isAiGenerated: false });
const dtPromptAi = buildPrompt({ platformId: 'dreamstime', isAiGenerated: true });
assert(
  dtPromptStd.userInstruction.includes('EXACTLY 3 distinct category pairs'),
  'Dreamstime standard prompt requests 3 category pairs'
);
assert(
  dtPromptAi.userInstruction.includes('EXACTLY 2 distinct category pairs'),
  'Dreamstime AI prompt requests 2 category pairs'
);
assert(
  dtPromptStd.systemPrompt.includes('between 90 and 100 keywords'),
  'Dreamstime prompt systemPrompt instructs between 90 and 100 keywords'
);
assert(
  dtPromptAi.userInstruction.includes('- Travel:'),
  'Taxonomy uses official Travel category'
);
assert(
  !dtPromptAi.userInstruction.includes('Illustrations & Clipart: 3D & Computer generated, Generative AI'),
  'Generative AI is excluded from Illustrations & Clipart subcategories for AI assets'
);
assert(
  dtPromptAi.userInstruction.includes('Do NOT select "Generative AI" for Category 1 or Category 2'),
  'Prompt strictly forbids selecting Generative AI in slot 1 and 2'
);
assert(
  dtPromptAi.userInstruction.includes('reserves Category 3'),
  'Prompt explains Category 3 reservation for Generative AI'
);

// Non-category platform
const freepikPrompt = buildPrompt({ platformId: 'freepik' });
assert(
  freepikPrompt.userInstruction.includes('Categories: Not required'),
  'Freepik prompt notes categories are not required'
);

// Keyword Diversity & Balance Rule Verification
console.log('\n[TEST GROUP 3B] Keyword Diversity & Balance Prompt Calibration');
assert(
  adobePromptEn.systemPrompt.includes('KEYWORD DIVERSITY & BALANCE'),
  'Adobe prompt systemPrompt includes KEYWORD DIVERSITY & BALANCE'
);
assert(
  adobePromptEn.systemPrompt.includes('balanced combination of single-word keywords'),
  'Adobe prompt instructs balanced combination of single-word and 2-word phrases'
);
assert(
  adobePromptEn.systemPrompt.includes('NEVER generate exclusively 2-word phrases'),
  'Adobe prompt strictly forbids exclusively 2-word phrases'
);
assert(
  ssPromptImage.systemPrompt.includes('KEYWORD DIVERSITY & BALANCE'),
  'Shutterstock prompt systemPrompt includes KEYWORD DIVERSITY & BALANCE'
);
assert(
  freepikPrompt.systemPrompt.includes('KEYWORD DIVERSITY & BALANCE'),
  'Freepik prompt systemPrompt includes KEYWORD DIVERSITY & BALANCE'
);
assert(
  !dtPromptStd.systemPrompt.includes('KEYWORD DIVERSITY & BALANCE'),
  'Dreamstime prompt omits KEYWORD DIVERSITY & BALANCE in favor of single-word focus'
);
assert(
  dtPromptStd.systemPrompt.includes('For Dreamstime, generate single-word keywords'),
  'Dreamstime prompt instructs single-word keywords focus'
);
assert(
  adobeSchema.keywords[0].includes('balanced mix of single-word and 2-word phrases'),
  'Adobe Stock schema keywords specifies balanced mix'
);
assert(
  ssSchema.keywords[0].includes('balanced mix of single-word and 2-word phrases'),
  'Shutterstock schema keywords specifies balanced mix'
);
assert(
  getPlatformOutputSchema('depositphotos').keywords[0].includes('balanced mix of single-word and 2-word phrases'),
  'Depositphotos schema keywords specifies balanced mix'
);
assert(
  !dtNormalSchema.keywords[0].includes('balanced mix'),
  'Dreamstime schema keywords does NOT require balanced mix (retains single-word target)'
);

// Test 3b: AI Guidance Prompt Injection
console.log('\n[TEST GROUP 3b] AI Guidance Prompt Injection');
const promptWithoutGuidance = buildPrompt({ platformId: 'adobestock' });
assert(
  !promptWithoutGuidance.userInstruction.includes('AI GUIDANCE / CONTRIBUTOR CONTEXT'),
  'Prompt without aiGuidance omits guidance section'
);

const guidanceText = 'isolated on white background, shot at Lempuyangan station Yogyakarta';
const promptWithGuidance = buildPrompt({
  platformId: 'adobestock',
  aiGuidance: guidanceText
});
assert(
  promptWithGuidance.userInstruction.includes('AI GUIDANCE / CONTRIBUTOR CONTEXT:'),
  'Prompt with aiGuidance includes AI GUIDANCE header'
);
assert(
  promptWithGuidance.userInstruction.includes(`"${guidanceText}"`),
  'Prompt with aiGuidance embeds exact contributor guidance text'
);
assert(
  promptWithGuidance.userInstruction.includes('Incorporate this guidance as verified ground-truth context'),
  'Prompt with aiGuidance includes ground-truth instruction'
);

// Test 4: Base64 Normalization
console.log('\n[TEST GROUP 4] Base64 Image Normalization');
const rawBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const prefixedPng = `data:image/png;base64,${rawBase64}`;
const prefixedJpeg = `data:image/jpeg;base64,${rawBase64}`;

assert(normalizeBase64Image(rawBase64) === rawBase64, 'Normalizes raw base64 string unchanged');
assert(normalizeBase64Image(prefixedPng) === rawBase64, 'Strips data:image/png;base64 prefix');
assert(normalizeBase64Image(prefixedJpeg) === rawBase64, 'Strips data:image/jpeg;base64 prefix');

// Test 5: buildChatPayload and Temperature Safety Guards
console.log('\n[TEST GROUP 5] buildChatPayload & Temperature Guards');

// Strict models that must omit temperature
const strictModels = ['gpt-5.4-mini', 'o1-preview', 'o3-mini'];
for (const model of strictModels) {
  const payload = buildChatPayload({
    model,
    systemPrompt: 'System',
    userInstruction: 'User',
    imageBase64: rawBase64,
    temperature: 0.7
  });

  assert(
    !('temperature' in payload),
    `Payload for strict model ${model} correctly OMITS temperature parameter`
  );
  assert(
    payload.max_completion_tokens === 16384,
    `Payload for ${model} has max_completion_tokens: 16384`
  );
}

// Non-strict models that must include temperature
const regularModels = ['gemini-2.5-flash', 'ministral-8b', 'gpt-4o-mini'];
for (const model of regularModels) {
  const payload = buildChatPayload({
    model,
    systemPrompt: 'System',
    userInstruction: 'User',
    imageBase64: rawBase64,
    temperature: 0.7
  });

  assert(
    payload.temperature === 0.7,
    `Payload for model ${model} correctly INCLUDES temperature: 0.7`
  );
}

// Test image formatting in payload
const samplePayload = buildChatPayload({
  model: 'gpt-4o-mini',
  systemPrompt: 'System',
  userInstruction: 'User',
  imageBase64: prefixedPng
});

const userMessage = samplePayload.messages.find(m => m.role === 'user');
const imagePart = userMessage.content.find(c => c.type === 'image_url');
assert(imagePart && imagePart.image_url, 'Payload user message contains image_url block');
assert(imagePart.image_url.detail === 'low', 'Payload image detail is "low"');
assert(
  imagePart.image_url.url === `data:image/jpeg;base64,${rawBase64}`,
  'Payload image URL is formatted as clean data:image/jpeg;base64 URI'
);

// Test summary
console.log('\n--- TEST SUMMARY ---');
console.log(`Total assertions: ${totalTests}`);
console.log(`Passed: ${passedTests}`);
console.log(`Failed: ${totalTests - passedTests}`);

if (passedTests === totalTests) {
  console.log('STATUS: [ALL TESTS PASSED]');
} else {
  console.log('STATUS: [SOME TESTS FAILED]');
  process.exit(1);
}
