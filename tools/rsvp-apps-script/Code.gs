/**
 * Penyimpanan RSVP & ucapan undangan Syaif & Sasti (Google Apps Script + Google Sheet).
 *
 * Cara pasang (sekali saja, oleh pemilik Google Sheet):
 *   1. Buka Google Sheet "RSVP Undangan Syaif & Sasti" -> Ekstensi -> Apps Script.
 *   2. Hapus isi Code.gs bawaan, tempel seluruh isi file ini, simpan.
 *   3. Terapkan -> Deployment baru -> jenis "Aplikasi web".
 *        Jalankan sebagai: Saya.  Yang memiliki akses: Siapa saja.
 *   4. Izinkan akses (otorisasi) dengan akun Google pemilik Sheet.
 *   5. Salin "URL aplikasi web" (berakhiran /exec) dan isi ke
 *        js/sinema/cerita.js -> DATA.penyimpanan.apiEndpoint
 *        js/config.js        -> STORAGE.apiEndpoint
 *
 * Kontrak (lihat AGENTS.md bagian 6):
 *   GET  -> [{ name, attendance: "hadir"|"tidak", guests, message, createdAt }]
 *   POST (body teks berisi JSON objek di atas) -> objek tersimpan, atau { error: "..." }
 *   Apps Script selalu menjawab HTTP 200, jadi kegagalan ditandai dengan field "error".
 *
 * Moderasi: isi kolom "Tampilkan" dengan "tidak" untuk menyembunyikan satu ucapan dari web
 * (data tetap ada di Sheet dan tetap dihitung di tab Rekap).
 */

var SHEET_NAME = 'RSVP';
var HEADERS = ['Waktu', 'Nama', 'Kehadiran', 'Jumlah Tamu', 'Ucapan', 'Tampilkan'];
var MAX_NAMA = 50;
var MAX_PESAN = 300;
var MAX_TAMU = 4;           // pilihan terbanyak di formulir (1–4 orang)
var MAX_BARIS = 2000;       // batas total entri (pengaman spam)
var MAX_KIRIM_PER_MENIT = 60;
var CACHE_DETIK = 30;

function doGet() {
  return json_(daftar_());
}

function doPost(e) {
  try {
    var raw = (e && e.postData && e.postData.contents) || '';
    if (raw.length > 5000) return json_({ error: 'Data terlalu besar.' });
    var masuk;
    try { masuk = JSON.parse(raw); } catch (err) { return json_({ error: 'Format data tidak valid.' }); }
    var entri = validasi_(masuk);
    if (entri.error) return json_(entri);

    var cache = CacheService.getScriptCache();
    var menit = 'kirim:' + Math.floor(Date.now() / 60000);
    var jumlah = Number(cache.get(menit) || 0);
    if (jumlah >= MAX_KIRIM_PER_MENIT) return json_({ error: 'Sedang ramai. Silakan coba lagi sebentar.' });
    cache.put(menit, String(jumlah + 1), 120);

    var kunciDuplikat = 'dup:' + Utilities.base64EncodeWebSafe(
      Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, (entri.name + '|' + entri.message).toLowerCase(), Utilities.Charset.UTF_8));
    if (cache.get(kunciDuplikat)) return json_(entri); // kirim ganda (klik dua kali): anggap sukses, tidak dicatat dua kali

    var lock = LockService.getScriptLock();
    if (!lock.tryLock(10000)) return json_({ error: 'Sedang ramai. Silakan coba lagi sebentar.' });
    try {
      var sheet = sheet_();
      if (sheet.getLastRow() - 1 >= MAX_BARIS) return json_({ error: 'Batas ucapan sudah penuh.' });
      var waktu = new Date();
      sheet.appendRow([waktu, aman_(entri.name), entri.attendance, entri.guests, aman_(entri.message), 'ya']);
      cache.put(kunciDuplikat, '1', 600);
      cache.remove('daftar');
      entri.createdAt = waktu.toISOString();
      return json_(entri);
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    return json_({ error: 'Terjadi kesalahan. Silakan coba lagi.' });
  }
}

function validasi_(d) {
  if (!d || typeof d !== 'object') return { error: 'Format data tidak valid.' };
  var name = bersih_(d.name).slice(0, MAX_NAMA);
  var message = bersih_(d.message).slice(0, MAX_PESAN);
  var attendance = d.attendance === 'hadir' ? 'hadir' : (d.attendance === 'tidak' ? 'tidak' : '');
  if (!name) return { error: 'Nama wajib diisi.' };
  if (!attendance) return { error: 'Konfirmasi kehadiran wajib dipilih.' };
  if (!message) return { error: 'Ucapan wajib diisi.' };
  var guests = attendance === 'hadir' ? Math.min(Math.max(parseInt(d.guests, 10) || 1, 1), MAX_TAMU) : 0;
  return { name: name, attendance: attendance, guests: guests, message: message };
}

// Buang karakter kontrol & spasi berlebih
function bersih_(v) {
  return String(v == null ? '' : v).replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, ' ').replace(/[ \t]+/g, ' ').trim();
}

// Cegah teks tamu terbaca sebagai rumus di Sheet (=, +, -, @)
function aman_(t) {
  return /^[=+\-@]/.test(t) ? "'" + t : t;
}

// Buang tanda petik pengaman dari aman_() bila Sheet menyimpannya apa adanya
function tanpaPetik_(v) {
  return String(v).trim().replace(/^'(?=[=+\-@])/, '');
}

function daftar_() {
  var cache = CacheService.getScriptCache();
  var tersimpan = cache.get('daftar');
  if (tersimpan) return JSON.parse(tersimpan);
  var sheet = sheet_();
  var n = sheet.getLastRow() - 1;
  var hasil = [];
  if (n > 0) {
    var baris = sheet.getRange(2, 1, n, HEADERS.length).getValues();
    for (var i = 0; i < baris.length; i++) {
      var b = baris[i];
      if (String(b[5]).trim().toLowerCase() === 'tidak') continue;
      var name = tanpaPetik_(b[1]), message = tanpaPetik_(b[4]);
      if (!name || !message) continue;
      var waktu = b[0] instanceof Date ? b[0] : new Date(b[0]);
      hasil.push({
        name: name.slice(0, MAX_NAMA),
        attendance: String(b[2]).trim().toLowerCase() === 'hadir' ? 'hadir' : 'tidak',
        guests: Number(b[3]) || 0,
        message: message.slice(0, MAX_PESAN),
        createdAt: isNaN(waktu.getTime()) ? '' : waktu.toISOString()
      });
    }
  }
  var teks = JSON.stringify(hasil);
  if (teks.length < 90000) cache.put('daftar', teks, CACHE_DETIK);
  return hasil;
}

function sheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet) sheet = ss.insertSheet(SHEET_NAME);
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(HEADERS);
    sheet.setFrozenRows(1);
    sheet.getRange('B:B').setNumberFormat('@'); // nama & ucapan disimpan sebagai teks apa adanya
    sheet.getRange('E:E').setNumberFormat('@');
  }
  return sheet;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
