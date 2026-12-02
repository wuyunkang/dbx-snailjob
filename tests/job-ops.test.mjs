import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const { draft, makeDefinition, validateImport } = createRequire(import.meta.url)('../ui/job-ops.js');
test('反复关闭日志面板只为工作区保留一次清理回调', () => {
  const { onPanelDispose } = createRequire(import.meta.url)('../ui/job-ops.js');
  const hooks = [],
    closed = [];
  const ctx = { onDispose: (fn) => hooks.push(fn) };
  for (let i = 0; i < 30; i++) {
    const release = onPanelDispose(ctx, () => closed.push(i));
    if (i < 29) release();
  }
  assert.equal(hooks.length, 1);
  hooks[0]();
  assert.deepEqual(closed, [29]);
});
test('复制任务移除身份、保留配置且默认停用', () => {
  const copy = draft(
    {
      id: '9007199254740993',
      jobName: '归档',
      bizId: 'old',
      groupName: 'ops',
      triggerType: 3,
      triggerInterval: '0 * * * * ?',
      executorInfo: 'archive',
      jobStatus: 1,
    },
    'copy',
    '',
  );
  const def = makeDefinition(copy, true);
  assert.equal(def.jobStatus, 0);
  assert.equal(def.executorInfo, 'archive');
  assert.ok(!def.id && !def.bizId);
  assert.equal(def.triggerType, 3);
});
test('导入预览保留原始长整型字面量', () => {
  const raw = '[{"groupName":"ops","jobName":"任务","id":9007199254740993}]';
  assert.equal(validateImport(raw).count, 1);
  assert.equal(validateImport(raw).text, raw);
  assert.throws(() => validateImport('{}'));
});
test('仅包含旧控制台指定时间毫秒对象的文件需要源时区', () => {
  const file = (type, interval) =>
    JSON.stringify([{ jobName: '定时任务', groupName: 'ops', triggerType: type, triggerInterval: interval }]);
  assert.equal(validateImport(file(5, '[{"time":1892448062000}]')).needsTimeZone, true);
  assert.equal(validateImport(file(5, '["2029-12-20 16:01:02"]')).needsTimeZone, false);
  assert.equal(validateImport(file(2, '60')).needsTimeZone, false);
});
