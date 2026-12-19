/**
 * 問い合わせ受付アプリの設定
 * 料金・エリアなど頻繁に変わるデータはスプレッドシートの各シートで管理し、
 * ここには「ルール（締切・キャンセル規定など）」と「シート名」だけを置きます。
 */
var APP_CONFIG = {
  // マスタと履歴を置くスプレッドシートのID。
  // 空欄の場合は、このスクリプトが紐付いているスプレッドシートを使います。
  SPREADSHEET_ID: '',

  SHEETS: {
    COURSES: 'コース',
    AREAS: 'エリア別最低注文金額',
    DRINKS: 'ドリンク',
    INQUIRIES: '問い合わせ履歴',
    PRICE_CHECK: '価格チェックログ'
  },

  // 公式サイト（価格チェックの取得元）
  SITE: {
    AREA_URL: 'https://buffet-catering.com/area/',
    CONTACT_URL: 'https://buffet-catering.com/contact/'
  },

  // 価格チェックで差分があった場合の通知先（カンマ区切りで複数可）
  NOTIFY_EMAILS: 'catering-admin@example.com',

  // 以下は公式サイト「ご利用ガイド」「よくある質問」の記載内容（2026-12-19 時点）
  RULES: {
    PHONE: '0120-846-413',
    BUSINESS_HOURS: '09:00〜19:00',
    // デリバリーの締切・キャンセル規定が切り替わる金額（税込）
    DELIVERY_THRESHOLD: 50000,
    // クレジットカード払いが可能になる金額（税込）
    CARD_MIN: 50000,
    DEADLINE_DAYS: {
      CATERING: 5,
      DELIVERY_HIGH: 5, // 5万円以上
      DELIVERY_LOW: 3   // 5万円未満
    },
    // キャンセル規定: daysBefore 日前「以降」に適用される料率（%）
    CANCEL_STANDARD: [
      { daysBefore: 5, rate: 0 },
      { daysBefore: 4, rate: 50 },
      { daysBefore: 3, rate: 80 },
      { daysBefore: 2, rate: 100 }
    ],
    CANCEL_DELIVERY_LOW: [
      { daysBefore: 3, rate: 0 },
      { daysBefore: 2, rate: 100 }
    ],
    DELIVERY_FEE_NOTE: 'オードブルは料理代金とは別に配送料1,000円（税込）〜。詳細は見積時に案内。最低注文金額には含まない。',
    MINIMUM_NOTE: '最低注文金額は「料理＋ドリンクプラン」の合計（税込）。諸経費・配達料は含まない。別途高速代が発生する場合あり。',
    DRINK_NOTE: '飲み放題は2時間制（延長可）。小学生以上の子どもは1名としてカウント（料金はソフトドリンクプラン）。',
    PAYMENT_NOTES: [
      '実施当日現金払い／実施当日クレジット払い／請求書発行後振込',
      '請求書払いは会社・法人のみ（個人は不可）。振込期日は実施日の翌月末日。振込手数料はお客様負担。',
      'クレジットカード払いは5万円以上から。'
    ]
  }
};
