// content_script.js — injected into linkedin.com/in/* pages
// Scrapes the visible profile data and renders the floating UI.

(function () {
  'use strict';

  // ─── SPA Navigation Guard ──────────────────────────────────────────────────
  // LinkedIn is a React SPA — the page doesn't fully reload between profiles.
  // We watch for URL changes and re-initialise the UI each time.

  let lastUrl = location.href;

  const navObserver = new MutationObserver(() => {
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      teardown();
      if (isProfilePage()) {
        // Wait for React to render the new profile content
        setTimeout(init, 1200);
      }
    }
  });
  navObserver.observe(document.documentElement, { childList: true, subtree: true });

  // First load
  if (isProfilePage()) setTimeout(init, 800);

  // ─── Helpers ───────────────────────────────────────────────────────────────

  function isProfilePage() {
    return /linkedin\.com\/in\/[^/?#]+\/?$/.test(location.href);
  }

  function teardown() {
    document.getElementById('ln-note-btn')?.remove();
    document.getElementById('ln-note-panel')?.remove();
  }

  // ─── UI Injection ──────────────────────────────────────────────────────────

  function init() {
    if (document.getElementById('ln-note-btn')) return; // already mounted

    // Floating trigger button
    const btn = document.createElement('button');
    btn.id = 'ln-note-btn';
    btn.setAttribute('aria-label', 'Generate LinkedIn connection note');
    btn.innerHTML = `
      <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M20 2H4c-1.1 0-2 .9-2 2v18l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2z"/>
      </svg>
      Write Note
    `;
    document.body.appendChild(btn);

    // Slide-in panel
    const panel = document.createElement('div');
    panel.id = 'ln-note-panel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Connection note generator');
    panel.innerHTML = `
      <div id="ln-panel-header">
        <span id="ln-panel-title">Connection Notes</span>
        <button id="ln-panel-close" aria-label="Close panel">✕</button>
      </div>
      <div id="ln-panel-profile"></div>
      <div id="ln-panel-body">
        <div id="ln-status" role="status" aria-live="polite"></div>
        <div id="ln-messages"></div>
      </div>
      <div id="ln-panel-footer">
        <button id="ln-regenerate" style="display:none">↻ Regenerate</button>
      </div>
    `;
    document.body.appendChild(panel);

    // Events
    document.getElementById('ln-panel-close').addEventListener('click', closePanel);
    document.getElementById('ln-regenerate').addEventListener('click', () => generate(panel));

    btn.addEventListener('click', () => {
      panel.classList.add('open');
      btn.classList.add('active');
      generate(panel);
    });

    // Close on Escape
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && panel.classList.contains('open')) closePanel();
    });

    function closePanel() {
      panel.classList.remove('open');
      btn.classList.remove('active');
    }
  }

  // ─── Generation Flow ───────────────────────────────────────────────────────

  function generate(panel) {
    const status      = document.getElementById('ln-status');
    const messages    = document.getElementById('ln-messages');
    const profileBox  = document.getElementById('ln-panel-profile');
    const regenBtn    = document.getElementById('ln-regenerate');

    messages.innerHTML  = '';
    regenBtn.style.display = 'none';

    // Step 1: scrape
    setStatus(status, 'loading', 'Reading profile…');

    const profile = scrapeProfile();

    if (!profile.name) {
      setStatus(status, 'error',
        'Could not read profile data. Scroll down a bit so LinkedIn loads the full page, then try again.'
      );
      return;
    }

    // Show what was found
    profileBox.innerHTML = `
      <div class="ln-profile-summary">
        <strong>${escHtml(profile.name)}</strong>
        ${profile.title ? `<span>${escHtml(profile.title)}</span>` : ''}
        ${profile.company ? `<span>@ ${escHtml(profile.company)}</span>` : ''}
      </div>
    `;

    // Step 2: call Claude via background
    setStatus(status, 'loading', 'Generating with Claude…');

    chrome.runtime.sendMessage({ type: 'GENERATE_NOTES', profileData: profile }, (response) => {
      setStatus(status, '', '');

      if (chrome.runtime.lastError) {
        setStatus(status, 'error', chrome.runtime.lastError.message);
        return;
      }

      if (response.error) {
        setStatus(status, 'error', response.error);
        regenBtn.style.display = 'inline-block';
        return;
      }

      renderMessages(messages, response.messages);
      regenBtn.style.display = 'inline-block';
    });
  }

  function renderMessages(container, msgs) {
    container.innerHTML = '';

    msgs.forEach((msg, i) => {
      const len       = msg.length;
      const overLimit = len > 300;

      const card = document.createElement('div');
      card.className = 'ln-card';
      if (overLimit) card.classList.add('over-limit');

      card.innerHTML = `
        <div class="ln-card-num">Option ${i + 1}</div>
        <p class="ln-card-text"></p>
        <div class="ln-card-footer">
          <span class="ln-char-count ${overLimit ? 'ln-over' : ''}">${len} / 300</span>
          <button class="ln-copy-btn" data-msg="">Copy</button>
        </div>
      `;

      // Set text safely (no innerHTML for user content)
      card.querySelector('.ln-card-text').textContent = msg;
      card.querySelector('.ln-copy-btn').dataset.msg  = msg;

      card.querySelector('.ln-copy-btn').addEventListener('click', (e) => {
        const text = e.currentTarget.dataset.msg;
        navigator.clipboard.writeText(text).then(() => {
          e.currentTarget.textContent = '✓ Copied!';
          e.currentTarget.classList.add('copied');
          setTimeout(() => {
            e.currentTarget.textContent = 'Copy';
            e.currentTarget.classList.remove('copied');
          }, 2000);
        }).catch(() => {
          // Fallback for clipboard permission issues
          const ta = document.createElement('textarea');
          ta.value = text;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          ta.remove();
          e.currentTarget.textContent = '✓ Copied!';
          setTimeout(() => e.currentTarget.textContent = 'Copy', 2000);
        });
      });

      container.appendChild(card);
    });
  }

  // ─── Profile Scraper ───────────────────────────────────────────────────────

  function scrapeProfile() {
    // Try a list of selectors in order, return the first non-empty match
    function pick(...selectors) {
      for (const sel of selectors) {
        try {
          const el = document.querySelector(sel);
          const text = el?.innerText?.trim() || el?.textContent?.trim();
          if (text && text.length > 0) return text;
        } catch (_) {}
      }
      return '';
    }

    // ── Name ──
    const name = pick(
      'h1.text-heading-xlarge',
      'h1[class*="inline t-24"]',
      '.pv-top-card h1',
      'main h1'
    );

    // ── Headline / Job Title ──
    // The element just below the name, LinkedIn calls this the "headline"
    const title = pick(
      '.text-body-medium.break-words',
      '[data-generated-suggestion-target]',
      '.pv-top-card--list .text-body-medium',
      '.ph5 .text-body-medium'
    );

    // ── Current Company ──
    // Try the experience top-card item first, then the subtitle on the top card
    const company = pick(
      '.pv-top-card--experience-list-item',
      'button[aria-label*="company"] .t-14',
      '.pv-top-card--experience-list span.t-14',
      '[data-section="currentPositionsDetails"] .t-14'
    );

    // ── About Section ──
    // LinkedIn nests about text inside a section anchored by an <h2 id="about"> or a nearby div
    let about = '';

    // Strategy A: find the <section> that contains id="about" and read its text block
    const aboutAnchor = document.getElementById('about');
    if (aboutAnchor) {
      const section = aboutAnchor.closest('section');
      if (section) {
        const fullText = section.querySelector('.full-width, [class*="full-width"], .pv-shared-text-with-see-more span[aria-hidden="true"]');
        about = fullText?.innerText?.trim() || '';
      }
      // Walk siblings if closest section didn't work
      if (!about) {
        let el = aboutAnchor.nextElementSibling;
        for (let i = 0; i < 6 && el; i++) {
          const candidate = el.querySelector('span[aria-hidden="true"], .full-width, p');
          const t = candidate?.innerText?.trim();
          if (t && t.length > 20) { about = t; break; }
          el = el.nextElementSibling;
        }
      }
    }

    // Strategy B: generic selectors
    if (!about) {
      about = pick(
        '#about ~ .pvs-list__outer-container span[aria-hidden="true"]',
        '.pv-about-section p',
        '[data-section="summary"] .full-width'
      );
    }

    return {
      name,
      title,
      company,
      about: about.slice(0, 500) // keep prompt manageable
    };
  }

  // ─── Utilities ─────────────────────────────────────────────────────────────

  function setStatus(el, type, text) {
    if (!text) { el.innerHTML = ''; return; }
    const icon = type === 'loading'
      ? '<div class="ln-spinner" aria-hidden="true"></div>'
      : type === 'error' ? '⚠️ ' : '';
    el.className = type === 'error' ? 'ln-error' : '';
    el.innerHTML = `${icon}<span>${escHtml(text)}</span>`;
  }

  function escHtml(str) {
    const d = document.createElement('div');
    d.textContent = str;
    return d.innerHTML;
  }
})();
