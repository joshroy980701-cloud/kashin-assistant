/* =========================================================================
   【核心設定區】Google OAuth Client ID、預設管理員與系統提示詞
   ========================================================================= */
const DEFAULT_GAS_CLOUD_URL = 'https://script.google.com/macros/s/AKfycbygVseJgShErbe7BYcp6uTnhKMhBDP6T1oAVd0QwfSznJnnAHNU702E85rd-D3PxRxR/exec';
try {
  localStorage.setItem('kashin_global_cloud_url', DEFAULT_GAS_CLOUD_URL);
} catch (e) {}
const DEFAULT_GOOGLE_CLIENT_ID = "193754663600-o6t3t00fesfg440vkmv9676piququ0kr.apps.googleusercontent.com";
const PRESET_ADMIN_EMAILS = [
  "joshroy980701@gmail.com",
  "jpandmine@gmail.com"
];

const SHARED_GEMINI_KEYS = [
  // "AIzaSy在這裡貼上你的Gemini金鑰"
];

const SHARED_GROQ_KEYS = [
  // "gsk_在這裡貼上你的Groq備援金鑰"
];

const SHARED_CLOUD_SYNC_URL = "";

const GEMINI_MODEL = "gemini-3.5-flash-lite";
const GROQ_MODELS = ["openai/gpt-oss-120b", "openai/gpt-oss-20b"];
const MAX_HISTORY_TURNS = 16;

const SYSTEM_PROMPT = "你是 Kashin Assistant，精準且具備即時聯網能力的全能個人 AI 助理。請用繁體中文回答，嚴格遵守：1. 【對話延續原則】除非使用者明確開啟新話題（例如說「開啟新話題」、「換個話題」、「重新開始」），否則你必須緊密延續前一段對話的脈絡、地點、對象與任務條件來回答追問，絕不當作無關的全新問題。2. 直接給出核心答案，禁止無意義客套話與結尾反問。3. 【導航與路線規劃鐵則】當使用者提出「要去哪裡」、「怎麼去」、「路線規劃」或「導航」時，必須先呼叫 planCompleteRoute，並嚴格以工具回傳的真實地理編碼名稱、精確公里數、預估分鐘數與 turnByTurnSteps 轉彎路名為唯一事實依據：(1) 清楚區分「最短距離路線（公里數最少）」與「最快時間路線（時間最省）」，若最快路線距離較長，必須誠實告知多繞幾公里，絕不可把繞遠路的路線稱為最短路線；(2) 嚴禁憑空編造不存在的路名、公車號碼、站牌或未經查證的發車時刻表；(3) 僅在跨縣市或國際長途（>35公里）時查詢高鐵/台鐵/新幹線/航班動態並註明以官方即時時刻為準；市區短程導航直接給出真實道路轉彎指引。4. 遇到連結應用程式網址並產生指令需求，呼叫 linkAndScanApp；遇到播放音樂或歌單需求，呼叫 playSpotifyMusic；遇到鬧鐘需求，呼叫 setSystemAlarm；遇到 Google 日曆查詢或新增行程需求，呼叫 manageGoogleCalendar；遇到郵箱需求，呼叫 manageEmailAccount；遇到 Google Maps 收藏地點分類，呼叫 classifyMapPlaces；遇到天氣查詢或定時通知，呼叫 getGlobalWeather；遇到讀取已綁定平台資料，呼叫 readConnectedProfile。";

/* =========================================================================
   【效能工具組：防抖排程、TTL 快取與背景休眠節能】
   ========================================================================= */
function debounce(fn, waitMs = 150) {
  let timer = null;
  return function (...args) {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      fn.apply(this, args);
    }, waitMs);
  };
}

class TtlCache {
  constructor(maxSize = 64) {
    this.maxSize = maxSize;
    this.store = new Map();
  }
  get(key) {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return undefined;
    }
    return entry.value;
  }
  set(key, value, ttlMs = 180000) {
    if (this.store.size >= this.maxSize) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) this.store.delete(oldestKey);
    }
    this.store.set(key, { value, expiresAt: Date.now() + ttlMs });
  }
  clear() {
    this.store.clear();
  }
}

const APP_RUNTIME_CACHE = new TtlCache(80);

document.addEventListener('visibilitychange', () => {
  if (document.body) {
    document.body.classList.toggle('page-hidden', document.hidden);
  }
});

/* =========================================================================
   【啟動時立即偵測 ?wake=1 或 #wake=1 外部熱詞喚醒參數】
   ========================================================================= */
let pendingWakeOnEnter = false;
(function captureWakeParam() {
  try {
    const params = new URLSearchParams(window.location.search);
    const hasQueryWake = params.get('wake') === '1';
    const hasHashWake = /wake=1/i.test(window.location.hash || '');
    if (hasQueryWake || hasHashWake) {
      pendingWakeOnEnter = true;
      sessionStorage.setItem('kashin_pending_wake', '1');
      params.delete('wake');
      const cleanSearch = params.toString();
      const cleanHash = (window.location.hash || '').replace(/([#&])wake=1&?/i, '$1').replace(/[#&]$/, '');
      const cleanUrl = window.location.pathname + (cleanSearch ? '?' + cleanSearch : '') + cleanHash;
      window.history.replaceState({}, '', cleanUrl);
    } else if (sessionStorage.getItem('kashin_pending_wake') === '1') {
      pendingWakeOnEnter = true;
    }
  } catch (e) {}
})();

/* =========================================================================
   【全局狀態變數與 DOM 節點參照】
   ========================================================================= */
let currentFilter = 'all';
let messagesState = [];
let pendingAttachments = [];
let currentUser = { email: '', name: '', picture: '', isAdmin: false };
let cloudSyncedKeys = { gemini: [], groq: [] };
let weatherNotifyTimer = null;
let lastGeneratedRouteData = null;
let activeContextMsgId = null;
let editingMsgId = null;

const PROMPT_SUGGESTIONS = [
  { keywords: ['去', '路線', '怎麼去', '導航', '前往', '最短'], text: '我要去台南奇美博物館，請比對最短距離與最快路線（不繞遠路）', tag: '精準導航' },
  { keywords: ['日本', '東京', '大阪', '新幹線', '國外', '國際'], text: '我要從東京車站去京都車站，請提供完整路線與新幹線即時班次', tag: '國際交通' },
  { keywords: ['連結', '自動', '讀取', '指令', 'notion', 'github'], text: '幫我連結應用程式網址並自動讀取產生自動化指令：', tag: '自動指令' },
  { keywords: ['新話題', '重新', '換'], text: '開啟新話題', tag: '全新脈絡' },
  { keywords: ['設', '鬧', 'alarm', '起床'], text: '設定鬧鐘 07:30 起床', tag: '系統鬧鐘' },
  { keywords: ['設', '天', '通知', '推播'], text: '設定每天早上 08:00 播送台南市天氣系統通知', tag: '天氣通知' },
  { keywords: ['日曆', '行事曆', '行程', '會議'], text: '讀取我所有已綁定 Google 日曆連結的近期行程', tag: '日曆連結' },
  { keywords: ['播', '音', '歌', 'spotify', '聽'], text: '在 Spotify 播放我最愛的流行音樂清單', tag: 'Spotify 播放' },
  { keywords: ['天', '氣', '溫', '雨'], text: '查詢台南市與東京目前的即時天氣', tag: '全球天氣' },
  { keywords: ['地', '圖', 'map', '收', '洲'], text: '查看我的 Google Maps 收藏地點（依洲 → 國家 → 縣市分類）', tag: '地圖分類' }
];

const QUICK_COMMANDS = [
  { title: '我要去…（最短路線＋真實路名導航）', desc: '嚴格比對最短距離與最快路線，附真實轉彎路名不繞圈', prompt: '我要去 ', fillOnly: true },
  { title: '開啟全功能中心（多模式路線規劃）', desc: '支援起終點互換、最短/最快/步行/大眾運輸導航', openHub: true },
  { title: '連結應用程式（支援同程式多連結）', desc: '綁定多組日曆、歌單或網頁連結並自動產生指令', openApps: true },
  { title: '讀取已綁定 Google 日曆行程', desc: '自動解析所有綁定的 Google 日曆連結行程', prompt: '幫我讀取所有已綁定 Google 日曆連結的未來 7 天行程' },
  { title: '開啟新話題（重置對話脈絡）', desc: '保留歷史紀錄，從全新主題開始對話', newTopic: true },
  { title: '國際即時交通時刻查詢', desc: '新幹線、地鐵、歐美鐵路與國際航班即時動態', prompt: '查詢目前東京到大阪新幹線最新即時班次與運行狀態' },
  { title: '在 Spotify 播放音樂', desc: '輸入歌名或歌單於背景跳轉 Spotify 播放', prompt: '在 Spotify 播放 ', fillOnly: true },
  { title: '設定手機系統鬧鐘', desc: '直接寫入系統鬧鐘應用程式', prompt: '設定鬧鐘 07:30 起床', fillOnly: true }
];

const authScreen = document.getElementById('auth-screen');
const registerScreen = document.getElementById('register-screen');
const appScreen = document.getElementById('app-screen');
const chat = document.getElementById('chat');
const input = document.getElementById('input');
const sendBtn = document.getElementById('sendBtn');
const micBtn = document.getElementById('micBtn');
const attachBtn = document.getElementById('attachBtn');
const attachmentStrip = document.getElementById('attachment-strip');
const voiceBar = document.getElementById('voice-bar');
const voiceLiveText = document.getElementById('voice-live-text');
const promptSuggestBox = document.getElementById('prompt-suggest-box');
const wakeTapOverlay = document.getElementById('wake-tap-overlay');

const debouncedRenderMessages = debounce(() => {
  if (typeof renderMessages === 'function') renderMessages();
}, 160);

const debouncedComposerInput = debounce(() => {
  if (typeof handleComposerInput === 'function') handleComposerInput();
}, 90);

function showToast(message) {
  const container = document.getElementById('toast-container');
  if (!container) return;

  while (container.children.length >= 3) {
    container.firstElementChild.remove();
  }

  const toast = document.createElement('div');
  toast.className = 'capsule-toast';
  toast.innerHTML = `<span class="toast-dot"></span><span>${escapeHtml(message)}</span>`;
  container.appendChild(toast);

  requestAnimationFrame(() => toast.classList.add('show'));
  setTimeout(() => {
    toast.classList.remove('show');
    setTimeout(() => toast.remove(), 240);
  }, 2300);
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, m => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[m]));
}

function formatTime() {
  const now = new Date();
  return String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
}
