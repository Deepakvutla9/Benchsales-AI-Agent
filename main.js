const { app, BrowserWindow, BrowserView, ipcMain, session } = require('electron');
const path = require('path');
const fs   = require('fs');
const { listChromeProfiles, importChromeCookies } = require('./utils/chromeCookies');

const PROFILE_PATH = path.join(__dirname, 'user_profile.json');

const QUADRANTS = [
  { id: 'dice',    label: 'Dice',    url: 'https://www.dice.com/jobs?q=FullStack&posted=1&empType=W2', partition: 'persist:dice' },
  { id: 'indeed',  label: 'Indeed',  url: 'https://www.indeed.com/jobs?q=full+stack+developer&jt=contract', partition: 'persist:indeed' },
  { id: 'gmail',   label: 'Gmail',   url: 'https://mail.google.com', partition: 'persist:gmail' },
  { id: 'chatgpt', label: 'ChatGPT', url: 'https://chatgpt.com',     partition: 'persist:chatgpt' },
];

// Layout constants — must match index.html CSS exactly
const TOOLBAR_H    = 40;  // top toolbar
const LABEL_H      = 28;  // quadrant label bar above each BrowserView
const SIDE_W       = 280; // side panel width
const BORDER       = 1;   // gap between quadrants

let mainWindow;
let views    = {};
let zoomedId = null;
const patchedSessions = new Set(); // guard — patch each partition only once

// ─── Chrome spoofing ──────────────────────────────────────────────────────────
const CHROME_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const CLIENT_HINTS = {
  'sec-ch-ua':          '"Chromium";v="124", "Google Chrome";v="124", "Not-A.Brand";v="99"',
  'sec-ch-ua-mobile':   '?0',
  'sec-ch-ua-platform': '"Windows"',
};

function patchSession(ses) {
  if (patchedSessions.has(ses)) return; // already patched
  patchedSessions.add(ses);

  ses.setUserAgent(CHROME_UA);
  ses.webRequest.onBeforeSendHeaders((details, callback) => {
    const h = details.requestHeaders;
    h['User-Agent'] = CHROME_UA;
    Object.assign(h, CLIENT_HINTS);
    delete h['X-Electron-Version'];
    delete h['Electron'];
    callback({ requestHeaders: h });
  });
}

// ─── Window ───────────────────────────────────────────────────────────────────
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1000,
    minHeight: 650,
    backgroundColor: '#0f0f0f',
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
    },
  });

  mainWindow.loadFile('index.html');
  mainWindow.on('resize', layoutViews);
  // Wait for renderer to be ready before first layout to avoid Mojo timing errors
  mainWindow.webContents.once('did-finish-load', () => setTimeout(layoutViews, 150));
}

// ─── BrowserView construction ─────────────────────────────────────────────────
function buildView(quadrant) {
  const ses = session.fromPartition(quadrant.partition);
  patchSession(ses);

  const view = new BrowserView({
    webPreferences: {
      partition: quadrant.partition,
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: false,
      nodeIntegration: false,
      userAgent: CHROME_UA,
    },
  });

  mainWindow.addBrowserView(view);
  view.webContents.loadURL(quadrant.url);

  // Auto-detect login/logout by watching navigation
  view.webContents.on('did-navigate', (e, url) => {
    const id = quadrant.id;
    let loggedIn = null; // null = no change, true/false = update dot
    if (id === 'dice') {
      if (url.includes('/login') || url.includes('/register')) loggedIn = false;
      else if (url.includes('dice.com')) loggedIn = true;
    }
    if (id === 'indeed') {
      if (url.includes('account/login') || url.includes('/auth')) loggedIn = false;
      else if (url.includes('indeed.com')) loggedIn = true;
    }
    if (id === 'gmail') {
      if (url.includes('accounts.google')) loggedIn = false;
      else if (url.includes('mail.google')) loggedIn = true;
    }
    if (loggedIn !== null && mainWindow?.webContents)
      mainWindow.webContents.send('login-status', { id, loggedIn });
  });

  // Open any popup/new-window requests (e.g. Google OAuth) in a proper window
  view.webContents.setWindowOpenHandler(({ url }) => {
    return { action: 'allow' }; // let Electron open it as a new BrowserWindow
  });

  // Only log errors — suppress noise from third-party sites
  view.webContents.on('console-message', (e) => {
    if (e.level === 3) console.error(`[${quadrant.id}] ERROR:`, e.message);
  });

  views[quadrant.id] = view;
}

// ─── Layout ───────────────────────────────────────────────────────────────────
// BrowserViews sit on top of HTML. To keep labels and side panel visible we
// must NOT place any BrowserView over those areas.
//
// Pixel map (y axis):
//   0            → TOOLBAR_H      : toolbar (HTML)
//   TOOLBAR_H    → TOOLBAR_H+LABEL_H : top label row (HTML)
//   TOOLBAR_H+LABEL_H → mid y     : top BrowserViews
//   mid y        → mid y+LABEL_H  : bottom label row (HTML)
//   mid y+LABEL_H → winH          : bottom BrowserViews
//
// X axis: 0 → winW-SIDE_W : browser area   |   winW-SIDE_W → winW : side panel (HTML)

function layoutViews() {
  if (!mainWindow) return;
  const [winW, winH] = mainWindow.getContentSize();

  // Total area available for the grid (excluding side panel)
  const gridW = winW - SIDE_W - BORDER;
  const gridH = winH - TOOLBAR_H;

  if (zoomedId) {
    // Zoomed: one view fills entire grid area below its label strip
    QUADRANTS.forEach(q => {
      const view = views[q.id];
      if (!view) return;
      if (q.id === zoomedId) {
        view.setBounds({
          x: 0,
          y: TOOLBAR_H + LABEL_H,
          width: gridW,
          height: gridH - LABEL_H,
        });
      } else {
        view.setBounds({ x: 0, y: 0, width: 0, height: 0 });
      }
    });
  } else {
    // 2×2 grid
    const hw  = Math.floor(gridW / 2);
    const hh  = Math.floor(gridH / 2);

    // Top row BrowserViews start below the top label bar
    const topViewY = TOOLBAR_H + LABEL_H;
    const topViewH = hh - LABEL_H;

    // Bottom row BrowserViews start below the bottom label bar
    const botViewY = TOOLBAR_H + hh + LABEL_H;
    const botViewH = gridH - hh - LABEL_H;

    const cells = [
      { x: 0,            y: topViewY, width: hw,           height: topViewH }, // Dice
      { x: hw + BORDER,  y: topViewY, width: gridW - hw,   height: topViewH }, // Indeed
      { x: 0,            y: botViewY, width: hw,           height: botViewH }, // Gmail
      { x: hw + BORDER,  y: botViewY, width: gridW - hw,   height: botViewH }, // ChatGPT
    ];

    QUADRANTS.forEach((q, i) => {
      const view = views[q.id];
      if (!view) return;
      view.setBounds(cells[i]);
      view.setAutoResize({ width: true, height: true });
    });
  }

  // Send layout info to renderer so it can position label bars
  if (mainWindow.webContents) {
    const [winW2, winH2] = mainWindow.getContentSize();
    mainWindow.webContents.send('layout-changed', {
      zoomedId,
      winW: winW2,
      winH: winH2,
      gridW: winW2 - SIDE_W - BORDER,
      gridH: winH2 - TOOLBAR_H,
      TOOLBAR_H,
      LABEL_H,
      SIDE_W,
      BORDER,
    });
  }
}

// ─── Login popup for Google-gated sites ──────────────────────────────────────
function openLoginWindow(quadrant) {
  // No preload, contextIsolation: true — must look like a plain Chrome window.
  // Our preload.js touches window.chrome and navigator.permissions which Google
  // uses as fingerprint signals. A clean window with no Node integration passes.
  const loginWin = new BrowserWindow({
    width: 520,
    height: 720,
    title: `Sign in — ${quadrant.label}`,
    autoHideMenuBar: true,
    webPreferences: {
      partition: quadrant.partition,
      contextIsolation: true,
      nodeIntegration: false,
      // No preload — let Google see an unmodified Chrome environment
    },
  });

  // Set UA directly on webContents (not via session handler) to avoid
  // triggering the onBeforeSendHeaders listener we already registered
  loginWin.webContents.setUserAgent(CHROME_UA);

  loginWin.loadURL(quadrant.url);

  loginWin.webContents.on('did-navigate', (e, url) => {
    const done =
      (quadrant.id === 'gmail'   && url.includes('mail.google.com') && !url.includes('accounts.google')) ||
      (quadrant.id === 'chatgpt' && url.startsWith('https://chatgpt.com') && !url.includes('/auth'));

    if (done) {
      loginWin.close();
      if (views[quadrant.id]) views[quadrant.id].webContents.loadURL(quadrant.url);
      mainWindow.webContents.send('login-status', { id: quadrant.id, loggedIn: true });
      mainWindow.webContents.send('log', { msg: `${quadrant.label} signed in.`, type: 'good' });
    }
  });

  loginWin.on('closed', () => {
    if (views[quadrant.id]) views[quadrant.id].webContents.reload();
  });
}

// ─── IPC ──────────────────────────────────────────────────────────────────────
ipcMain.on('zoom-quadrant', (event, id) => {
  zoomedId = (zoomedId === id) ? null : id;
  layoutViews();
});

ipcMain.on('open-login', (event, id) => {
  const q = QUADRANTS.find(q => q.id === id);
  if (q) openLoginWindow(q);
});

// Return the list of Chrome profiles so the renderer can show a picker
ipcMain.handle('list-chrome-profiles', () => {
  try {
    return { ok: true, profiles: listChromeProfiles() };
  } catch (err) {
    return { ok: false, error: err.message, profiles: [] };
  }
});

// Import cookies from a specific Chrome profile into the Electron session
ipcMain.handle('import-chrome-cookies', async (event, { id, profileDir }) => {
  const send = (msg, type = 'info') => {
    console.log(`[import-${id}] ${msg}`);
    mainWindow.webContents.send('log', { msg, type });
  };

  const q = QUADRANTS.find(q => q.id === id);
  if (!q) return { ok: false, error: 'Unknown quadrant' };

  try {
    send(`Step 1: Reading Chrome profile "${profileDir}"...`);
    const ses = session.fromPartition(q.partition);

    send('Step 2: Decrypting master key via DPAPI...');
    const result = await importChromeCookies(id, profileDir, ses);

    send(`Step 3: Done — imported ${result.imported} cookies. Verifying login...`, 'good');
    if (views[id]) {
      views[id].webContents.loadURL(q.url);
      views[id].webContents.once('did-navigate', (e, url) => {
        const loggedIn =
          (id === 'gmail'   && url.includes('mail.google.com') && !url.includes('accounts.google')) ||
          (id === 'chatgpt' && url.includes('chatgpt.com') && !url.includes('/auth') && !url.includes('login'));
        mainWindow.webContents.send('login-status', { id, loggedIn });
        send(loggedIn ? `${q.label}: logged in successfully.` : `${q.label}: cookies imported but not logged in — try a different Chrome profile.`, loggedIn ? 'good' : 'warn');
      });
    }
    return { ok: true, ...result };
  } catch (err) {
    send(`Import failed at: ${err.message}`, 'error');
    console.error('[import] Full error:', err);
    return { ok: false, error: err.message };
  }
});

ipcMain.on('navigate', (event, { id, url }) => {
  if (views[id]) views[id].webContents.loadURL(url);
});

ipcMain.handle('exec-in-view', async (event, { id, script }) => {
  if (!views[id]) return null;
  return views[id].webContents.executeJavaScript(script);
});

ipcMain.on('open-devtools', (event, id) => {
  if (views[id]) views[id].webContents.openDevTools({ mode: 'detach' });
});

ipcMain.on('update-stats', (event, stats) => {
  mainWindow.webContents.send('stats-updated', stats);
});

ipcMain.on('agent-start', () => { /* Phase 3 */ });
ipcMain.on('agent-stop',  () => { /* Phase 3 */ });

// Quadrant navigation controls
const HOME_URLS = {
  dice:    'https://www.dice.com/jobs?q=FullStack&posted=1&empType=W2',
  indeed:  'https://www.indeed.com/jobs?q=full+stack+developer&jt=contract',
  gmail:   'https://mail.google.com',
  chatgpt: 'https://chatgpt.com',
};
ipcMain.on('nav-home',   (e, id) => { if (views[id]) views[id].webContents.loadURL(HOME_URLS[id]); });
ipcMain.on('nav-back',   (e, id) => { if (views[id] && views[id].webContents.canGoBack()) views[id].webContents.goBack(); });
ipcMain.on('nav-reload', (e, id) => { if (views[id]) views[id].webContents.reload(); });

// User profile persistence
ipcMain.handle('save-profile', (event, profile) => {
  try {
    fs.writeFileSync(PROFILE_PATH, JSON.stringify(profile, null, 2), 'utf8');
    return true;
  } catch (err) {
    console.error('Failed to save profile:', err.message);
    return false;
  }
});

ipcMain.handle('load-profile', () => {
  try {
    if (!fs.existsSync(PROFILE_PATH)) return null;
    return JSON.parse(fs.readFileSync(PROFILE_PATH, 'utf8'));
  } catch {
    return null;
  }
});

// Debug: list all cookies in a partition session
ipcMain.handle('get-session-cookies', async (event, id) => {
  const q = QUADRANTS.find(q => q.id === id);
  if (!q) return [];
  const ses = session.fromPartition(q.partition);
  return ses.cookies.get({});
});

// Scan every Chrome profile and return ones that have a specific cookie name
ipcMain.handle('find-profile-with-cookie', async (event, cookieName) => {
  const { listChromeProfiles, importChromeCookies: _ic } = require('./utils/chromeCookies');
  const fs   = require('fs');
  const path = require('path');
  const os   = require('os');
  const crypto = require('crypto');
  const { execFileSync } = require('child_process');

  const base = path.join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'User Data');
  const profiles = listChromeProfiles();
  const found = [];

  // Read master key once
  let masterKey;
  try {
    const localState = JSON.parse(fs.readFileSync(path.join(base, 'Local State'), 'utf8'));
    const encKeyB64  = localState.os_crypt?.encrypted_key;
    const encKey     = Buffer.from(encKeyB64, 'base64').slice(5);
    const b64        = encKey.toString('base64');
    const ps = `Add-Type -AssemblyName System.Security; $e=[System.Convert]::FromBase64String('${b64}'); $d=[System.Security.Cryptography.ProtectedData]::Unprotect($e,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser); [System.Convert]::ToBase64String($d)`;
    const result = execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',ps],{encoding:'utf8',timeout:15000}).trim();
    masterKey = Buffer.from(result, 'base64');
  } catch(e) {
    return { error: e.message };
  }

  const initSqlJs = require('sql.js');
  const SQL = await initSqlJs();

  for (const p of profiles) {
    const cookiePath = path.join(base, p.profileDir, 'Network', 'Cookies');
    if (!fs.existsSync(cookiePath)) continue;
    try {
      const tmp = path.join(os.tmpdir(), `scan_${p.profileDir}_${Date.now()}.db`);
      fs.copyFileSync(cookiePath, tmp);
      const db  = new SQL.Database(fs.readFileSync(tmp));
      const res = db.exec(`SELECT name FROM cookies WHERE name='${cookieName}' LIMIT 1`);
      db.close();
      fs.unlinkSync(tmp);
      if (res.length > 0 && res[0].values.length > 0)
        found.push({ profileDir: p.profileDir, name: p.name, email: p.email });
    } catch {}
  }
  return { found };
});

// ─── App lifecycle ────────────────────────────────────────────────────────────
app.whenReady().then(() => {
  app.userAgentFallback = CHROME_UA;
  createWindow();
  QUADRANTS.forEach(buildView);
  layoutViews();
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
