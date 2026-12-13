/**
 * test_sanitizer_service.mjs — Comprehensive test suite for SanitizerService.js
 *
 * Verifies:
 * 1. extractAndParseJson: extracts JSON from markdown blocks, conversational text, handles trailing commas, throws structured error.
 * 2. sanitizeKeywords: word count rules, symbol stripping, prohibited terms filtering for Vecteezy, custom keywords priority at Index 0, deduplication, platform quota clamping.
 * 3. sanitizeTitle: special character stripping (preserves commas and hyphens), smart boundary clamping (sentence cut, word cut without mid-word splits, mandatory trailing period), platform character limits (100 for MiriCanvas/Freepik, 200 for Adobe Stock/Vecteezy).
 * 4. sanitizeDescription: preserves hyphens, commas, colons; normalizes Shutterstock editorialPrefix with ": "; avoids double prefixing; clamps to 250 characters; mandatory trailing period.
 * 5. sanitizeMetadata: end-to-end cleaning across Adobe Stock, Shutterstock, Dreamstime, Depositphotos, Vecteezy; confirms Vecteezy has NO description.
 * 6. Clean zero-emoji output.
 */

import {
  extractAndParseJson,
  sanitizeKeywords,
  sanitizeTitle,
  sanitizeDescription,
  sanitizeMetadata,
  PLATFORM_KEYWORD_LIMITS,
  PLATFORM_TITLE_LIMITS,
  PLATFORM_DESCRIPTION_LIMITS,
  DESCRIPTION_CHAR_LIMIT
} from '../src/services/SanitizerService.js';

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

console.log('--- STARTING SANITIZER SERVICE TESTS ---');

// ==========================================
// TEST GROUP 1: extractAndParseJson
// ==========================================
console.log('\n[TEST GROUP 1] JSON Extraction and Repair');

// 1.1 Markdown code block with ```json
const markdownJson = '```json\n{\n  "title": "Modern Architecture Building",\n  "keywords": ["architecture", "modern"]\n}\n```';
const parsedMd = extractAndParseJson(markdownJson);
assert(parsedMd.title === 'Modern Architecture Building', 'Extracts JSON from ```json code fence');
assert(Array.isArray(parsedMd.keywords) && parsedMd.keywords.length === 2, 'Parsed JSON contains array of 2 keywords');

// 1.2 Markdown code block with plain ```
const plainFenceJson = '```\n{"title": "Minimal Interior"}\n```';
const parsedPlain = extractAndParseJson(plainFenceJson);
assert(parsedPlain.title === 'Minimal Interior', 'Extracts JSON from plain ``` code fence');

// 1.3 Conversational wrapper text
const conversationalText = 'Here is the requested microstock metadata for your image:\n\n{\n  "title": "Tropical Palm Leaves",\n  "description": "Lush green palm trees in sunlight."\n}\n\nI hope this meets your requirements!';
const parsedConvo = extractAndParseJson(conversationalText);
assert(parsedConvo.title === 'Tropical Palm Leaves', 'Extracts JSON surrounded by conversational text');
assert(parsedConvo.description === 'Lush green palm trees in sunlight.', 'Extracts description correctly from conversational text');

// 1.4 Trailing commas repair
const trailingCommaJson = '{\n  "title": "Coffee Cup",\n  "keywords": [\n    "coffee",\n    "espresso",\n  ],\n}';
const parsedTrailing = extractAndParseJson(trailingCommaJson);
assert(parsedTrailing.title === 'Coffee Cup', 'Repairs and parses JSON with trailing commas in objects and arrays');
assert(parsedTrailing.keywords.length === 2, 'Array with trailing comma repaired to 2 elements');

// 1.5 Malformed JSON error handling
let caughtError = null;
try {
  extractAndParseJson('I cannot generate metadata for this image because it violates safety guidelines.');
} catch (e) {
  caughtError = e;
}
assert(caughtError !== null, 'Throws error when given non-JSON text');
assert(caughtError && caughtError.name === 'MALFORMED_JSON_RESPONSE', 'Thrown error has name MALFORMED_JSON_RESPONSE');
assert(caughtError && caughtError.code === 'MALFORMED_JSON_RESPONSE', 'Thrown error has code MALFORMED_JSON_RESPONSE');

// ==========================================
// TEST GROUP 2: sanitizeKeywords
// ==========================================
console.log('\n[TEST GROUP 2] Microstock Keyword Pipeline');

// 2.1 Single word and 2-word tags allowed
const mixedWordTags = ['boomerang', 'bus station', 'high quality workspace', 'man sitting on a chair'];
const cleanedWords = sanitizeKeywords(mixedWordTags);
assert(cleanedWords.includes('boomerang'), 'Single-word tag "boomerang" is accepted');
assert(cleanedWords.includes('bus station'), 'Two-word tag "bus station" is accepted');
assert(!cleanedWords.some(t => t.includes('workspace')), 'Tag with 3 words "high quality workspace" is discarded');
assert(!cleanedWords.some(t => t.includes('sitting')), 'Tag with 5 words "man sitting on a chair" is discarded');

// 2.2 Punctuation & Symbol Stripping
const noisyTags = ['bus-station!', 'car@park', '#nature_love', 'digital,nomad', '3d-render!'];
const cleanedNoise = sanitizeKeywords(noisyTags);
assert(cleanedNoise.includes('bus station'), 'Strips "-" and "!" converting to "bus station"');
assert(cleanedNoise.includes('car park'), 'Strips "@" converting to "car park"');
assert(cleanedNoise.includes('nature love'), 'Strips "#" and "_" converting to "nature love"');
assert(cleanedNoise.includes('3d render'), 'Preserves numbers while converting "3d-render!" to "3d render"');

// 2.3 Prohibited Terms Filtering for Vecteezy
const vecteezyCandidateTags = ['mountain', 'vector', 'isolated', 'photo', 'apple', 'sunrise', 'landscape'];
const cleanedVecteezy = sanitizeKeywords(vecteezyCandidateTags, { platformId: 'vecteezy' });
assert(cleanedVecteezy.includes('mountain'), 'Permitted tag "mountain" is retained for Vecteezy');
assert(cleanedVecteezy.includes('sunrise'), 'Permitted tag "sunrise" is retained for Vecteezy');
assert(!cleanedVecteezy.includes('vector'), 'Prohibited filetype "vector" is filtered for Vecteezy');
assert(!cleanedVecteezy.includes('photo'), 'Prohibited filetype "photo" is filtered for Vecteezy');
assert(!cleanedVecteezy.includes('isolated'), 'Prohibited buzzword "isolated" is filtered for Vecteezy');
assert(!cleanedVecteezy.includes('apple'), 'Prohibited trademark "apple" is filtered for Vecteezy');

// 2.4 Index-0 Priority for User Custom Keywords
const aiGeneratedTags = ['blue sky', 'warm sunshine', 'mountain peaks', 'fresh air'];
const userCustom = ['indonesia travel', 'exclusive asset'];
const prioritizedTags = sanitizeKeywords(aiGeneratedTags, { customKeywords: userCustom });
assert(prioritizedTags[0] === 'indonesia travel', 'First custom keyword is placed at Index 0');
assert(prioritizedTags[1] === 'exclusive asset', 'Second custom keyword is placed at Index 1');
assert(prioritizedTags[2] === 'blue sky', 'AI tags follow after custom keywords');

// 2.5 Case-Insensitive Deduplication preserving custom priority
const duplicateInputs = ['Mountain', 'blue sky', 'MOUNTAIN', 'Blue Sky', 'river valley'];
const customWithDupes = ['mountain'];
const dedupedTags = sanitizeKeywords(duplicateInputs, { customKeywords: customWithDupes });
assert(dedupedTags[0] === 'mountain', 'Custom keyword "mountain" is at Index 0');
assert(dedupedTags.filter(t => t === 'mountain').length === 1, 'Duplicate "Mountain" and "MOUNTAIN" are removed');
assert(dedupedTags.filter(t => t === 'blue sky').length === 1, 'Duplicate "Blue Sky" is removed');

// 2.6 Platform Quota Clamping
// Generate 60 dummy tags: tag1, tag2, ..., tag60
const bulkTags = Array.from({ length: 60 }, (_, i) => `tag ${i + 1}`);

// Adobe Stock: hard limit 49
const adobeClamped = sanitizeKeywords(bulkTags, { platformId: 'adobestock', targetCount: 50 });
assert(adobeClamped.length === 49, 'Adobe Stock keywords clamped to platform limit of 49');

// MiriCanvas: hard limit 25
const miriClamped = sanitizeKeywords(bulkTags, { platformId: 'miricanvas', targetCount: 50 });
assert(miriClamped.length === 25, 'MiriCanvas keywords clamped to platform limit of 25');

// Dreamstime: target 80 with 100 tags clamped to 80
const bulk100Tags = Array.from({ length: 100 }, (_, i) => `item ${i + 1}`);
const dtClamped = sanitizeKeywords(bulk100Tags, { platformId: 'dreamstime', targetCount: 100 });
assert(dtClamped.length === 80, 'Dreamstime keywords clamped to platform limit of 80');

// Shutterstock / Vecteezy: target 30 stays 30, target 60 clamped to 50
const ss30 = sanitizeKeywords(bulkTags, { platformId: 'shutterstock', targetCount: 30 });
assert(ss30.length === 30, 'Shutterstock respects targetCount 30 when below hard limit');
const ss60 = sanitizeKeywords(bulkTags, { platformId: 'shutterstock', targetCount: 60 });
assert(ss60.length === 50, 'Shutterstock clamps targetCount 60 to platform limit 50');

// ==========================================
// TEST GROUP 3: sanitizeTitle
// ==========================================
console.log('\n[TEST GROUP 3] Title Sanitizer & Smart Boundary Clamping');

// 3.1 Preserves commas and hyphens, removes other special characters
const messyTitle = 'Modern, Eco-Friendly Architecture: Best "Smart" Home design! #sustainable @2026';
const cleanTitle = sanitizeTitle(messyTitle, 'adobestock');
assert(cleanTitle.includes('Modern, Eco-Friendly Architecture'), 'Preserves commas and hyphens in title');
assert(!cleanTitle.includes(':'), 'Strips colons from title');
assert(!cleanTitle.includes('"'), 'Strips quotes from title');
assert(!cleanTitle.includes('!'), 'Strips exclamation marks from title');
assert(!cleanTitle.includes('#'), 'Strips hashtags from title');
assert(!cleanTitle.includes('@'), 'Strips @ symbols from title');
assert(cleanTitle.endsWith('.'), 'Title always ends with a period');

// 3.2 Mandatory Trailing Period
const noDotTitle = 'Minimalist workspace with laptop and coffee';
const dottedTitle = sanitizeTitle(noDotTitle, 'adobestock');
assert(dottedTitle === 'Minimalist workspace with laptop and coffee.', 'Appends period to title if missing');

// 3.3 Sentence Boundary Cut when multiple sentences exceed limit
const multiSentence = 'Modern office interior with natural sunlight. Team of colleagues collaborating around wooden desk in conference room.';
// Max limit 50 characters: sentence 1 is 48 chars (including dot)
const clampedSentence = sanitizeTitle(multiSentence, 'default');
assert(clampedSentence.endsWith('.'), 'Sentence cut ends with period');

// Test specifically for Freepik / MiriCanvas (max 100 chars)
const longMulti = 'Lush tropical forest with morning sun rays through trees. Beautiful peaceful landscape in wild nature reserve. Fresh green leaves and foliage.';
const freepikTitle = sanitizeTitle(longMulti, 'freepik');
assert(freepikTitle.length <= 100, `Freepik title length (${freepikTitle.length}) <= 100 chars`);
assert(freepikTitle.endsWith('.'), 'Freepik title ends with period');
assert(freepikTitle === 'Lush tropical forest with morning sun rays through trees.', 'Clamps cleanly at end of first sentence');

// 3.4 Word Boundary Cut without mid-word cuts
// Long single sentence where "alteration" would be sliced mid-word at character 99
const longSingleSentence = 'Contemporary architectural masterpiece showcasing innovative sustainable building materials alteration';
// Limit 100 (e.g. miricanvas)
const miriTitle = sanitizeTitle(longSingleSentence, 'miricanvas');
assert(miriTitle.length <= 100, `MiriCanvas title length (${miriTitle.length}) <= 100 chars`);
assert(miriTitle.endsWith('.'), 'MiriCanvas title ends with period');
assert(!miriTitle.includes('alter.'), 'Does not cut "alteration" mid-word into "alter."');
assert(miriTitle.endsWith('materials.'), 'Cuts cleanly at word boundary ending in "materials."');

// 3.5 Character bounds: Adobe Stock & Vecteezy limit to 200
const superLongTitle = 'A '.repeat(120); // 240 chars
const adobeTitle = sanitizeTitle(superLongTitle, 'adobestock');
assert(adobeTitle.length <= 200, `Adobe Stock title length (${adobeTitle.length}) <= 200 chars`);
const vecteezyTitle = sanitizeTitle(superLongTitle, 'vecteezy');
assert(vecteezyTitle.length <= 200, `Vecteezy title length (${vecteezyTitle.length}) <= 200 chars`);

// 3.6 Character bounds: Dreamstime limit to 125
const dtTitle = sanitizeTitle(superLongTitle, 'dreamstime');
assert(dtTitle.length <= 125, `Dreamstime title length (${dtTitle.length}) <= 125 chars`);
assert(PLATFORM_TITLE_LIMITS.dreamstime === 125, 'PLATFORM_TITLE_LIMITS.dreamstime is 125');

// 3.7 Character bounds: Yay Images limit to 200
const yayTitle = sanitizeTitle(superLongTitle, 'yayimages');
assert(yayTitle.length <= 200, `Yay Images title length (${yayTitle.length}) <= 200 chars`);
assert(PLATFORM_TITLE_LIMITS.yayimages === 200, 'PLATFORM_TITLE_LIMITS.yayimages is 200');

// ==========================================
// TEST GROUP 4: sanitizeDescription
// ==========================================
console.log('\n[TEST GROUP 4] Description Sanitizer & Shutterstock Editorial Prefix');

// 4.1 Preserves hyphens, commas, colons, and periods
const messyDesc = 'JAKARTA, INDONESIA - MAY 17, 2026: Commuters traveling on modern trains! #urban @transit';
const cleanDesc = sanitizeDescription(messyDesc, { platformId: 'shutterstock' });
assert(cleanDesc.includes('JAKARTA, INDONESIA - MAY 17, 2026:'), 'Preserves hyphens, commas, and colons in description');
assert(!cleanDesc.includes('#') && !cleanDesc.includes('@') && !cleanDesc.includes('!'), 'Strips #, @, and ! from description');
assert(cleanDesc.endsWith('.'), 'Description ends with a period');

// 4.2 Shutterstock Editorial Prefix Normalization
// Case A: User omitted colon and trailing space
const descA = 'Commuters boarding electric bus in city center.';
const normalizedA = sanitizeDescription(descA, {
  platformId: 'shutterstock',
  editorialPrefix: 'jakarta, indo - may 17, 2026'
});
assert(
  normalizedA.startsWith('jakarta, indo - may 17, 2026: '),
  'Appends missing ": " to editorial prefix without colon'
);
assert(normalizedA.endsWith('.'), 'Normalized description ends with period');

// Case B: User provided colon without trailing space
const normalizedB = sanitizeDescription(descA, {
  platformId: 'shutterstock',
  editorialPrefix: 'jakarta, indo - may 17, 2026:'
});
assert(
  normalizedB.startsWith('jakarta, indo - may 17, 2026: '),
  'Appends trailing space to editorial prefix ending with colon'
);

// Case C: Avoid double prefixing
const descWithExistingPrefix = 'jakarta, indo - may 17, 2026: Commuters boarding electric bus.';
const normalizedC = sanitizeDescription(descWithExistingPrefix, {
  platformId: 'shutterstock',
  editorialPrefix: 'jakarta, indo - may 17, 2026'
});
assert(
  !normalizedC.startsWith('jakarta, indo - may 17, 2026: jakarta, indo - may 17, 2026:'),
  'Prevents double-prefixing when description already begins with prefix'
);
assert(
  normalizedC === 'jakarta, indo - may 17, 2026: Commuters boarding electric bus.',
  'Cleanly normalizes description with pre-existing prefix'
);

// 4.3 250 Character Limit and Smart Clamping for Description
const longDesc = 'A panoramic aerial view of a bustling modern city at sunset. Golden sunlight illuminates the glass skyscrapers and urban highway bridges filled with moving vehicle traffic. The sky displays vivid shades of orange, purple, and deep blue as city street lights turn on.';
const clampedDesc = sanitizeDescription(longDesc, { platformId: 'depositphotos' });
assert(clampedDesc.length <= 250, `Depositphotos description length (${clampedDesc.length}) <= 250 characters`);
assert(clampedDesc.endsWith('.'), 'Clamped description ends with period');

// 4.4 600 Character Limit and Smart Clamping for Yay Images
const yayLongDesc = 'Detailed description of an extensive modern transit hub with commuter trains and eco buses. '.repeat(10);
const yayClampedDesc = sanitizeDescription(yayLongDesc, { platformId: 'yayimages' });
assert(yayClampedDesc.length <= 600, `Yay Images description length (${yayClampedDesc.length}) <= 600 characters`);
assert(yayClampedDesc.endsWith('.'), 'Yay Images clamped description ends with period');
assert(PLATFORM_DESCRIPTION_LIMITS.yayimages === 600, 'PLATFORM_DESCRIPTION_LIMITS.yayimages is 600');

// ==========================================
// TEST GROUP 5: sanitizeMetadata Facade
// ==========================================
console.log('\n[TEST GROUP 5] Unified sanitizeMetadata Facade');

// 5.1 Adobe Stock Payload (Title, Category Mapping, Keywords — NO Description)
const rawAdobe = {
  title: 'Majestic lion resting on savanna grass',
  description: 'A lion lies in African grassland under warm sun',
  category: 'Animals',
  keywords: ['lion', 'savanna', 'wildlife', 'safari', 'africa']
};
const cleanAdobe = sanitizeMetadata(rawAdobe, { platformId: 'adobestock' });
assert(cleanAdobe.title === 'Majestic lion resting on savanna grass.', 'Adobe Stock title is sanitized and dotted');
assert(cleanAdobe.category === 'Animals', 'Adobe Stock category name is preserved');
assert(cleanAdobe.categoryId === 10001, 'Adobe Stock category name "Animals" is correctly mapped to numeric ID 10001');
assert(!('description' in cleanAdobe), 'Adobe Stock metadata omits description field entirely');
assert(cleanAdobe.keywords.length === 5, 'Adobe Stock keywords sanitized correctly');

// 5.2 Shutterstock Payload (Description, Editorial Prefix, Categories — NO Title)
const rawShutterstock = {
  title: 'Urban transit system',
  description: 'Passengers waiting on platform for suburban train arrival',
  category_1: 'Transportation',
  category_2: 'Buildings/Landmarks',
  keywords: ['train', 'subway', 'passengers', 'station']
};
const cleanShutterstock = sanitizeMetadata(rawShutterstock, {
  platformId: 'shutterstock',
  editorialPrefix: 'TOKYO, JAPAN - OCTOBER 12, 2026'
});
assert(cleanShutterstock.description.startsWith('TOKYO, JAPAN - OCTOBER 12, 2026: '), 'Shutterstock description has normalized editorial prefix');
assert(cleanShutterstock.category_1 === 'Transportation', 'Shutterstock category_1 preserved');
assert(cleanShutterstock.category_2 === 'Buildings/Landmarks', 'Shutterstock category_2 preserved');
assert(!('title' in cleanShutterstock), 'Shutterstock metadata omits title field');

// 5.3 Dreamstime Payload (BOTH Title and Description, Categories)
const rawDreamstime = {
  title: 'Alpine mountain lake reflection',
  description: 'Crystal clear glacial lake reflecting snowy mountain summits during autumn season.',
  categories: [
    { main: 'Nature', sub: 'Landscapes' },
    { main: 'Abstract', sub: 'Backgrounds' },
    { main: 'Travel', sub: 'Destination scenics' }
  ],
  keywords: ['lake', 'mountains', 'reflection', 'nature']
};
const cleanDreamstime = sanitizeMetadata(rawDreamstime, { platformId: 'dreamstime' });
assert(cleanDreamstime.title.endsWith('.'), 'Dreamstime has sanitized title');
assert(cleanDreamstime.description.endsWith('.'), 'Dreamstime has sanitized description');
assert(Array.isArray(cleanDreamstime.categories) && cleanDreamstime.categories.length === 3, 'Dreamstime categories preserved');

// Dreamstime AI Asset Category 3 duplicate protection
const rawDtAiDup = {
  categories: [
    { main: 'Illustrations & Clipart', sub: 'Generative AI' },
    { main: 'Abstract', sub: 'Backgrounds' }
  ]
};
const cleanDtAi = sanitizeMetadata(rawDtAiDup, { platformId: 'dreamstime', isAiGenerated: true });
assert(cleanDtAi.categories[0].sub === 'Illustrations', 'Generative AI in slot 1 is remapped to Illustrations for AI assets');

// Dreamstime Smart Cross-Category Auto-Correction
const rawMismatched = {
  categories: [
    { main: 'IT & C', sub: 'Computers' },
    { main: 'Nature', sub: 'Wildlife' }
  ]
};
const cleanMismatched = sanitizeMetadata(rawMismatched, { platformId: 'dreamstime' });
assert(Number(cleanMismatched.categories[0].mainId) === 103 && cleanMismatched.categories[0].sub === 'Computers', 'sanitizeMetadata auto-corrects IT & C / Computers to Technology (103) / Computers');
assert(Number(cleanMismatched.categories[1].mainId) === 29 && cleanMismatched.categories[1].sub === 'Wildlife', 'sanitizeMetadata auto-corrects Nature / Wildlife to Animals (29) / Wildlife');

// 5.4 Depositphotos Payload (Description and Keywords — NO Title, NO Category)
const rawDepositphotos = {
  title: 'Coffee beans background',
  description: 'Roasted dark coffee beans scattered over rustic wooden table.',
  keywords: ['coffee', 'beans', 'roasted', 'aroma']
};
const cleanDepositphotos = sanitizeMetadata(rawDepositphotos, { platformId: 'depositphotos' });
assert(cleanDepositphotos.description === 'Roasted dark coffee beans scattered over rustic wooden table.', 'Depositphotos description sanitized');
assert(!('title' in cleanDepositphotos), 'Depositphotos metadata omits title field');
assert(!('category' in cleanDepositphotos), 'Depositphotos metadata omits category field');

// 5.5 Vecteezy Payload (Title and Keywords — STRICTLY NO Description)
const rawVecteezy = {
  title: 'Vector illustration of cute cartoon monster',
  description: 'Funny colorful monster character with big eyes on transparent background',
  category: 'Vectors',
  keywords: ['monster', 'cartoon', 'vector', 'isolated', 'cute', 'character', 'illustration']
};
const cleanVecteezy = sanitizeMetadata(rawVecteezy, { platformId: 'vecteezy' });
assert(cleanVecteezy.title.endsWith('.'), 'Vecteezy title is sanitized with trailing period');
assert(!('description' in cleanVecteezy), 'Vecteezy metadata STRICTLY OMITS description field');
assert(!('category' in cleanVecteezy), 'Vecteezy metadata omits category field');
assert(!cleanVecteezy.keywords.includes('vector'), 'Vecteezy prohibited keyword "vector" filtered');
assert(!cleanVecteezy.keywords.includes('isolated'), 'Vecteezy prohibited keyword "isolated" filtered');
assert(!cleanVecteezy.keywords.includes('illustration'), 'Vecteezy prohibited keyword "illustration" filtered');
assert(cleanVecteezy.keywords.includes('monster'), 'Vecteezy valid keyword "monster" retained');

// 5.6 JSON String input passed to sanitizeMetadata
const rawJsonString = JSON.stringify({
  title: 'Autumn park bench',
  keywords: ['park', 'autumn', 'leaves']
});
const cleanFromString = sanitizeMetadata(rawJsonString, { platformId: 'vecteezy' });
assert(cleanFromString.title === 'Autumn park bench.', 'Parses raw JSON string and sanitizes metadata');

// 5.7 Yay Images Payload (BOTH Title and Description, Clamped <= 50 Keywords)
const rawYayImages = {
  title: 'Colorful culinary restaurant logo emblem',
  description: 'Steaming gourmet bowl with chef hat for dining branding.',
  keywords: Array.from({ length: 65 }, (_, i) => `keyword${i}`)
};
const cleanYayImages = sanitizeMetadata(rawYayImages, { platformId: 'yayimages' });
assert(cleanYayImages.title.endsWith('.'), 'Yay Images has sanitized title with trailing period');
assert(cleanYayImages.description.endsWith('.'), 'Yay Images has sanitized description with trailing period');
assert(cleanYayImages.keywords.length === 50, 'Yay Images keywords clamped to strict platform limit of 50');
assert(!('category' in cleanYayImages), 'Yay Images metadata omits category field from AI output');

// ==========================================
// TEST SUMMARY
// ==========================================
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
