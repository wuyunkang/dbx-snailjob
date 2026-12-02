import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { Workspace, transferFiles } = require('../ui/workspace.js');
const { Workbench } = require('../ui/workbench-model.js');

test('切换命名空间后旧操作不能写入新环境，订阅按历史连接释放', async () => {
  const calls = [],
    contexts = [];
  const workspace = new Workspace({
    modules: {
      retry: (_, ctx) => {
        contexts.push(ctx);
        ctx.onDispose(() => ctx.release('closeLog', { id: '3' }));
      }
    },
    root: { replaceChildren() {} },
    files: {},
    invoke: (name, args) => {
      calls.push([name, args]);
      return true;
    }
  });
  const scope = {
    connectionId: 'c',
    namespaceId: 'a',
    groupName: '',
    groups: [],
    info: { readOnly: false },
    readOnly: false
  };
  workspace.select('retry', scope);
  workspace.select('retry', { ...scope, namespaceId: 'b' });
  assert.equal(contexts[0].active(), false);
  await assert.rejects(() => contexts[0].call('retryTrigger', { confirmed: true }), /已切换/);
  assert.equal(calls[0][1].namespaceId, 'a');
  await contexts[1].call('retries', { namespaceId: 'bad' });
  assert.equal(calls.at(-1)[1].namespaceId, 'b');
});
test('任务与执行记录各自记住筛选页码，跨环境清空', async () => {
  const model = new Workbench(async (method) =>
    method === 'snail/info'
      ? { namespaceId: 'a' }
      : method === 'snail/namespaces'
        ? { items: [{ id: 'a' }, { id: 'b' }] }
        : { items: [], total: 80 }
  );
  await model.connect({ id: 'c' });
  await model.filter({ search: '日报' });
  await model.setPage(2);
  await model.switchView('runs');
  await model.switchView('jobs');
  assert.equal(model.state.page, 2);
  assert.equal(model.state.filters.search, '日报');
  await model.setNamespace('b');
  assert.equal(model.state.filters.search, '');
  assert.equal(model.state.page, 1);
});
test('有未保存编辑时先询问，取消保留当前视图', async () => {
  const w = new Workspace({
    root: { replaceChildren() {} },
    modules: { workflows: (_, ctx) => ctx.beforeLeave(() => false) }
  });
  w.select('workflows', { connectionId: 'c', namespaceId: 'n' });
  assert.equal(await w.mayLeave(), false);
  assert.equal(w.ctx.active(), true);
  w.clear();
  assert.equal(await w.mayLeave(), true);
});
test('宿主分块文件选择、保存和失败清理', async () => {
  const input = new TextEncoder().encode('[{"名称":"例"}]'),
    out = [],
    closed = [];
  const host = {
    capabilities: { fileTransfer: { pick: true, read: true, beginSave: true } },
    fileTransfer: {
      pick: async () => ({ files: [{ handleId: 'in', size: input.length }] }),
      read: async (_, offset) => {
        const c = input.slice(offset, offset + 3);
        return {
          length: c.length,
          eof: offset + c.length >= input.length,
          dataBase64: Buffer.from(c).toString('base64')
        };
      },
      cancel: async (id) => closed.push(id),
      beginSave: async () => ({ handleId: 'out', chunkBytes: 3 }),
      write: async (_, off, data) => {
        out.push(...data);
        return { nextOffset: off + data.length, written: data.length };
      },
      finish: async () => {}
    }
  };
  const files = transferFiles(host);
  const value = await files.read();
  assert.equal(value, '[{"名称":"例"}]');
  assert.deepEqual(closed, ['in']);
  assert.equal(await files.save('配置.json', value), true);
  assert.deepEqual(out, [...input]);
  host.fileTransfer.write = async () => {
    throw Error('写入失败');
  };
  await assert.rejects(() => files.save('配置.json', value), /写入失败/);
  assert.deepEqual(closed, ['in', 'out']);
});
