import { firebaseConfig, isFirebaseConfigured } from './firebase-config.js';
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import {
  getDatabase,
  ref,
  set,
  push,
  update,
  onValue,
  onDisconnect,
  serverTimestamp,
  get
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js';
import {
  getStorage,
  ref as storageRef,
  uploadBytes,
  getDownloadURL
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-storage.js';

// ================= SERVICE WORKER =================
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

// ================= YORDAMCHI FUNKSIYALAR =================
const $ = (id) => document.getElementById(id);

function showView(viewId) {
  document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
  $(viewId).classList.add('active');
}

function getOrCreateUid() {
  let uid = localStorage.getItem('sc_uid');
  if (!uid) {
    uid = 'u_' + crypto.randomUUID().slice(0, 12);
    localStorage.setItem('sc_uid', uid);
  }
  return uid;
}

async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

// Default PIN: 1234
async function getPinHash() {
  let hash = localStorage.getItem('sc_pin_hash');
  if (!hash) {
    hash = await sha256('1234');
    localStorage.setItem('sc_pin_hash', hash);
  }
  return hash;
}

// ================= E2EE (AES-GCM) =================
async function getCryptoKey(secret = 'secret-calc-chat-key-v1') {
  const raw = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret));
  return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

async function encryptText(plainText) {
  const key = await getCryptoKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(plainText);
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoded);
  return JSON.stringify({
    iv: Array.from(iv),
    data: Array.from(new Uint8Array(cipher))
  });
}

async function decryptText(payloadStr) {
  try {
    const { iv, data } = JSON.parse(payloadStr);
    const key = await getCryptoKey();
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: new Uint8Array(iv) },
      key,
      new Uint8Array(data)
    );
    return new TextDecoder().decode(plain);
  } catch {
    return '🔒 [Shifrlangan xabar]';
  }
}

// ================= KALKULYATOR =================
let calcCurrent = '0';
let calcPrev = null;
let calcOp = null;
let calcResetNext = false;

const calcOutput = $('calc-output');
const calcHistory = $('calc-history');

function updateCalcDisplay() {
  calcOutput.textContent = calcCurrent;
}

function compute(a, b, op) {
  const x = parseFloat(a);
  const y = parseFloat(b);
  if (op === '+') return x + y;
  if (op === '-') return x - y;
  if (op === '*') return x * y;
  if (op === '/') return y === 0 ? 'Error' : x / y;
  return y;
}

document.querySelectorAll('.calc-grid .btn').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const num = btn.dataset.num;
    const op = btn.dataset.op;
    const action = btn.dataset.action;

    if (num !== undefined) {
      if (calcResetNext) {
        calcCurrent = num === '.' ? '0.' : num;
        calcResetNext = false;
      } else if (num === '.' && calcCurrent.includes('.')) {
        return;
      } else {
        calcCurrent = calcCurrent === '0' && num !== '.' ? num : calcCurrent + num;
      }
      updateCalcDisplay();
      return;
    }

    if (op) {
      if (calcPrev !== null && calcOp && !calcResetNext) {
        calcCurrent = String(compute(calcPrev, calcCurrent, calcOp));
      }
      calcPrev = calcCurrent;
      calcOp = op;
      calcResetNext = true;
      calcHistory.textContent = `${calcPrev} ${btn.textContent}`;
      updateCalcDisplay();
      return;
    }

    if (action === 'clear') {
      calcCurrent = '0';
      calcPrev = null;
      calcOp = null;
      calcResetNext = false;
      calcHistory.textContent = '';
      updateCalcDisplay();
      return;
    }

    if (action === 'sign') {
      if (calcCurrent !== '0') {
        calcCurrent = calcCurrent.startsWith('-') ? calcCurrent.slice(1) : '-' + calcCurrent;
        updateCalcDisplay();
      }
      return;
    }

    if (action === 'percent') {
      calcCurrent = String(parseFloat(calcCurrent) / 100);
      updateCalcDisplay();
      return;
    }

    if (action === 'equals') {
      // PIN tekshirish
      const enteredHash = await sha256(calcCurrent);
      const savedHash = await getPinHash();
      if (enteredHash === savedHash && calcPrev === null) {
        calcCurrent = '0';
        calcHistory.textContent = '';
        updateCalcDisplay();
        openSecretArea();
        return;
      }

      if (calcPrev !== null && calcOp) {
        const res = compute(calcPrev, calcCurrent, calcOp);
        calcHistory.textContent = `${calcPrev} ${calcOp} ${calcCurrent} =`;
        calcCurrent = String(res);
        calcPrev = null;
        calcOp = null;
        calcResetNext = true;
        updateCalcDisplay();
      }
    }
  });
});

// ================= FIREBASE & CHAT HOLATI =================
let db = null;
let storage = null;
const myUid = getOrCreateUid();
let myUser = null;
let activeRoomId = null;
let activePartnerId = null;
let unsubMessages = null;
let unsubTyping = null;
let typingTimeout = null;
let usersMap = {};

if (isFirebaseConfigured()) {
  const app = initializeApp(firebaseConfig);
  db = getDatabase(app);
  storage = getStorage(app);
}

async function openSecretArea() {
  if (!db) {
    showView('auth-view');
    $('firebase-warning').classList.remove('hidden');
    $('auth-form').classList.add('hidden');
    return;
  }

  showView('auth-view');
  $('firebase-warning').classList.add('hidden');

  const userRef = ref(db, `users/${myUid}`);
  const snap = await get(userRef);

  if (snap.exists()) {
    myUser = snap.val();
    if (myUser.status === 'approved') {
      enterChatApp();
    } else {
      $('auth-form').classList.add('hidden');
      $('pending-box').classList.remove('hidden');
      onValue(userRef, (s) => {
        if (s.exists() && s.val().status === 'approved') {
          myUser = s.val();
          enterChatApp();
        }
      });
    }
    return;
  }

  // Yangi foydalanuvchi: admin bormi tekshiramiz
  const adminSnap = await get(ref(db, 'meta/adminId'));
  const isFirstAdmin = !adminSnap.exists();

  $('auth-form').classList.remove('hidden');
  $('pending-box').classList.add('hidden');
  if (isFirstAdmin) {
    $('auth-title').textContent = 'Admin Yaratish';
    $('auth-subtitle').textContent = 'Birinchi foydalanuvchi sifatida admin bo‘lasiz';
    $('invite-field').classList.add('hidden');
  } else {
    $('auth-title').textContent = 'Maxfiy Chat';
    $('auth-subtitle').textContent = 'Kirish uchun taklif kodi talab qilinadi';
    $('invite-field').classList.remove('hidden');
  }

  $('auth-form').onsubmit = async (e) => {
    e.preventDefault();
    const name = $('auth-name').value.trim();
    if (!name) return;

    if (isFirstAdmin) {
      const inviteCode = Math.random().toString(36).substring(2, 8).toUpperCase();
      await set(ref(db, 'meta'), { adminId: myUid, inviteCode });
      myUser = {
        name,
        avatar: '👑',
        role: 'admin',
        status: 'approved',
        online: true,
        lastSeen: serverTimestamp()
      };
      await set(userRef, myUser);
      enterChatApp();
    } else {
      const code = $('auth-invite').value.trim().toUpperCase();
      const realCodeSnap = await get(ref(db, 'meta/inviteCode'));
      if (!realCodeSnap.exists() || code !== realCodeSnap.val()) {
        alert('Taklif kodi noto‘g‘ri!');
        return;
      }
      myUser = {
        name,
        avatar: '🕵️',
        role: 'member',
        status: 'pending',
        online: true,
        lastSeen: serverTimestamp()
      };
      await set(userRef, myUser);
      $('auth-form').classList.add('hidden');
      $('pending-box').classList.remove('hidden');
      onValue(userRef, (s) => {
        if (s.exists() && s.val().status === 'approved') {
          myUser = s.val();
          enterChatApp();
        }
      });
    }
  };
}

$('auth-back-calc').addEventListener('click', () => showView('calc-view'));
$('lock-app-btn').addEventListener('click', () => showView('calc-view'));

// ================= BILDIRISHNOMA (NOTIFICATION & SOUND) =================
let sharedAudioCtx = null;

function unlockAudio() {
  try {
    if (!sharedAudioCtx) {
      sharedAudioCtx = new (window.AudioContext || window.webkitAudioContext)();
    }
    if (sharedAudioCtx.state === 'suspended') {
      sharedAudioCtx.resume();
    }
  } catch {}
}

document.addEventListener('touchstart', unlockAudio, { passive: true });
document.addEventListener('click', unlockAudio, { passive: true });

function playNotifySound() {
  try {
    unlockAudio();
    if (!sharedAudioCtx) return;
    const osc = sharedAudioCtx.createOscillator();
    const gain = sharedAudioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, sharedAudioCtx.currentTime);
    gain.gain.setValueAtTime(0.12, sharedAudioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, sharedAudioCtx.currentTime + 0.2);
    osc.connect(gain);
    gain.connect(sharedAudioCtx.destination);
    osc.start();
    osc.stop(sharedAudioCtx.currentTime + 0.2);
  } catch {}
}

function showIncomingNotification() {
  playNotifySound();
  if ('Notification' in window && Notification.permission === 'granted' && document.hidden) {
    new Notification('Yangi xabar', {
      body: 'Yangi xabar',
      silent: false
    });
  }
}

// ================= ASOSIY CHAT ILOVASI =================
function enterChatApp() {
  showView('chat-view');
  if ('Notification' in window && Notification.permission === 'default') {
    Notification.requestPermission().catch(() => {});
  }
  setupPresence();
  listenUsers();
}

function setupPresence() {
  const userStatusRef = ref(db, `users/${myUid}`);
  update(userStatusRef, { online: true, lastSeen: serverTimestamp() });
  onDisconnect(userStatusRef).update({ online: false, lastSeen: serverTimestamp() });
}

function listenUsers() {
  onValue(ref(db, 'users'), (snap) => {
    usersMap = snap.val() || {};
    renderContacts();
    renderPendingAdminList();
    if (activePartnerId && usersMap[activePartnerId]) {
      updatePartnerHeader(usersMap[activePartnerId]);
    }
  });
}

function renderContacts() {
  const list = $('contacts-list');
  list.innerHTML = '';

  // Umumiy maxfiy guruh
  const groupEl = document.createElement('div');
  groupEl.className = 'contact-item';
  groupEl.innerHTML = `
    <div class="avatar">🛡️<span class="online-dot online"></span></div>
    <div class="contact-meta">
      <div class="contact-name">Umumiy Maxfiy Chat</div>
      <div class="contact-sub">Barcha tasdiqlangan a'zolar</div>
    </div>
  `;
  groupEl.onclick = () => openRoom('global_room', 'Umumiy Maxfiy Chat', null);
  list.appendChild(groupEl);

  // Shaxsiy chatlar
  Object.entries(usersMap).forEach(([uid, u]) => {
    if (uid === myUid || u.status !== 'approved') return;
    const item = document.createElement('div');
    item.className = 'contact-item';
    item.innerHTML = `
      <div class="avatar">${u.avatar || '👤'}<span class="online-dot ${u.online ? 'online' : ''}"></span></div>
      <div class="contact-meta">
        <div class="contact-name">${escapeHtml(u.name)}</div>
        <div class="contact-sub">${u.online ? 'Onlayn' : 'Oflayn'}</div>
      </div>
    `;
    const roomId = [myUid, uid].sort().join('__');
    item.onclick = () => openRoom(roomId, u.name, uid);
    list.appendChild(item);
  });
}

function updatePartnerHeader(partner) {
  $('header-status').textContent = partner.online ? 'Onlayn' : 'Oflayn';
}

function openRoom(roomId, title, partnerId) {
  activeRoomId = roomId;
  activePartnerId = partnerId;

  $('contacts-panel').classList.remove('active');
  $('room-panel').classList.add('active');
  $('back-to-contacts').classList.remove('hidden');
  $('header-title').textContent = title;

  if (partnerId && usersMap[partnerId]) {
    updatePartnerHeader(usersMap[partnerId]);
  } else {
    $('header-status').textContent = 'Shifrlangan guruh';
  }

  if (unsubMessages) unsubMessages();
  if (unsubTyping) unsubTyping();

  let lastSeenMsgTime = Date.now();
  const msgRef = ref(db, `rooms/${roomId}/messages`);
  unsubMessages = onValue(msgRef, async (snap) => {
    const data = snap.val() || {};
    const entries = Object.entries(data).sort((a, b) => (a[1].createdAt || 0) - (b[1].createdAt || 0));
    const list = $('messages-list');
    list.innerHTML = '';

    for (const [, m] of entries) {
      const div = document.createElement('div');
      const isMine = m.senderId === myUid;
      div.className = `msg ${isMine ? 'mine' : 'theirs'}`;

      let bodyHtml = '';
      if (!isMine && !partnerId) {
        bodyHtml += `<div class="msg-sender">${escapeHtml(m.senderName || 'A’zo')}</div>`;
      }

      let previewText = 'Yangi xabar';
      if (m.type === 'text') {
        const plain = await decryptText(m.encryptedText);
        previewText = plain;
        bodyHtml += `<div>${escapeHtml(plain)}</div>`;
      } else if (m.type === 'image') {
        previewText = '📷 Rasm';
        bodyHtml += `<img src="${m.mediaUrl}" alt="Rasm" loading="lazy" />`;
      } else if (m.type === 'video') {
        previewText = '🎥 Video';
        bodyHtml += `<video src="${m.mediaUrl}" controls playsinline></video>`;
      } else if (m.type === 'voice') {
        previewText = '🎤 Ovozli xabar';
        bodyHtml += `<audio src="${m.mediaUrl}" controls></audio>`;
      }

      if (!isMine && (m.createdAt || 0) > lastSeenMsgTime) {
        lastSeenMsgTime = m.createdAt;
        showIncomingNotification();
      }

      const timeStr = m.createdAt
        ? new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        : '';
      bodyHtml += `<div class="msg-time">${timeStr}</div>`;

      div.innerHTML = bodyHtml;
      list.appendChild(div);
    }
    list.scrollTop = list.scrollHeight;
  });

  // Typing indikator
  const typingRef = ref(db, `rooms/${roomId}/typing`);
  unsubTyping = onValue(typingRef, (snap) => {
    const t = snap.val() || {};
    const othersTyping = Object.keys(t).filter((id) => id !== myUid && t[id]);
    if (othersTyping.length > 0) {
      $('header-status').textContent = 'Yozmoqda...';
    } else if (partnerId && usersMap[partnerId]) {
      updatePartnerHeader(usersMap[partnerId]);
    } else {
      $('header-status').textContent = 'Shifrlangan guruh';
    }
  });
}

$('back-to-contacts').addEventListener('click', () => {
  if (activeRoomId) {
    set(ref(db, `rooms/${activeRoomId}/typing/${myUid}`), null);
  }
  activeRoomId = null;
  activePartnerId = null;
  $('room-panel').classList.remove('active');
  $('contacts-panel').classList.add('active');
  $('back-to-contacts').classList.add('hidden');
  $('header-title').textContent = 'Maxfiy Chat';
  $('header-status').textContent = 'Shifrlangan';
});

// ================= XABAR YUBORISH =================
const msgInput = $('message-input');
const sendBtn = $('send-btn');
const voiceBtn = $('voice-btn');

msgInput.addEventListener('input', () => {
  const hasText = msgInput.value.trim().length > 0;
  sendBtn.classList.toggle('hidden', !hasText);
  voiceBtn.classList.toggle('hidden', hasText);

  if (!activeRoomId) return;
  set(ref(db, `rooms/${activeRoomId}/typing/${myUid}`), hasText ? true : null);
  clearTimeout(typingTimeout);
  typingTimeout = setTimeout(() => {
    if (activeRoomId) set(ref(db, `rooms/${activeRoomId}/typing/${myUid}`), null);
  }, 2000);
});

$('message-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = msgInput.value.trim();
  if (!text || !activeRoomId) return;

  msgInput.value = '';
  sendBtn.classList.add('hidden');
  voiceBtn.classList.remove('hidden');
  set(ref(db, `rooms/${activeRoomId}/typing/${myUid}`), null);

  const encryptedText = await encryptText(text);
  await push(ref(db, `rooms/${activeRoomId}/messages`), {
    senderId: myUid,
    senderName: myUser.name,
    type: 'text',
    encryptedText,
    createdAt: Date.now()
  });
});

// ================= RASM, VIDEO VA OVOZ (STORAGE'SIZ BEPUL REJIM) =================
function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

function compressImageToDataUrl(file, maxSize = 900, quality = 0.72) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      let { width, height } = img;
      if (width > maxSize || height > maxSize) {
        if (width > height) {
          height = Math.round((height * maxSize) / width);
          width = maxSize;
        } else {
          width = Math.round((width * maxSize) / height);
          height = maxSize;
        }
      }
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      canvas.getContext('2d').drawImage(img, 0, 0, width, height);
      URL.revokeObjectURL(url);
      resolve(canvas.toDataURL('image/jpeg', quality));
    };
    img.onerror = reject;
    img.src = url;
  });
}

$('media-input').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file || !activeRoomId) return;
  e.target.value = '';

  try {
    const isVideo = file.type.startsWith('video');
    if (isVideo && file.size > 3 * 1024 * 1024) {
      alert('Bepul rejimda video hajmi 3 MB dan oshmasligi kerak.');
      return;
    }

    const mediaUrl = isVideo
      ? await blobToDataUrl(file)
      : await compressImageToDataUrl(file);

    await push(ref(db, `rooms/${activeRoomId}/messages`), {
      senderId: myUid,
      senderName: myUser.name,
      type: isVideo ? 'video' : 'image',
      mediaUrl,
      createdAt: Date.now()
    });
  } catch (err) {
    alert('Media yuborishda xatolik yuz berdi.');
    console.error(err);
  }
});

// ================= OVOZLI XABAR =================
let mediaRecorder = null;
let audioChunks = [];
let recInterval = null;
let recSeconds = 0;

voiceBtn.addEventListener('click', async () => {
  if (!activeRoomId) return;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    mediaRecorder = new MediaRecorder(stream);
    audioChunks = [];
    recSeconds = 0;

    mediaRecorder.ondataavailable = (e) => {
      if (e.data.size > 0) audioChunks.push(e.data);
    };

    mediaRecorder.start();
    $('recording-bar').classList.remove('hidden');
    $('message-form').classList.add('hidden');
    $('rec-timer').textContent = '00:00';

    recInterval = setInterval(() => {
      recSeconds++;
      const m = String(Math.floor(recSeconds / 60)).padStart(2, '0');
      const s = String(recSeconds % 60).padStart(2, '0');
      $('rec-timer').textContent = `${m}:${s}`;
    }, 1000);
  } catch {
    alert('Mikrofonga ruxsat berilmadi.');
  }
});

function stopRecordingUI() {
  clearInterval(recInterval);
  $('recording-bar').classList.add('hidden');
  $('message-form').classList.remove('hidden');
}

$('cancel-rec-btn').addEventListener('click', () => {
  if (mediaRecorder && mediaRecorder.state !== 'inactive') {
    mediaRecorder.onstop = () => mediaRecorder.stream.getTracks().forEach((t) => t.stop());
    mediaRecorder.stop();
  }
  stopRecordingUI();
});

$('send-rec-btn').addEventListener('click', () => {
  if (!mediaRecorder || mediaRecorder.state === 'inactive') return;
  mediaRecorder.onstop = async () => {
    mediaRecorder.stream.getTracks().forEach((t) => t.stop());
    const mimeType = mediaRecorder.mimeType || 'audio/webm';
    const blob = new Blob(audioChunks, { type: mimeType });
    try {
      const mediaUrl = await blobToDataUrl(blob);
      await push(ref(db, `rooms/${activeRoomId}/messages`), {
        senderId: myUid,
        senderName: myUser.name,
        type: 'voice',
        mediaUrl,
        createdAt: Date.now()
      });
    } catch (err) {
      alert('Ovozli xabar yuborishda xatolik: ' + (err?.message || err));
    }
  };
  mediaRecorder.stop();
  stopRecordingUI();
});

// ================= PROFIL VA ADMIN PANELI =================
$('open-profile-btn').addEventListener('click', async () => {
  $('profile-modal').classList.remove('hidden');
  $('profile-avatar').textContent = myUser.avatar || '👤';
  $('profile-name-display').textContent = myUser.name;
  $('profile-role-badge').textContent = myUser.role === 'admin' ? 'Admin' : 'A’zo';
  $('edit-name-input').value = myUser.name;

  if (myUser.role === 'admin') {
    $('admin-section').classList.remove('hidden');
    const codeSnap = await get(ref(db, 'meta/inviteCode'));
    $('admin-invite-code').textContent = codeSnap.val() || '---';
    renderPendingAdminList();
  } else {
    $('admin-section').classList.add('hidden');
  }
});

$('close-profile-btn').addEventListener('click', () => {
  $('profile-modal').classList.add('hidden');
});

$('save-name-btn').addEventListener('click', async () => {
  const newName = $('edit-name-input').value.trim();
  if (!newName) return;
  myUser.name = newName;
  await update(ref(db, `users/${myUid}`), { name: newName });
  $('profile-name-display').textContent = newName;
  alert('Ism saqlandi!');
});

$('save-pin-btn').addEventListener('click', async () => {
  const pin = $('edit-pin-input').value.trim();
  if (!/^\d{4,10}$/.test(pin)) {
    alert('PIN kamida 4 ta raqamdan iborat bo‘lishi kerak.');
    return;
  }
  const hash = await sha256(pin);
  localStorage.setItem('sc_pin_hash', hash);
  $('edit-pin-input').value = '';
  alert('Yangi PIN saqlandi!');
});

$('copy-invite-btn').addEventListener('click', () => {
  navigator.clipboard.writeText($('admin-invite-code').textContent);
  alert('Taklif kodi nusxalandi!');
});

$('regen-invite-btn').addEventListener('click', async () => {
  const newCode = Math.random().toString(36).substring(2, 8).toUpperCase();
  await set(ref(db, 'meta/inviteCode'), newCode);
  $('admin-invite-code').textContent = newCode;
});

function renderPendingAdminList() {
  if (!myUser || myUser.role !== 'admin') return;
  const container = $('pending-users-list');
  container.innerHTML = '';

  const pending = Object.entries(usersMap).filter(([, u]) => u.status === 'pending');
  if (pending.length === 0) {
    container.innerHTML = '<p class="muted">Kutilayotgan so‘rovlar yo‘q.</p>';
    return;
  }

  pending.forEach(([uid, u]) => {
    const row = document.createElement('div');
    row.className = 'pending-user-row';
    row.innerHTML = `
      <span>${escapeHtml(u.name)}</span>
      <div class="inline-row">
        <button class="small-btn success">Tasdiqlash</button>
        <button class="small-btn danger">Rad etish</button>
      </div>
    `;
    const [approveBtn, rejectBtn] = row.querySelectorAll('button');
    approveBtn.onclick = () => update(ref(db, `users/${uid}`), { status: 'approved' });
    rejectBtn.onclick = () => set(ref(db, `users/${uid}`), null);
    container.appendChild(row);
  });
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

