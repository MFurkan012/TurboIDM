# TurboIDM — Kurulum, Kullanım ve Geliştirici Rehberi

**TurboIDM**, çok parçalı (1–32 kanal) HTTP/HTTPS dosya indirme motoru ile `yt-dlp + FFmpeg` tabanlı yüksek çözünürlüklü video/akış (YouTube, HLS `.m3u8`, DASH `.mpd`) indirme motorunu tek çatı altında birleştiren masaüstü indirme yöneticisidir.

---

## 1. Windows Kurulum ve İlk Başlangıç Adımları

### A) Masaüstü Uygulamasının Kurulumu
1. `TurboIDM Setup 1.0.0.exe` kurulum dosyasını çift tıklayarak çalıştırın.
2. Kurulum dizinini seçip **İleri / Kur** adımlarını tamamlayın. Masaüstü ve Başlat Menüsü kısayolları otomatik oluşturulur.
3. Kurulum tamamlandığında TurboIDM açılır ve sağ alt **Sistem Tepsisi (System Tray)** üzerinde mavi indirme oku simgesiyle hazır bekler.
4. İsterseniz üst araç çubuğundaki **"Başlangıçta Çalıştır"** düğmesini aktif ederek Windows açıldığında uygulamanın pencere göstermeden doğrudan sistem tepsisinde (`--hidden`) başlamasını sağlayabilirsiniz.

### B) Chrome ve Microsoft Edge Uzantısını Etkinleştirme (Geliştirici Modu -> Paketlenmemiş Öğe Yükle)
Kurulum sihirbazı yönetici izniyle çalıştırıldığında uzantı kimliğini (`plcgppilhhehkdhoblacedmgjgpmcnmo`) `ExtensionInstallAllowlist` politikasına ekler ve ilk açılışta kurulum penceresini otomatik açar:

1. TurboIDM ilk açıldığında (veya üst çubuktaki **"Chrome Eklentisi"** butonuna tıkladığınızda) `resources\chrome-extension` klasör yolu otomatik olarak panoya kopyalanır.
2. Açılan pencerede **"chrome://extensions sayfasını aç"** butonuna basın (veya tarayıcı adres çubuğuna `chrome://extensions` / Edge için `edge://extensions` yazıp Enter'a basın).
3. Sağ üst köşedeki **"Geliştirici modu" (Developer mode)** anahtarını **Açık** konuma getirin.
4. Sol üstteki **"Paketlenmemiş öğe yükle" (Load unpacked)** butonuna tıklayın, adres çubuğuna `Ctrl + V` ile kopyalanan `resources\chrome-extension` yolunu yapıştırıp **Klasörü Seç** deyin.
- **Not (Kilitli Uzantı Uyarısı Alanlar İçin):** Tarayıcınızda *"Bu uzantı bilinen bir kaynaktan değil ve bilginiz olmadan eklenmiş olabilir"* uyarısıyla gri/kilitli görünen eski bir kayıt varsa önce yanındaki **"Kaldır" (Remove)** butonuna basın, ardından yukarıdaki **Paketlenmemiş öğe yükle** adımıyla tek seferde kısıtlamasız aktif edin.

---

## 2. macOS (MacBook — Apple Silicon & Intel) Kurulum ve Kullanım Rehberi

### A) `.dmg` Kurulumu
1. `TurboIDM-1.0.0-universal.dmg` dosyasını çift tıklayarak bağlayın.
2. Açılan pencerede **TurboIDM** uygulama simgesini **Applications (Uygulamalar)** klasörüne sürükleyip bırakın.

### B) Apple Gatekeeper ("Kimliği Belirsiz Geliştirici") İzni Verme
Uygulama Apple Developer sertifikasıyla imzalanmadığında ilk açılışta macOS güvenlik uyarısı gösterebilir:
1. Uygulamalar klasöründen **TurboIDM**'yi açmayı deneyin ve çıkan uyarıda **Tamam / Bitti** deyin.
2. **Sistem Ayarları (System Settings) -> Gizlilik ve Güvenlik (Privacy & Security)** menüsüne gidin.
3. Alt kısımdaki **Güvenlik** bölümünde *"TurboIDM engellendi"* mesajının yanındaki **"Yine de Aç" (Open Anyway)** butonuna tıklayın ve Mac parolanız/Touch ID ile onaylayın.

### C) macOS Üzerinde Chrome / Brave / Arc Uzantısını Yükleme
1. TurboIDM üst çubuğundaki **"Chrome Eklentisi"** butonuna tıklayın ve **"Eklenti Klasörünü Aç"** seçeneğine basın (Finder içinde `chrome-extension` klasörü açılır).
2. Tarayıcınızda `chrome://extensions` adresini açıp sağ üstten **Geliştirici modu** anahtarını etkinleştirin.
3. Finder'da açılan `chrome-extension` klasörünü doğrudan `chrome://extensions` sayfasının ortasına **sürükleyip bırakın** (veya *Paketlenmemiş öğe yükle* ile seçin).

---

## 3. Sık Karşılaşılan Sorunlar ve Çözüm Rehberi

### • Chrome / Edge'de Video İndirme İkonu Görünmüyor
- **Uzantı Durumu:** `chrome://extensions` sayfasında **TurboIDM Tarayıcı Entegrasyonu** uzantısının etkin olduğundan emin olun ve video sayfasını yenileyin (`F5`).
- **Hayalet Mod & Tam Ekran:** Video oynatıcının sağ üst köşesindeki mavi indirme ikonu göz yormaması için pasif durumda yarı saydam (`%35` opaklıkta hayalet mod) görünür; fareyi üzerine getirdiğinizde tam kapsüle genişler. Video **Tam Ekran (Fullscreen)** modundayken ikon otomatik gizlenir; tam ekrandan (`Esc`) çıktığınızda tekrar görünür.
- **Arka Plan ve Köprü Portu (`127.0.0.1:17890`):** TurboIDM masaüstü uygulamasının açık (veya sistem tepsisinde çalışır durumda) olduğunu doğrulayın. Uygulama eklentiyle `127.0.0.1:17890` (doluysa `17891–17899`) yerel portu üzerinden haberleşir; güvenlik duvarı yazılımınızın yerel geri döngü (`localhost` / `127.0.0.1`) bağlantılarını engellemediğinden emin olun.

### • Windows SmartScreen ("Windows Bilgisayarınızı Korudu") Uyarısı
- Kurulum `.exe` dosyasını ilk kez çalıştırdığınızda mavi Microsoft Defender SmartScreen penceresi açılırsa, metnin altındaki **"Ek bilgi" (More info)** bağlantısına tıklayın ve beliren **"Yine de çalıştır" (Run anyway)** butonuna basın.

### • İndirme 16 / 32 Kanalda Takılıyor veya Sunucu 403 / 429 Hız Sınırı Veriyor
- Bazı CDN ve dosya sunucuları aynı IP adresinden açılan 32 eşzamanlı bağlantıyı hız sınırı (`HTTP 429 Too Many Requests` veya `403 Forbidden`) olarak algılayabilir.
- TurboIDM akış motoru 32 kanalda `403/429` aldığında otomatik olarak **16 kanala** düşme korumasına sahiptir. Yine de takılma yaşarsanız üst çubuktaki **Parça / Kanal** seçicisinden kanal sayısını **8 Kanal** veya **16 Kanal** olarak düşürüp görevi devam ettirin. Süresi dolan tek kullanımlık linklerde kart üzerindeki **"Adresi Yenile"** butonunu kullanabilirsiniz.

### • YouTube veya Akış (HLS / DASH) Videoları İnmiyor
- TurboIDM sol alt durum panelinde **Akış Motoru: `yt-dlp + FFmpeg ✓`** ibaresinin yeşil göründüğünü kontrol edin.
- Uygulama ilk açılışta `yt-dlp` ikilisini kullanıcı veri klasörüne (`%APPDATA%\electron-idm\bin` veya macOS'ta `~/Library/Application Support/electron-idm/bin`) indirir ve güncel tutar. Antivirüs yazılımınız `yt-dlp.exe` veya `ffmpeg.exe` dosyasını karantinaya alıyorsa bu klasörü antivirüs istisnalarına (dışlamalara) ekleyin.

### • "Mükerrer Dosya Tespit Edildi / Dosya Zaten Mevcut" Uyarısı ve Klasör Değiştirme
- Aynı URL veya aynı dosya adı hedef klasörde zaten mevcutsa TurboIDM sessizce kopya oluşturmak yerine size 3 seçenek sunar:
  - **Mevcut Dosyayı Aç:** İndirmeden diskteki mevcut dosyayı doğrudan açar.
  - **Üzerine Yaz:** Eski dosyayı silip yenisini aynı adla kaydeder.
  - **Yeniden Adlandırarak İndir:** Eski dosyayı koruyarak `dosya (1).uzantı` adıyla indirir.
- Varsayılan olarak dosyalar `Downloads\<Kategori>-TIDM` (`Videolar-TIDM`, `Müzik-TIDM`, `Belgeler-TIDM`, `Sıkıştırılmış-TIDM`, `Programlar-TIDM`, `Genel-TIDM`) alt klasörlerine ayrılır. Sol menüdeki **Kategoriler -> Özelleştir** butonundan veya üst çubuktaki **Klasör** butonundan kayıt konumlarını dilediğiniz gibi değiştirebilirsiniz.

---

## 4. Klasör Yapısı ve Mimari Özeti (Geliştirici Notları)

- `electron/main.js`: Electron ana süreci; ana pencere, sistem tepsisi (`Tray`), bağımsız çerçevesiz **İndirme Dosya Bilgisi** (`540x330`) ve **İndirme Tamamlandı** (`460x230`) pencereleri, başlangıçta çalışma (`--hidden`), Chrome/Edge kayıt defteri tanımlaması ve IPC yöneticisi.
- `electron/preload.js`: `contextIsolation: true` ve `sandbox: true` altında Renderer sürecine güvenli `window.idmApi` köprüsünü sunan önyükleme betiği.
- `electron/engine/downloadEngine.cjs`: Çok parçalı (1–32 kanal) HTTP `Range` indirme motoru, kuyruk yöneticisi, hız sınırlayıcı (Token Bucket), zamanlayıcı (Scheduler), toplu indirme (Batch & Wildcard `*`), adres yenileme ve akıllı mükerrer dosya kontrolü.
- `electron/engine/streamEngine.cjs`: `yt-dlp` ve `FFmpeg` tabanlı HLS/DASH/YouTube analiz ve birleştirme motoru; Netscape çerez aktarımı, `--impersonate`, maskelenmiş manifest çözümleyici, 32 kanal paralel segment indirme ve Windows/macOS (`yt-dlp_macos`) ikili yöneticisi.
- `electron/engine/store.cjs`: `downloads-db.json` üzerinde atomik yazma yapan kalıcı veritabanı, kategori klasör kuralları ve açılışta silinmiş dosya temizleyicisi.
- `electron/trayIcon.cjs` & `scripts/generate-icons.cjs`: Çok katmanlı `assets/icon.ico` (`256..16px`) ve `assets/icon.icns` uygulama/tepsi simgelerini programatik üreten modül.
- `scripts/pack-crx.cjs` & `build/installer.nsh`: `chrome-extension/` klasöründen deterministik RSA-2048 imzalı `build/extension.crx` paketini üreten betik ve NSIS kurulumunda Chrome/Edge uzantı kaydını yapan kurulum betiği.
- `chrome-extension/`: Manifest V3 tarayıcı uzantısı (`background.js` ağ yakalayıcı + sekme tekil kapsül kilidi, `content.js` Shadow DOM hayalet mod kapsülü + tam ekran gizleyici, `popup.html`/`popup.js`).
- `src/App.jsx`: React 19 + Tailwind CSS v4 tabanlı ana arayüz, canlı SVG hız grafiği, detaylı kanal tablosu, zamanlayıcı, toplu indirme ve akıllı uzantı kurulum penceresi.

---

## 5. Derleme ve Paketleme Komutları

> **ÖNEMLİ UYARI:** `npm run dist` komutu çalıştırılmadan önce arka planda veya sistem tepsisinde açık olan **`TurboIDM.exe`** işlemi mutlaka kapatılmalıdır (Sistem tepsisi simgesine sağ tıklayıp **"Tamamen Çıkış Yap (Quit)"** seçin veya terminalde `taskkill /F /IM TurboIDM.exe` çalıştırın). Aksi halde `release\win-unpacked\TurboIDM.exe` dosyası kilitli olacağı için paketleme hata verecektir.

```bash
# Bağımlılıkları yükle
npm install

# Birim ve entegrasyon testlerini çalıştır
npm test

# Simgeleri (.ico/.icns), uzantı paketini (extension.crx) ve Vite üretim arayüzünü derle
npm run build

# Windows kurulum paketini (release\TurboIDM Setup 1.0.0.exe ve Portable) üret
npm run dist

# macOS kurulum paketini (release\TurboIDM-1.0.0-universal.dmg - macOS üzerinde veya GitHub Actions ile) üret
npm run dist:mac
```
