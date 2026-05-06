// Reads cookies from a specific Chrome profile and imports them into an
// Electron session partition.

const fs      = require('fs');
const path    = require('path');
const os      = require('os');
const crypto  = require('crypto');
const { execFileSync } = require('child_process');

const DOMAIN_MAP = {
  gmail:   ['.google.com', 'accounts.google.com', 'mail.google.com'],
  chatgpt: ['.openai.com', 'openai.com', 'chatgpt.com', '.chatgpt.com', 'auth.openai.com', 'cdn.auth0.com'],
  dice:    ['.dice.com'],
  indeed:  ['.indeed.com'],
};

function getChromeUserDataDir() {
  return path.join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'User Data');
}

// ─── Profile discovery ────────────────────────────────────────────────────────

/**
 * Returns an array of all Chrome profiles with their display name and email.
 * [{ profileDir: 'Default', name: 'Person 1', email: 'user@gmail.com' }, ...]
 */
function listChromeProfiles() {
  const base = getChromeUserDataDir();
  if (!fs.existsSync(base)) return [];

  // Chrome lists all profiles in Local State under profile.info_cache
  const localStatePath = path.join(base, 'Local State');
  if (!fs.existsSync(localStatePath)) return [];

  let infoCache = {};
  try {
    const raw = JSON.parse(fs.readFileSync(localStatePath, 'utf8'));
    infoCache = raw?.profile?.info_cache || {};
  } catch { return []; }

  const profiles = [];
  for (const [dirName, info] of Object.entries(infoCache)) {
    const cookiesPath = path.join(base, dirName, 'Network', 'Cookies');
    if (!fs.existsSync(cookiesPath)) continue; // profile has no cookies yet

    profiles.push({
      profileDir: dirName,
      name:       info.name        || dirName,
      email:      info.user_name   || '',       // Google account email
      avatarUrl:  info.last_downloaded_gaia_picture_url_with_size || '',
    });
  }

  return profiles;
}

// ─── DPAPI / AES key ─────────────────────────────────────────────────────────

function decryptMasterKey(encryptedKeyWithPrefix) {
  const encryptedKey = encryptedKeyWithPrefix.slice(5); // strip "DPAPI" prefix
  const b64 = encryptedKey.toString('base64');

  const ps = [
    'Add-Type -AssemblyName System.Security;',
    `$enc = [System.Convert]::FromBase64String('${b64}');`,
    '$dec = [System.Security.Cryptography.ProtectedData]::Unprotect($enc, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser);',
    '[System.Convert]::ToBase64String($dec)',
  ].join(' ');

  try {
    const result = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      encoding: 'utf8',
      timeout: 15000,
    }).trim();
    if (!result) throw new Error('PowerShell returned empty result');
    return Buffer.from(result, 'base64');
  } catch (err) {
    throw new Error(`DPAPI decryption failed: ${err.message}`);
  }
}

function getMasterKey() {
  const localStatePath = path.join(getChromeUserDataDir(), 'Local State');
  const raw = JSON.parse(fs.readFileSync(localStatePath, 'utf8'));
  const encKeyB64 = raw.os_crypt?.encrypted_key;
  if (!encKeyB64) throw new Error('Chrome Local State missing os_crypt.encrypted_key');
  return decryptMasterKey(Buffer.from(encKeyB64, 'base64'));
}

// ─── Cookie decryption ────────────────────────────────────────────────────────

function decryptCookieValue(encryptedValue, key) {
  if (!encryptedValue || encryptedValue.length < 3) return '';
  const prefix = encryptedValue.slice(0, 3).toString('ascii');
  if (prefix !== 'v10' && prefix !== 'v11') return encryptedValue.toString('utf8');
  try {
    const iv      = encryptedValue.slice(3, 15);
    const authTag = encryptedValue.slice(encryptedValue.length - 16);
    const data    = encryptedValue.slice(15, encryptedValue.length - 16);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);
    return decipher.update(data, null, 'utf8') + decipher.final('utf8');
  } catch { return ''; }
}

function safeCopyDb(src) {
  const dest = path.join(os.tmpdir(), `chrome_cookies_${Date.now()}.db`);
  fs.copyFileSync(src, dest);
  return dest;
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Import cookies from a specific Chrome profile into an Electron session.
 * @param {string} quadrantId  - 'gmail' | 'chatgpt' | 'dice' | 'indeed'
 * @param {string} profileDir  - e.g. 'Default', 'Profile 1', 'Profile 2'
 * @param {Electron.Session} ses
 */
async function importChromeCookies(quadrantId, profileDir, ses) {
  const domains = DOMAIN_MAP[quadrantId];
  if (!domains) throw new Error(`Unknown quadrant: ${quadrantId}`);

  const base        = getChromeUserDataDir();
  const localState  = path.join(base, 'Local State');
  const cookiesPath = path.join(base, profileDir, 'Network', 'Cookies');

  if (!fs.existsSync(localState))  throw new Error('Chrome not found. Is Google Chrome installed?');
  if (!fs.existsSync(cookiesPath)) throw new Error(`No cookies found for profile "${profileDir}".`);

  const key   = getMasterKey();
  const tmpDb = safeCopyDb(cookiesPath);

  let imported = 0, errors = 0;

  try {
    // sql.js is pure WebAssembly — no native rebuild needed for Electron
    const initSqlJs = require('sql.js');
    const SQL = await initSqlJs();
    const fileBuffer = fs.readFileSync(tmpDb);
    const db = new SQL.Database(fileBuffer);

    const placeholders = domains.map(d => `'${d.replace(/'/g, "''")}'`).join(',');
    const result = db.exec(
      `SELECT host_key, name, encrypted_value, path, expires_utc, is_secure, is_httponly, samesite
       FROM cookies WHERE host_key IN (${placeholders})`
    );
    db.close();

    // sql.js returns [{columns, values}] — convert to row objects
    const rows = result.length === 0 ? [] : result[0].values.map(v =>
      Object.fromEntries(result[0].columns.map((c, i) => [c, v[i]]))
    );

    for (const row of rows) {
      const encBuf = row.encrypted_value instanceof Uint8Array
        ? Buffer.from(row.encrypted_value)
        : Buffer.from(row.encrypted_value || '');
      const value = decryptCookieValue(encBuf, key);
      if (!value) { errors++; continue; }

      // Chrome epoch: microseconds since 1601-01-01 → Unix seconds
      const expirationDate = row.expires_utc
        ? (row.expires_utc / 1_000_000) - 11644473600
        : undefined;

      try {
        await ses.cookies.set({
          url:            `http${row.is_secure ? 's' : ''}://${row.host_key.replace(/^\./, '')}`,
          name:           row.name,
          value,
          domain:         row.host_key,
          path:           row.path,
          secure:         !!row.is_secure,
          httpOnly:       !!row.is_httponly,
          expirationDate,
          sameSite:       ['unspecified','no_restriction','lax','strict'][row.samesite] || 'unspecified',
        });
        imported++;
      } catch { errors++; }
    }
  } finally {
    try { fs.unlinkSync(tmpDb); } catch {}
  }

  return { imported, errors };
}

module.exports = { listChromeProfiles, importChromeCookies };
