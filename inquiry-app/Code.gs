/**
 * ミスタービュッフェ関西 問い合わせ受付アプリ（社内受付担当向け）
 *
 * 主な関数:
 *   setupMasterData()      初回のみ実行。マスタシートを作成し初期データを書き込む
 *   doGet()                Webアプリ画面を返す（マスタデータを画面に埋め込み、通信待ちをなくす）
 *   getMasterData()        コース・エリア・ドリンク・ルール・よく使うコースを返す
 *   saveInquiry(payload)   画面から呼ばれる。問い合わせ内容を履歴シートへ保存
 *   checkWebsitePrices()   公式サイトの価格・最低注文金額とシートを突き合わせ、差分を通知
 *   installTriggers()      価格チェック（毎週月曜朝）と、シート編集時のキャッシュ削除のトリガーを作成
 *
 * 表示を速くするため、マスタシートの内容はキャッシュ（最大6時間）に置く。
 * シートを編集すると onMasterEdit() がキャッシュを消すので、料金改定はすぐ反映される。
 */

var MASTER_CACHE_KEY = 'masterData_v3';
var POPULAR_DAYS = 90;   // よく使うコースの集計期間（日）
var POPULAR_ROWS = 2000; // 集計で読む履歴の最大行数（新しい順）

var HEADERS = {
  COURSES: ['種別', 'コース名', '税込単価', '税抜単価', '品数', '構成', 'メニュー', 'URL', '掲載', 'カテゴリ'],
  AREAS: ['府県', 'エリア名', 'ケータリング最低注文金額', 'デリバリー最低注文金額'],
  DRINKS: ['種別', 'プラン名', '税込単価', '単位', '備考'],
  INQUIRIES: ['受付日時', '受付者', 'お客様名', '連絡先', '種別', 'コース', '府県', 'エリア', '人数',
    'ドリンク', 'ドリンク数量', '開催日', '合計金額(税込)', '最低注文金額', '判定', '不足額',
    '最低必要人数', '注文締切日', 'メモ'],
  PRICE_CHECK: ['チェック日時', '対象', '項目', 'シートの値', 'サイトの値', 'URL']
};

/* ---------------- Webアプリ ---------------- */

function doGet() {
  var t = HtmlService.createTemplateFromFile('Index');
  // </script> などで埋め込みが壊れないよう < をエスケープ
  t.dataJson = JSON.stringify(getMasterData()).replace(/</g, '\\u003c');
  return t.evaluate()
    .setTitle('ミスタービュッフェ 問い合わせ受付')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/** HTMLテンプレートから別ファイルを読み込む */
function include(name) {
  return HtmlService.createHtmlOutputFromFile(name).getContent();
}

function getMasterData() {
  var ss = getSpreadsheet_();
  var master = readMasterCached_(ss);
  master.popular = countPopularCourses_(ss);
  master.today = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd');
  return master;
}

function readMasterCached_(ss) {
  var cache = CacheService.getScriptCache();
  var hit = cache.get(MASTER_CACHE_KEY);
  if (hit) return JSON.parse(hit);
  var master = readMaster_(ss);
  var json = JSON.stringify(master);
  // キャッシュの上限は1件100KB。超える場合はキャッシュせず毎回シートから読む（動作は同じで少し遅いだけ）
  try {
    if (Utilities.newBlob(json).getBytes().length < 95000) cache.put(MASTER_CACHE_KEY, json, 21600);
  } catch (e) { /* キャッシュできなくても処理は続ける */ }
  return master;
}

function clearMasterCache() {
  CacheService.getScriptCache().remove(MASTER_CACHE_KEY);
}

/** シート編集時（インストール型トリガー）。マスタが変わったらキャッシュを消す */
function onMasterEdit(e) {
  var name = e && e.range ? e.range.getSheet().getName() : '';
  var s = APP_CONFIG.SHEETS;
  if (!name || name === s.COURSES || name === s.AREAS || name === s.DRINKS) clearMasterCache();
}

/** 直近 POPULAR_DAYS 日の問い合わせ履歴から、コースごとの件数を数える */
function countPopularCourses_(ss) {
  var counts = {};
  var sheet = ss.getSheetByName(APP_CONFIG.SHEETS.INQUIRIES);
  if (!sheet || sheet.getLastRow() < 2) return counts;
  var n = Math.min(POPULAR_ROWS, sheet.getLastRow() - 1);
  var since = new Date().getTime() - POPULAR_DAYS * 86400000;
  // 受付日時(A)〜コース(F)
  sheet.getRange(sheet.getLastRow() - n + 1, 1, n, 6).getValues().forEach(function (r) {
    var at = r[0] instanceof Date ? r[0].getTime() : 0;
    if (at < since || !r[5]) return;
    var key = r[4] + '|' + r[5];
    counts[key] = (counts[key] || 0) + 1;
  });
  return counts;
}

/**
 * コースのカテゴリと表示順（公式サイトのシリーズ順）。
 * シートの「カテゴリ」列が空でも、コース名から自動で判定する。
 */
var CATEGORY_ORDER = {
  'ケータリング': ['フィンガーフード', 'クラシック', 'ボリュームキング', 'ラグジュアリー'],
  'デリバリー': ['フィンガーフード', 'ボリュームディッシュ', 'ラグジュアリー']
};
var CATEGORY_ALIASES = {
  'フィンガーフードシリーズ': 'フィンガーフード', 'アヤカミバコ（フィンガーフード）シリーズ': 'フィンガーフード',
  'CLASSICシリーズ': 'クラシック', 'VOLUME KINGシリーズ': 'ボリュームキング',
  'VOLUME DISHシリーズ': 'ボリュームディッシュ', 'LUXURYシリーズ': 'ラグジュアリー'
};

function normalizeCategory_(value, type, name) {
  var v = String(value || '').trim();
  if (v) return CATEGORY_ALIASES[v] || v;
  if (type === 'デリバリー') {
    if (/アヤカミバコ|彩紙箱/.test(name)) return 'フィンガーフード';
    if (/VOLUME DISH/i.test(name)) return 'ボリュームディッシュ';
    return 'ラグジュアリー';
  }
  if (/Finger Food|Pinch|Pop/i.test(name)) return 'フィンガーフード';
  if (/Titan|Dragon|Griffin|Pegasus|Phoenix/i.test(name)) return 'ボリュームキング';
  if (/MAJESTIC|CROWN|IMPERIAL/i.test(name)) return 'ラグジュアリー';
  return 'クラシック';
}

function categoryRank_(c) {
  var typeRank = c.type === 'ケータリング' ? 0 : 1;
  var list = CATEGORY_ORDER[c.type] || [];
  var i = list.indexOf(c.category);
  return typeRank * 1000 + (i < 0 ? 100 : i); // 未登録のカテゴリは最後
}

function readMaster_(ss) {
  var courses = readSheet_(ss, APP_CONFIG.SHEETS.COURSES)
    .filter(function (r) { return r['掲載'] !== false && r['掲載'] !== 'FALSE' && r['コース名']; })
    .map(function (r) {
      return {
        type: String(r['種別']),
        name: String(r['コース名']),
        priceIncl: Number(r['税込単価']),
        priceExcl: Number(r['税抜単価']),
        items: Number(r['品数']),
        spec: String(r['構成'] || ''),
        menu: String(r['メニュー'] || ''),
        url: String(r['URL'] || ''),
        category: normalizeCategory_(r['カテゴリ'], String(r['種別']), String(r['コース名']))
      };
    })
    .map(function (c, row) { c.row = row; return c; })
    // 種別 → カテゴリの決まった順（CATEGORY_ORDER）→ シートの行順 で並べる
    .sort(function (a, b) {
      return categoryRank_(a) - categoryRank_(b) || a.row - b.row;
    });
  var areas = readSheet_(ss, APP_CONFIG.SHEETS.AREAS)
    .filter(function (r) { return r['エリア名']; })
    .map(function (r) {
      return {
        pref: String(r['府県']),
        name: String(r['エリア名']),
        cateringMin: Number(r['ケータリング最低注文金額']),
        deliveryMin: Number(r['デリバリー最低注文金額'])
      };
    });
  var drinks = readSheet_(ss, APP_CONFIG.SHEETS.DRINKS)
    .filter(function (r) { return r['プラン名']; })
    .map(function (r) {
      return {
        type: String(r['種別']),
        name: String(r['プラン名']),
        price: Number(r['税込単価']),
        unit: String(r['単位']),
        note: String(r['備考'] || '')
      };
    });
  return {
    courses: courses,
    areas: areas,
    drinks: drinks,
    rules: APP_CONFIG.RULES
  };
}

function saveInquiry(p) {
  var sheet = ensureSheet_(getSpreadsheet_(), APP_CONFIG.SHEETS.INQUIRIES, HEADERS.INQUIRIES);
  var user = '';
  try { user = Session.getActiveUser().getEmail(); } catch (e) { user = ''; }
  sheet.appendRow([
    new Date(), user, p.customer || '', p.contact || '', p.type, p.course, p.pref, p.area,
    p.persons, p.drink || '', p.drinkQty || '', p.eventDate || '', p.total, p.minAmount,
    p.judgement, p.shortfall, p.minPersons, p.deadline || '', p.memo || ''
  ]);
  return { ok: true, row: sheet.getLastRow() };
}

/* ---------------- 初期セットアップ ---------------- */

function setupMasterData() {
  var ss = getSpreadsheet_();
  writeTable_(ss, APP_CONFIG.SHEETS.COURSES, HEADERS.COURSES,
    SEED_COURSES.map(function (r) { return r.slice(0, 8).concat([true, r[8] || '']); }));
  writeTable_(ss, APP_CONFIG.SHEETS.AREAS, HEADERS.AREAS, SEED_AREAS);
  writeTable_(ss, APP_CONFIG.SHEETS.DRINKS, HEADERS.DRINKS, SEED_DRINKS);
  ensureSheet_(ss, APP_CONFIG.SHEETS.INQUIRIES, HEADERS.INQUIRIES);
  ensureSheet_(ss, APP_CONFIG.SHEETS.PRICE_CHECK, HEADERS.PRICE_CHECK);

  var c = ss.getSheetByName(APP_CONFIG.SHEETS.COURSES);
  c.getRange(2, 3, SEED_COURSES.length, 2).setNumberFormat('#,##0');
  c.getRange(2, 9, SEED_COURSES.length, 1).insertCheckboxes();
  ss.getSheetByName(APP_CONFIG.SHEETS.AREAS).getRange(2, 3, SEED_AREAS.length, 2).setNumberFormat('#,##0');
  clearMasterCache();
  Logger.log('マスタ作成完了: コース%s件 / エリア%s件 / ドリンク%s件',
    SEED_COURSES.length, SEED_AREAS.length, SEED_DRINKS.length);
}

function installTriggers() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    var f = t.getHandlerFunction();
    if (f === 'checkWebsitePrices' || f === 'onMasterEdit') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('checkWebsitePrices').timeBased()
    .onWeekDay(ScriptApp.WeekDay.MONDAY).atHour(8).create();
  ScriptApp.newTrigger('onMasterEdit').forSpreadsheet(getSpreadsheet_()).onEdit().create();
}

/* ---------------- 公式サイトとの価格突き合わせ ---------------- */

function checkWebsitePrices() {
  var ss = getSpreadsheet_();
  var diffs = [];

  readSheet_(ss, APP_CONFIG.SHEETS.COURSES).forEach(function (r) {
    if (!r['URL']) return;
    var site;
    try {
      site = parseCoursePage_(fetchText_(r['URL']));
    } catch (e) {
      diffs.push([r['コース名'], '取得エラー', '', String(e), r['URL']]);
      return;
    }
    if (!site) {
      diffs.push([r['コース名'], '価格表示が見つからない', '', '', r['URL']]);
      return;
    }
    if (site.priceIncl !== Number(r['税込単価'])) diffs.push([r['コース名'], '税込単価', r['税込単価'], site.priceIncl, r['URL']]);
    if (site.priceExcl !== Number(r['税抜単価'])) diffs.push([r['コース名'], '税抜単価', r['税抜単価'], site.priceExcl, r['URL']]);
    if (site.items !== Number(r['品数'])) diffs.push([r['コース名'], '品数', r['品数'], site.items, r['URL']]);
  });

  try {
    var siteAreas = parseAreaPage_(UrlFetchApp.fetch(APP_CONFIG.SITE.AREA_URL).getContentText('UTF-8'));
    var sheetAreas = {};
    readSheet_(ss, APP_CONFIG.SHEETS.AREAS).forEach(function (r) { sheetAreas[r['府県'] + '/' + r['エリア名']] = r; });
    siteAreas.forEach(function (a) {
      var key = a.pref + '/' + a.name;
      var s = sheetAreas[key];
      if (!s) { diffs.push([key, 'エリア追加', '', a.cateringMin + ' / ' + a.deliveryMin, APP_CONFIG.SITE.AREA_URL]); return; }
      if (Number(s['ケータリング最低注文金額']) !== a.cateringMin) diffs.push([key, 'ケータリング最低注文金額', s['ケータリング最低注文金額'], a.cateringMin, APP_CONFIG.SITE.AREA_URL]);
      if (Number(s['デリバリー最低注文金額']) !== a.deliveryMin) diffs.push([key, 'デリバリー最低注文金額', s['デリバリー最低注文金額'], a.deliveryMin, APP_CONFIG.SITE.AREA_URL]);
      delete sheetAreas[key];
    });
    Object.keys(sheetAreas).forEach(function (key) {
      diffs.push([key, 'サイトから消えたエリア', '', '', APP_CONFIG.SITE.AREA_URL]);
    });
  } catch (e) {
    diffs.push(['エリアページ', '取得エラー', '', String(e), APP_CONFIG.SITE.AREA_URL]);
  }

  var log = ensureSheet_(ss, APP_CONFIG.SHEETS.PRICE_CHECK, HEADERS.PRICE_CHECK);
  var now = new Date();
  if (diffs.length === 0) {
    log.appendRow([now, '全件', '差分なし', '', '', '']);
    return 0;
  }
  log.getRange(log.getLastRow() + 1, 1, diffs.length, 6)
    .setValues(diffs.map(function (d) { return [now].concat(d); }));

  if (APP_CONFIG.NOTIFY_EMAILS) {
    MailApp.sendEmail({
      to: APP_CONFIG.NOTIFY_EMAILS,
      subject: '【要確認】公式サイトの価格・最低注文金額に差分が' + diffs.length + '件あります',
      body: diffs.map(function (d) { return '・' + d[0] + ' ' + d[1] + ': シート=' + d[2] + ' / サイト=' + d[3]; }).join('\n') +
        '\n\n確認後、スプレッドシート「' + ss.getName() + '」のマスタを修正してください。\n' + ss.getUrl()
    });
  }
  return diffs.length;
}

function fetchText_(url) {
  return htmlToText_(UrlFetchApp.fetch(url, { followRedirects: true }).getContentText('UTF-8'));
}

function htmlToText_(html) {
  return html
    .replace(/<(script|style|noscript)[^>]*>[\s\S]*?<\/\1>/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&yen;/g, '¥').replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ');
}

/** コース詳細ページのテキストから「全N品 ￥税込 (税抜¥税抜)」を取り出す */
function parseCoursePage_(text) {
  var m = text.match(/全\s*(\d+)\s*品\s*￥\s*([\d,]+)\s*\(\s*税抜\s*[¥￥]\s*([\d,]+)\s*\)/);
  if (!m) return null;
  return {
    items: Number(m[1]),
    priceIncl: Number(m[2].replace(/,/g, '')),
    priceExcl: Number(m[3].replace(/,/g, ''))
  };
}

/** 対応エリアページのHTMLから府県別の最低注文金額を取り出す */
function parseAreaPage_(html) {
  var result = [];
  var parts = html.split(/(\S+?)\s*エリア別最低注文金額/);
  // split の結果: [前置き, 府県1, 本文1, 府県2, 本文2, ...]
  for (var i = 1; i < parts.length; i += 2) {
    var pref = parts[i].replace(/<[^>]+>/g, '').replace(/^.*>/, '').trim();
    var body = parts[i + 1];
    var rowRe = /<td class="name">([\s\S]*?)<\/td>\s*<td class="catering">([\s\S]*?)<\/td>\s*<td class="delivery">([\s\S]*?)<\/td>/g;
    var m;
    while ((m = rowRe.exec(body)) !== null) {
      result.push({
        pref: pref,
        name: m[1].replace(/<[^>]+>/g, '').trim(),
        cateringMin: Number(m[2].replace(/[^\d]/g, '')),
        deliveryMin: Number(m[3].replace(/[^\d]/g, ''))
      });
    }
  }
  return result;
}

/* ---------------- シート操作 ---------------- */

function getSpreadsheet_() {
  return APP_CONFIG.SPREADSHEET_ID
    ? SpreadsheetApp.openById(APP_CONFIG.SPREADSHEET_ID)
    : SpreadsheetApp.getActiveSpreadsheet();
}

function readSheet_(ss, name) {
  var sheet = ss.getSheetByName(name);
  if (!sheet) throw new Error('シート「' + name + '」がありません。setupMasterData() を実行してください。');
  var values = sheet.getDataRange().getValues();
  var header = values.shift();
  return values.map(function (row) {
    var o = {};
    header.forEach(function (h, i) { o[h] = row[i]; });
    return o;
  });
}

function ensureSheet_(ss, name, headers) {
  var sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function writeTable_(ss, name, headers, rows) {
  var sheet = ss.getSheetByName(name) || ss.insertSheet(name);
  sheet.clear();
  sheet.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
  if (rows.length) sheet.getRange(2, 1, rows.length, headers.length).setValues(rows);
  sheet.setFrozenRows(1);
  return sheet;
}
