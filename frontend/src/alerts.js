  // ---------- 告警页 ----------

  // 规则统计（近 30 天次数 / 最近触发）按规则 id 建索引
  function ruleStatsMap(list) {
    var m = {};
    if (!list || !list.length) return m;
    for (var i = 0; i < list.length; i++) {
      var x = list[i];
      if (x && x.rule) m[x.rule] = x;
    }
    return m;
  }

  // 规则统计签名：内容没变就不重绘规则面板
  function ruleStatsSig(list) {
    if (!list || !list.length) return '';
    return list.map(function (x) {
      return (x && x.rule ? x.rule : '') + ':' + (x && x.count != null ? x.count : 0) +
        ':' + (x && x.last_ts ? x.last_ts : 0);
    }).join('|');
  }

  function renderRules(rules) {
    rules = rules && rules.length ? rules : FALLBACK_RULES;
    var side = byId('alertRules');
    if (side) {
      var offCount = 0;
      var stats = state.ruleStats || {};
      var html = rules.map(function (r) {
        var off = r.enabled === false;
        if (off) offCount++;
        var v = ruleVisual(r.id);
        var st = stats[r.id];
        var statTxt = st
          ? ('近 30 天 ' + (Number(st.count) || 0) + ' 次 · 最近 ' + fmtDayLabel(st.last_ts))
          : '近 30 天未触发';
        return '<div class="rule' + (off ? ' is-off' : '') + '">' +
          '<span class="tavatar rule-ico ' + v.cls + '" aria-hidden="true"><svg class="ic" aria-hidden="true"><use href="#' + v.icon + '"/></svg></span>' +
          '<span class="rule-main"><span class="rule-name"><span class="rn-t">' + esc(r.name) + '</span>' +
          sevBadge(r.severity) + ruleModeTag(r) + '</span>' +
          '<span class="rule-cond">' + esc(r.text || '') + '</span>' +
          '<span class="rule-stat">' + esc(statTxt) + '</span></span>' +
          (off ? '<span class="rule-off">已停用</span>' : '') + '</div>';
      }).join('');
      setHTMLCached('alertRules', html);
      var countEl = byId('rulesCount');
      if (countEl) {
        var txt = rules.length + ' 条' + (offCount ? ' · ' + offCount + ' 条已停用' : ' · 全部启用');
        if (countEl.textContent !== txt) countEl.textContent = txt;
      }
    }
  }

  function ruleFieldSpec(rule, key) {
    var fields = (rule && rule.fields) || [];
    for (var i = 0; i < fields.length; i++) if (fields[i].key === key) return fields[i];
    return null;
  }

  // 提醒方式：仅记录在规则列表上打标签（主动提醒为默认，不占位；停用由「已停用」标记）
  function ruleModeTag(rule) {
    if (!rule) return '';
    var mode = rule.mode;
    if (!mode) return '';
    if (mode === 'record') return '<span class="tag rule-mode is-record">仅记录</span>';
    return '';
  }

  function ruleEnumLabel(field, key, val) {
    if (field && field.labels && field.labels[val]) return field.labels[val];
    if (key === 'mode') return val === 'record' ? '仅记录' : (val === 'off' ? '停用' : '主动提醒');
    return enumLabel(val);
  }

  function ruleValue(rule, key) {
    if (rule && rule.values && rule.values[key] != null) return rule.values[key];
    if (rule && rule.defaults && rule.defaults[key] != null) return rule.defaults[key];
    var spec = ruleFieldSpec(rule, key);
    return spec ? spec.default : null;
  }

  function ruleById(id) {
    var rules = state.rules || [];
    for (var i = 0; i < rules.length; i++) if (rules[i].id === id) return rules[i];
    return null;
  }

  function ruleNumText(v) {
    if (v == null || v === '') return '—';
    var n = Number(v);
    if (!isFinite(n)) return '—';
    if (Math.floor(n) === n) return String(n);
    return String(parseFloat(n.toPrecision(6)));
  }

  // 与后端 rules.format_text 保持同一文案格式：改输入时实时生成条件句
  function ruleSummaryText(ruleId, vals) {
    vals = vals || {};
    var f = ruleNumText;
    if (ruleId === 'temp_high') {
      return 'CPU 封装超过 ' + f(vals.threshold) + '°C · 持续 ' + f(vals.duration_min) + ' 分钟';
    }
    if (ruleId === 'cpu_high') {
      var cores = (vals.threshold == null || vals.threshold === '') ? NaN : Number(vals.threshold) / 100;
      return '单容器 / 进程 ≥ ' + f(cores) + ' 核（' + f(vals.threshold) + '%）· 持续 ' + f(vals.duration_min) + ' 分钟';
    }
    if (ruleId === 'mem_low') {
      return '可用 < ' + f(vals.threshold) + '% · 持续 ' + f(vals.duration_min) + ' 分钟';
    }
    if (ruleId === 'disk_write' || ruleId === 'net_io') {
      return '每 ' + f(vals.window_min) + ' 分钟 ' + f(vals.threshold) + ' GB';
    }
    if (ruleId === 'disk_temp') {
      return '机械硬盘 ≥' + f(vals.warn_hdd) + '°C / ≥' + f(vals.crit_hdd) + '°C · SATA 固态 ≥' +
        f(vals.warn_ssd) + '°C / ≥' + f(vals.crit_ssd) + '°C · NVMe ≥' +
        f(vals.warn_nvme) + '°C / ≥' + f(vals.crit_nvme) + '°C（留意 / 告警）· 持续 ' +
        f(vals.duration_min) + ' 分钟';
    }
    if (ruleId === 'storage_cap') {
      return '≥' + f(vals.warn) + '% 留意 / ≥' + f(vals.crit) + '% 告警 · 持续 ' + f(vals.duration_min) + ' 分钟';
    }
    if (ruleId === 'array_degraded') return '成员掉线即记录';
    if (ruleId === 'disk_health') return '健康失败 / 坏道计数 > 0 · 立即记录（SMART 可读时）';
    return '';
  }

  function ruleDefaultsText(rule) {
    var d = (rule && rule.defaults) || {};
    var fields = (rule && rule.fields) || [];
    var hasNum = fields.some(function (f) {
      return f.key !== 'enabled' && f.key !== 'severity' && f.type !== 'enum';
    });
    var out = '默认：' + (hasNum ? ruleSummaryText(rule.id, d) : '启用') +
      ' · 严重程度 ' + enumLabel(d.severity || 'warning');
    if (d.mode) {
      out += ' · 提醒方式 ' + ruleEnumLabel(ruleFieldSpec(rule, 'mode'), 'mode', d.mode);
    }
    return out;
  }

  function validateRuleCard(rule, card) {
    var issues = {};
    var vals = {};
    var defaults = (rule && rule.defaults) || {};
    var sw = $('[data-rule-enabled]', card);
    vals.enabled = sw ? sw.classList.contains('on') : (defaults.enabled !== false);
    $$('[data-rule-field]', card).forEach(function (inp) {
      var key = inp.dataset.ruleField;
      var spec = ruleFieldSpec(rule, key);
      if (!spec) return;
      var raw = String(inp.value == null ? '' : inp.value).trim();
      if (raw === '') { issues[key] = '不能为空'; vals[key] = null; return; }
      var num = Number(raw);
      if (!isFinite(num)) { issues[key] = '必须是数字'; vals[key] = null; return; }
      if (spec.type === 'int' && Math.floor(num) !== num) {
        issues[key] = '必须是整数'; vals[key] = null; return;
      }
      if (spec.min != null && num < Number(spec.min)) {
        issues[key] = '不能小于 ' + spec.min + (spec.unit || ''); vals[key] = null; return;
      }
      if (spec.max != null && num > Number(spec.max)) {
        issues[key] = '不能大于 ' + spec.max + (spec.unit || ''); vals[key] = null; return;
      }
      vals[key] = num;
    });
    $$('[data-rule-enum]', card).forEach(function (grp) {
      var key = grp.dataset.ruleEnum;
      var spec = ruleFieldSpec(rule, key);
      if (!spec) return;
      var on = grp.querySelector('.rseg-btn.on');
      vals[key] = on ? String(on.getAttribute('data-rule-enum-val')) : '';
    });
    if (rule.id === 'disk_temp') {
      [['hdd', '机械硬盘'], ['nvme', 'NVMe 固态'], ['ssd', 'SATA 固态']].forEach(function (pair) {
        var wk = 'warn_' + pair[0], ck = 'crit_' + pair[0];
        if (!issues[wk] && !issues[ck] && vals[wk] != null && vals[ck] != null && vals[wk] >= vals[ck]) {
          issues[ck] = '告警阈值必须高于留意阈值';
        }
      });
    }
    if (rule.id === 'storage_cap' && !issues.warn && !issues.crit &&
        vals.warn != null && vals.crit != null && vals.warn >= vals.crit) {
      issues.crit = '告警阈值必须高于留意阈值';
    }
    return { vals: vals, issues: issues };
  }

  function ruleDraftIsDirty(rule, vals) {
    var fields = (rule && rule.fields) || [];
    for (var i = 0; i < fields.length; i++) {
      var f = fields[i];
      var saved = ruleValue(rule, f.key);
      if (f.key === 'enabled') {
        if (!!vals.enabled !== (saved !== false)) return true;
      } else if (f.type === 'enum' || f.type === 'bool') {
        if (String(vals[f.key] == null ? '' : vals[f.key]) !== String(saved == null ? '' : saved)) return true;
      } else if (vals[f.key] == null || !isFinite(Number(vals[f.key]))) {
        return true;
      } else if (Math.abs(Number(vals[f.key]) - Number(saved)) > 1e-9) {
        return true;
      }
    }
    return false;
  }

  function ruleDraftIsDefault(rule, vals, issues) {
    if (issues && Object.keys(issues).length) return false;
    var defaults = (rule && rule.defaults) || {};
    var fields = (rule && rule.fields) || [];
    for (var i = 0; i < fields.length; i++) {
      var f = fields[i];
      var def = defaults[f.key] != null ? defaults[f.key] : f.default;
      if (f.key === 'enabled') {
        if (!!vals.enabled !== (def !== false)) return false;
      } else if (f.type === 'enum' || f.type === 'bool') {
        if (String(vals[f.key] == null ? '' : vals[f.key]) !== String(def == null ? '' : def)) return false;
      } else if (vals[f.key] == null || Math.abs(Number(vals[f.key]) - Number(def)) > 1e-9) {
        return false;
      }
    }
    return true;
  }

  function refreshRuleCard(rule, card) {
    if (!rule || !card) return null;
    var res = validateRuleCard(rule, card);
    var vals = res.vals, issues = res.issues;
    var textEl = $('.rc-text', card);
    if (textEl) {
      var txt = ruleSummaryText(rule.id, vals);
      if (textEl.textContent !== txt) textEl.textContent = txt;
    }
    (rule.fields || []).forEach(function (f) {
      if (f.key === 'enabled' || f.type === 'enum') return;
      var fieldEl = $('[data-rfield="' + f.key + '"]', card);
      if (!fieldEl) return;
      var inp = $('[data-rule-field]', fieldEl);
      var errEl = $('.rerr', fieldEl);
      var msg = issues[f.key] || '';
      if (errEl && errEl.textContent !== msg) errEl.textContent = msg;
      fieldEl.classList.toggle('is-err', !!msg);
      if (inp) {
        if (msg) inp.setAttribute('aria-invalid', 'true');
        else inp.removeAttribute('aria-invalid');
      }
    });
    var errCount = 0;
    Object.keys(issues).forEach(function (k) { if (issues[k]) errCount++; });
    var dirty = ruleDraftIsDirty(rule, vals);
    card.classList.toggle('has-err', errCount > 0);
    var customBadge = $('.rbadge.rcustom', card);
    if (customBadge) customBadge.hidden = !(rule.overridden && rule.overridden.length);
    var revert = $('[data-rule-revert]', card);
    var atDefault = ruleDraftIsDefault(rule, vals, issues);
    if (revert) {
      revert.disabled = (state.admin === false) || atDefault;
      revert.title = atDefault ? '当前已是默认值' : '把这张卡片恢复为默认值（立即保存并生效）';
    }
    return { dirty: dirty, errors: errCount, vals: vals, issues: issues };
  }

  function refreshAllRuleCards() {
    var rules = state.rules || [];
    var map = {};
    rules.forEach(function (r) { map[r.id] = r; });
    $$('#settingsRules .rulecard').forEach(function (card) {
      var rule = map[card.dataset.rule];
      if (rule) refreshRuleCard(rule, card);
    });
    syncRuleState();
  }

  function syncRuleState() {
    var dirty = false, errors = 0;
    $$('#settingsRules .rulecard').forEach(function (card) {
      var rule = ruleById(card.dataset.rule);
      if (!rule) return;
      var res = validateRuleCard(rule, card);
      if (ruleDraftIsDirty(rule, res.vals)) dirty = true;
      if (Object.keys(res.issues).length) errors++;
    });
    if (errors > 0) dirty = true;
    state.rulesDirty = dirty;
    setRuleButtonsDisabled(state.admin === false || rulesSaving);
    return { dirty: dirty, errors: errors };
  }

  function updateRulesStatus() {
    var st = syncRuleState();
    if (state.admin === false || rulesSaving) return;
    if (st.errors > 0) setRulesState('请先修正标红的输入', true);
    else {
      var el = byId('rulesState');
      if (el && el.classList.contains('is-err')) setRulesState('修改后自动保存并立即生效', false);
    }
  }

  function setRuleSwitchState(card, on) {
    if (!card) return null;
    var sw = $('[data-rule-enabled]', card);
    if (sw) {
      sw.classList.toggle('on', !!on);
      sw.setAttribute('aria-checked', on ? 'true' : 'false');
    }
    card.classList.toggle('is-off', !on);
    return sw;
  }

  function setRuleEnumSelection(card, key, val) {
    var grp = card ? $('[data-rule-enum="' + key + '"]', card) : null;
    if (!grp) return;
    $$('.rseg-btn', grp).forEach(function (b) {
      var on = String(b.getAttribute('data-rule-enum-val')) === String(val);
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
    });
  }

  // 保存成功后按服务端结果回写控件（例如停用规则时后端会把提醒方式规范为 off）；
  // 保留正在输入的字段与校验报错的字段，避免覆盖用户尚未提交的内容。
  function syncRuleCardsFromServer() {
    var rules = state.rules || [];
    var map = {};
    rules.forEach(function (r) { map[r.id] = r; });
    $$('#settingsRules .rulecard').forEach(function (card) {
      var rule = map[card.dataset.rule];
      if (!rule) return;
      setRuleSwitchState(card, ruleValue(rule, 'enabled') !== false);
      (rule.fields || []).forEach(function (f) {
        if (f.key === 'enabled') return;
        if (f.type === 'enum') {
          setRuleEnumSelection(card, f.key, ruleValue(rule, f.key));
          return;
        }
        var fieldEl = $('[data-rfield="' + f.key + '"]', card);
        var inp = fieldEl ? $('[data-rule-field]', fieldEl) : null;
        if (!inp || document.activeElement === inp) return;
        if (fieldEl.classList.contains('is-err') || inp.getAttribute('aria-invalid') === 'true') return;
        var v = ruleValue(rule, f.key);
        var sv = v == null ? '' : String(v);
        if (inp.value !== sv) inp.value = sv;
      });
    });
  }

  function applyRuleDefaults(rule, card) {
    if (!rule || !card || state.admin === false) return;
    var defaults = rule.defaults || {};
    var defEn = defaults.enabled !== false;
    setRuleSwitchState(card, defEn);
    (rule.fields || []).forEach(function (f) {
      if (f.key === 'enabled') return;
      var def = defaults[f.key] != null ? defaults[f.key] : f.default;
      if (f.type === 'enum') {
        var grp = $('[data-rule-enum="' + f.key + '"]', card);
        if (!grp) return;
        $$('.rseg-btn', grp).forEach(function (b) {
          var on = String(b.getAttribute('data-rule-enum-val')) === String(def);
          b.classList.toggle('on', on);
          b.setAttribute('aria-checked', on ? 'true' : 'false');
        });
      } else if (f.type !== 'bool') {
        var inp = $('[data-rule-field="' + f.key + '"]', card);
        if (inp) inp.value = def == null ? '' : String(def);
      }
    });
    refreshRuleCard(rule, card);
  }

  function setRulesState(msg, isErr) {
    var el = byId('rulesState');
    if (!el) return;
    el.textContent = msg || '';
    el.classList.toggle('is-err', !!isErr);
  }

  function setRuleButtonsDisabled(disabled) {
    var force = !!disabled;
    var reset = byId('rulesReset');
    if (reset) reset.disabled = force;
  }

  function collectRuleOverrides() {
    var rules = state.rules || [];
    if (!rules.length) throw new Error('规则尚未读取完成');
    var out = {};
    rules.forEach(function (r) {
      var card = $('#settingsRules .rulecard[data-rule="' + r.id + '"]');
      if (!card) return;
      var patch = {};
      var defaults = r.defaults || {};
      var sw = $('[data-rule-enabled]', card);
      if (sw) {
        var en = sw.classList.contains('on');
        var defEn = defaults.enabled !== false;
        if (en !== defEn) patch.enabled = en;
      }
      $$('[data-rule-field]', card).forEach(function (inp) {
        if (inp.disabled) return;
        var key = inp.dataset.ruleField;
        var spec = ruleFieldSpec(r, key);
        if (!spec) return;
        var raw = String(inp.value == null ? '' : inp.value).trim();
        if (raw === '') throw new Error(r.name + ' 的「' + spec.label + '」不能为空');
        var num = Number(raw);
        if (!isFinite(num)) throw new Error(r.name + ' 的「' + spec.label + '」必须是数字');
        if (spec.type === 'int' && Math.floor(num) !== num) throw new Error(r.name + ' 的「' + spec.label + '」必须是整数');
        if (spec.min != null && num < spec.min) {
          throw new Error(r.name + ' 的「' + spec.label + '」不能小于 ' + spec.min + (spec.unit || ''));
        }
        if (spec.max != null && num > spec.max) {
          throw new Error(r.name + ' 的「' + spec.label + '」不能大于 ' + spec.max + (spec.unit || ''));
        }
        var dflt = defaults[key] != null ? defaults[key] : spec.default;
        if (Math.abs(num - Number(dflt)) > 1e-9) patch[key] = num;
      });
      // 枚举型字段（严重程度）：取分段选择器的选中值，按选项集校验
      $$('[data-rule-enum]', card).forEach(function (grp) {
        var key = grp.dataset.ruleEnum;
        var spec = ruleFieldSpec(r, key);
        if (!spec) return;
        var opts = spec.options || [];
        var on = grp.querySelector('.rseg-btn.on');
        var val = on ? String(on.getAttribute('data-rule-enum-val')) : '';
        if (!val) throw new Error(r.name + ' 的「' + spec.label + '」不能为空');
        if (opts.indexOf(val) < 0) {
          throw new Error(r.name + ' 的「' + spec.label + '」必须是 ' +
            opts.map(enumLabel).join(' / ') + ' 之一');
        }
        var edflt = defaults[key] != null ? defaults[key] : spec.default;
        if (val !== String(edflt)) patch[key] = val;
      });
      if (r.id === 'disk_temp') {
        ['hdd', 'nvme', 'ssd'].forEach(function (cls) {
          var w = patch['warn_' + cls] != null ? patch['warn_' + cls] : Number(ruleValue(r, 'warn_' + cls));
          var c = patch['crit_' + cls] != null ? patch['crit_' + cls] : Number(ruleValue(r, 'crit_' + cls));
          if (w >= c) throw new Error('硬盘温度的告警阈值必须高于留意阈值（' + (cls === 'nvme' ? 'NVMe' : cls.toUpperCase()) + '）');
        });
      }
      if (r.id === 'storage_cap') {
        var w2 = patch.warn != null ? patch.warn : Number(ruleValue(r, 'warn'));
        var c2 = patch.crit != null ? patch.crit : Number(ruleValue(r, 'crit'));
        if (w2 >= c2) throw new Error('存储空间容量的告警阈值必须高于留意阈值');
      }
      if (Object.keys(patch).length) out[r.id] = patch;
    });
    return out;
  }

  function renderRuleEditor(force) {
    var host = byId('settingsRules');
    if (!host) return;
    // 设置弹层关闭时不重写隐藏的规则编辑区，打开设置时再按最新状态渲染
    if (!settingsOpen && !force) return;
    var rules = state.rules;
    var admin = state.admin !== false;
    if (!rules || !rules.length) {
      if (!force && host.children.length && state.rulesDirty) return;
      host.innerHTML = '<div class="gh-empty">正在读取规则…</div>';
      host._sig = '';
      host._html = null;
      syncRuleState();
      return;
    }
    if (!force && state.rulesDirty && host.querySelector('.rulecard')) return;
    if (!force && host.contains(document.activeElement) && document.activeElement !== host) return;
    var sig = JSON.stringify(rules.map(function (r) {
      return [r.id, r.enabled, r.text, r.hint || '', r.values, r.overridden, r.is_default];
    })) + '|' + admin;
    if (!force && host._sig === sig) return;
    host._sig = sig;
    var html = '';
    rules.forEach(function (r) {
      var enabled = ruleValue(r, 'enabled') !== false;
      var overridden = !!(r.overridden && r.overridden.length);
      var fields = (r.fields || []).filter(function (f) { return f.key !== 'enabled'; });
      html += '<div class="rulecard' + (enabled ? '' : ' is-off') + '" data-rule="' + esc(r.id) + '">' +
        '<div class="rc-head">' +
          '<div class="rc-title"><b>' + esc(r.name) +
          ' <span class="rbadge rcustom"' + (overridden ? '' : ' hidden') + '>已自定义</span></b>' +
          '<span>' + esc(r.desc || '') + '</span></div>' +
          '<button type="button" class="switch' + (enabled ? ' on' : '') + '" role="switch" aria-checked="' +
          (enabled ? 'true' : 'false') + '" aria-label="启用 ' + esc(r.name) + '" data-rule-enabled="' + esc(r.id) + '"' +
          (admin ? '' : ' disabled') + '></button>' +
        '</div>' +
        '<p class="rc-text">' + esc(r.text || '') + '</p>';
      if (r.hint) html += '<p class="rc-hint">' + esc(r.hint) + '</p>';
      if (fields.length) {
        html += '<div class="rc-fields">' + fields.map(function (f) {
          var val = ruleValue(r, f.key);
          // 枚举型字段（严重程度）：用分段选择器，不用数字输入框
          if (f.type === 'enum') {
            var opts = f.options || [];
            return '<span class="rfield"><span>' + esc(f.label) + '</span>' +
              '<span class="rseg" role="radiogroup" aria-label="' + esc(f.label) + '"' +
              ' data-rule-enum="' + esc(f.key) + '" data-rule-id="' + esc(r.id) + '">' +
              opts.map(function (o) {
                var on = String(val) === String(o);
                var optLabel = ruleEnumLabel(f, f.key, o);
                return '<button type="button" class="rseg-btn' + (on ? ' on' : '') + '" role="radio"' +
                  ' aria-checked="' + (on ? 'true' : 'false') + '"' +
                  ' data-rule-enum-val="' + esc(o) + '"' + (admin ? '' : ' disabled') + '>' +
                  (SEV_LABELS[o] ? sevDot(o) : '') + esc(optLabel) + '</button>';
              }).join('') + '</span></span>';
          }
          return '<label class="rfield" data-rfield="' + esc(f.key) + '"><span>' + esc(f.label) + '</span>' +
            '<span class="rinput"><input type="number" inputmode="' + (f.type === 'int' ? 'numeric' : 'decimal') + '"' +
            ' data-rule-field="' + esc(f.key) + '" data-rule-id="' + esc(r.id) + '"' +
            ' min="' + esc(f.min) + '" max="' + esc(f.max) + '" step="' + esc(f.step) + '"' +
            ' value="' + esc(val == null ? '' : String(val)) + '"' + (admin ? '' : ' disabled') + '>' +
            (f.unit ? '<em>' + esc(f.unit) + '</em>' : '') + '</span>' +
            '<span class="rerr"></span></label>';
        }).join('') + '</div>';
      } else {
        html += '<p class="rc-hint">该规则没有可调阈值，只能启用或停用。</p>';
      }
      html += '<div class="rc-foot">' +
        '<span class="rc-defaults">' + esc(ruleDefaultsText(r)) + '</span>' +
        '<button type="button" class="sbtn" data-rule-revert="' + esc(r.id) + '"' +
        (admin ? '' : ' disabled') + '>恢复此条默认</button>' +
      '</div>';
      html += '</div>';
    });
    host.innerHTML = html;
    refreshAllRuleCards();
    setRuleButtonsDisabled(!admin || rulesSaving);
    if (!admin) setRulesState('需要管理员权限才能修改规则', true);
    maybeFocusRuleCard();
  }

  function maybeFocusRuleCard() {
    if (!state.settingsFocusRule) return;
    var card = $('#settingsRules .rulecard[data-rule="' + state.settingsFocusRule + '"]');
    if (!card) return;
    var rid = state.settingsFocusRule;
    state.settingsFocusRule = null;
    var ids = rid === 'temp_high' ? ['temp_high', 'disk_temp'] : [rid];
    ids.forEach(function (id) {
      var c = $('#settingsRules .rulecard[data-rule="' + id + '"]');
      if (c) c.classList.add('is-focus');
    });
    setTimeout(function () {
      ids.forEach(function (id) {
        var c = $('#settingsRules .rulecard[data-rule="' + id + '"]');
        if (c) c.classList.remove('is-focus');
      });
    }, 2200);
    try { card.scrollIntoView({ block: 'center' }); } catch (e) {}
  }

  function scheduleRulesSave(delay) {
    if (state.admin === false) return;
    if (rulesSaveTimer) { clearTimeout(rulesSaveTimer); rulesSaveTimer = 0; }
    var st = syncRuleState();
    if (st.errors > 0) return;
    if (!st.dirty && !rulesSaving && !rulesSaveQueued) return;
    rulesSaveTimer = setTimeout(function () {
      rulesSaveTimer = 0;
      autoSaveRules();
    }, typeof delay === 'number' ? delay : 0);
  }

  function flushRuleSaveTimer() {
    if (!rulesSaveTimer) return;
    clearTimeout(rulesSaveTimer);
    rulesSaveTimer = 0;
    autoSaveRules();
  }

  function autoSaveRules() {
    if (state.admin === false) { setRulesState('需要管理员权限才能修改规则', true); return; }
    if (rulesSaving) { rulesSaveQueued = true; return; }
    var st = syncRuleState();
    if (st.errors > 0) {
      setRulesState('请先修正标红的输入', true);
      return;
    }
    if (!st.dirty) return;
    var overrides;
    try {
      overrides = collectRuleOverrides();
    } catch (err) {
      refreshAllRuleCards();
      setRulesState((err && err.message) || '请检查输入', true);
      return;
    }
    rulesSaving = true;
    rulesSaveQueued = false;
    setRulesState('正在保存…', false);
    setRuleButtonsDisabled(true);
    api('api/rules', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ overrides: overrides })
    }).then(function (res) {
      rulesSaving = false;
      if (res && res.rules && res.rules.length) state.rules = res.rules;
      if (state.alerts) state.alerts.rules = state.rules;
      if (state.settings) state.settings.rule_overrides = (res && res.rule_overrides) || overrides;
      renderRules(state.rules || FALLBACK_RULES);
      setRuleButtonsDisabled(state.admin === false);
      nudgeSnapshot();
      if (rulesSaveQueued) {
        rulesSaveQueued = false;
        scheduleRulesSave(0);
        return;
      }
      syncRuleCardsFromServer();
      refreshAllRuleCards();
      var post = syncRuleState();
      if (post.errors > 0) setRulesState('请先修正标红的输入', true);
      else if (post.dirty) scheduleRulesSave(0);
      else setRulesState('已保存并立即生效', false);
    }).catch(function (err) {
      rulesSaving = false;
      rulesSaveQueued = false;
      if (err && err.status === 403) state.admin = false;
      setRuleButtonsDisabled(state.admin === false);
      setRulesState((err && err.message) || '保存失败', true);
    });
  }

  function resetRules() {
    if (rulesSaving) return;
    if (state.admin === false) { setRulesState('需要管理员权限才能修改规则', true); return; }
    if (rulesSaveTimer) { clearTimeout(rulesSaveTimer); rulesSaveTimer = 0; }
    openDialog({
      title: '恢复默认告警规则',
      html: '<p>将全部告警规则的阈值、持续时间、严重程度、提醒方式与启用状态恢复为默认值，当前自定义内容会被清除。</p>',
      confirmLabel: '恢复默认',
      danger: false,
      onConfirm: function () {
        rulesSaving = true;
        rulesSaveQueued = false;
        setRulesState('正在恢复默认…', false);
        setRuleButtonsDisabled(true);
        api('api/rules', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reset: true })
        }).then(function (res) {
          rulesSaving = false;
          state.rulesDirty = false;
          if (res && res.rules && res.rules.length) state.rules = res.rules;
          if (state.alerts) state.alerts.rules = state.rules;
          if (state.settings) state.settings.rule_overrides = {};
          renderRules(state.rules || FALLBACK_RULES);
          renderRuleEditor(true);
          setRulesState('已恢复默认规则', false);
          showFlash('告警规则已恢复默认');
          nudgeSnapshot();
        }).catch(function (err) {
          rulesSaving = false;
          rulesSaveQueued = false;
          if (err && err.status === 403) state.admin = false;
          setRuleButtonsDisabled(state.admin === false);
          setRulesState((err && err.message) || '恢复默认失败', true);
        });
      }
    });
  }

  function heatLevel(cnt) {
    if (!cnt) return 0;
    if (cnt === 1) return 1;
    if (cnt <= 3) return 2;
    if (cnt <= 6) return 3;
    return 4;
  }

