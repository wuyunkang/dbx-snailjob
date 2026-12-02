(() => {
  'use strict';
  const {
    sections,
    views,
    fields,
    fieldNames,
    enums,
    words,
    display,
    idList,
    selectionParams,
    recipientBody,
    summaryCards,
    lineRows,
    runBatch
  } = window.SnailOperations;
  const esc = (v) =>
    String(v ?? '').replace(
      /[<>&"']/g,
      (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' })[c]
    );
  const label = (k) => fieldNames[k] || k;
  const opts = (pairs, value, blank) =>
    (blank ? '<option value="">' + esc(blank) + '</option>' : '') +
    pairs
      .map(
        ([v, t]) =>
          '<option value="' +
          esc(v) +
          '"' +
          (String(value) === String(v) ? ' selected' : '') +
          '>' +
          esc(t) +
          '</option>'
      )
      .join('');
  const button = (id, title, variant = '') =>
    '<button type="button" class="button ' + variant + '" data-op="' + id + '">' + esc(title) + '</button>';
  const statusTones = {
    retryStatus: ['active', 'success', 'danger', 'warning'],
    taskStatus: { 1: 'warning', 2: 'active', 3: 'success', 4: 'danger', 5: 'muted', 6: 'muted' },
    sceneStatus: ['muted', 'success'],
    notifyStatus: ['muted', 'success'],
    serverNodeStatus: { 1: 'success', 2: 'muted' },
    receipt: { 已受理: 'success', 失败: 'danger', 未确认: 'warning', 未提交: 'muted', 未处理: 'muted' }
  };
  const statusText = (key, value, text) => {
    const tones = Object.hasOwn(statusTones, key) ? statusTones[key] : null;
    const tone = tones && Object.hasOwn(tones, value) ? tones[value] : null;
    return typeof tone === 'string' ? '<span class="ops-status ' + tone + '">' + esc(text) + '</span>' : esc(text);
  };
  const numeric = new Set(
    words(
      'sceneStatus maxRetryCount backOff routeKey blockStrategy executorTimeout deadlineRequest cbStatus cbTriggerType cbMaxCount notifyType systemTaskType notifyScene notifyStatus notifyThreshold rateLimiterStatus rateLimiterThreshold retryStatus serverNodeStatus contentType targetStatus'
    )
  );
  const defaults = {
    sceneStatus: 1,
    maxRetryCount: 5,
    backOff: 1,
    routeKey: 4,
    blockStrategy: 1,
    executorTimeout: 30,
    deadlineRequest: 60000,
    cbStatus: 0,
    cbTriggerType: 1,
    cbMaxCount: 1,
    notifyStatus: 1,
    notifyType: 1,
    systemTaskType: 1,
    notifyScene: 1,
    rateLimiterStatus: 0,
    rateLimiterThreshold: 0,
    notifyThreshold: 1,
    retryStatus: 0,
    serializerName: 'jackson'
  };
  const required = new Set(
    words(
      'groupName sceneName executorName serializerName idempotentId retryStatus sceneStatus maxRetryCount backOff routeKey blockStrategy deadlineRequest executorTimeout cbTriggerType cbMaxCount cbStatus notifyName systemTaskType recipientIds notifyStatus notifyScene rateLimiterStatus recipientName notifyType content'
    )
  );
  const seriesNames = { retry: '业务重试', job: '调度任务', workflow: '工作流' };
  const periods = { DAY: '当天', WEEK: '近一周', MONTH: '近一月', YEAR: '今年' };
  const notifyScenes = {
    1: {
      1: '场景重试次数超过阈值',
      2: '场景重试失败数超过阈值',
      3: '客户端上报失败',
      4: '客户端组件异常',
      5: '任务重试失败',
      6: '进入死信队列',
      7: '无可用客户端'
    },
    2: {
      1: '场景重试次数超过阈值',
      2: '场景重试失败数超过阈值',
      3: '客户端上报失败',
      4: '客户端组件异常',
      5: '任务重试失败',
      6: '进入死信队列',
      7: '无可用客户端'
    },
    3: { 1: '任务执行失败', 2: '客户端执行失败', 3: '无可用客户端' },
    4: { 100: '工作流执行失败' }
  };
  function summary(data) {
    const cards = summaryCards(data)
      .map(
        (c) =>
          '<div class="ops-metric"><span>' + esc(c.label) + '</span><b>' + esc(c.value ?? '—') + '</b></div>'
      )
      .join('');
    const tab = (name, obj) =>
      '<section><h3>' +
      name +
      '</h3><dl>' +
      Object.entries({
        successNum: '成功',
        failNum: '失败',
        cancelNum: '取消',
        stopNum: '停止',
        successRate: '成功率'
      })
        .map(([k, l]) => '<dt>' + l + '</dt><dd>' + esc(obj?.[k] ?? '—') + '</dd>')
        .join('') +
      '</dl></section>';
    return (
      '<div class="ops-metrics">' +
      cards +
      '</div><div class="ops-overview">' +
      tab('调度任务', data.jobTask) +
      tab('工作流', data.workFlowTask) +
      '<section><h3>业务重试</h3><dl>' +
      Object.entries({
        totalNum: '任务数',
        finishNum: '已完成',
        maxCountNum: '已达上限',
        suspendNum: '已暂停'
      })
        .map(([k, v]) => '<dt>' + v + '</dt><dd>' + esc(data.retryTask?.[k] ?? '—') + '</dd>')
        .join('') +
      '</dl></section></div>'
    );
  }
  function trends(data, series) {
    const points = lineRows(data, series);
    const executions = data.metric === 'retryExecutions';
    const totals = series === 'retry' && !executions;
    if (!points.length) return '<p class="ops-empty">所选周期暂无统计</p>';
    const max = Math.max(1, ...points.map((x) => Number(x.success || 0) + Number(x.failed || 0)));
    const bars = points
      .map(
        (pt) =>
          '<div class="ops-bar" title="' +
          esc(
            pt.time +
              ' · 成功 ' +
              (pt.success ?? '—') +
              ' · ' +
              (totals ? '已达上限' : '失败') +
              ' ' +
              (pt.failed ?? '—')
          ) +
          '"><i class="ops-fail" style="height:' +
          (100 * Number(pt.failed || 0)) / max +
          '%"></i><i class="ops-success" style="height:' +
          (100 * Number(pt.success || 0)) / max +
          '%"></i></div>'
      )
      .join('');
    const table = (cols, rows) =>
      '<div class="ops-scroll"><table><thead><tr>' +
      cols.map((x) => '<th>' + esc(x) + '</th>').join('') +
      '</tr></thead><tbody>' +
      rows.map((r) => '<tr>' + r.map((x) => '<td>' + esc(x ?? '—') + '</td>').join('') + '</tr>').join('') +
      '</tbody></table></div>';
    const ranks = data.rankList || [];
    const perGroup = data.taskList?.data || data.taskList?.records || [];
    return (
      '<section class="ops-chart">' +
      (executions
        ? '<p class="ops-scope">按当前分组的执行记录统计 · ' +
          esc(data.start) +
          ' 至 ' +
          esc(data.end) +
          '</p>'
        : '') +
      '<div class="ops-legend"><h3>' +
      esc(executions ? '重试执行记录' : seriesNames[series]) +
      '</h3><span>成功</span><span>' +
      (totals ? '已达上限' : '失败') +
      '</span></div><div class="ops-bars" role="img" aria-label="执行结果趋势">' +
      bars +
      '</div><div class="ops-axis"><span>' +
      esc(points[0].time) +
      '</span><span>' +
      esc(points.at(-1).time) +
      '</span></div></section><details class="ops-section"><summary>趋势明细</summary>' +
      table(
        ['时间', '成功', totals ? '已达上限' : '失败', totals ? '暂停' : '停止'],
        points.map((pt) => [pt.time, pt.success, pt.failed, pt.stopped])
      ) +
      '</details>' +
      (ranks.length
        ? '<section class="ops-section"><h3>任务排行</h3>' +
          table(
            ['名称', '数量'],
            ranks.map((x) => [x.name, x.total])
          ) +
          '</section>'
        : '') +
      (perGroup.length
        ? '<section class="ops-section"><h3>分组统计</h3>' +
          table(
            ['分组', '运行', '总量'],
            perGroup.map((x) => [x.groupName, x.run, x.total])
          ) +
          '</section>'
        : '')
    );
  }

  function mount(section, root, ctx) {
    const scope = ctx.scope || {};
    const memory = ctx.memory || {};
    const readonly = scope.readOnly !== false;
    const localGroup = scope.groupName || '';
    let current = sections[section].includes(memory.view) ? memory.view : sections[section][0];
    let disposed = false,
      seq = 0,
      dialogSeq = 0,
      selected = new Set(),
      rows = [],
      total = 0,
      data = null,
      writing = false,
      result = '',
      busy = true,
      error = '';
    memory.pages ||= {};
    const state = () => (memory.pages[current] ||= { page: 1, size: 20, filters: {} });
    const alive = () => !disposed && (!ctx.active || ctx.active());
    const call = (name, params = {}) => ctx.call(name, params);
    const el = document.createElement('section');
    el.className = 'ops';
    root.replaceChildren(el);
    el.innerHTML =
      '<nav class="ops-nav" aria-label="业务导航"></nav><div class="ops-notice" role="status"></div><form class="ops-filters" aria-label="查询条件"></form><div class="ops-actions"></div><div class="ops-result" aria-live="polite"></div><footer class="ops-pager"></footer><dialog class="ops-dialog"></dialog>';
    const at = (sel) => el.querySelector(sel),
      dialog = at('dialog');
    const groups = (scope.groups || [])
      .map((g) => (typeof g === 'string' ? g : g.groupName || g.name))
      .filter(Boolean);
    function renderNav() {
      at('.ops-nav').innerHTML = sections[section]
        .map(
          (v) =>
            '<button type="button" data-ops-view="' +
            v +
            '"' +
            (v === current ? ' aria-current="page"' : '') +
            '>' +
            esc(views[v].title) +
            '</button>'
        )
        .join('');
    }
    function filterControl(k, value) {
      const name = label(k);
      let input;
      if (enums[k])
        input = '<select name="' + k + '">' + opts(Object.entries(enums[k]), value, '全部') + '</select>';
      else if (k === 'groupName' && groups.length)
        input =
          '<select name="' +
          k +
          '">' +
          opts(
            groups.map((g) => [g, g]),
            value,
            '全部分组'
          ) +
          '</select>';
      else
        input =
          '<input name="' +
          k +
          '" value="' +
          esc(value || '') +
          '" type="' +
          (['beginDate', 'endDate'].includes(k) ? 'datetime-local' : 'search') +
          '" autocomplete="off">';
      return '<label>' + esc(name) + input + '</label>';
    }
    function filterControls() {
      const st = state(),
        v = views[current];
      let html = '';
      if (current === 'summary') html = '<span class="ops-scope">命名空间统计</span>';
      if (current === 'trends') {
        html =
          '<label>统计对象<select name="series">' +
          opts(Object.entries(seriesNames), st.filters.series || 'retry') +
          '</select></label><label>周期<select name="period">' +
          opts(Object.entries(periods), st.filters.period || 'WEEK') +
          '</select></label>';
      } else if (current !== 'summary') {
        html = words(v.filters)
          .map((k) => filterControl(k, st.filters[k]))
          .join('');
      }

      at('.ops-filters').innerHTML =
        html +
        '<button class="button" type="submit">' +
        (html && current !== 'summary' ? '查询' : '刷新') +
        '</button>';
    }
    function statusMessage(msg = '', failure = false) {
      const n = at('.ops-notice');
      n.textContent = msg;
      n.classList.toggle('error', failure);
      n.hidden = !msg;
    }
    function marked() {
      return rows.filter((r) => selected.has(String(r.id)));
    }
    function actionButtons() {
      const v = views[current],
        a = [];
      const n = selected.size;
      if (v.create && !readonly)
        a.push(
          button(
            'new',
            '新建' + { scenes: '场景', rules: '规则', recipients: '接收人', retries: '重试任务' }[current],
            'primary'
          )
        );
      if (current === 'retries' && !readonly) {
        a.push(button('parse', '从异常日志创建'));
        a.push(button('bulk-state', '按条件变更状态'));
      }
      if ((current === 'scenes' || current === 'recipients') && !readonly) a.push(button('import', '导入'));
      if (current === 'nodes') a.push(button('buckets', '消费分桶'));
      if (n) {
        a.push('<span class="ops-count">已选本页 ' + n + ' 项</span>');
        if (n === 1) a.push(button('detail', '查看详情'));
        if (!readonly) {
          if (v.edit && n === 1) a.push(button('edit', '编辑'));
          if (v.enable && n === 1)
            a.push(
              button(
                'toggle',
                Number(marked()[0]?.[current === 'scenes' ? 'sceneStatus' : 'notifyStatus']) === 1
                  ? '停用'
                  : '启用'
              )
            );
          if (current === 'deadLetters') a.push(button('rollback', '回滚重试'));
          if (current === 'retries') {
            a.push(button('trigger', '立即重试'), button('executor', '修改执行器'));
            if (n === 1) a.push(button('state', '变更状态'));
          }
          if (current === 'retryExecutions' && n === 1) a.push(button('stop', '停止执行'));
          if (current === 'nodes' && n === 1 && Number(marked()[0]?.nodeType) === 1)
            a.push(button('node-state', '节点上下线'), button('labels', '编辑标签'));
          if (v.remove) a.push(button('delete', '删除'));
        }
        if (current === 'scenes' || current === 'recipients')
          a.push(button('export', current === 'recipients' ? '导出脱敏清单' : '导出'));
        if (current === 'retryExecutions' && n === 1) a.push(button('log', '执行日志'));
      }
      at('.ops-actions').innerHTML = a.join('');
      at('.ops-actions').hidden = !a.length;
    }
    function renderList() {
      const cols = words(views[current].cols);
      const header =
        '<tr><th class="ops-check"><input type="checkbox" aria-label="选择本页" data-all ' +
        (rows.length && rows.every((r) => selected.has(String(r.id))) ? 'checked' : '') +
        '></th>' +
        cols.map((k) => '<th>' + esc(label(k)) + '</th>').join('') +
        '</tr>';
      const body = rows
        .map(
          (r, i) =>
            '<tr><td class="ops-check"><input type="checkbox" aria-label="选择 ' +
            esc(r.id) +
            '" data-row="' +
            i +
            '" ' +
            (selected.has(String(r.id)) ? 'checked' : '') +
            '></td>' +
            cols
              .map((k, j) => {
                const value = display(k, r[k]);
                return (
                  '<td title="' +
                  esc(value) +
                  '">' +
                  (j === 0
                    ? '<button type="button" data-open="' +
                      i +
                      '" class="ops-link">' +
                      esc(value === '—' ? '#' + r.id : value) +
                      '</button>' +
                      (k === 'id' ? '' : '<small>#' + esc(r.id) + '</small>')
                    : statusText(k, r[k], value)) +
                  '</td>'
                );
              })
              .join('') +
            '</tr>'
        )
        .join('');
      return (
        '<div class="ops-scroll"><table><thead>' +
        header +
        '</thead><tbody>' +
        body +
        '</tbody></table></div>'
      );
    }
    function render() {
      if (!alive()) return;
      renderNav();
      actionButtons();
      const panel = at('.ops-result'),
        p = at('.ops-pager'),
        st = state();
      if (busy) panel.innerHTML = '<p class="ops-empty">正在读取…</p>';
      else if (error)
        panel.innerHTML =
          '<div class="ops-empty" role="alert"><strong>读取失败</strong><p>' +
          esc(error) +
          '</p>' +
          button('refresh', '重新读取') +
          '</div>';
      else if (current === 'summary') panel.innerHTML = summary(data || {});
      else if (current === 'trends') panel.innerHTML = trends(data || {}, st.filters.series || 'retry');
      else if (!rows.length) panel.innerHTML = '<p class="ops-empty">没有符合条件的记录</p>';
      else panel.innerHTML = renderList();
      if (busy || error || ['summary', 'trends'].includes(current)) {
        p.hidden = true;
      } else {
        const pages = Math.max(1, Math.ceil(total / st.size));
        p.hidden = false;
        p.innerHTML =
          '<span>共 ' +
          esc(total) +
          ' 条</span><label>每页 <select data-size>' +
          opts(
            [20, 50, 100].map((v) => [v, v]),
            st.size
          ) +
          '</select></label><button type="button" class="button" data-op="prev" ' +
          (st.page <= 1 ? 'disabled' : '') +
          '>上一页</button><span>' +
          st.page +
          ' / ' +
          pages +
          '</span><button type="button" class="button" data-op="next" ' +
          (st.page >= pages ? 'disabled' : '') +
          '>下一页</button>';
      }
    }
    async function load() {
      const ticket = ++seq,
        st = state();
      busy = true;
      error = '';
      rows = [];
      selected.clear();
      render();
      let p = { ...st.filters, page: st.page, size: st.size };
      if (localGroup && !['summary', 'recipients'].includes(current)) p.groupName = localGroup;
      if (current === 'summary') p = {};
      if (current === 'trends') {
        p.series ||= 'retry';
        p.period ||= 'WEEK';
      }
      try {
        const value = await call(current, p);
        if (ticket !== seq || !alive()) return;
        data = value;
        rows = value?.items || [];
        total = Number(value?.total || 0);
        if (
          current !== 'summary' &&
          current !== 'trends' &&
          st.page > Math.max(1, Math.ceil(total / st.size))
        ) {
          st.page = Math.max(1, Math.ceil(total / st.size));
          return load();
        }
      } catch (e) {
        if (ticket === seq) error = e.message || String(e);
      }
      if (ticket === seq) {
        busy = false;
        render();
      }
    }
    let submit = null,
      interact = null;
    function close() {
      if (writing) return;
      ++dialogSeq;
      if (dialog.open) dialog.close();
      dialog.replaceChildren();
      submit = null;
      interact = null;
    }
    function modal(title, body, accept = '', save = null, extra = null) {
      if (!alive()) return;
      ++dialogSeq;
      submit = save;
      interact = extra;
      dialog.innerHTML =
        '<form class="ops-form"><header><h2>' +
        esc(title) +
        '</h2><button data-op="close" class="icon-button" type="button" aria-label="关闭">×</button></header><div class="ops-dialog-body">' +
        body +
        '</div><div class="ops-form-error" role="alert"></div><footer>' +
        button('close', accept ? '取消' : '关闭') +
        (accept ? '<button class="button primary" type="submit">' + esc(accept) + '</button>' : '') +
        '</footer></form>';
      if (!dialog.open) dialog.showModal();
    }
    function detailRows(record) {
      return (
        '<dl class="ops-dl">' +
        Object.entries(record)
          .filter(
            ([k, v]) => v !== null && v !== '' && !['children', 'responseVO', 'notifyAttribute'].includes(k)
          )
          .map(([k, v]) => '<dt>' + esc(label(k)) + '</dt><dd>' + statusText(k, v, display(k, v)) + '</dd>')
          .join('') +
        '</dl>'
      );
    }
    const keyTitle = (r) => r.sceneName || r.notifyName || r.recipientName || r.bizNo || r.hostId || r.id;
    function ctxText(list) {
      const group = list[0]?.groupName || localGroup;
      return (
        '<p class="ops-scope">命名空间 ' + esc(scope.namespaceId) + (group ? ' · ' + esc(group) : '') + '</p>'
      );
    }
    function batchReport(title, results) {
      const count = results.filter((x) => x.state === '已受理').length;
      const lines = results
        .map(
          (x) =>
            '<tr><td>' +
            esc(x.id) +
            '</td><td>' +
            statusText('receipt', x.state, x.state) +
            '</td><td>' +
            esc(x.message || '—') +
            '</td></tr>'
        )
        .join('');
      modal(
        title + '结果',
        '<p>共 ' +
          results.length +
          ' 项，已受理 ' +
          count +
          ' 项。</p><div class="ops-scroll"><table><thead><tr><th>记录 ID</th><th>回执</th><th>服务端信息</th></tr></thead><tbody>' +
          lines +
          '</tbody></table></div>'
      );
    }
    async function confirmed(title, method, params, targets = [], suffix = '') {
      const idList = targets
        .map((r) => '<li>' + esc(keyTitle(r)) + ' <small>#' + esc(r.id) + '</small></li>')
        .join('');
      modal(
        title,
        ctxText(targets) +
          (targets.length
            ? '<details ' +
              (targets.length <= 8 ? 'open' : '') +
              '><summary>影响 ' +
              targets.length +
              ' 项</summary><ul>' +
              idList +
              '</ul></details>'
            : '') +
          suffix,
        '确认' + title,
        async () => {
          if (writing) return;
          writing = true;
          dialog.querySelectorAll('button').forEach((b) => (b.disabled = true));
          if (targets.length > 1 && Array.isArray(params.ids)) {
            const button = dialog.querySelector('[type="submit"]');
            const results = await runBatch(
              targets,
              (r) => call(method, { ...params, ids: [String(r.id)], confirmed: true }),
              alive,
              (n, total) => {
                if (alive()) button.textContent = '提交中 ' + n + ' / ' + total;
              }
            );
            writing = false;
            if (alive()) {
              close();
              await load();
              batchReport(title, results);
            }
            return;
          }
          let ok = false;
          try {
            const r = await call(method, { ...params, confirmed: true });
            ok = true;
            result = typeof r === 'number' && r >= 0 ? '操作已受理，服务端返回 ' + r + '。' : '操作已受理。';
          } catch (e) {
            result = e.message || String(e);
          } finally {
            writing = false;
            if (alive()) {
              close();
              statusMessage(result, !ok);
              await load();
            }
          }
        }
      );
      if (method.endsWith('Delete') || method === 'executionStop') {
        dialog.querySelector('[type="submit"]')?.classList.add('ops-danger');
      }
    }
    function field(k, value, setup = {}) {
      const l = label(k);
      const req = (setup.required ?? required.has(k)) ? ' required' : '';
      const attrs = ' name="' + k + '"' + req + (setup.disabled ? ' disabled' : '');
      let ctl;
      const choices = setup.choices || enums[k];
      if (choices) {
        ctl = '<select' + attrs + '>' + opts(Object.entries(choices), value) + '</select>';
      } else if (k === 'groupName' && groups.length) {
        ctl =
          '<select' +
          attrs +
          '>' +
          opts(
            groups.map((g) => [g, g]),
            value,
            '选择分组'
          ) +
          '</select>';
      } else if (['argsStr', 'extAttrs', 'labels', 'description', 'content', 'ats', 'tos'].includes(k)) {
        ctl =
          '<textarea rows="' +
          (k === 'content' ? 7 : 2) +
          '"' +
          attrs +
          '>' +
          esc(typeof value === 'object' ? JSON.stringify(value) : value || '') +
          '</textarea>';
      } else {
        const type = setup.secret ? 'password' : numeric.has(k) ? 'number' : 'text';
        ctl =
          '<input type="' +
          type +
          '"' +
          attrs +
          ' ' +
          (setup.secret ? 'autocomplete="new-password"' : 'autocomplete="off"') +
          ' value="' +
          esc(Array.isArray(value) ? value.join(',') : (value ?? '')) +
          '">';
      }
      return '<label class="ops-field">' + esc(l) + ctl + '</label>';
    }
    const recordFields = (form, keys) => {
      const out = {};
      for (const k of words(keys)) {
        const input = form.elements.namedItem(k);
        if (!input) continue;
        const v = input.value;
        if (v === '') {
          if (
            [
              'description',
              'triggerInterval',
              'cbTriggerInterval',
              'argsStr',
              'extAttrs',
              'labels',
              'bizNo',
              'executorName'
            ].includes(k)
          )
            out[k] = '';
          continue;
        }
        out[k] = ['notifyIds', 'recipientIds'].includes(k) ? idList(v) : numeric.has(k) ? Number(v) : v;
      }
      return out;
    };
    function channelFields(type, edit) {
      const title = edit ? '替换渠道配置' : '渠道配置';
      const items =
        Number(type) === 2
          ? [field('tos', '', { required: !edit })]
          : [
              field('webhookUrl', '', { secret: true, required: !edit }),
              ...(Number(type) === 5
                ? [
                    field('contentType', 1, { choices: { 1: 'JSON', 2: '表单' } }),
                    field('secret', '', { secret: true })
                  ]
                : [field('ats', '')])
            ];
      return (
        '<fieldset><legend>' +
        title +
        '</legend>' +
        (edit ? '<p>留空保留当前配置；更换渠道时需填写新配置。</p>' : '') +
        items.join('') +
        '</fieldset>'
      );
    }
    function editForm(record) {
      const isEdit = !!record,
        source = record || {},
        v = views[current];
      const kind = { scenes: 'scene', retries: 'retry', rules: 'rule', recipients: 'recipient' }[current];
      const keys = fields[kind];
      const row = { ...defaults, groupName: localGroup || state().filters.groupName || groups[0], ...source };
      const html = words(keys)
        .map((k) => {
          let out = field(k, row[k], {
            disabled:
              (!!localGroup && k === 'groupName') || (isEdit && ['groupName', 'sceneName'].includes(k)),
            ...(k === 'notifyScene' ? { choices: notifyScenes[row.systemTaskType] || notifyScenes[1] } : {})
          });
          if (k === 'notifyIds' || k === 'recipientIds')
            out +=
              '<div class="ops-field"><label>选择' +
              (k === 'notifyIds' ? '告警规则' : '接收人') +
              '<select data-lookup="' +
              k +
              '"><option value="">加载中…</option></select></label></div>';
          return out;
        })
        .join('');
      const title =
        (isEdit ? '编辑' : '新建') +
        { scene: '重试场景', retry: '重试任务', rule: '告警规则', recipient: '接收人' }[kind];
      modal(
        title,
        '<div class="ops-fields">' +
          html +
          '</div>' +
          (kind === 'recipient'
            ? '<div data-channel>' + channelFields(row.notifyType, isEdit) + '</div>'
            : '') +
          (kind === 'retry' ? button('generate', '根据参数生成幂等 ID') : ''),
        '下一步',
        async (form) => {
          let body = recordFields(form, keys);
          if (kind === 'recipient') {
            let channel = recordFields(form, 'webhookUrl secret contentType tos ats');
            if (isEdit && !channel.webhookUrl && !channel.secret && !channel.ats && !channel.tos) {
              channel = {};
            }
            body = recipientBody(body, channel, isEdit);
          }
          const p = { payload: body };
          if (isEdit) p.id = String(source.id);
          if (body.groupName) p.groupName = body.groupName;
          await confirmed(
            title,
            isEdit ? v.edit : v.create,
            p,
            isEdit ? [source] : [],
            isEdit
              ? ''
              : '<p>' +
                  esc(body.sceneName || body.notifyName || body.recipientName || body.idempotentId) +
                  '</p>'
          );
        },
        async (name, form) => {
          if (name === 'groupName' && kind === 'scene') await lookups();
          if (name === 'notifyType') {
            dialog.querySelector('[data-channel]').innerHTML = channelFields(
              form.elements.notifyType.value,
              isEdit
            );
          }
          if (name === 'systemTaskType') {
            const m = form.elements.notifyScene;
            m.innerHTML = opts(
              Object.entries(notifyScenes[form.elements.systemTaskType.value] || notifyScenes[1]),
              ''
            );
            m.selectedIndex = 0;
          }
          if (name === 'generate') {
            const q = recordFields(form, 'groupName sceneName argsStr executorName serializerName');
            if (!q.groupName || !q.sceneName || !q.executorName) throw Error('请先填写分组、场景和执行器');
            const ticket = dialogSeq;
            const value = await call('retryKey', { groupName: q.groupName, payload: q });
            if (alive() && ticket === dialogSeq)
              form.elements.idempotentId.value = String(value?.data ?? value);
          }
        }
      );
      async function lookups() {
        const select = dialog.querySelector('[data-lookup]');
        if (!select) return;
        const scopeAtRequest = dialogSeq;
        const form = dialog.querySelector('form');
        const sourceGroup = form.elements.groupName?.value;
        const rules = select.dataset.lookup === 'notifyIds';
        try {
          const response = await call(rules ? 'rules' : 'recipients', {
            page: 1,
            size: 100,
            ...(rules ? { groupName: sourceGroup, systemTaskType: 1 } : {})
          });
          if (dialogSeq !== scopeAtRequest || !alive() || sourceGroup !== form.elements.groupName?.value)
            return;
          select.innerHTML = opts(
            response.items.map((x) => [x.id, (x.notifyName || x.recipientName) + ' · #' + x.id]),
            '',
            response.total > 100 ? '前 100 项，亦可直接输入 ID' : '选择以追加'
          );
        } catch {
          if (alive() && dialogSeq === scopeAtRequest) select.innerHTML = '<option>可直接输入 ID</option>';
        }
      }
      lookups();
    }
    function log(row) {
      if (!ctx.log) throw Error('当前宿主无法打开日志');
      return ctx.log({
        scene: 'retry',
        groupName: row.groupName,
        retryId: String(row.retryId),
        retryTaskId: String(row.id)
      });
    }
    async function openRow(row, edit = false) {
      const v = views[current];
      if (!v.detail) {
        if (edit) editForm(row);
        else modal(v.title, detailRows(row));
        return;
      }
      modal('读取详情', '<p>正在读取…</p>');
      const ticket = dialogSeq;
      try {
        const value = await call(v.detail, { id: String(row.id), groupName: row.groupName });
        if (!alive() || ticket !== dialogSeq) return;
        if (edit) {
          editForm(value);
          return;
        }
        let more = '';
        if (current === 'retries') more += button('related', '执行记录');
        if (current === 'retryExecutions') more += button('detail-log', '执行日志');
        if (value.responseVO)
          more += '<details><summary>关联重试任务</summary>' + detailRows(value.responseVO) + '</details>';
        if (Array.isArray(row.children) && row.children.length)
          more += '<h3>回调任务</h3>' + row.children.map((ch) => detailRows(ch)).join('');
        modal(v.title + '详情', detailRows(value) + more, '', null, async (name) => {
          if (name === 'detail-log') await log(row);
          if (name === 'related') {
            close();
            current = 'retryExecutions';
            state().filters = { retryId: String(row.id) };
            state().page = 1;
            memory.view = current;
            filterControls();
            await load();
          }
        });
      } catch (e) {
        if (alive() && ticket === dialogSeq) modal('读取失败', '<p>' + esc(e.message) + '</p>');
      }
    }
    async function action(name) {
      const batch = marked(),
        row = batch[0],
        v = views[current],
        st = state();
      const group = row?.groupName || localGroup || st.filters.groupName;
      const batchParams = () => selectionParams(batch, current !== 'recipients');
      const one = () => ({ id: String(row.id), groupName: group });
      if (name === 'close') {
        close();
        return;
      }
      if (name === 'refresh') {
        await load();
        return;
      }
      if (name === 'prev' || name === 'next') {
        st.page += name === 'next' ? 1 : -1;
        await load();
        return;
      }
      if (name === 'new') {
        editForm();
        return;
      }
      if (name === 'edit' || name === 'detail') {
        await openRow(row, name === 'edit');
        return;
      }
      if (name === 'log') {
        await log(row);
        return;
      }
      if (name === 'delete') {
        await confirmed('删除', v.remove, batchParams(), batch);
        return;
      }
      if (name === 'trigger' || name === 'rollback') {
        await confirmed(
          name === 'trigger' ? '立即重试' : '回滚死信',
          name === 'trigger' ? 'retryTrigger' : 'deadRollback',
          batchParams(),
          batch
        );
        return;
      }
      if (name === 'stop') {
        await confirmed('停止执行', 'executionStop', one(), batch);
        return;
      }
      if (name === 'toggle') {
        const next = Number(row[current === 'scenes' ? 'sceneStatus' : 'notifyStatus']) === 1 ? 0 : 1;
        await confirmed(next ? '启用' : '停用', v.enable, { ...one(), status: next }, batch);
        return;
      }
      if (name === 'import') {
        const content = await ctx.files.read();
        if (!content || !alive()) return;
        const a = JSON.parse(content);
        if (!Array.isArray(a) || !a.length) throw Error('请选择包含记录的 JSON 数组');
        await confirmed(
          '导入',
          current === 'recipients' ? 'recipientImport' : 'sceneImport',
          { content },
          [],
          '<p>文件包含 ' + a.length + ' 条记录。</p>'
        );
        return;
      }
      if (name === 'export') {
        const raw = await call(current === 'recipients' ? 'recipientExport' : 'sceneExport', batchParams());
        if (!alive()) return;
        await ctx.files.save(
          (current === 'recipients' ? '接收人-脱敏' : '重试场景') + '.json',
          typeof raw === 'string' ? raw : JSON.stringify(raw, null, 2)
        );
        return;
      }
      if (name === 'buckets') {
        const xs = await call('buckets', {});
        if (alive()) modal('服务端消费分桶', '<p>' + esc((xs || []).join('、') || '暂无分桶') + '</p>');
        return;
      }
      if (name === 'state' || name === 'node-state') {
        const retry = name === 'state',
          k = retry ? 'retryStatus' : 'serverNodeStatus';
        modal(
          retry ? '变更重试状态' : '节点上下线',
          field(k, retry ? Number(row.retryStatus) : 1),
          '下一步',
          (f) =>
            confirmed(
              retry ? '变更状态' : '修改节点状态',
              retry ? 'retryStatus' : 'nodeStatus',
              { ...one(), [k]: Number(f.elements[k].value) },
              batch,
              '<p>目标状态：' + esc(display(k, f.elements[k].value)) + '</p>'
            )
        );
        return;
      }
      if (name === 'labels') {
        let initial = {};
        try {
          initial = typeof row.labels === 'string' ? JSON.parse(row.labels) : { ...row.labels };
          delete initial.state;
        } catch {}
        modal('编辑节点标签', field('labels', initial), '下一步', (f) => {
          const payload = JSON.parse(f.elements.labels.value || '{}');
          if (!payload || Array.isArray(payload) || typeof payload !== 'object')
            throw Error('标签必须是 JSON 对象');
          return confirmed('保存标签', 'nodeLabels', { ...one(), payload }, batch);
        });
        return;
      }
      if (name === 'executor') {
        modal(
          '批量修改执行器',
          field('executorName', '') + field('retryStatus', row.retryStatus),
          '下一步',
          (f) =>
            confirmed(
              '修改执行器',
              'retryExecutor',
              { ...batchParams(), ...recordFields(f, 'executorName retryStatus') },
              batch
            )
        );
        return;
      }
      if (name === 'parse') {
        modal(
          '从异常日志创建重试任务',
          field('groupName', group || groups[0], { disabled: !!localGroup }) +
            field('retryStatus', 3) +
            field('content', ''),
          '下一步',
          (f) => confirmed('解析并创建', 'retryParse', recordFields(f, 'groupName retryStatus content'))
        );
        return;
      }
      if (name === 'bulk-state') {
        modal(
          '按条件批量变更状态',
          field('groupName', group || groups[0], { disabled: !!localGroup }) +
            field('sceneName', st.filters.sceneName) +
            field('retryStatus', st.filters.retryStatus ?? 0) +
            field('targetStatus', 3, { choices: enums.retryStatus }) +
            field('bizNo', st.filters.bizNo) +
            field('idempotentId', st.filters.idempotentId, { required: false }),
          '查看影响范围',
          async (f) => {
            const q = recordFields(f, 'groupName sceneName retryStatus bizNo idempotentId');
            if (!q.bizNo) delete q.bizNo;
            const next = Number(f.elements.targetStatus.value);
            if (next === q.retryStatus) throw Error('请选择不同的目标状态');
            const ticket = dialogSeq;
            const matched = await call('retries', { ...q, page: 1, size: 1 });
            if (!alive() || ticket !== dialogSeq) return;
            if (!matched.total) throw Error('没有匹配任务');
            await confirmed(
              '批量变更状态',
              'retryBulkStatus',
              { ...q, targetStatus: next, expectedCount: matched.total },
              [],
              '<p>' +
                esc(q.groupName) +
                ' / ' +
                esc(q.sceneName) +
                ' · 匹配 ' +
                esc(matched.total) +
                ' 项 · ' +
                esc(display('retryStatus', q.retryStatus)) +
                ' → ' +
                esc(display('retryStatus', next)) +
                '</p>'
            );
          }
        );
      }
    }
    const report = (e) => {
      if (!alive()) return;
      if (dialog.open) {
        dialog.querySelector('.ops-form-error').textContent = e.message || String(e);
      } else statusMessage(e.message || String(e), true);
    };
    el.addEventListener('click', async (e) => {
      const target = e.target.closest('button');
      if (!target || writing) return;
      try {
        if (target.dataset.opsView) {
          if (target.dataset.opsView === current) return;
          close();
          current = target.dataset.opsView;
          memory.view = current;
          statusMessage('');
          filterControls();
          await load();
          return;
        }
        if (target.dataset.open != null) {
          await openRow(rows[Number(target.dataset.open)]);
          return;
        }
        if (target.dataset.op) {
          if (dialog.contains(target) && interact && target.dataset.op !== 'close') {
            await interact(target.dataset.op, dialog.querySelector('form'));
            return;
          }
          await action(target.dataset.op);
        }
      } catch (e) {
        report(e);
      }
    });
    el.addEventListener('change', async (e) => {
      try {
        const x = e.target;
        if (x.dataset.lookup && x.value) {
          const input = dialog.querySelector('form').elements[x.dataset.lookup];
          input.value = [...new Set([...idList(input.value), x.value])].join(', ');
          x.selectedIndex = 0;
          return;
        }
        if (dialog.contains(x) && interact) {
          await interact(x.name, dialog.querySelector('form'));
          return;
        }
        if (x.matches('[data-all]')) {
          selected = x.checked ? new Set(rows.map((r) => String(r.id))) : new Set();
          el.querySelectorAll('[data-row]').forEach((i) => {
            i.checked = x.checked;
          });
          actionButtons();
          return;
        }
        if (x.dataset.row !== undefined) {
          const id = String(rows[Number(x.dataset.row)].id);
          if (x.checked) selected.add(id);
          else selected.delete(id);
          const all = el.querySelector('[data-all]');
          all.checked = selected.size === rows.length;
          all.indeterminate = selected.size > 0 && !all.checked;
          actionButtons();
          return;
        }
        if (x.matches('[data-size]')) {
          state().page = 1;
          state().size = Number(x.value);
          await load();
        }
      } catch (e) {
        report(e);
      }
    });
    el.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        if (dialog.contains(e.target)) {
          if (submit && !writing) await submit(e.target);
          return;
        }
        const f = {};
        for (const [k, v] of new FormData(e.target)) {
          if (String(v).trim() !== '') f[k] = enums[k] ? Number(v) : String(v).trim();
        }
        state().filters = f;
        state().page = 1;
        await load();
      } catch (e) {
        report(e);
      }
    });
    dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      close();
    });
    filterControls();
    load();
    function cleanup() {
      disposed = true;
      ++seq;
      ++dialogSeq;
      if (dialog.open) dialog.close();
      el.remove();
    }
    return cleanup;
  }
  window.SnailModules ||= {};
  for (const section of Object.keys(sections))
    window.SnailModules[section] = (root, ctx) => mount(section, root, ctx);
})();
