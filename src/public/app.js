const $ = (id) => document.getElementById(id);

const els = {
  booting: $('booting'),
  gate: $('gate'),
  gateTitle: $('gate-title'),
  gateMessage: $('gate-message'),
  gateRetry: $('gate-retry'),
  app: $('app'),
  connection: $('connection'),
  connectionLabel: $('connection-label'),
  setup: $('panel-setup'),
  form: $('tunnel-form'),
  target: $('target'),
  token: $('tunnel-token'),
  publicHost: $('named-public-host'),
  allowedEmails: $('allowed-emails'),
  toggleToken: $('toggle-token'),
  cpolarToken: $('cpolar-token'),
  toggleCpolarToken: $('toggle-cpolar-token'),
  natappToken: $('natapp-token'),
  toggleNatappToken: $('toggle-natapp-token'),
  formError: $('form-error'),
  formErrorText: $('form-error-text'),
  startButton: $('start-button'),
  startButtonLabel: $('start-button-label'),
  run: $('panel-run'),
  runBadge: $('run-badge'),
  runProvider: $('run-provider'),
  runTitle: $('run-title'),
  runDescription: $('run-description'),
  progressBlock: $('progress-block'),
  publicBlock: $('public-block'),
  publicUrl: $('public-url'),
  copyButton: $('copy-button'),
  copyButtonLabel: $('copy-button-label'),
  openLink: $('open-link'),
  failureBlock: $('failure-block'),
  failureMessage: $('failure-message'),
  runProviderMeta: $('run-provider-meta'),
  runTargetMeta: $('run-target-meta'),
  runRestartsWrap: $('run-restarts-wrap'),
  runRestarts: $('run-restarts'),
  runActions: $('run-actions'),
  retryButton: $('retry-button'),
  backButton: $('back-button'),
  stopRow: $('stop-row'),
  stopButton: $('stop-button'),
  stopButtonLabel: $('stop-button-label'),
  logsCard: $('panel-logs'),
  logs: $('logs'),
  visualCard: $('visual-card'),
  visualBadge: $('visual-badge'),
  visualTitle: $('visual-title'),
  visualCaption: $('visual-caption'),
  toast: $('toast'),
};

const PROVIDERS = {
  quick: { label: 'Cloudflare 快速隧道' },
  named: { label: 'Cloudflare 固定隧道' },
  tailscale: { label: 'Tailscale Funnel' },
  cpolar: { label: 'cpolar 极点云' },
  natapp: { label: 'NATAPP 内网穿透' },
};

const RUN_COPY = {
  starting: {
    badge: '正在开窗',
    title: '正在把窗推开…',
    description: '正在确认本地服务、准备官方客户端，并等待公网地址。第一次可能需要下载客户端，请保持这个页面打开。',
  },
  online: {
    badge: '窗已打开',
    title: '窗已打开，可以分享了。',
    description: '公网入口现在会转发到你本机的服务。打开或复制下面的地址，把它递给想分享的人。',
  },
  reconnecting: {
    badge: '重新连接中',
    title: '风吹了一下，正在把窗扶稳。',
    description: '客户端意外退出后，本机会自动重试；恢复后这里会显示新的公网地址。',
  },
  stopping: {
    badge: '正在关窗',
    title: '正在轻轻合上这扇窗…',
    description: '正在结束隧道客户端并收回公网入口，请稍候。',
  },
  error: {
    badge: '没能打开',
    title: '这次没能把窗打开。',
    description: '别担心，本地服务没有被改动。看看下面的提示，修正后再试一次。',
  },
};

const VISUALS = {
  idle: {
    badge: '待开窗',
    title: '给本机服务，留一扇明亮的窗。',
    caption: '填好本地地址，选一条路线；官方客户端和公网入口由我们照看。',
  },
  starting: {
    badge: '正在推开',
    title: '玻璃擦亮了，正在推开窗。',
    caption: '正在确认本地服务、准备客户端，并等待一个可靠的公网地址。',
  },
  online: {
    badge: '窗已打开',
    title: '窗外，已经看得见。',
    caption: '这个公网地址现在通向你的本机服务。不用时，记得把它收回。',
  },
  reconnecting: {
    badge: '正在重连',
    title: '风有点大，我们把窗扶稳。',
    caption: '客户端意外退出，正在自动重试。公网地址恢复后会重新显示。',
  },
  stopping: {
    badge: '正在关窗',
    title: '正在把窗轻轻合上。',
    caption: '正在结束官方客户端并收回公网入口，请稍等片刻。',
  },
  error: {
    badge: '暂未打开',
    title: '这次没能把窗打开。',
    caption: '本地服务没有被改动。看看提示，修正后再试一次。',
  },
};

const DEFAULT_GATE_MESSAGE = '请从启动终端里复制带一次性密钥的完整控制台地址，再在浏览器中打开。';
const PREFERENCES_KEY = 'local2open.preferences.v1';

let authenticated = false;
let currentState = null;
let pollTimer = null;
let stateRequestSeq = 0;
let startPending = false;
let stopPending = false;
let returnedToForm = false;
let activePublicUrl = null;
let lastLogSignature = null;
let copyResetTimer = null;
let toastHideTimer = null;

function getProvider() {
  return document.querySelector('input[name="provider"]:checked')?.value ?? 'quick';
}

function safeHttpUrl(raw) {
  if (typeof raw !== 'string') return null;
  try {
    const url = new URL(raw);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

function clearChildren(element) {
  element.replaceChildren();
}

function showToast(message, tone = 'info') {
  if (toastHideTimer) clearTimeout(toastHideTimer);
  els.toast.textContent = message;
  els.toast.dataset.tone = tone;
  els.toast.hidden = false;
  requestAnimationFrame(() => els.toast.classList.add('is-visible'));
  toastHideTimer = setTimeout(() => {
    els.toast.classList.remove('is-visible');
    toastHideTimer = setTimeout(() => {
      els.toast.hidden = true;
    }, 220);
  }, 2600);
}

function resetHeader() {
  els.connection.classList.remove('is-offline');
  els.connectionLabel.textContent = '仅本机可控制';
}

function setConnection(online) {
  els.connection.classList.toggle('is-offline', !online);
  els.connectionLabel.textContent = online ? '已连接 · 仅本机可控制' : '控制台连接中断，正在重试…';
}

function clearFormError() {
  els.formError.hidden = true;
  els.formErrorText.textContent = '';
}

function showFormError(message, focusElement) {
  els.formErrorText.textContent = message;
  els.formError.hidden = false;
  if (focusElement) focusElement.focus();
}

function readErrorPayload(data, fallback) {
  return typeof data?.error?.message === 'string' && data.error.message ? data.error.message : fallback;
}

async function responseJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function collectPayload() {
  const provider = getProvider();
  const target = els.target.value.trim();
  if (!target) {
    throw Object.assign(new Error('请先填写本地服务地址，例如 3000 或 http://localhost:3000。'), { focus: els.target });
  }
  const payload = { provider, target };
  if (provider === 'quick') {
    const emails = els.allowedEmails.value.trim();
    if (emails) payload.allowedEmails = emails;
  } else if (provider === 'named') {
    const tunnelToken = els.token.value.trim();
    if (!tunnelToken) {
      throw Object.assign(new Error('请粘贴 Cloudflare 的 Tunnel Token。'), { focus: els.token });
    }
    const publicUrl = els.publicHost.value.trim();
    if (!publicUrl) {
      throw Object.assign(new Error('请填写你在 Cloudflare 绑定的公开主机名，例如 app.example.com。'), { focus: els.publicHost });
    }
    payload.tunnelToken = tunnelToken;
    payload.publicUrl = publicUrl;
  } else if (provider === 'cpolar') {
    const cpolarToken = els.cpolarToken.value.trim();
    if (!cpolarToken) {
      throw Object.assign(new Error('请粘贴 cpolar 后台「验证」页的 Authtoken；还没有账号可以先点上方链接免费注册。'), { focus: els.cpolarToken });
    }
    payload.tunnelToken = cpolarToken;
  } else if (provider === 'natapp') {
    const natappToken = els.natappToken.value.trim();
    if (!natappToken) {
      throw Object.assign(new Error('请粘贴 NATAPP「我的隧道」列表中的 Authtoken；还没有账号可以先点上方链接注册并登录。'), { focus: els.natappToken });
    }
    payload.tunnelToken = natappToken;
  }
  return payload;
}

function syncProviderPanels() {
  const provider = getProvider();
  for (const option of document.querySelectorAll('.route-option')) {
    option.classList.toggle('is-selected', Boolean(option.querySelector('input')?.checked));
  }
  for (const panel of document.querySelectorAll('.provider-panel')) {
    panel.hidden = panel.dataset.provider !== provider;
  }
}

function setTokenVisibility(visible) {
  els.token.type = visible ? 'text' : 'password';
  els.toggleToken.textContent = visible ? '隐藏' : '显示';
  els.toggleToken.setAttribute('aria-pressed', String(visible));
  els.toggleToken.setAttribute('aria-label', visible ? '隐藏 Tunnel Token' : '显示 Tunnel Token');
}

function setCpolarTokenVisibility(visible) {
  els.cpolarToken.type = visible ? 'text' : 'password';
  els.toggleCpolarToken.textContent = visible ? '隐藏' : '显示';
  els.toggleCpolarToken.setAttribute('aria-pressed', String(visible));
  els.toggleCpolarToken.setAttribute('aria-label', visible ? '隐藏 cpolar Authtoken' : '显示 cpolar Authtoken');
}

function setNatappTokenVisibility(visible) {
  els.natappToken.type = visible ? 'text' : 'password';
  els.toggleNatappToken.textContent = visible ? '隐藏' : '显示';
  els.toggleNatappToken.setAttribute('aria-pressed', String(visible));
  els.toggleNatappToken.setAttribute('aria-label', visible ? '隐藏 NATAPP Authtoken' : '显示 NATAPP Authtoken');
}

function loadPreferences() {
  try {
    const saved = JSON.parse(localStorage.getItem(PREFERENCES_KEY) ?? 'null');
    if (!saved || typeof saved !== 'object') return;
    if (typeof saved.target === 'string' && saved.target.length <= 2048) els.target.value = saved.target;
    if (Object.hasOwn(PROVIDERS, saved.provider)) {
      const radio = document.querySelector(`input[name="provider"][value="${saved.provider}"]`);
      if (radio) radio.checked = true;
    }
  } catch {
    // Preferences are optional; the console still works without storage access.
  }
}

function savePreferences(provider, target) {
  try {
    localStorage.setItem(PREFERENCES_KEY, JSON.stringify({ provider, target }));
  } catch {
    // Do not let blocked browser storage interrupt opening a tunnel.
  }
}

function updateStartButton() {
  els.startButton.disabled = startPending;
  els.startButton.classList.toggle('is-busy', startPending);
  els.startButton.setAttribute('aria-busy', String(startPending));
  els.startButtonLabel.textContent = startPending ? '正在准备…' : '推开这扇窗';
}

function applyVisual(status) {
  const visual = VISUALS[status] ?? VISUALS.idle;
  els.visualCard.dataset.status = status;
  els.visualBadge.textContent = visual.badge;
  els.visualTitle.textContent = visual.title;
  els.visualCaption.textContent = visual.caption;
}

function resetCopyButton() {
  if (copyResetTimer) clearTimeout(copyResetTimer);
  copyResetTimer = null;
  els.copyButton.classList.remove('is-copied');
  els.copyButtonLabel.textContent = '复制地址';
}

function classifyLogLine(rawLine) {
  const line = String(rawLine);
  if (/(未建立连接|失败|超时|无法|意外退出|连接中断|ERR\b)/i.test(line)) return 'is-error';
  if (line.includes('公网入口已就绪')) return 'is-success';
  if (/(自动重连|重新建立|正在停止|正在准备|正在检查|WARN\b|警告)/i.test(line)) return 'is-warn';
  return '';
}

function updateLogs(logs) {
  const lines = Array.isArray(logs) ? logs.map((line) => String(line)) : [];
  const signature = lines.join('\u001f');
  if (signature === lastLogSignature) return;
  lastLogSignature = signature;

  const nearBottom = els.logs.scrollHeight - els.logs.scrollTop - els.logs.clientHeight < 42;
  const fragment = document.createDocumentFragment();
  if (!lines.length) {
    const empty = document.createElement('p');
    empty.className = 'log-empty';
    empty.textContent = '客户端启动后，日志会出现在这里。';
    fragment.append(empty);
  } else {
    for (const line of lines) {
      const row = document.createElement('div');
      const tone = classifyLogLine(line);
      row.className = tone ? `log-line ${tone}` : 'log-line';
      row.textContent = line.slice(0, 500);
      fragment.append(row);
    }
  }
  els.logs.replaceChildren(fragment);
  if (nearBottom) els.logs.scrollTop = els.logs.scrollHeight;
}

function updateRun(state, status) {
  const copy = RUN_COPY[status] ?? RUN_COPY.starting;
  const providerLabel = PROVIDERS[state.provider]?.label ?? state.provider ?? '—';
  els.run.dataset.status = status;
  els.runBadge.textContent = copy.badge;
  els.runProvider.textContent = providerLabel;
  els.runTitle.textContent = copy.title;
  els.runDescription.textContent = status === 'reconnecting'
    ? `${state.error?.message || '客户端意外退出，正在进行自动重连…'} ${copy.description}`
    : copy.description;

  const publicUrl = status === 'online' ? safeHttpUrl(state.publicUrl) : null;
  els.publicBlock.hidden = !publicUrl;
  if (publicUrl) {
    if (publicUrl !== activePublicUrl) resetCopyButton();
    activePublicUrl = publicUrl;
    els.publicUrl.href = publicUrl;
    els.publicUrl.textContent = publicUrl;
    els.openLink.href = publicUrl;
    els.openLink.hidden = false;
  } else {
    activePublicUrl = null;
  }

  els.progressBlock.hidden = !['starting', 'reconnecting', 'stopping'].includes(status);

  const isError = status === 'error';
  els.failureBlock.hidden = !isError;
  if (isError) {
    els.failureMessage.textContent = state.error?.message || '这次没有建立连接。请稍后重试，或查看启动终端的日志。';
  }
  els.runActions.hidden = !isError;
  if (isError) {
    // Submitted tokens are deliberately cleared, so retrying needs the form again.
    els.retryButton.hidden = ['named', 'cpolar', 'natapp'].includes(state.provider) || !state.provider;
    els.retryButton.disabled = startPending;
  }
  els.stopRow.hidden = isError;
  const stopBusy = stopPending || status === 'stopping';
  els.stopButton.disabled = stopBusy;
  els.stopButtonLabel.textContent = stopBusy ? '正在收回这扇窗…' : '收回这扇窗';

  els.runProviderMeta.textContent = providerLabel;
  els.runTargetMeta.textContent = state.target || '—';
  const restarts = Number(state.restarts) || 0;
  els.runRestartsWrap.hidden = restarts === 0;
  els.runRestarts.textContent = `${restarts} 次`;
}

function render(state) {
  if (!state) return;
  const status = state.status ?? 'idle';
  if (status !== 'error') returnedToForm = false;
  const editing = status === 'idle' || (status === 'error' && returnedToForm);
  const visualStatus = editing ? 'idle' : status;
  applyVisual(visualStatus);

  els.setup.hidden = !editing;
  els.run.hidden = editing;
  els.logsCard.hidden = editing;
  document.title = editing
    ? (status === 'error' ? '等待修改 · 开窗 Local2Open' : '开窗 Local2Open')
    : `${RUN_COPY[status]?.badge ?? '开窗'} · Local2Open`;

  if (editing) {
    activePublicUrl = null;
    if (status === 'idle') resetCopyButton();
    return;
  }
  updateRun(state, status);
  updateLogs(state.logs);
}

function showGate(title, message) {
  authenticated = false;
  currentState = null;
  if (pollTimer) clearTimeout(pollTimer);
  pollTimer = null;
  stateRequestSeq += 1;
  startPending = false;
  stopPending = false;
  returnedToForm = false;
  els.booting.hidden = true;
  els.app.hidden = true;
  els.gate.hidden = false;
  els.gateTitle.textContent = title;
  els.gateMessage.textContent = message;
  resetHeader();
  updateStartButton();
  clearFormError();
}

function handleSessionLost(message) {
  showGate('会话已结束。', message || '请从启动终端重新打开带一次性密钥的完整地址。');
}

async function refreshState() {
  if (!authenticated) return null;
  const seq = ++stateRequestSeq;
  try {
    const response = await fetch('/api/state', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });
    if (seq !== stateRequestSeq) return currentState;
    if (response.status === 401) {
      const data = await responseJson(response);
      handleSessionLost(readErrorPayload(data, '请从启动终端重新打开带一次性密钥的完整地址。'));
      return null;
    }
    if (!response.ok) throw new Error(`state request failed: ${response.status}`);
    const state = await responseJson(response);
    if (!state || typeof state.status !== 'string') throw new Error('state response was malformed');
    if (seq !== stateRequestSeq) return currentState;
    currentState = state;
    setConnection(true);
    render(state);
    return state;
  } catch {
    if (seq === stateRequestSeq && authenticated) setConnection(false);
    return null;
  }
}

function startPolling() {
  if (pollTimer) clearTimeout(pollTimer);
  const tick = async () => {
    if (!authenticated) return;
    await refreshState();
    if (authenticated) pollTimer = setTimeout(tick, document.hidden ? 4000 : 1200);
  };
  pollTimer = setTimeout(tick, 900);
}

function revealFormWithError(message, focusElement) {
  showFormError(message, focusElement);
  if (currentState?.status === 'error') {
    returnedToForm = true;
    render(currentState);
    if (focusElement) focusElement.focus();
  }
}

async function beginTunnel() {
  if (startPending || !authenticated) return;
  clearFormError();
  let payload;
  try {
    payload = collectPayload();
  } catch (error) {
    showFormError(error.message, error.focus);
    return;
  }

  startPending = true;
  updateStartButton();
  if (currentState?.status === 'error') {
    els.retryButton.disabled = true;
  }
  try {
    const response = await fetch('/api/tunnel/start', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'X-Local2Open': '1',
      },
      body: JSON.stringify(payload),
    });
    const data = await responseJson(response);
    if (response.status === 401) {
      handleSessionLost(readErrorPayload(data, '请从启动终端重新打开带一次性密钥的完整地址。'));
      return;
    }
    if (!response.ok) {
      revealFormWithError(readErrorPayload(data, '这次没能开始隧道，请稍后再试。'));
      if (response.status === 409) await refreshState();
      return;
    }

    returnedToForm = false;
    savePreferences(payload.provider, payload.target);
    if (payload.provider === 'named') {
      els.token.value = '';
      setTokenVisibility(false);
    } else if (payload.provider === 'cpolar') {
      els.cpolarToken.value = '';
      setCpolarTokenVisibility(false);
    } else if (payload.provider === 'natapp') {
      els.natappToken.value = '';
      setNatappTokenVisibility(false);
    }
    await refreshState();
  } catch {
    revealFormWithError('没有连上本机控制台。请确认启动终端仍在运行，然后再试一次。');
  } finally {
    startPending = false;
    updateStartButton();
    if (currentState && !els.run.hidden) {
      els.retryButton.disabled = false;
      updateRun(currentState, currentState.status);
    }
  }
}

async function beginStop() {
  if (stopPending || !authenticated) return;
  stopPending = true;
  if (currentState) updateRun(currentState, currentState.status);
  try {
    const response = await fetch('/api/tunnel/stop', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
        'X-Local2Open': '1',
      },
    });
    const data = await responseJson(response);
    if (response.status === 401) {
      handleSessionLost(readErrorPayload(data, '请从启动终端重新打开带一次性密钥的完整地址。'));
      return;
    }
    if (!response.ok) {
      showToast(readErrorPayload(data, '停止请求没有成功，请重试。'), 'error');
    }
    await refreshState();
  } catch {
    showToast('停止请求没有送达控制台。请检查启动终端，然后再试一次。', 'error');
  } finally {
    stopPending = false;
    if (currentState && authenticated) updateRun(currentState, currentState.status);
  }
}

async function writeToClipboard(text) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to the selection-based method for browsers that deny the async API.
    }
  }
  try {
    const helper = document.createElement('textarea');
    helper.className = 'clipboard-helper';
    helper.value = text;
    helper.setAttribute('readonly', '');
    document.body.append(helper);
    helper.select();
    helper.setSelectionRange(0, text.length);
    const copied = document.execCommand('copy');
    helper.remove();
    return copied;
  } catch {
    return false;
  }
}

async function copyPublicAddress() {
  if (!activePublicUrl) return;
  const copied = await writeToClipboard(activePublicUrl);
  if (!copied) {
    showToast('浏览器没有允许自动复制。请直接点击地址手动复制。', 'error');
    return;
  }
  if (copyResetTimer) clearTimeout(copyResetTimer);
  els.copyButton.classList.add('is-copied');
  els.copyButtonLabel.textContent = '已复制，去分享吧';
  showToast('公网地址已复制到剪贴板。', 'success');
  copyResetTimer = setTimeout(() => {
    els.copyButton.classList.remove('is-copied');
    els.copyButtonLabel.textContent = '复制地址';
    copyResetTimer = null;
  }, 2400);
}

function backToForm() {
  if (currentState?.status !== 'error') return;
  returnedToForm = true;
  clearFormError();
  render(currentState);
  els.setup.scrollIntoView({ block: 'nearest' });
  els.target.focus({ preventScroll: true });
}

function takeBootstrapToken() {
  if (!window.location.hash) return null;
  let token = null;
  try {
    token = new URLSearchParams(window.location.hash.slice(1)).get('t');
  } catch {
    token = null;
  }
  // The capability is kept only in this local variable, never in UI text or storage.
  window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
  return token;
}

async function boot() {
  authenticated = false;
  currentState = null;
  if (pollTimer) clearTimeout(pollTimer);
  pollTimer = null;
  stateRequestSeq += 1;
  startPending = false;
  stopPending = false;
  returnedToForm = false;
  activePublicUrl = null;
  lastLogSignature = null;
  els.app.hidden = true;
  els.gate.hidden = true;
  els.booting.hidden = false;
  els.connection.classList.remove('is-offline');
  els.connectionLabel.textContent = '正在确认本机连接…';
  updateStartButton();

  const token = takeBootstrapToken();
  let exchanged = false;
  if (token !== null) {
    if (!/^[A-Za-z0-9_-]{20,512}$/.test(token)) {
      showGate('这把钥匙看起来不完整。', '请回到启动终端，重新复制整行带 #t=… 的控制台地址，再在浏览器中打开。');
      return;
    }
    try {
      const response = await fetch('/api/session', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'X-Local2Open': '1',
        },
        body: JSON.stringify({ token }),
      });
      const data = await responseJson(response);
      if (!response.ok) {
        showGate(
          response.status === 429 ? '先歇一小会儿。' : '这把钥匙没有生效。',
          readErrorPayload(data, '请回到启动终端，重新打开带一次性密钥的完整地址。'),
        );
        return;
      }
      exchanged = true;
    } catch {
      showGate('暂时连不上本机控制台。', '请确认启动终端仍在运行，并且这个页面来自它打印的地址，然后再试一次。');
      return;
    }
  }

  try {
    const response = await fetch('/api/state', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });
    const data = await responseJson(response);
    if (response.status === 401) {
      showGate(
        exchanged ? '会话没能建立。' : '这扇窗，只为你打开。',
        exchanged
          ? '请从启动终端重新打开带一次性密钥的完整地址。'
          : (readErrorPayload(data, DEFAULT_GATE_MESSAGE)),
      );
      return;
    }
    if (!response.ok || !data || typeof data.status !== 'string') throw new Error('initial state unavailable');
    authenticated = true;
    currentState = data;
    els.booting.hidden = true;
    els.gate.hidden = true;
    els.app.hidden = false;
    setConnection(true);
    render(data);
    startPolling();
  } catch {
    showGate('暂时连不上本机控制台。', '请确认启动终端仍在运行，并且这个页面来自它打印的地址，然后再试一次。');
  }
}

els.form.addEventListener('submit', (event) => {
  event.preventDefault();
  void beginTunnel();
});
els.form.addEventListener('input', clearFormError);
for (const radio of document.querySelectorAll('input[name="provider"]')) {
  radio.addEventListener('change', () => {
    clearFormError();
    syncProviderPanels();
  });
}
els.toggleToken.addEventListener('click', () => {
  setTokenVisibility(els.token.type === 'password');
});
els.toggleCpolarToken.addEventListener('click', () => {
  setCpolarTokenVisibility(els.cpolarToken.type === 'password');
});
els.toggleNatappToken.addEventListener('click', () => {
  setNatappTokenVisibility(els.natappToken.type === 'password');
});
els.copyButton.addEventListener('click', () => {
  void copyPublicAddress();
});
els.stopButton.addEventListener('click', () => {
  void beginStop();
});
els.retryButton.addEventListener('click', () => {
  if (startPending) return;
  if (currentState?.status === 'error') {
    returnedToForm = true;
    render(currentState);
  }
  void beginTunnel();
});
els.backButton.addEventListener('click', backToForm);
els.gateRetry.addEventListener('click', () => {
  void boot();
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && authenticated) void refreshState();
});

loadPreferences();
syncProviderPanels();
boot();
