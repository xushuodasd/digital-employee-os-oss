import { ApiError } from '../api/client';
import { mutationError } from './consoleMutationError';

export function modelOperationError(error: unknown, token: string, fallback: string) {
  if (error instanceof ApiError) {
    if (error.code === 'CREDENTIAL_ROTATION_NEEDS_BACKUP')
      return '先为受影响模型添加并测试备用链路，再替换 API Key。如需停机更换，可以先下架受影响模型。';
    if (error.code === 'INCOMPLETE_CHAT_PRICING')
      return '请补齐聊天费率。按 Token 计费期间，输入和输出费率都必须生效，免费可填 0。';
    if (error.status === 409) return '配置版本已变化，或该操作与当前状态冲突。请刷新配置后重试。';
    if (error.code === 'MODEL_OPERATIONS_UNAVAILABLE') return '模型管理暂时不可用，请稍后重试。';
  }
  return mutationError(error, token, fallback);
}

export function isModelConflict(error: unknown) {
  return (
    error instanceof ApiError &&
    error.status === 409 &&
    error.code !== 'CREDENTIAL_ROTATION_NEEDS_BACKUP'
  );
}

const discoveryMessages: Record<string, string> = {
  MODEL_CREDENTIAL_UNAVAILABLE: '所选 API Key 未保存或已停用。请刷新配置并选择可用的 Key。',
  MODEL_DISCOVERY_UNSUPPORTED: '供应商未开放模型目录。',
  MODEL_DISCOVERY_AUTH: '供应商拒绝目录访问。请检查 API Key 和目录访问权限。',
  MODEL_DISCOVERY_RATE_LIMITED: '供应商限制了目录请求频率。请稍后重试或检查供应商额度。',
  MODEL_DISCOVERY_TIMEOUT: '目录响应超时。请稍后重试或检查接入地址。',
};

export function modelDiscoveryError(error: unknown, token: string) {
  return error instanceof ApiError && Object.hasOwn(discoveryMessages, error.code)
    ? discoveryMessages[error.code]!
    : modelOperationError(error, token, '获取模型失败。请检查接入地址或手动输入模型 ID。');
}

export function modelRouteTestError(error: unknown, token: string) {
  const messages: Record<string, string> = {
    ROUTE_NOT_CONFIGURED: '连接配置已变更。请检查上游和 API Key，刷新配置后重试。',
    UNSUPPORTED_CAPABILITY: '此连接的协议不支持这项能力。请选择支持它的上游。',
    UPSTREAM_CAPACITY_REACHED: '上游当前并发已满。请稍后重试，或测试其他连接。',
    RATE_LIMITED: '请求达到频率限制。请稍后重试。',
    ROUTE_TEST_RATE_LIMIT: '供应商限制了请求频率。请稍后重试，或检查供应商额度。',
    ROUTE_TEST_AUTH: '供应商鉴权失败。请检查这条连接的 API Key 和该模型的访问权限。',
    ROUTE_TEST_TIMEOUT: '供应商响应超时。请稍后重试，或测试其他连接。',
    ROUTE_TEST_PRICE_MISSING: '请先为 768P 或 2K 设置生效的每秒点数单价，并保存草稿。',
    ROUTE_TEST_REVISION_REQUIRED: '缺少视频探测配置版本。请刷新配置后重试。',
    INVALID_VIDEO_PROBE: '网关返回的视频测试与当前链路不一致。请刷新配置后重试。',
    ROUTE_TEST_TOOL_CALL_MISSING:
      '上游未返回工具调用。请确认该模型和接入协议支持工具，或测试其他连接。',
    ROUTE_TEST_SEARCH_MISSING: '上游没有执行联网搜索。请检查该模型的搜索设置，或测试其他连接。',
    ROUTE_TEST_USAGE_MISSING:
      '上游返回的用量缺少已配置的计费单位。请核对客户费率和上游成本单位后重试。',
  };
  const fallback = '请核对上游模型 ID、API Key 和实际支持的能力，或测试其他连接。';
  return modelOperationError(
    error,
    token,
    error instanceof ApiError && Object.hasOwn(messages, error.code)
      ? messages[error.code]!
      : fallback,
  );
}
