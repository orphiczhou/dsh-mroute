import * as McpClient from '@deepseek-ai/dsh-mcp-client';

export const name = 'lark-kb-mcp';
export const inject = ['tools', 'credentials'];
export const Config = McpClient.Config;

export function apply(ctx, config) {
  ctx.plugin(McpClient, config);
}
