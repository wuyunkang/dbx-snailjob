(() => {
  'use strict';
  const states = { 0: '停用', 1: '启用' };
  const retryStates = { 0: '重试中', 1: '已完成', 2: '已达上限', 3: '已暂停' };
  const runStates = { 1: '等待中', 2: '执行中', 3: '成功', 4: '失败', 5: '已停止', 6: '已取消' };
  const channels = { 1: '钉钉', 2: '邮件', 3: '企业微信', 4: '飞书', 5: 'Webhook' };
  const taskTypes = { 1: '重试', 2: '回调', 3: '定时任务', 4: '工作流' };
  const fieldNames = {
    id: 'ID',
    groupName: '分组',
    sceneName: '场景名称',
    sceneStatus: '场景状态',
    ownerId: '负责人 ID',
    idempotentId: '幂等 ID',
    bizNo: '业务编号',
    retryId: '重试 ID',
    retryStatus: '重试状态',
    nextTriggerAt: '下次触发',
    retryCount: '已重试次数',
    taskStatus: '执行状态',
    taskType: '任务类型',
    createDt: '创建时间',
    updateDt: '更新时间',
    executorName: '执行器',
    recipientIds: '接收人 ID',
    notifyName: '告警名称',
    recipientName: '接收人',
    notifyType: '渠道',
    notifyStatus: '规则状态',
    systemTaskType: '业务类型',
    notifyScene: '告警场景',
    notifyThreshold: '告警阈值',
    rateLimiterStatus: '限流状态',
    rateLimiterThreshold: '每秒限流阈值',
    description: '描述',
    clientInfo: '客户端',
    hostId: '节点标识',
    hostIp: '地址',
    hostPort: '端口',
    nodeType: '节点类型',
    labels: '标签',
    consumerBuckets: '消费分桶',
    group: '分组',
    extAttrs: '扩展属性',
    argsStr: '执行参数',
    notifyIds: '关联告警 ID',
    routeKey: '路由策略',
    backOff: '退避策略',
    blockStrategy: '阻塞策略',
    triggerInterval: '重试间隔 / Cron',
    maxRetryCount: '最大重试次数',
    deadlineRequest: '调用链超时（毫秒）',
    executorTimeout: '执行超时（秒）',
    cbStatus: '回调状态',
    cbTriggerType: '回调触发方式',
    cbMaxCount: '最大回调次数',
    cbTriggerInterval: '回调间隔 / Cron',
    serializerName: '序列化器',
    host: '地址',
    parentId: '父任务 ID',
    taskBatchId: '批次 ID',
    operationReason: '操作原因',
    recipientNames: '接收人',
    businessName: '业务名称',
    ownerName: '负责人',
    period: '统计周期',
    series: '统计对象',
    beginDate: '开始时间',
    endDate: '结束时间',
    webhookUrl: 'Webhook 地址',
    secret: '签名密钥',
    ats: '提醒对象',
    tos: '邮件地址',
    contentType: '请求格式',
    content: '异常日志',
    serverNodeStatus: '节点状态',
    targetStatus: '目标状态'
  };
  const enums = {
    sceneStatus: states,
    notifyStatus: states,
    cbStatus: states,
    rateLimiterStatus: states,
    retryStatus: retryStates,
    taskStatus: runStates,
    notifyType: channels,
    systemTaskType: taskTypes,
    taskType: taskTypes,
    nodeType: { 1: '客户端', 2: '服务端' },
    routeKey: { 1: '一致性哈希', 2: '随机', 3: '最近最少使用', 4: '轮询', 5: '首个节点', 6: '末个节点' },
    backOff: { 1: '默认等级', 2: '固定间隔', 3: 'Cron' },
    blockStrategy: { 1: '丢弃', 2: '覆盖', 3: '并行' },
    cbTriggerType: { 1: '默认等级', 2: '固定间隔', 3: 'Cron' },
    serverNodeStatus: { 1: '上线', 2: '下线' }
  };
  const views = {
    scenes: {
      title: '重试场景',
      filters: 'sceneName sceneStatus',
      cols: 'sceneName groupName sceneStatus maxRetryCount ownerName',
      detail: 'scene',
      create: 'sceneAdd',
      edit: 'sceneEdit',
      enable: 'sceneStatus',
      remove: 'sceneDelete'
    },
    retries: {
      title: '业务重试',
      filters: 'sceneName bizNo idempotentId retryStatus',
      cols: 'bizNo sceneName groupName retryStatus nextTriggerAt',
      detail: 'retry',
      create: 'retryAdd',
      remove: 'retryDelete'
    },
    retryExecutions: {
      title: '执行记录',
      filters: 'sceneName retryId taskStatus beginDate endDate',
      cols: 'id retryId sceneName taskStatus createDt',
      detail: 'retryExecution',
      remove: 'executionDelete'
    },
    deadLetters: {
      title: '死信队列',
      filters: 'sceneName bizNo idempotentId',
      cols: 'bizNo sceneName groupName executorName createDt',
      detail: 'deadLetter',
      remove: 'deadDelete'
    },
    rules: {
      title: '告警规则',
      filters: 'notifyName systemTaskType notifyStatus',
      cols: 'notifyName groupName systemTaskType notifyStatus recipientNames',
      detail: 'rule',
      create: 'ruleAdd',
      edit: 'ruleEdit',
      enable: 'ruleStatus',
      remove: 'ruleDelete'
    },
    recipients: {
      title: '接收人',
      filters: 'recipientName notifyType',
      cols: 'recipientName notifyType description createDt',
      create: 'recipientAdd',
      edit: 'recipientEdit',
      remove: 'recipientDelete'
    },
    nodes: { title: '在线节点', filters: '', cols: 'hostId groupName nodeType hostIp hostPort' },
    summary: { title: '运行概览' },
    trends: { title: '运行趋势' }
  };
  const sections = {
    retry: ['retries', 'retryExecutions', 'deadLetters', 'scenes'],
    alerts: ['rules', 'recipients'],
    monitor: ['summary', 'trends', 'nodes']
  };
  const fields = {
    scene:
      'groupName sceneName sceneStatus maxRetryCount backOff triggerInterval routeKey blockStrategy executorTimeout deadlineRequest cbStatus cbTriggerType cbMaxCount cbTriggerInterval ownerId notifyIds labels description',
    retry: 'groupName sceneName executorName serializerName idempotentId bizNo argsStr extAttrs retryStatus',
    rule: 'groupName notifyName systemTaskType notifyScene recipientIds notifyStatus notifyThreshold rateLimiterStatus rateLimiterThreshold description',
    recipient: 'recipientName notifyType description'
  };
  const words = (s) =>
    String(s || '')
      .split(' ')
      .filter(Boolean);
  function selectionParams(rows, grouped) {
    if (!rows.length) throw Error('请先选择记录');
    const p = { ids: rows.map((x) => String(x.id)) };
    if (grouped) {
      const groups = new Set(rows.map((x) => x.groupName));
      if (groups.size !== 1 || !rows[0].groupName) throw Error('请在同一分组内选择记录');
      p.groupName = rows[0].groupName;
    }
    return p;
  }
  const lines = (value) =>
    String(value || '')
      .split(/[\n,，]/)
      .map((x) => x.trim())
      .filter(Boolean);
  function idList(raw) {
    const ids = lines(raw);
    if (ids.some((s) => !/^([1-9]\d{0,18})$/.test(s) || BigInt(s) > 9223372036854775807n))
      throw Error('请输入有效 ID，多个 ID 用逗号分隔');
    return [...new Set(ids)];
  }
  function recipientBody(meta, channel, edit) {
    const type = Number(meta.notifyType);
    const data = { ...meta, notifyType: type };
    if (edit && !Object.values(channel).some((v) => v && String(v).trim())) return data;
    let attrs;
    if (type === 2) {
      const tos = lines(channel.tos);
      if (!tos.length) throw Error('请输入邮件地址');
      attrs = { tos };
    } else {
      const webhookUrl = String(channel.webhookUrl || '').trim();
      let url;
      try {
        url = new URL(webhookUrl);
      } catch {}
      if (!url || !['http:', 'https:'].includes(url.protocol)) throw Error('请输入 HTTP(S) 通知地址');
      attrs = { webhookUrl };
      if (type === 5) {
        attrs.contentType = Number(channel.contentType || 1);
        attrs.secret = channel.secret || '';
      } else {
        attrs.ats = lines(channel.ats);
      }
    }
    data.notifyAttribute = JSON.stringify(attrs);
    return data;
  }
  function summaryCards(data) {
    return [
      ['调度任务', 'jobTask', 'totalNum'],
      ['工作流', 'workFlowTask', 'totalNum'],
      ['重试中', 'retryTask', 'runningNum'],
      ['在线客户端', 'onLineService', 'clientTotal'],
      ['在线服务端', 'onLineService', 'serverTotal']
    ].map(([label, k, f]) => ({ label, value: data[k]?.[f] ?? null }));
  }
  function lineRows(data, series) {
    if (data.metric === 'retryExecutions') return data.points || [];
    return (data.dashboardLineResponseDOList || []).map((r) => ({
      time: r.createDt,
      success: series === 'retry' ? r.successNum : r.success,
      failed: series === 'retry' ? r.maxCountNum : r.fail,
      running: series === 'retry' ? r.runningNum : null,
      stopped: series === 'retry' ? r.suspendNum : r.stop
    }));
  }
  async function runBatch(rows, invoke, active, onProgress = () => {}) {
    const result = [];
    for (const row of rows) {
      const item = { id: String(row.id), state: '未提交', message: '' };
      if (active()) {
        try {
          const value = await invoke(row);
          item.state = value === 0 || value === false ? '未处理' : '已受理';
        } catch (error) {
          item.message = error.message || String(error);
          item.state = /SnailJob（|拒绝访问|只读|无权|已不存在/.test(item.message) ? '失败' : '未确认';
        }
      }
      result.push(item);
      onProgress(result.length, rows.length);
    }
    return result;
  }
  function display(key, value) {
    if (value == null || value === '') return '—';
    if (enums[key]?.[value]) return enums[key][value];
    if (Array.isArray(value) && value.every((x) => typeof x !== 'object')) return value.join('、') || '—';
    if (typeof value === 'object') return JSON.stringify(value, null, 2);
    return String(value);
  }
  const api = {
    views,
    sections,
    fields,
    fieldNames,
    enums,
    words,
    display,
    lines,
    idList,
    selectionParams,
    recipientBody,
    summaryCards,
    lineRows,
    runBatch
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else window.SnailOperations = api;
})();
