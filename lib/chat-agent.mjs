import { executeWorkspaceTool, getWorkspaceToolSchemas } from './workspace.mjs';
import { mcpManager } from './mcp-manager.mjs';
import { listSkills } from './skills.mjs';
import {
  FOLDER_TOOL_NAMES,
  executeFolderTool,
  getFolderContextForPrompt,
  getFolderToolSchemas,
} from './folder-memory.mjs';

const WORKSPACE_TOOL_NAMES = new Set(['list_files', 'read_file', 'write_file', 'append_file', 'edit_file', 'run_command']);

function buildSystemPrompt(settings, activeSkills, folderContext) {
  const parts = [settings.systemPrompt.trim()];

  if (settings.enableArtifacts) {
    parts.push(
      `## Artifacts
When generating standalone HTML/CSS/JS apps, SVG graphics, Mermaid diagrams, or complete self-contained documents that benefit from live preview, wrap the content in:
<artifact title="Descriptive Title" type="html|svg|mermaid|markdown|code">
...content...
</artifact>
Quality rules for artifacts:
- Always write complete, working, self-contained code with zero TODO stubs or truncated sections.
- For HTML apps, use modern CSS, clear typography, accessible colour contrast, and responsive layouts.
- For standalone diagrams or flowcharts, prefer \`type="mermaid"\` directly (Loom renders it offline using Mermaid 13).
- When writing Mermaid syntax (in \`type="mermaid"\` or inside HTML), always use alphanumeric IDs with quoted labels (e.g. \`node1["Label (details)"]\`, \`subgraph grp1["Group Title"]\`), quote edge labels containing punctuation, and never reference an unquoted label or space-separated name as a node or subgraph ID.
- For SVG graphics, always use the exact W3C namespace \`xmlns="http://www.w3.org/2000/svg"\` with an explicit \`viewBox\`.
- Only create an artifact when it adds real value (apps, visualisations, diagrams, or standalone deliverables).`
    );
  }

  if (settings.enableWorkspaceTools) {
    parts.push(
      `## Local Workspace Tools
You have direct tool access to the user's local workspace at "${settings.workspaceRoot}".
Use list_files, read_file, write_file, append_file, edit_file${settings.enableShellTool ? ', and run_command' : ''} to inspect, create, edit, and verify real files on disk when asked to build or modify code or documents.
For multi-part web apps, keep each write_file call compact (under ~250 lines / ~10 KB) by splitting JS into focused ES modules (<script type="module" src="...">) or using write_file followed by append_file/edit_file so every tool call finishes fast and reliably.`
    );
  }

  if (folderContext?.promptSection) {
    parts.push(folderContext.promptSection);
  }

  if (activeSkills.length > 0) {
    parts.push('## Active Skills');
    for (const skill of activeSkills) {
      parts.push(`### Skill: ${skill.name}\n${skill.body}`);
    }
  }

  return parts.join('\n\n');
}

function resolveSlashSkills(messages, allSkills, selectedSkillIds) {
  const chosen = new Set(selectedSkillIds || []);
  const lastUser = [...messages].reverse().find((m) => m.role === 'user');
  if (lastUser && typeof lastUser.content === 'string') {
    const matches = lastUser.content.matchAll(/(?:^|\s)\/([a-zA-Z0-9_-]+)/g);
    for (const m of matches) {
      const slug = m[1].toLowerCase();
      if (allSkills.some((s) => s.id.toLowerCase() === slug)) {
        chosen.add(slug);
      }
    }
  }
  return allSkills.filter((s) => chosen.has(s.id));
}

function formatAttachmentsForPrompt(attachments) {
  if (!Array.isArray(attachments) || attachments.length === 0) return '';
  return attachments
    .map((att) => {
      const meta = `${att.ext || 'txt'} · ${Number(att.chars || 0).toLocaleString()} chars${att.truncated ? ' (truncated)' : ''}`;
      return `[Attached Document: ${att.name || 'document'} (${meta})]\n${att.text || ''}`;
    })
    .join('\n\n---\n\n');
}

export function isVisionUnsupportedError(err) {
  const msg = err?.message || String(err || '');
  return /image input is not supported|mmproj|vision is not supported/i.test(msg);
}

export function stripVisionPartsFromConversation(conversation, activeModel) {
  let strippedCount = 0;
  for (const msg of conversation) {
    if (!Array.isArray(msg?.content)) continue;
    const textParts = [];
    let imgCount = 0;
    for (const part of msg.content) {
      if (part?.type === 'text' && part.text) {
        textParts.push(part.text);
      } else if (part?.type === 'image_url') {
        imgCount += 1;
      }
    }
    if (imgCount > 0) {
      strippedCount += imgCount;
      textParts.push(
        `[${imgCount} earlier image attachment(s) omitted: "${activeModel || 'active model'}" has no mmproj vision projector loaded. Explain clearly if the request requires seeing that image.]`
      );
      msg.content = textParts.join('\n\n');
    }
  }
  return strippedCount;
}

export function toOpenAIMessages(systemPrompt, chatMessages) {
  const summaries = [];
  const conversation = [];

  for (const msg of chatMessages) {
    if (msg?.isCompactionSummary) {
      if (msg.content) summaries.push(msg.content);
      continue;
    }
    if (msg.role === 'user') {
      const docBlock = formatAttachmentsForPrompt(msg.attachments);
      const combinedText = [docBlock, msg.content || ''].filter(Boolean).join('\n\n');

      if (Array.isArray(msg.images) && msg.images.length > 0) {
        const contentParts = [];
        if (combinedText) {
          contentParts.push({ type: 'text', text: combinedText });
        }
        for (const imgDataUrl of msg.images) {
          contentParts.push({ type: 'image_url', image_url: { url: imgDataUrl } });
        }
        conversation.push({ role: 'user', content: contentParts });
      } else {
        conversation.push({ role: 'user', content: combinedText });
      }
    } else if (msg.role === 'assistant') {
      conversation.push({ role: 'assistant', content: msg.content || '' });
    }
  }

  const finalSystemPrompt = summaries.length > 0
    ? `${systemPrompt}\n\n## Compacted Conversation Summary\nEarlier turns in this chat were summarised to free up context window space. Treat the summary below as authoritative context from earlier in the conversation:\n\n${summaries.join('\n\n---\n\n')}`
    : systemPrompt;

  return [{ role: 'system', content: finalSystemPrompt }, ...conversation];
}

async function streamLlamaCompletion({
  url,
  body,
  signal,
  onDeltaReasoning,
  onDeltaContent,
  onToolCallProgress,
}) {
  const res = await fetch(`${url}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, stream: true }),
    signal,
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => res.statusText);
    throw new Error(`llama-server error (${res.status}): ${errText}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let content = '';
  let reasoning = '';
  let finishReason = null;
  let timings = null;
  const toolCallsMap = new Map();
  let lastToolProgressAt = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let nlIndex;
    while ((nlIndex = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, nlIndex).trim();
      buffer = buffer.slice(nlIndex + 1);
      if (!line || !line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (payload === '[DONE]') continue;

      let parsed;
      try {
        parsed = JSON.parse(payload);
      } catch {
        continue;
      }

      if (parsed.error) {
        throw new Error(`llama-server stream error: ${parsed.error.message || JSON.stringify(parsed.error)}`);
      }
      if (parsed.timings) timings = parsed.timings;
      const choice = parsed.choices?.[0];
      if (!choice) continue;
      if (choice.finish_reason) finishReason = choice.finish_reason;

      const delta = choice.delta || {};
      if (delta.reasoning_content) {
        reasoning += delta.reasoning_content;
        onDeltaReasoning(delta.reasoning_content);
      }
      if (delta.content) {
        content += delta.content;
        onDeltaContent(delta.content);
      }
      if (Array.isArray(delta.tool_calls)) {
        for (const tc of delta.tool_calls) {
          const idx = tc.index ?? 0;
          const existing = toolCallsMap.get(idx) || {
            id: tc.id || `call_${Date.now()}_${idx}`,
            type: 'function',
            function: { name: '', arguments: '' },
          };
          if (tc.id) existing.id = tc.id;
          if (tc.function?.name) existing.function.name += tc.function.name;
          if (tc.function?.arguments) existing.function.arguments += tc.function.arguments;
          toolCallsMap.set(idx, existing);

          const now = Date.now();
          if (onToolCallProgress && now - lastToolProgressAt >= 400) {
            lastToolProgressAt = now;
            onToolCallProgress({
              id: existing.id,
              name: existing.function.name || 'tool',
              bytes: Buffer.byteLength(existing.function.arguments, 'utf8'),
            });
          }
        }
      }
    }
  }

  const toolCalls = Array.from(toolCallsMap.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, v]) => v);

  return { content, reasoning, toolCalls, finishReason, timings };
}

function compactConversationForContext(conversation) {
  for (let i = 0; i < conversation.length - 1; i++) {
    const msg = conversation[i];
    if (msg.role === 'assistant' && msg.reasoning_content) {
      delete msg.reasoning_content;
    }
    if (msg.role === 'tool' && typeof msg.content === 'string' && msg.content.length > 4000) {
      msg.content = `${msg.content.slice(0, 4000)}\n...[truncated to fit context]`;
    }
  }
}

export async function runChatTurn({
  settings,
  model,
  chatId,
  folderId,
  messages,
  skillIds,
  signal,
  sendEvent,
}) {
  const allSkills = await listSkills();
  const activeSkills = resolveSlashSkills(messages, allSkills, skillIds);
  const folderContext = await getFolderContextForPrompt(folderId, chatId);
  const systemPrompt = buildSystemPrompt(settings, activeSkills, folderContext);

  const tools = [];
  if (settings.enableWorkspaceTools) {
    tools.push(...getWorkspaceToolSchemas(settings.enableShellTool));
  }
  if (folderContext?.folder) {
    tools.push(...getFolderToolSchemas());
  }
  tools.push(...mcpManager.getEnabledOpenAITools());

  const conversation = toOpenAIMessages(systemPrompt, messages);
  const maxRounds = 32;
  let malformedRetries = 0;
  let lengthContRetries = 0;

  const effortBudgetMap = {
    off: { enableThinking: false, budget: 0, templateEffort: null },
    low: { enableThinking: true, budget: 512, templateEffort: 'low' },
    medium: { enableThinking: true, budget: 2048, templateEffort: 'medium' },
    high: { enableThinking: true, budget: 6144, templateEffort: 'medium' },
    xhigh: { enableThinking: true, budget: -1, templateEffort: 'xhigh' },
  };
  const effortKey = settings.enableThinking === false
    ? 'off'
    : (settings.reasoningEffort || 'medium').toLowerCase();
  const effortCfg = effortBudgetMap[effortKey] || effortBudgetMap.medium;
  const activeModel = model || settings.defaultModel;
  const supportsTemplateEffort = /qwen3\.8|swift-1\.5/i.test(activeModel || '');
  const rawMaxTokens = Number(settings.maxTokens ?? -1);
  const maxTokens = Number.isFinite(rawMaxTokens) && rawMaxTokens > 0 ? rawMaxTokens : -1;

  for (let round = 0; round < maxRounds; round++) {
    const chatTemplateKwargs = {
      enable_thinking: effortCfg.enableThinking,
    };
    if (effortCfg.enableThinking && supportsTemplateEffort && effortCfg.templateEffort) {
      chatTemplateKwargs.reasoning_effort = effortCfg.templateEffort;
    }

    const requestBody = {
      model: activeModel,
      messages: conversation,
      temperature: Number(settings.temperature ?? 1.0),
      top_p: Number(settings.topP ?? 0.95),
      top_k: Number(settings.topK ?? 64),
      min_p: Number(settings.minP ?? 0.05),
      max_tokens: maxTokens,
      reasoning_budget_tokens: effortCfg.budget,
      chat_template_kwargs: chatTemplateKwargs,
    };
    if (tools.length > 0) {
      requestBody.tools = tools;
    }

    const streamCallbacks = {
      onDeltaReasoning: (chunk) => sendEvent('delta_reasoning', { text: chunk }),
      onDeltaContent: (chunk) => sendEvent('delta_content', { text: chunk }),
      onToolCallProgress: (info) => sendEvent('tool_call_progress', info),
    };

    let result;
    try {
      result = await streamLlamaCompletion({
        url: settings.llamaServerUrl,
        body: requestBody,
        signal,
        ...streamCallbacks,
      });
    } catch (err) {
      const msg = err?.message || String(err);
      if (/exceeds the available context size|context size|n_ctx/i.test(msg)) {
        compactConversationForContext(conversation);
        result = await streamLlamaCompletion({
          url: settings.llamaServerUrl,
          body: requestBody,
          signal,
          ...streamCallbacks,
        });
      } else if (isVisionUnsupportedError(err)) {
        const lastUser = [...messages].reverse().find((m) => m?.role === 'user');
        const currentTurnHasImages = Array.isArray(lastUser?.images) && lastUser.images.length > 0;
        if (!currentTurnHasImages && stripVisionPartsFromConversation(conversation, activeModel) > 0) {
          result = await streamLlamaCompletion({
            url: settings.llamaServerUrl,
            body: requestBody,
            signal,
            ...streamCallbacks,
          });
        } else {
          throw new Error(
            `Vision (image input) is not supported by "${activeModel || 'active model'}" — llama-server has no mmproj vision projector loaded for this preset. Configure an mmproj file in Models / model-configs.ini, switch to a vision-capable model, or remove the image attachment.`
          );
        }
      } else {
        throw err;
      }
    }

    if (result.timings) {
      sendEvent('timings', result.timings);
    }

    if (!result.toolCalls || result.toolCalls.length === 0) {
      if (result.finishReason === 'length' && lengthContRetries < 2) {
        lengthContRetries++;
        conversation.push({
          role: 'assistant',
          content: result.content || '',
        });
        conversation.push({
          role: 'user',
          content: 'Your response hit the output limit and stopped mid-way. Continue directly from where you left off without repeating earlier content.',
        });
        continue;
      }
      sendEvent('done', { finishReason: result.finishReason || 'stop' });
      return;
    }

    const parsedToolCalls = result.toolCalls.map((tc) => {
      const rawArgs = tc.function.arguments || '';
      if (!rawArgs.trim()) {
        return { tc, parsedArgs: {}, parseError: null };
      }
      try {
        const parsed = JSON.parse(rawArgs);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return { tc, parsedArgs: null, parseError: 'Tool call arguments must be a JSON object.' };
        }
        return { tc, parsedArgs: parsed, parseError: null };
      } catch (err) {
        return { tc, parsedArgs: null, parseError: err?.message || 'Invalid JSON arguments' };
      }
    });

    const brokenCall = parsedToolCalls.find((item) => item.parseError)
      || (result.finishReason === 'length' ? parsedToolCalls[parsedToolCalls.length - 1] : null);

    if (brokenCall) {
      const brokenName = brokenCall.tc.function.name || 'tool';
      const reason = result.finishReason === 'length'
        ? `Hit token/context limit while generating arguments for ${brokenName}`
        : `Malformed JSON arguments for ${brokenName}: ${brokenCall.parseError}`;

      sendEvent('tool_call_start', {
        id: brokenCall.tc.id,
        name: brokenName,
        args: { truncatedBytes: Buffer.byteLength(brokenCall.tc.function.arguments || '', 'utf8') },
      });
      sendEvent('tool_call_result', {
        id: brokenCall.tc.id,
        name: brokenName,
        isError: true,
        result: `${reason}. Retrying in smaller modular chunks...`,
      });

      malformedRetries++;
      if (malformedRetries > 3) {
        throw new Error(`${reason}. Exceeded automatic recovery retries.`);
      }

      // Do NOT push malformed tool_calls into conversation; llama-server rejects non-JSON tool_calls history with HTTP 500.
      conversation.push({
        role: 'assistant',
        content: result.content || `I started calling ${brokenName}, but the tool call was incomplete.`,
      });
      conversation.push({
        role: 'user',
        content:
          `System notice: Your previous "${brokenName}" call failed because ${reason}. It was NOT executed. `
          + `Do not put huge files in a single write_file JSON payload. Split large code across smaller ES modules (<script type="module">) or write a smaller first chunk with write_file and append the rest with append_file, then continue.`,
      });
      continue;
    }

    const assistantTurn = {
      role: 'assistant',
      content: result.content || '',
      tool_calls: result.toolCalls,
    };
    if (result.reasoning) {
      assistantTurn.reasoning_content = result.reasoning;
    }
    conversation.push(assistantTurn);

    for (const { tc, parsedArgs } of parsedToolCalls) {
      const toolName = tc.function.name;
      sendEvent('tool_call_start', { id: tc.id, name: toolName, args: parsedArgs });

      let toolOutput;
      let isError = false;
      try {
        if (WORKSPACE_TOOL_NAMES.has(toolName) && settings.enableWorkspaceTools) {
          toolOutput = await executeWorkspaceTool(
            settings.workspaceRoot,
            toolName,
            parsedArgs,
            settings.enableShellTool
          );
          if (toolName === 'write_file' || toolName === 'append_file' || toolName === 'edit_file') {
            sendEvent('file_changed', { path: toolOutput.path, action: toolName });
          }
        } else if (FOLDER_TOOL_NAMES.has(toolName) && folderContext?.folder) {
          toolOutput = await executeFolderTool({
            folderId: folderContext.folder.id,
            currentChatId: chatId,
            toolName,
            args: parsedArgs,
          });
          if (toolOutput?._folderUpdated) {
            sendEvent('folder_memory_updated', { folderId: folderContext.folder.id });
          }
        } else if (mcpManager.hasTool(toolName)) {
          toolOutput = await mcpManager.callTool(toolName, parsedArgs);
        } else {
          throw new Error(`Tool "${toolName}" is not available or disabled.`);
        }
      } catch (err) {
        isError = true;
        toolOutput = { error: err?.message || String(err) };
      }

      const outputStr = typeof toolOutput === 'string' ? toolOutput : JSON.stringify(toolOutput, null, 2);
      sendEvent('tool_call_result', {
        id: tc.id,
        name: toolName,
        isError,
        result: outputStr.slice(0, 8000),
      });

      conversation.push({
        role: 'tool',
        tool_call_id: tc.id,
        content: outputStr.slice(0, 16000),
      });
    }
  }

  sendEvent('done', { finishReason: 'max_rounds' });
}

function formatMessageForCompaction(msg) {
  if (msg.isCompactionSummary) {
    return `[Previous Compacted Summary (${msg.compactedCount || 0} messages)]:\n${msg.content || ''}`;
  }
  if (msg.role === 'user') {
    const imgNote = Array.isArray(msg.images) && msg.images.length > 0
      ? ` [${msg.images.length} image(s) attached]`
      : '';
    const docNote = Array.isArray(msg.attachments) && msg.attachments.length > 0
      ? ` [${msg.attachments.length} document(s) attached: ${msg.attachments.map((a) => a.name).join(', ')}]`
      : '';
    return `USER${imgNote}${docNote}:\n${msg.content || ''}`;
  }
  const parts = [];
  if (Array.isArray(msg.toolEvents) && msg.toolEvents.length > 0) {
    const toolLines = msg.toolEvents.map((te) => {
      const argsPreview = te.args ? JSON.stringify(te.args).slice(0, 240) : '';
      const resPreview = String(te.result || '').slice(0, 350);
      return `  - ${te.name}(${argsPreview}) -> ${te.isError ? 'ERROR: ' : ''}${resPreview}`;
    });
    parts.push(`[Tool calls]:\n${toolLines.join('\n')}`);
  }
  if (msg.content) {
    parts.push(`ASSISTANT:\n${msg.content}`);
  }
  return parts.join('\n');
}

function estimateMessagesChars(msgs) {
  let total = 0;
  for (const m of msgs) {
    total += (m.content || '').length;
    if (Array.isArray(m.toolEvents)) {
      for (const te of m.toolEvents) {
        total += JSON.stringify(te.args || '').length + String(te.result || '').length;
      }
    }
  }
  return total;
}

export async function compactChatHistory({
  settings,
  model,
  messages,
  keepRecent = 2,
}) {
  const cleanMessages = (Array.isArray(messages) ? messages : []).filter((m) => m && !m._streaming);
  if (cleanMessages.length === 0) {
    throw new Error('There are no messages to compact.');
  }

  let splitIdx = cleanMessages.length;
  if (keepRecent > 0 && cleanMessages.length > keepRecent + 1) {
    splitIdx = cleanMessages.length - keepRecent;
    if (cleanMessages[splitIdx]?.role === 'assistant' && splitIdx > 1) {
      splitIdx -= 1;
    }
  }

  // If the slice before splitIdx is only a single existing summary with nothing new, compact all
  const olderSlice = cleanMessages.slice(0, splitIdx);
  if (!olderSlice.some((m) => !m.isCompactionSummary)) {
    splitIdx = cleanMessages.length;
  }

  const olderMessages = cleanMessages.slice(0, splitIdx);
  const keptMessages = cleanMessages.slice(splitIdx);

  if (olderMessages.length === 0 || (olderMessages.length === 1 && olderMessages[0].isCompactionSummary && keptMessages.length === 0)) {
    throw new Error('Chat is already compacted.');
  }

  const activeModel = model || settings.defaultModel;
  const formattedChunks = olderMessages.map((m) => formatMessageForCompaction(m)).filter(Boolean);

  const callSummariser = async (transcript) => {
    const body = {
      model: activeModel,
      temperature: 0.2,
      top_p: 0.9,
      max_tokens: 1800,
      stream: false,
      reasoning_budget_tokens: 0,
      chat_template_kwargs: { enable_thinking: false },
      messages: [
        {
          role: 'system',
          content:
            'You are a technical conversation compactor. Summarise the conversation transcript concisely so an AI coding assistant can continue seamlessly with zero lost context.\n'
            + 'Preserve:\n'
            + '1. User goals, constraints, and preferences.\n'
            + '2. Exact file paths, symbol/function names, commands run, URLs, and observed errors or fixes.\n'
            + '3. Architectural decisions, current progress, and pending next steps.\n'
            + 'Be dense, factual, and structured with short Markdown headings/bullets. Do not include filler or meta commentary.',
        },
        {
          role: 'user',
          content: `Compact the following ${olderMessages.length} conversation message(s) into a dense continuation summary:\n\n${transcript}`,
        },
      ],
    };

    const res = await fetch(`${settings.llamaServerUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => res.statusText);
      throw new Error(`llama-server error (${res.status}): ${errText}`);
    }
    const data = await res.json();
    const content = data?.choices?.[0]?.message?.content?.trim();
    if (!content) {
      throw new Error('Model returned an empty compaction summary.');
    }
    return content;
  };

  let transcript = formattedChunks.join('\n\n---\n\n');
  const MAX_TRANSCRIPT_CHARS = 48000;
  if (transcript.length > MAX_TRANSCRIPT_CHARS) {
    transcript = `${transcript.slice(0, 12000)}\n\n...[middle history truncated]...\n\n${transcript.slice(-34000)}`;
  }

  let summaryText;
  try {
    summaryText = await callSummariser(transcript);
  } catch (err) {
    if (/exceeds the available context size|context size|n_ctx/i.test(err?.message || '')) {
      const trimmed = `${transcript.slice(0, 6000)}\n\n...[truncated to fit context]...\n\n${transcript.slice(-14000)}`;
      summaryText = await callSummariser(trimmed);
    } else {
      throw err;
    }
  }

  const summarisedCount = olderMessages.reduce(
    (sum, m) => sum + (m.isCompactionSummary ? Number(m.compactedCount || 1) : 1),
    0
  );

  const summaryMessage = {
    role: 'assistant',
    isCompactionSummary: true,
    compactedCount: summarisedCount,
    content: summaryText,
    createdAt: Date.now(),
  };

  const nextMessages = [summaryMessage, ...keptMessages];
  return {
    summaryMessage,
    keptMessages,
    messages: nextMessages,
    stats: {
      beforeMessages: cleanMessages.length,
      afterMessages: nextMessages.length,
      summarisedCount,
      beforeChars: estimateMessagesChars(cleanMessages),
      afterChars: estimateMessagesChars(nextMessages),
    },
  };
}
