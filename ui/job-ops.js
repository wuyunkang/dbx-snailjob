(() => {
  'use strict';
  const defaults = {
    groupName: '',
    jobName: '',
    executorInfo: '',
    jobStatus: 0,
    triggerType: 2,
    triggerInterval: '60',
    taskType: 1,
    executorType: 1,
    routeKey: 4,
    blockStrategy: 1,
    executorTimeout: 60,
    parallelNum: 1,
    maxRetryTimes: 0,
    retryInterval: 1,
    argsType: 1,
    argsStr: '',
    description: '',
    labels: '',
    bizId: '',
    ownerId: '',
    notifyIds: [],
  };
  function draft(row = {}, action = 'create', group = '') {
    const v = { ...defaults, groupName: group, notifyIds: [] };
    for (const k of Object.keys(defaults)) if (row?.[k] != null) v[k] = row[k];
    if (action === 'copy') {
      v.jobName = v.jobName + '（副本）';
      v.bizId = '';
      v.jobStatus = 0;
    }
    return v;
  }
  function makeDefinition(v, businessId) {
    const data = {};
    for (const k of Object.keys(defaults)) if (v[k] !== undefined) data[k] = v[k];
    if (!businessId || !data.bizId) delete data.bizId;
    if (!data.ownerId) delete data.ownerId;
    if (typeof data.notifyIds === 'string') data.notifyIds = data.notifyIds.split(/[,，\s]+/).filter(Boolean);
    for (const k of ['groupName', 'jobName', 'executorInfo'])
      if (!String(data[k] ?? '').trim()) throw Error('请填写任务名称、分组和执行器');
    if (+data.triggerType === 2 && !/^[1-9]\d*$/.test(String(data.triggerInterval)))
      throw Error('固定间隔必须为正整数秒');
    return data;
  }
  function validateImport(text) {
    if (typeof text !== 'string' || new TextEncoder().encode(text).length > 4 * 1024 * 1024)
      throw Error('单次导入上限为 4 MiB');
    let rows;
    try {
      rows = JSON.parse(text.replace(/^\uFEFF/, ''));
    } catch {
      throw Error('文件不是有效的 JSON');
    }
    if (
      !Array.isArray(rows) ||
      !rows.length ||
      rows.length > 200 ||
      rows.some((r) => !r || typeof r !== 'object' || !r.groupName || !r.jobName)
    )
      throw Error('请选择包含 1 至 200 条任务定义的 JSON 文件');
    const needsTimeZone = rows.some((row) => {
      if (Number(row.triggerType) !== 5) return false;
      try {
        const schedule = JSON.parse(row.triggerInterval);
        return (
          Array.isArray(schedule) &&
          schedule.some((entry) => entry && typeof entry === 'object' && entry.time != null)
        );
      } catch {
        return false;
      }
    });
    return { text: text.replace(/^\uFEFF/, ''), count: rows.length, needsTimeZone };
  }
  const el = (tag, name, value) => {
    const node = document.createElement(tag);
    if (name) node.className = name;
    if (value !== undefined) node.textContent = String(value);
    return node;
  };
  function button(label, func, kind = '') {
    const b = el('button', kind, label);
    b.type = 'button';
    b.onclick = func;
    return b;
  }
  const panels = new WeakMap();
  function onPanelDispose(ctx, close) {
    if (ctx.active?.() === false) {
      close();
      return () => {};
    }
    let entries = panels.get(ctx);
    if (!entries) {
      entries = new Set();
      panels.set(ctx, entries);
      ctx.onDispose?.(() => {
        for (const entry of entries) entry();
        entries.clear();
        panels.delete(ctx);
      });
    }
    entries.add(close);
    return () => entries.delete(close);
  }
  function dialog(title, ctx) {
    const dom = el('dialog', 'sj-job-dialog'),
      header = el('header'),
      body = el('div', 'sj-job-body'),
      foot = el('footer'),
      error = el('div', 'sj-job-error');
    error.setAttribute('role', 'alert');
    dom.setAttribute('aria-label', title);
    header.append(
      el('h2', '', title),
      button('关闭', () => dom.close(), 'sj-close'),
    );
    dom.append(header, body, error, foot);
    document.body.append(dom);
    dom.showModal();
    const dismiss = [];
    let closed = false;
    const release = onPanelDispose(ctx, () => {
      if (dom.open) dom.close();
    });
    dom.addEventListener(
      'close',
      () => {
        closed = true;
        release();
        for (const f of dismiss) f();
        dom.remove();
      },
      { once: true },
    );
    return {
      dom,
      body,
      foot,
      error,
      close: () => dom.close(),
      onClose: (f) => dismiss.push(f),
      alive: () => !closed && dom.open && ctx.active(),
      action(label, fn, kind = '') {
        const b = button(
          label,
          async () => {
            if (b.disabled) return;
            b.disabled = true;
            error.textContent = '';
            try {
              await fn();
            } catch (e) {
              if (!closed) error.textContent = e.message || String(e);
            } finally {
              if (!closed) b.disabled = false;
            }
          },
          kind,
        );
        return b;
      },
    };
  }
  function field(root, label, value, opts = {}) {
    const box = el('label', 'sj-job-field' + (opts.wide ? ' wide' : ''));
    box.append(el('span', '', label));
    let input;
    if (opts.items) {
      input = el('select');
      for (const item of opts.items) {
        const [v, l] = Array.isArray(item) ? item : [item, item];
        const o = el('option', '', l);
        o.value = String(v);
        input.append(o);
      }
      if (value != null && !Array.from(input.options).some((o) => o.value === String(value)) && value !== '') {
        const o = el('option', '', value);
        o.value = String(value);
        input.append(o);
      }
    } else if (opts.area) input = el('textarea');
    else {
      input = el('input');
      input.type = opts.number ? 'number' : 'text';
    }
    if (opts.placeholder) input.placeholder = opts.placeholder;
    if (opts.min != null) input.min = String(opts.min);
    input.value = value ?? '';
    box.append(input);
    root.append(box);
    return input;
  }
  function table(root, heads, rows) {
    const t = el('table', 'sj-ops-table'),
      tr = el('tr');
    for (const h of heads) tr.append(el('th', '', h));
    const head = el('thead');
    head.append(tr);
    t.append(head);
    const body = el('tbody');
    for (const vals of rows) {
      const line = el('tr');
      for (const x of vals) {
        const cell = el('td');
        if (x instanceof Node) cell.append(x);
        else cell.textContent = x == null ? '—' : String(x);
        line.append(cell);
      }
      body.append(line);
    }
    t.append(body);
    root.append(t);
    return t;
  }
  function tools(root) {
    const t = el('div', 'sj-job-tools');
    root.append(t);
    return t;
  }
  const enumOptions = {
    triggerType: [
      [2, '固定间隔'],
      [3, 'Cron'],
      [5, '指定时间'],
      [99, '工作流触发'],
    ],
    taskType: [
      [1, '集群'],
      [2, '广播'],
      [3, '静态分片'],
      [4, 'Map'],
      [5, 'MapReduce'],
    ],
    executorType: [
      [1, 'Java'],
      [2, 'Python'],
      [3, 'Go'],
    ],
    routeKey: [
      [1, '一致性哈希'],
      [2, '随机'],
      [3, '最近最少使用'],
      [4, '轮询'],
      [5, '优先首个'],
      [6, '优先末个'],
    ],
    blockStrategy: [
      [1, '丢弃'],
      [2, '覆盖'],
      [3, '并行'],
      [4, '恢复'],
    ],
    argsType: [
      [1, '文本'],
      [2, 'JSON'],
    ],
    jobStatus: [
      [0, '停用'],
      [1, '启用'],
    ],
  };
  async function form(action, row, ctx, p) {
    const existing = row && action !== 'create' ? await ctx.call('job', { id: String(row.id) }) : null;
    if (!p.alive()) return;
    const values = draft(existing, action, ctx.scope.groupName || ctx.scope.groups?.[0] || '');
    const grid = el('div', 'sj-job-grid');
    p.body.append(grid);
    const inputs = {};
    const add = (root, k, label, opts = {}) => (inputs[k] = field(root, label, values[k], opts));
    add(grid, 'jobName', '任务名称');
    add(grid, 'groupName', '所属分组', { items: ctx.scope.groups || [] });
    const biz = Boolean(ctx.scope.info?.businessId ?? ctx.scope.info?.capabilities?.businessId);
    if (biz) add(grid, 'bizId', '业务编号', { placeholder: '留空自动生成' });
    add(grid, 'executorType', '执行器类型', { items: enumOptions.executorType });
    const executor = add(grid, 'executorInfo', '执行器');
    const datalist = el('datalist');
    datalist.id = 'job-executors-' + Math.random().toString(36).slice(2);
    grid.append(datalist);
    executor.setAttribute('list', datalist.id);
    let requestNo = 0;
    const fetchExecutors = async () => {
      const seq = ++requestNo,
        groupName = inputs.groupName.value;
      if (!groupName) return;
      try {
        const response = await ctx.call('executors', {
          groupName,
          executorType: inputs.executorType.value,
          page: 1,
          size: 100,
        });
        if (seq !== requestNo || !p.alive()) return;
        datalist.replaceChildren();
        for (const r of response.items || []) {
          const o = el('option');
          o.value = r.executorInfo;
          datalist.append(o);
        }
      } catch {
        /* The name can also be entered for an offline executor. */
      }
    };
    inputs.groupName.addEventListener('change', fetchExecutors);
    inputs.executorType.addEventListener('change', fetchExecutors);
    fetchExecutors();
    add(grid, 'taskType', '任务类型', { items: enumOptions.taskType });
    add(grid, 'triggerType', '调度方式', { items: enumOptions.triggerType });
    const interval = add(grid, 'triggerInterval', '调度参数', { wide: true });
    const label = interval.parentElement.querySelector('span');
    const preview = p.action('预览触发时间', async () => {
      const v = await ctx.call('cron', { cron: interval.value });
      previewResult.textContent = Array.isArray(v) ? v.join('  ·  ') : String(v);
    });
    const previewResult = el('output', 'sj-job-preview'),
      cronTools = tools(p.body);
    cronTools.append(preview, previewResult);
    const toggle = () => {
      const type = Number(inputs.triggerType.value);
      interval.parentElement.hidden = type === 99;
      label.textContent =
        { 2: '固定间隔（秒）', 3: 'Cron 表达式', 5: '指定时间（JSON 日期时间数组）' }[type] || '调度参数';
      cronTools.hidden = type !== 3;
    };
    inputs.triggerType.addEventListener('change', toggle);
    toggle();
    const adv = el('details', 'sj-job-advanced');
    adv.append(el('summary', '', '执行策略与参数'));
    p.body.append(adv);
    const g = el('div', 'sj-job-grid');
    adv.append(g);
    for (const [k, l] of Object.entries({
      routeKey: '路由策略',
      blockStrategy: '阻塞策略',
      argsType: '参数格式',
      jobStatus: '调度状态',
    }))
      add(g, k, l, { items: enumOptions[k] });
    for (const [k, l] of Object.entries({
      executorTimeout: '超时（秒）',
      parallelNum: '并行数',
      maxRetryTimes: '重试次数',
      retryInterval: '重试间隔（秒）',
    }))
      add(g, k, l, { number: true, min: k === 'maxRetryTimes' || k === 'retryInterval' ? 0 : 1 });
    add(g, 'argsStr', '执行参数', { wide: true, area: true });
    add(g, 'labels', '标签（JSON）', { wide: true });
    add(g, 'notifyIds', '通知规则 ID', { placeholder: '多个 ID 用逗号分隔' });
    add(g, 'ownerId', '负责人 ID');
    add(g, 'description', '任务描述', { wide: true, area: true });
    p.foot.append(
      button('取消', p.close),
      p.action(
        action === 'edit' ? '保存修改' : '创建任务',
        async () => {
          const data = { ...values };
          for (const [k, f] of Object.entries(inputs))
            data[k] = f.type === 'number' || enumOptions[k] ? Number(f.value) : f.value;
          const definition = makeDefinition(data, biz),
            params = { definition, confirmed: true };
          if (action === 'edit') params.jobId = String(row.id);
          await ctx.call(action === 'edit' ? 'updateJob' : 'createJob', params);
          p.close();
          await ctx.refresh();
        },
        'primary',
      ),
    );
  }
  async function files(action, row, ctx, p) {
    if (action === 'export') {
      let group;
      if (!row) {
        group = field(p.body, '导出的分组', ctx.scope.groupName || ctx.scope.groups?.[0], {
          items: ctx.scope.groups || [],
        });
      } else p.body.append(el('p', '', row.jobName || row.id));
      p.foot.append(
        p.action(
          '保存 JSON 文件',
          async () => {
            const raw = await ctx.call(
              'exportJobs',
              row ? { jobIds: [String(row.id)] } : { groupName: group.value },
            );
            if (!p.alive()) return;
            await ctx.files.save('snailjob-tasks.json', raw);
            p.close();
          },
          'primary',
        ),
      );
      return;
    }
    const zoneControls = el('div'),
      out = el('div');
    let content = null;
    let n = 0;
    const commit = p.action(
      '确认导入',
      async () => {
        if (!content) return;
        await ctx.call('importJobs', { ...content, confirmed: true });
        p.close();
        await ctx.refresh();
      },
      'primary',
    );
    commit.disabled = true;
    function invalidate() {
      ++n;
      commit.disabled = true;
      content = null;
      out.replaceChildren();
    }
    async function preview(file, zone) {
      invalidate();
      const k = n;
      const params = { fileContent: file.text };
      if (zone) params.sourceTimeZone = zone;
      const data = await ctx.call('previewJobImport', params);
      if (k !== n || !p.alive()) return;
      table(
        out,
        ['任务', '分组', '导入行为'],
        data.items.map((r) => [r.jobName, r.groupName, r.action]),
      );
      content = params;
      commit.disabled = false;
    }
    const choose = p.action('选择 JSON 文件', async () => {
      invalidate();
      zoneControls.replaceChildren();
      const revision = n;
      const source = await ctx.files.read();
      if (source == null || !p.alive() || revision !== n) return;
      const file = validateImport(typeof source === 'string' ? source : source.text);
      if (!file.needsTimeZone) return await preview(file);
      const input = field(zoneControls, '源 SnailJob 服务器时区', '');
      input.placeholder = '例如 Asia/Shanghai';
      const check = p.action('预览', async () => {
        const zone = input.value.trim();
        if (!zone) throw Error('请填写源服务器时区');
        await preview(file, zone);
      });
      input.addEventListener('input', invalidate);
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          check.click();
        }
      });
      zoneControls.append(check);
      input.focus();
    });
    p.body.append(choose, zoneControls, out);
    p.foot.append(button('取消', p.close), commit);
  }
  async function executors(ctx, p) {
    const filter = tools(p.body),
      g = field(filter, '分组', ctx.scope.groupName || '', {
        items: [['', '全部分组'], ...(ctx.scope.groups || [])],
      }),
      query = field(filter, '执行器名称', '');
    const out = el('div');
    p.body.append(out);
    let page = 1,
      seq = 0;
    async function load() {
      const no = ++seq;
      const args = { page, size: 20 };
      if (g.value) args.groupName = g.value;
      if (query.value.trim()) args.executorInfo = query.value.trim();
      const res = await ctx.call('executors', args);
      if (!p.alive() || no !== seq) return;
      out.replaceChildren();
      const rows = (res.items || []).map((r) => {
        const ops = tools(el('div'));
        ops.append(
          p.action('详情', async () => {
            const v = await ctx.call('executor', { executorId: String(r.id) });
            if (!p.alive()) return;
            const d = dialog('执行器详情', ctx);
            table(
              d.body,
              ['属性', '值'],
              [
                ['名称', v.executorInfo],
                ['分组', v.groupName],
                ['类型', v.executorType],
                ['注册时间', v.createDt],
                ['更新时间', v.updateDt],
              ],
            );
          }),
        );
        if (!ctx.scope.readOnly)
          ops.append(
            p.action('删除', async () => {
              const d = dialog('删除执行器注册记录', ctx);
              d.body.append(el('p', '', r.executorInfo));
              d.foot.append(
                button('取消', d.close),
                d.action(
                  '确认删除',
                  async () => {
                    await ctx.call('deleteExecutor', { executorId: String(r.id), confirmed: true });
                    d.close();
                    await load();
                  },
                  'danger',
                ),
              );
            }, 'danger-link'),
          );
        return [r.executorInfo, r.groupName, r.executorType, ops];
      });
      table(out, ['执行器', '分组', '类型', '操作'], rows);
      const nav = tools(out);
      const move = (d) =>
        p.action(d < 0 ? '上一页' : '下一页', async () => {
          page += d;
          await load();
        });
      const prev = move(-1),
        next = move(1);
      prev.disabled = page <= 1;
      next.disabled = page * 20 >= res.total;
      nav.append(prev, el('span', '', page + ' / ' + Math.max(1, Math.ceil(res.total / 20))), next);
    }
    filter.append(
      p.action('查询', async () => {
        page = 1;
        await load();
      }, 'primary'),
    );
    await load();
  }
  function workflowFields(row) {
    const data = {};
    for (const k of ['workflowId', 'workflowBatchId', 'nodeId']) if (row?.[k] != null) data[k] = String(row[k]);
    return data;
  }
  async function tree(row, ctx, p) {
    const ids = {
      jobId: String(row.jobId),
      taskBatchId: String(row.taskBatchId || row.id),
      ...workflowFields(row),
    };
    async function children(target, parent) {
      const args = { ...ids };
      if (parent) args.parentTaskId = String(parent);
      const list = await ctx.call('taskTree', args);
      if (!p.alive()) return;
      target.replaceChildren();
      if (!list.length) {
        target.append(el('p', 'sj-job-empty', '暂无执行项'));
        return;
      }
      for (const r of list) {
        const item = el('section', 'sj-job-tree-row'),
          nested = el('div', 'sj-job-children'),
          line = tools(item);
        if (r.childNode === false) {
          const expand = p.action('展开', async () => {
            if (nested.childNodes.length) {
              nested.replaceChildren();
              expand.textContent = '展开';
            } else {
              await children(nested, r.id);
              expand.textContent = '收起';
            }
          });
          line.append(expand);
        }
        line.append(
          el('span', '', r.taskName || '执行项 ' + r.id),
          el('code', '', r.id),
          p.action('日志', () => log({ scene: 'job', ...ids, taskId: String(r.id) }, ctx)),
        );
        if (r.resultMessage) item.append(el('p', '', r.resultMessage));
        item.append(nested);
        target.append(item);
      }
    }
    await children(p.body, null);
  }
  async function log(options, ctx) {
    if (!options?.taskId && options?.scene !== 'retry') return open('tree', options, ctx);
    const p = dialog('执行日志', ctx),
      screen = el('pre', 'sj-live-log'),
      state = el('span', 'sj-log-state', '连接中…');
    p.body.append(screen);
    p.foot.append(state);
    let h,
      timer,
      offset = 0;
    const lines = [];
    const closeStream = () => {
      clearTimeout(timer);
      if (h) {
        const id = h;
        h = null;
        ctx.call('closeLog', { logHandle: id }).catch(() => {});
      }
    };
    p.onClose(closeStream);
    try {
      const { scene, ...args } = options;
      const request = { ...args };
      for (const k of Object.keys(request))
        if (request[k] != null) request[k] = String(request[k]);
        else delete request[k];
      const reply = await ctx.call(scene === 'retry' ? 'openRetryLog' : 'openJobLog', request);
      h = reply.logHandle;
      if (!p.alive()) {
        closeStream();
        return;
      }
      state.textContent = '接收中';
      const poll = async () => {
        if (!p.alive()) return;
        try {
          const res = await ctx.call('pollLog', { logHandle: h, offset, limit: 150 });
          if (!p.alive()) return;
          if (res.dropped) lines.push('… 已略过 ' + res.dropped + ' 行 …');
          for (const r of res.items)
            lines.push(
              [
                /^\d{13}$/.test(r.time) ? new Date(Number(r.time)).toLocaleString('sv-SE') : r.time,
                r.level,
                r.message,
                r.throwable,
              ]
                .filter(Boolean)
                .join('  '),
            );
          if (lines.length > 1000) lines.splice(0, lines.length - 1000);
          const atEnd = screen.scrollHeight - screen.scrollTop - screen.clientHeight < 32;
          screen.textContent = lines.join('\n');
          if (atEnd) screen.scrollTop = screen.scrollHeight;
          offset = res.next;
          if (res.done) {
            state.textContent = res.error || '日志已结束';
            closeStream();
            return;
          }
          timer = setTimeout(poll, res.items.length >= 150 ? 0 : 500);
        } catch (e) {
          if (p.alive()) state.textContent = e.message;
          closeStream();
        }
      };
      await poll();
    } catch (e) {
      if (p.alive()) p.error.textContent = e.message;
      closeStream();
    }
  }
  async function open(action, row, ctx) {
    const names = {
      create: '新建任务',
      copy: '复制任务',
      edit: '编辑任务',
      delete: '删除任务',
      deleteBatch: '删除执行批次',
      stop: '停止执行批次',
      retry: '重试执行批次',
      executors: '执行器',
      tree: '执行树',
      import: '导入任务',
      export: '导出任务',
      batch: '批次详情',
    };
    if (action === 'log')
      return row?.taskId
        ? log(
            {
              scene: 'job',
              jobId: String(row.jobId),
              taskBatchId: String(row.taskBatchId),
              taskId: String(row.taskId),
              ...workflowFields(row),
            },
            ctx,
          )
        : open('tree', row, ctx);
    const p = dialog(names[action] || '任务管理', ctx);
    try {
      if (
        ctx.scope.readOnly &&
        ['create', 'edit', 'copy', 'delete', 'deleteBatch', 'stop', 'retry', 'import'].includes(action)
      )
        throw Error('此连接为只读');
      if (['create', 'copy', 'edit'].includes(action)) return await form(action, row, ctx, p);
      if (action === 'export' || action === 'import') return await files(action, row, ctx, p);
      if (action === 'executors') return await executors(ctx, p);
      if (action === 'tree') return await tree(row, ctx, p);
      if (action === 'batch') {
        const d = await ctx.call('batch', { jobId: String(row.jobId), taskBatchId: String(row.id) });
        if (p.alive())
          table(
            p.body,
            ['属性', '值'],
            Object.entries(d).filter(([, v]) => v !== null),
          );
        return;
      }
      if (!['delete', 'deleteBatch', 'stop', 'retry'].includes(action)) throw Error('不支持此操作');
      p.body.append(el('p', '', row.jobName || row.groupName || ''), el('code', '', '#' + row.id));
      p.foot.append(
        button('取消', p.close),
        p.action(
          '确认' + names[action],
          async () => {
            let rpc = 'batchControl',
              args = { jobId: String(row.jobId), taskBatchId: String(row.id), confirmed: true };
            if (action === 'delete') {
              rpc = 'deleteJob';
              args = { jobId: String(row.id), confirmed: true };
            } else if (action === 'deleteBatch') rpc = 'deleteBatch';
            else args.batchAction = action;
            await ctx.call(rpc, args);
            p.close();
            await ctx.refresh();
          },
          action === 'retry' ? 'primary' : action === 'stop' ? 'warning' : 'danger',
        ),
      );
    } catch (e) {
      if (p.alive()) p.error.textContent = e.message || String(e);
    }
  }
  const api = { draft, makeDefinition, validateImport, onPanelDispose, open, log };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else window.SnailJobActions = api;
})();
