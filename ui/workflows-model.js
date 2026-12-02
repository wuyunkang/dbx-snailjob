(() => {
  'use strict';
  const copy = (value) => JSON.parse(JSON.stringify(value));
  const at = (root, path) => path.reduce((node, key) => node?.[key], root);
  function newNode(type, fallback = false) {
    const base = {
      nodeName: type === 2 ? (fallback ? '其他情况' : '条件分支') : '任务节点',
      priorityLevel: 1,
      workflowNodeStatus: 1,
      failStrategy: 2
    };
    return type === 2
      ? {
          ...base,
          decision: {
            expressionType: 1,
            nodeExpression: fallback ? 'true' : '',
            defaultDecision: Number(fallback)
          }
        }
      : { ...base, jobTask: { jobId: '' } };
  }
  function newStage(type) {
    const nodes = type === 2 ? [newNode(2), { ...newNode(2, true), priorityLevel: 2 }] : [newNode(1)];
    return { nodeType: type, conditionNodes: nodes };
  }
  function edit(root, path, patch) {
    const next = copy(root);
    Object.assign(at(next, path), patch);
    return next;
  }
  function branch(root, path, action, index = 0) {
    const next = copy(root);
    const stage = at(next, path);
    const nodes = stage.conditionNodes;
    const hasDefault = Number(stage.nodeType) === 2 && nodes.at(-1)?.decision?.defaultDecision == 1;
    const last = hasDefault ? nodes.length - 2 : nodes.length - 1;
    if (action === 'add') nodes.splice(last + 1, 0, newNode(Number(stage.nodeType)));
    if (action === 'remove' && nodes.length > 1 && index <= last) nodes.splice(index, 1);
    if (action === 'up' && index > 0 && index <= last)
      [nodes[index], nodes[index - 1]] = [nodes[index - 1], nodes[index]];
    if (action === 'down' && index >= 0 && index < last)
      [nodes[index], nodes[index + 1]] = [nodes[index + 1], nodes[index]];
    nodes.forEach((node, i) => {
      node.priorityLevel = i + 1;
    });
    return next;
  }
  function stageAfter(root, path, type) {
    const next = copy(root);
    const parent = at(next, path);
    const stage = newStage(type === 'callback' ? 1 : type);
    if (type === 'callback') stage.conditionNodes[0].nodeName = '回调任务';
    if (parent.childNode) stage.childNode = parent.childNode;
    parent.childNode = stage;
    return next;
  }
  function removeStage(root, path) {
    const next = copy(root),
      node = at(next, path);
    if (!path.length) return node.childNode || newStage(1);
    const parent = at(next, path.slice(0, -1));
    if (node.childNode) parent.childNode = node.childNode;
    else delete parent.childNode;
    return next;
  }
  function layout(root) {
    const nodes = [],
      edges = [];
    function walk(stage, path, previous) {
      if (!stage?.conditionNodes?.length) return previous;
      const ends = stage.conditionNodes.flatMap((node, i) => {
        const nodePath = [...path, 'conditionNodes', i],
          key = nodePath.join('.');
        nodes.push({ key, path: nodePath, stagePath: path, node, type: Number(stage.nodeType) });
        previous.forEach((from) => edges.push([from, key]));
        return walk(node.childNode, [...nodePath, 'childNode'], [key]);
      });
      return walk(stage.childNode, [...path, 'childNode'], ends);
    }
    walk(root, [], []);
    return { nodes, edges };
  }
  const api = { at, branch, copy, edit, layout, newStage, removeStage, stageAfter };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else window.SnailWorkflowGraph = api;
})();
