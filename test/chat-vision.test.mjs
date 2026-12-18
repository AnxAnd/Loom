import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  isVisionUnsupportedError,
  runChatTurn,
  stripVisionPartsFromConversation,
  toOpenAIMessages,
} from '../lib/chat-agent.mjs';
import { extractDocumentAttachment } from '../lib/attachments.mjs';

describe('Vision error handling & SVG text attachment extraction', () => {
  let mockServer = null;

  after(async () => {
    if (mockServer) {
      await new Promise((resolve) => mockServer.close(resolve));
      mockServer = null;
    }
  });

  it('isVisionUnsupportedError recognises llama-server mmproj 500 errors', () => {
    assert.equal(
      isVisionUnsupportedError(
        new Error('llama-server error (500): {"error":{"code":500,"message":"image input is not supported - hint: if this is unexpected, you may need to provide the mmproj","type":"server_error"}}')
      ),
      true
    );
    assert.equal(isVisionUnsupportedError(new Error('network timeout')), false);
  });

  it('stripVisionPartsFromConversation converts image_url parts into an omission note', () => {
    const conv = toOpenAIMessages('System', [
      { role: 'user', content: 'turn this into svg', images: ['data:image/png;base64,AAA'] },
      { role: 'assistant', content: '> **Error:** failed' },
      { role: 'user', content: 'try again without image', images: [] },
    ]);

    const stripped = stripVisionPartsFromConversation(conv, 'swift-1.5-qwen3.8-27b-48k');
    assert.equal(stripped, 1);
    assert.equal(typeof conv[1].content, 'string');
    assert.match(conv[1].content, /turn this into svg/);
    assert.match(conv[1].content, /no mmproj vision projector loaded/);
  });

  it('runChatTurn retries text-only follow-up after stripping unsupported ancestor images', async () => {
    const seenBodies = [];
    mockServer = http.createServer(async (req, res) => {
      if (req.url === '/v1/chat/completions' && req.method === 'POST') {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        seenBodies.push(body);

        const hasImagePart = (body.messages || []).some(
          (m) => Array.isArray(m.content) && m.content.some((p) => p.type === 'image_url')
        );
        if (hasImagePart) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            error: {
              code: 500,
              message: 'image input is not supported - hint: if this is unexpected, you may need to provide the mmproj',
              type: 'server_error',
            },
          }));
          return;
        }

        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Cannot see earlier image.' }, finish_reason: 'stop' }] })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
      }
    });

    await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
    const { port } = mockServer.address();

    const events = [];
    await runChatTurn({
      settings: {
        llamaServerUrl: `http://127.0.0.1:${port}`,
        systemPrompt: 'Test assistant',
        enableWorkspaceTools: false,
        enableShellTool: false,
        enableArtifacts: false,
        enableThinking: false,
        reasoningEffort: 'off',
      },
      model: 'swift-1.5-qwen3.8-27b-48k',
      chatId: 'chat_test_vision',
      folderId: null,
      messages: [
        { role: 'user', content: 'turn this into an svg', images: ['data:image/png;base64,AAA'] },
        { role: 'assistant', content: '> **Error:** previous failure' },
        { role: 'user', content: 'please draw this as a new svg', images: [] },
      ],
      skillIds: [],
      signal: new AbortController().signal,
      sendEvent: (event, data) => events.push({ event, data }),
    });

    assert.equal(seenBodies.length, 2);
    assert.ok(events.some((e) => e.event === 'delta_content' && e.data.text.includes('Cannot see earlier image.')));
    assert.ok(events.some((e) => e.event === 'done'));
  });

  it('runChatTurn throws actionable mmproj error when current turn attaches an image', async () => {
    const { port } = mockServer.address();
    await assert.rejects(
      () =>
        runChatTurn({
          settings: {
            llamaServerUrl: `http://127.0.0.1:${port}`,
            systemPrompt: 'Test assistant',
            enableWorkspaceTools: false,
            enableShellTool: false,
            enableArtifacts: false,
            enableThinking: false,
            reasoningEffort: 'off',
          },
          model: 'swift-1.5-qwen3.8-27b-48k',
          chatId: 'chat_test_vision_current',
          folderId: null,
          messages: [
            { role: 'user', content: 'turn this into an svg', images: ['data:image/png;base64,AAA'] },
          ],
          skillIds: [],
          signal: new AbortController().signal,
          sendEvent: () => {},
        }),
      /no mmproj vision projector loaded/i
    );
  });

  it('extractDocumentAttachment extracts SVG markup as text', async () => {
    const svgSource = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>';
    const doc = await extractDocumentAttachment({
      name: 'logo.svg',
      base64: Buffer.from(svgSource, 'utf8').toString('base64'),
    });
    assert.equal(doc.ext, 'svg');
    assert.equal(doc.text, svgSource);
  });
});
