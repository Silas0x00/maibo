  // ---------- 设置 · 通知（外部渠道，0.3.0） ----------

  function notifyChannelLabel(ch) {
    var labels = (state.notify && state.notify.labels && state.notify.labels.channels) || null;
    if (labels && labels[ch]) return labels[ch];
    if (ch === 'feishu') return '飞书机器人';
    if (ch === 'email') return '邮件';
    if (ch === 'webhook') return '通用 Webhook';
    return ch || '';
  }

  function notifyBaseDraft() {
    var n = state.notify || {};
    var ch = n.channels || {};
    var fe = ch.feishu || {};
    var em = ch.email || {};
    var wh = ch.webhook || {};
    return {
      min_severity: n.min_severity || 'severe',
      recovered: n.recovered !== false,
      channels: {
        feishu: { enabled: !!fe.enabled },
        email: {
          enabled: !!em.enabled,
          host: em.host || '',
          port: em.port || 465,
          security: em.security === 'starttls' ? 'starttls' : 'ssl',
          sender: em.sender || '',
          recipients: em.recipients || ''
        },
        webhook: { enabled: !!wh.enabled }
      },
      secrets: {
        feishu: { webhook_url: '', secret: '' },
        email: { username: '', password: '' },
        webhook: { url: '', secret: '' }
      }
    };
  }

  function notifyDraft() {
    if (!state.notifyDraft) state.notifyDraft = notifyBaseDraft();
    return state.notifyDraft;
  }

  // 常用邮箱 SMTP 预设：只负责填入服务器 / 端口 / 加密方式，账号与密码仍需用户填写
  var EMAIL_PRESETS = {
    qq: { label: 'QQ 邮箱', host: 'smtp.qq.com', port: 465, security: 'ssl' },
    '163': { label: '网易 163 邮箱', host: 'smtp.163.com', port: 465, security: 'ssl' },
    '126': { label: '网易 126 邮箱', host: 'smtp.126.com', port: 465, security: 'ssl' },
    gmail: { label: 'Gmail', host: 'smtp.gmail.com', port: 587, security: 'starttls' },
    icloud: { label: 'iCloud 邮箱', host: 'smtp.mail.me.com', port: 587, security: 'starttls' },
    outlook: { label: 'Outlook / Microsoft 365', host: 'smtp.office365.com', port: 587, security: 'starttls' },
    exmail: { label: '腾讯企业邮箱', host: 'smtp.exmail.qq.com', port: 465, security: 'ssl' },
    aliyun: { label: '阿里企业邮箱', host: 'smtp.qiye.aliyun.com', port: 465, security: 'ssl' }
  };
  var EMAIL_PRESET_ORDER = ['custom', 'qq', '163', '126', 'gmail', 'icloud', 'outlook', 'exmail', 'aliyun'];

  function emailPresetKey(host) {
    var h = String(host || '').trim().toLowerCase();
    if (!h) return 'custom';
    for (var k in EMAIL_PRESETS) {
      if (Object.prototype.hasOwnProperty.call(EMAIL_PRESETS, k) && EMAIL_PRESETS[k].host === h) return k;
    }
    return 'custom';
  }

  function notifySecurityPopHtml() {
    var d = notifyDraft();
    var cur = d.channels.email.security === 'starttls' ? 'starttls' : 'ssl';
    return '<div class="pick-list dd-list">' + [['ssl', 'SSL/TLS'], ['starttls', 'STARTTLS']].map(function (o) {
      var on = cur === o[0];
      return '<button type="button" class="dd-opt' + (on ? ' on' : '') + '" role="option" aria-selected="' +
        (on ? 'true' : 'false') + '" data-pick-val="' + o[0] + '">' +
        '<span class="dd-opt-main"><b>' + o[1] + '</b></span>' +
        '<span class="dd-check" aria-hidden="true"><svg class="ic" aria-hidden="true"><use href="#i-check"/></svg></span>' +
        '</button>';
    }).join('') + '</div>';
  }

  function notifyPresetPopHtml() {
    var d = notifyDraft();
    var cur = emailPresetKey(d.channels.email.host);
    return '<div class="pick-list dd-list">' + EMAIL_PRESET_ORDER.map(function (k) {
      var label = k === 'custom' ? '其他邮箱（手动填写）' : EMAIL_PRESETS[k].label;
      var on = cur === k;
      return '<button type="button" class="dd-opt' + (on ? ' on' : '') + '" role="option" aria-selected="' +
        (on ? 'true' : 'false') + '" data-pick-val="' + esc(k) + '">' +
        '<span class="dd-opt-main"><b>' + esc(label) + '</b></span>' +
        '<span class="dd-check" aria-hidden="true"><svg class="ic" aria-hidden="true"><use href="#i-check"/></svg></span>' +
        '</button>';
    }).join('') + '</div>';
  }

  function applyEmailPreset(key) {
    applyFormToDraft();
    var d = notifyDraft();
    if (!d.channels.email) d.channels.email = {};
    if (key === 'custom') {
      // 其他邮箱：原本就是手动填写的服务器时不覆盖；从预设切过来时清空服务器回到手动填写
      if (emailPresetKey(d.channels.email.host) === 'custom') return;
      d.channels.email.host = '';
      d.channels.email.port = 465;
      d.channels.email.security = 'ssl';
    } else if (EMAIL_PRESETS[key]) {
      d.channels.email.host = EMAIL_PRESETS[key].host;
      d.channels.email.port = EMAIL_PRESETS[key].port;
      d.channels.email.security = EMAIL_PRESETS[key].security;
    } else {
      return;
    }
    markNotifyDirty();
    renderNotify(true);
    saveNotify();
  }

  function applyFormToDraft() {
    var d = notifyDraft();
    var host = byId('notifyBody');
    if (!host) return d;
    var sev = $('#notifySev .rseg-btn.on', host);
    if (sev && sev.dataset.notifySev) d.min_severity = sev.dataset.notifySev;
    var rec = $('[data-notify-recovered]', host);
    if (rec) d.recovered = rec.classList.contains('on');
    $$('[data-notify-enabled]', host).forEach(function (sw) {
      var k = sw.dataset.notifyEnabled;
      if (d.channels[k]) d.channels[k].enabled = sw.classList.contains('on');
    });
    $$('[data-notify-input]', host).forEach(function (el) {
      var path = el.dataset.notifyInput || '';
      var parts = path.split('.');
      if (parts.length !== 3) return;
      var grp = parts[0], ch = parts[1], fld = parts[2];
      if (grp === 'channels' && d.channels[ch]) {
        if (fld === 'port') d.channels[ch].port = Number(el.value) || 0;
        else d.channels[ch][fld] = el.value;
      } else if (grp === 'secrets' && d.secrets[ch]) {
        d.secrets[ch][fld] = el.value;
      }
    });
    return d;
  }

  function setNotifyState(text, isErr) {
    var el = byId('notifyState');
    if (!el) return;
    if (notifyStateTimer) { clearTimeout(notifyStateTimer); notifyStateTimer = 0; }
    el.textContent = text || '';
    el.classList.toggle('is-err', !!isErr);
    el.hidden = !text;
    if (text && !isErr && text !== '正在保存…') {
      notifyStateTimer = setTimeout(function () {
        notifyStateTimer = 0;
        if (el.textContent === text) { el.textContent = ''; el.hidden = true; }
      }, 2400);
    }
  }

  function markNotifyDirty() {
    state.notifyDirty = true;
    notifySaveRev++;
    setNotifyState('', false);
  }

  function notifyFlushWaiters(ok, err) {
    var waiters = notifySaveWaiters;
    notifySaveWaiters = [];
    waiters.forEach(function (w) {
      if (ok) w.resolve();
      else w.reject(err || new Error('保存失败'));
    });
  }

  function ensureNotifySaved() {
    if (state.admin === false) return Promise.resolve();
    if (!state.notifyDirty && !notifySaveBusy && !notifySaveQueued) return Promise.resolve();
    return new Promise(function (resolve, reject) {
      notifySaveWaiters.push({ resolve: resolve, reject: reject });
      applyFormToDraft();
      if (!notifySaveBusy) saveNotify();
      else notifySaveQueued = true;
    });
  }

  function loadNotify(force) {
    if (!force && state.notify && !state.notifyError && (Date.now() - state.notifyAt) < 15000) {
      renderNotify();
      return;
    }
    if (state.notifyLoading) return;
    state.notifyLoading = true;
    state.notifyError = '';
    if (!state.notify) renderNotify();
    api('api/notify').then(function (res) {
      state.notifyLoading = false;
      state.notify = res;
      state.notifyAt = Date.now();
      state.notifyError = '';
      if (res && res.admin === false) state.admin = false;
      if (!state.notifyDirty) state.notifyDraft = null;
      renderNotify();
      if (res && res.admin) loadNotifyLog(force);
    }).catch(function (err) {
      state.notifyLoading = false;
      state.notifyError = (err && err.message) || '请求失败';
      renderNotify();
    });
  }

  var NOTIFY_LOG_PAGE = 20;

  function loadNotifyLog(force) {
    if (state.notifyLogLoading) return;
    var prev = state.notifyLog;
    var curChannel = state.notifyLogChannel || 'all';
    var curResult = state.notifyLogResult || 'all';
    var page = Math.max(1, Number(state.notifyLogPage) || 1);
    var offset = (page - 1) * NOTIFY_LOG_PAGE;
    var prevCh = (prev && prev.channel) ? prev.channel : 'all';
    var prevRes = (prev && prev.result) ? prev.result : 'all';
    if (!force && prev && (Date.now() - state.notifyLogAt) < 10000
        && prevCh === curChannel && prevRes === curResult
        && Number(prev.offset || 0) === offset) {
      renderNotifyLog();
      return;
    }
    var chParam = curChannel !== 'all' ? '&channel=' + encodeURIComponent(curChannel) : '';
    var resParam = curResult !== 'all' ? '&result=' + encodeURIComponent(curResult) : '';
    state.notifyLogLoading = true;
    state.notifyLogError = '';
    renderNotifyLog();
    api('api/notify/log?limit=' + NOTIFY_LOG_PAGE + '&offset=' + offset + chParam + resParam).then(function (res) {
      state.notifyLogLoading = false;
      if (res && !((res.items || []).length) && Number(res.total || 0) > 0 && offset > 0) {
        // 当前页超出范围（记录被清理或筛选变化）：回到最后一页
        state.notifyLogPage = Math.max(1, Math.ceil(Number(res.total || 0) / NOTIFY_LOG_PAGE));
        loadNotifyLog(true);
        return;
      }
      state.notifyLog = res;
      state.notifyLogAt = Date.now();
      state.notifyLogError = '';
      renderNotifyLog();
    }).catch(function (err) {
      state.notifyLogLoading = false;
      state.notifyLogError = (err && err.message) || '请求失败';
      renderNotifyLog();
    });
  }

  function notifyLogSummaryText(lg) {
    var bits = [];
    if (!lg) {
      bits.push(state.notifyLogError ? '读取失败' : '正在读取…');
    } else {
      var allTotal = lg.all_total != null ? Number(lg.all_total) : Number(lg.total || 0);
      bits.push('共 ' + allTotal + ' 条');
      var latest = lg.latest;
      if (latest && latest.ts != null) {
        bits.push('最新：' + (latest.ok ? '已发送' : '发送失败') + '（' +
          (latest.channel_label || notifyChannelLabel(latest.channel)) + '，' + fmtDateTime(latest.ts) + '）');
      }
    }
    var pending = Number((state.notify && state.notify.pending_jobs) || 0);
    if (pending > 0) bits.push('待发送 ' + pending + ' 条');
    return bits.join(' · ');
  }

  function notifyLogFiltersHtml() {
    var defs = [
      ['data-notify-log-channel', state.notifyLogChannel || 'all', '按渠道筛选', [
        ['all', '全部渠道'], ['feishu', '飞书'], ['email', '邮件'], ['webhook', 'Webhook']]],
      ['data-notify-log-result', state.notifyLogResult || 'all', '按结果筛选', [
        ['all', '全部结果'], ['ok', '已发送'], ['fail', '发送失败']]]
    ];
    return defs.map(function (def) {
      var attr = def[0], cur = def[1];
      return '<div class="nlog-filter-row" role="group" aria-label="' + def[2] + '">' +
        def[3].map(function (opt) {
          var on = cur === opt[0];
          return '<button type="button" class="nlog-chip' + (on ? ' on' : '') + '" ' + attr + '="' + opt[0] +
            '" aria-pressed="' + (on ? 'true' : 'false') + '">' + esc(opt[1]) + '</button>';
        }).join('') + '</div>';
    }).join('');
  }

  function renderNotifyLog() {
    var host = byId('notifyLog');
    if (!host) return;
    var html = '';
    var lg = state.notifyLog;
    var sumEl = byId('notifyLogSummary');
    if (sumEl) {
      var sumTxt = notifyLogSummaryText(lg);
      if (sumEl.textContent !== sumTxt) sumEl.textContent = sumTxt;
    }
    var filtersEl = byId('notifyLogFilters');
    if (filtersEl) {
      var fh = notifyLogFiltersHtml();
      if (filtersEl._html !== fh) {
        filtersEl._html = fh;
        replaceHTML(filtersEl, fh);
      }
    }
    var filtered = (state.notifyLogChannel && state.notifyLogChannel !== 'all') ||
      (state.notifyLogResult && state.notifyLogResult !== 'all');
    var rangeEl = byId('notifyLogRange');
    if (rangeEl) {
      if (lg) {
        var totalNow = Number(lg.total || 0);
        var itemsNow = lg.items || [];
        var start = itemsNow.length ? (Number(lg.offset || 0) + 1) : 0;
        var end = Number(lg.offset || 0) + itemsNow.length;
        rangeEl.textContent = totalNow > 0
          ? ('第 ' + start + '–' + end + ' 条，共 ' + totalNow + ' 条' + (filtered ? '（已筛选）' : ''))
          : (filtered ? '没有符合条件的记录' : '');
      } else {
        rangeEl.textContent = '';
      }
    }
    if (!lg) {
      if (state.notifyLogError) {
        html = '<div class="data-err"><span>读取发送记录失败：' + esc(state.notifyLogError) + '</span>' +
          '<button type="button" class="sbtn" data-notify-log-refresh="1">重试</button></div>';
      } else {
        html = '<div class="gh-empty">正在读取发送记录…</div>';
      }
    } else {
      if (state.notifyLogError) {
        html += '<div class="data-err"><span>更新失败：' + esc(state.notifyLogError) + '，显示的是上一次结果</span>' +
          '<button type="button" class="sbtn" data-notify-log-refresh="1">重试</button></div>';
      }
      var items = lg.items || [];
      if (!items.length) {
        html += '<div class="gh-empty">' + (filtered
          ? '没有符合筛选条件的发送记录 <button type="button" class="link" data-notify-log-clear-filter="1">清除筛选</button>'
          : '暂无发送记录') + '</div>';
      } else {
        items.forEach(function (it) {
          var chLabel = it.channel_label || notifyChannelLabel(it.channel);
          var actLabel = it.action_label || it.action || '';
          var isTest = it.kind === 'test';
          var head = chLabel + ' · ' + actLabel + (isTest ? '' : (it.title ? ' · ' + it.title : ''));
          var subBits = [];
          if (isTest) {
            if (it.title) subBits.push(it.title);
          } else {
            subBits.push(it.kind_label || '告警');
          }
          if (it.subject) subBits.push(it.subject);
          if (it.error) subBits.push(it.error);
          var sub = subBits.join(' · ');
          var inner = '<span class="' + (it.ok ? 'nlog-ok' : 'nlog-fail') + '">' + (it.ok ? '已发送' : '发送失败') + '</span>' +
            '<span class="nlog-main"><b>' + esc(head) + '</b>' + (sub ? '<span>' + esc(sub) + '</span>' : '') + '</span>' +
            '<span class="nlog-time">' + esc(fmtDateTime(it.ts)) + '</span>';
          if (it.event_id != null && it.event_id !== '') {
            html += '<button type="button" class="nlog-row is-link" data-notify-log-event="' + esc(it.event_id) +
              '" title="查看对应告警详情">' + inner + '</button>';
          } else {
            html += '<div class="nlog-row">' + inner + '</div>';
          }
        });
        var total = lg.total != null ? Number(lg.total) : items.length;
        var page = Math.max(1, Number(state.notifyLogPage) || 1);
        var pages = Math.max(1, Math.ceil(total / NOTIFY_LOG_PAGE));
        if (total > 0) {
          html += '<div class="nlog-pager">' +
            '<button type="button" class="sbtn" data-notify-log-page="prev"' + (page <= 1 || state.notifyLogLoading ? ' disabled' : '') + '>上一页</button>' +
            '<span class="nlog-pageinfo">第 ' + page + ' / ' + pages + ' 页</span>' +
            '<button type="button" class="sbtn" data-notify-log-page="next"' + (page >= pages || state.notifyLogLoading ? ' disabled' : '') + '>下一页</button>' +
            '</div>';
        }
      }
    }
    if (host._html !== html) {
      host._html = html;
      replaceHTML(host, html);
    }
  }

  function renderNotify(force) {
    var host = byId('notifyBody');
    if (!host) return;
    // 正在编辑时绝不整块重建表单，避免 2 秒轮询吞掉输入与焦点
    if (!force && state.notifyDirty && host._built) {
      renderNotifyLog();
      return;
    }
    var prevLogDetails = $('#notifyLogDetails', host);
    if (prevLogDetails) state.notifyLogOpen = !!prevLogDetails.open;
    var html = '';
    if (!state.notify) {
      if (state.notifyError) {
        html = '<div class="data-err"><span>读取通知设置失败：' + esc(state.notifyError) + '</span>' +
          '<button type="button" class="sbtn" data-notify-retry="1">重试</button></div>';
      } else {
        html = '<div class="gh-empty">正在读取通知设置…</div>';
      }
      if (host._html !== html) { host._html = html; host._built = true; replaceHTML(host, html); }
      return;
    }
    if (!state.notify.admin) {
      html = '<div class="gh-empty">只有管理员可以查看和配置外部通知渠道</div>';
      if (host._html !== html) { host._html = html; host._built = true; replaceHTML(host, html); }
      return;
    }
    var n = state.notify;
    var d = notifyDraft();
    var chans = n.channels || {};
    var fe = chans.feishu || {};
    var em = chans.email || {};
    var wh = chans.webhook || {};
    if (state.notifyError) {
      html += '<div class="data-err"><span>读取通知设置失败：' + esc(state.notifyError) + '</span>' +
        '<button type="button" class="sbtn" data-notify-retry="1">重试</button></div>';
    }
    var sevLabels = { critical: '仅故障', severe: '故障与严重', warning: '全部告警' };
    var sevBtns = ['critical', 'severe', 'warning'].map(function (k) {
      var on = (d.min_severity || 'severe') === k;
      return '<button type="button" class="rseg-btn' + (on ? ' on' : '') + '" role="radio" aria-checked="' +
        (on ? 'true' : 'false') + '" data-notify-sev="' + k + '">' + esc(sevLabels[k]) + '</button>';
    }).join('');
    function sw(attr, on, label) {
      return '<button type="button" class="switch' + (on ? ' on' : '') + '" role="switch" aria-checked="' +
        (on ? 'true' : 'false') + '" aria-label="' + esc(label) + '" ' + attr + '></button>';
    }
    function field(label, inputHtml, wide) {
      return '<label class="nfield' + (wide ? ' nwide' : '') + '"><span>' + esc(label) + '</span>' +
        inputHtml + '</label>';
    }
    function fieldBox(label, inputHtml, wide) {
      return '<div class="nfield' + (wide ? ' nwide' : '') + '"><span>' + esc(label) + '</span>' +
        inputHtml + '</div>';
    }
    function inputBox(type, path, val, ph, extra) {
      return '<span class="rinput"><input type="' + type + '" data-notify-input="' + path + '" value="' +
        esc(val == null ? '' : String(val)) + '" placeholder="' + esc(ph || '') + '" ' +
        (extra || '') + '></span>';
    }
    function pill(configured) {
      return '<span class="pill ' + (configured ? 'ok' : 'no') + '"><i></i>' +
        (configured ? '已配置' : '未配置') + '</span>';
    }
    html += '<div class="nblock">' +
      '<div class="nrow rseg-row">' +
        '<div class="st"><b>推送级别</b><span>达到所选严重程度才推送到外部渠道（默认故障与严重）</span><span>提醒方式为「仅记录」的告警不会推送</span></div>' +
        '<div class="rseg" id="notifySev" role="radiogroup" aria-label="推送级别">' + sevBtns + '</div>' +
      '</div>' +
      '<div class="nrow">' +
        '<div class="st"><b>恢复时通知</b><span>告警恢复时也向已开启的渠道发送一条恢复通知</span></div>' +
        sw('data-notify-recovered="1"', d.recovered !== false, '恢复时通知') +
      '</div>' +
      '</div>';
    // 飞书机器人：一键授权连接为主，群机器人 Webhook 收进折叠区（默认收起）
    var fa = state.feishuAuth || null;
    var feConnected = !!fe.app_set;
    var feAuthActive = !!(fa && (fa.status === 'starting' || fa.status === 'pending'));
    var feAuthFailed = !!(fa && (fa.status === 'denied' || fa.status === 'expired' || fa.status === 'error'));
    var feAuthHtml = '';
    if (fa && fa.status === 'starting') {
      feAuthHtml = '<div class="fauth is-wait" role="status"><div class="fauth-head">' +
        '<span class="fauth-spin" aria-hidden="true"></span><b>正在生成授权链接…</b></div></div>';
    } else if (fa && fa.status === 'pending') {
      var authUrl = fa.verification_uri_complete || '';
      var mins = fa.expires_in ? Math.max(1, Math.ceil(Number(fa.expires_in) / 60)) : 5;
      feAuthHtml = '<div class="fauth is-wait" role="status">' +
        '<div class="fauth-head"><span class="fauth-spin" aria-hidden="true"></span><b>等待在飞书中确认授权…</b></div>' +
        '<div class="fauth-urlbox">' +
          '<input type="text" class="fauth-url" readonly value="' + esc(authUrl) + '" aria-label="飞书授权链接" data-feishu-auth-url="1">' +
          '<button type="button" class="sbtn primary" data-feishu-auth-copy="1">复制链接</button>' +
        '</div>' +
        '<div class="fauth-link">' +
          '<a class="sbtn fauth-open" href="' + esc(authUrl) + '" target="_blank" rel="noopener noreferrer" data-feishu-auth-open="1">打开飞书授权页</a>' +
          '<button type="button" class="sbtn" data-feishu-auth-cancel="1">取消</button>' +
        '</div>' +
        '<span class="fauth-hint ssline"><span>推荐在电脑直接打开；NAS 上不方便打开时，复制上面的链接发到手机或另一台电脑打开</span>' +
        '<span>在飞书里确认后自动完成绑定，无需手动填写 App ID / Secret</span>' +
        '<span>链接约 ' + mins + ' 分钟内有效' + (fa.error ? ' · ' + esc(fa.error) : '') + '</span></span>' +
        '</div>';
    } else if (feAuthFailed) {
      feAuthHtml = '<div class="fauth is-err" role="alert">' +
        '<span>' + esc(fa.error || '飞书授权未完成') + '</span>' +
        '<button type="button" class="sbtn" data-feishu-auth-start="1">重新发起授权</button></div>';
    }
    var feIntro = '';
    if (feConnected) {
      feIntro = '<div class="fauth is-ok"><span class="pill ok"><i></i>已授权</span>' +
        '<span>已通过飞书一键授权连接' + (fe.brand === 'lark' ? '（Lark 国际版）' : '') +
        '，通知会发送到授权账号的飞书私聊</span>' +
        '<button type="button" class="sbtn" data-feishu-auth-start="1"' + (state.feishuBusy ? ' disabled' : '') + '>重新授权</button>' +
        '</div>';
    } else if (!feAuthActive && !feAuthFailed) {
      feIntro = '<div class="fauth-intro">' +
        '<span class="ssline"><span>点击生成飞书授权链接，在飞书确认后自动创建应用机器人并连接</span>' +
        '<span>可复制链接到手机或另一台设备打开，无需填写 App ID / Secret</span></span>' +
        '<button type="button" class="sbtn primary" data-feishu-auth-start="1"' + (state.feishuBusy ? ' disabled' : '') + '>' +
        (state.feishuBusy ? '正在生成链接…' : '一键授权飞书') + '</button></div>';
    }
    var feDocUrl = fe.brand === 'lark'
      ? 'https://open.larksuite.com/document/client-docs/bot-v3/add-custom-bot'
      : 'https://open.feishu.cn/document/client-docs/bot-v3/add-custom-bot?lang=zh-CN';
    var feDocText = fe.brand === 'lark'
      ? '如何创建群机器人？查看 Lark 官方文档'
      : '如何创建群机器人？查看飞书官方文档';
    html += '<div class="ncard' + (d.channels.feishu.enabled ? '' : ' is-off') + '">' +
      '<div class="ncard-head">' +
        '<div class="ncard-title"><b>飞书机器人</b><span>' +
        (feConnected ? '已通过飞书一键授权连接，通知发送到授权账号的飞书私聊'
          : '通过飞书一键授权连接，通知发送到你的飞书私聊') +
        '</span><span>也可以用群机器人 Webhook 发送到群聊</span></div>' +
        pill(!!fe.configured) +
        sw('data-notify-enabled="feishu"', !!d.channels.feishu.enabled, '启用飞书机器人') +
      '</div>' +
      feIntro + feAuthHtml +
      '<p class="ndoc ndoc-adv"><a href="' + feDocUrl + '" target="_blank" rel="noopener noreferrer">' + feDocText + '</a></p>' +
      '<details class="nadv"' + (fe.webhook_url_set ? ' open' : '') + '>' +
        '<summary>群机器人 Webhook（备选）</summary>' +
        '<ol class="nguide">' +
          '<li>在飞书群聊右上角打开「设置 → 群机器人 → 添加机器人」，选择「自定义机器人」并加入群聊</li>' +
          '<li>复制生成的 Webhook 地址；如果开启了签名校验，同时复制签名密钥（用关键词校验时，关键词可填「脉搏」或「Maibo」）</li>' +
          '<li>粘贴到下方并保存，点「发送测试」确认群里收到消息</li>' +
        '</ol>' +
        '<div class="nfields">' +
          field('Webhook 地址', inputBox('url', 'secrets.feishu.webhook_url', d.secrets.feishu.webhook_url,
            (fe.webhook_url_set ? '已保存，留空保持不变' : 'https://open.feishu.cn/open-apis/bot/v2/hook/…'),
            'autocomplete="off" spellcheck="false"'), true) +
          field('签名密钥（可选）', inputBox('password', 'secrets.feishu.secret', d.secrets.feishu.secret,
            (fe.secret_set ? '已保存，留空保持不变' : '未设置签名校验'), 'autocomplete="new-password"'), true) +
        '</div>' +
      '</details>' +
      '<div class="nfoot"><span class="nhint ssline"><span>已一键授权时通过飞书私聊发送到授权账号；清除凭据后改用群机器人 Webhook 发送到群聊</span><span>保存后地址与密钥不再回显</span></span>' +
        '<button type="button" class="sbtn" data-notify-test="feishu"' + (fe.configured ? '' : ' disabled') + '>发送测试</button>' +
        '<button type="button" class="sbtn" data-notify-clear-secret="feishu"' + ((fe.webhook_url_set || fe.secret_set || fe.app_set) ? '' : ' disabled') + '>清除凭据</button>' +
      '</div>' +
      '</div>';
    // 邮件 SMTP：常用邮箱预设 + 手动填写（其他邮箱）
    var sec = d.channels.email.security === 'starttls' ? 'starttls' : 'ssl';
    var secLabel = sec === 'starttls' ? 'STARTTLS' : 'SSL/TLS';
    var secSelect = '<div class="dd" data-notify-dd="security">' +
      '<button type="button" class="dd-trigger" data-notify-dd-trigger="security" aria-haspopup="listbox" aria-expanded="false" aria-label="加密方式">' +
      '<span class="dd-val" data-notify-dd-val="security">' + secLabel + '</span>' +
      '<svg class="ic dd-chev" aria-hidden="true"><use href="#i-chev"/></svg></button></div>';
    var presetKey = emailPresetKey(d.channels.email.host);
    var presetLabel = presetKey === 'custom' ? '其他邮箱（手动填写）' : EMAIL_PRESETS[presetKey].label;
    var presetSelect = '<div class="dd" data-notify-dd="preset">' +
      '<button type="button" class="dd-trigger" data-notify-dd-trigger="preset" aria-haspopup="listbox" aria-expanded="false" aria-label="常用邮箱">' +
      '<span class="dd-val" data-notify-dd-val="preset">' + esc(presetLabel) + '</span>' +
      '<svg class="ic dd-chev" aria-hidden="true"><use href="#i-chev"/></svg></button></div>';
    html += '<div class="ncard' + (d.channels.email.enabled ? '' : ' is-off') + '">' +
      '<div class="ncard-head">' +
        '<div class="ncard-title"><b>邮件</b><span>通过 SMTP 发送到指定收件人；邮件带 HTML 排版与纯文本版本，不加载外部图片</span><span>先选常用邮箱自动填入服务器，或选「其他邮箱」手动填写</span></div>' +
        pill(!!em.configured) +
        sw('data-notify-enabled="email"', !!d.channels.email.enabled, '启用邮件通知') +
      '</div>' +
      '<div class="nfields">' +
        fieldBox('常用邮箱', presetSelect) +
        fieldBox('加密方式', secSelect) +
        field('SMTP 服务器', inputBox('text', 'channels.email.host', d.channels.email.host, '如 smtp.example.com', 'autocomplete="off" spellcheck="false"')) +
        field('端口', inputBox('number', 'channels.email.port', d.channels.email.port, '465', 'min="1" max="65535" inputmode="numeric"')) +
        field('发件人', inputBox('email', 'channels.email.sender', d.channels.email.sender, 'from@example.com', 'autocomplete="off" spellcheck="false"')) +
        field('收件人', inputBox('text', 'channels.email.recipients', d.channels.email.recipients, '多个地址用逗号分隔，最多 10 个', 'autocomplete="off" spellcheck="false"')) +
        field('SMTP 账号（可选）', inputBox('text', 'secrets.email.username', d.secrets.email.username,
          (em.auth_set ? '已保存，留空保持不变' : '不认证可留空'), 'autocomplete="off" spellcheck="false"')) +
        field('SMTP 密码 / 授权码（可选）', inputBox('password', 'secrets.email.password', d.secrets.email.password,
          (em.auth_set ? '已保存，留空保持不变' : '不认证可留空'), 'autocomplete="new-password"')) +
        '<p class="nnote ssline"><span>选择常用邮箱只会填入服务器、端口与加密方式，可按需修改</span><span>QQ / 163 / 126 等通常填写授权码而不是登录密码，Gmail / iCloud 需应用专用密码</span></p>' +
      '</div>' +
      '<div class="nfoot"><span class="nhint ssline"><span>SSL/TLS 通常为 465 端口，STARTTLS 通常为 587</span><span>账号与密码需同时填写或同时留空</span></span>' +
        '<button type="button" class="sbtn" data-notify-test="email"' + (em.configured ? '' : ' disabled') + '>发送测试</button>' +
        '<button type="button" class="sbtn" data-notify-clear-secret="email"' + (em.auth_set ? '' : ' disabled') + '>清除账号密码</button>' +
      '</div>' +
      '</div>';
    // 通用 Webhook
    html += '<div class="ncard' + (d.channels.webhook.enabled ? '' : ' is-off') + '">' +
      '<div class="ncard-head">' +
        '<div class="ncard-title"><b>通用 Webhook</b><span>向指定地址 POST JSON；使用通用 JSON 事件格式，不绑定具体平台</span><span>可加 HMAC-SHA256 签名（X-Maibo-Signature）</span></div>' +
        pill(!!wh.configured) +
        sw('data-notify-enabled="webhook"', !!d.channels.webhook.enabled, '启用通用 Webhook') +
      '</div>' +
      '<div class="nfields">' +
        field('Webhook 地址', inputBox('url', 'secrets.webhook.url', d.secrets.webhook.url,
          (wh.url_set ? '已保存，留空保持不变' : 'https://example.com/hook'), 'autocomplete="off" spellcheck="false"'), true) +
        field('签名密钥（可选）', inputBox('password', 'secrets.webhook.secret', d.secrets.webhook.secret,
          (wh.secret_set ? '已保存，留空保持不变' : '设置后请求带 X-Maibo-Signature'), 'autocomplete="new-password"'), true) +
      '</div>' +
      '<details class="nadv"' + (wh.url_set ? ' open' : '') + '>' +
        '<summary>接入说明与请求示例</summary>' +
        '<ol class="nguide">' +
          '<li>接收端提供一个可访问的地址并接受 <code>POST</code> 请求（建议使用 HTTPS）</li>' +
          '<li>返回任意 <code>2xx</code> 即视为成功；失败或超时（8 秒）最多尝试 3 次，间隔 1 分钟和 5 分钟</li>' +
          '<li>填写签名密钥后，每个请求带 <code>X-Maibo-Signature: sha256=&lt;HMAC-SHA256(密钥, 原始请求体)&gt;</code>，接收端可用同一密钥按原始请求体计算比对</li>' +
          '<li>请求头还带 <code>X-Maibo-Event</code>（如 <code>alert_trigger</code> / <code>alert_recover</code> / <code>test</code>）；保存后点「发送测试」可立即验证</li>' +
          '<li>请求体为通用 JSON 事件；如果目标平台需要专属消息格式（例如企业微信 Markdown），在接收端自行转换即可</li>' +
        '</ol>' +
        '<pre class="ncode">' +
        '{\n' +
        '  "source": "maibo",\n' +
        '  "version": "0.6.35",\n' +
        '  "event": "alert_trigger",\n' +
        '  "event_label": "告警触发",\n' +
        '  "kind": "alert",\n' +
        '  "kind_label": "告警",\n' +
        '  "event_id": 128,\n' +
        '  "severity": "critical",\n' +
        '  "severity_label": "故障",\n' +
        '  "title": "CPU 温度过高",\n' +
        '  "subject": "CPU 温度",\n' +
        '  "detail": "当前 86°C，连续 3 次超过 85°C",\n' +
        '  "triggered_at": 1760000000,\n' +
        '  "sent_at": 1760000001,\n' +
        '  "text": "【脉搏 Maibo】告警触发\\nCPU 温度过高\\n对象：CPU 温度\\n…"\n' +
        '}' +
        '</pre>' +
      '</details>' +
      '<div class="nfoot"><span class="nhint">请求体包含来源、版本、事件类型与中文标签、严重程度、标题、对象、详情与纯文本摘要</span>' +
        '<button type="button" class="sbtn" data-notify-test="webhook"' + (wh.configured ? '' : ' disabled') + '>发送测试</button>' +
        '<button type="button" class="sbtn" data-notify-clear-secret="webhook"' + ((wh.url_set || wh.secret_set) ? '' : ' disabled') + '>清除凭据</button>' +
      '</div>' +
      '</div>';
    html += '<details class="nlogsec" id="notifyLogDetails"' + (state.notifyLogOpen ? ' open' : '') + '>' +
      '<summary class="nlog-summary"><span class="nlog-sum-title">最近发送</span>' +
      '<span class="nlog-total" id="notifyLogSummary"></span></summary>' +
      '<div class="nlog-body">' +
      '<div class="nlog-head"><span class="nlog-range" id="notifyLogRange"></span>' +
      '<button type="button" class="sbtn" data-notify-log-refresh="1">刷新</button></div>' +
      '<div class="nlog-filters" id="notifyLogFilters"></div>' +
      '<div id="notifyLog" class="nlog"></div>' +
      '<p class="datanote ssline"><span>发送记录保留近 1 年、最多 1000 条，每页 20 条；已完成任务保留 30 天</span>' +
      '<span>发送失败最多尝试 ' + Number(n.max_attempts || 3) + ' 次（退避 60 秒 / 5 分钟）；告警详情中也可查看该条告警的外发记录</span></p>' +
      '</div></details>';
    if (!force && host._built && host._html === html) {
      renderNotifyLog();
      return;
    }
    host._html = html;
    host._built = true;
    replaceHTML(host, html);
    renderNotifyLog();
  }

  function saveNotify(opts) {
    opts = opts || {};
    if (state.admin === false) {
      showFlash('需要管理员权限才能配置通知');
      return;
    }
    if (notifySaveBusy) {
      notifySaveQueued = true;
      if (opts.rollback) notifySaveRollback = true;
      return;
    }
    var d = notifyDraft();
    var port = Number(d.channels.email.port);
    if (!port || port < 1 || port > 65535) {
      var portMsg = '邮件端口需在 1–65535 之间';
      if (opts.rollback) {
        state.notifyDraft = null;
        state.notifyDirty = false;
        notifySaveRev++;
        renderNotify(true);
      }
      setNotifyState(portMsg, true);
      showFlash(portMsg);
      notifyFlushWaiters(false, new Error(portMsg));
      return;
    }
    var payload = {
      config: {
        min_severity: d.min_severity || 'severe',
        recovered: d.recovered !== false,
        channels: {
          feishu: { enabled: !!d.channels.feishu.enabled },
          email: {
            enabled: !!d.channels.email.enabled,
            host: d.channels.email.host || '',
            port: port,
            security: d.channels.email.security === 'starttls' ? 'starttls' : 'ssl',
            sender: d.channels.email.sender || '',
            recipients: d.channels.email.recipients || ''
          },
          webhook: { enabled: !!d.channels.webhook.enabled }
        }
      },
      secrets: {
        feishu: {
          webhook_url: d.secrets.feishu.webhook_url || '',
          secret: d.secrets.feishu.secret || ''
        },
        email: {
          username: d.secrets.email.username || '',
          password: d.secrets.email.password || ''
        },
        webhook: {
          url: d.secrets.webhook.url || '',
          secret: d.secrets.webhook.secret || ''
        }
      }
    };
    notifySaveBusy = true;
    state.notifySaving = true;
    notifySaveQueued = false;
    if (opts.rollback) notifySaveRollback = true;
    var rollbackThis = notifySaveRollback;
    notifySaveRollback = false;
    var rev = notifySaveRev;
    setNotifyState('正在保存…', false);
    api('api/notify', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }).then(function (res) {
      notifySaveBusy = false;
      state.notifySaving = false;
      state.notify = res || state.notify;
      state.notifyAt = Date.now();
      state.notifyError = '';
      if (res && res.admin !== undefined) state.admin = !!res.admin;
      if (notifySaveQueued) {
        notifySaveQueued = false;
        state.notifyDirty = true;
        saveNotify();
        return;
      }
      if (rev !== notifySaveRev) {
        // 保存期间继续输入：保留草稿并立即再保存一次，确保等待者（发送测试 / 授权）最终放行
        state.notifyDirty = true;
        saveNotify();
        return;
      }
      state.notifyDirty = false;
      state.notifyDraft = null;
      renderNotify(true);
      setNotifyState('已保存', false);
      notifyFlushWaiters(true);
      loadNotifyLog(true);
      showFlash('通知设置已保存');
    }).catch(function (err) {
      notifySaveBusy = false;
      state.notifySaving = false;
      notifySaveQueued = false;
      var msg = (err && err.message) || '保存失败';
      if (err && err.status === 403) state.admin = false;
      if (rollbackThis) {
        state.notifyDraft = null;
        state.notifyDirty = false;
        notifySaveRev++;
        renderNotify(true);
        setNotifyState(msg, true);
      } else {
        setNotifyState('保存失败：' + msg, true);
      }
      notifyFlushWaiters(false, err || new Error(msg));
      showFlash(msg);
    });
  }

  function testNotify(btn, channel) {
    if (state.admin === false) {
      showFlash('需要管理员权限才能配置通知');
      return;
    }
    if (btn.disabled) return;
    if (state.notifyDirty || notifySaveBusy || notifySaveQueued) {
      var waitOld = btn.textContent;
      btn.disabled = true;
      btn.textContent = '保存中…';
      ensureNotifySaved().then(function () {
        var live = $('#notifyBody [data-notify-test="' + channel + '"]');
        if (live && live !== btn) {
          btn = live;
        } else {
          btn.disabled = false;
          btn.textContent = waitOld;
        }
        if (!btn.disabled) testNotify(btn, channel);
      }).catch(function () {
        var live = $('#notifyBody [data-notify-test="' + channel + '"]');
        if (live && live !== btn) return;
        btn.disabled = false;
        btn.textContent = waitOld;
      });
      return;
    }
    btn.disabled = true;
    var old = btn.textContent;
    btn.textContent = '发送中…';
    api('api/notify/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: channel }),
      timeout: 30000
    }).then(function (res) {
      btn.disabled = false;
      btn.textContent = old;
      if (res && res.ok) {
        doneMark(btn, '已发送');
        var sentTo = channel === 'feishu' ? '飞书' : (channel === 'email' ? '邮箱' : 'Webhook 地址');
        showFlash('已向' + sentTo + '发送测试消息');
      } else {
        showFlash('发送测试失败：' + ((res && res.error) || '未知错误'));
      }
      loadNotifyLog(true);
    }).catch(function (err) {
      btn.disabled = false;
      btn.textContent = old;
      if (err && err.status === 403) state.admin = false;
      showFlash((err && err.message) || '发送测试失败');
    });
  }

  // ---------- 飞书一键授权（设备流；前端只与本机服务通信） ----------

  function stopFeishuPolling() {
    feishuPollToken++;
    if (feishuPollTimer) { clearTimeout(feishuPollTimer); feishuPollTimer = 0; }
  }

  function startFeishuAuth() {
    if (state.admin === false) { showFlash('需要管理员权限才能配置通知'); return; }
    if (state.feishuBusy) return;
    if (state.notifyDirty || notifySaveBusy || notifySaveQueued) {
      ensureNotifySaved().then(function () { startFeishuAuth(); }).catch(function () {});
      return;
    }
    state.feishuBusy = true;
    state.feishuAuth = { status: 'starting' };
    renderNotify(true);
    api('api/notify/feishu/auth/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
      timeout: 30000
    }).then(function (res) {
      state.feishuBusy = false;
      state.feishuAuth = {
        status: 'pending',
        verification_uri_complete: res.verification_uri_complete || '',
        user_code: res.user_code || '',
        expires_in: res.expires_in || 300,
        interval: res.interval || 5
      };
      renderNotify(true);
      startFeishuPolling();
    }).catch(function (err) {
      state.feishuBusy = false;
      state.feishuAuth = { status: 'error', error: (err && err.message) || '发起授权失败' };
      renderNotify(true);
    });
  }

  function startFeishuPolling() {
    stopFeishuPolling();
    var token = feishuPollToken;
    function schedule(ms) {
      if (token !== feishuPollToken) return;
      feishuPollTimer = setTimeout(tick, Math.max(1500, ms || 5000));
    }
    function tick() {
      if (token !== feishuPollToken) return;
      if (!state.feishuAuth || state.feishuAuth.status !== 'pending') return;
      api('api/notify/feishu/auth/status', { timeout: 20000 }).then(function (res) {
        if (token !== feishuPollToken) return;
        if (!state.feishuAuth || state.feishuAuth.status !== 'pending') return;
        var st = res && res.status;
        if (st === 'success') {
          stopFeishuPolling();
          state.feishuAuth = null;
          state.feishuBusy = false;
          showFlash('飞书已授权并开启通知');
          loadNotify(true);
          return;
        }
        if (st === 'pending') {
          if (res.error && !state.notifyDirty) {
            state.feishuAuth.error = res.error;
            renderNotify(true);
          }
          schedule(Math.max(2000, Number(res.interval || 5) * 1000));
          return;
        }
        if (st === 'denied' || st === 'expired' || st === 'error' || st === 'idle') {
          stopFeishuPolling();
          state.feishuAuth = {
            status: st === 'idle' ? 'error' : st,
            error: (res && res.error) || (st === 'idle' ? '授权会话已失效，请重新发起' : '飞书授权未完成')
          };
          renderNotify(true);
          return;
        }
        schedule(5000);
      }).catch(function (err) {
        if (token !== feishuPollToken) return;
        if (!state.feishuAuth || state.feishuAuth.status !== 'pending') return;
        if (!state.notifyDirty) {
          state.feishuAuth.error = (err && err.message) || '查询授权状态失败，正在重试';
          renderNotify(true);
        }
        schedule(5000);
      });
    }
    var first = Math.max(2, Number((state.feishuAuth && state.feishuAuth.interval) || 5)) * 1000;
    schedule(first);
  }

  function cancelFeishuAuth() {
    stopFeishuPolling();
    state.feishuAuth = null;
    state.feishuBusy = false;
    renderNotify(true);
  }

  function clearNotifySecret(channel) {
    if (state.admin === false) {
      showFlash('需要管理员权限才能配置通知');
      return;
    }
    if (notifySaveBusy) {
      showFlash('正在保存通知设置，请稍候再试');
      return;
    }
    var label = notifyChannelLabel(channel);
    var isEmail = channel === 'email';
    var isFeishu = channel === 'feishu';
    openDialog({
      title: isEmail ? '清除邮箱账号密码' : ('清除' + label + '凭据'),
      html: '<p>将删除本机保存的' + (isEmail ? ' SMTP 账号与密码'
        : (isFeishu ? '飞书一键授权凭据与 Webhook 地址、签名密钥' : '凭据（地址与签名密钥）')) +
        '，并自动关闭「' + esc(label) + '」渠道</p>' +
        '<p>已发送的通知记录不受影响；清除后无法恢复</p>',
      confirmLabel: isEmail ? '清除账号密码' : '清除凭据',
      danger: true,
      onConfirm: function () {
        api('api/notify', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ clear_secrets: [channel] })
        }).then(function (res) {
          state.notify = res;
          state.notifyAt = Date.now();
          state.notifyError = '';
          state.notifyDirty = false;
          state.notifyDraft = null;
          state.feishuAuth = null;
          stopFeishuPolling();
          renderNotify(true);
          loadNotifyLog(true);
          showFlash('已清除凭据并关闭渠道');
        }).catch(function (err) {
          if (err && err.status === 403) state.admin = false;
          showFlash((err && err.message) || '清除失败');
        });
      }
    });
  }

