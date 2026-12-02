(() => {
  'use strict';
  const G = window.SnailWorkflowGraph;
  function el(tag, cls, ...children) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    n.append(...children.filter((v) => v !== null && v !== undefined));
    return n;
  }
  const action = (label, fn, cls = '') => {
    const b = el('button', 'wf-btn ' + cls, label);
    b.type = 'button';
    b.addEventListener('click', fn);
    return b;
  };
  const field = (caption, input) => el('label', 'wf-field', el('span', '', caption), input);
  const htmlInput = (value, onInput, type = 'text') => {
    const i = el(type === 'area' ? 'textarea' : 'input', 'wf-input');
    if (type !== 'area') i.type = type;
    i.value = value ?? '';
    i.addEventListener('input', () =>
      onInput(type === 'number' && i.value !== '' ? Number(i.value) : i.value)
    );
    return i;
  };
  const select = (value, options, change) => {
    const s = el('select', 'wf-input');
    for (const [v, label] of options) {
      const opt = el('option', '', label);
      opt.value = v;
      s.append(opt);
    }
    s.value = String(value ?? '');
    s.addEventListener('change', () => change(s.value));
    return s;
  };
  const status = (x, run = false) => {
    const map = run
      ? {
          1: ['等待', 'wait'],
          2: ['运行中', 'run'],
          3: ['成功', 'ok'],
          4: ['失败', 'bad'],
          5: ['停止', 'off'],
          6: ['取消', 'off']
        }
      : { 0: ['停用', 'off'], 1: ['启用', 'ok'] };
    const [label, c] = map[x] || ['—', 'off'];
    return el('span', 'wf-badge ' + c, label);
  };
  const section = (title, ...children) => el('section', 'wf-section', el('h3', '', title), ...children);
  const inline = (...nodes) => el('div', 'wf-actions', ...nodes);
  const meta = (caption, value) =>
    el('div', 'wf-meta', el('span', '', caption), el('strong', '', String(value ?? '—')));
  const nodeKind = (t) => ({ 1: '任务', 2: '判断', 3: '回调' })[t] || '节点';
  const schedule = (doc) =>
    Number(doc.triggerType) === 2 ? '每 ' + doc.triggerInterval + ' 秒' : String(doc.triggerInterval || '—');
  const groupList = (groups) =>
    (groups || []).map((v) => (typeof v === 'string' ? v : v.name || v.groupName || v.id)).filter(Boolean);
  window.SnailModules ||= {};
  window.SnailModules.workflows = function (root, ctx) {
    const scope = ctx.scope,
      write = scope.readOnly === false,
      groups = groupList(scope.groups);
    const cap = scope.info?.capabilities || scope.info || {};
    const key = JSON.stringify([scope.connectionId, scope.namespaceId, scope.groupName || '']);
    const memory = ctx.memory || {},
      saved = memory[key] || {};
    let alive = true,
      listTicket = 0,
      detailTicket = 0,
      writing = false,
      promptResolve = null,
      dialog = null;
    let tab = saved.tab || 'defs',
      group = scope.groupName || saved.group || '',
      term = saved.term || '',
      state = saved.state ?? '',
      page = saved.page || 1;
    let flowFilter = saved.flowFilter || '',
      list = [],
      total = 0,
      loading = false,
      listError = '',
      notice = '';
    let mode = 'list',
      doc = null,
      run = null,
      path = [],
      zoom = 1,
      treeBusy = false,
      treeError = '',
      dirty = false,
      picker = null,
      items = null;
    const current = () => alive && (typeof ctx.active !== 'function' || ctx.active());
    const remember = () => {
      memory[key] = { tab, group, term, state, page, flowFilter };
    };
    const call = (name, data = {}) => ctx.call(name, data);
    const localGroup = () => group || groups[0] || '';
    const selected = () => G.at(doc?.nodeConfig, path);
    const recordDetail = (label, value) => el('pre', 'wf-code', value ? String(value) : label);
    function setMessage(value) {
      notice = String(value || '');
      render();
    }
    function confirmAction(title, summary, input = false) {
      if (!current()) return Promise.resolve(null);
      if (dialog) dialog.close();
      return new Promise((resolve) => {
        const box = el('dialog', 'wf-dialog'),
          text = htmlInput('', () => {}, 'area');
        const finish = (value) => {
          promptResolve = null;
          dialog = null;
          box.remove();
          resolve(value);
        };
        promptResolve = () => finish(null);
        dialog = box;
        const yes = action('确认', () => finish(input ? text.value : true), 'primary');
        box.append(el('h3', '', title), el('p', '', summary));
        if (input) box.append(field('临时上下文（可选，JSON 对象）', text));
        box.append(
          inline(
            action('取消', () => finish(null)),
            yes
          )
        );
        box.addEventListener('cancel', (ev) => {
          ev.preventDefault();
          finish(null);
        });
        root.append(box);
        box.showModal();
      });
    }
    async function perform(fn, success, after) {
      if (writing || !current()) return;
      writing = true;
      notice = '';
      render();
      try {
        await fn();
        if (!current()) return;
        if (success) notice = success;
        if (after) await after();
      } catch (e) {
        if (current()) notice = e.message || String(e);
      } finally {
        writing = false;
        if (current()) render();
      }
    }
    async function load() {
      const ix = ++listTicket;
      loading = true;
      listError = '';
      remember();
      render();
      const p = { page, size: 20 };
      if (group) p.groupName = group;
      if (state !== '') p[tab === 'defs' ? 'workflowStatus' : 'taskBatchStatus'] = Number(state);
      if (tab === 'defs' && term.trim()) p.workflowName = term.trim();
      if (tab === 'runs' && flowFilter.trim()) p.workflowId = flowFilter.trim();
      try {
        const data = await call(tab === 'defs' ? 'workflows' : 'workflow-runs', p);
        if (ix !== listTicket || !current()) return;
        total = Number(data.total) || 0;
        const last = Math.max(1, Math.ceil(total / 20));
        if (page > last) {
          page = last;
          return load();
        }
        list = data.items || [];
      } catch (e) {
        if (ix === listTicket && current()) {
          listError = e.message || String(e);
          list = [];
          total = 0;
        }
      } finally {
        if (ix === listTicket && current()) {
          loading = false;
          render();
        }
      }
    }
    function closePanel() {
      ++detailTicket;
      mode = 'list';
      doc = run = items = picker = null;
      dirty = false;
      treeError = '';
      treeBusy = false;
      render();
    }
    async function leave() {
      return !dirty || (await confirmAction('放弃未保存的修改？', '工作流定义将恢复到服务端保存的版本。'));
    }
    ctx.beforeLeave?.(() => !writing && leave());
    async function open(row, isRun = false) {
      const seq = ++detailTicket;
      mode = isRun ? 'run' : 'detail';
      run = isRun ? row : null;
      doc = null;
      path = [];
      items = picker = null;
      treeBusy = true;
      treeError = '';
      dirty = false;
      zoom = 1;
      render();
      try {
        const data = await call(
          isRun ? 'workflow-run' : 'workflow',
          isRun
            ? { workflowId: String(row.workflowId), workflowBatchId: String(row.id) }
            : { id: String(row.id) }
        );
        if (!current() || seq !== detailTicket) return;
        doc = data;
        path = G.layout(data.nodeConfig).nodes[0]?.path || [];
      } catch (e) {
        if (current() && seq === detailTicket) treeError = e.message || String(e);
      } finally {
        if (current() && seq === detailTicket) {
          treeBusy = false;
          render();
        }
      }
    }
    function create() {
      ++detailTicket;
      mode = 'edit';
      doc = {
        groupName: localGroup(),
        workflowName: '',
        workflowStatus: 0,
        triggerType: 2,
        triggerInterval: '60',
        executorTimeout: 60,
        blockStrategy: 1,
        wfContext: '',
        description: '',
        nodeConfig: G.newStage(1)
      };
      run = items = picker = null;
      path = ['conditionNodes', 0];
      dirty = false;
      treeError = '';
      zoom = 1;
      render();
    }
    function changeGraph(next, newPath = path) {
      doc.nodeConfig = next;
      dirty = true;
      picker = null;
      const entries = G.layout(next).nodes;
      path = entries.some((e) => e.path.join('.') === newPath.join('.')) ? newPath : entries[0]?.path || [];
      render();
    }
    function setDoc(k, v) {
      doc[k] = v;
      dirty = true;
    }
    function toTab(next, flow = '') {
      tab = next;
      page = 1;
      term = '';
      state = '';
      flowFilter = flow;
      closePanel();
      return load();
    }
    async function save() {
      if (!doc?.workflowName.trim() || !doc.groupName) {
        setMessage('请填写工作流名称并选择分组。');
        return;
      }
      if (!(await confirmAction('保存工作流？', doc.groupName + ' · ' + doc.workflowName))) return;
      const payload = { wfDefinition: G.copy(doc), confirmed: true };
      if (doc.id) payload.id = String(doc.id);
      await perform(
        () => call('workflow-save', payload),
        '工作流已保存。',
        () => {
          closePanel();
          return load();
        }
      );
    }
    async function definitionAction(row, kind) {
      if (!write || writing) return;
      const label =
        kind === 'trigger'
          ? '立即运行'
          : kind === 'delete'
            ? '删除定义'
            : Number(row.workflowStatus)
              ? '停用调度'
              : '启用调度';
      const answer = await confirmAction(
        label + '？',
        row.groupName + ' · ' + row.workflowName + '  #' + row.id,
        kind === 'trigger'
      );
      if (answer === null) return;
      const payload = { id: String(row.id), confirmed: true };
      if (kind === 'status') payload.status = Number(row.workflowStatus) ? 0 : 1;
      if (kind === 'trigger' && answer.trim()) payload.tmpWfContext = answer.trim();
      await perform(
        () => call('workflow-' + kind, payload),
        label + '请求已确认。',
        async () => {
          if (mode === 'detail') {
            if (kind === 'delete') closePanel();
            else await open(row);
          }
          await load();
        }
      );
    }
    async function transfer(kind, one = null) {
      const target = one?.groupName || group;
      if (!target) {
        setMessage('请选择需要' + (kind === 'import' ? '导入' : '导出') + '的分组。');
        return;
      }
      try {
        if (kind === 'export') {
          const file = await call('workflow-export', {
            groupName: target,
            ...(one ? { wfExportIds: [String(one.id)] } : {})
          });
          if (!current()) return;
          if (
            await ctx.files.save(
              'workflow-' + target + (one ? '-' + one.id : '') + '.json',
              typeof file === 'string' ? file : JSON.stringify(file, null, 2)
            )
          )
            setMessage('已导出工作流。');
          return;
        }
        const file = await ctx.files.read();
        if (!file || !current()) return;
        const parsed = JSON.parse(file);
        if (
          !Array.isArray(parsed) ||
          !parsed.length ||
          parsed.length > 100 ||
          parsed.some((row) => row.groupName !== group)
        )
          throw Error('文件须包含目标分组的 1 至 100 个工作流。');
        const tip =
          cap.businessId === true
            ? '已有相同业务 ID 的定义将被更新。'
            : cap.businessId === false
              ? '此版本按新增方式导入。'
              : '服务端将按版本新增或更新匹配的定义。';
        if (await confirmAction('导入 ' + parsed.length + ' 个工作流？', '目标分组 ' + group + '。' + tip))
          await perform(
            () => call('workflow-import', { groupName: group, wfContent: file, confirmed: true }),
            '导入完成。',
            load
          );
      } catch (e) {
        if (current()) setMessage(e.message || String(e));
      }
    }
    function pager(p, count, go, size = 20) {
      const pages = Math.max(1, Math.ceil(count / size)),
        prev = action('上一页', () => go(p - 1)),
        next = action('下一页', () => go(p + 1));
      prev.disabled = p <= 1 || loading || writing;
      next.disabled = p >= pages || loading || writing;
      return el(
        'div',
        'wf-pager',
        el('span', '', count + ' 条'),
        inline(prev, el('span', '', p + ' / ' + pages), next)
      );
    }
    function renderList() {
      const defs = tab === 'defs';
      const search = htmlInput(defs ? term : flowFilter, (v) => {
        if (defs) term = v;
        else flowFilter = v;
      });
      search.placeholder = defs ? '工作流名称' : '工作流 ID';
      search.setAttribute('aria-label', search.placeholder);
      const searchNow = () => {
        page = 1;
        load();
      };
      search.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') searchNow();
      });
      const statuses = defs
        ? [
            [0, '停用'],
            [1, '启用']
          ]
        : [
            [1, '等待'],
            [2, '运行中'],
            [3, '成功'],
            [4, '失败'],
            [5, '停止'],
            [6, '取消']
          ];
      const groupInput = select(group, [['', '全部分组'], ...groups.map((g) => [g, g])], (v) => {
        group = v;
        searchNow();
      });
      groupInput.disabled = !!scope.groupName;
      groupInput.setAttribute('aria-label', '工作流分组');
      const st = select(state, [['', '全部状态'], ...statuses], (v) => {
        state = v;
        searchNow();
      });
      st.setAttribute('aria-label', '工作流状态');
      const filters = el('div', 'wf-filters', search, groupInput, st, action('查询', searchNow));
      const tabs = inline(
        action('工作流定义', () => toTab('defs'), defs ? 'selected' : ''),
        action('运行记录', () => toTab('runs'), defs ? '' : 'selected')
      );
      tabs.classList.add('wf-tabs');
      const tools = inline(
        defs && write ? action('新建工作流', create, 'primary') : null,
        defs && write ? action('导入', () => transfer('import')) : null,
        defs ? action('导出', () => transfer('export')) : null,
        action('刷新', load)
      );
      const head = el('div', 'wf-top', tabs, tools);
      if (listError) return [head, filters, el('div', 'wf-empty', listError, action('重试', load))];
      if (loading) return [head, filters, el('div', 'wf-empty', '正在加载工作流…')];
      if (!list.length)
        return [
          head,
          filters,
          el('div', 'wf-empty', defs ? '没有符合条件的工作流' : '没有符合条件的运行记录')
        ];
      const table = el('table', 'wf-table'),
        tr = el('tr', '');
      (defs
        ? ['工作流', '分组', '调度规则', '状态', '操作']
        : ['运行批次', '工作流', '分组', '执行时间', '状态', '操作']
      ).forEach((t) => tr.append(el('th', '', t)));
      table.append(el('thead', '', tr));
      const body = el('tbody', '');
      list.forEach((row) => {
        const name = action(defs ? row.workflowName : '#' + row.id, () => open(row, !defs), 'link');
        const cells = defs
          ? [
              el('div', 'wf-name', name, el('small', '', '#' + row.id)),
              row.groupName,
              schedule(row),
              status(row.workflowStatus),
              inline(
                action('记录', () => toTab('runs', String(row.id)), 'compact'),
                write ? action('运行', () => definitionAction(row, 'trigger'), 'compact') : null
              )
            ]
          : [
              name,
              row.workflowName,
              row.groupName,
              row.executionAt || row.createDt || '—',
              status(row.taskBatchStatus, true),
              action('运行图', () => open(row, true), 'compact')
            ];
        body.append(el('tr', '', ...cells.map((c) => el('td', '', c))));
      });
      table.append(body);
      return [
        head,
        filters,
        el('div', 'wf-table-wrap', table),
        pager(page, total, (p) => {
          page = p;
          load();
        })
      ];
    }
    function stageView(stage, location, depth = 0) {
      if (!stage?.conditionNodes?.length || depth > 64) return null;
      const branches = el('div', 'wf-branches');
      stage.conditionNodes.forEach((n, i) => {
        const npath = [...location, 'conditionNodes', i],
          chosen = path.join('.') === npath.join('.');
        const card = action(
          '',
          () => {
            path = npath;
            picker = items = null;
            render();
          },
          'node ' + (chosen ? 'current ' : '') + 'kind-' + stage.nodeType
        );
        card.append(
          el(
            'span',
            'wf-node-type',
            nodeKind(stage.nodeType) + (n.decision?.defaultDecision == 1 ? ' · 默认' : '')
          ),
          el('strong', '', n.nodeName || '未命名节点')
        );
        if (mode === 'run') card.append(status(n.taskBatchStatus, true));
        else if (n.workflowNodeStatus == 0) card.append(status(0));
        if (mode === 'edit') {
          card.draggable = true;
          card.addEventListener('dragstart', (e) =>
            e.dataTransfer.setData('text/plain', JSON.stringify(npath))
          );
          card.addEventListener('dragover', (e) => e.preventDefault());
          card.addEventListener('drop', (e) => {
            e.preventDefault();
            let src;
            try {
              src = JSON.parse(e.dataTransfer.getData('text/plain'));
            } catch {
              return;
            }
            if (
              !Array.isArray(src) ||
              src.slice(0, -1).join('.') !== npath.slice(0, -1).join('.') ||
              n.decision?.defaultDecision == 1
            )
              return;
            const from = src.at(-1);
            if (
              !Number.isInteger(from) ||
              !stage.conditionNodes[from] ||
              stage.conditionNodes[from].decision?.defaultDecision == 1
            )
              return;
            let next = doc.nodeConfig;
            for (let a = from; a !== i; a += from < i ? 1 : -1)
              next = G.branch(next, location, from < i ? 'down' : 'up', a);
            changeGraph(next, npath);
          });
        }
        branches.append(
          el('div', 'wf-lane', card, stageView(n.childNode, [...npath, 'childNode'], depth + 1))
        );
      });
      const stageEl = el('div', 'wf-stage', branches);
      if (stage.childNode?.conditionNodes?.length)
        stageEl.append(
          el('div', 'wf-join'),
          stageView(stage.childNode, [...location, 'childNode'], depth + 1)
        );
      return stageEl;
    }
    function canvas() {
      const d = el(
        'div',
        'wf-diagram',
        el('span', 'wf-end', '开始'),
        stageView(doc.nodeConfig, []),
        el('span', 'wf-end', '结束')
      );
      d.style.zoom = String(zoom);
      const cmd = inline(
        action(
          '−',
          () => {
            zoom = Math.max(0.45, zoom - 0.15);
            render();
          },
          'compact'
        ),
        action(
          Math.round(zoom * 100) + '%',
          () => {
            zoom = 1;
            render();
          },
          'compact'
        ),
        action(
          '+',
          () => {
            zoom = Math.min(1.75, zoom + 0.15);
            render();
          },
          'compact'
        )
      );
      cmd.setAttribute('aria-label', '缩放流程图');
      cmd.classList.add('wf-zoom');
      return el(
        'section',
        'wf-graph',
        el('div', 'wf-graph-title', el('h3', '', mode === 'run' ? '运行图' : '流程图'), cmd),
        el('div', 'wf-scroll', d)
      );
    }
    function properties() {
      const edit = mode === 'edit',
        groupField = select(
          doc.groupName,
          groups.map((g) => [g, g]),
          (v) => {
            setDoc('groupName', v);
            picker = null;
            render();
          }
        );
      groupField.disabled = !!doc.id || !!scope.groupName;
      if (!edit)
        return section(
          '调度配置',
          el(
            'div',
            'wf-props',
            meta('分组', doc.groupName),
            meta('调度规则', schedule(doc)),
            meta('超时', doc.executorTimeout + ' 秒'),
            meta('状态', Number(doc.workflowStatus) ? '启用' : '停用'),
            doc.bizId ? meta('业务 ID', doc.bizId) : null,
            doc.ownerName ? meta('负责人', doc.ownerName) : null
          ),
          doc.description ? recordDetail('', doc.description) : null,
          doc.wfContext ? field('运行上下文', recordDetail('', doc.wfContext)) : null
        );
      const textField = (label, k, t = 'text') =>
        field(
          label,
          htmlInput(doc[k], (v) => setDoc(k, v), t)
        );
      const block = [
        [1, '丢弃后续'],
        [2, '覆盖之前'],
        [3, '并行执行'],
        [4, '恢复失败']
      ];
      return section(
        '调度配置',
        el(
          'div',
          'wf-props',
          textField('工作流名称', 'workflowName'),
          field('分组', groupField),
          field(
            '调度方式',
            select(
              doc.triggerType,
              [
                [2, '固定间隔'],
                [3, 'Cron'],
                [5, '指定时间']
              ],
              (v) => {
                setDoc('triggerType', Number(v));
                render();
              }
            )
          ),
          textField(Number(doc.triggerType) === 2 ? '间隔（秒）' : '调度表达式', 'triggerInterval'),
          textField('超时（秒）', 'executorTimeout', 'number'),
          field(
            '阻塞策略',
            select(doc.blockStrategy, block, (v) => setDoc('blockStrategy', Number(v)))
          ),
          field(
            '状态',
            select(
              doc.workflowStatus,
              [
                [0, '停用'],
                [1, '启用']
              ],
              (v) => setDoc('workflowStatus', Number(v))
            )
          ),
          cap.businessId || doc.bizId ? textField('业务 ID', 'bizId') : null,
          field(
            '负责人 ID',
            htmlInput(doc.ownerId || '', (v) => setDoc('ownerId', v || null))
          ),
          field(
            '通知配置 ID（逗号分隔）',
            htmlInput((doc.notifyIds || []).join(','), (v) =>
              setDoc(
                'notifyIds',
                v
                  .split(/[,，]/)
                  .map((s) => s.trim())
                  .filter(Boolean)
              )
            )
          )
        ),
        textField('工作流上下文（JSON）', 'wfContext', 'area'),
        cap.businessId || Object.hasOwn(doc, 'description') ? textField('说明', 'description', 'area') : null
      );
    }
    async function findJobs(keyword = '', p = 1) {
      const target = selected(),
        session = detailTicket;
      picker = { busy: true, keyword, page: p, items: [], total: 0 };
      const mine = picker;
      render();
      try {
        const data = await call('jobs', {
          groupName: doc.groupName,
          page: p,
          size: 12,
          ...(keyword ? { jobName: keyword } : {})
        });
        if (current() && session === detailTicket && picker === mine && target === selected())
          Object.assign(picker, { busy: false, items: data.items, total: data.total });
      } catch (e) {
        if (picker === mine) Object.assign(picker, { busy: false, error: e.message });
      }
      if (current() && picker === mine) render();
    }
    function jobChoice(node) {
      const chooser = el('div', 'wf-picker');
      const input = htmlInput(node.jobTask?.jobId || '', (v) => {
        node.jobTask = { ...node.jobTask, jobId: v, jobName: '', jobBizId: '' };
        dirty = true;
      });
      chooser.append(
        field('关联任务 ID', input),
        action(
          node.jobTask?.jobName ? '换选任务 · ' + node.jobTask.jobName : '查找分组任务',
          () => findJobs(),
          'compact'
        )
      );
      if (!picker) return chooser;
      let keyword = picker.keyword || '';
      const q = htmlInput(keyword, (v) => {
        keyword = v;
      });
      q.placeholder = '按任务名称查找';
      q.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') findJobs(keyword);
      });
      chooser.append(
        inline(
          q,
          action('查找', () => findJobs(keyword), 'compact')
        )
      );
      if (picker.busy || picker.error) chooser.append(el('small', '', picker.error || '正在查询…'));
      else {
        if (!picker.items.length) chooser.append(el('small', '', '没有符合条件的任务'));
        for (const job of picker.items)
          chooser.append(
            action(
              job.jobName + ' · #' + job.id,
              () => {
                node.jobTask = { ...node.jobTask, jobId: String(job.id), jobName: job.jobName };
                delete node.jobTask.jobBizId;
                dirty = true;
                picker = null;
                render();
              },
              'choice'
            )
          );
        if (picker.total > 12)
          chooser.append(pager(picker.page, picker.total, (p) => findJobs(picker.keyword, p), 12));
      }
      return chooser;
    }
    async function expression(n) {
      const content = await confirmAction(
        '验证判断表达式？',
        '使用服务端所选引擎执行表达式；可填测试上下文。',
        true
      );
      if (content === null) return;
      await perform(
        async () => {
          const result = await call('workflow-expression', {
            wfExpression: { ...n.decision, checkContent: content || '{}' },
            confirmed: true
          });
          if (current()) notice = '验证结果 ' + JSON.stringify(result);
        },
        '',
        null
      );
    }
    async function runAction(command, node = null) {
      const title =
        command === 'delete'
          ? '删除运行记录'
          : command === 'retry'
            ? '重试运行节点'
            : node
              ? '停止运行节点'
              : '停止工作流运行';
      if (
        !(await confirmAction(
          title + '？',
          run.workflowName + ' · 批次 #' + run.id + (node ? ' · ' + node.nodeName : '')
        ))
      )
        return;
      const params = {
        workflowId: String(run.workflowId),
        workflowBatchId: String(run.id),
        wfCommand: command,
        confirmed: true
      };
      if (node) params.nodeId = String(node.id);
      await perform(
        () => call(node ? 'workflow-node-action' : 'workflow-run-action', params),
        title + '请求已确认。',
        async () => {
          if (command === 'delete') closePanel();
          else await open(run, true);
          await load();
        }
      );
    }
    async function tasks(n, b, p = 1) {
      const session = detailTicket,
        data = { node: n, batch: b, page: p, busy: true, rows: [], total: 0 };
      items = data;
      render();
      try {
        const result = await call('workflow-tasks', {
          workflowId: String(run.workflowId),
          workflowBatchId: String(run.id),
          nodeId: String(n.id),
          jobId: String(b.jobId),
          taskBatchId: String(b.id),
          page: p,
          size: 10
        });
        if (session === detailTicket && items === data)
          Object.assign(data, { busy: false, rows: result.items, total: result.total });
      } catch (e) {
        if (items === data) Object.assign(data, { busy: false, error: e.message });
      }
      if (current() && items === data) render();
    }
    function runInspector(n) {
      const st = Number(n.taskBatchStatus),
        listEl = el('div', 'wf-run-records');
      for (const b of n.jobBatchList || []) {
        const actions = inline(action('执行项', () => tasks(n, b), 'compact'));
        listEl.append(
          el('div', 'wf-run-item', el('strong', '', '#' + b.id), status(b.taskBatchStatus, true), actions)
        );
      }
      const result = section(
        n.nodeName,
        status(n.taskBatchStatus, true),
        meta('节点 ID', n.id),
        inline(
          write && [1, 2].includes(st) ? action('停止节点', () => runAction('stop', n)) : null,
          write && [4, 5, 6].includes(st) ? action('重试节点', () => runAction('retry', n)) : null
        ),
        listEl
      );
      if (items) {
        result.append(el('h4', '', '执行项 · #' + items.batch.id));
        if (items.busy || items.error) result.append(el('p', '', items.error || '正在查询…'));
        else {
          if (!items.rows.length) result.append(el('p', '', '暂无执行项'));
          for (const t of items.rows) {
            const d = el(
              'details',
              'wf-task',
              el('summary', '', t.taskName || '#' + t.id),
              status(t.taskStatus, true),
              recordDetail('暂无执行结果', t.resultMessage)
            );
            if (ctx.log)
              d.append(
                action(
                  '执行项日志',
                  () =>
                    ctx.log({
                      scene: 'job',
                      workflowId: String(run.workflowId),
                      workflowBatchId: String(run.id),
                      nodeId: String(n.id),
                      jobId: String(items.batch.jobId),
                      taskBatchId: String(items.batch.id),
                      taskId: String(t.id)
                    }),
                  'compact'
                )
              );
            result.append(d);
          }
          if (items.total > 10)
            result.append(pager(items.page, items.total, (p) => tasks(n, items.batch, p), 10));
        }
      }
      return result;
    }
    function inspector() {
      const n = selected();
      if (!n?.nodeName && !n?.workflowNodeStatus && !n?.jobTask && !n?.decision)
        return section('节点信息', el('p', '', '选择图中的节点。'));
      if (mode === 'run') return runInspector(n);
      const stagePath = path.slice(0, -2),
        stage = G.at(doc.nodeConfig, stagePath),
        index = path.at(-1),
        isEdit = mode === 'edit';
      if (!isEdit)
        return section(
          n.nodeName,
          meta('类型', nodeKind(stage.nodeType)),
          n.jobTask ? meta('关联任务', n.jobTask.jobName || n.jobTask.jobId) : null,
          n.decision ? recordDetail('', n.decision.nodeExpression) : null,
          meta('失败策略', Number(n.failStrategy) === 1 ? '跳过' : '阻塞')
        );
      const assign = (k, v) => {
        n[k] = v;
        dirty = true;
      };
      const pan = section(
        '节点配置',
        field(
          '名称',
          htmlInput(n.nodeName, (v) => assign('nodeName', v))
        ),
        field(
          '状态',
          select(
            n.workflowNodeStatus,
            [
              [1, '启用'],
              [0, '停用']
            ],
            (v) => assign('workflowNodeStatus', Number(v))
          )
        ),
        field(
          '失败策略',
          select(
            n.failStrategy ?? 2,
            [
              [1, '跳过'],
              [2, '阻塞']
            ],
            (v) => assign('failStrategy', Number(v))
          )
        )
      );
      if (Number(stage.nodeType) === 1) pan.append(jobChoice(n));
      if (Number(stage.nodeType) === 2) {
        const decision = (n.decision ||= { expressionType: 1, defaultDecision: 0, nodeExpression: '' });
        pan.append(
          field(
            '判定引擎',
            select(
              decision.expressionType,
              [
                [1, 'SpEL'],
                [2, 'Aviator'],
                [3, 'QLExpress']
              ],
              (v) => {
                decision.expressionType = Number(v);
                dirty = true;
              }
            )
          ),
          field(
            '条件表达式',
            htmlInput(
              decision.nodeExpression,
              (v) => {
                decision.nodeExpression = v;
                dirty = true;
              },
              'area'
            )
          ),
          action('验证表达式', () => expression(n), 'compact')
        );
      }
      const add = (parent, type) =>
        changeGraph(G.stageAfter(doc.nodeConfig, parent, type), [
          ...parent,
          'childNode',
          'conditionNodes',
          0
        ]);
      pan.append(
        el('h4', '', '编排'),
        inline(
          action('后接任务', () => add(path, 1)),
          action('后接判断', () => add(path, 2)),
          action('后接回调任务', () => add(path, 'callback'))
        ),
        inline(
          action('添加同级分支', () => changeGraph(G.branch(doc.nodeConfig, stagePath, 'add'), path)),
          action('合流后接任务', () => add(stagePath, 1))
        ),
        inline(
          action('上移', () =>
            changeGraph(G.branch(doc.nodeConfig, stagePath, 'up', index), [
              ...stagePath,
              'conditionNodes',
              Math.max(0, index - 1)
            ])
          ),
          action('下移', () =>
            changeGraph(G.branch(doc.nodeConfig, stagePath, 'down', index), [
              ...stagePath,
              'conditionNodes',
              Math.min(index + 1, stage.conditionNodes.length - 1)
            ])
          )
        )
      );
      if (n.decision?.defaultDecision != 1)
        pan.append(
          action(
            stage.conditionNodes.length === 1 ? '移除此阶段' : '移除此分支',
            async () => {
              if (
                await confirmAction('移除所选节点？', '移除 ' + n.nodeName + ' 及其独立子分支；保存后生效。')
              )
                changeGraph(
                  stage.conditionNodes.length === 1
                    ? G.removeStage(doc.nodeConfig, stagePath)
                    : G.branch(doc.nodeConfig, stagePath, 'remove', index)
                );
            },
            'danger compact'
          )
        );
      return pan;
    }
    function panel() {
      const isRun = mode === 'run',
        edit = mode === 'edit',
        nav = action(
          '← ' + (isRun ? '运行记录' : '工作流定义'),
          async () => {
            if (await leave()) closePanel();
          },
          'link'
        );
      if (treeBusy || treeError || !doc) return [nav, el('div', 'wf-empty', treeError || '正在读取工作流…')];
      const title = el(
        'div',
        'wf-title',
        nav,
        el('h2', '', doc.workflowName || (edit ? '新建工作流' : '工作流')),
        isRun ? status(run.taskBatchStatus, true) : status(doc.workflowStatus)
      );
      const tools = inline();
      if (edit) tools.append(action('保存工作流', save, 'primary'));
      else if (isRun) {
        tools.append(action('刷新运行图', () => open(run, true)));
        if (write && [1, 2].includes(Number(run.taskBatchStatus)))
          tools.append(action('停止运行', () => runAction('stop')));
        if (write) tools.append(action('删除记录', () => runAction('delete'), 'danger'));
      } else {
        tools.append(
          action('运行记录', () => toTab('runs', String(doc.id))),
          action('导出定义', () => transfer('export', doc))
        );
        if (write)
          tools.append(
            action(
              '编辑定义',
              () => {
                mode = 'edit';
                render();
              },
              'primary'
            ),
            action('立即运行', () => definitionAction(doc, 'trigger')),
            action(Number(doc.workflowStatus) ? '停用' : '启用', () => definitionAction(doc, 'status')),
            action('删除', () => definitionAction(doc, 'delete'), 'danger')
          );
      }
      return [
        el('div', 'wf-top', title, tools),
        isRun
          ? el(
              'div',
              'wf-run-meta',
              meta('批次 ID', run.id),
              meta('执行时间', run.executionAt),
              meta('分组', run.groupName)
            )
          : properties(),
        el('div', 'wf-workspace', canvas(), el('aside', 'wf-inspector', inspector()))
      ];
    }
    function render() {
      if (!current()) return;
      const box = el('div', 'wf-module', ...(mode === 'list' ? renderList() : panel()));
      if (notice) {
        const msg = el(
          'div',
          'wf-message',
          notice,
          action('关闭', () => setMessage(''), 'compact')
        );
        msg.setAttribute('role', 'status');
        box.prepend(msg);
      }
      if (writing) {
        box.setAttribute('aria-busy', 'true');
        for (const b of box.querySelectorAll('button,input,textarea,select')) b.disabled = true;
      }
      const previous = root.querySelector(':scope > .wf-module');
      if (previous) previous.replaceWith(box);
      else root.replaceChildren(box);
    }
    load();
    return () => {
      alive = false;
      listTicket++;
      detailTicket++;
      if (promptResolve) promptResolve();
    };
  };
})();
