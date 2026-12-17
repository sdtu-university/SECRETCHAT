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
let replyState = null;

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
    } else if (myUser.status === 'blocked') {
      $('auth-form').classList.add('hidden');
      $('pending-box').classList.remove('hidden');
      $('pending-box').innerHTML = `
        <h3>Kirish cheklangan</h3>
        <p class="muted">Siz admin tomonidan bloklangansiz.</p>
      `;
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

const verifiedBadgeSvg = `<span class="verified-badge" title="Admin"><svg width="15" height="15" viewBox="0 0 24 24" fill="#3b82f6"><path d="M22.5 12.5c0-1.58-.875-2.95-2.148-3.6.154-.435.238-.905.238-1.4 0-2.21-1.71-3.998-3.818-3.998-.47 0-.92.084-1.336.25C14.818 2.415 13.51 1.5 12 1.5s-2.816.917-3.437 2.25c-.415-.165-.866-.25-1.336-.25-2.11 0-3.818 1.79-3.818 4 0 .494.083.964.237 1.4-1.272.65-2.147 2.018-2.147 3.6 0 1.495.782 2.798 1.942 3.486-.02.17-.032.34-.032.514 0 2.21 1.708 4 3.818 4 .47 0 .92-.086 1.335-.25.62 1.334 1.926 2.25 3.437 2.25 1.512 0 2.818-.916 3.437-2.25.415.163.865.248 1.336.248 2.11 0 3.818-1.79 3.818-4 0-.174-.012-.344-.033-.513 1.158-.687 1.943-1.99 1.943-3.484zm-6.616-3.334l-4.334 6.5c-.145.217-.382.334-.625.334-.143 0-.288-.04-.416-.126l-.115-.094-2.415-2.415c-.293-.293-.293-.768 0-1.06s.768-.294 1.06 0l1.77 1.767 3.825-5.74c.23-.345.696-.436 1.04-.207.346.23.44.696.21 1.04z"/></svg></span>`;

function renderContacts() {
  const list = $('contacts-list');
  list.innerHTML = '';

  const userSvg = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#10b981" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>`;

  // Shaxsiy chatlar
  Object.entries(usersMap).forEach(([uid, u]) => {
    if (uid === myUid || u.status !== 'approved') return;
    const item = document.createElement('div');
    item.className = 'contact-item';
    const badge = u.role === 'admin' ? verifiedBadgeSvg : '';
    item.innerHTML = `
      <div class="avatar">${userSvg}<span class="online-dot ${u.online ? 'online' : ''}"></span></div>
      <div class="contact-meta">
        <div class="contact-name">${escapeHtml(u.name)}${badge}</div>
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
    const frag = document.createDocumentFragment();

    for (const [msgId, m] of entries) {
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
        bodyHtml += `<img src="${safeMediaUrl(m.mediaUrl)}" alt="Rasm" loading="lazy" />`;
      } else if (m.type === 'video') {
        previewText = '🎥 Video';
        bodyHtml += `<video src="${safeMediaUrl(m.mediaUrl)}" controls playsinline></video>`;
      } else if (m.type === 'voice') {
        previewText = '🎤 Ovozli xabar';
        bodyHtml += `<audio src="${safeMediaUrl(m.mediaUrl)}" controls></audio>`;
      }

      if (!isMine && !m.readBy?.[myUid]) {
        update(ref(db, `rooms/${roomId}/messages/${msgId}/readBy`), { [myUid]: true });
      }

      if (!isMine && (m.createdAt || 0) > lastSeenMsgTime) {
        lastSeenMsgTime = m.createdAt;
        showIncomingNotification();
      }

      if (m.replyTo) {
        bodyHtml += `<div class="reply-quote"><strong>${escapeHtml(m.replyTo.senderName)}:</strong> ${escapeHtml(m.replyTo.text)}</div>`;
      }

      const reactions = m.reactions ? Object.values(m.reactions) : [];
      if (reactions.length > 0) {
        const counts = {};
        reactions.forEach((r) => (counts[r] = (counts[r] || 0) + 1));
        bodyHtml += `<div class="reactions-row">${Object.entries(counts)
          .map(([em, c]) => `<span class="reaction-pill">${em} ${c > 1 ? c : ''}</span>`)
          .join('')}</div>`;
      }

      const timeStr = m.createdAt
        ? new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        : '';
      const isRead = isMine && m.readBy && Object.keys(m.readBy).some((id) => id !== myUid);
      const tickHtml = isMine ? `<span class="read-tick">${isRead ? '✓✓' : '✓'}</span>` : '';
      const delBtnHtml = myUser.role === 'admin' ? `<button class="msg-del-btn" title="O'chirish">🗑️</button>` : '';
      bodyHtml += `
        <div class="msg-actions">
          <button class="react-btn" data-reply="1" title="Javob">↩️</button>
          <button class="react-btn" data-emoji="❤️">❤️</button>
          <button class="react-btn" data-emoji="👍">👍</button>
        </div>
        <div class="msg-time"><span>${timeStr}</span>${tickHtml}${delBtnHtml}</div>
      `;

      div.innerHTML = bodyHtml;
      div.querySelector('[data-reply]')?.addEventListener('click', () => {
        replyState = { senderName: m.senderName || 'A’zo', text: previewText.slice(0, 60) };
        $('reply-to-name').textContent = replyState.senderName;
        $('reply-to-preview').textContent = replyState.text;
        $('reply-bar').classList.remove('hidden');
        $('message-input').focus();
      });
      div.querySelectorAll('[data-emoji]').forEach((rb) => {
        rb.addEventListener('click', () => {
          const em = rb.dataset.emoji;
          const current = m.reactions?.[myUid];
          set(ref(db, `rooms/${roomId}/messages/${msgId}/reactions/${myUid}`), current === em ? null : em);
        });
      });
      if (myUser.role === 'admin') {
        const delBtn = div.querySelector('.msg-del-btn');
        if (delBtn) {
          delBtn.onclick = () => set(ref(db, `rooms/${roomId}/messages/${msgId}`), null);
        }
      }
      frag.appendChild(div);
    }
    list.replaceChildren(frag);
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

$('cancel-reply-btn').addEventListener('click', () => {
  replyState = null;
  $('reply-bar').classList.add('hidden');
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
  const payload = {
    senderId: myUid,
    senderName: myUser.name,
    type: 'text',
    encryptedText,
    createdAt: Date.now()
  };
  if (replyState) {
    payload.replyTo = replyState;
    replyState = null;
    $('reply-bar').classList.add('hidden');
  }
  await push(ref(db, `rooms/${activeRoomId}/messages`), payload);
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
  $('profile-name-display').innerHTML =
    escapeHtml(myUser.name) + (myUser.role === 'admin' ? verifiedBadgeSvg : '');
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

  // A'zolarni boshqarish (Bloklash / Blokdan ochish / Chetlatish)
  const membersContainer = $('admin-members-list');
  if (!membersContainer) return;
  membersContainer.innerHTML = '';

  const members = Object.entries(usersMap).filter(
    ([uid, u]) => uid !== myUid && (u.status === 'approved' || u.status === 'blocked')
  );
  if (members.length === 0) {
    membersContainer.innerHTML = '<p class="muted">Hozircha boshqa a’zolar yo‘q.</p>';
    return;
  }

  members.forEach(([uid, u]) => {
    const isBlocked = u.status === 'blocked';
    const row = document.createElement('div');
    row.className = 'pending-user-row';
    row.innerHTML = `
      <span>${escapeHtml(u.name)} ${isBlocked ? '🚫' : ''}</span>
      <div class="inline-row">
        <button class="small-btn ${isBlocked ? 'success' : ''}">${isBlocked ? 'Ochish' : 'Bloklash'}</button>
        <button class="small-btn danger">Chetlatish</button>
      </div>
    `;
    const [blockBtn, kickBtn] = row.querySelectorAll('button');
    blockBtn.onclick = () =>
      update(ref(db, `users/${uid}`), { status: isBlocked ? 'approved' : 'blocked' });
    kickBtn.onclick = () => {
      if (confirm(`${u.name} ni saytdan chetlatasizmi?`)) {
        set(ref(db, `users/${uid}`), null);
      }
    };
    membersContainer.appendChild(row);
  });
}

// ================= KIBER-HIMOYA (AUTO-LOCK & XSS FILTR) =================
let idleTimer = null;
function resetIdleTimer() {
  clearTimeout(idleTimer);
  if ($('chat-view').classList.contains('active')) {
    idleTimer = setTimeout(() => showView('calc-view'), 120000); // 2 daqiqa
  }
}
['touchstart', 'click', 'keydown'].forEach((ev) =>
  document.addEventListener(ev, resetIdleTimer, { passive: true })
);
document.addEventListener('visibilitychange', () => {
  if (document.hidden && $('chat-view').classList.contains('active')) {
    showView('calc-view');
  }
});

function safeMediaUrl(url) {
  if (typeof url !== 'string') return '';
  if (url.startsWith('data:image/') || url.startsWith('data:video/') || url.startsWith('data:audio/') || url.startsWith('https://')) {
    return url;
  }
  return '';
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
