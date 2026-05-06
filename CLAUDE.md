# Benchsales AI Agent — Project Brief

## Project Vision

A specialized **Desktop Application (Electron)** that acts as an autonomous job application agent. It allows users to manage multiple job boards (Dice, Indeed) and communications (Gmail) in a single grid view, using AI to evaluate roles and automate applications — without expensive API integrations.

---

## High-Level Architecture

The app uses a **"Main & Proxy"** model:

| Layer | Description |
|---|---|
| **The Shell** | Electron wrapper that manages persistent sessions (cookies/logins) |
| **The Viewports** | Four `BrowserView` quadrants displaying live sites |
| **The Bridge** | `webContents.executeJavaScript()` injected into BrowserViews — no Playwright, no CDP fingerprint |
| **The Brain** | A dedicated ChatGPT window acting as the logic engine via text-scraping |

---

## Core Workflow (The "Loop")

### 1. Initialization & Auth
- **User Action:** Logs into Gmail, Dice, and ChatGPT manually inside the app quadrants.
- **System Action:** Electron saves the session partition to disk so the user stays logged in across restarts.

### 2. Autonomous Discovery (Dice / Indeed)
- **Search:** Navigate to a filtered URL (e.g., `dice.com/jobs?q=FullStack&posted=1&empType=W2`).
- **Scrape:** Extract the Job Description (JD) from the first result.
- **Evaluate:** Paste the JD + User's Resume into the ChatGPT window with the prompt:
  > "Does this match the user's criteria? Respond with: [SCORE: 1-10] [REASON]"

### 3. The Application Phase
- **Decision:** If Score > 8, trigger the "Apply" script.
- **Filling:** Map the user's `Upfront Details` JSON to form fields (Name, Phone, Years of Exp).
- **Intervention:** If a required field is missing from user data — **Pause**, highlight the field in **Red**, and wait for manual input.

### 4. Gmail Response Loop
- **Scan:** Identify emails from recruiters.
- **Draft:** ChatGPT drafts a response based on the user's "Hard Lines" (e.g., salary requirements).
- **Final Approval:** Show notification: _"Draft Ready for [Recruiter Name]. Review?"_ — **no email is sent until the user clicks Send.**

---

## Project Roadmap

### Phase 1 — Environment Setup
- [ ] Initialize npm and install Electron
- [ ] Configure `main.js` with 4 `BrowserView` quadrants
- [ ] Implement "Zoom" logic (clicking a quadrant maximizes it)

### Phase 2 — Data Persistence
- [ ] Create `user_profile.json` to store: Resume text, Salary requirements, Tech Stack
- [ ] Set up Electron session partitions to keep Dice/Gmail logged in across restarts

### Phase 3 — Automation Scripts (The "Hands")
- [ ] Create `dice_bot.js` — logic for identifying "Apply" buttons and filling form inputs
- [ ] Create `chatgpt_bridge.js` — logic for sending prompts and reading replies from the live ChatGPT window

### Phase 4 — UI/UX (The "Mission Control")
- [ ] Add a side panel with **App Stats**: Jobs Scanned, Jobs Applied, Pending Approvals
- [ ] Build the **Manual Intervention Overlay** for when the bot gets stuck on unknown fields

---

## Important Constraints

| Rule | Detail |
|---|---|
| **No Direct APIs** | Use browser windows for everything. Do NOT use OpenAI API or Gmail API unless explicitly requested. |
| **Security / Privacy** | Keep all user data local. Do not send resume data to any server other than the job board or ChatGPT windows. |
| **Human-in-the-Loop** | Never send emails or submit applications without explicit user approval. |

---

## Anti-Detection Strategy (Critical)

The app runs locally and all interactions must appear indistinguishable from a real human using the browser. Violations of these rules will cause bans on Dice, Indeed, and Gmail.

### Why Standard Automation Gets Detected
- `executeJavaScript` can set values instantly — real users take time to focus, type, and blur fields.
- `element.click()` in JS fires no mouse events — sites check for `mousedown → mouseup → click` sequence.
- Instant form fills trip input velocity checks.
- `navigator.webdriver` flag leaks Electron's automation context if not patched.

### Rules Every Automation Script Must Follow

#### Mouse & Click Simulation
- **Never use** `element.click()` directly.
- **Always dispatch** the full event sequence: `mousemove → mouseover → mousedown → mouseup → click`.
- Move the mouse in a **curved path** (bezier curve) to the target element before clicking, not teleport.
- Add a **random pre-click pause** of `300ms – 800ms` after hover before mousedown.

#### Keyboard / Typing Simulation
- **Never use** `element.value = '...'` or `input.setAttribute('value', ...)`.
- Type **character by character** using `KeyboardEvent` dispatch.
- Vary the **inter-keystroke delay** randomly between `80ms – 220ms` per character.
- Occasionally add a **longer pause** (500ms – 1200ms) mid-word to simulate thinking.
- Fire the full event sequence per key: `keydown → keypress → input → keyup`.
- Trigger `change` and `blur` events after finishing a field.

#### Scrolling
- Never jump scroll positions instantly.
- Use `window.scrollBy()` in small increments with `requestAnimationFrame` or `setInterval`.
- Vary scroll speed and add random pauses between scroll steps.

#### Timing & Pacing
- Between each action (field fill → next field), wait a **random human-scale delay**: `600ms – 2000ms`.
- Between each job listing (scrape → evaluate → apply), wait **3s – 8s**.
- Never process more than **15–20 job listings per hour** to stay within human browsing rates.

#### Navigator / Fingerprint Hardening (Electron `main.js`)
- On app start, inject via `session.defaultSession.webRequest` or `BrowserWindow.webPreferences`:
  - Override `navigator.webdriver` → `undefined`
  - Set a real `userAgent` string (matching Chrome stable on Windows)
  - Set realistic `navigator.platform`, `navigator.languages`, `navigator.hardwareConcurrency`
- Use **persistent session partitions** per site so cookies, localStorage, and IndexedDB survive restarts — same as a real returning user.

#### What NOT to Do
- Do not use Playwright, Puppeteer, or any CDP-based tool — they inject detectable runtime signatures.
- Do not use `document.querySelector` in tight loops without delays.
- Do not re-use the same exact delay value twice in a row.
- Do not automate CAPTCHA or any human-verification challenge — pause and hand control to the user.
