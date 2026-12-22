import { type IpcMainInvokeEvent, type WebContents } from 'electron';
import { editorIpc as ipcMain } from './trustedEditorIpc.js';
import mqtt, { type IClientSubscribeOptions, type MqttClient } from 'mqtt';
import type {
  MqttConnectionTestCancelRequest,
  MqttConnectionTestRequest,
  MqttConnectionTestResult,
  MqttIpcConfigureRequest,
  MqttIpcEvent,
  MqttIpcMessageEvent,
  MqttIpcStatus,
  MqttIpcSubscriptionConfig,
} from '../types.js';

const MQTT_IPC_BATCH_FLUSH_MS = 16;
const MQTT_IPC_BATCH_MAX_SIZE = 64;

type MqttRendererClient = {
  webContents: WebContents;
  generation: number;
  client: MqttClient | null;
  status: MqttIpcStatus;
  subscriptions: MqttIpcSubscriptionConfig[];
  pendingMessages: MqttIpcMessageEvent[];
  flushTimer: ReturnType<typeof setTimeout> | null;
};

type MqttDisconnectResult =
  | { ok: true }
  | { ok: false; errorMessage: string };

type MqttConnectionTestTask = {
  key: string;
  requestId: string;
  webContentsId: number;
  client: MqttClient;
  timeout: ReturnType<typeof setTimeout> | null;
  startedAt: number;
  settled: boolean;
  finishPromise: Promise<MqttConnectionTestResult> | null;
  resolve: (result: MqttConnectionTestResult) => void;
};

type PendingMqttConnectionTest = {
  requestId: string;
  generation: number;
  startedAt: number;
  settled: boolean;
  resolve: (result: MqttConnectionTestResult) => void;
};

const clientsByWebContentsId = new Map<number, MqttRendererClient>();
const connectionTestsByKey = new Map<string, MqttConnectionTestTask>();
const pendingConnectionTestsByWebContentsId = new Map<number, PendingMqttConnectionTest>();
const connectionTestGenerationsByWebContentsId = new Map<number, number>();
const connectionTestCleanupBoundWebContentsIds = new Set<number>();
let registered = false;

/** 注册受控 MQTT IPC 通道；多次调用只会注册一次，避免热重载或测试重复绑定。 */
export function registerMqttIpc(): void {
  if (registered) return;
  registered = true;

  ipcMain.handle('mqtt:configure', handleConfigure);
  ipcMain.handle('mqtt:disconnect', handleDisconnect);
  ipcMain.handle('mqtt:getStatus', handleGetStatus);
  ipcMain.handle('mqtt:testConnection', handleTestConnection);
  ipcMain.handle('mqtt:cancelConnectionTest', handleCancelConnectionTest);
}

/** 清理所有正式客户端和临时测试任务，供应用退出生命周期调用。 */
export function disposeAllMqttIpcClients(): void {
  const cleanupTasks = [
    ...Array.from(clientsByWebContentsId.values(), (rendererClient) =>
      disconnectRendererClient(rendererClient, '应用退出，MQTT 连接已关闭。'),
    ),
    ...Array.from(connectionTestsByKey.values(), (task) =>
      finishConnectionTest(task, 'canceled', '应用退出，连接测试已取消。'),
    ),
  ];
  void Promise.allSettled(cleanupTasks);
  clientsByWebContentsId.clear();
  for (const [webContentsId, pending] of pendingConnectionTestsByWebContentsId) {
    pendingConnectionTestsByWebContentsId.delete(webContentsId);
    settlePendingConnectionTest(pending, 'canceled', '应用退出，连接测试已取消。');
  }
  connectionTestGenerationsByWebContentsId.clear();
  connectionTestCleanupBoundWebContentsIds.clear();
}

/** 处理 renderer 配置请求，仅接受地址和订阅等非敏感字段。 */
async function handleConfigure(event: IpcMainInvokeEvent, request: MqttIpcConfigureRequest): Promise<MqttIpcStatus> {
  const rendererClient = getRendererClient(event.sender);
  const generation = rendererClient.generation + 1;
  const previousStatus = rendererClient.status;
  const previousSubscriptions = rendererClient.subscriptions;
  rendererClient.generation = generation;
  const disconnectResult = await disconnectRendererClient(rendererClient, 'MQTT 配置已切换，旧连接已关闭。');
  if (rendererClient.generation !== generation) return rendererClient.status;

  if (!disconnectResult.ok) {
    setStatus(rendererClient, {
      state: 'error',
      address: previousStatus.address,
      subscriptions: previousSubscriptions,
      lastError: disconnectResult.errorMessage,
    });
  }

  const normalizedConfig = normalizeConfigureRequest(request);
  rendererClient.subscriptions = normalizedConfig.subscriptions;

  if (!normalizedConfig.enabled) {
    return setStatus(rendererClient, { state: 'disabled', subscriptions: normalizedConfig.subscriptions });
  }

  if (!normalizedConfig.address || normalizedConfig.subscriptions.length === 0) {
    sendLog(rendererClient, 'MQTT 未连接：地址或 Topic 为空。');
    return setStatus(rendererClient, { state: 'disconnected', address: normalizedConfig.address, subscriptions: normalizedConfig.subscriptions });
  }

  if (!isSafeMqttAddress(normalizedConfig.address)) {
    sendLog(rendererClient, 'MQTT 未连接：地址仅支持 ws:// 或 wss://，且不能包含账号、密码或敏感 query。');
    return setStatus(rendererClient, {
      state: 'error',
      address: normalizedConfig.address,
      subscriptions: normalizedConfig.subscriptions,
      lastError: 'MQTT 地址仅支持 ws:// 或 wss://，且不能包含账号、密码或敏感 query。',
    });
  }

  connectRendererClient(rendererClient, generation, normalizedConfig.address, normalizedConfig.subscriptions);
  return rendererClient.status;
}

/** 处理 renderer 显式断开请求。 */
async function handleDisconnect(event: IpcMainInvokeEvent): Promise<MqttIpcStatus> {
  const rendererClient = getRendererClient(event.sender);
  const generation = rendererClient.generation + 1;
  const previousStatus = rendererClient.status;
  const previousSubscriptions = rendererClient.subscriptions;
  rendererClient.generation = generation;
  const disconnectResult = await disconnectRendererClient(rendererClient, 'MQTT 已由 renderer 断开。');
  if (rendererClient.generation !== generation) return rendererClient.status;
  if (!disconnectResult.ok) {
    return setStatus(rendererClient, {
      state: 'error',
      address: previousStatus.address,
      subscriptions: previousSubscriptions,
      lastError: disconnectResult.errorMessage,
    });
  }
  rendererClient.subscriptions = [];
  return setStatus(rendererClient, { state: 'disabled', subscriptions: [] });
}

/** 返回当前 renderer 拥有的 MQTT 状态。 */
async function handleGetStatus(event: IpcMainInvokeEvent): Promise<MqttIpcStatus> {
  return getRendererClient(event.sender).status;
}

/** 使用独立临时客户端测试 Broker 会话和全部订阅 SUBACK，不修改正式运行状态。 */
async function handleTestConnection(
  event: IpcMainInvokeEvent,
  request: MqttConnectionTestRequest,
): Promise<MqttConnectionTestResult> {
  const startedAt = Date.now();
  const normalized = normalizeConnectionTestRequest(request);
  if ('errorMessage' in normalized) {
    return createConnectionTestResult(normalized.requestId, 'error', normalized.errorMessage, startedAt);
  }

  const webContentsId = event.sender.id;
  const timeoutMs = normalized.timeoutMs;
  const generation = (connectionTestGenerationsByWebContentsId.get(webContentsId) ?? 0) + 1;
  connectionTestGenerationsByWebContentsId.set(webContentsId, generation);
  cancelPendingConnectionTestForWebContents(webContentsId, '同一 renderer 已发起新的连接测试。');
  bindConnectionTestCleanup(event.sender);

  let resolvePending!: (result: MqttConnectionTestResult) => void;
  const result = new Promise<MqttConnectionTestResult>((resolve) => {
    resolvePending = resolve;
  });
  const pending: PendingMqttConnectionTest = {
    requestId: normalized.requestId,
    generation,
    startedAt,
    settled: false,
    resolve: resolvePending,
  };
  pendingConnectionTestsByWebContentsId.set(webContentsId, pending);

  void (async () => {
    const previousCleanup = cancelConnectionTestsForWebContents(webContentsId, '同一 renderer 已发起新的连接测试。');
    if (previousCleanup) await previousCleanup;
    if (!isPendingConnectionTestCurrent(webContentsId, pending)) return;

    let client: MqttClient;
    try {
      client = mqtt.connect(normalized.address, {
        clean: true,
        clientId: 'babylon-editor-electron-connection-test-' + crypto.randomUUID(),
        connectTimeout: timeoutMs,
        reconnectPeriod: 0,
      });
    } catch (error) {
      completePendingConnectionTest(
        webContentsId,
        pending,
        createConnectionTestResult(
          normalized.requestId,
          'error',
          'MQTT 连接失败：' + getErrorMessage(error),
          startedAt,
        ),
      );
      return;
    }

    if (!isPendingConnectionTestCurrent(webContentsId, pending)) {
      try {
        await client.endAsync(true);
      } catch {
        // 请求在建连前已失效，此处只负责释放尚未纳入任务映射的临时客户端。
      }
      return;
    }

    const taskResult = await runConnectionTestTask(
      webContentsId,
      normalized,
      startedAt,
      client,
    );
    completePendingConnectionTest(webContentsId, pending, taskResult);
  })();

  return result;
}

/** 将已完成清理的请求注册为活动任务，并等待会话和全部订阅 SUBACK。 */
function runConnectionTestTask(
  webContentsId: number,
  request: NormalizedConnectionTestRequest,
  startedAt: number,
  client: MqttClient,
): Promise<MqttConnectionTestResult> {
  const key = createConnectionTestKey(webContentsId, request.requestId);
  return new Promise<MqttConnectionTestResult>((resolve) => {
    const task: MqttConnectionTestTask = {
      key,
      requestId: request.requestId,
      webContentsId,
      client,
      timeout: null,
      startedAt,
      settled: false,
      finishPromise: null,
      resolve,
    };
    connectionTestsByKey.set(key, task);
    task.timeout = setTimeout(() => {
      void finishConnectionTest(
        task,
        'error',
        '连接测试超时（' + formatConnectionTestTimeout(request.timeoutMs) + '）。',
      );
    }, request.timeoutMs);

    let subscribing = false;
    client.on('connect', () => {
      if (task.settled || subscribing) return;
      subscribing = true;
      let completedCount = 0;

      for (const subscription of request.subscriptions) {
        let subscriptionSettled = false;
        const completeSubscription = (error: unknown): void => {
          if (task.settled || subscriptionSettled) return;
          subscriptionSettled = true;
          if (error) {
            void finishConnectionTest(
              task,
              'error',
              '订阅 ' + subscription.topic + ' 失败：' + getErrorMessage(error),
            );
            return;
          }

          completedCount += 1;
          if (completedCount === request.subscriptions.length) {
            void finishConnectionTest(
              task,
              'success',
              '连接成功，已确认 ' + request.subscriptions.length + ' 个 Topic。',
            );
          }
        };

        try {
          const options: IClientSubscribeOptions = { qos: subscription.qos };
          client.subscribe(subscription.topic, options, (error) => completeSubscription(error));
        } catch (error) {
          completeSubscription(error);
        }
        if (task.settled) break;
      }
    });

    client.on('error', (error) => {
      void finishConnectionTest(task, 'error', 'MQTT 连接失败：' + error.message);
    });

    client.on('close', () => {
      void finishConnectionTest(task, 'error', 'MQTT 连接在测试完成前已关闭。');
    });
  });
}

/** 按 renderer 与 requestId 取消对应的临时连接测试。 */
async function handleCancelConnectionTest(
  event: IpcMainInvokeEvent,
  request: MqttConnectionTestCancelRequest,
): Promise<boolean> {
  const requestId = typeof request?.requestId === 'string' ? request.requestId.trim() : '';
  if (!requestId) return false;
  const webContentsId = event.sender.id;
  const pending = pendingConnectionTestsByWebContentsId.get(webContentsId);
  if (pending?.requestId === requestId) {
    pendingConnectionTestsByWebContentsId.delete(webContentsId);
    settlePendingConnectionTest(pending, 'canceled', '连接测试已取消。');
  }

  const task = connectionTestsByKey.get(createConnectionTestKey(webContentsId, requestId));
  if (!task) return Boolean(pending?.requestId === requestId);
  await finishConnectionTest(task, 'canceled', '连接测试已取消。');
  return true;
}

/** 获取或创建 webContents 级客户端，并绑定销毁清理。 */
function getRendererClient(webContents: WebContents): MqttRendererClient {
  const existingClient = clientsByWebContentsId.get(webContents.id);
  if (existingClient) return existingClient;

  const rendererClient: MqttRendererClient = {
    webContents,
    generation: 0,
    client: null,
    status: { state: 'disabled', subscriptions: [] },
    subscriptions: [],
    pendingMessages: [],
    flushTimer: null,
  };
  clientsByWebContentsId.set(webContents.id, rendererClient);
  webContents.once('destroyed', () => {
    clearPendingMessages(rendererClient);
    void disconnectRendererClient(rendererClient, 'renderer 已销毁，MQTT 连接已清理。');
    cancelConnectionTestsForWebContents(webContents.id);
    clientsByWebContentsId.delete(webContents.id);
  });
  return rendererClient;
}

/** 为只进行测试连接的 renderer 绑定一次销毁清理，避免多次测试累积监听器。 */
function bindConnectionTestCleanup(webContents: WebContents): void {
  if (connectionTestCleanupBoundWebContentsIds.has(webContents.id)) return;
  connectionTestCleanupBoundWebContentsIds.add(webContents.id);
  webContents.once('destroyed', () => {
    connectionTestCleanupBoundWebContentsIds.delete(webContents.id);
    cancelPendingConnectionTestForWebContents(webContents.id);
    connectionTestGenerationsByWebContentsId.delete(webContents.id);
    cancelConnectionTestsForWebContents(webContents.id);
  });
}


/** 判断等待旧连接清理的请求仍是当前 renderer 的最新请求。 */
function isPendingConnectionTestCurrent(
  webContentsId: number,
  pending: PendingMqttConnectionTest,
): boolean {
  return !pending.settled
    && pendingConnectionTestsByWebContentsId.get(webContentsId) === pending
    && connectionTestGenerationsByWebContentsId.get(webContentsId) === pending.generation;
}

/** 用结构化结果结算等待阶段，并仅移除仍指向自己的 pending 槽位。 */
function completePendingConnectionTest(
  webContentsId: number,
  pending: PendingMqttConnectionTest,
  result: MqttConnectionTestResult,
): void {
  if (pending.settled) return;
  pending.settled = true;
  if (pendingConnectionTestsByWebContentsId.get(webContentsId) === pending) {
    pendingConnectionTestsByWebContentsId.delete(webContentsId);
  }
  pending.resolve(result);
}

/** 取消 renderer 正在排队的测试请求，防止旧清理完成后建立过期连接。 */
function cancelPendingConnectionTestForWebContents(
  webContentsId: number,
  message = 'renderer 已销毁，连接测试已取消。',
): boolean {
  const pending = pendingConnectionTestsByWebContentsId.get(webContentsId);
  if (!pending) return false;
  pendingConnectionTestsByWebContentsId.delete(webContentsId);
  settlePendingConnectionTest(pending, 'canceled', message);
  return true;
}

/** 结算尚未创建物理客户端的 pending 请求。 */
function settlePendingConnectionTest(
  pending: PendingMqttConnectionTest,
  status: MqttConnectionTestResult['status'],
  message: string,
): void {
  if (pending.settled) return;
  pending.settled = true;
  pending.resolve(createConnectionTestResult(pending.requestId, status, message, pending.startedAt));
}

/** 取消指定 renderer 尚未完成的全部连接测试。 */
function cancelConnectionTestsForWebContents(
  webContentsId: number,
  message = 'renderer 已销毁，连接测试已取消。',
): Promise<void> | null {
  const tasks = Array.from(connectionTestsByKey.values()).filter((task) => task.webContentsId === webContentsId);
  if (tasks.length === 0) return null;
  return Promise.all(tasks.map((task) => finishConnectionTest(task, 'canceled', message))).then(() => undefined);
}

/** 统一结算连接测试；先锁定状态，待物理连接关闭后移除任务，供后续请求复用同一清理 Promise。 */
function finishConnectionTest(
  task: MqttConnectionTestTask,
  status: MqttConnectionTestResult['status'],
  message: string,
): Promise<MqttConnectionTestResult> {
  if (task.finishPromise) return task.finishPromise;
  task.settled = true;
  if (task.timeout) {
    clearTimeout(task.timeout);
    task.timeout = null;
  }
  let resolveFinish!: (result: MqttConnectionTestResult) => void;
  task.finishPromise = new Promise<MqttConnectionTestResult>((resolve) => {
    resolveFinish = resolve;
  });

  void (async () => {
    let finalStatus = status;
    let finalMessage = message;
    try {
      await task.client.endAsync(true);
    } catch (error) {
      if (status !== 'canceled') {
        finalStatus = 'error';
        finalMessage += '；清理临时连接失败：' + getErrorMessage(error);
      }
    }

    const result = createConnectionTestResult(
      task.requestId,
      finalStatus,
      finalMessage,
      task.startedAt,
    );
    if (connectionTestsByKey.get(task.key) === task) connectionTestsByKey.delete(task.key);
    task.resolve(result);
    resolveFinish(result);
  })();
  return task.finishPromise;
}

/** 生成 webContents 范围内稳定的测试任务 key。 */
function createConnectionTestKey(webContentsId: number, requestId: string): string {
  return webContentsId + ':' + requestId;
}

/** 构造结构化测试结果，避免主进程 IPC 裸抛异常。 */
function createConnectionTestResult(
  requestId: string,
  status: MqttConnectionTestResult['status'],
  message: string,
  startedAt: number,
): MqttConnectionTestResult {
  return {
    requestId,
    status,
    message,
    durationMs: Math.max(0, Date.now() - startedAt),
  };
}

/** 把超时转换为用户可读的秒或毫秒。 */
function formatConnectionTestTimeout(timeoutMs: number): string {
  return timeoutMs % 1000 === 0 ? timeoutMs / 1000 + ' 秒' : timeoutMs + ' 毫秒';
}

/** 建立主进程 mqtt.js 连接，只订阅白名单配置中的 topic 并发送受控事件。 */
function connectRendererClient(
  rendererClient: MqttRendererClient,
  generation: number,
  address: string,
  subscriptionSnapshot: MqttIpcSubscriptionConfig[],
): void {
  setStatus(rendererClient, { state: 'connecting', address, subscriptions: subscriptionSnapshot });
  const client = mqtt.connect(address, {
    clean: true,
    clientId: 'babylon-editor-electron-' + crypto.randomUUID(),
    connectTimeout: 8000,
    reconnectPeriod: 3000,
  });
  rendererClient.client = client;
  let subscriptionCycle = 0;

  client.on('connect', () => {
    if (!isCurrentClient(rendererClient, generation, client)) return;
    const currentCycle = ++subscriptionCycle;
    setStatus(rendererClient, { state: 'connecting', address, subscriptions: subscriptionSnapshot });
    if (subscriptionSnapshot.length === 0) {
      setStatus(rendererClient, { state: 'connected', address, subscriptions: subscriptionSnapshot });
      return;
    }

    let completedCount = 0;
    const subscriptionErrors: string[] = [];
    const completeSubscription = (subscription: MqttIpcSubscriptionConfig, error: unknown): void => {
      if (!isCurrentClient(rendererClient, generation, client) || currentCycle !== subscriptionCycle) return;
      completedCount += 1;
      if (error) {
        const errorDetail = subscription.topic + '：' + getErrorMessage(error);
        subscriptionErrors.push(errorDetail);
        sendLog(rendererClient, 'MQTT 订阅失败：' + errorDetail);
      } else {
        sendLog(rendererClient, 'MQTT 已连接并订阅：' + subscription.topic);
      }
      if (completedCount < subscriptionSnapshot.length) return;

      if (subscriptionErrors.length > 0) {
        setStatus(rendererClient, {
          state: 'error',
          address,
          subscriptions: subscriptionSnapshot,
          lastError: 'MQTT 订阅失败：' + subscriptionErrors.join('；'),
        });
        return;
      }
      setStatus(rendererClient, { state: 'connected', address, subscriptions: subscriptionSnapshot });
    };

    for (const subscription of subscriptionSnapshot) {
      const options: IClientSubscribeOptions = { qos: subscription.qos };
      let completed = false;
      const completeOnce = (error: unknown): void => {
        if (completed) return;
        completed = true;
        completeSubscription(subscription, error);
      };
      try {
        client.subscribe(subscription.topic, options, (error) => completeOnce(error));
      } catch (error) {
        completeOnce(error);
      }
    }
  });

  client.on('message', (topic, payload) => {
    if (!isCurrentClient(rendererClient, generation, client)) return;
    const subscription = resolveSubscriptionForTopic(topic, subscriptionSnapshot);
    if (!subscription) return;
    enqueueMessage(rendererClient, {
      type: 'message',
      sourceId: normalizeSourceId(subscription.adapter?.sourceId),
      subscription,
      topic,
      payloadText: payload.toString('utf8'),
      receivedAt: Date.now(),
    });
  });

  client.on('error', (error) => {
    if (!isCurrentClient(rendererClient, generation, client)) return;
    subscriptionCycle += 1;
    setStatus(rendererClient, { state: 'error', address, subscriptions: subscriptionSnapshot, lastError: error.message });
    sendLog(rendererClient, 'MQTT 连接错误：' + error.message);
  });

  client.on('close', () => {
    if (!isCurrentClient(rendererClient, generation, client)) return;
    subscriptionCycle += 1;
    setStatus(rendererClient, { state: 'disconnected', address, subscriptions: subscriptionSnapshot });
    sendLog(rendererClient, 'MQTT 连接已关闭。');
  });
}

/** 判断事件是否属于当前连接代际，避免旧 client 污染新状态。 */
function isCurrentClient(rendererClient: MqttRendererClient, generation: number, client: MqttClient): boolean {
  return rendererClient.generation === generation && rendererClient.client === client;
}

/** 断开当前 client；先冲刷已入队消息，失败时返回结构化结果，避免 IPC Promise 裸抛。 */
async function disconnectRendererClient(rendererClient: MqttRendererClient, logMessage: string): Promise<MqttDisconnectResult> {
  flushPendingMessages(rendererClient);
  if (!rendererClient.client) return { ok: true };
  const client = rendererClient.client;
  rendererClient.client = null;
  try {
    await client.endAsync(true);
    sendLog(rendererClient, logMessage);
    return { ok: true };
  } catch (error) {
    const errorMessage = 'MQTT 断开失败：' + getErrorMessage(error);
    sendLog(rendererClient, errorMessage);
    return { ok: false, errorMessage };
  }
}

/** 更新状态并向 renderer 广播 status 事件；先冲刷保序微批避免状态越过先前到达的消息。 */
function setStatus(rendererClient: MqttRendererClient, status: MqttIpcStatus): MqttIpcStatus {
  flushPendingMessages(rendererClient);
  rendererClient.status = status;
  sendEvent(rendererClient, { type: 'status', status });
  return status;
}

/** 向 renderer 发送日志事件；先冲刷保序微批。 */
function sendLog(rendererClient: MqttRendererClient, message: string): void {
  flushPendingMessages(rendererClient);
  sendEvent(rendererClient, { type: 'log', message, receivedAt: Date.now() });
}

/** 入队 MQTT 消息并按 16ms 或 64 条阈值保序合批推送；单条直接发送兼容现有事件形状。 */
function enqueueMessage(rendererClient: MqttRendererClient, message: MqttIpcMessageEvent): void {
  if (rendererClient.webContents.isDestroyed()) {
    clearPendingMessages(rendererClient);
    return;
  }
  rendererClient.pendingMessages.push(message);
  if (rendererClient.pendingMessages.length >= MQTT_IPC_BATCH_MAX_SIZE) {
    flushPendingMessages(rendererClient);
    return;
  }
  if (rendererClient.flushTimer !== null) return;
  rendererClient.flushTimer = setTimeout(() => {
    rendererClient.flushTimer = null;
    flushPendingMessages(rendererClient);
  }, MQTT_IPC_BATCH_FLUSH_MS);
}

/** 冲刷当前待发消息队列，单条保持 'message'、多条打包为 'message-batch'。 */
function flushPendingMessages(rendererClient: MqttRendererClient): void {
  if (rendererClient.flushTimer !== null) {
    clearTimeout(rendererClient.flushTimer);
    rendererClient.flushTimer = null;
  }
  if (rendererClient.pendingMessages.length === 0) return;
  const messages = rendererClient.pendingMessages.splice(0, rendererClient.pendingMessages.length);
  if (rendererClient.webContents.isDestroyed()) return;
  if (messages.length === 1) {
    sendEvent(rendererClient, messages[0]);
    return;
  }
  sendEvent(rendererClient, { type: 'message-batch', messages });
}

/** 销毁阶段取消定时冲刷并丢弃残留队列。 */
function clearPendingMessages(rendererClient: MqttRendererClient): void {
  if (rendererClient.flushTimer !== null) {
    clearTimeout(rendererClient.flushTimer);
    rendererClient.flushTimer = null;
  }
  rendererClient.pendingMessages.length = 0;
}

/** 只通过固定 mqtt:event 通道发送受控事件，不暴露任意脚本执行能力。 */
function sendEvent(rendererClient: MqttRendererClient, event: MqttIpcEvent): void {
  if (rendererClient.webContents.isDestroyed()) return;
  rendererClient.webContents.send('mqtt:event', event);
}

/** 归一化 renderer 配置，丢弃空 topic 并收窄 qos。 */
function normalizeConfigureRequest(request: MqttIpcConfigureRequest): MqttIpcConfigureRequest {
  return {
    enabled: Boolean(request.enabled),
    address: typeof request.address === 'string' ? request.address.trim() : '',
    subscriptions: Array.isArray(request.subscriptions)
      ? request.subscriptions.map(normalizeSubscription).filter((subscription): subscription is MqttIpcSubscriptionConfig => Boolean(subscription))
      : [],
  };
}

type NormalizedConnectionTestRequest = {
  requestId: string;
  address: string;
  subscriptions: MqttIpcSubscriptionConfig[];
  timeoutMs: number;
};

/** 归一化一次性测试请求，并复用正式通道的订阅和地址安全规则。 */
function normalizeConnectionTestRequest(
  request: MqttConnectionTestRequest,
): NormalizedConnectionTestRequest | { requestId: string; errorMessage: string } {
  const requestId = typeof request?.requestId === 'string' ? request.requestId.trim() : '';
  if (!requestId) return { requestId: '', errorMessage: '连接测试 requestId 不能为空。' };

  const address = typeof request.address === 'string' ? request.address.trim() : '';
  if (!address) return { requestId, errorMessage: '请填写 MQTT Broker 地址。' };
  if (!isSafeMqttAddress(address)) {
    return { requestId, errorMessage: 'MQTT 地址仅支持 ws:// 或 wss://，且不能包含账号、密码或敏感 query。' };
  }

  const subscriptions = Array.isArray(request.subscriptions)
    ? request.subscriptions
        .map(normalizeSubscription)
        .filter((subscription): subscription is MqttIpcSubscriptionConfig => Boolean(subscription))
    : [];
  if (subscriptions.length === 0) return { requestId, errorMessage: '至少需要一个有效订阅 Topic。' };

  const requestedTimeoutMs = Number(request.timeoutMs);
  const timeoutMs = Number.isFinite(requestedTimeoutMs)
    ? Math.min(8000, Math.max(1, Math.trunc(requestedTimeoutMs)))
    : 8000;
  return { requestId, address, subscriptions, timeoutMs };
}

/** 清理单条订阅，保证主进程只处理 topic、qos 和 adapter。 */
function normalizeSubscription(subscription: MqttIpcSubscriptionConfig): MqttIpcSubscriptionConfig | null {
  if (!subscription || typeof subscription.topic !== 'string') return null;
  const topic = subscription.topic.trim();
  if (!topic) return null;
  return {
    topic,
    qos: subscription.qos === 1 || subscription.qos === 2 ? subscription.qos : 0,
    ...(subscription.adapter ? { adapter: subscription.adapter } : {}),
  };
}

/** 只允许浏览器可控 MQTT WebSocket 地址，并拒绝账号密码和常见敏感 query。 */
function isSafeMqttAddress(address: string): boolean {
  try {
    const url = new URL(address);
    if (url.protocol !== 'ws:' && url.protocol !== 'wss:') return false;
    if (url.username || url.password) return false;
    const sensitiveQueryKeys = new Set(['token', 'access_token', 'password', 'username']);
    for (const key of url.searchParams.keys()) {
      if (sensitiveQueryKeys.has(key.toLowerCase())) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/** 按实际消息 topic 匹配订阅配置，支持 MQTT + 和 # 通配符。 */
function resolveSubscriptionForTopic(topic: string, subscriptions: MqttIpcSubscriptionConfig[]): MqttIpcSubscriptionConfig | null {
  return subscriptions.find((subscription) => mqttTopicMatches(subscription.topic, topic)) ?? null;
}

/** 判断实际 topic 是否命中 MQTT 订阅表达式。 */
function mqttTopicMatches(filter: string, topic: string): boolean {
  const filterLevels = filter.split('/');
  const topicLevels = topic.split('/');

  for (let index = 0; index < filterLevels.length; index += 1) {
    const filterLevel = filterLevels[index];
    if (filterLevel === '#') return index === filterLevels.length - 1;
    if (filterLevel === '+') {
      if (topicLevels[index] === undefined) return false;
      continue;
    }
    if (filterLevel !== topicLevels[index]) return false;
  }

  return filterLevels.length === topicLevels.length;
}

/** 将 sourceId 归一为非空字符串，兼容旧单客户端默认数据源。 */
function normalizeSourceId(sourceId: string | undefined): string {
  const normalizedSourceId = sourceId?.trim();
  return normalizedSourceId || 'default';
}


/** 将未知异常转换为适合诊断展示的简短消息。 */
function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
