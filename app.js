(() => {
  'use strict';

  // DOM 元素
  const body = document.body;
  const timeDisplay = document.getElementById('time-display');
  const subStatus = document.getElementById('sub-status');
  const statusBadge = document.getElementById('status-badge');
  const ringProgress = document.getElementById('ring-progress');

  const startPauseBtn = document.getElementById('start-pause-btn');
  const startPauseIcon = document.getElementById('start-pause-icon');
  const startPauseLabel = document.getElementById('start-pause-label');
  const resetBtn = document.getElementById('reset-btn');
  const plusOneMinBtn = document.getElementById('plus-one-min-btn');
  const stopAlarmBtn = document.getElementById('stop-alarm-btn');
  const fullscreenBtn = document.getElementById('fullscreen-btn');

  const inputHours = document.getElementById('input-hours');
  const inputMinutes = document.getElementById('input-minutes');
  const inputSeconds = document.getElementById('input-seconds');
  const stepperButtons = document.querySelectorAll('.stepper-btn');
  const presetChips = document.querySelectorAll('.preset-chip');

  const soundSelect = document.getElementById('sound-select');
  const volumeRange = document.getElementById('volume-range');
  const volumeValue = document.getElementById('volume-value');
  const muteBtn = document.getElementById('mute-btn');
  const flashToggle = document.getElementById('flash-toggle');
  const testAlertBtn = document.getElementById('test-alert-btn');

  // 進度環圓周長 (r = 144)
  const RING_RADIUS = 144;
  const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
  ringProgress.style.strokeDasharray = `${RING_CIRCUMFERENCE}`;
  ringProgress.style.strokeDashoffset = '0';

  // 狀態
  let state = 'idle'; // 'idle' | 'running' | 'paused' | 'alarm'
  let configuredSeconds = 300; // 預設 5 分鐘
  let totalDurationMs = configuredSeconds * 1000;
  let remainingMs = totalDurationMs;
  let targetTimestamp = 0;

  let rafId = null;
  let fallbackIntervalId = null;
  let alarmIntervalId = null;
  let titleFlashIntervalId = null;
  let testFlashTimeoutId = null;

  // 音訊狀態
  let audioCtx = null;
  let isMuted = false;
  let lastNonZeroVolume = 80;

  const DEFAULT_TITLE = '精準倒數計時器';

  // === 音訊合成引擎 (Web Audio API) ===
  function ensureAudioContext() {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return null;
    if (!audioCtx) {
      audioCtx = new AudioContextClass();
    }
    if (audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
    return audioCtx;
  }

  function getEffectiveVolume() {
    if (isMuted) return 0;
    return Number(volumeRange.value) / 100;
  }

  function playTone(ctx, { freq, startOffset, duration, type = 'sine', gainPeak = 0.35 }) {
    const vol = getEffectiveVolume();
    if (vol <= 0) return;

    const now = ctx.currentTime + startOffset;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);

    const peak = Math.max(0.001, gainPeak * vol);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(peak, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  function playAlertPattern() {
    const ctx = ensureAudioContext();
    if (!ctx || getEffectiveVolume() <= 0) return;

    const soundType = soundSelect.value;

    if (soundType === 'beep') {
      // 經典三連短逼逼聲
      [0, 0.16, 0.32].forEach((offset, idx) => {
        playTone(ctx, {
          freq: idx === 2 ? 1174.66 : 880,
          startOffset: offset,
          duration: 0.12,
          type: 'square',
          gainPeak: 0.22,
        });
      });
    } else if (soundType === 'chime') {
      // 清脆雙音鐘聲 (C6 -> G5)
      playTone(ctx, {
        freq: 1046.5,
        startOffset: 0,
        duration: 0.45,
        type: 'sine',
        gainPeak: 0.45,
      });
      playTone(ctx, {
        freq: 2093,
        startOffset: 0,
        duration: 0.25,
        type: 'triangle',
        gainPeak: 0.15,
      });
      playTone(ctx, {
        freq: 783.99,
        startOffset: 0.26,
        duration: 0.65,
        type: 'sine',
        gainPeak: 0.42,
      });
    } else {
      // 急促警報聲 (高低交替)
      [0, 0.14, 0.28, 0.42].forEach((offset, idx) => {
        playTone(ctx, {
          freq: idx % 2 === 0 ? 1020 : 740,
          startOffset: offset,
          duration: 0.13,
          type: 'sawtooth',
          gainPeak: 0.22,
        });
      });
    }
  }

  // === 時間格式化與介面同步 ===
  function formatTimeMs(ms) {
    const clampedMs = Math.max(0, ms);
    const totalSec = Math.ceil(clampedMs / 1000);
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    return [h, m, s].map((v) => String(v).padStart(2, '0')).join(':');
  }

  function splitSeconds(totalSec) {
    const safe = Math.max(0, Math.floor(totalSec));
    const h = Math.min(99, Math.floor(safe / 3600));
    const m = Math.floor((safe % 3600) / 60);
    const s = safe % 60;
    return { h, m, s };
  }

  function syncInputsFromConfigured() {
    const { h, m, s } = splitSeconds(configuredSeconds);
    inputHours.value = h;
    inputMinutes.value = m;
    inputSeconds.value = s;
    highlightActivePreset();
  }

  function highlightActivePreset() {
    presetChips.forEach((chip) => {
      const sec = Number(chip.dataset.seconds);
      chip.classList.toggle('active', sec === configuredSeconds);
    });
  }

  function updateRing(ms) {
    if (totalDurationMs <= 0) {
      ringProgress.style.strokeDashoffset = `${RING_CIRCUMFERENCE}`;
      return;
    }
    const fraction = Math.max(0, Math.min(1, ms / totalDurationMs));
    ringProgress.style.strokeDashoffset = `${RING_CIRCUMFERENCE * (1 - fraction)}`;
  }

  function setInputsDisabled(disabled) {
    inputHours.disabled = disabled;
    inputMinutes.disabled = disabled;
    inputSeconds.disabled = disabled;
    stepperButtons.forEach((btn) => {
      btn.disabled = disabled;
    });
  }

  function updateUI() {
    body.classList.remove('state-running', 'state-paused', 'state-alarm');

    const formatted = formatTimeMs(remainingMs);
    timeDisplay.textContent = formatted;
    updateRing(remainingMs);

    if (state === 'idle') {
      statusBadge.textContent = '準備就緒';
      subStatus.textContent =
        configuredSeconds > 0
          ? '點擊「開始倒數」或調整右側時間'
          : '請先設定大於 0 秒的倒數時間';
      startPauseIcon.textContent = '▶';
      startPauseLabel.textContent = '開始倒數';
      startPauseBtn.disabled = configuredSeconds <= 0;
      stopAlarmBtn.classList.add('hidden');
      setInputsDisabled(false);
      document.title = DEFAULT_TITLE;
    } else if (state === 'running') {
      body.classList.add('state-running');
      statusBadge.textContent = '倒數中';
      subStatus.textContent = '計時進行中，可按空白鍵暫停';
      startPauseIcon.textContent = '⏸';
      startPauseLabel.textContent = '暫停';
      startPauseBtn.disabled = false;
      stopAlarmBtn.classList.add('hidden');
      setInputsDisabled(true);
      document.title = `${formatted} - 倒數計時器`;
    } else if (state === 'paused') {
      body.classList.add('state-paused');
      statusBadge.textContent = '已暫停';
      subStatus.textContent = '點擊「繼續」接續倒數，或重設時間';
      startPauseIcon.textContent = '▶';
      startPauseLabel.textContent = '繼續倒數';
      startPauseBtn.disabled = remainingMs <= 0;
      stopAlarmBtn.classList.add('hidden');
      setInputsDisabled(false);
      document.title = `⏸ ${formatted} - 倒數計時器`;
    } else if (state === 'alarm') {
      body.classList.add('state-alarm');
      statusBadge.textContent = '時間到！';
      subStatus.textContent = '倒數結束，請點擊按鈕或按空白鍵停止提醒';
      startPauseIcon.textContent = '▶';
      startPauseLabel.textContent = '重新開始';
      startPauseBtn.disabled = false;
      stopAlarmBtn.classList.remove('hidden');
      setInputsDisabled(false);
    }
  }

  // === 倒數核心 ===
  function clearTimers() {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (fallbackIntervalId !== null) {
      clearInterval(fallbackIntervalId);
      fallbackIntervalId = null;
    }
  }

  function tick() {
    if (state !== 'running') return;

    const now = Date.now();
    remainingMs = Math.max(0, targetTimestamp - now);

    const formatted = formatTimeMs(remainingMs);
    timeDisplay.textContent = formatted;
    updateRing(remainingMs);
    document.title = `${formatted} - 倒數計時器`;

    if (remainingMs <= 0) {
      triggerAlarm();
      return;
    }

    rafId = requestAnimationFrame(tick);
  }

  function startTimer() {
    ensureAudioContext();

    if (state === 'alarm') {
      stopAlarm();
      remainingMs = configuredSeconds * 1000;
      totalDurationMs = remainingMs;
    }

    if (state === 'idle') {
      totalDurationMs = configuredSeconds * 1000;
      remainingMs = totalDurationMs;
    }

    if (remainingMs <= 0) return;

    state = 'running';
    targetTimestamp = Date.now() + remainingMs;
    clearTimers();
    updateUI();

    rafId = requestAnimationFrame(tick);
    // 背景分頁保底計時，確保切分頁也能準時觸發提醒
    fallbackIntervalId = setInterval(() => {
      if (state === 'running' && Date.now() >= targetTimestamp) {
        remainingMs = 0;
        triggerAlarm();
      }
    }, 150);
  }

  function pauseTimer() {
    if (state !== 'running') return;
    remainingMs = Math.max(0, targetTimestamp - Date.now());
    clearTimers();
    state = 'paused';
    updateUI();
  }

  function resetTimer() {
    clearTimers();
    stopAlarm();
    state = 'idle';
    totalDurationMs = configuredSeconds * 1000;
    remainingMs = totalDurationMs;
    updateUI();
  }

  // === 時間到：閃爍與聲響提醒 ===
  function triggerAlarm() {
    clearTimers();
    clearTestFlash();

    remainingMs = 0;
    state = 'alarm';
    updateUI();

    // 畫面閃爍
    if (flashToggle.checked) {
      body.classList.add('is-flashing');
    }

    // 立即發出提醒聲並循環播放
    playAlertPattern();
    alarmIntervalId = setInterval(() => {
      playAlertPattern();
    }, 1250);

    // 瀏覽器分頁標題閃爍
    let titleToggle = false;
    document.title = '⏰ 時間到！- 倒數計時器';
    titleFlashIntervalId = setInterval(() => {
      titleToggle = !titleToggle;
      document.title = titleToggle ? '🔴 倒數結束！' : '⏰ 時間到！- 倒數計時器';
    }, 650);
  }

  function stopAlarm() {
    body.classList.remove('is-flashing');

    if (alarmIntervalId !== null) {
      clearInterval(alarmIntervalId);
      alarmIntervalId = null;
    }
    if (titleFlashIntervalId !== null) {
      clearInterval(titleFlashIntervalId);
      titleFlashIntervalId = null;
    }

    if (state === 'alarm') {
      state = 'idle';
      totalDurationMs = configuredSeconds * 1000;
      remainingMs = totalDurationMs;
      updateUI();
    }
  }

  function clearTestFlash() {
    if (testFlashTimeoutId !== null) {
      clearTimeout(testFlashTimeoutId);
      testFlashTimeoutId = null;
    }
    if (state !== 'alarm') {
      body.classList.remove('is-flashing');
    }
  }

  // === 手動調整時間 ===
  function applyManualInputs() {
    if (state === 'running') return;
    if (state === 'alarm') stopAlarm();

    const h = clampInt(inputHours.value, 0, 99);
    const m = clampInt(inputMinutes.value, 0, 59);
    const s = clampInt(inputSeconds.value, 0, 59);

    inputHours.value = h;
    inputMinutes.value = m;
    inputSeconds.value = s;

    configuredSeconds = h * 3600 + m * 60 + s;
    totalDurationMs = configuredSeconds * 1000;
    remainingMs = totalDurationMs;
    state = 'idle';

    highlightActivePreset();
    updateUI();
  }

  function setConfiguredSeconds(seconds) {
    clearTimers();
    stopAlarm();
    configuredSeconds = Math.max(0, Math.min(99 * 3600 + 59 * 60 + 59, seconds));
    totalDurationMs = configuredSeconds * 1000;
    remainingMs = totalDurationMs;
    state = 'idle';
    syncInputsFromConfigured();
    updateUI();
  }

  function adjustUnit(unit, delta) {
    if (state === 'running') return;
    if (state === 'alarm') stopAlarm();

    const limits = {
      hours: { el: inputHours, max: 99 },
      minutes: { el: inputMinutes, max: 59 },
      seconds: { el: inputSeconds, max: 59 },
    };

    const item = limits[unit];
    if (!item) return;

    let current = clampInt(item.el.value, 0, item.max);
    let next = current + delta;

    // 循環加減方便快速調整
    if (next > item.max) next = 0;
    if (next < 0) next = item.max;

    item.el.value = next;
    applyManualInputs();
  }

  function clampInt(val, min, max) {
    const parsed = parseInt(val, 10);
    if (Number.isNaN(parsed)) return min;
    return Math.max(min, Math.min(max, parsed));
  }

  // === 事件綁定 ===
  startPauseBtn.addEventListener('click', () => {
    if (state === 'running') {
      pauseTimer();
    } else {
      startTimer();
    }
  });

  resetBtn.addEventListener('click', () => {
    resetTimer();
  });

  stopAlarmBtn.addEventListener('click', () => {
    stopAlarm();
  });

  plusOneMinBtn.addEventListener('click', () => {
    if (state === 'alarm') {
      setConfiguredSeconds(60);
      return;
    }

    if (state === 'running') {
      targetTimestamp += 60000;
      totalDurationMs += 60000;
      remainingMs = Math.max(0, targetTimestamp - Date.now());
      updateRing(remainingMs);
      timeDisplay.textContent = formatTimeMs(remainingMs);
    } else if (state === 'paused') {
      remainingMs += 60000;
      totalDurationMs = Math.max(totalDurationMs, remainingMs);
      updateUI();
    } else {
      setConfiguredSeconds(configuredSeconds + 60);
    }
  });

  // 手動輸入監聽
  [inputHours, inputMinutes, inputSeconds].forEach((input) => {
    input.addEventListener('change', applyManualInputs);
    input.addEventListener('input', () => {
      if (input.value === '') return;
      applyManualInputs();
    });

    // 滑鼠滾輪微調
    input.addEventListener(
      'wheel',
      (e) => {
        if (input.disabled) return;
        e.preventDefault();
        const unit =
          input === inputHours ? 'hours' : input === inputMinutes ? 'minutes' : 'seconds';
        adjustUnit(unit, e.deltaY < 0 ? 1 : -1);
      },
      { passive: false }
    );
  });

  // 加減按鈕
  stepperButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      adjustUnit(btn.dataset.unit, Number(btn.dataset.delta));
    });
  });

  // 快速預設按鈕
  presetChips.forEach((chip) => {
    chip.addEventListener('click', () => {
      setConfiguredSeconds(Number(chip.dataset.seconds));
    });
  });

  // 音量與靜音控制
  function updateVolumeUI() {
    const val = Number(volumeRange.value);
    volumeValue.textContent = isMuted || val === 0 ? '靜音' : `${val}%`;
    muteBtn.textContent = isMuted || val === 0 ? '🔇' : val < 45 ? '🔉' : '🔊';
  }

  volumeRange.addEventListener('input', () => {
    const val = Number(volumeRange.value);
    if (val > 0) {
      isMuted = false;
      lastNonZeroVolume = val;
    }
    updateVolumeUI();
  });

  muteBtn.addEventListener('click', () => {
    if (isMuted || Number(volumeRange.value) === 0) {
      isMuted = false;
      volumeRange.value = lastNonZeroVolume || 80;
    } else {
      isMuted = true;
    }
    updateVolumeUI();
  });

  flashToggle.addEventListener('change', () => {
    if (state === 'alarm') {
      body.classList.toggle('is-flashing', flashToggle.checked);
    }
  });

  // 測試聲響與閃爍
  testAlertBtn.addEventListener('click', () => {
    ensureAudioContext();
    playAlertPattern();

    if (flashToggle.checked && state !== 'alarm') {
      clearTestFlash();
      body.classList.add('is-flashing');
      testFlashTimeoutId = setTimeout(() => {
        if (state !== 'alarm') {
          body.classList.remove('is-flashing');
        }
        testFlashTimeoutId = null;
      }, 1400);
    }
  });

  // 全螢幕切換
  fullscreenBtn.addEventListener('click', () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  });

  // 鍵盤快捷鍵
  document.addEventListener('keydown', (e) => {
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') {
      if (e.key === 'Enter') {
        document.activeElement.blur();
        applyManualInputs();
      }
      return;
    }

    if (e.code === 'Space') {
      e.preventDefault();
      if (state === 'alarm') {
        stopAlarm();
      } else if (state === 'running') {
        pauseTimer();
      } else {
        startTimer();
      }
    } else if (e.key === 'Escape') {
      if (state === 'alarm') {
        stopAlarm();
      }
    } else if (e.key.toLowerCase() === 'r') {
      resetTimer();
    }
  });

  // 初始化
  syncInputsFromConfigured();
  updateVolumeUI();
  updateUI();
})();
