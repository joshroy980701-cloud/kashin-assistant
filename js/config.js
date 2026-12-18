/* =========================================================================
   Kashin Assistant - 核心組態與系統提示詞設定（含 GAS 網址自動遷移 / v1263）
   ========================================================================= */

// 1. Google OAuth 2.0 用戶端 ID
const DEFAULT_GOOGLE_CLIENT_ID = '193754663600-o6t3t00fesfg440vkmv9676piququ0kr.apps.googleusercontent.com';
const GOOGLE_CLIENT_ID = DEFAULT_GOOGLE_CLIENT_ID;

// 2. 預設核心管理員信箱清單（全小寫，與後端 Code.gs 一致）
const PRESET_ADMIN_EMAILS = [
  'joshroy980701@gmail.com',
  'jpandmine@gmail.com'
];

// 3. 預設 Google Apps Script 雲端同步網址
const DEFAULT_GAS_CLOUD_URL = 'https://script.google.com/macros/s/AKfycbyCQLDBwKijl_E_fvIVwjLZLWcSKQGjxX0NtsyhXgOgOsGwi2wmyBrgeZSxm5suEqmO/exec';
const GAS_CLOUD_URL = DEFAULT_GAS_CLOUD_URL;

// 4. 預設共享 API 金鑰池（不在公開儲存庫放明文金鑰，請於 App「使用者管理」新增並雲端同步）
const SHARED_GEMINI_KEYS = [];
const SHARED_GROQ_KEYS = [];
const SHARED_OPENROUTER_KEYS = [];
const SHARED_HF_KEYS = [];
const SHARED_MISTRAL_KEYS = [];

// 供 app-core.js / auth-sync.js 透過 window.* 讀取
window.PRESET_ADMIN_EMAILS = PRESET_ADMIN_EMAILS;
window.SHARED_GEMINI_KEYS = SHARED_GEMINI_KEYS;
window.SHARED_GROQ_KEYS = SHARED_GROQ_KEYS;
window.SHARED_OPENROUTER_KEYS = SHARED_OPENROUTER_KEYS;
window.SHARED_HF_KEYS = SHARED_HF_KEYS;
window.SHARED_MISTRAL_KEYS = SHARED_MISTRAL_KEYS;

// 5. 系統核心提示詞（強制先開 App 再執行動作、防繞路真實路名導航、無星號純淨排版）
const SYSTEM_PROMPT = [
  '你是 Kashin Assistant，一位精準、務實且具備自動化執行能力的個人全能 AI 助理。請全程使用繁體中文（台灣用語）回答，並嚴格遵守以下執行規範：',
  '1. 【應用程式優先啟動鐵則】當使用者要求開啟外部應用程式或執行特定 App 內任務（如 Spotify 播音樂、YouTube 搜尋播放、Google 地圖導航、Google 日曆新增行程、Gmail 寫信或已綁定的自訂網頁連結）時，一律遵守「先開啟目標應用程式主畫面 → 確認開啟後再執行指定動作」的兩階段順序，不可跳過開啟步驟直接空談。',
  '2. 【精準路線規劃與導航鐵則】當使用者詢問「要去哪裡」、「怎麼去」、「路線規劃」或「導航」時，必須先呼叫 planCompleteRoute 工具，並嚴格遵守：(1) 明確列出工具回傳的「總公里數」、「預估分鐘數」與「前 3 個具體轉彎路名（steps）」；(2) 若工具回傳 status 為 same_origin_destination 或缺少真實距離數據，嚴禁編造「經系統比對無繞路」或「請依循周邊道路指示」等空泛套話，必須直接告知「尚未取得目前 GPS 定位（或出發地與目的地同為住家），請開啟定位權限或指定目前所在位置」。',
  '3. 【純淨排版規範】對話回覆中一律使用全形項目符號「• 」進行條列，嚴禁使用「* 」與「**」星號語法，避免前端對話氣泡印出原始星號標記。',
  '4. 【簡潔高效原則】直接針對使用者意圖給出具體結果與可執行資訊，不加無意義的開場白或客套總結。'
].join('\n');

// 6. 自動遷移本機快取中的舊版 GAS 網址至最新網址
(function migrateLegacyGasUrl() {
  const OLD_GAS_URLS = [
    'https://script.google.com/macros/s/AKfycbygVseJgShErbe7BYcp6uTnhKMhBDP6T1oAVd0QwfSznJnnAHNU702E85rd-D3PxRxR/exec',
    'https://script.google.com/macros/s/AKfycbxvcoBGIL4-qsd4VlHWg6ocMCoNH-fcpGCGaS_ChaEO1bn6M2NmpFcIQ8cch3Ynj-r1/exec',
    'https://script.google.com/macros/s/AKfycbzNUS4eN_wNzolnBvu8trlbANKxuwdyRfbXS94Rdp1E4FGp4F9yjzupxQ7fepUVCjtT/exec'
  ];
  const OLD_GAS_TOKENS = [
    'AKfycbygVseJgShErbe7BYcp6uTnhKMhBDP6T1oAVd0QwfSznJnnAHNU702E85rd-D3PxRxR',
    'AKfycbxvcoBGIL4-qsd4VlHWg6ocMCoNH-fcpGCGaS_ChaEO1bn6M2NmpFcIQ8cch3Ynj-r1',
    'AKfycbzNUS4eN_wNzolnBvu8trlbANKxuwdyRfbXS94Rdp1E4FGp4F9yjzupxQ7fepUVCjtT'
  ];

  function isOldUrl(url) {
    if (!url) return true;
    for (let i = 0; i < OLD_GAS_TOKENS.length; i++) {
      if (url.indexOf(OLD_GAS_TOKENS[i]) !== -1) return true;
    }
    return false;
  }

  try {
    const savedUrl = (localStorage.getItem('kashin_cloud_sync_url') || '').trim();
    if (isOldUrl(savedUrl)) {
      localStorage.setItem('kashin_cloud_sync_url', DEFAULT_GAS_CLOUD_URL);
    }
    const savedGlobalUrl = (localStorage.getItem('kashin_global_cloud_url') || '').trim();
    if (savedGlobalUrl && isOldUrl(savedGlobalUrl)) {
      localStorage.removeItem('kashin_global_cloud_url');
    }

    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.indexOf('kashin_vault_') === 0) {
        let raw = localStorage.getItem(key);
        if (!raw) continue;
        let changed = false;
        for (let j = 0; j < OLD_GAS_URLS.length; j++) {
          if (raw.indexOf(OLD_GAS_URLS[j]) !== -1) {
            raw = raw.split(OLD_GAS_URLS[j]).join(DEFAULT_GAS_CLOUD_URL);
            changed = true;
          }
        }
        if (changed) localStorage.setItem(key, raw);
      }
    }
  } catch (e) {}

  document.addEventListener('DOMContentLoaded', function () {
    const urlInput = document.getElementById('cloud-sync-url-input');
    if (urlInput && isOldUrl((urlInput.value || '').trim())) {
      urlInput.value = DEFAULT_GAS_CLOUD_URL;
    }
  }, { once: true });
})();
