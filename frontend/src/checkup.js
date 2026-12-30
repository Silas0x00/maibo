  // ---------- 一键体检（0.4.0） ----------

  function healthLevelClass(level) {
    return level === 'action' ? 'action' : (level === 'notice' ? 'notice' : 'ok');
  }

  function loadHealthCheck() {
    state.healthLoading = true;
    state.healthError = '';
    var token = ++healthToken;
    if (state.healthOpen) renderHealth();
    api('api/healthcheck', { timeout: 20000 }).then(function (res) {
      if (token !== healthToken) return;
      state.healthLoading = false;
      state.health = res;
      state.healthAt = Date.now();
      state.healthError = '';
      if (state.healthOpen) renderHealth();
      if (res && res.loading && state.healthOpen) {
        setTimeout(function () {
          if (token === healthToken && state.healthOpen) loadHealthCheck();
        }, 1500);
      }
    }).catch(function (err) {
      if (token !== healthToken) return;
      state.healthLoading = false;
      state.healthError = (err && err.message) || '请求失败';
      if (state.healthOpen) renderHealth();
    });
  }

