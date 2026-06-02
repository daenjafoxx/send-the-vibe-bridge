const { app, BrowserWindow, BrowserView, Tray, Menu, nativeImage, ipcMain, Notification, session } = require('electron');
const path = require('path');
const Store = require('electron-store');
const fetch = require('node-fetch');
const crypto = require('crypto');

const store = new Store();

// ─── CONFIG ────────────────────────────────────────────────────────
const SUPABASE_URL = 'https://ybguxvzmudcnneigviox.supabase.co';
const SUPABASE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InliZ3V4dnptdWRjbm5laWd2aW94Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzMwNjIzMzQsImV4cCI6MjA4ODYzODMzNH0.YyZvIIw4i2KikILRqnnkBlclL_i0Wp4dqgddoZEnrno';
const POLL_INTERVAL = 10000;
const VDJ_DOMAIN = 'virtualdj.com';

// ─── STATE ─────────────────────────────────────────────────────────
let tray = null;
let mainWindow = null;
let vdjAuthWindow = null;
let pollTimer = null;
let currentDJ = null;
let currentSession = null;
let mirroredIds = new Set();
let status = 'disconnected';
let mirroredTonight = 0;
let lastError = '';
let vdjCookies = store.get('vdjCookies', null);
let vdjConnected = !!vdjCookies;

// ─── HELPERS ────────────────────────────────────────────────────────
function hashPassword(password) {
  return crypto.createHash('sha256').update(password + 'stv_salt_2024').digest('hex');
}

async function sbGet(table, filters = '') {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${table}?${filters}`, {
    headers: {
      'apikey': SUPABASE_KEY,
      'Authorization': `Bearer ${SUPABASE_KEY}`,
      'Content-Type': 'application/json'
    }
  });
  return res.json();
}

async function loginDJ(email, password) {
  const hash = hashPassword(password);
  const djs = await sbGet('djs', `email=eq.${encodeURIComponent(email)}&password_hash=eq.${hash}&select=*`);
  if (!djs || !djs.length) throw new Error('Incorrect email or password');
  return djs[0];
}

async function getActiveSession(djId) {
  const sessions = await sbGet('sessions', `dj_id=eq.${djId}&active=eq.true&order=created_at.desc&limit=1`);
  return sessions && sessions.length ? sessions[0] : null;
}

async function getNewRequests(sessionId) {
  const requests = await sbGet('requests', `session_id=eq.${sessionId}&status=eq.queued&select=id,song,artist,guest_name`);
  return requests || [];
}

// ─── VDJ COOKIE CAPTURE ─────────────────────────────────────────────
async function captureVDJCookies() {
  return new Promise((resolve) => {
    const ses = session.fromPartition('persist:vdj');
    ses.cookies.get({ domain: VDJ_DOMAIN }).then(cookies => {
      if (!cookies.length) { resolve(null); return; }
      const cookieStr = cookies.map(c => `${c.name}=${c.value}`).join('; ');
      const hasAuth = cookies.some(c => c.name === 'askthedj' || c.name === 'VDJWebSession');
      resolve(hasAuth ? cookieStr : null);
    });
  });
}

// ─── VDJ AUTH WINDOW ────────────────────────────────────────────────
function openVDJAuthWindow(slug) {
  if (vdjAuthWindow && !vdjAuthWindow.isDestroyed()) {
    vdjAuthWindow.focus();
    return;
  }

  const ses = session.fromPartition('persist:vdj');

  vdjAuthWindow = new BrowserWindow({
    width: 500,
    height: 700,
    title: 'Connect to VirtualDJ — Sign In',
    webPreferences: {
      session: ses,
      nodeIntegration: false,
      contextIsolation: true
    },
    parent: mainWindow,
    modal: false
  });

  const vdjUrl = `https://virtualdj.com/ask/${slug}`;
  vdjAuthWindow.loadURL(vdjUrl);

  // Poll for successful login (askthedj cookie appears)
  const checkInterval = setInterval(async () => {
    if (vdjAuthWindow && vdjAuthWindow.isDestroyed()) {
      clearInterval(checkInterval);
      return;
    }
    const cookies = await captureVDJCookies();
    if (cookies) {
      clearInterval(checkInterval);
      vdjCookies = cookies;
      vdjConnected = true;
      store.set('vdjCookies', cookies);
      updateStatus('connected', `Running · ${mirroredTonight} mirrored tonight`);
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('vdj-connected', { connected: true });
      }
      if (vdjAuthWindow && !vdjAuthWindow.isDestroyed()) {
        vdjAuthWindow.close();
      }
    }
  }, 1500);

  vdjAuthWindow.on('closed', () => {
    clearInterval(checkInterval);
    vdjAuthWindow = null;
  });
}

// ─── POST TO VDJ ────────────────────────────────────────────────────
async function postToVDJ(djUsername, guestName, songRequest) {
  if (!vdjCookies) throw new Error('VDJ not connected');

  const slug = djUsername;
  const url = `https://virtualdj.com/ask/${slug}`;

  const params = new URLSearchParams();
  params.append('name', guestName || 'Guest');
  params.append('message', songRequest);
  params.append('tip', '0');
  params.append('psp', 'paypal');

  const res = await fetch(url, {
    method: 'POST',
    body: params.toString(),
    redirect: 'manual',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      'Cookie': vdjCookies,
      'Origin': 'https://virtualdj.com',
      'Referer': `https://virtualdj.com/ask/${slug}`,
      'Accept': 'text/html,application/xhtml+xml,*/*',
    }
  });

  const location = res.headers.get('location');
  const success = res.status === 302 && location && location.includes('ok=1');
  console.log(`VDJ: ${res.status} ${location || ''} ${success ? '✓' : '✗'}`);

  // If cookies expired, clear them so DJ knows to reconnect
  if (res.status === 200 && !success) {
    vdjCookies = null;
    vdjConnected = false;
    store.delete('vdjCookies');
    updateStatus('error', 'VDJ session expired — reconnect VirtualDJ');
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('vdj-connected', { connected: false });
    }
  }

  return res.status;
}

// ─── POLLING ────────────────────────────────────────────────────────
async function poll() {
  if (!currentDJ || !currentDJ.vdj_username || !vdjCookies) return;

  try {
    const session = await getActiveSession(currentDJ.id);
    if (!session) { updateStatus('connected', 'No active session — waiting for event to start'); return; }

    if (!currentSession || currentSession.id !== session.id) {
      currentSession = session;
      mirroredIds.clear();
    }

    const requests = await getNewRequests(session.id);
    const newOnes = requests.filter(r => !mirroredIds.has(r.id));

    for (const req of newOnes) {
      const songText = req.artist ? `${req.song} - ${req.artist}` : req.song;
      try {
        await postToVDJ(currentDJ.vdj_username, req.guest_name, songText);
        mirroredIds.add(req.id);
        mirroredTonight++;
        if (Notification.isSupported()) {
          new Notification({ title: 'Send The Vibe → VDJ', body: `${req.guest_name || 'Guest'}: ${songText}`, silent: true }).show();
        }
      } catch (e) {
        console.warn('Mirror failed:', e.message);
      }
    }

    updateStatus('connected', `Running · ${mirroredTonight} mirrored tonight`);
  } catch (e) {
    updateStatus('error', `Poll error: ${e.message}`);
  }
}

function startPolling() {
  if (pollTimer) clearInterval(pollTimer);
  poll();
  pollTimer = setInterval(poll, POLL_INTERVAL);
}

function stopPolling() {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
}

// ─── STATUS ─────────────────────────────────────────────────────────
function updateStatus(newStatus, message) {
  status = newStatus;
  lastError = message || '';
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('status-update', { status, message, mirroredTonight, djName: currentDJ?.dj_name, vdjConnected });
  }
  if (tray) tray.setToolTip(`Send The Vibe Bridge · ${message || status}`);
}

// ─── IPC ────────────────────────────────────────────────────────────
ipcMain.handle('login', async (event, { email, password }) => {
  try {
    const dj = await loginDJ(email, password);
    if (!dj.vdj_username) return { ok: false, error: 'No VDJ username set in Send The Vibe settings' };
    currentDJ = dj;
    store.set('savedEmail', email);
    store.set('savedPassword', password);
    mirroredTonight = 0;
    startPolling();
    updateStatus('connected', `Connected as ${dj.dj_name}`);
    return { ok: true, djName: dj.dj_name, vdjUsername: dj.vdj_username, vdjConnected };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('logout', () => {
  stopPolling();
  currentDJ = null;
  currentSession = null;
  mirroredIds.clear();
  mirroredTonight = 0;
  store.delete('savedEmail');
  store.delete('savedPassword');
  updateStatus('disconnected', '');
  return { ok: true };
});

ipcMain.handle('connect-vdj', () => {
  if (!currentDJ?.vdj_username) return { ok: false, error: 'Log in first' };
  openVDJAuthWindow(currentDJ.vdj_username);
  return { ok: true };
});

ipcMain.handle('disconnect-vdj', () => {
  vdjCookies = null;
  vdjConnected = false;
  store.delete('vdjCookies');
  updateStatus('connected', 'VDJ disconnected');
  return { ok: true };
});

ipcMain.handle('get-state', () => ({
  status, message: lastError, mirroredTonight,
  djName: currentDJ?.dj_name,
  vdjUsername: currentDJ?.vdj_username,
  vdjConnected,
  savedEmail: store.get('savedEmail', '')
}));

// ─── WINDOW ─────────────────────────────────────────────────────────
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 380,
    height: 580,
    resizable: false,
    show: false,
    frame: false,
    backgroundColor: '#07070e',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true
    },
    icon: path.join(__dirname, 'icon.png')
  });

  mainWindow.loadFile('index.html');

  mainWindow.on('blur', () => {
    if (!mainWindow.webContents.isDevToolsOpened()) mainWindow.hide();
  });

  mainWindow.on('close', (e) => {
    e.preventDefault();
    mainWindow.hide();
  });
}

function createTray() {
  const icon = nativeImage.createFromPath(path.join(__dirname, 'icon.png'));
  tray = new Tray(icon.resize({ width: 16, height: 16 }));

  tray.on('click', () => {
    if (mainWindow.isVisible()) {
      mainWindow.hide();
    } else {
      const { x, y } = tray.getBounds();
      mainWindow.setPosition(Math.round(x - 170), Math.round(y - 600));
      mainWindow.show();
      mainWindow.focus();
      mainWindow.webContents.send('refresh');
    }
  });

  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Send The Vibe Bridge', enabled: false },
    { type: 'separator' },
    { label: 'Open', click: () => { mainWindow.show(); mainWindow.focus(); } },
    { type: 'separator' },
    { label: 'Quit', click: () => app.quit() }
  ]));

  tray.setToolTip('Send The Vibe Bridge');
}

// ─── APP ────────────────────────────────────────────────────────────
app.whenReady().then(async () => {
  createWindow();
  createTray();

  const savedEmail = store.get('savedEmail');
  const savedPassword = store.get('savedPassword');
  if (savedEmail && savedPassword) {
    try {
      const dj = await loginDJ(savedEmail, savedPassword);
      if (dj && dj.vdj_username) {
        currentDJ = dj;
        startPolling();
        updateStatus('connected', `Connected as ${dj.dj_name}`);
      }
    } catch (e) {
      store.delete('savedEmail');
      store.delete('savedPassword');
    }
  }
});

app.on('window-all-closed', (e) => e.preventDefault());
app.on('before-quit', () => stopPolling());
