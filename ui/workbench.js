(() => {
  'use strict';

  const $ = id => document.getElementById(id);
  const paths = {
    plus:'<path d="M12 5v14M5 12h14"/>',
    download:'<path d="M12 3v11m-4-4 4 4 4-4M4 16v4h16v-4"/>',
    upload:'<path d="M12 15V4m-4 4 4-4 4 4M4 16v4h16v-4"/>',
    chip:'<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 3v3m6-3v3m-6 12v3m6-3v3M3 9h3m-3 6h3m12-6h3m-3 6h3"/>',
    copy:'<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h3"/>',
    trash:'<path d="M3 6h18M8 6l1-3h6l1 3M6 6l1 14h10l1-14M10 10v6m4-6v6"/>',
    workflow:'<path d="M5 7v9h4m3-12h7v6h-7zM3 3h5v5H3zm9 11h7v6h-7zM8 5h4"/>',
    monitor:'<rect x="2" y="4" width="20" height="15" rx="3"/><path d="M4 13h4l2-5 3 8 2-5h4"/>',
    bell:'<path d="M5 16c2-2 2-4 2-7a5 5 0 0 1 10 0c0 3 0 5 2 7v1H5zm5 4h4"/>',
    jobs:'<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M3 9h18M7 13h4m-4 3h7"/>',
    history:'<path d="M3 11a9 9 0 1 1 2 7M3 4v7h7m2-4v5l3 2"/>',
    link:'<path d="m10 14 4-4m-5 6-1 1a3.5 3.5 0 0 1-5-5l4-4a3.5 3.5 0 0 1 5 0m0 8a3.5 3.5 0 0 0 5 0l4-4a3.5 3.5 0 0 0-5-5l-1 1"/>',
    search:'<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4.5 4.5"/>',
    layers:'<path d="m3 8 9-5 9 5-9 5-9-5Zm0 4 9 5 9-5m-18 4 9 5 9-5"/>',
    filter:'<path d="M4 6h16M7 12h10m-7 6h4"/>',
    refresh:'<path d="M20 7v5h-5m-11 5v-5h5M5.2 8a7.5 7.5 0 0 1 12.7-2L20 9M4 15l2.1 3a7.5 7.5 0 0 0 12.7-2"/>',
    x:'<path d="m6 6 12 12M18 6 6 18"/>', left:'<path d="m14 5-7 7 7 7"/>', right:'<path d="m10 5 7 7-7 7"/>',
    play:'<path d="m8 4 12 8-12 8Z"/>', pause:'<path d="M8 5v14m8-14v14"/>',
    power:'<path d="M12 2v9m-5-7a8 8 0 1 0 10 0"/>',
    lock:'<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 5v2"/>',
    edit:'<path d="m4 16-1 5 5-1L20 8l-4-4Z"/>',
    alert:'<path d="M12 3 2 20h20Zm0 6v4m0 3v.1"/>',
    empty:'<path d="m5 4-3 9v6a1 1 0 0 0 1 1h18a1 1 0 0 0 1-1v-6l-3-9ZM2 13h6l2 3h4l2-3h6"/>',
    spin:'<path d="M21 12a9 9 0 1 1-9-9"/>', detail:'<path d="M5 5h14M5 10h14M5 15h9m-9 4h6"/>'
  };
  const icon = name => '<svg class="ico' + (name === 'spin' ? ' spin' : '') + '" viewBox="0 0 24 24" aria-hidden="true">' + paths[name] + '</svg>';
  document.querySelectorAll('[data-icon]').forEach(el => el.replaceChildren(document.createRange().createContextualFragment(icon(el.dataset.icon))));

  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const text = value => value === null || value === undefined || value === '' ? '—' : String(value);
  function date(value) {
    if (!value) return '—';
    if (/^\d{13}$/.test(String(value))) {
      const d = new Date(Number(value));
      return d.toLocaleString('sv-SE');
    }
    return String(value).replace('T', ' ');
  }
  const triggerNames = {2:'固定间隔',3:'Cron',5:'指定时间',99:'工作流'};
  const taskNames = {1:'集群',2:'广播',3:'静态分片',4:'Map',5:'MapReduce'};
  const resultNames = {1:['等待中','warn'],2:['运行中','blue'],3:['成功','ok'],4:['失败','bad'],5:['已停止',''],6:['已取消','']};
  function status(value, jobs) {
    const known = jobs ? {1:['已启用','ok'],0:['已停用','']} : resultNames;
    const [label, color] = known[value] || ['未知',''];
    return '<span class="badge ' + color + '">' + label + '</span>';
  }
  function interval(row) {
    if (Number(row.triggerType) === 2 && row.triggerInterval != null) return row.triggerInterval + ' 秒';
    return text(row.triggerInterval);
  }
  function button(action, label, symbol, index = '', attrs = '') {
    return '<button type="button" class="icon-button ' + (action === 'trigger' ? 'run' : '') + '" data-action="' + action + '" data-index="' + index + '" aria-label="' + esc(label) + '" title="' + esc(label) + '" ' + attrs + '>' + icon(symbol) + '</button>';
  }
  function blank(symbol, title, body = '', action = '', label = '') {
    return '<div class="blank ' + (symbol === 'alert' ? 'error' : '') + '"><span class="blank-icon">' + icon(symbol) + '</span><h3>' + esc(title) + '</h3>' + (body ? '<p>' + esc(body) + '</p>' : '') + (action ? '<button class="button" type="button" data-action="' + action + '">' + esc(label) + '</button>' : '') + '</div>';
  }
  const setHTML = (element, html) => { if (element.innerHTML !== html) element.innerHTML = html; };
  function options(element, items, selected) {
    const key = JSON.stringify(items);
    if (element.dataset.options !== key) {
      element.replaceChildren(...items.map(([value, name]) => new Option(name, String(value))));
      element.dataset.options = key;
    }
    element.value = String(selected);
  }
  function field(label, value) { return '<dt>' + esc(label) + '</dt><dd>' + esc(text(value)) + '</dd>'; }
  function jobButton(action,label,primary=false) {
    const symbols = {create:'plus',edit:'edit',copy:'copy',delete:'trash',deleteBatch:'trash',
      executors:'chip',export:'download',import:'upload',tree:'workflow',retry:'refresh',stop:'pause'};
    const tone = primary ? ' primary' : ['delete','deleteBatch'].includes(action) ? ' danger' : action==='stop' ? ' caution' : '';
    return '<button type="button" class="button'+tone+'" data-job-act="'+action+'">'+icon(symbols[action])+esc(label)+'</button>';
  }
  function controls(page, pages, prefix) {
    return '<div class="page-controls">' + button(prefix + '-prev','上一页','left','','' + (page <= 1 ? 'disabled' : '')) + '<span>' + page + ' / ' + pages + '</span>' + button(prefix + '-next','下一页','right','',page >= pages ? 'disabled' : '') + '</div>';
  }
  function listRows(s) {
    const list = s.list;
    if (list.busy) return blank('spin','正在读取…');
    if (list.error) return blank('alert','读取失败',list.error,'retry-list','重新读取');
    const activeFilters = Object.entries(s.filters).some(([key,value]) => key !== 'jobLabel' && value !== '');
    if (!list.items.length) {
      if (activeFilters) return blank('search','没有匹配的记录','', 'reset-filters','清除筛选');
      return blank('empty',s.view === 'jobs' ? '当前命名空间还没有任务' : '暂无执行记录');
    }
    const jobs = s.view === 'jobs';
    const headings = [
      ['', jobs ? '任务名称' : '执行批次'], ['optional-group','分组'], ['', '状态'],
      ['optional-rule', jobs ? '触发方式' : '任务 ID'], ['optional-time', jobs ? '下次触发' : '执行时间'], ['actions-title','操作']
    ];
    const header = headings.map(([cls,label]) => '<th scope="col" class="' + cls + '">' + label + '</th>').join('');
    const rows = list.items.map((row, i) => {
      const title = jobs ? row.jobName || row.id : '#' + row.id;
      const sub = jobs ? '#' + row.id : row.jobName || ('任务 #' + row.jobId);
      const name = '<button type="button" data-action="detail" data-index="' + i + '" class="row-title ellipsis" title="' + esc(title) + '">' + esc(title) + '</button><span class="secondary ellipsis ' + (jobs ? 'mono' : '') + '" title="' + esc(sub) + '">' + esc(sub) + '</span>';
      const rule = jobs ? '<span>' + esc(triggerNames[row.triggerType] || text(row.triggerType)) + '</span><span class="mono secondary ellipsis" title="' + esc(interval(row)) + '">' + esc(interval(row)) + '</span>' : '<span class="mono">#' + esc(row.jobId) + '</span>';
      let actions = jobs && s.info?.readOnly === false
        ? button('trigger','立即执行','play',i) + button('status',Number(row.jobStatus) === 1 ? '停用任务' : '启用任务',Number(row.jobStatus) === 1 ? 'pause' : 'power',i)
        : button('detail',jobs ? '查看任务详情' : '查看执行明细','detail',i);
      if (jobs && !s.info.readOnly) actions+=button('edit-job','编辑任务','edit',i);
      return '<tr><td>' + name + '</td><td class="optional-group"><span class="ellipsis" title="' + esc(row.groupName) + '">' + esc(text(row.groupName)) + '</span></td><td>' + status(jobs ? row.jobStatus : row.taskBatchStatus,jobs) + '</td><td class="optional-rule">' + rule + '</td><td class="optional-time mono">' + esc(date(jobs ? window.SnailWorkbench.nextTriggerTime(row) : row.executionAt)) + '</td><td><div class="actions">' + actions + '</div></td></tr>';
    }).join('');
    return '<div class="table-wrap"><table aria-label="' + (jobs ? '调度任务' : '执行记录') + '"><thead><tr>' + header + '</tr></thead><tbody>' + rows + '</tbody></table></div>';
  }

  function detailContent(d, s) {
    if (d.busy) return blank('spin','正在读取…');
    if (d.error) return blank('alert','读取失败',d.error,'retry-detail','重新读取');
    if (d.kind === 'job') {
      const row = d.data;
      const actions = '<div class="detail-actions"><button class="button" type="button" data-action="job-runs">' + icon('history') + '执行记录</button>' + (s.info?.readOnly === false ? '<button class="button primary" type="button" data-action="detail-trigger">' + icon('play') + '立即执行</button><button class="button" type="button" data-action="detail-status">' + (Number(row.jobStatus) === 1 ? '停用任务' : '启用任务') + '</button>'+jobButton('edit','编辑')+jobButton('copy','复制')+jobButton('delete','删除') : '') + jobButton('export','导出')+'</div>';
      const fields = field('分组',row.groupName) + field('执行器',row.executorInfo) + field('任务类型', taskNames[row.taskType] || row.taskType) + field('触发方式',triggerNames[row.triggerType] || row.triggerType) + field('触发配置',interval(row)) + field('下次触发',date(window.SnailWorkbench.nextTriggerTime(row))) + field('更新时间',date(row.updateDt));
      return '<div class="detail-hero">' + status(row.jobStatus,true) + '<h3>' + esc(text(row.jobName)) + '</h3><span class="secondary mono">#' + esc(row.id) + '</span>' + actions + '</div><section class="detail-section"><h3>调度配置</h3><dl class="details-grid">' + fields + '</dl></section>' + (row.argsStr ? '<section class="detail-section"><h3>任务参数</h3><pre>' + esc(row.argsStr) + '</pre></section>' : '') + (row.description ? '<section class="detail-section"><h3>任务说明</h3><pre>' + esc(row.description) + '</pre></section>' : '');
    }
    const row = d.row;
    const meta = field('批次 ID',row.id) + field('任务 ID',row.jobId) + field('分组',row.groupName) + field('执行时间',date(row.executionAt));
    const items = d.data.items || [];
    const tasks = items.map((t,i) => '<details class="task-item"' + (i === 0 ? ' open' : '') + '><summary>' + esc(t.taskName || ('任务项 #' + t.id)) + status(t.taskStatus,false) + '</summary><dl class="details-grid">' + field('任务项 ID',t.id) + field('执行节点',t.clientInfo) + field('重试次数',t.retryCount) + field('更新时间',date(t.updateDt)) + '</dl>' + (t.resultMessage ? '<p class="result-label">执行结果</p><pre>' + esc(t.resultMessage) + '</pre>' : '<p class="result-label">暂无执行结果</p>') + '</details>').join('');
    const total = Number(d.data.total) || 0;
    const pager = total > 20 ? controls(d.page,window.SnailWorkbench.pageRange(total,d.page,20).pages,'tasks') : '';
    const batchActions=jobButton('tree','执行树与日志')+(!s.info.readOnly?jobButton('stop','停止批次')+jobButton('retry','重试批次')+jobButton('deleteBatch','删除批次'):'');
    return '<div class="detail-hero">' + status(row.taskBatchStatus,false) + '<h3>' + esc(row.jobName || ('任务 #' + row.jobId)) + '</h3><dl class="details-grid">' + meta + '</dl><div class="detail-actions">'+batchActions+'</div></div><section class="detail-section"><h3>执行明细（' + total + '）</h3>' + (tasks || blank('empty','该批次还没有执行项')) + pager + '</section>';
  }

  let model, context, workspace, timer, composing = false, searchScope = '', lastDetail, lastAction;
  const titles={jobs:'调度任务',runs:'执行记录',workflows:'工作流',retry:'重试管理',monitor:'运行监控',alerts:'告警管理'};
  const later = callback => { clearTimeout(timer); timer = setTimeout(callback, 340); };
  function render(s) {
    const jobs = s.view === 'jobs';
    const connectionName = s.info?.name || context?.connectionName || context?.name;
    setHTML($('connection-name'),connectionName ? icon('link') + '<span>' + esc(connectionName) + '</span>' : '');
    $('access').hidden = !s.info;
    $('access').classList.toggle('writable',s.info?.readOnly===false);
    setHTML($('access'),s.info ? icon(s.info.readOnly !== false ? 'lock' : 'edit') + (s.info.readOnly !== false ? '只读' : '可管理') : '');
    $('namespace-wrap').hidden = !s.namespaces.length;
    options($('namespace'),s.namespaces.map(n => [n.id,n.name || n.id]),s.namespaceId);
    $('namespace').disabled = !!s.action?.busy;
    let note = '';
    if (!s.connectionId) note = blank('link','请选择 SnailJob 连接','从 DBX 连接列表打开一个 SnailJob 连接。');
    else if (s.error) note = blank('alert','连接读取失败',s.error,'reconnect','重新连接');
    else if (s.connecting) note = blank('spin','正在读取连接…');
    else if (!s.namespaceId) note = blank('empty','没有可访问的命名空间','请核对账号的命名空间权限。','reconnect','重新读取');
    setHTML($('connection-message'),note);
    $('workspace').hidden = !!note;
    $('group-wrap').hidden=!!note;
    $('page-title').textContent=titles[s.view];
    $('job-panel').hidden=!['jobs','runs'].includes(s.view);
    setHTML($('page-actions'),jobs?jobButton('executors','执行器')+jobButton('export','导出')+(!s.info?.readOnly?jobButton('import','导入')+jobButton('create','新建任务',true):''):'');
    if (note || ($('job-panel').hidden && s.loadingGroups)) workspace?.clear();
    else workspace?.select(s.view,{connectionId:s.connectionId,namespaceId:s.namespaceId,groupName:s.filters.group,groups:s.groups,readOnly:s.info?.readOnly!==false,info:s.info});
    document.querySelectorAll('[data-view]').forEach(el => {
      if (el.dataset.view === s.view) el.setAttribute('aria-current','page');
      else el.removeAttribute('aria-current');
    });
    const scope = [s.connectionId,s.namespaceId,s.view,s.filters.jobId].join('|');
    if (scope !== searchScope) { clearTimeout(timer); searchScope = scope; $('search').value = s.filters.search; }
    if (document.activeElement !== $('search')) $('search').value = s.filters.jobId || s.filters.search;
    const placeholder = jobs ? '搜索任务名称' : '按任务 ID 查询';
    $('search').placeholder = placeholder;
    $('search').setAttribute('aria-label',placeholder);
    $('search').disabled = Boolean(s.filters.jobId);
    $('search').inputMode = jobs ? 'search' : 'numeric';
    options($('group'),[['','全部分组'],...s.groups.map(g => [g,g])],s.filters.group);
    const statuses = jobs ? [[1,'已启用'],[0,'已停用']] : Object.entries(resultNames).map(([key,[label]]) => [key,label]);
    options($('status'),[['','全部状态'],...statuses],s.filters.status);
    $('refresh').disabled = s.list.busy;
    const scopeItems = [];
    if (s.filters.jobId) scopeItems.push('任务：' + esc(s.filters.jobLabel) + ' <button type="button" data-action="reset-job">清除</button>');
    if (s.groupError) scopeItems.push('分组读取失败：' + esc(s.groupError) + ' <button type="button" data-action="retry-groups">重试</button>');
    $('scope-note').hidden = !scopeItems.length;
    setHTML($('scope-note'),scopeItems.join(' · '));
    $('notice').hidden = !s.notice && !(s.groupError && $('job-panel').hidden);
    if (s.notice) {
      $('notice').classList.toggle('error',s.notice.error);
      setHTML($('notice'),'<span>' + esc(s.notice.text) + '</span>' + button('dismiss','关闭提示','x'));
    } else if(s.groupError && $('job-panel').hidden){$('notice').classList.add('error');setHTML($('notice'),esc(s.groupError)+' <button type="button" class="button" data-action="retry-groups">重新读取分组</button>');}
    setHTML($('rows'),note ? '' : listRows(s));
    const range = window.SnailWorkbench.pageRange(s.list.total,s.page,s.size);
    $('pagination').hidden = !!note || s.list.busy || !!s.list.error;
    setHTML($('pagination'),'<span>共 ' + esc(s.list.total) + (jobs ? ' 项任务' : ' 条记录') + (s.list.total > s.size ? ' · ' + range.start + '–' + range.end : '') + '</span>' + controls(s.page,range.pages,'page'));
    if (s.detail) {
      $('detail-title').textContent = s.detail.kind === 'job' ? '任务详情' : '批次详情';
      if (lastDetail !== s.detail) {
        lastDetail = s.detail;
        $('detail-body').innerHTML = detailContent(s.detail,s);
        $('detail-body').scrollTop = 0;
      }
      if (!$('detail').open) $('detail').showModal();
    } else if ($('detail').open) { $('detail').close(); lastDetail = null; }
    const a = s.action;
    if (a) {
      if (lastAction !== a) {
        lastAction = a;
        const trigger = a.kind === 'trigger';
        const title = trigger ? '立即执行任务' : a.status ? '启用任务' : '停用任务';
        $('confirm-title').textContent = title;
        $('confirm-copy').textContent = trigger ? '将向 SnailJob 提交一次手动执行请求。' : a.status ? '任务将按已配置的触发规则调度。' : '后续调度将暂停，已运行的批次仍可在执行记录中查看。';
        $('confirm-symbol').innerHTML = icon(trigger ? 'play' : a.status ? 'power' : 'pause');
        $('confirm-target').innerHTML = field('命名空间',s.namespaces.find(n => n.id === s.namespaceId)?.name || s.namespaceId) + field('任务',a.row.jobName) + field('任务 ID',a.row.id);
        $('confirm-commit').dataset.label = title;
      }
      $('confirm-commit').disabled = a.busy;
      $('confirm').querySelector('[data-action="cancel"]').disabled = a.busy;
      $('confirm-commit').textContent = a.busy ? '提交中…' : $('confirm-commit').dataset.label;
      if (!$('confirm').open) $('confirm').showModal();
    } else if ($('confirm').open) { $('confirm').close(); lastAction = null; }
  }

  function searchNow() {
    clearTimeout(timer);
    if (composing || !model || $('search').disabled) return;
    const input = $('search').value.trim();
    if (!model.state.namespaceId || input === model.state.filters.search) return;
    model.filter({ search: input });
  }
  $('filters').addEventListener('submit',e => { e.preventDefault(); searchNow(); });
  $('search').addEventListener('compositionstart',() => { composing = true; clearTimeout(timer); });
  $('search').addEventListener('compositionend',() => { composing = false; later(searchNow); });
  $('search').addEventListener('input',() => { if (!composing) later(searchNow); });
  $('group').addEventListener('change',async e => {
    const group=e.target.value;e.target.value=model.state.filters.group;
    if(await workspace.mayLeave())model.filter({group});
  });
  $('status').addEventListener('change',e => model.filter({ status:e.target.value, search:$('search').disabled ? '' : $('search').value.trim() }));
  $('namespace').addEventListener('change',async e => {
    const id=e.target.value;e.target.value=model.state.namespaceId;
    if(await workspace.mayLeave())model.setNamespace(id);
  });
  $('refresh').addEventListener('click',() => {
    if (!$('search').disabled && $('search').value.trim() !== model.state.filters.search) searchNow();
    else model.loadList();
  });
  document.addEventListener('click',async e => {
    const el = e.target.closest('button');
    if (!el || !model || el.disabled) return;
    const s = model.state;
    if (el.matches('nav.views [data-view]')) {
      if(el.dataset.view!==s.view && await workspace.mayLeave())model.switchView(el.dataset.view);
      return;
    }
    if(el.closest('#module-root')) return;
    const row = s.list.items[Number(el.dataset.index)];
    if(el.dataset.jobAct || el.dataset.action==='edit-job'){
      const action=el.dataset.jobAct||'edit';
      const target=el.closest('#detail')?(s.detail?.kind==='job'?s.detail.data:s.detail?.row):el.dataset.index!==undefined?row:null;
      if(workspace.ctx) window.SnailJobActions.open(action,target,workspace.ctx);
      return;
    }
    switch (el.dataset.action) {
      case 'detail': model.openDetail(s.view === 'jobs' ? 'job' : 'run',row); break;
      case 'close-detail': model.closeDetail(); break;
      case 'retry-detail': model.openDetail(s.detail.kind,s.detail.row,s.detail.page); break;
      case 'job-runs': model.switchView('runs',s.detail.data); break;
      case 'trigger': case 'status': model.prepare(el.dataset.action,row); break;
      case 'detail-trigger': model.prepare('trigger',s.detail.data); break;
      case 'detail-status': model.prepare('status',s.detail.data); break;
      case 'commit': model.commit(); break;
      case 'cancel': model.cancel(); break;
      case 'reconnect': model.connect(context); break;
      case 'retry-list': model.loadList(); break;
      case 'retry-groups': model.loadScope(); break;
      case 'reset-job': model.filter({jobId:'',jobLabel:'',search:''}); break;
      case 'reset-filters': $('search').value = ''; model.filter({jobId:'',jobLabel:'',search:'',group:'',status:''}); break;
      case 'dismiss': s.notice = null; model.emit(); break;
      case 'page-prev': model.setPage(s.page-1); break;
      case 'page-next': model.setPage(s.page+1); break;
      case 'tasks-prev': model.openDetail('run',s.detail.row,s.detail.page-1); break;
      case 'tasks-next': model.openDetail('run',s.detail.row,s.detail.page+1); break;
    }
  });
  $('detail').addEventListener('cancel',e => { e.preventDefault(); model.closeDetail(); });
  $('confirm').addEventListener('cancel',e => { e.preventDefault(); model.cancel(); });
  async function boot() {
    const host = window.dbxPlugin;
    if (!host) { $('connection-message').innerHTML = blank('link','请在 DBX 中打开工作台','新建并打开 SnailJob 连接后即可查看任务。'); return; }
    await host.ready;
    workspace=new window.SnailWorkspace.Workspace({
      modules:window.SnailModules,root:$('module-root'),files:window.SnailWorkspace.transferFiles(host),
      invoke:(name,args)=>host.invoke('snail/'+name,args,{timeoutMs:30000}),
      log:(opts,ctx)=>window.SnailJobActions.log(opts,ctx),
      refresh:async()=>{model.closeDetail();return model.loadList();}
    });
    window.addEventListener('pagehide',()=>workspace.clear());
    model = new window.SnailWorkbench.Workbench((method,params) => host.invoke(method,params,{timeoutMs:30000}),render);
    const updateContext = next => {
      const previous = context?.connectionId || context?.id || '';
      context = next || {};
      if ((context.connectionId || context.id || '') !== previous || !model.state.info) model.connect(context);
    };
    host.onContext?.(updateContext);
    updateContext(host.context);
  }
  boot().catch(error => { $('connection-message').innerHTML = blank('alert','工作台初始化失败',error?.message); });
})();
