/**
 * デリプロ(https://asp.delipro.jp/dmanager/)へのログインとデータ取得。
 * ID・パスワードはスクリプトプロパティ DELIPRO_CONTRACT_ID / DELIPRO_STAFF_ID / DELIPRO_PASSWORD から読む。
 */
const DELIPRO_BASE = 'https://asp.delipro.jp/dmanager/';

/** ログインしてCookieを保持したクライアントを返す */
function deliproLogin_() {
  const props = PropertiesService.getScriptProperties();
  const client = { jar: {} };
  // 2026年12月の更新で、URLから「.php」が外れた(login.php → login、logout.php → logout)
  const res = deliproRequest_(client, 'login', {
    method: 'post',
    payload: {
      user_id: props.getProperty('DELIPRO_CONTRACT_ID') || '',
      txt_code: props.getProperty('DELIPRO_STAFF_ID') || '',
      txt_pass: props.getProperty('DELIPRO_PASSWORD') || '',
      hid_mode: 'login',
    },
  });
  // ログイン後の画面にはログアウトのリンクがある。「.php」の有無に左右されないように探す
  if (!/href="[^"]*logout/.test(res.getContentText('UTF-8'))) {
    throw new Error('デリプロにログインできませんでした。スクリプトプロパティのID・パスワードを確認してください');
  }
  return client;
}

/**
 * 集配管理で 配達日 from〜to の注文を検索する。
 * @param {string} status '0'=確定 / '1'=保留
 * @param {string} officeId 受付の事業所ID('0'=すべて)
 */
function deliproSearch_(client, fromYmd, toYmd, status, officeId) {
  // 検索はGET(2026年12月の更新でPOSTはCSRFトークンが必要になった)
  const html = deliproRequest_(client, deliproSearchUrl_(fromYmd, toYmd, status, officeId), { method: 'get' })
    .getContentText('UTF-8');
  const parsed = parseDeliList_(html);
  if (parsed.total !== null && parsed.total !== parsed.orders.length) {
    throw new Error('集配一覧の件数が合いません(表示' + parsed.total + '件・取得' + parsed.orders.length + '件)。画面の仕様変更の可能性があります');
  }
  // 保留・確定は、どちらの条件で検索したかで決める(画面の表示が変わっても確実)
  parsed.orders.forEach(function (o) { o.status = status === '1' ? '保留' : '確定'; });
  return parsed.orders;
}

/**
 * 日別の売上(税込)。集配一覧の「合計金額」を、日ごと・確定/保留ごとに検索して読む。
 * 1日ずつ検索するので、まとめて同時に送って時間を短くする
 * @return {Object<string, {confirmed:number, pending:number}>} キーは 'YYYY-MM-DD'
 */
function deliproDailySales_(client, days, officeId) {
  const cookie = Object.keys(client.jar).map(function (k) { return k + '=' + client.jar[k]; }).join('; ');
  const requests = [];
  days.forEach(function (d) {
    ['0', '1'].forEach(function (status) {
      requests.push({
        url: DELIPRO_BASE + deliproSearchUrl_(d, d, status, officeId),
        method: 'get',
        headers: { Cookie: cookie },
        followRedirects: false,
        muteHttpExceptions: true,
      });
    });
  });
  const responses = UrlFetchApp.fetchAll(requests);
  const result = {};
  days.forEach(function (d, i) {
    const amount = function (res) {
      if (res.getResponseCode() !== 200) throw new Error('日別売上の取得に失敗しました(HTTP ' + res.getResponseCode() + ')');
      return parseDeliList_(res.getContentText('UTF-8')).amount || 0;
    };
    result[d] = { confirmed: amount(responses[i * 2]), pending: amount(responses[i * 2 + 1]) };
  });
  return result;
}

/** 集配管理の検索URL(GET)。「deli?…」の形で返す */
function deliproSearchUrl_(fromYmd, toYmd, status, officeId) {
  const p = deliproSearchPayload_(fromYmd, toYmd, status, officeId);
  return 'deli?' + Object.keys(p).map(function (k) {
    return encodeURIComponent(k) + '=' + encodeURIComponent(p[k]);
  }).join('&');
}

/** 集配管理の検索条件(配達日 from〜to・注文状態・受付事業所) */
function deliproSearchPayload_(fromYmd, toYmd, status, officeId) {
  return {
    dayfield: 'oddelidate',
    datSt: fromYmd.replace(/-/g, '/'),
    datEd: toYmd.replace(/-/g, '/'),
    'odspid_s[]': '1',
    oddelistid_s: '0',
    odtype_s: '0',
    odstid_s: officeId || '0',
    odconc_s: '',
    odstatus_s: status,
    oddelitype_s: '0',
    odcpid_s: '0',
    rad_sort_s: '0',
    itname_s: '', opname_s: '', odmemo_s: '', odlocalmemo_s: '',
    csname_s: '', cstel_s: '', csadd_s: '', odcstel_s: '', txtodid: '',
  };
}

/** 指定した注文番号のキッチン指示書(注文別:メイン)PDFを取得する */
function deliproKitchenPdf_(client, odids, fileName) {
  const res = deliproRequest_(client, 'deli?mode=print_kitchen&is_main=true&odids=' + odids.join(','), { method: 'get' });
  const type = String(res.getHeaders()['Content-Type'] || res.getHeaders()['content-type'] || '');
  if (type.indexOf('pdf') === -1) {
    throw new Error('キッチン指示書PDFを取得できませんでした(Content-Type: ' + type + ')');
  }
  return res.getBlob().setContentType(MimeType.PDF).setName(fileName);
}

/** Cookieを引き継ぎながらリダイレクトをたどる */
function deliproRequest_(client, path, opts) {
  let url = /^https?:/.test(path) ? path : DELIPRO_BASE + path;
  let options = opts;
  for (let i = 0; i < 6; i++) {
    const res = UrlFetchApp.fetch(url, Object.assign({}, options, {
      followRedirects: false,
      muteHttpExceptions: true,
      headers: { Cookie: Object.keys(client.jar).map(function (k) { return k + '=' + client.jar[k]; }).join('; ') },
    }));
    const headers = res.getAllHeaders();
    [].concat(headers['Set-Cookie'] || headers['set-cookie'] || []).forEach(function (c) {
      const kv = String(c).split(';')[0];
      const eq = kv.indexOf('=');
      if (eq > 0) client.jar[kv.slice(0, eq).trim()] = kv.slice(eq + 1).trim();
    });
    const code = res.getResponseCode();
    const location = headers['Location'] || headers['location'];
    if (code >= 300 && code < 400 && location) {
      const loc = String(location);
      // 「/dmanager/index.php」のようにサイトの先頭からの場所で返ることがある
      url = /^https?:/.test(loc) ? loc
        : loc.charAt(0) === '/' ? 'https://asp.delipro.jp' + loc
        : DELIPRO_BASE + loc.replace(/^\.\//, '');
      options = { method: 'get' };
      continue;
    }
    if (code >= 400) throw new Error('デリプロへのアクセスに失敗しました(HTTP ' + code + '): ' + url);
    return res;
  }
  throw new Error('リダイレクトが多すぎます: ' + path);
}
