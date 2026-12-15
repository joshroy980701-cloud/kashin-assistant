/* =========================================================================
   Kashin Assistant - 核心組態與系統提示詞設定（含 GAS 網址自動遷移）
   ========================================================================= */

// 1. Google OAuth 2.0 用戶端 ID
const DEFAULT_GOOGLE_CLIENT_ID = '193754663600-o6t3t00fesfg440vkmv9676piququ0kr.apps.googleusercontent.com';
const GOOGLE_CLIENT_ID = DEFAULT_GOOGLE_CLIENT_ID;

// 2. 預設核心管理員信箱清單（全小寫，可依需要填入你的 Gmail）
const PRESET_ADMIN_EMAILS = [
  // 'your.admin@gmail.com'
];

// 3. 最新 Google Apps Script（GAS）雲端雙向同步網址
const DEFAULT_GAS_CLOUD_URL = 'https://script.google.com/macros/s/AKfycbxvcoBGIL4-qsd4VlHWg6ocMCoNH-fcpGCGaS_ChaEO1bn6M2NmpFcIQ8cch3Ynj-r1/exec';
const SHARED_CLOUD_SYNC_URL = DEFAULT_GAS_CLOUD_URL;

// 4. 預設共享 API 金鑰池（不在公開儲存庫放明文金鑰，請於 App「使用者管理」新增並雲端同步）
const SHARED_GEMINI_KEYS = [];
const SHARED_GROQ_KEYS = [];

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
  const OLD_GAS_URL = 'https://script.google.com/macros/s/AKfycbygVseJgShErbe7BYcp6uTnhKMhBDP6T1oAVd0QwfSznJnnAHNU702E85rd-D3PxRxR/exec';

  try {
    const savedUrl = (localStorage.getItem('kashin_cloud_sync_url') || '').trim();
    if (!savedUrl || savedUrl === OLD_GAS_URL || savedUrl.indexOf('AKfycbygVseJgShErbe7BYcp6uTnhKMhBDP6T1oAVd0QwfSznJnnAHNU702E85rd-D3PxRxR') !== -1) {
      localStorage.setItem('kashin_cloud_sync_url', DEFAULT_GAS_CLOUD_URL);
    }

    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.indexOf('kashin_vault_') === 0) {
        const raw = localStorage.getItem(key);
        if (raw && raw.indexOf(OLD_GAS_URL) !== -1) {
          localStorage.setItem(key, raw.split(OLD_GAS_URL).join(DEFAULT_GAS_CLOUD_URL));
        }
      }
    }
  } catch (e) {}

  document.addEventListener('DOMContentLoaded', function () {
    const urlInput = document.getElementById('cloud-sync-url-input');
    if (urlInput) {
      const currentVal = (urlInput.value || '').trim();
      if (!currentVal || currentVal === OLD_GAS_URL) {
        urlInput.value = DEFAULT_GAS_CLOUD_URL;
      }
    }
  }, { once: true });
})();
