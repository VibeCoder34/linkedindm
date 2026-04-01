// background.js — MV3 service worker
// Handles all Claude API calls so the API key never touches content script context.

const CLAUDE_API_URL = 'https://api.anthropic.com/v1/messages';
const MODEL = 'claude-haiku-4-5-20251001';

chrome.runtime.onMessage.addListener((request, _sender, sendResponse) => {
  if (request.type === 'GENERATE_NOTES') {
    handleGenerate(request.profileData, request.tone || 'friendly')
      .then(sendResponse)
      .catch(err => sendResponse({ error: err.message }));
    return true;
  }

  if (request.type === 'ANALYZE_PROFILE') {
    handleAnalyze(request.profileData, request.posts || [])
      .then(sendResponse)
      .catch(err => sendResponse({ error: err.message }));
    return true;
  }
});

async function handleGenerate(profile, tone) {
  const { apiKey } = await chrome.storage.local.get('apiKey');

  if (!apiKey || !apiKey.trim()) {
    throw new Error(
      'No API key saved. Click the extension icon (puzzle piece) and paste your Claude API key.'
    );
  }

  const prompt = buildPrompt(profile, tone);

  let response;
  try {
    response = await fetch(CLAUDE_API_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey.trim(),
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true'
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 512,
        messages: [{ role: 'user', content: prompt }]
      })
    });
  } catch (networkErr) {
    throw new Error('Network error — check your internet connection.');
  }

  if (!response.ok) {
    let msg = `API error ${response.status}`;
    try {
      const body = await response.json();
      msg = body?.error?.message || msg;
    } catch (_) {}

    if (response.status === 401) msg = 'Invalid API key. Check your key in the extension settings.';
    if (response.status === 429) msg = 'Rate limit hit. Wait a moment and try again.';
    throw new Error(msg);
  }

  const data = await response.json();
  const rawText = data?.content?.[0]?.text || '';

  const messages = parseMessages(rawText);

  if (messages.length === 0) {
    throw new Error('Claude returned an unexpected response. Try again.');
  }

  return { messages };
}

// ─── Prompt ──────────────────────────────────────────────────────────────────

function buildPrompt(profile, tone) {
  const name = profile.name || 'this person';

  const toneGuide = {
    friendly:     'warm, conversational, and personable — like a message from a real person, not a recruiter',
    professional: 'polished and professional — respectful, clear, and businesslike without being cold',
    brief:        'extremely short and to the point — under 150 characters if possible, no fluff'
  }[tone] || 'warm and friendly';

  const pageContext = profile.fullText
    ? profile.fullText.slice(0, 2500)
    : [profile.topText, profile.aboutText].filter(Boolean).join('\n\n').slice(0, 2500)
      || [profile.title, profile.company, profile.about].filter(Boolean).join(' | ');

  return `You are helping write a LinkedIn connection request note to ${name}.

Here is the raw visible text from their LinkedIn profile page (scraped exactly as it appears):

${pageContext || '(only name available)'}

Tone: ${toneGuide}

Write exactly 3 short connection request messages. Each must:
1. Be under 300 characters (LinkedIn's hard limit — count carefully)
2. Reference something real and specific from the profile text above
3. Match the tone
4. Be written in first person
5. NOT use "I came across your profile" or any generic opener
6. NOT mention AI

Separate the 3 messages with "---" on its own line. No numbering, no extra text.

Example:
Hi Sarah, your work in fintech at Stripe caught my attention — would love to connect!
---
Moving from engineering into product leadership is a path I find fascinating. Would love to connect.
---
Big fan of what you're building at Stripe. Would love to have you in my network.`;
}

// ─── Parser ──────────────────────────────────────────────────────────────────

function parseMessages(text) {
  const clean = text.trim();

  // Strategy 1: "---" delimiter (matches our prompt format)
  const byDelimiter = clean
    .split(/\n\s*---\s*\n/)
    .map(s => s.trim())
    .filter(s => s.length > 0);
  if (byDelimiter.length >= 2) return byDelimiter.slice(0, 3);

  // Strategy 2: JSON array anywhere in the text (greedy — handles messages with brackets)
  try {
    const match = clean.match(/\[[\s\S]*\]/);
    if (match) {
      const arr = JSON.parse(match[0]);
      if (Array.isArray(arr)) {
        const msgs = arr.filter(m => typeof m === 'string' && m.trim()).map(m => m.trim());
        if (msgs.length >= 2) return msgs.slice(0, 3);
      }
    }
  } catch (_) {}

  // Strategy 3: numbered list  1.  /  1)  /  **1.**
  const numbered = [];
  const numRegex = /(?:^|\n)\s*(?:\*{0,2})\d+[.)]\s*(?:\*{0,2})\s*(.+?)(?=\n\s*(?:\*{0,2})\d+[.)]\s*|$)/gs;
  let m;
  while ((m = numRegex.exec(clean)) !== null) {
    const msg = m[1].trim().replace(/^["'`]|["'`]$/g, '');
    if (msg.length > 10) numbered.push(msg);
  }
  if (numbered.length >= 2) return numbered.slice(0, 3);

  // Strategy 4: blank-line separated paragraphs
  const byBlankLine = clean
    .split(/\n\s*\n/)
    .map(s => s.replace(/^\s*\d+[.)]\s*/, '').trim())
    .filter(s => s.length > 10 && s.length < 400);
  if (byBlankLine.length >= 2) return byBlankLine.slice(0, 3);

  return [];
}

// ─── Profile Analyzer ────────────────────────────────────────────────────────

async function handleAnalyze(profile, _legacyPosts) {
  const { apiKey } = await chrome.storage.local.get('apiKey');
  if (!apiKey?.trim()) {
    throw new Error('No API key saved. Click the extension icon and paste your Claude API key.');
  }

  // Build context from raw page text (new) or legacy structured fields (old)
  const pageContext = profile.fullText
    ? profile.fullText.slice(0, 5000)
    : [profile.topText, profile.aboutText, profile.posts?.[0]]
        .filter(Boolean).join('\n\n').slice(0, 5000)
      || [profile.title, profile.company, profile.about].filter(Boolean).join(' | ');

  const sections = pageContext;

  const prompt = `You are analyzing a LinkedIn profile to help someone connect with ${profile.name || 'this person'}.

Raw visible text scraped from their LinkedIn profile page (includes headline, about, activity/posts, experience — everything visible on the page):

${sections || '(only name available)'}

Rules:
- Base everything strictly on the text above — do NOT invent details.
- If posts are present, derive "style" and "interests" from them.
- "starters" must be specific to this person — no generic phrases.

Return a JSON object with exactly these keys:
- "summary": string — 2-3 sentences on who this person is professionally
- "expertise": string[] — 3-5 specific skills or domains you can infer
- "style": string — 1-2 sentences on communication style (from posts) or professional persona
- "interests": string[] — 3-5 topics or themes visible in their content
- "posts_insights": string[] — if posts are present: 3-5 bullets each describing a SPECIFIC thing they posted about (e.g. "Shared a take on EV adoption challenges in Gulf markets", "Announced Hyundai's new regional partnership with X"). Be concrete — name the actual topic, not generic themes. If no posts are available, return ["No posts were found — scroll down to the Activity section on their profile and try Analyze again."]
- "starters": string[] — exactly 3 personalised conversation openers, each under 200 chars. If posts are present, at least one starter must reference a specific post topic.

Return ONLY valid JSON. No markdown fences, no explanation.`;

  let response;
  try {
    response = await fetch(CLAUDE_API_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey.trim(),
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true'
      },
      body: JSON.stringify({ model: MODEL, max_tokens: 1024, messages: [{ role: 'user', content: prompt }] })
    });
  } catch (e) {
    throw new Error('Network error — check your internet connection.');
  }

  if (!response.ok) {
    let msg = `API error ${response.status}`;
    try { const b = await response.json(); msg = b?.error?.message || msg; } catch (_) {}
    if (response.status === 401) msg = 'Invalid API key. Check your key in Settings.';
    if (response.status === 429) msg = 'Rate limit hit. Wait a moment and try again.';
    throw new Error(msg);
  }

  const data = await response.json();
  const raw  = data?.content?.[0]?.text?.trim() || '';

  let analysis;
  try {
    const match = raw.match(/\{[\s\S]*\}/);
    analysis = JSON.parse(match ? match[0] : raw);
  } catch (_) {
    throw new Error('Could not parse analysis response. Try again.');
  }

  return { analysis };
}
