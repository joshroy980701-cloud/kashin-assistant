# Kashin Assistant

純前端無伺服器（Serverless）個人 AI 助理工作區，專為 **GitHub Pages** 靜態部署設計，採用 **Japanese Deep Obsidian** 玻璃擬態介面。

## 核心功能
- **Gemini + Groq 雙引擎自動備援**：支援多組 API 金鑰輪替（`AIzaSy...` 與 `gsk_...`），金鑰僅加密儲存於個人瀏覽器 `localStorage`，絕不上傳至伺服器。
- **全球交通工具即時查詢（`/transit`）**：結合 Google Search Grounding 即時檢索全球飛機航班、火車、高鐵、新幹線、地鐵與公車時刻與誤點狀態。
- **連結應用程式（Connected Apps）**：
  - **YouTube / Spotify / Instagram**：貼上公開連結自動解析標題與資訊，或綁定個人 Token 讀取歌單與貼文。
  - **LINE 對話紀錄**：支援透過 `+` 上傳 LINE 匯出的 `.txt` 聊天紀錄進行重點摘要。
- **多模態與語音輸入**：支援多張圖片自動壓縮上傳、PDF 與純文字檔分析，以及瀏覽器語音辨識輸入。

## GitHub Pages 一鍵部署步驟
1. 將 `index.html` 與 `README.md` 推送至你的 GitHub 倉庫（Repository）。
2. 前往倉庫上方的 **Settings** → 左側選單 **Pages**。
3. 在 **Build and deployment → Source** 選擇 **Deploy from a branch**，分支選擇 **`main`** 與 **`/ (root)`**，點擊 **Save**。
4. 等待約 30 秒，開啟頁面顯示的 `https://<你的帳號>.github.io/<倉庫名稱>/` 網址，註冊帳號並貼入 API 金鑰即可開始使用。

