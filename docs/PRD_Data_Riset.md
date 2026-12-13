# PRODUCT REQUIREMENTS DOCUMENT (PRD)
## STOCKSTUDIO PRO — DATA RISET

**Version:** 1.0  
**Date:** 3 December 2026  
**Status:** Final Specification for Development  
**Builder:** Google Antigravity  
**Existing Application:** StockStudio Pro  
**Integrated Application:** License Manager

---

# 1. PROJECT OVERVIEW

## 1.1. Background

Data Riset merupakan fitur baru di dalam StockStudio Pro yang berfungsi sebagai pusat pengelolaan, pengolahan, visualisasi, dan analisis data pasar microstock.

Sistem menggunakan data CSV yang disediakan oleh satu provider riset eksternal. Pengguna dapat memperoleh dataset berdasarkan agensi dan kategori tertentu, kemudian mengunggahnya melalui aplikasi License Manager.

Contoh agensi:
- Adobe Stock
- Vecteezy
- Magnific
- Agensi lainnya yang nantinya ditambahkan melalui License Manager.

Contoh kategori:
- Photos
- Video
- Vector
- Illustration
- Background
- Templates
- Icons
- 3D
- Kategori lainnya.

Setelah CSV diunggah dan disimpan melalui License Manager, StockStudio Pro secara otomatis memproses data tersebut menjadi informasi yang terstruktur dan mudah dibaca.

Sistem juga menjalankan analisis AI untuk memahami keyword, mengidentifikasi peluang pasar, dan menghasilkan Opportunity Score.

## 1.2. Main Objective

Membangun pusat intelijen pasar microstock yang mampu:

1. Mengimpor dan mengolah multiple CSV secara otomatis.
2. Membersihkan dan menormalisasi data.
3. Mengidentifikasi keyword yang termasuk Hidden Gems.
4. Menyaring konten pornografi dan seksual eksplisit.
5. Menampilkan data provider secara akurat.
6. Melakukan analisis tambahan menggunakan AI.
7. Menghasilkan Opportunity Score secara adaptif.
8. Menampilkan informasi melalui dashboard, grafik, dan tabel.
9. Mendukung seluruh agensi dan kategori yang diaktifkan melalui License Manager.

## 1.3. Core Philosophy

**Data Provider menyediakan sinyal pasar. StockStudio Pro mengolah dan menganalisis sinyal tersebut.**

StockStudio Pro tidak boleh mengubah atau mengarang data asli provider.

---

# 2. SYSTEM SCOPE

## 2.1. In Scope

- Dynamic Agency Integration.
- Dynamic Category Integration.
- Multiple CSV Processing.
- Automatic Data Processing.
- CSV Parsing and Normalization.
- Duplicate Detection.
- Content Safety Filtering.
- Provider Classification Recognition.
- Basic AI Intelligence.
- Advanced AI Intelligence.
- Adaptive Opportunity Scoring.
- Confidence Scoring.
- Keyword Analysis.
- Market Analysis.
- Dashboard and Data Visualization.
- Automatic Dataset Replacement.
- Local AI Processing.
- Data Import Reporting.

## 2.2. Out of Scope

Fitur berikut tidak termasuk dalam Data Riset:

- Production Planner.
- Production Status Management.
- Asset Generation.
- Asset Upload Management.
- Production Queue.
- Asset Approval Management.
- Stock Portfolio Production Workflow.

Data Riset berfokus pada riset dan analisis pasar, bukan pengelolaan produksi.

---

# 3. LICENSE MANAGER INTEGRATION

## 3.1. Integration Principle

License Manager menjadi pusat konfigurasi agensi, kategori, dan pengelolaan dataset CSV.

StockStudio Pro membaca konfigurasi tersebut secara dinamis.

Tidak boleh ada konfigurasi agensi dan kategori duplikat di StockStudio Pro.

## 3.2. License Manager Workflow

Urutan pengelolaan:

1. Add Agency.
2. Upload Agency Logo.
3. Add Categories.
4. Upload Multiple CSV Files.
5. Save Configuration.

Pengguna dapat melakukan:
- Add Agency.
- Edit Agency.
- Delete Agency.
- Enable / Disable Agency.
- Upload / Replace Agency Logo.
- Add Category.
- Edit Category.
- Delete Category.
- Enable / Disable Category.
- Upload Multiple CSV Files.
- Replace Existing Dataset.

## 3.3. Agency Configuration

Setiap agensi mempunyai:

- Unique Agency ID.
- Agency Name.
- Agency Logo.
- Agency Status.
- Category List.
- Dataset Availability.

Nama dan logo agensi tidak boleh di-hardcode di StockStudio Pro.

## 3.4. Category Configuration

Setiap kategori mempunyai:

- Unique Category ID.
- Category Name.
- Category Status.
- Parent Agency ID.
- Dataset Status.

Kategori bersifat dinamis dan sepenuhnya mengikuti License Manager.

## 3.5. Agency and Category Behavior

| Action | Expected Behavior |
|---|---|
| Agency ON | Agency tersedia di Data Riset |
| Agency OFF | Agency disembunyikan |
| Category ON | Category tersedia |
| Category OFF | Category disembunyikan |
| Add Agency | Agency baru muncul otomatis |
| Add Category | Category baru muncul otomatis |
| Delete Agency | Memerlukan konfirmasi |
| Delete Category | Memerlukan konfirmasi |

Menonaktifkan agency atau category tidak boleh otomatis menghapus dataset.

Penghapusan permanen harus menggunakan konfirmasi dan mengikuti aturan pengelolaan data.

## 3.6. Provider Architecture

Sistem menggunakan satu sumber provider data eksternal.

Pengguna tidak perlu memilih atau menambahkan nama Data Provider setiap kali upload CSV.

Dataset diatur berdasarkan:

**Agency + Category**

Contoh:

- Adobe Stock / Photos.
- Adobe Stock / Vector.
- Vecteezy / Photos.
- Vecteezy / Vector.
- Magnific / Photos.

Satu kategori dapat menerima beberapa CSV dalam satu batch.

---

# 4. DATA INGESTION & CSV PROCESSING

## 4.1. Processing Trigger

Ketika pengguna menyimpan konfigurasi dan multiple CSV melalui License Manager, StockStudio Pro harus mendeteksi dataset baru dan memulai pemrosesan secara otomatis.

Tidak memerlukan tombol Analyze terpisah untuk memulai analisis standar.

## 4.2. Multiple CSV Processing

Seluruh CSV yang diunggah dalam satu konfigurasi Agency + Category dianggap sebagai satu batch.

Sistem harus:

1. Mendeteksi semua file.
2. Membaca setiap file.
3. Mengidentifikasi struktur kolom.
4. Mendeteksi encoding dan delimiter.
5. Melakukan URL decoding.
6. Mengambil keyword dari sumber data.
7. Menormalisasi nilai.
8. Menggabungkan seluruh data.
9. Mendeteksi duplikasi.
10. Mempertahankan nilai asli provider.
11. Menjalankan Content Safety Filter.
12. Menjalankan AI Intelligence.
13. Menyiapkan dashboard.
14. Mengaktifkan dataset baru.

## 4.3. CSV Parser Requirements

Parser wajib mendukung:

- Multiple CSV files.
- UTF-8 dan encoding umum lainnya.
- Comma, semicolon, dan tab delimiter.
- Quoted fields.
- URL encoding.
- Inconsistent quotation marks.
- Missing values.
- Unknown columns.
- Different column names.
- Different provider data structures.

CSV dengan format URL yang mengandung tanda kutip tidak konsisten harus ditangani dengan aman.

Contoh:
`?k="happy+birthday"`

Jangan membuang kolom tambahan atau angka metrik secara diam-diam.

## 4.4. Column Mapping

Sistem harus mampu mengenali kolom berdasarkan nama dan struktur data.

Contoh kemungkinan mapping:

| Data Field | Alternative Names |
|---|---|
| Keyword | keyword, query, search_term |
| URL | link_url, url, search_url |
| Traffic | traffic, traffic_label |
| Classification | type, status, category |
| Demand | demand, demand_score |
| Supply | supply, supply_count |
| Ranking | rank, position, score |

Nama tersebut merupakan contoh pola yang perlu dikenali, bukan asumsi bahwa semua provider menggunakan struktur identik.

Unknown fields harus dipertahankan dalam raw processing layer atau ditampilkan sebagai informasi yang belum dipetakan.

## 4.5. Deduplication

Duplikasi harus diperiksa setelah normalisasi.

Sistem perlu:
- Mengidentifikasi keyword yang sama.
- Mengabaikan perbedaan huruf besar/kecil.
- Membersihkan spasi berlebih.
- Menangani URL encoding.
- Menggabungkan record yang benar-benar ekuivalen.
- Menandai konflik jika nilai metrik berbeda.

Jangan menjumlahkan demand, supply, atau traffic dari record duplikat.

## 4.6. Atomic Dataset Replacement

Dataset baru menggantikan dataset aktif pada kombinasi Agency + Category yang sama.

Aturan:

1. Data baru diunggah.
2. Semua file diproses di staging.
3. Validasi dan filtering dijalankan.
4. AI analysis dijalankan.
5. Database baru disimpan.
6. Dataset baru dinyatakan siap.
7. Dataset aktif digantikan.
8. Dataset lama dihapus.
9. File CSV sementara dibersihkan.

Jika proses gagal, dataset aktif lama harus tetap tersedia.

Dataset sebelumnya tidak dipertahankan sebagai histori.

Dataset agency atau category lainnya tidak boleh ikut terpengaruh.

## 4.7. Lightweight Import Metadata

Sistem boleh mempertahankan informasi operasional sederhana:

- Batch ID.
- Agency ID.
- Category ID.
- Processing Date.
- File Count.
- Total Records.
- Unique Keywords.
- Duplicate Count.
- Allowed Count.
- Blocked Count.
- Review Count.
- Processing Status.

Jangan menyimpan seluruh versi dataset lama.

---

# 5. CONTENT SAFETY & KEYWORD FILTERING

## 5.1. Objective

Mencegah keyword seksual eksplisit dan pornografi masuk ke dataset aktif StockStudio Pro.

Filter aktif untuk semua agensi dan kategori.

## 5.2. Filtering Scope

Kategori yang wajib diblokir:

- Pornographic content.
- Explicit sexual content.
- Explicit sexual services.
- Pornographic material.
- Explicit fetish content.
- Keyword yang secara jelas ditujukan pada konten seksual dewasa.

Filter 21+ hanya difokuskan pada konten seksual dan pornografi.

Alkohol, rokok, vape, perjudian, dan kategori lainnya tidak otomatis diblokir oleh filter ini.

## 5.3. Classification

| Classification | Action |
|---|---|
| Explicit / Pornographic | BLOCK |
| Explicit Sexual Content | BLOCK |
| Ambiguous Sexual Context | REVIEW |
| Medical / Anatomy | ALLOW |
| Sexual Health Education | ALLOW |
| Non-explicit Educational Content | ALLOW |
| Unrelated Safe Content | ALLOW |

## 5.4. Filtering Technology

Gunakan kombinasi:

- Python keyword dictionary.
- Regex pattern matching.
- Unicode normalization.
- URL decoding.
- Context-aware local AI classification.

Mendukung Bahasa Indonesia dan Inggris.

Jangan menggunakan pencocokan substring secara sembarangan.

Istilah medis, anatomi, pendidikan, serta kesehatan reproduksi tidak boleh otomatis diblokir hanya karena mengandung kata tertentu.

## 5.5. Filtering Behavior

BLOCK:
- Tidak masuk dataset aktif.
- Tidak diteruskan ke analisis AI.
- Tidak disimpan dalam database keyword aktif.

REVIEW:
- Tidak masuk dataset aktif sebelum klasifikasi selesai.
- Diproses ulang menggunakan pemeriksaan konteks.
- Jika tetap tidak jelas, dikeluarkan dari dataset aktif.

ALLOW:
- Diteruskan ke seluruh proses berikutnya.

Simpan statistik hasil filtering dan kategori alasan, bukan seluruh keyword terlarang.

---

# 6. PROVIDER DATA CLASSIFICATION

## 6.1. Preserve Original Classification

Klasifikasi dari provider harus dipertahankan.

Contoh:

- Hidden Gem.
- High Traffic.
- Other classifications.

Jangan mengganti label provider menggunakan kesimpulan AI.

## 6.2. Hidden Gem Definition

Dalam StockStudio Pro, Hidden Gem mengikuti definisi provider:

**Low Supply + High Demand.**

Hidden Gem merupakan provider classification, bukan hasil perhitungan internal StockStudio.

## 6.3. Classification Separation

Setiap keyword memiliki dua lapisan klasifikasi:

**Provider Classification**
- Data asli provider.
- Tidak dimodifikasi.
- Menjadi dasar filter Hidden Gems.

**StockStudio Intelligence**
- Topic.
- Subtopic.
- Commercial Intent.
- Asset Category Fit.
- Visual Opportunity.
- Opportunity Score.
- Confidence Score.

---

# 7. AI INTELLIGENCE ENGINE

## 7.1. General Requirements

AI harus otomatis bekerja setelah CSV berhasil diproses dan lolos validasi.

Gunakan local AI sebagai sistem utama.

Tidak boleh ada API AI berbayar sebagai dependency wajib.

## 7.2. Basic Intelligence

Semua keyword yang lolos Content Safety Filter mendapatkan Basic Intelligence.

Output:

- Topic Classification.
- Subtopic Classification.
- Semantic Keyword Grouping.
- Commercial Intent.
- Asset Category Relevance.
- Keyword Relationship.
- Short Analysis Explanation.

## 7.3. Advanced Intelligence

Hidden Gems dan keyword dengan sinyal potensial mendapatkan analisis lebih mendalam.

Output:

- Demand Interpretation.
- Supply Gap Assessment.
- Commercial Opportunity.
- Visual Opportunity.
- Category Fit.
- Production Feasibility.
- Opportunity Score.
- Confidence Score.
- Evidence-based Explanation.

Tidak perlu menganalisis setiap keyword secara mendalam apabila tidak tersedia sinyal atau bukti yang cukup.

## 7.4. AI Technology

Primary:
- Ollama Local AI.
- Sentence Transformers.
- Compatible local embedding models.
- Python-based data processing.

Model yang digunakan harus memiliki lisensi yang mengizinkan penggunaan komersial sesuai tujuan StockStudio Pro.

Pemilihan model dan konfigurasi performa ditentukan setelah Antigravity memeriksa spesifikasi komputer dan struktur aplikasi.

## 7.5. AI Analysis Cache

Simpan hasil analisis aktif agar tidak perlu menjalankan proses AI berulang kali untuk data yang identik.

Cache harus mempertimbangkan:
- Normalized keyword.
- Agency.
- Category.
- Model version.
- Prompt / analysis version.
- Scoring profile version.

Jika konfigurasi analisis berubah, hasil yang sudah tidak kompatibel harus diproses ulang.

---

# 8. OPPORTUNITY SCORING ENGINE

## 8.1. Core Objective

Mengidentifikasi keyword yang memiliki potensi komersial dan visual berdasarkan bukti yang tersedia.

Provider classification, Opportunity Score, dan Confidence Score harus selalu terpisah.

## 8.2. Ranking Method

Ranking dilakukan berdasarkan kombinasi:

**Agency + Category**

Contoh:
- Adobe Stock / Photos.
- Adobe Stock / Vector.
- Vecteezy / Photos.

Tidak membuat satu ranking global yang mencampurkan semua kategori.

## 8.3. Scoring Factors

Enam indikator utama:

1. Demand Strength.
2. Supply Gap.
3. Commercial Intent.
4. Visual Opportunity.
5. Asset Category Fit.
6. Production Feasibility.

Baseline awal dapat menggunakan:

| Indicator | Initial Weight |
|---|---:|
| Demand Strength | 20% |
| Supply Gap | 20% |
| Commercial Intent | 20% |
| Visual Opportunity | 20% |
| Asset Category Fit | 10% |
| Production Feasibility | 10% |
| Total | 100% |

Bobot ini merupakan titik awal. Sistem dapat mengembangkan profile berbeda berdasarkan kategori.

## 8.4. Adaptive Scoring

Adaptive Weight Engine harus bekerja dengan prinsip:

- Bobot konsisten untuk keyword dalam satu kategori.
- Penyesuaian bobot dilakukan pada level scoring profile.
- AI tidak bebas mengubah bobot.
- Tidak melakukan kalibrasi hanya karena ada CSV baru.
- Memerlukan jumlah dan kualitas bukti yang cukup.
- Melakukan backtesting sebelum mengaktifkan bobot baru.
- Memiliki batas perubahan bobot per siklus.
- Menyediakan mekanisme rollback.

Perubahan bobot harus melalui evaluasi sistem.

## 8.5. Missing Data Handling

- Missing data tidak boleh dianggap sebagai nilai nol.
- Sistem hanya menggunakan indikator dengan bukti valid.
- Bobot dapat dinormalisasi untuk indikator yang tersedia.
- Confidence Score harus mencerminkan kekurangan bukti.
- Jika indikator tidak cukup, hasil diberi status Insufficient Data.

## 8.6. Confidence Score

Confidence dihitung terpisah dari Opportunity Score.

Komponen awal:

| Component | Weight |
|---|---:|
| Data Completeness | 40% |
| Source Reliability | 25% |
| Data Freshness | 20% |
| Signal Consistency | 15% |

Confidence bukan probabilitas penjualan.

## 8.7. Initial Opportunity Classification

| Score | Classification |
|---|---|
| 80–100 | High Opportunity |
| 65–79 | Good Opportunity |
| 45–64 | Moderate Opportunity |
| 0–44 | Low Opportunity |

Batas ini dapat dikalibrasi melalui pengujian.

## 8.8. Evidence-Based Explanation

Semua keyword harus mempunyai penjelasan analisis.

Explanation mencakup:

- Topic understanding.
- Commercial context.
- Visual potential.
- Score justification.
- Available evidence.
- Missing evidence.
- Analysis limitations.

AI tidak boleh menyampaikan jumlah penjualan, search volume, atau rasio konversi yang tidak tersedia.

---

# 9. CATEGORY-SPECIFIC INTELLIGENCE

Scoring dan analisis harus menyesuaikan kategori.

Contoh:

**Photos**
- Photography subject.
- Photographic style.
- Commercial usage.
- Composition.
- Visual differentiation.

**Vector**
- Illustration style.
- Design use case.
- Visual consistency.
- Composition.
- Commercial relevance.

**Video**
- Footage type.
- Motion requirements.
- Commercial context.
- Visual relevance.
- Production feasibility.

**Background**
- Pattern.
- Texture.
- Copy space.
- Visual composition.
- Application context.

Kategori lainnya harus dapat memperoleh scoring profile yang sesuai tanpa hardcode yang menghalangi penambahan kategori baru.

---

# 10. USER INTERFACE & UX

## 10.1. Design Principle

Data Riset harus mengikuti identitas visual StockStudio Pro.

Wajib menggunakan:
- Existing color tokens.
- Existing typography.
- Existing UI components.
- Existing spacing system.
- Existing responsive layout conventions.

Tidak membuat design system baru.

Tampilan harus minimalis, mudah dibaca, dan tidak dipenuhi penjelasan latar belakang yang panjang.

## 10.2. Navigation Structure

Data Riset mempunyai tiga navigasi utama:

1. Overview.
2. Keywords.
3. Analysis.

Tidak membuat sidebar bertingkat yang rumit.

## 10.3. Agency Selection

Ketika pengguna membuka menu Data Riset, tampilkan agency cards.

Setiap card menampilkan:
- Agency logo.
- Agency name.
- Active status.
- Available category information.

Agensi dan logo dibaca dari License Manager.

Hanya agensi ON yang ditampilkan.

## 10.4. Category Selection

Setelah memilih agensi, tampilkan kategori yang aktif.

Kategori dibaca secara dinamis dari License Manager.

## 10.5. Overview Dashboard

Komponen:
- Total Keywords.
- Total Hidden Gems.
- Total High Traffic.
- Total Filtered Content.
- Dataset Update Time.
- Processing Status.
- Classification Distribution.

Semua nilai dihitung dari dataset aktual.

Tidak boleh ada dummy data pada production build.

## 10.6. Keywords Page

Menampilkan tabel keyword yang sudah lolos filtering.

Fitur:
- Search.
- Sorting.
- Filtering.
- Pagination.
- Column Visibility.
- Keyword Detail Side Panel.

Primary Filters:
- All.
- Hidden Gems.
- High Traffic.
- Other Classifications.

Suggested Columns:
- Keyword.
- Provider Classification.
- Demand.
- Supply.
- Opportunity Score.
- Confidence.

Jika nilai tidak tersedia, tampilkan N/A.

## 10.7. Keyword Detail

Ketika keyword dipilih, tampilkan panel detail.

Bagian pertama:
Original Provider Data.

Bagian kedua:
StockStudio Intelligence.

Detail analisis:
- Topic.
- Subtopic.
- Commercial Intent.
- Visual Opportunity.
- Asset Category Fit.
- Opportunity Score.
- Confidence Score.
- Score Breakdown.
- Explanation.
- Missing Evidence.

Tidak membuat halaman yang berlebihan untuk satu keyword.

## 10.8. Analysis Page

Komponen visual:
- Provider Classification Distribution.
- Demand Distribution.
- Supply Distribution.
- Demand vs Supply Chart.
- Opportunity Score Distribution.
- Category Analysis.

Tampilkan grafik hanya jika metrik pendukung tersedia.

Tidak membuat angka estimasi terlihat seperti data aktual.

## 10.9. Import Summary

Upload tetap dilakukan melalui License Manager.

StockStudio Pro menampilkan ringkasan setelah proses selesai:

- Files Processed.
- Total Records.
- Unique Keywords.
- Duplicate Records.
- Allowed Records.
- Blocked Records.
- Review Records.
- Processing Time.
- AI Analysis Status.
- Dataset Replacement Status.

Import Summary tidak perlu menjadi navigasi utama.

## 10.10. Safety Report

Informasi filter dapat ditampilkan melalui Import Summary dan ringkasan Overview.

Tidak perlu membuat menu utama khusus untuk Safety Report.

---

# 11. API & INFRASTRUCTURE

## 11.1. Free-First Architecture

Tidak boleh ada API berbayar sebagai dependency wajib.

## 11.2. Required Technology

| Component | Suggested Technology |
|---|---|
| Existing UI | Reuse StockStudio Pro |
| Local Backend | Python / Existing Backend |
| AI Runtime | Ollama |
| Data Processing | Python |
| Database | Existing DB / SQLite |
| Embedding | Sentence Transformers |
| Visual Analytics | Existing Chart Library |
| API Integration | Existing License Manager Interface |

Antigravity harus memprioritaskan teknologi yang sudah digunakan dalam kedua aplikasi.

## 11.3. Optional Data Sources

- GDELT.
- RSS / Atom.
- Google Trends CSV.
- Google Trends API Alpha, jika tersedia dan dapat digunakan tanpa biaya.
- Adobe Stock API, jika memperoleh akses resmi.

Sumber tambahan tidak boleh menjadi dependency wajib.

## 11.4. API Security

- Jangan menaruh API key pada frontend.
- Gunakan environment variables atau secure local storage.
- Jangan mengirim credential License Manager melalui URL.
- Validasi seluruh request internal.
- Jangan mengekspos Ollama local service ke jaringan publik tanpa perlindungan.
- Terapkan batas akses untuk internal API.

---

# 12. DATA MANAGEMENT POLICY

## 12.1. Dataset Lifecycle

Dataset lama tidak disimpan sebagai arsip.

Ketika dataset baru berhasil diproses:
- Dataset aktif sebelumnya dihapus.
- CSV sementara dibersihkan.
- Data baru menjadi dataset aktif.

## 12.2. Data Preservation

Data yang tetap disimpan:
- Dataset terbaru.
- Hasil analisis terbaru.
- Scoring profile aktif.
- Analysis version.
- Minimal import metadata.

Data yang tidak disimpan:
- CSV lama.
- Dataset historis.
- Keyword terblokir secara lengkap.
- File temporary yang sudah tidak diperlukan.

## 12.3. Preserve Internal Configuration

Penghapusan atau penggantian dataset tidak boleh menghapus:
- Agency configuration.
- Category configuration.
- License configuration.
- Active scoring profiles.
- Application settings.

---

# 13. NON-FUNCTIONAL REQUIREMENTS

## 13.1. Reliability

- Jangan menghapus dataset aktif jika dataset pengganti gagal.
- Import harus atomic.
- Error harus dilaporkan dengan jelas.
- Jangan kehilangan data akibat malformed CSV.

## 13.2. Performance

- Gunakan batch processing.
- Gunakan caching.
- Hindari AI inference berulang.
- Gunakan pagination.
- Pisahkan UI processing dari pekerjaan backend yang berat.
- Tampilkan progress status.

Target performa ditentukan setelah Antigravity melakukan pengujian pada hardware aktual.

## 13.3. Scalability

Sistem harus siap menerima:
- Agensi baru.
- Kategori baru.
- File CSV dengan jumlah lebih besar.
- Format CSV berbeda.
- Additional Intelligence Module.

## 13.4. Maintainability

Setiap modul memiliki tanggung jawab yang jelas.

Jangan menempatkan seluruh fungsi CSV, AI, scoring, filtering, dan dashboard dalam satu file besar.

---

# 14. PRE-IMPLEMENTATION DISCOVERY

WAJIB dilakukan sebelum perubahan kode.

Antigravity harus memeriksa:

1. Struktur source code StockStudio Pro.
2. Struktur source code License Manager.
3. Framework dan runtime.
4. Database dan penyimpanan.
5. Existing license architecture.
6. Agency and category configuration.
7. Existing file upload system.
8. Existing internal API / communication mechanism.
9. Existing UI components.
10. Existing design tokens.
11. Existing error handling.
12. Compatibility dengan local AI.

## Discovery Report

Antigravity harus menghasilkan laporan yang menjelaskan:

- Existing Architecture.
- Reusable Components.
- Integration Points.
- Database Changes.
- Required Dependencies.
- Potential Conflicts.
- Proposed Implementation Plan.

Jangan memulai perubahan besar sebelum memeriksa keseluruhan struktur aplikasi.

---

# 15. DEVELOPMENT PRINCIPLE

## EXTEND, DON'T REBUILD

Ketentuan:

- Jangan membangun ulang StockStudio Pro.
- Jangan membangun ulang License Manager.
- Jangan membuat sistem lisensi baru.
- Jangan menduplikasi agency management.
- Jangan membuat upload CSV kedua di StockStudio Pro.
- Jangan mengganti design system yang sudah ada.
- Jangan merusak fitur yang telah berjalan.
- Prioritaskan reusable components dan existing architecture.
- Jangan menambahkan dependency berbayar tanpa persetujuan.

Detail implementasi yang belum ditentukan boleh dipilih Antigravity berdasarkan kondisi nyata source code, sepanjang tidak mengubah keputusan produk pada PRD ini.

---

# 16. ACCEPTANCE CRITERIA

Fitur dianggap memenuhi persyaratan apabila:

### Agency Integration
- [ ] Agency dari License Manager tampil otomatis.
- [ ] Logo agency tampil dengan benar.
- [ ] Agency OFF tidak ditampilkan.
- [ ] Agency baru dapat muncul tanpa perubahan hardcode.

### Category Integration
- [ ] Category mengikuti License Manager.
- [ ] Category OFF tidak ditampilkan.
- [ ] Category baru bisa digunakan secara dinamis.

### CSV Processing
- [ ] Multiple CSV dapat diproses dalam satu batch.
- [ ] CSV parser menangani format umum dan malformed quotation.
- [ ] Keyword diekstrak dengan benar.
- [ ] Duplicate detection bekerja.
- [ ] Original provider classification dipertahankan.
- [ ] Dataset lama hanya dihapus setelah penggantian sukses.

### Content Safety
- [ ] Pornographic content diblokir.
- [ ] Explicit sexual keywords diblokir.
- [ ] Ambiguous content melalui REVIEW.
- [ ] Medical dan educational keywords yang aman tetap diizinkan.
- [ ] Alkohol, rokok, vape, dan perjudian tidak otomatis diblokir oleh filter ini.

### AI Intelligence
- [ ] Semua keyword yang lolos filter mendapatkan Basic Intelligence.
- [ ] Hidden Gems mendapatkan Advanced Intelligence.
- [ ] Penjelasan tersedia untuk semua keyword.
- [ ] Opportunity Score terpisah dari Confidence Score.
- [ ] AI tidak mengarang metrik.
- [ ] Hasil bisa di-cache dan direproduksi sesuai versi model.

### Scoring
- [ ] Ranking berjalan per agency dan category.
- [ ] Missing metrics ditangani dengan benar.
- [ ] Adaptive Weight Engine tidak mengubah bobot pada setiap upload.
- [ ] Kalibrasi membutuhkan evaluasi dan validasi.
- [ ] Scoring profile dapat dikembalikan ke versi sebelumnya.

### UI/UX
- [ ] Mengikuti desain StockStudio Pro.
- [ ] Navigasi hanya Overview, Keywords, Analysis.
- [ ] Informasi mudah dibaca.
- [ ] Dashboard menggunakan data aktual.
- [ ] Chart menyesuaikan metrik yang tersedia.
- [ ] Tidak ada menu upload CSV di StockStudio Pro.

---

# 17. IMPLEMENTATION PHASES

Antigravity melaksanakan secara bertahap.

**Phase 0 — Pre-Implementation Discovery**

Audit kedua aplikasi dan membuat Integration Report.

**Phase 1 — Agency & Category Integration**

Menghubungkan konfigurasi License Manager dengan Data Riset.

**Phase 2 — CSV Processing Engine**

Membangun parser, normalizer, deduplication, dan dataset replacement.

**Phase 3 — Content Safety Engine**

Implementasi pornographic dan explicit sexual content filtering.

**Phase 4 — Basic AI Intelligence**

Analisis otomatis semua keyword.

**Phase 5 — Adaptive Scoring & Advanced Intelligence**

Opportunity Score, Confidence, dan Explanation Engine.

**Phase 6 — Data Riset UI**

Overview, Keywords, Analysis, dan Keyword Detail.

**Phase 7 — Testing & Verification**

Menjalankan integration tests, data tests, scoring tests, AI tests, dan regression tests.

Setiap phase harus memiliki verifikasi sebelum melanjutkan ke fase berikutnya.

---

# 18. FINAL PRODUCT DEFINITION

Data Riset adalah modul intelijen pasar microstock di dalam StockStudio Pro.

Modul ini menerima data melalui License Manager, memprosesnya secara otomatis, membersihkan keyword, menyaring konten seksual eksplisit, mempertahankan klasifikasi asli provider, dan menjalankan dua tingkat AI Intelligence.

Hasilnya disajikan melalui dashboard sederhana dengan tiga navigasi utama: Overview, Keywords, dan Analysis.

StockStudio Pro harus dapat menjelaskan potensi setiap keyword melalui Opportunity Score, Confidence Score, dan evidence-based explanation.

Sistem menggunakan arsitektur Free-First dan Local AI tanpa ketergantungan wajib pada API berbayar.

**CORE PRINCIPLE:**

"Convert Raw Microstock Research Data into Clear, Structured, and Actionable Market Intelligence."

---

**END OF PRD — VERSION 1.0**
