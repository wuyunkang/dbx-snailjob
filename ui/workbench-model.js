(() => {
  'use strict';

  const SIZE = 20;
  const filters = () => ({ search: '', group: '', status: '', jobId: '', jobLabel: '' });
  const blankList = () => ({ items: [], total: 0, busy: false, error: '' });
  const message = error => String(error?.message || error || '请求失败');
  const nextTriggerTime = row => Number(row.jobStatus) === 1 ? row.nextTriggerAt : null;
  const pageRange = (total, page, size) => ({
    start: total ? (page - 1) * size + 1 : 0,
    end: Math.min(page * size, total),
    pages: Math.max(1, Math.ceil(total / size))
  });
  const initial = () => ({
    connectionId: '', info: null, namespaceId: '', namespaces: [], groups: [], groupError: '', loadingGroups:false,
    view: 'jobs', filters: filters(), page: 1, size: SIZE, list: blankList(),
    detail: null, action: null, connecting: false, error: '', notice: null
  });

  class Workbench {
    constructor(invoke, update = () => {}) {
      this.invoke = invoke;
      this.update = update;
      this.state = initial();
      this.connectionEpoch = 0;
      this.scopeEpoch = 0;
      this.listEpoch = 0;
      this.detailEpoch = 0;
      this.positions = new Map();
    }

    emit() { this.update(this.state); }

    call(method, params = {}) {
      return this.invoke('snail/' + method, {
        ...params, connectionId: this.state.connectionId, namespaceId: this.state.namespaceId
      });
    }

    async connect(context = {}) {
      const connection = ++this.connectionEpoch;
      ++this.scopeEpoch;
      ++this.listEpoch;
      ++this.detailEpoch;
      this.state = initial();
      this.positions.clear();
      const s = this.state;
      s.connectionId = String(context.connectionId || context.id || '');
      s.connecting = Boolean(s.connectionId);
      this.emit();
      if (!s.connectionId) return;
      try {
        const info = await this.call('info');
        if (connection !== this.connectionEpoch) return;
        s.info = info;
        const result = await this.call('namespaces');
        if (connection !== this.connectionEpoch) return;
        s.namespaces = result.items || [];
        const preferred = info.namespaceId || '';
        s.namespaceId = preferred
          ? s.namespaces.find(space => String(space.id) === String(preferred))?.id || ''
          : s.namespaces[0]?.id || '';
        if (preferred && !s.namespaceId) throw Error('当前账号无权访问配置的命名空间');
        s.connecting = false;
        if (s.namespaceId) await this.loadScope();
      } catch (error) {
        if (connection !== this.connectionEpoch) return;
        s.error = message(error);
      } finally {
        if (connection === this.connectionEpoch) { s.connecting = false; this.emit(); }
      }
    }

    async setNamespace(id) {
      const s = this.state;
      if (s.action?.busy || id === s.namespaceId || !s.namespaces.some(space => String(space.id) === id)) return;
      s.namespaceId = id;
      this.positions.clear();
      s.error = '';
      s.page = 1;
      s.filters = filters();
      s.detail = null;
      s.action = null;
      s.notice = null;
      ++this.detailEpoch;
      await this.loadScope();
    }

    async loadScope() {
      const scope = ++this.scopeEpoch;
      const s = this.state;
      s.groups = [];
      s.groupError = '';
      s.loadingGroups = true;
      await Promise.all([
        this.call('groups').then(result => {
          if (scope === this.scopeEpoch) s.groups = result.items || [];
        }).catch(error => {
          if (scope === this.scopeEpoch) s.groupError = message(error);
        }).finally(() => { if (scope === this.scopeEpoch) {s.loadingGroups=false;this.emit();} }),
        this.loadList()
      ]);
    }

    async switchView(view, job = null) {
      const s = this.state;
      if (s.action?.busy || !['jobs','runs','workflows','retry','monitor','alerts'].includes(view)) return;
      if (s.view === view && !job) return;
      this.positions.set(s.view, {filters:{...s.filters},page:s.page});
      const group = s.filters.group;
      const position = job ? undefined : this.positions.get(view);
      s.view = view;
      s.filters = {...filters(),...position?.filters,group};
      if (job) { s.filters.jobId = String(job.id); s.filters.jobLabel = job.jobName || job.id; }
      s.page = position?.filters.group === group ? position.page : 1;
      s.detail = null;
      s.action = null;
      s.notice = null;
      ++this.detailEpoch;
      await this.loadList();
    }

    async filter(change) {
      Object.assign(this.state.filters, change);
      this.state.page = 1;
      await this.loadList();
    }

    async setPage(page) {
      const s = this.state;
      if (page < 1 || page > pageRange(s.list.total,s.page,s.size).pages || page === s.page) return;
      s.page = page;
      await this.loadList();
    }

    async loadList(allowClamp = true) {
      const request = ++this.listEpoch;
      const s = this.state;
      if (!s.namespaceId) return;
      if (!['jobs','runs'].includes(s.view)) {s.list=blankList();this.emit();return;}
      const f = s.filters;
      const jobs = s.view === 'jobs';
      const params = { page: s.page, size: s.size };
      if (f.group) params.groupName = f.group;
      if (f.status !== '') params[jobs ? 'jobStatus' : 'taskBatchStatus'] = Number(f.status);
      if (jobs && f.search.trim()) params.jobName = f.search.trim();
      if (!jobs && (f.jobId || f.search.trim())) params.jobId = f.jobId || f.search.trim();
      s.list = { ...blankList(), busy: true };
      this.emit();
      try {
        const data = await this.call(s.view, params);
        if (request !== this.listEpoch) return;
        const total = Number(data.total) || 0;
        const lastPage = pageRange(total,s.page,s.size).pages;
        if (allowClamp && s.page > lastPage) {
          s.page = lastPage;
          await this.loadList(false);
          return;
        }
        s.list = { ...blankList(), items: data.items || [], total };
      } catch (error) {
        if (request === this.listEpoch) s.list = { ...blankList(), error: message(error) };
      }
      if (request === this.listEpoch) this.emit();
    }

    async openDetail(kind, row, page = 1) {
      const request = ++this.detailEpoch;
      const s = this.state;
      s.detail = { kind, row, page, busy: true, data: null, error: '' };
      this.emit();
      try {
        const data = kind === 'job'
          ? await this.call('job', { id: String(row.id) })
          : await this.call('tasks', { jobId: String(row.jobId), taskBatchId: String(row.id), page, size: SIZE });
        if (request === this.detailEpoch) s.detail = { ...s.detail, data, busy: false };
      } catch (error) {
        if (request === this.detailEpoch) s.detail = { ...s.detail, error: message(error), busy: false };
      }
      if (request === this.detailEpoch) this.emit();
    }

    closeDetail() { ++this.detailEpoch; this.state.detail = null; this.emit(); }

    prepare(kind, row) {
      const s = this.state;
      if (s.info?.readOnly !== false || s.action?.busy || !row || !['trigger','status'].includes(kind)) return;
      s.action = { kind, row, busy: false, status: Number(row.jobStatus) === 1 ? 0 : 1 };
      this.emit();
    }

    cancel() { if (!this.state.action?.busy) { this.state.action = null; this.emit(); } }

    async commit() {
      const s = this.state;
      const action = s.action;
      if (!action || action.busy || s.info?.readOnly !== false) return;
      action.busy = true;
      const scope = this.scopeEpoch;
      this.emit();
      try {
        const params = { id: String(action.row.id), confirmed: true };
        if (action.kind === 'status') params.status = action.status;
        await this.call(action.kind, params);
        if (scope !== this.scopeEpoch) return;
        s.action = null;
        s.notice = { text: action.kind === 'trigger' ? '已提交执行请求，可在执行记录中查看。' : (action.status ? '已启用任务。' : '已停用任务。'), error: false };
        const detail = s.detail;
        await Promise.all([this.loadList(), detail?.kind === 'job' ? this.openDetail('job', detail.row) : Promise.resolve()]);
      } catch (error) {
        if (scope !== this.scopeEpoch) return;
        s.action = null;
        s.notice = { text: message(error), error: true };
      }
      if (scope === this.scopeEpoch) this.emit();
    }
  }

  const api = { Workbench, pageRange, nextTriggerTime };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else window.SnailWorkbench = api;
})();
