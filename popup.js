// popup.js

// ─── Tab switching ─────────────────────────────────────────────────────────

document.querySelectorAll('.tab-pill').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-pill').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.panel').forEach(p => p.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById('tab-' + btn.dataset.tab).classList.add('active');
  });
});

// ─── Tone selector ─────────────────────────────────────────────────────────

let selectedTone = 'friendly';

document.querySelectorAll('.tone-pill').forEach(pill => {
  pill.addEventListener('click', () => {
    document.querySelectorAll('.tone-pill').forEach(p => p.classList.remove('active'));
    pill.classList.add('active');
    selectedTone = pill.dataset.tone;
  });
});

// ─── Settings ──────────────────────────────────────────────────────────────

const keyInput   = document.getElementById('api-key');
const toggleBtn  = document.getElementById('toggle-vis');
const saveBtn    = document.getElementById('btn-save');
const saveStatus = document.getElementById('save-status');

chrome.storage.local.get('apiKey', ({ apiKey }) => {
  if (apiKey) keyInput.value = apiKey;
});

toggleBtn.addEventListener('click', () => {
  const hidden = keyInput.type === 'password';
  keyInput.type = hidden ? 'text' : 'password';
  toggleBtn.textContent = hidden ? '🙈' : '👁';
});

saveBtn.addEventListener('click', () => {
  const key = keyInput.value.trim();
  if (!key) { showSaveStatus('Enter an API key.', 'error'); return; }
  if (!key.startsWith('sk-ant-')) {
    showSaveStatus('Should start with sk-ant- — double check your key.', 'error');
    return;
  }
  chrome.storage.local.set({ apiKey: key }, () => {
    showSaveStatus('✓ Key saved!', 'ok');
  });
});

keyInput.addEventListener('keydown', e => { if (e.key === 'Enter') saveBtn.click(); });

function showSaveStatus(msg, type) {
  saveStatus.textContent = msg;
  saveStatus.className = type;
  if (type === 'ok') setTimeout(() => { saveStatus.textContent = ''; }, 3000);
}

// ─── Generate tab init ─────────────────────────────────────────────────────

const genBtn           = document.getElementById('btn-generate');
const analyzeBtn       = document.getElementById('btn-analyze');
const regenBtn         = document.getElementById('btn-regen');
const statusEl         = document.getElementById('gen-status');
const messagesEl       = document.getElementById('messages');
const analysisEl       = document.getElementById('analysis-container');
const profileCard      = document.getElementById('profile-card');
const notOnLinkedin    = document.getElementById('not-on-linkedin');

let cachedProfile = null;

chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
  const isProfile = tab && /linkedin\.com\/in\/[^/?#]+/.test(tab.url);

  if (isProfile) {
    profileCard.style.display   = 'flex';
    notOnLinkedin.style.display = 'none';
    genBtn.disabled     = false;
    analyzeBtn.disabled = false;

    scrapeActiveTab(tab.id).then(data => {
      if (!data?.name) return;
      cachedProfile = data;

      // Parse headline and company from the first few lines of page text
      const lines = (data.fullText || '').split('\n').map(l => l.trim()).filter(Boolean);
      const nameIdx = lines.findIndex(l => l.toLowerCase() === data.name.toLowerCase());
      const displayTitle   = (nameIdx >= 0 ? lines[nameIdx + 1] : lines[1]) || '';
      const displayCompany = (nameIdx >= 0 ? lines[nameIdx + 2] : lines[2]) || '';

      document.getElementById('profile-name').textContent    = data.name;
      document.getElementById('profile-title').textContent   = displayTitle.slice(0, 60);
      document.getElementById('profile-company').textContent = displayCompany.slice(0, 50);

      const parts = data.name.trim().split(/\s+/);
      document.getElementById('profile-avatar').textContent =
        ((parts[0]?.[0] ?? '') + (parts[1]?.[0] ?? '')).toUpperCase() || '?';
    }).catch(() => {});
  } else {
    profileCard.style.display   = 'none';
    notOnLinkedin.style.display = 'flex';
    genBtn.disabled     = true;
    analyzeBtn.disabled = true;
  }
});

// ─── Write Notes ────────────────────────────────────────────────────────────

genBtn.addEventListener('click', runGenerate);

async function runGenerate() {
  clearResults();
  setStatus('loading', 'Reading profile…');
  genBtn.disabled = analyzeBtn.disabled = true;

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const profile = await getProfile(tab.id);

    setStatus('loading', 'Generating with Claude…');

    const response = await sendMessage({ type: 'GENERATE_NOTES', profileData: profile, tone: selectedTone });
    if (response.error) throw new Error(response.error);

    setStatus('', '');
    renderNotes(response.messages);
    regenBtn.style.display = 'block';
    regenBtn.onclick = runGenerate;

  } catch (err) {
    setStatus('error', err.message);
    regenBtn.style.display = 'block';
    regenBtn.onclick = runGenerate;
  } finally {
    genBtn.disabled = analyzeBtn.disabled = false;
  }
}

// ─── Analyze Profile ────────────────────────────────────────────────────────

analyzeBtn.addEventListener('click', runAnalyze);

async function runAnalyze() {
  clearResults();
  setStatus('loading', 'Reading profile & posts…');
  genBtn.disabled = analyzeBtn.disabled = true;

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const profile = await getProfile(tab.id); // posts are inside profile.posts now

    setStatus('loading', 'Analyzing with Claude…');

    const response = await sendMessage({ type: 'ANALYZE_PROFILE', profileData: profile, posts: profile.posts || [] });
    if (response.error) throw new Error(response.error);

    setStatus('', '');
    renderAnalysis(response.analysis);
    regenBtn.style.display = 'block';
    regenBtn.onclick = runAnalyze;

  } catch (err) {
    setStatus('error', err.message);
    regenBtn.style.display = 'block';
    regenBtn.onclick = runAnalyze;
  } finally {
    genBtn.disabled = analyzeBtn.disabled = false;
  }
}

// ─── Profile scraping ──────────────────────────────────────────────────────

async function getProfile(tabId) {
  const data = await scrapeActiveTab(tabId);
  if (data?.name) { cachedProfile = data; return data; }
  if (cachedProfile?.name) return cachedProfile;
  throw new Error('Could not read the profile name. Refresh the LinkedIn tab and try again.');
}

async function scrapeActiveTab(tabId) {
  let results;
  try {
    results = await chrome.scripting.executeScript({ target: { tabId }, func: extractProfileData });
  } catch (e) {
    throw new Error('Cannot access the page. Refresh the LinkedIn tab and try again. (' + e.message + ')');
  }
  return results?.[0]?.result ?? null;
}

async function scrapePosts(tabId) {
  let results;
  try {
    results = await chrome.scripting.executeScript({ target: { tabId }, func: extractPosts });
  } catch (e) {
    return [];
  }
  return results?.[0]?.result ?? [];
}

// ── Injected into the LinkedIn tab via chrome.scripting.executeScript ────────
// IMPORTANT: must be 100% self-contained — cannot call anything defined in popup.js.
function extractProfileData() {

  // ── Name from meta tags (most reliable) ───────────────────────────────────
  var name = '';
  var ogTitle = (document.querySelector('meta[property="og:title"]') || {}).content || '';
  if (ogTitle) {
    var cleaned = ogTitle.replace(/\s*[|–\-]\s*LinkedIn.*$/i, '').trim();
    name = cleaned.split(/\s*[–\-]\s*/)[0].trim();
  }
  if (!name) {
    var tm = document.title.match(/^(.+?)\s*[|\-–]\s*LinkedIn/i);
    if (tm) name = tm[1].trim();
  }
  if (!name) {
    var h1 = document.querySelector('h1');
    if (h1) name = h1.innerText.trim();
  }

  // ── Full page text — the nuclear option ───────────────────────────────────
  // We grab the entire visible text of the page and send it to Claude.
  // No selector guessing needed: Claude reads it like a human would.
  var mainEl = document.querySelector('main') || document.body;
  var fullText = mainEl.innerText || '';

  // 8000 chars covers name + headline + about + activity section comfortably
  fullText = fullText.trim().slice(0, 8000);

  return { name: name, fullText: fullText };
}

// ─── Render note cards ─────────────────────────────────────────────────────

function renderNotes(msgs) {
  messagesEl.innerHTML = '';
  msgs.forEach((msg, i) => {
    const len  = msg.length;
    const over = len > 300;
    const card = document.createElement('div');
    card.className = 'card' + (over ? ' over' : '');

    const header = el('div', 'card-header',
      `<span class="card-label">Option ${i + 1}</span>
       <span class="char-count ${over ? 'over' : ''}">${len} / 300</span>`
    );
    const body = el('div', 'card-body');
    const p = el('p', 'card-text');
    p.textContent = msg;
    body.appendChild(p);

    const footer = el('div', 'card-footer');
    const copyBtn = el('button', 'btn-copy', 'Copy');
    copyBtn.addEventListener('click', () => copyText(msg, copyBtn));
    footer.appendChild(copyBtn);

    card.append(header, body, footer);
    messagesEl.appendChild(card);
  });
}

// ─── Render analysis ───────────────────────────────────────────────────────

function renderAnalysis(analysis) {
  analysisEl.innerHTML = '';

  const sections = [
    { key: 'summary',        label: '🧠 Profile Summary'         },
    { key: 'expertise',      label: '💡 Key Expertise'            },
    { key: 'posts_insights', label: '📝 What They Post About'     },
    { key: 'style',          label: '🗣 Communication Style'      },
    { key: 'interests',      label: '🎯 Interests & Topics'       },
    { key: 'starters',       label: '✉ Conversation Starters'    },
  ];

  sections.forEach(({ key, label }) => {
    const content = analysis[key];
    if (!content) return;

    const card = document.createElement('div');
    card.className = 'analysis-card';

    const header = el('div', 'analysis-card-header', label);
    const body   = el('div', 'analysis-card-body');

    if (Array.isArray(content)) {
      const ul = document.createElement('ul');
      content.forEach(item => {
        const li = document.createElement('li');
        li.textContent = item;
        ul.appendChild(li);
      });
      body.appendChild(ul);
    } else {
      // Paragraph text — split on \n for line breaks
      content.split('\n').filter(l => l.trim()).forEach(line => {
        const p = document.createElement('p');
        p.textContent = line.trim();
        body.appendChild(p);
      });
    }

    card.append(header, body);
    analysisEl.appendChild(card);
  });
}

// ─── Helpers ───────────────────────────────────────────────────────────────

function clearResults() {
  messagesEl.innerHTML   = '';
  analysisEl.innerHTML   = '';
  regenBtn.style.display = 'none';
  setStatus('', '');
}

function setStatus(type, text) {
  if (!text) { statusEl.innerHTML = ''; statusEl.className = ''; return; }
  const spinner = type === 'loading' ? '<div class="spinner"></div>' : '';
  statusEl.className = type === 'error' ? 'error' : '';
  statusEl.innerHTML = `${spinner}<span>${escHtml(text)}</span>`;
}

function sendMessage(payload) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(payload, res => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve(res);
    });
  });
}

function copyText(text, btn) {
  const restore = () => { btn.textContent = 'Copy'; btn.classList.remove('copied'); };
  navigator.clipboard.writeText(text).then(() => {
    btn.textContent = '✓ Copied!'; btn.classList.add('copied');
    setTimeout(restore, 2000);
  }).catch(() => {
    const ta = Object.assign(document.createElement('textarea'), { value: text });
    Object.assign(ta.style, { position: 'fixed', opacity: '0' });
    document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
    btn.textContent = '✓ Copied!'; btn.classList.add('copied');
    setTimeout(restore, 2000);
  });
}

function el(tag, className, html) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (html)      e.innerHTML = html;
  return e;
}

function escHtml(s) {
  const d = document.createElement('div');
  d.textContent = s; return d.innerHTML;
}
