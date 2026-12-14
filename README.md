# Kashin Assistant

<p align="left">
  <img src="4893.png" alt="Kashin Assistant Logo" width="84" height="84" style="border-radius: 20px;">
</p>

**Kashin Assistant** 是一款具備即時聯網檢索、語音互動、跨裝置雲端雙向同步與應用程式自動化連動能力的個人全能 AI 助理，採用深海曜石藍低功耗介面設計，可直接部署於 GitHub Pages 運作。

---

## 核心功能與最新更新

* **雙模型 AI 智慧路由與對話延續**
  * 支援 **Gemini**（主引擎）與 **Groq**（備援引擎）多組金鑰輪替，確保回應穩定不中斷。
  * 具備上下文脈絡延續能力，支援即時對話篩選、長按編輯／收藏訊息，以及一鍵開啟新話題。
* **應用程式優先啟動引擎（先開 App，再執行動作）**
  * 執行外部或已綁定應用程式任務時，一律遵守**「先開啟目標應用程式主畫面 → 確認開啟後再執行指定動作」**流程。
  * 支援 **Spotify**、**YouTube / YouTube Music** 播音樂、**Google 地圖**導航、**Google 日曆**新增行程、**Gmail** 撰寫郵件，以及自訂應用程式網頁連結。
* **跨裝置雲端雙向合併同步（Google Apps Script）**
  * 透過 Google Apps Script（GAS）與 Google 試算表後端（`pull` / `push` 雙向協定），自動同步 API 金鑰池、使用者權限審核資料庫、自訂應用程式多連結、自動化提示詞、地圖收藏地點與對話紀錄。
* **防繞路精準導航與地圖三層分類**
  * 結合高精度 GPS 定位與雙重地理編碼，嚴格比對**「最短距離路線」**與**「最快時間路線」**，附逐段真實轉彎路名指引。
  * 支援將收藏地點依**「洲 → 國家 → 縣市」**自動分層歸類並存入帳號。
* **多連結應用程式整合與自動化指令生成**
  * 單一應用程式（如 Notion、GitHub、Google 日曆、Spotify 等）可綁定多組網址，系統會自動讀取頁面與 `.ics` 行程內容並生成專屬快捷提示詞。
* **管理員權限閘道與 120Hz 低功耗優化**
  * 內建 Google Identity Services（GIS）帳號登入與管理員審核清單，未授權帳號需提出申請並經管理員核准後方可啟用。
  * 停用高耗電即時模糊濾鏡並加入背景分頁休眠凍結機制，兼顧高更新率流暢度與行動裝置續航。

---

## 專案檔案結構

```text
kashin-assistant/
├── index.html              # 主應用程式結構、登入與權限申請頁面、全功能中心與彈窗
├── 4893.png                # 品牌與軟體圖示（登入主視覺、分頁圖示與桌面捷徑）
├── css/
│   ├── style.css           # 基礎版面配置與響應式元件樣式
│   └── perf-boost.css      # 深海曜石藍主題、層級保護與低功耗硬體優化層
└── js/
    ├── config.js           # Google OAuth Client ID、預設管理員、GAS 網址與系統提示詞
    ├── refresh-120hz.js    # 高更新率螢幕偵測與平滑捲動排程
    ├── auth-sync.js        # Google 登入驗證、使用者權限資料庫與 GAS 雲端雙向合併同步
    ├── tools-services.js   # 導航演算、天氣通知、日曆解析、多連結掃描與本地工具執行
    ├── app-launcher.js     # 應用程式優先啟動器（先開啟 App 再執行指定動作）
    ├── ai-chat.js          # Gemini / Groq API 串接、Function Calling 與對話渲染
    └── voice.js            # 語音辨識收音、即時聲波預覽與外部喚醒控制
```

---

## 部署與設定說明

### 1. 前端靜態網站部署（GitHub Pages）
1. 將本專案推送至 GitHub 儲存庫的 `main` 分支。
2. 前往儲存庫 **Settings → Pages**，將 **Source** 設為 `Deploy from a branch`，分支選擇 `main`（`/root`）並儲存。
3. 確認根目錄包含 `4893.png`（檔名需為小寫），即可透過 GitHub Pages 網址開啟。

### 2. 核心參數設定（`js/config.js`）
開啟 `js/config.js` 並依需求調整以下設定：
* `DEFAULT_GOOGLE_CLIENT_ID`：填入 Google Cloud Console 申請的 OAuth 2.0 用戶端 ID（需將 GitHub Pages 網域加入「已授權的 JavaScript 來源」）。
* `PRESET_ADMIN_EMAILS`：設定預設核心管理員的 Google 信箱清單。
* `DEFAULT_GAS_CLOUD_URL` / `SHARED_CLOUD_SYNC_URL`：填入已部署的 Google Apps Script 網頁應用程式網址（結尾為 `/exec`）。
* `SHARED_GEMINI_KEYS` / `SHARED_GROQ_KEYS`：可選擇性寫入預設共享 API 金鑰，或登入後於管理員控制台線上新增並同步至雲端。

### 3. 雲端同步後端設定（Google Apps Script）
1. 建立一個 Google 試算表並開啟 **擴充功能 → Apps Script**。
2. 貼入支援 `action: 'pull'` 與 `action: 'push'` 的 `Code.gs` 同步腳本。
3. 點擊右上角 **部署 → 新增部署作業**，類型選擇 **網頁應用程式**：
   * **執行身分**：`我（Me）`
   * **誰可以存取**：`所有人（Anyone）`
4. 複製產生的 `/exec` 網址，填入 `js/config.js` 或軟體內的「連結應用程式 → 帳號雲端同步與備份」即可啟用跨裝置同步。

---

## 常用指令範例

| 功能類別 | 語音或文字指令範例 | 系統執行流程 |
| :--- | :--- | :--- |
| **音樂播放** | `播放周杰倫的歌`、`打開 Spotify 聽輕音樂` | 先開啟 Spotify（或 YouTube），再執行搜尋與播放 |
| **路線導航** | `我要去台南奇美博物館`、`導航到台北101` | 先比對最短距離與最快時間並顯示轉彎路名，或直接開啟 Google 地圖導航 |
| **行事曆查詢** | `讀取我所有已綁定 Google 日曆的近期行程` | 並發讀取所有綁定的 `.ics` 日曆連結並彙整未來行程 |
| **即時天氣** | `查詢台南市與東京目前的即時天氣` | 取得即時氣溫、體感溫度、高低溫與降雨機率 |
| **自訂工具** | `打開 Notion 整理本週進度` | 先開啟已綁定的自訂應用程式連結，再帶入任務指令 |
