(() => {
  if (document.querySelector('.sf-chat')) return;
  const chatEndpoint = location.hostname === '127.0.0.1'
    ? './api/chat'
    : 'https://shifang-chat.houshifang7.workers.dev/api/chat';
  // The chat API uses filenames for page context, even on extensionless routes.
  const slug = location.pathname.split('/').pop() || 'index';
  const page = slug.endsWith('.html') ? slug : slug + '.html';
  const sources = new Map(Object.entries({
    about: ['关于我', 'about'],
    work: ['工作与项目', 'about#about-experience-title'],
    trust: ['从工具到服务，提升付费转化', 'trust-conversion'],
    design: ['AI 的审美进化方法复盘', 'ai-design-evolution'],
    notes: ['手记', 'notes'],
    stickers: ['团队文化贴纸', 'culture-stickers'],
    gallery: ['设计打卡挑战', 'design-challenge'],
    projects: ['精选作品', './#work'],
    resources: ['资源', 'resources'],
    contact: ['联系仕方', 'about#contact'],
  }));
  const localQuestions = {
    'trust-conversion.html': '为什么从付费往前看整个对话流程？',
    'ai-design-evolution.html': '怎么判断 AI 生成的网页更好看了？',
    'culture-stickers.html': '你是怎么把价值观画成贴纸的？',
    'design-challenge.html': '设计打卡挑战是怎么回事？',
    'resources.html': '有哪些类型的设计资源？',
    'notes.html': '你觉得哪些问题适合交给 AI？',
    'about.html': '你从 UX 设计到 AI 产品经历了什么？',
  };
  const questions = [
    localQuestions[page] || '第一次来，推荐先看哪个作品？',
    page === 'trust-conversion.html' ? '你是怎么验证效果的？' : '你是怎么提升 Wegic 付费转化的？',
    page === 'ai-design-evolution.html' ? '聊聊你的 8 套 Design Skill' : '怎么让 AI 生成的网页少一点模板感？',
  ];

  const icon = path => `<svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`;
  const arrow = icon('M6 18 18 6M7 6h11v11');
  const host = document.createElement('div');
  host.className = 'sf-chat';
  host.setAttribute('data-lenis-prevent', '');
  host.innerHTML = `
    <button class="sf-launch" data-dw-skip aria-haspopup="dialog" aria-controls="sf-panel" aria-expanded="false" aria-label="聊聊，打开 AI 分身">
      <span class="sf-clover" aria-hidden="true"></span><span>聊聊</span>
    </button>
    <section id="sf-panel" role="dialog" aria-label="聊聊" hidden>
      <header>
        <strong>仕方</strong>
        <button class="sf-new" aria-label="新对话" title="新对话">${icon('M5 12h14M12 5v14')}</button>
        <button class="sf-close" aria-label="收起对话" title="收起对话">${icon('m6 9 6 6 6-6')}</button>
      </header>
      <div class="sf-scroll">
        <div class="sf-welcome">
          <h2>我们聊点什么？</h2>
          <p>我是仕方的 AI 分身，你可以问我做过的项目、设计思路，或是我平时怎么用 AI。</p>
          <div class="sf-suggestions"></div>
        </div>
        <div class="sf-log" role="log" aria-label="对话记录" aria-live="polite"></div>
      </div>
      <form>
        <textarea aria-label="消息" rows="1" maxlength="500" placeholder="聊聊…" enterkeyhint="send"></textarea>
        <button class="sf-send" type="submit" aria-label="发送" disabled>${icon('M12 19V5m-6 6 6-6 6 6')}</button>
      </form>
    </section>`;
  const find = selector => host.querySelector(selector);
  const launch = find('.sf-launch');
  const panel = find('#sf-panel');
  const clover = find('.sf-clover');
  const header = find('#sf-panel header');
  const scroll = find('.sf-scroll');
  const welcome = find('.sf-welcome');
  const log = find('.sf-log');
  const form = find('form');
  const input = find('textarea');
  const send = find('.sf-send');
  const sendIcon = send.innerHTML;
  const storageKey = 'shifang-chat-v1';
  let messages = [];
  let request = null;
  let renderClover;
  let isOpen = false;
  let focusPending = false;
  let wave;
  const waveOptions = {
    source: launch,
    prewarm: false,
    resolution: Math.min(devicePixelRatio, 1.5),
    // Keep the original travel and total duration, with a later fade on this small panel.
    waveStyle: {
      gatherGlow: 0,
      // Keep the gathering particles close to the pill on both open and return.
      particleGap: 4,
      particleFlight: 12,
      particleReach: 104,
      rimStrength: 0.4,
      hairlineOpacity: 0.38,
      hairlineWhite: 0.2,
      linger: 0.65,
      rimFade: 2.3,
      hairlineLinger: 0.17,
      hairlineFade: 2.3,
    },
  };

  // Keep both views measurable so the wave can return to the original button.
  import('../../assets/vendor/distortion-waves.min.js').then(({ WaveController }) => {
    wave = new WaveController(host, launch, panel);
    wave.update({ ...waveOptions, revealed: isOpen });
    launch.hidden = panel.hidden = false;
    new MutationObserver(syncActiveView).observe(panel, { attributes: true, attributeFilter: ['inert'] });
  }).catch(() => {
    // The native show/hide path also works when the effect cannot load.
    wave = null;
  });

  import('../../assets/vendor/bot-avatars.min.js').then(({ BotAvatar, h, render }) => {
    renderClover = () => render(h(BotAvatar, {
      type: 'clover',
      state: request ? 'working' : 'default',
      size: '100%',
    }), clover);
    renderClover();
  }).catch(() => {
    clover.hidden = true;
  });

  function save() {
    try {
      const draft = input.value || request?.question || '';
      sessionStorage.setItem(storageKey, JSON.stringify({ messages, open: isOpen, draft }));
    } catch { /* Storage may be disabled in private browsing. */ }
  }

  function resizeInput() {
    input.style.height = 'auto';
    input.style.height = Math.min(108, input.scrollHeight) + 'px';
    send.disabled = !request && !input.value.trim();
  }

  function finishRequest() {
    request = null;
    renderClover?.();
    log.removeAttribute('aria-busy');
    send.innerHTML = sendIcon;
    send.setAttribute('aria-label', '发送');
    resizeInput();
  }

  function followKeyboard() {
    const view = window.visualViewport;
    if (!view) return;
    host.style.setProperty('--sf-height', view.height + 'px');
    host.style.setProperty('--sf-bottom', Math.max(0, innerHeight - view.height - view.offsetTop) + 'px');
  }

  function syncActiveView() {
    // The controller unlocks the destination as soon as the wave clears it.
    const active = !panel.hidden && !panel.inert;
    const container = active ? header : launch;
    if (clover.parentElement !== container) container.prepend(clover);
    if (!focusPending || active !== isOpen) return;
    focusPending = false;
    if (document.activeElement !== document.body && !host.contains(document.activeElement)) return;
    const target = matchMedia('(pointer: fine)').matches ? input : find('.sf-close');
    (active ? target : launch).focus({ preventScroll: true });
  }

  function toggle(open, focus = true) {
    if (open !== isOpen && host.contains(document.activeElement)) document.activeElement.blur();
    isOpen = open;
    focusPending = focus;
    if (!wave) {
      panel.hidden = !open;
      launch.hidden = open;
    }
    launch.setAttribute('aria-expanded', String(open));
    if (open) {
      followKeyboard();
      resizeInput();
      scroll.scrollTop = scroll.scrollHeight;
    }
    wave?.update({ ...waveOptions, revealed: open });
    syncActiveView();
    save();
  }

  function bubble(role, text) {
    const item = document.createElement('div');
    item.className = 'sf-' + role;
    item.textContent = text;
    log.append(item);
    return item;
  }

  function renderAnswer(item, text, complete) {
    const refs = new Set();
    const answer = text.replace(/\[([a-z]+)\]/g, (match, key) => {
      if (!sources.has(key)) return match;
      refs.add(key);
      return '';
    });
    item.textContent = (complete ? answer : answer.replace(/\[[a-z]*$/, '')).trim();
    if (!complete || !refs.size) return;
    const links = document.createElement('div');
    links.className = 'sf-links';
    for (const id of [...refs].slice(0, 2)) {
      const [label, href] = sources.get(id);
      const link = document.createElement('a');
      link.href = href;
      link.textContent = label;
      link.insertAdjacentHTML('beforeend', arrow);
      link.addEventListener('click', () => toggle(false, false));
      links.append(link);
    }
    item.append(links);
  }

  function restore() {
    let state;
    try { state = JSON.parse(sessionStorage.getItem(storageKey)); } catch { return; }
    if (!Array.isArray(state?.messages)) return;
    messages = state.messages;
    log.replaceChildren();
    for (const message of messages) {
      if (message.role === 'user') bubble('user', message.content);
      else renderAnswer(bubble('assistant', ''), message.content, true);
    }
    welcome.hidden = messages.length > 0;
    input.value = state.draft || '';
    toggle(state.open, false);
  }

  async function readReply(response, update) {
    if (!response.ok) {
      const message = response.headers.get('content-type')?.startsWith('text/plain') && await response.text();
      throw new Error(message || '服务暂时不可用，请稍后重试。');
    }
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    let answer = '';
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += value;
        const lines = buffer.split('\n');
        buffer = lines.pop();
        for (const line of lines) {
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (data === '[DONE]' && answer.trim()) return answer;
          if (!data || data === '[DONE]') continue;
          const choice = JSON.parse(data).choices?.[0];
          if (choice?.finish_reason === 'length') throw new Error('回复过长，请换个更具体的问题。');
          if (!choice?.delta?.content) continue;
          answer += choice.delta.content;
          update(answer);
        }
      }
      throw new Error('回复中断，请再试一次。');
    } finally {
      reader.cancel().catch(() => {});
    }
  }

  async function ask(question) {
    const content = question.trim();
    if (!content || request) return;
    const controller = new AbortController();
    request = { controller, question: content };
    renderClover?.();
    const user = { role: 'user', content };
    log.querySelector('.sf-error')?.remove();
    const userBubble = bubble('user', content);
    const reply = bubble('assistant', '正在思考…');
    reply.classList.add('sf-waiting');
    welcome.hidden = true;
    input.value = '';
    save();
    log.setAttribute('aria-busy', 'true');
    send.innerHTML = '<span class="sf-stop"></span>';
    send.setAttribute('aria-label', '停止回答');
    resizeInput();
    scroll.scrollTop = scroll.scrollHeight;
    try {
      const response = await fetch(chatEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ page, messages: [...messages.slice(-8), user] }),
        signal: controller.signal,
      });
      const answer = await readReply(response, text => {
        const atBottom = scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop < 48;
        reply.classList.remove('sf-waiting');
        renderAnswer(reply, text, false);
        if (atBottom) scroll.scrollTop = scroll.scrollHeight;
      });
      if (request?.controller !== controller) return;
      renderAnswer(reply, answer, true);
      messages.push(user, { role: 'assistant', content: answer });
      messages = messages.slice(-40);
      if (scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop < 110) scroll.scrollTop = scroll.scrollHeight;
    } catch (error) {
      if (request?.controller !== controller) return;
      userBubble.remove();
      reply.remove();
      if (!input.value) input.value = content;
      if (!controller.signal.aborted) {
        bubble('error', error instanceof TypeError || error instanceof SyntaxError
          ? '连接中断，请重新发送。' : error.message);
        scroll.scrollTop = scroll.scrollHeight;
      } else welcome.hidden = messages.length > 0;
    } finally {
      if (request?.controller === controller) {
        finishRequest();
        save();
      }
    }
  }

  for (const question of questions) {
    const button = document.createElement('button');
    button.textContent = question;
    button.insertAdjacentHTML('beforeend', arrow);
    button.addEventListener('click', () => ask(question));
    find('.sf-suggestions').append(button);
  }
  launch.addEventListener('click', () => toggle(true));
  find('.sf-close').addEventListener('click', () => toggle(false));
  find('.sf-new').addEventListener('click', () => {
    request?.controller.abort();
    messages = [];
    log.replaceChildren();
    welcome.hidden = false;
    input.value = '';
    finishRequest();
    toggle(true);
  });
  input.addEventListener('input', () => { resizeInput(); save(); });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (request) request.controller.abort();
    else ask(input.value);
  });
  input.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    if (!request) ask(input.value);
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && isOpen && !event.isComposing) {
      event.preventDefault();
      event.stopPropagation();
      toggle(false);
    }
  }, true);
  window.visualViewport?.addEventListener('resize', followKeyboard);
  window.visualViewport?.addEventListener('scroll', followKeyboard);
  window.addEventListener('pageshow', event => { if (event.persisted) restore(); });
  window.addEventListener('pagehide', () => {
    if (!request) return;
    save();
    request.controller.abort();
    finishRequest();
  });

  document.body.append(host);
  // A modal gallery moves into the browser's top layer. Keep the chat usable there too.
  const gallery = document.querySelector('#gallery-dialog');
  if (gallery) {
    new MutationObserver(() => (gallery.open ? gallery : document.body).append(host))
      .observe(gallery, { attributes: true, attributeFilter: ['open'] });
  }
  for (const type of ['click', 'keydown', 'touchstart', 'touchend']) {
    host.addEventListener(type, event => event.stopPropagation());
  }
  restore();
})();
