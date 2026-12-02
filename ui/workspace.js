(() => {
  'use strict';
  const fileLimit = 4 * 1024 * 1024;

  function transferFiles(host) {
    const bridge = host?.fileTransfer;
    const caps = host?.capabilities?.fileTransfer || {};
    return {
      async read() {
        if (!caps.pick || !caps.read || !bridge) {
          return new Promise((resolve, reject) => {
            const input = document.createElement('input');
            input.type = 'file';
            input.accept = '.json,application/json';
            input.oncancel = () => resolve(null);
            input.onchange = async () => {
              const file = input.files[0];
              if (!file) return resolve(null);
              if (file.size > fileLimit) return reject(Error('配置文件超过 4 MiB'));
              try {
                resolve(await file.text());
              } catch (error) {
                reject(error);
              }
            };
            input.click();
          });
        }
        const file = (await bridge.pick({ multiple: false }))?.files?.[0];
        if (!file) return null;
        try {
          if (file.size > fileLimit) throw Error('配置文件超过 4 MiB');
          const decoder = new TextDecoder('utf-8', { fatal: true });
          const parts = [];
          for (let offset = 0; ; ) {
            const chunk = await bridge.read(file.handleId, offset, 128 * 1024);
            const bytes = Uint8Array.from(atob(chunk.dataBase64), (c) => c.charCodeAt(0));
            offset += bytes.length;
            if (offset > fileLimit || bytes.length !== chunk.length || (!bytes.length && !chunk.eof))
              throw Error('文件传输长度异常');
            parts.push(decoder.decode(bytes, { stream: !chunk.eof }));
            if (chunk.eof) return parts.join('');
          }
        } finally {
          await bridge.cancel(file.handleId);
        }
      },
      async save(name, text) {
        const bytes = new TextEncoder().encode(text);
        if (bytes.length > fileLimit) throw Error('导出超过 4 MiB，请缩小导出范围');
        if (!caps.beginSave || !bridge) {
          const url = URL.createObjectURL(new Blob([bytes], { type: 'application/json' }));
          const a = document.createElement('a');
          a.download = name;
          a.href = url;
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
          return true;
        }
        const target = await bridge.beginSave({ name, contentType: 'application/json', size: bytes.length });
        if (!target) return false;
        try {
          const size = Math.min(target.chunkBytes || 128 * 1024, 128 * 1024);
          for (let offset = 0; offset < bytes.length; ) {
            const chunk = bytes.subarray(offset, offset + size);
            const result = await bridge.write(target.handleId, offset, chunk);
            if (result.nextOffset !== offset + chunk.length) throw Error('文件写入长度异常');
            offset = result.nextOffset;
          }
          await bridge.finish(target.handleId);
          return true;
        } catch (error) {
          await bridge.cancel(target.handleId);
          throw error;
        }
      }
    };
  }

  class Workspace {
    constructor(options) {
      Object.assign(this, options);
      this.memories = new Map();
      this.cleanups = [];
    }
    clear() {
      this.ctx = null;
      this.key = null;
      this.guard = null;
      this.leaving = false;
      for (const fn of this.cleanups.splice(0).reverse()) {
        try {
          fn();
        } catch (error) {
          console.error(error);
        }
      }
      this.root.replaceChildren();
    }
    async mayLeave() {
      if (!this.guard) return true;
      if (this.leaving) return false;
      const current = this.ctx;
      this.leaving = true;
      try {
        return !!(await this.guard()) && this.ctx === current;
      } finally {
        if (this.ctx === current) this.leaving = false;
      }
    }
    select(view, scope) {
      const key = JSON.stringify([scope.connectionId, scope.namespaceId, scope.groupName, view]);
      if (this.key === key) {
        Object.assign(this.ctx.scope, scope);
        return this.ctx;
      }
      this.clear();
      const owner = JSON.stringify([scope.connectionId, scope.namespaceId]);
      if (owner !== this.owner) {
        this.memories.clear();
        this.owner = owner;
      }
      if (!this.memories.has(key)) this.memories.set(key, {});
      this.key = key;
      const invoke = (name, args) =>
        this.invoke(name, { ...args, connectionId: scope.connectionId, namespaceId: scope.namespaceId });
      const ctx = {
        scope: { ...scope },
        memory: this.memories.get(key),
        files: this.files,
        active: () => this.ctx === ctx,
        beforeLeave: (fn) => {
          if (ctx.active()) this.guard = fn;
        },
        onDispose: (fn) => {
          if (ctx.active()) this.cleanups.push(fn);
          else fn();
        },
        call: async (name, args = {}) => {
          if (!ctx.active() && name !== 'closeLog') throw Error('工作区已切换，请重新打开操作');
          return invoke(name, args);
        },
        release: (name, args) =>
          name === 'closeLog' ? invoke(name, args) : Promise.reject(Error('无效的订阅')),
        refresh: () => ctx.active() && this.refresh?.(),
        log: (options) => ctx.active() && this.log?.(options, ctx)
      };
      this.ctx = ctx;
      const clean = this.modules[view]?.(this.root, ctx);
      if (typeof clean === 'function') ctx.onDispose(clean);
      return ctx;
    }
  }
  const api = { Workspace, transferFiles };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else {
    window.SnailWorkspace = api;
    window.SnailModules = window.SnailModules || {};
  }
})();
