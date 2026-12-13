/**
 * build.js — Production Build & Obfuscation Pipeline for StockStudio Pro AIO Metadata
 *
 * Workflow (Bundle-First + Obfuscate):
 * 1. Cleans target `dist/` directory.
 * 2. Prepares `LOAD THIS FOLDER/` subfolder inside `dist/` for end-user "Load unpacked" installation.
 * 3. Bundles ES module entry points using esbuild into `LOAD THIS FOLDER/`.
 * 4. Obfuscates bundled JavaScript files with javascript-obfuscator.
 * 5. Copies static extension assets into `LOAD THIS FOLDER/`.
 * 6. Copies distribution metadata (README.md, LICENSE) to `dist/` root.
 * 7. Generates distribution archive (.zip) inside `releases/`.
 */

import fs from 'fs-extra';
import path from 'path';
import { fileURLToPath } from 'url';
import * as esbuild from 'esbuild';
import JavaScriptObfuscator from 'javascript-obfuscator';
import { ZipArchive } from 'archiver';
import obfuscatorConfig from './obfuscator.config.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const rootDir = __dirname;
const srcDir = path.join(rootDir, 'src');
const distDir = path.join(rootDir, 'dist');
const loadFolder = path.join(distDir, 'LOAD THIS FOLDER');
const releasesDir = path.join(rootDir, 'releases');

async function build() {
  console.log('==============================================================');
  console.log('  StockStudio Pro AIO Metadata — Production Build Pipeline    ');
  console.log('==============================================================\n');

  try {
    // 1. Read Version from manifest.json
    const manifestPath = path.join(srcDir, 'manifest.json');
    if (!fs.existsSync(manifestPath)) {
      throw new Error(`manifest.json not found at ${manifestPath}`);
    }
    const manifest = await fs.readJson(manifestPath);
    const version = manifest.version || '1.0.0';
    console.log(`[1/6] Building StockStudio Pro AIO Metadata v${version}...`);

    // 2. Clean & Prepare Directories
    console.log(`[2/6] Cleaning and preparing dist/ & "LOAD THIS FOLDER/"...`);
    await fs.remove(distDir);
    await fs.ensureDir(distDir);
    await fs.ensureDir(loadFolder);
    await fs.ensureDir(releasesDir);
    await fs.ensureDir(path.join(loadFolder, 'background'));
    await fs.ensureDir(path.join(loadFolder, 'popup'));
    await fs.ensureDir(path.join(loadFolder, 'overlay'));
    await fs.ensureDir(path.join(loadFolder, 'content'));

    // 3. Bundle with esbuild directly into LOAD THIS FOLDER
    console.log(`[3/6] Bundling ES modules with esbuild into "LOAD THIS FOLDER/"...`);
    const entryPoints = [
      { in: path.join(srcDir, 'background', 'service_worker.js'), out: 'background/service_worker' },
      { in: path.join(srcDir, 'popup', 'popup.js'), out: 'popup/popup' },
      { in: path.join(srcDir, 'overlay', 'overlay.js'), out: 'overlay/overlay' },
      { in: path.join(srcDir, 'content', 'content_main.js'), out: 'content/content_main' }
    ];

    await esbuild.build({
      entryPoints,
      bundle: true,
      format: 'esm',
      target: 'chrome110',
      outdir: loadFolder,
      platform: 'browser',
      sourcemap: false,
      minify: false,
      logLevel: 'info'
    });
    console.log('  -> Bundling complete. All internal dependencies resolved.');

    // 4. Obfuscate Bundled JavaScript Files
    console.log(`[4/6] Obfuscating JavaScript files with javascript-obfuscator...`);
    const jsFiles = [
      path.join(loadFolder, 'background', 'service_worker.js'),
      path.join(loadFolder, 'popup', 'popup.js'),
      path.join(loadFolder, 'overlay', 'overlay.js'),
      path.join(loadFolder, 'content', 'content_main.js')
    ];

    for (const filePath of jsFiles) {
      if (fs.existsSync(filePath)) {
        const relativePath = path.relative(distDir, filePath);
        console.log(`  -> Obfuscating ${relativePath}...`);
        const rawCode = await fs.readFile(filePath, 'utf8');
        const obfuscated = JavaScriptObfuscator.obfuscate(rawCode, obfuscatorConfig);
        await fs.writeFile(filePath, obfuscated.getObfuscatedCode(), 'utf8');
      }
    }
    console.log('  -> Obfuscation completed successfully.');

    // 5. Copy & Optimize Static Assets into LOAD THIS FOLDER
    console.log(`[5/6] Copying extension assets into "LOAD THIS FOLDER/"...`);
    const distManifest = { ...manifest };
    distManifest.web_accessible_resources = [
      {
        resources: [
          'overlay/*',
          'styles/*',
          'icons/*'
        ],
        matches: [
          '<all_urls>'
        ]
      }
    ];
    await fs.writeJson(path.join(loadFolder, 'manifest.json'), distManifest, { spaces: 2 });
    await fs.copy(path.join(srcDir, 'popup', 'popup.html'), path.join(loadFolder, 'popup', 'popup.html'));
    await fs.copy(path.join(srcDir, 'popup', 'popup.css'), path.join(loadFolder, 'popup', 'popup.css'));
    await fs.copy(path.join(srcDir, 'overlay', 'overlay.css'), path.join(loadFolder, 'overlay', 'overlay.css'));

    if (fs.existsSync(path.join(srcDir, 'styles'))) {
      await fs.copy(path.join(srcDir, 'styles'), path.join(loadFolder, 'styles'));
    }
    if (fs.existsSync(path.join(srcDir, 'icons'))) {
      await fs.copy(path.join(srcDir, 'icons'), path.join(loadFolder, 'icons'));
    }
    console.log('  -> Extension assets successfully placed in "LOAD THIS FOLDER/".');

    // 6. Copy Distribution Documentation & License Notice to dist/ root
    console.log(`[6/6] Copying distribution documentation to dist/ root...`);
    const rootFilesToCopy = [
      'README.md',
      'LICENSE'
    ];

    for (const file of rootFilesToCopy) {
      const srcFile = path.join(rootDir, file);
      if (fs.existsSync(srcFile)) {
        await fs.copy(srcFile, path.join(distDir, file));
        console.log(`  -> Copied ${file} to dist/ root`);
      } else {
        console.warn(`  -> Warning: ${file} not found at ${srcFile}`);
      }
    }

    // 7. Generate Distribution ZIP Archive
    const zipName = `StockStudio-Pro-AIO-Metadata-v${version}.zip`;
    const zipPath = path.join(releasesDir, zipName);

    console.log(`\nCreating release package: ${zipName}...`);

    if (fs.existsSync(zipPath)) await fs.remove(zipPath);

    try {
      await createZipArchive(distDir, zipPath);
      const stats = await fs.stat(zipPath);
      const sizeMb = (stats.size / (1024 * 1024)).toFixed(2);
      console.log(`  -> Release zip created: ${zipPath} (${sizeMb} MB)`);
    } catch (zipErr) {
      console.warn('  -> Note: Archive creation encountered an issue:', zipErr.message);
      console.log(`  -> dist/ directory is ready for manual packaging or "Load unpacked".`);
    }

    console.log('\n==============================================================');
    console.log(`  BUILD SUCCESSFUL: StockStudio Pro AIO Metadata v${version}`);
    console.log(`  - Distribution Root Folder  : ${distDir}`);
    console.log(`  - Unpacked Extension Folder : ${loadFolder}`);
    console.log(`  - Distribution ZIP Archive  : ${zipPath}`);
    console.log('==============================================================\n');

  } catch (err) {
    console.error('\n[BUILD FAILED]:', err);
    process.exit(1);
  }
}

function createZipArchive(sourceDir, destinationZipPath) {
  return new Promise((resolve, reject) => {
    const output = fs.createWriteStream(destinationZipPath);
    const archive = new ZipArchive({
      zlib: { level: 9 }
    });

    output.on('close', () => resolve(archive.pointer()));
    archive.on('warning', (err) => {
      if (err.code === 'ENOENT') {
        console.warn('  -> Archiver warning:', err);
      } else {
        reject(err);
      }
    });
    archive.on('error', (err) => reject(err));

    archive.pipe(output);
    archive.directory(sourceDir, false);
    archive.finalize();
  });
}

build();
