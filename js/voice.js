/* =========================================================================
   【高相容性雙模式語音輸入引擎 + ?wake=1 外部喚醒支援】
   ========================================================================= */
let recognition = null;
let mediaRecorder = null;
let recordedChunks = [];
let activeMicStream = null;
let isListening = false;
let voiceCancelled = false;
let voiceAutoSend = localStorage.getItem('kashin_voice_autosend') !== 'false';

function playWakeChime() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(587.33, ctx.currentTime);
    osc.frequency.setValueAtTime(880, ctx.currentTime + 0.11);
    gain.gain.setValueAtTime(0.12, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.32);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.34);
  } catch (e) {}
}

function showWakeTapOverlay() {
  wakeTapOverlay.classList.remove('hidden');
}

function dismissWakeOverlay() {
  wakeTapOverlay.classList.add('hidden');
}

function confirmWakeTap(e) {
  if (e) e.stopPropagation();
  dismissWakeOverlay();
  playWakeChime();
  toggleVoice(false);
}

function updateVoiceAutoSendUI() {
  const btn = document.getElementById('voice-autosend-btn');
  if (btn) {
    btn.textContent = voiceAutoSend ? '自動送出：開' : '自動送出：關';
    btn.classList.toggle('active', voiceAutoSend);
  }
}

function toggleVoiceAutoSend() {
  voiceAutoSend = !voiceAutoSend;
  localStorage.setItem('kashin_voice_autosend', String(voiceAutoSend));
  updateVoiceAutoSendUI();
  showToast(voiceAutoSend ? '語音辨識完成將自動送出' : '語音辨識完成將保留在輸入框供編輯');
}

function resetVoiceUI() {
  isListening = false;
  micBtn.classList.remove('recording');
  voiceBar.classList.add('hidden');
  voiceLiveText.textContent = '正在聆聽語音，請說話...';
  input.placeholder = '輸入關鍵字（如「設」）選擇提示詞，或直接下達指令...';
  if (activeMicStream) {
    activeMicStream.getTracks().forEach(t => t.stop());
    activeMicStream = null;
  }
}

function stopVoiceSession(cancel) {
  voiceCancelled = Boolean(cancel);
  if (recognition) {
    try {
      if (voiceCancelled) recognition.abort();
      else recognition.stop();
    } catch (e) {}
  }
  if (mediaRecorder && mediaRecorder.state !== 'inactive') {
    try { mediaRecorder.stop(); } catch (e) {}
  }
  if (voiceCancelled) {
    resetVoiceUI();
    showToast('已取消語音輸入');
  }
}

function pickSupportedAudioMimeType() {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return '';
  }
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/ogg;codecs=opus',
    'audio/mp4'
  ];
  for (const m of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(m)) return m;
    } catch (e) {}
  }
  return '';
}

async function transcribeWithGroqWhisper(blob, ext) {
  const groqKeys = getKeysByType('groq');
  if (!groqKeys.length) return '';
  for (const key of groqKeys) {
    try {
      const fd = new FormData();
      fd.append('file', blob, `voice.${ext}`);
      fd.append('model', 'whisper-large-v3-turbo');
      fd.append('language', 'zh');
      const res = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + key },
        body: fd
      });
      if (res.ok) {
        const data = await res.json();
        if (data && data.text) return String(data.text).trim();
      }
    } catch (e) {}
  }
  return '';
}

async function startAudioFallbackRecording(isAutoWake) {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === 'undefined') {
    resetVoiceUI();
    showToast('目前環境不支援麥克風 API，請確認網址為 HTTPS 或改用獨立 App 開啟');
    return;
  }

  try {
    activeMicStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    });
    recordedChunks = [];
    const chosenMime = pickSupportedAudioMimeType();
    mediaRecorder = chosenMime
      ? new MediaRecorder(activeMicStream, { mimeType: chosenMime })
      : new MediaRecorder(activeMicStream);
    const actualMime = mediaRecorder.mimeType || chosenMime || 'audio/webm';

    mediaRecorder.ondataavailable = e => {
      if (e.data && e.data.size > 0) recordedChunks.push(e.data);
    };

    mediaRecorder.onstop = async () => {
      const wasCancelled = voiceCancelled;
      const chunks = recordedChunks.slice();
      resetVoiceUI();
      mediaRecorder = null;
      if (wasCancelled || !chunks.length) return;

      const blob = new Blob(chunks, { type: actualMime });
      const ext = actualMime.includes('mp4') ? 'm4a' : (actualMime.includes('ogg') ? 'ogg' : 'webm');

      showToast('正在辨識語音內容...');
      const transcript = await transcribeWithGroqWhisper(blob, ext);
      if (transcript) {
        input.value = (input.value ? input.value.trim() + ' ' : '') + transcript;
        handleComposerInput();
        if (voiceAutoSend) send();
        else {
          input.focus();
          showToast('語音已轉為文字');
        }
        return;
      }

      const reader = new FileReader();
      reader.onload = async () => {
        const base64Data = String(reader.result || '').split(',')[1] || '';
        if (!base64Data) return;
        pendingAttachments.push({
          id: 'voice-' + Date.now(),
          name: '語音指令.' + ext,
          mimeType: actualMime.split(';')[0],
          isImage: false,
          isPdf: false,
          isAudio: true,
          data: base64Data
        });
        if (!input.value.trim()) input.value = '請執行這段語音指令';
        send();
      };
      reader.readAsDataURL(blob);
    };

    voiceCancelled = false;
    isListening = true;
    micBtn.classList.add('recording');
    voiceBar.classList.remove('hidden');
    voiceLiveText.textContent = '正在錄音：請說話，說完點擊「完成」...';
    mediaRecorder.start();
  } catch (err) {
    resetVoiceUI();
    if (isAutoWake) {
      showWakeTapOverlay();
    } else if (err && (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError')) {
      showToast('麥克風權限被拒絕，請至應用程式權限開啟麥克風');
    } else {
      showToast('無法啟動麥克風：' + (err?.message || '請檢查硬體設定'));
    }
  }
}

async function toggleVoice(isAutoWake = false) {
  if (isListening) {
    stopVoiceSession(false);
    return;
  }

  if (!window.isSecureContext && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') {
    showToast('麥克風需要 HTTPS 安全連線才能啟用');
    return;
  }

  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRec) {
    await startAudioFallbackRecording(isAutoWake);
    return;
  }

  try {
    recognition = new SpeechRec();
    recognition.lang = 'zh-TW';
    recognition.interimResults = true;
    recognition.continuous = false;
    recognition.maxAlternatives = 1;

    voiceCancelled = false;
    const baseText = input.value ? input.value.trim() + ' ' : '';
    let finalTranscript = '';

    recognition.onstart = () => {
      isListening = true;
      micBtn.classList.add('recording');
      voiceBar.classList.remove('hidden');
      voiceLiveText.textContent = '正在聆聽語音，請說話...';
      input.placeholder = '正在聆聽語音...';
    };

    recognition.onresult = event => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const transcript = event.results[i][0].transcript;
        if (event.results[i].isFinal) finalTranscript += transcript;
        else interim += transcript;
      }
      const combined = (baseText + finalTranscript + interim).trim();
      if (combined) {
        input.value = combined;
        voiceLiveText.textContent = combined;
        handleComposerInput();
      }
    };

    recognition.onerror = async (event) => {
      if (event.error === 'aborted') return;
      if (event.error === 'no-speech') {
        resetVoiceUI();
        showToast('未偵測到語音，請靠近麥克風再試一次');
        return;
      }
      resetVoiceUI();
      recognition = null;
      if (isAutoWake && (event.error === 'not-allowed' || event.error === 'service-not-allowed')) {
        showWakeTapOverlay();
        return;
      }
      await startAudioFallbackRecording(isAutoWake);
    };

    recognition.onend = () => {
      const wasCancelled = voiceCancelled;
      const hasText = Boolean(input.value.trim());
      resetVoiceUI();
      recognition = null;
      if (!wasCancelled && hasText) {
        if (voiceAutoSend) send();
        else {
          input.focus();
          showToast('語音已填入輸入框');
        }
      }
    };

    recognition.start();
  } catch (err) {
    resetVoiceUI();
    if (isAutoWake) {
      showWakeTapOverlay();
    } else {
      await startAudioFallbackRecording(false);
    }
  }
}
