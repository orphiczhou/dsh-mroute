/**
 * assistant_ui：打开/关闭/查询参谋长聊天浮窗。
 * 浮窗进程由 Host 半管理；工具只做动作，不读页面数据。
 */
export function createUiTool({ ui }) {
  return {
    name: 'assistant_ui',
    description:
      '参谋长聊天浮窗：show 打开/聚焦浮窗（若已关闭则重新启动），hide 关闭，status 查看运行状态。' +
      '浮窗就是用户和参谋长的对话窗口；派活由参谋长在对话里调用 assistant_run / assistant_continue 完成，浮窗没有派活表单。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: { type: 'string', description: 'show | hide | status（缺省 status）' },
      },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, text) => [{ type: 'text', text: String(text) }],
    },
    async execute(args) {
      const action = typeof args?.action === 'string' && args.action !== '' ? args.action : 'status'
      if (!ui || ui.enabled !== true) {
        return '参谋长浮窗未启用：webServer 不可用或 Electron 运行时缺失（见插件日志）。'
      }
      if (action === 'show') {
        return ui.show()
          ? '已请求打开参谋长聊天浮窗（独立置顶窗口）。'
          : '浮窗启动失败：先安装 dsh-orb 以缓存 Electron，或设置 DSH_PERSONAL_CORE_ELECTRON 指向 electron 可执行文件；详见插件日志。'
      }
      if (action === 'hide') {
        ui.hide()
        return '已关闭参谋长浮窗。'
      }
      if (action !== 'status') throw new Error(`action 非法：${action}（允许 show|hide|status）`)
      const status = ui.status()
      const session = status.session_id ? `（${status.session_id}）` : ''
      const lines = [
        `浮窗：${status.running ? '运行中' : '未运行'}`,
        status.online
          ? `对话：在线${session}${status.thinking ? ' · 回答中' : ''}`
          : '对话：未连接（发第一条消息时自动建立参谋长会话）',
        `聚焦项目：${status.focus || '无'}`,
        `参谋长工作区：${status.workspace || '未配置'}`,
        `端口：${status.port ?? '—'}`,
        `时间：${status.updated_at || '—'}`,
      ]
      if (status.error) lines.push(`错误：${status.error}`)
      return lines.join('\n')
    },
  }
}
