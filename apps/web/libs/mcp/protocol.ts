import { z } from 'zod';

/**
 * The part of MCP that a client needs to call tools, over one POST with one JSON answer (Streamable HTTP with no session and no stream).
 * Its own few lines and not the SDK: the cloud build takes every route in, and that one never answers here.
 */

/** The versions whose `initialize`, `tools/list` and `tools/call` are the same for a server like this one, newest first. */
const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'] as const;

export interface ToolAnswer {
  /** What was read. It can hold words from ads and websites. */
  data: string;
  /** What Madison's address itself says about it: the chat, the link, what a person has to do. */
  note?: string;
  failed?: true;
}

export interface McpTool<Caller, Input extends z.ZodObject = z.ZodObject> {
  name: string;
  title: string;
  description: string;
  input: Input;
  /** Whether it only reads. The one that does not starts work of the model. */
  reads: boolean;
  run: (input: z.infer<Input>, caller: Caller) => Promise<ToolAnswer>;
}

export interface McpServer<Caller> {
  name: string;
  version: string;
  instructions: string;
  tools: readonly McpTool<Caller>[];
}

const messageSchema = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string().max(200), z.number()]).optional(),
  method: z.string().max(200),
  params: z.record(z.string(), z.unknown()).optional(),
});
const callSchema = z.object({ name: z.string(), arguments: z.record(z.string(), z.unknown()).optional().default({}) });

type Id = string | number | null;
export const rpcError = (id: Id, code: number, message: string) => ({ jsonrpc: '2.0', id, error: { code, message } }) as const;

/** The codes of JSON-RPC. */
export const RPC = { parse: -32700, request: -32600, method: -32601, params: -32602 } as const;

const describe = <Caller>({ name, title, description, input, reads }: McpTool<Caller>) => {
  const { $schema: _, ...inputSchema } = z.toJSONSchema(input, { io: 'input' });
  return {
    name,
    title,
    description,
    inputSchema,
    annotations: { title, readOnlyHint: reads, destructiveHint: false, idempotentHint: reads, openWorldHint: true },
  };
};

const toResult = ({ data, note, failed }: ToolAnswer) => ({
  // In parts of their own: what was read cannot pass for what the address says.
  content: [data, note].filter((text) => text !== undefined && text !== '').map((text) => ({ type: 'text', text })),
  ...(failed ? { isError: true } : {}),
});

const wrongInput = (error: z.ZodError): string =>
  error.issues.map(({ path, message }) => (path.length ? `${path.map(String).join('.')}: ${message}` : message)).join('; ');

/** The answer to one message, or null for a notification, which gets none. `run` calls a tool, so that the caller can hold it back or time it. */
export async function answerMessage<Caller>(
  message: unknown,
  server: McpServer<Caller>,
  run: (tool: McpTool<Caller>, input: Record<string, unknown>) => Promise<ToolAnswer>,
): Promise<Record<string, unknown> | null> {
  const parsed = messageSchema.safeParse(message);
  if (!parsed.success) return rpcError(null, RPC.request, 'This is no JSON-RPC message. Send one message in one request.');
  const { id, method, params = {} } = parsed.data;
  if (id === undefined) return null;
  const result = (value: unknown) => ({ jsonrpc: '2.0', id, result: value });
  switch (method) {
    case 'initialize': {
      const asked = VERSIONS.find((version) => version === params.protocolVersion);
      return result({
        protocolVersion: asked ?? VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: server.name, version: server.version },
        instructions: server.instructions,
      });
    }
    case 'ping':
      return result({});
    case 'tools/list':
      return result({ tools: server.tools.map(describe) });
    case 'tools/call': {
      const call = callSchema.safeParse(params);
      if (!call.success) return rpcError(id, RPC.params, 'A call names its tool');
      const tool = server.tools.find(({ name }) => name === call.data.name);
      if (!tool) return rpcError(id, RPC.params, `Madison has no tool ${JSON.stringify(call.data.name.slice(0, 80))}`);
      const input = tool.input.safeParse(call.data.arguments);
      // As a result and not as an error of the protocol: the model reads it and tries again.
      if (!input.success) return result(toResult({ data: wrongInput(input.error), failed: true }));
      return result(toResult(await run(tool, input.data)));
    }
    default:
      return rpcError(id, RPC.method, 'Madison has no such method');
  }
}
