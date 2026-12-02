import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { Workbench, pageRange, nextTriggerTime } = require('../ui/workbench-model.js');
const empty = { items: [], total: 0 };
const id = '9223372036854775806';
const defer = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const job = { id, jobName: '日报归集', jobStatus: 1 };
function fixture(respond = () => empty, readOnly = false) {
  const calls = [];
  const model = new Workbench(async (method, params) => {
    calls.push({ method, params });
    if (method === 'snail/info') return { name: params.connectionId, namespaceId: 'space', readOnly };
    if (method === 'snail/namespaces') return { items: [{ id: 'space', name: '生产' }, { id: 'test', name: '测试' }], total: 2 };
    if (method === 'snail/groups') return { items: ['report'], total: 1 };
    return respond(method, params);
  });
  return { model, calls };
}

test('从宿主连接获取权限后加载列表，保留字符串 ID', async () => {
  const { model, calls } = fixture(() => ({ items: [job], total: 1 }));
  await model.connect({ connectionId: 'alpha' });
  assert.equal(model.state.list.items[0].id, id);
  assert.equal(calls[0].method, 'snail/info');
  assert.ok(calls.find(c => c.method === 'snail/jobs' && c.params.namespaceId === 'space'));
  assert.ok(calls.every(c => c.params.connectionId === 'alpha'));
});

test('新连接和新筛选忽略先前未完成的响应', async () => {
  const slow = defer();
  const { model } = fixture((method, params) => params.connectionId === 'old' ? slow.promise : empty);
  const first = model.connect({ connectionId: 'old' });
  await new Promise(resolve => setImmediate(resolve));
  await model.connect({ connectionId: 'new' });
  slow.resolve({ items: [job], total: 1 });
  await first;
  assert.equal(model.state.connectionId, 'new');
  assert.deepEqual(model.state.list.items, []);
});

test('同一连接中稍晚完成的列表查询不会覆盖新筛选', async () => {
  const slow = defer();
  let pending = false;
  const { model } = fixture(() => pending ? slow.promise : empty);
  await model.connect({ connectionId: 'alpha' });
  pending = true;
  const old = model.loadList();
  pending = false;
  await model.filter({ search: '最新' });
  slow.resolve({ items: [job], total: 1 });
  await old;
  assert.deepEqual(model.state.list.items, []);
});

test('切换筛选条件从第一页查询，翻页保持当前条件', async () => {
  const { model, calls } = fixture(() => ({ items: [job], total: 200 }));
  await model.connect({ connectionId: 'alpha' });
  await model.setPage(2);
  await model.filter({ search: ' 日报 ' });
  assert.equal(calls.at(-1).params.page, 1);
  assert.ok(Object.values(calls.at(-1).params).includes('日报'));
  await model.setPage(2);
  assert.equal(calls.at(-1).params.page, 2);
  assert.ok(Object.values(calls.at(-1).params).includes('日报'));
});

test('只读连接不能准备任务写操作', async () => {
  const { model, calls } = fixture(() => ({ items: [job], total: 1 }), true);
  await model.connect({ connectionId: 'ro' });
  model.prepare('trigger', job);
  await model.commit();
  assert.equal(model.state.action, null);
  assert.ok(calls.every(c => c.method !== 'snail/trigger'));
});

test('手动执行需要先确认，同一次确认只能发出一个请求', async () => {
  const write = defer();
  const { model, calls } = fixture(method => method === 'snail/trigger' ? write.promise : { items: [job], total: 1 });
  await model.connect({ connectionId: 'rw' });
  model.prepare('trigger', job);
  assert.ok(calls.every(c => c.method !== 'snail/trigger'));
  const pending = model.commit();
  await model.commit();
  assert.equal(calls.filter(c => c.method === 'snail/trigger').length, 1);
  assert.equal(calls.at(-1).params.id, id);
  assert.equal(calls.at(-1).params.confirmed, true);
  write.resolve({});
  await pending;
  assert.equal(model.state.action, null);
});

test('切换命名空间清除确认中的任务和旧分组，随后按新空间查询', async () => {
  const { model, calls } = fixture(() => ({ items: [job], total: 1 }));
  await model.connect({ connectionId: 'alpha' });
  await model.filter({ group: 'report' });
  model.prepare('trigger', job);
  await model.setNamespace('test');
  assert.equal(model.state.action, null);
  assert.equal(model.state.filters.group, '');
  assert.ok(calls.some(c => c.method === 'snail/jobs' && c.params.namespaceId === 'test'));
});

test('失去默认命名空间的访问权限时可以主动选择其他空间', async () => {
  const model = new Workbench(async (method) => {
    if (method === 'snail/info') return { namespaceId: 'removed', readOnly: true };
    if (method === 'snail/namespaces') return { items: [{ id: 'other', name: '测试' }], total: 1 };
    return empty;
  });
  await model.connect({ connectionId: 'alpha' });
  assert.ok(model.state.error);
  assert.equal(model.state.namespaceId, '');
  await model.setNamespace('other');
  assert.equal(model.state.error, '');
  assert.equal(model.state.namespaceId, 'other');
});

test('批次或任务详情收到晚到的响应时保持已关闭状态', async () => {
  const detail = defer();
  const { model } = fixture(method => method === 'snail/job' ? detail.promise : empty);
  await model.connect({ connectionId: 'alpha' });
  const pending = model.openDetail('job', job);
  model.closeDetail();
  detail.resolve(job);
  await pending;
  assert.equal(model.state.detail, null);
});

test('分页范围在空列表和最后一页正确计算', () => {
  assert.deepEqual(pageRange(0, 1, 20), { start: 0, end: 0, pages: 1 });
  assert.deepEqual(pageRange(42, 3, 20), { start: 41, end: 42, pages: 3 });
});

test('任务详情跳转到该任务的执行记录，保留当前分组',async()=>{
  const {model,calls}=fixture();
  await model.connect({id:'qa'});await model.filter({group:'report'});
  await model.switchView('runs',job);
  assert.equal(model.state.filters.jobId,id);
  assert.equal(model.state.filters.group,'report');
  assert.equal(calls.at(-1).params.jobId,id);
});

test('已停用任务的旧计划时间不应再显示为下次触发', () => {
  const scheduled = '2026-12-02 08:00:00';
  assert.equal(nextTriggerTime({ jobStatus: 0, nextTriggerAt: scheduled }), null);
  assert.equal(nextTriggerTime({ jobStatus: '1', nextTriggerAt: scheduled }), scheduled);
});
