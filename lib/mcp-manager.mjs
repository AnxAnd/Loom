import os from 'node:os';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { readMcpConfig, writeMcpConfig } from './config.mjs';

function sanitisePart(str) {
  return String(str || '').replace(/[^a-zA-Z0-9_-]/g, '_');
}

function buildSpawnEnv(extraEnv = {}) {
  const home = os.homedir();
  const basePath = `${home}/.local/share/mise/shims:${home}/.local/bin:/usr/local/bin:/usr/bin:/bin:${process.env.PATH || ''}`;
  return {
    ...process.env,
    PATH: basePath,
    ...extraEnv,
  };
}

const STARTUP_RETRY_DELAYS_MS = [5000, 15000, 30000, 60000];

class McpManager {
  constructor() {
    // Map<serverName, { client, transport, tools, status, error }>
    this.connections = new Map();
    // Map<exposedToolName, { serverName, toolName }>
    this.toolIndex = new Map();
    this.retryTimer = null;
    this.retryAttempt = 0;
  }

  clearRetryTimer() {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  async scheduleRetryIfNeeded() {
    this.clearRetryTimer();
    if (this.retryAttempt >= STARTUP_RETRY_DELAYS_MS.length) return;

    const cfg = await readMcpConfig();
    const pending = Object.entries(cfg.mcpServers)
      .filter(([name, serverCfg]) => {
        if (!serverCfg?.enabled) return false;
        const status = this.connections.get(name)?.status;
        return status !== 'connected' && status !== 'connecting';
      })
      .map(([name]) => name);

    if (pending.length === 0) {
      this.retryAttempt = 0;
      return;
    }

    const delayMs = STARTUP_RETRY_DELAYS_MS[this.retryAttempt++];
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.retryFailedEnabled().catch(() => {});
    }, delayMs);
    this.retryTimer.unref?.();
  }

  async retryFailedEnabled() {
    const cfg = await readMcpConfig();
    const toRetry = Object.entries(cfg.mcpServers)
      .filter(([name, serverCfg]) => {
        if (!serverCfg?.enabled) return false;
        const status = this.connections.get(name)?.status;
        return status !== 'connected' && status !== 'connecting';
      })
      .map(([name]) => name);

    if (toRetry.length === 0) {
      this.retryAttempt = 0;
      return;
    }

    await Promise.allSettled(toRetry.map((name) => this.connectServer(name)));
    await this.scheduleRetryIfNeeded();
  }

  async initEnabledOnStartup() {
    this.clearRetryTimer();
    this.retryAttempt = 0;
    const cfg = await readMcpConfig();
    const enabledNames = Object.entries(cfg.mcpServers)
      .filter(([, serverCfg]) => Boolean(serverCfg?.enabled))
      .map(([name]) => name);

    if (enabledNames.length === 0) return;

    await Promise.allSettled(enabledNames.map((name) => this.connectServer(name)));
    await this.scheduleRetryIfNeeded();
  }

  rebuildToolIndex() {
    this.toolIndex.clear();
    for (const [serverName, state] of this.connections.entries()) {
      if (state.status !== 'connected') continue;
      for (const tool of state.tools) {
        const exposed = `mcp__${sanitisePart(serverName)}__${sanitisePart(tool.name)}`;
        this.toolIndex.set(exposed, { serverName, toolName: tool.name, tool });
      }
    }
  }

  async connectServer(name) {
    const cfg = await readMcpConfig();
    const serverCfg = cfg.mcpServers[name];
    if (!serverCfg) throw new Error(`MCP server "${name}" not found.`);

    await this.disconnectServer(name);

    this.connections.set(name, {
      client: null,
      transport: null,
      tools: [],
      status: 'connecting',
      error: null,
    });

    const client = new Client({ name: 'loom', version: '1.0.0' });
    let transport;

    try {
      if (serverCfg.url) {
        const url = new URL(serverCfg.url);
        if (serverCfg.type === 'sse') {
          transport = new SSEClientTransport(url);
        } else {
          transport = new StreamableHTTPClientTransport(url);
        }
      } else if (serverCfg.command) {
        transport = new StdioClientTransport({
          command: serverCfg.command,
          args: Array.isArray(serverCfg.args) ? serverCfg.args : [],
          env: buildSpawnEnv(serverCfg.env || {}),
        });
      } else {
        throw new Error('MCP server must define either "command" (stdio) or "url" (HTTP/SSE).');
      }

      const timeoutPromise = new Promise((_, reject) =>
        setTimeout(() => reject(new Error('MCP connection timed out after 15s.')), 15000)
      );

      await Promise.race([client.connect(transport), timeoutPromise]);
      const listResult = await Promise.race([client.listTools(), timeoutPromise]);
      const tools = Array.isArray(listResult?.tools) ? listResult.tools : [];

      this.connections.set(name, {
        client,
        transport,
        tools,
        status: 'connected',
        error: null,
      });
      this.rebuildToolIndex();
      return this.connections.get(name);
    } catch (err) {
      try {
        await transport?.close?.();
      } catch {
        // Ignore cleanup errors
      }
      this.connections.set(name, {
        client: null,
        transport: null,
        tools: [],
        status: 'error',
        error: err?.message || String(err),
      });
      this.rebuildToolIndex();
      throw err;
    }
  }

  async disconnectServer(name) {
    const existing = this.connections.get(name);
    if (existing) {
      try {
        await existing.client?.close?.();
      } catch {
        // Ignore close errors
      }
      try {
        await existing.transport?.close?.();
      } catch {
        // Ignore transport close errors
      }
      this.connections.delete(name);
      this.rebuildToolIndex();
    }
  }

  async listServersWithStatus() {
    const cfg = await readMcpConfig();
    const list = [];
    for (const [name, serverCfg] of Object.entries(cfg.mcpServers)) {
      const conn = this.connections.get(name);
      list.push({
        name,
        description: serverCfg.description || '',
        enabled: Boolean(serverCfg.enabled),
        command: serverCfg.command || '',
        args: Array.isArray(serverCfg.args) ? serverCfg.args : [],
        env: serverCfg.env || {},
        url: serverCfg.url || '',
        type: serverCfg.type || (serverCfg.url ? 'http' : 'stdio'),
        status: conn ? conn.status : serverCfg.enabled ? 'disconnected' : 'disabled',
        error: conn?.error || null,
        tools: (conn?.tools || []).map((t) => ({
          name: t.name,
          exposedName: `mcp__${sanitisePart(name)}__${sanitisePart(t.name)}`,
          description: t.description || '',
        })),
      });
    }
    return { servers: list, raw: cfg };
  }

  async toggleServer(name, enabled) {
    const cfg = await readMcpConfig();
    if (!cfg.mcpServers[name]) throw new Error(`MCP server "${name}" not found.`);
    cfg.mcpServers[name].enabled = Boolean(enabled);
    await writeMcpConfig(cfg);
    if (enabled) {
      await this.connectServer(name);
    } else {
      await this.disconnectServer(name);
    }
    return await this.listServersWithStatus();
  }

  async upsertServer(name, serverCfg) {
    const cleanName = String(name || '').trim();
    if (!cleanName) throw new Error('Server name is required.');
    const cfg = await readMcpConfig();
    const wasEnabled = serverCfg.enabled ?? cfg.mcpServers[cleanName]?.enabled ?? true;
    const entry = { enabled: Boolean(wasEnabled) };
    if (serverCfg.description) {
      entry.description = String(serverCfg.description).trim();
    } else if (cfg.mcpServers[cleanName]?.description) {
      entry.description = cfg.mcpServers[cleanName].description;
    }
    if (serverCfg.url) {
      entry.url = String(serverCfg.url).trim();
      if (serverCfg.type) entry.type = serverCfg.type;
    } else {
      if (!serverCfg.command) throw new Error('Command or URL is required.');
      entry.command = String(serverCfg.command).trim();
      entry.args = Array.isArray(serverCfg.args) ? serverCfg.args : [];
      if (serverCfg.env && Object.keys(serverCfg.env).length > 0) {
        entry.env = serverCfg.env;
      }
    }
    cfg.mcpServers[cleanName] = entry;
    await writeMcpConfig(cfg);

    if (entry.enabled) {
      await this.connectServer(cleanName).catch(() => {});
    } else {
      await this.disconnectServer(cleanName);
    }
    return await this.listServersWithStatus();
  }

  async deleteServer(name) {
    await this.disconnectServer(name);
    const cfg = await readMcpConfig();
    delete cfg.mcpServers[name];
    await writeMcpConfig(cfg);
    return await this.listServersWithStatus();
  }

  async replaceRawConfig(rawConfig) {
    if (!rawConfig || typeof rawConfig.mcpServers !== 'object' || Array.isArray(rawConfig.mcpServers)) {
      throw new Error('Config JSON must contain an "mcpServers" object.');
    }
    for (const name of Array.from(this.connections.keys())) {
      await this.disconnectServer(name);
    }
    await writeMcpConfig(rawConfig);
    await this.initEnabledOnStartup();
    return await this.listServersWithStatus();
  }

  getEnabledOpenAITools() {
    const tools = [];
    for (const [exposedName, entry] of this.toolIndex.entries()) {
      const schema = entry.tool.inputSchema || { type: 'object', properties: {} };
      tools.push({
        type: 'function',
        function: {
          name: exposedName,
          description: `[MCP:${entry.serverName}] ${entry.tool.description || entry.toolName}`,
          parameters: schema,
        },
      });
    }
    return tools;
  }

  hasTool(exposedName) {
    return this.toolIndex.has(exposedName);
  }

  async callTool(exposedName, args) {
    const entry = this.toolIndex.get(exposedName);
    if (!entry) throw new Error(`MCP tool "${exposedName}" is not connected.`);
    const conn = this.connections.get(entry.serverName);
    if (!conn || conn.status !== 'connected' || !conn.client) {
      throw new Error(`MCP server "${entry.serverName}" is not connected.`);
    }
    const result = await conn.client.callTool({
      name: entry.toolName,
      arguments: args || {},
    });
    return result;
  }

  async reconnect(name) {
    const cfg = await readMcpConfig();
    if (name) {
      const serverCfg = cfg.mcpServers[name];
      if (!serverCfg) throw new Error(`MCP server "${name}" not found.`);
      if (!serverCfg.enabled) {
        serverCfg.enabled = true;
        await writeMcpConfig(cfg);
      }
      await this.connectServer(name).catch(() => {});
    } else {
      const targets = Object.entries(cfg.mcpServers)
        .filter(([srvName, serverCfg]) => {
          if (!serverCfg?.enabled) return false;
          return this.connections.get(srvName)?.status !== 'connected';
        })
        .map(([srvName]) => srvName);
      await Promise.allSettled(targets.map((srvName) => this.connectServer(srvName)));
    }
    return await this.listServersWithStatus();
  }

  async shutdownAll() {
    this.clearRetryTimer();
    for (const name of Array.from(this.connections.keys())) {
      await this.disconnectServer(name);
    }
  }
}

export const mcpManager = new McpManager();
