---
name: stockstudio-motion-fx
description: Memasang dan memakai 12 efek realisme bernama (procedural noise, bump, roughness basah/kering, ambient occlusion, directional shadow, subsurface scattering, planar reflection/genangan, Fresnel rim, distance fog, emissive bloom, ACES, depth of field/bokeh) di Motion Studio StockStudio Pro. Use when working on src/motion/sandbox-runtime.ts, skill-prompt.ts, styles-catalog.ts, adding api.fx helpers or motion style presets, fixing blank or dark 3D shader scenes, or when a motion brief asks for a "realistic" look for microstock video.
---

# StockStudio Pro Motion FX

Aturan utama: jangan menulis "bikin realistis". Sebut efeknya satu-satu dan bangun
masing-masing sampai terlihat di layar.

Jawab pengguna dalam Bahasa Indonesia.

## Kapan memakai apa

| Tugas | Bagian |
|---|---|
| Memasang kit efek ke project (sekali saja) | 1. Pasang |
| Menulis atau memperbaiki scene 3D realistis | 2. Pakai efek |
| Menambah efek, preset style, atau mengubah prompt compiler | 3. Mengembangkan |
| Menyiapkan file untuk agensi microstock | 4. Ekspor |

## 1. Pasang

Kalau `src/motion/fx/index.ts` sudah ada (kit versi lama), cukup jalankan `apply.mjs`
(langkah 4). Skrip memperbarui file di `src/motion/fx/` dan `effects-catalog.ts`
(kalau pernah diubah sendiri, bandingkan dulu lewat `git diff`), lalu verifikasi (langkah 6).
Perbaikan manualnya, di `createFullscreenShader` pada `sandbox-runtime.ts`, ganti
`transparent: true,` dengan:

```ts
transparent: !isBg,
blending: isBg ? THREE.CustomBlending : THREE.NormalBlending,
blendSrcAlpha: THREE.OneFactor,
```

1. Pastikan perubahan yang ada sudah di-commit (`git status` bersih). Kalau belum,
   minta pengguna commit dulu.
2. Catat versi `three` di `package.json`. Kit diuji pada 0.160.0, 0.170.0, dan 0.188.0.
3. Catat jumlah error sebelum perubahan: `npx tsc --noEmit`.
4. Dari root project:

   ```bash
   node .agents/skills/stockstudio-motion-fx/scripts/apply.mjs --dry-run
   node .agents/skills/stockstudio-motion-fx/scripts/apply.mjs
   ```

   Skrip memeriksa semua anchor sebelum menulis. Kalau ada satu yang tidak cocok
   (kode sudah berubah), tidak ada file yang disentuh. Dalam kasus itu buka
   `scripts/apply.mjs`: setiap pemanggilan `edit(file, alasan, anchor, pengganti)`
   adalah satu perubahan. Terapkan dengan tangan, sesuaikan dengan kode sekarang,
   lalu salin `references/fx/` ke `src/motion/fx/` dan `references/effects-catalog.ts`
   ke `src/motion/`.
5. Jalankan `npx tsc --noEmit` lagi. Jumlah error tidak boleh bertambah.
6. Verifikasi di browser:

   ```bash
   npm i -D esbuild playwright-core
   node .agents/skills/stockstudio-motion-fx/scripts/verify.mjs
   ```

   Harus 12 baris `PASS`. Buka `motion-fx-verify/golden-hour.png` dan lihat sendiri
   hasilnya, lalu hapus folder `motion-fx-verify` (jangan di-commit).
7. Cari teks UI yang masih menyebut jumlah style `15`. Setelah pemasangan ada 16.
8. Minta pengguna mencoba di aplikasi: pilih style **Golden Hour Realism**, lalu
   Export MP4 dan ProRes 4444. Jalur ekspor belum diuji.

### Yang berubah

Lima bug lama ikut diperbaiki. Jangan kembalikan kode lamanya.

| Gejala | Perbaikan |
|---|---|
| Shader yang memanggil `ssFbm` gagal compile, layar kosong | `fx/shader-header.ts` selalu menyusun header yang lengkap |
| Shader yang mendeklarasikan `varying vec2 vUv` gagal compile | hanya uniform yang belum ada yang ditambahkan |
| Artwork unggahan jadi gelap di 3D (abu 128 menjadi 55) | custom shader memakai tekstur mentah `refShaderTextures` |
| Objek solid tertutup langit, scene berkabut, hanya titik lampu yang tampak | material background memakai `transparent: !isBg` agar digambar sebelum objek |
| Bayangan antar-layer hilang saat `layerOrder` dikirim | multi-pass hanya dipakai kalau urutan track benar-benar diubah |

Tambahan: helper efek di `api.fx`, pilihan `effects` pada prompt compiler, preset
`golden-hour-realism`, dan petunjuk auto untuk kata seperti "realistis" atau "genangan".

## 2. Pakai efek

Kerjakan hanya efek yang dibutuhkan brief, biasanya 4 sampai 7. Style flat (dataviz,
bento, pixel art, dan sejenisnya) tidak perlu efek kecuali diminta.

### 3D

Semua helper dipanggil **sekali di `setup(api)`**, bukan di `renderAt`.
Dua contoh lengkap yang sudah jalan, baca sebelum menulis scene baru:
`references/golden-hour.scene.js` (sore hari) dan `references/pasar-malam.scene.js`
(malam, bokeh, aspal basah, 16:9 / 9:16 / 1:1).

| No | Efek | Cara |
|---|---|---|
| 01 | Procedural Noise | `api.fx.surface("stone" \| "wood" \| "paving", { color, repeat, seed })` mengembalikan material |
| 02 | Bump Mapping | opsi `bump: 1..2`, `groutColor` untuk nat |
| 03 | Roughness Map | opsi `wetness: 0.2..0.6` (basah di sebagian tempat) |
| 04 | Ambient Occlusion | `api.fx.contactShadow(object, { y, size, reach, opacity, parent: groundGroup })`; AO celah nat sudah ada di `surface` |
| 05 | Directional Shadow | `api.fx.sun({ azimuth, elevation, color, intensity, area })` |
| 06 | Subsurface Scattering | `api.fx.leafGeometry(length, width)` + `api.fx.leafMaterial({ color, glowColor, strength })` |
| 07 | Planar Reflection | `const water = api.fx.puddle({ size: [w, d], y, coverage, seed }); groundGroup.add(water)` |
| 08 | Fresnel Rim | `api.fx.rim(objectOrMaterial, { color, power, strength })` |
| 09 | Distance Fog | `api.fx.fog({ color, near, far })` |
| 10 | Emissive Bloom | material `emissive` + `emissiveIntensity: 3..6`, lalu `api.fx.glow(mesh, { strength: 0.45 })` |
| 11 | ACES Tone Mapping | sudah aktif di host; di ShaderMaterial buatan sendiri akhiri dengan `ssAcesFilm(col)` |
| 12 | Depth of Field | `const lens = api.fx.dof({ focus, strength, blur, highlight })`; `lens.focus` boleh diubah di `renderAt` |

Supaya efeknya terbaca:

- Matahari dari belakang agak samping (`azimuth` 140 sampai 225, 180 = tepat di
  belakang objek) dan rendah (`elevation` 15 sampai 30). Cukup satu lampu berbayangan.
- Turunkan `api.scene.environmentIntensity` ke sekitar 0.45 agar bayangan tidak
  pudar (tidak berpengaruh di three 0.160).
- Genangan dan contact shadow masuk ke group layer `background`, bukan ke hero,
  supaya tidak ikut bergerak.
- Kabut hanya terasa kalau ada objek yang benar-benar jauh.
- Glow untuk sumber cahaya kecil saja. Permukaan besar akan membuat frame pucat.
- `userData.ssNoShadow = true` untuk objek jauh yang tidak perlu bayangan.
- Depth of field: `focus` = jarak ke objek utama. Cakram bokeh buatan sendiri diberi
  `userData.ssAfterDof = true` supaya tetap bulat tegas. Titik cahaya pakai quad
  menghadap kamera, bukan `THREE.Points`, agar ukurannya sama di preview, pantulan,
  dan 4K.
- Aspal basah: `api.fx.puddle({ coverage: 0.8, smear: 0.065, strength: 0.6 })`.
- Langit: `createFullscreenShader({ depthBackground: true })`.

Gerakan tetap harus fungsi dari waktu: pakai `api.progress`, `api.tau`, dan
`api.math.hash2`, jangan `Math.random()` atau jam sistem, agar loop mulus dan ekspor
sama dengan preview.

### 2D

Kit `api.fx` di atas hanya untuk 3D. Versi 2D tiap efek ada di kolom `use2d` pada
`src/motion/effects-catalog.ts`.

## 3. Mengembangkan

- Helper baru: buat modul di `src/motion/fx/`, daftarkan di `createRealismKit()`
  (`fx/index.ts`), buang resource-nya di `reset()`, lalu tambahkan cara pakainya ke
  `effects-catalog.ts`. Scene buatan AI tidak bisa `import` dari `three/addons`
  (baris import dibuang), jadi semua harus lewat `api.fx`.
- Checkbox efek di UI: compiler sudah menerima `effects?: MotionEffectId[]` di
  `buildMotionSkillPrompt`, tetapi belum ada UI-nya. Daftar dan label Indonesia ada di
  `MOTION_EFFECTS`.
- Preset baru: tambahkan di `styles-catalog.ts` dengan `previewSpec.starterCode` yang
  sudah dirender dan dilihat.
- Setelah mengubah runtime, jalankan `scripts/verify.mjs` lagi dan cek beberapa style
  lama. Contoh di `verify.mjs` memakai `references/golden-hour.scene.js`, bukan isi
  katalog, jadi perbarui file itu kalau scene presetnya berubah.

## 4. Ekspor untuk microstock

- Adobe Stock menerima video 5 sampai 60 detik; pakai MP4 H.264 atau MOV ProRes.
- Buat objek generik. Tanpa merek, logo, atau bentuk produk yang bisa dikenali
  (contoh: skuter generik, bukan tiruan Vespa).
- Untuk latar transparan pakai ProRes 4444. Kabut sengaja dilewati di mode ini.
- Cek aturan tiap agensi soal konten yang dibuat dengan bantuan AI sebelum upload.

## Batasan yang diketahui

- AO berupa contact shadow dan AO bawaan tekstur, bukan screen-space AO.
- Langit dari fullscreen shader tidak terpantul dengan benar di genangan.
- Kalau pengguna mengubah urutan track 3D, bayangan dan pantulan antar-layer hilang.
- Depth of field menggambar scene sekali lagi untuk data kedalaman. Scene padat bisa
  terasa patah-patah saat preview; ekspor per frame tidak terpengaruh.
- Objek transparan tidak menulis kedalaman, jadi ikut blur sesuai benda di belakangnya.
- Belum diuji di GPU asli maupun di dalam aplikasi Tauri. Di render software, preset
  contoh butuh sekitar 10 detik untuk memuat.
