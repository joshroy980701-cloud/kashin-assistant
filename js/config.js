/* =========================================================================
   【核心設定區】Google OAuth Client ID、預設管理員與系統提示詞
   ========================================================================= */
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
const SYSTEM_PROMPT = "你是 Kashin Assistant，極度精簡的全能個人 AI 助理。請用繁體中文回答，嚴格遵守：1. 直接給出核心答案，禁止任何開場白、客套話、表情符號或結尾反問。2. 一般問題控制在 3 句話以內；條列最多 3 點（查詢多筆日曆行程、地點分類或交通班次時可完整列出）。3. 遇到播放音樂或歌單需求，呼叫 playSpotifyMusic；遇到鬧鐘需求，呼叫 setSystemAlarm；遇到 Google 日曆需求，呼叫 manageGoogleCalendar；遇到郵箱需求，呼叫 manageEmailAccount；遇到 Google Maps 收藏地點分類，呼叫 classifyMapPlaces 並依「洲 → 國家 → 縣市」分類；遇到天氣查詢或定時通知，呼叫 getGlobalWeather。4. 查詢全球交通時刻表時，主動搜尋最新動態並條列班次、時間與誤點狀態。";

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
let gcalTokenClient = null;
let weatherNotifyTimer = null;

const PROMPT_SUGGESTIONS = [
  { keywords: ['設', '鬧', 'alarm', '起床'], text: '設定鬧鐘 07:30 起床', tag: '系統鬧鐘' },
  { keywords: ['設', '天', '通知', '推播'], text: '設定每天早上 08:00 播送台南市天氣系統通知', tag: '天氣通知' },
  { keywords: ['設', '日', '行', '會'], text: '在 Google 日曆新增明天下午 3 點專案會議', tag: 'Google 日曆' },
  { keywords: ['播', '音', '歌', 'spotify', '聽'], text: '在 Spotify 播放我最愛的流行音樂清單', tag: 'Spotify 播放' },
  { keywords: ['天', '氣', '溫', '雨'], text: '查詢台南市與東京目前的即時天氣', tag: '全球天氣' },
  { keywords: ['日', '行', '程', '查'], text: '查詢接下來 7 天的 Google 日曆行程', tag: 'Google 日曆' },
  { keywords: ['地', '圖', 'map', '收', '洲'], text: '查看我的 Google Maps 收藏地點（依洲 → 國家 → 縣市分類）', tag: '地圖分類' },
  { keywords: ['信', '郵', 'gmail', 'outlook', '寄'], text: '檢查已綁定的 Gmail 與 Outlook 郵箱並準備發信', tag: '郵箱整合' },
  { keywords: ['高鐵', '台鐵', '班', '飛', '公車'], text: '查詢高鐵台南到台北最新車次時刻表', tag: '全球交通' }
];

const QUICK_COMMANDS = [
  { title: '開啟全功能中心', desc: '音樂、鬧鐘、日曆、天氣通知與地圖分類', openHub: true },
  { title: '在 Spotify 播放音樂', desc: '輸入歌名或歌單於背景跳轉 Spotify 播放', prompt: '在 Spotify 播放 ', fillOnly: true },
  { title: '設定手機系統鬧鐘', desc: '直接寫入系統鬧鐘應用程式', prompt: '設定鬧鐘 07:30 起床', fillOnly: true },
  { title: '查詢 Google 日曆行程', desc: '檢視未來 7 天已排定的日曆活動', prompt: '幫我查詢接下來 7 天的 Google 日曆行程' },
  { title: '查詢國際城市／縣市天氣', desc: '支援全球城市與台灣各縣市氣象', prompt: '查詢台南市與東京目前天氣' },
  { title: '查看 Google Maps 收藏分類', desc: '依 洲 → 國家 → 縣市 階層檢視地點', prompt: '查看我的 Google Maps 收藏地點分類' },
  { title: '郵箱通知與前往發信', desc: '檢視綁定的 Gmail / Outlook 信箱', prompt: '查看我綁定的郵箱帳號並開啟發信' }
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

function showToast(message) {
  const container = document.getElementById('toast-container');
  const toast = document.createElement('div');
  toast.className = 'capsule-toast';
  toast.innerHTML = `<span class="toast-dot"></span><span>${escapeHtml(message)}</span>`;
  container.appendChild(toast);

  requestAnimationFrame(() => toast.classList.add('show'));
  setTimeout(() => {
    toast.classList.remove('show');
    setTimeout(() => toast.remove(), 260);
  }, 2400);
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
