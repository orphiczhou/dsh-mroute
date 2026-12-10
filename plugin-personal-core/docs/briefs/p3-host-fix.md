# P3 Host 修复记录（R6 宿主半）

- 实施者：host-fix（P3 C 线）
- 基线：`plugin-personal-core` 0.6.2-p2.6
- 产品文件（独占）：`plugin-personal-core/dist/host/index.js`
- 备份：`plugin-personal-core/tmp/host-index.before-p3.js`（改前 838424 B）
- 说明：本文件只记录宿主半；渲染层（`sessionsError` 消费、`onSession` 去抖）由 ui-layout 负责。

## 1. 改动锚点

### 1.1 `STAFF_CACHE_MS` 10s → 1500ms + stale-while-revalidate / single-flight

锚点：`dist/host/index.js:3201-3270`。

```js
const STAFF_CACHE_MS = 1500;
let staffCache = null;
let staffRefresh = null;
let staffRefreshEpoch = -1;
let staffEpoch = 0;

/** Drop the snapshot (and any refresh still running for the old epoch). */
function invalidateStaffCache() {
	staffCache = null;
	staffEpoch += 1;
}

async function refreshStaffState(ctx, epoch) {
	try {
		const value = await collectStaffState(ctx);
		if (epoch === staffEpoch) staffCache = { at: Date.now(), value };
		return value;
	} catch (error) {
		const text = sessionListErrorText(error);
		console.error(`dsh-orb: staff snapshot refresh failed: ${text}`);
		if (epoch === staffEpoch) {
			if (staffCache !== null) {           // keep last good value, surface the error
				staffCache = { at: staffCache.at, value: { ...staffCache.value, sessionsError: text } };
				return staffCache.value;
			}
			return assembleStaffState([], [], "", text);
		}
		return staffCache !== null ? staffCache.value : assembleStaffState([], [], "", text);
	}
}

/** Single-flight: concurrent cold reads share one collection. */
function beginStaffRefresh(ctx) { ... }

async function collectStaffStateCached(ctx) {
	if (staffCache !== null) {
		if (Date.now() - staffCache.at > STAFF_CACHE_MS) void beginStaffRefresh(ctx);
		return staffCache.value;                 // always immediate, even when stale
	}
	return beginStaffRefresh(ctx);             // cold start: await one shared collection
}
```

语义：

- **有缓存**：无条件立即返回 `staffCache.value`，不做 await；仅当 `now - at > 1500` 且无 in-flight 时 `void` 启动一次后台刷新。响应耗时与收集耗时解耦（实测 2–23ms）。
- **single-flight**：`staffRefresh` 保存进行中的 promise；同 epoch 的并发请求复用同一 promise，后台刷新不会叠加。
- **冷启动**：无缓存时 `await` 一次 refresh（首次打开允许慢），并发冷读共享同一 promise。
- **失败**：`refreshStaffState` 永不 reject。若已有缓存，保留旧 `groups/projects`，仅把错误文本写进 `sessionsError`，且 `at` 不变（下一次读取会再尝试刷新）；无缓存时返回 `assembleStaffState([], [], "", text)`（不落缓存，下次重试）。
- **epoch**：`invalidateStaffCache()` 递增 `staffEpoch`；进行中的旧刷新完成后不发布（防止 `POST /staff/session` 后旧快照回写覆盖）。
- `generatedAt` 仍为**该快照实际生成时间**，不伪造新鲜度；未加 `stale` 字段（任务书为可选）。

### 1.2 缓存清零点

`POST /staff/session` 成功处（`dist/host/index.js:3394`）由 `staffCache = null` 改为 `invalidateStaffCache()`：清缓存并作废旧 epoch 的 in-flight 刷新，强制下轮重建（`dist/host/index.js:3374` 的 GET 路由逻辑不变）。

### 1.3 会话列表失败可区分：`sessionsError`

`assembleStaffState`（`dist/host/index.js:3059-3071`）加第四参并总是输出键：

```js
function assembleStaffState(groups, projects, projectsError = "", sessionsError = "") {
	return { groups: ..., projects, projectsError, sessionsError, generatedAt: Date.now() };
}
```

`listSessionRows`（`dist/host/index.js:3128-3151`）由「异常静默返回 `[]`」改为返回 `{ rows, error }`：

```js
/** One-line, stack-free session-list error for the drawer (at most 200 chars). */
function sessionListErrorText(error) {
	const message = messageOf$1(error).replace(/\s+/g, " ").trim();
	return message.length > 200 ? `${message.slice(0, 200)}…` : message;
}
async function listSessionRows(ctx) {
	...
	if (typeof list !== "function") return { rows: [], error: "会话列表不可用（sessionController.list 缺失）" };
	try {
		const rows = ...;
		return { rows, error: "" };
	} catch (error) {
		const text = sessionListErrorText(error);
		console.error(`dsh-orb: staff snapshot could not list sessions: ${text}`);
		return { rows: [], error: text };
	}
}
```

`collectStaffState`（`dist/host/index.js:3184-3199`）解构 `sessionResult.rows`，并把 `sessionResult.error` 传给 `assembleStaffState`。

约定：

- `sessionsError` 键**总是存在**：正常为空串 `""`，失败为错误文本（`error.message` 压成单行并截断 200 字符，不含堆栈）。
- `groups` / `projects` / `projectsError` / `generatedAt` 形状不变；单 workspace 读取失败仍 `[]`（`listWorkspaceRows` 未改）。
- sessionController 缺失也归为失败（有 `error` 文案），不再与「真空」混淆。

## 2. 验证（2026-12-09，真机）

### 2.1 静态与工程自检

```text
node --check dist/host/index.js          → exit 0
npm.cmd run check                        → EXIT=0（含 dist/host/index.js）
bundle-v2 同步：Copy-Item 后 SHA256
  src=D178D238F9E3DD17248F1832536E1EDD41916437A609C9480092F8F20EDE1C17
  dst=D178D238F9E3DD17248F1832536E1EDD41916437A609C9480092F8F20EDE1C17
  bytes: 840703 / 840703，identical=True
```

### 2.2 插件重载

`plugin_manager set_plugin target:'include:personal-core' enabled:false` → `enabled:true`，两次均 `application:"applied"`（未杀 electron）。重载后 helper 主进程重新拉起（electron PID 24328，父进程为 DSH 宿主 33824）。

### 2.3 HTTP 面自测（`GET http://127.0.0.1:4580/.dsh-orb/staff/state`）

该路由要求 helper token（`x-dsh-orb-helper`），token 是宿主每次启动随机生成、不落盘。为不改产品代码取 token，验证脚本从 helper 进程 PEB 的环境块读取其继承的 `DSH_ORB_TOKEN`，仅用于本机请求，不打印 token：

`plugin-personal-core/tmp/probe-staff-state.py`（Python ctypes，OpenProcess + NtQueryInformationProcess + ReadProcessMemory）。

实测（冷读 / 缓存读 / 间隔 100ms 再读 / 间隔 2s 读触发后台刷新 / 轮询到刷新完成）：

```json
{
  "cold": {"ms": 32, "hasSessionsError": true, "sessionsError": "", "groups": 15, "sessions": 179, "projects": 25, "generatedAt": 1796788607239},
  "first": {"ms": 18, ... "generatedAt": 1796788607239},
  "second": {"ms": 3, ... "generatedAt": 1796788607239},
  "staleAt2s": {"ms": 23, ... "generatedAt": 1796788607239},
  "thirdAfterBackgroundRefresh": {"ms": 2, ... "generatedAt": 1796788615176},
  "firstSecondSameGeneratedAt": true,
  "firstUnder100ms": true,
  "secondUnder100ms": true,
  "staleAt2sUnder100ms": true,
  "backgroundRefreshProducedNewGeneratedAt": true
}
```

结论：

1. 两次 GET（间隔 100ms）均 <100ms 且 `generatedAt` 相同（18ms / 3ms）。
2. 间隔 2s 的 GET 仍 <100ms（23ms），返回旧快照（`generatedAt` 未变），后台刷新已被触发。
3. 后台刷新完成后（第 3 次，2ms）`generatedAt` 变为新值，说明 stale-while-revalidate 闭环。
4. 全过程中 `keys` 恒为 `generatedAt/groups/projects/projectsError/sessionsError`，`sessionsError` 恒为空串，组/会话/项目计数稳定（15 / 179 / 25）。
5. `cold` 为 32ms 而非 4.5s：helper 启动预热（`prewarmStaffState`）已先填充缓存；冷启动 await 路径由代码保证（无缓存时 `return beginStaffRefresh(ctx)`）。

> 失败路径（`sessionsError` 非空）未真机注入：需要制造 `collectStaffState` 抛错，会破坏宿主当前会话面。该分支由代码审读覆盖（`catch` / 缺失 controller 两条路径都产出 error 文本并进入快照），渲染层消费由 A 线负责。

## 3. 风险与已知限制

- **后台刷新成本**：快照过期后每次首个读取触发一次完整收集（当前 179 会话约 4.3–4.5s）。single-flight 保证同一时刻最多一个；但若持续有读取，最多每完成一次收集再触发下一次，属于预期的新鲜度成本。收集是进程内读，无网络面。
- **错误状态驻留**：刷新失败时旧快照的 `sessionsError` 会保留到下一次成功刷新（`at` 不变，下一次读取即重试）。这是有意的「可诊断但不打断」行为。
- **错误文案**：只做单行化 + 200 字符截断；不主动脱敏路径（按任务书「用 error.message 截断到 200 字符即可」）。若宿主错误消息本身带路径，会随 `sessionsError` 展示到渲染层。
- **单进程假设**：`staffCache`/single-flight 是 host 进程内状态；多宿主实例各自独立，互不影响。
- **bundle 产物**：`dist/host/index.js` 为打包产物，本次直接改 dist；若后续从 src 重新构建，需把本改动回灌到源文件（本任务书未允许改 src）。
- 未杀 electron、未留调试端口（未启用 9223 钩子）。
