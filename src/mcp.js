// mcp.js — speaks the Model Context Protocol (MCP) with Claude.
//
// MCP is a small set of JSON messages: Claude says "initialize", asks
// "tools/list" to learn what exists, then sends "tools/call" to use one.
// Written by hand here (about 80 lines) instead of pulling in a library, so
// you can read the whole conversation in one file.

import { TOOLS, SERVER_INSTRUCTIONS, UserError, makeContext } from './tools.js';

const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'];
const SERVER_INFO = { name: 'side-by-side-health-mcp', title: 'Side-by-Side Health (Fitbit + Apple Watch)', version: '0.1.0' };

const reply = (id, result) => ({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

async function handleMessage(message, env, googleToken) {
  if (!message || message.jsonrpc !== '2.0' || typeof message.method !== 'string') return fail(message?.id, -32600, 'Invalid request');
  const { id, method, params = {} } = message;
  if (id === undefined) return null; // a notification: nothing to answer

  switch (method) {
    case 'initialize':
      return reply(id, {
        protocolVersion: VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
        instructions: SERVER_INSTRUCTIONS,
      });
    case 'ping':
      return reply(id, {});
    case 'tools/list':
      return reply(id, {
        tools: TOOLS.map(({ name, description, inputSchema }) => ({
          name,
          description,
          inputSchema,
          annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
        })),
      });
    case 'tools/call': {
      const tool = TOOLS.find((t) => t.name === params.name);
      if (!tool) return fail(id, -32602, 'Unknown tool: ' + String(params.name).slice(0, 60));
      const args = params.arguments && typeof params.arguments === 'object' ? params.arguments : {};
      try {
        const result = await tool.run(args, makeContext(env, googleToken));
        return reply(id, { content: [{ type: 'text', text: JSON.stringify(result) }] });
      } catch (error) {
        // Tool problems go back as a normal answer marked isError, so Claude can explain them.
        const text = error instanceof UserError ? error.message : 'Could not read from Google Health: ' + error.message;
        return reply(id, { content: [{ type: 'text', text }], isError: true });
      }
    }
    default:
      return fail(id, -32601, 'Method not found');
  }
}

export async function handleMcp(request, env, googleToken) {
  let body;
  try {
    body = await request.json();
  } catch {
    return Response.json(fail(null, -32700, 'Body is not JSON'), { status: 400 });
  }
  const batch = Array.isArray(body);
  if (batch && (body.length === 0 || body.length > 20)) return Response.json(fail(null, -32600, 'Invalid batch'), { status: 400 });
  const answers = (await Promise.all((batch ? body : [body]).map((m) => handleMessage(m, env, googleToken)))).filter(Boolean);
  if (answers.length === 0) return new Response(null, { status: 202 });
  return Response.json(batch ? answers : answers[0], { headers: { 'cache-control': 'no-store' } });
}
