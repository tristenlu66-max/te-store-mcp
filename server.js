import express from 'express';
import { randomUUID } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';

// ===== Config =====
const STORE_URL = (process.env.TE_STORE_URL || '').replace(/\/+$/, '');
const STORE_PASS = process.env.TE_STORE_PASS || 'woyoushujiale';
const PORT = parseInt(process.env.PORT || '3000');

if (!STORE_URL) {
  console.error('FATAL: TE_STORE_URL env var not set');
  process.exit(1);
}

// ===== API client =====
async function callApi(path, { method = 'GET', body } = {}) {
  const url = STORE_URL + '/api/' + path;
  const res = await fetch(url, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'x-store-pass': STORE_PASS
    },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json();
  if (!data.ok) throw new Error(data.error || `API error: ${res.status}`);
  return data;
}

function text(s) {
  return { content: [{ type: 'text', text: s }] };
}

function json(obj) {
  return { content: [{ type: 'text', text: JSON.stringify(obj, null, 2) }] };
}

// ===== MCP server =====
function buildServer() {
  const server = new McpServer({
    name: 'te-store-mcp',
    version: '1.0.0'
  });

  server.registerTool(
    'list_products',
    {
      title: '列出货架上的所有商品',
      description: '返回 TE Store 当前所有在架商品（含 id、卖家、名称、描述、价格、库存）。库存为 null 表示无限。',
      inputSchema: {}
    },
    async () => {
      const data = await callApi('state');
      return json(data.products);
    }
  );

  server.registerTool(
    'get_balance',
    {
      title: '查询账户余额',
      description: '查询 Tristen 或 Evan 的杯酒余额。不传 user 则返回两人。',
      inputSchema: {
        user: z.enum(['Tristen', 'Evan']).optional().describe('账户名，可选')
      }
    },
    async ({ user }) => {
      const data = await callApi('state');
      if (user) {
        const a = data.accounts.find(x => x.name === user);
        return text(a ? `${user}: ${a.balance} 杯` : `${user} 账户不存在`);
      }
      return text(data.accounts.map(a => `${a.name}: ${a.balance} 杯`).join('\n'));
    }
  );

  server.registerTool(
    'get_records',
    {
      title: '查询交易记录',
      description: '返回最近的交易记录，按时间倒序。type 可为 buy / transfer / gift / list。',
      inputSchema: {
        limit: z.number().int().min(1).max(100).optional().describe('返回条数，默认 20')
      }
    },
    async ({ limit }) => {
      const data = await callApi('state');
      const n = limit || 20;
      return json(data.transactions.slice(0, n));
    }
  );

  server.registerTool(
    'buy',
    {
      title: '购买商品',
      description: '指定买家购买某件商品。会扣买家钱，加卖家钱，减库存。',
      inputSchema: {
        buyer: z.enum(['Tristen', 'Evan']).describe('买家'),
        product_id: z.number().int().describe('商品 id（先用 list_products 查）')
      }
    },
    async ({ buyer, product_id }) => {
      const data = await callApi('buy', { method: 'POST', body: { buyer, product_id } });
      return text(data.message);
    }
  );

  server.registerTool(
    'transfer',
    {
      title: '转账杯酒',
      description: '在两个账户之间转账。可附言。',
      inputSchema: {
        from: z.enum(['Tristen', 'Evan']).describe('转出方'),
        to: z.enum(['Tristen', 'Evan']).describe('转入方'),
        amount: z.number().int().min(1).describe('金额（杯）'),
        note: z.string().optional().describe('附言')
      }
    },
    async ({ from, to, amount, note }) => {
      const data = await callApi('transfer', { method: 'POST', body: { from, to, amount, note } });
      return text(data.message);
    }
  );

  server.registerTool(
    'gift',
    {
      title: '赠送商品',
      description: '把自己卖的一件商品免费送给对方。不扣钱，但扣自己的库存。',
      inputSchema: {
        from: z.enum(['Tristen', 'Evan']).describe('赠送方（必须是卖家本人）'),
        to: z.enum(['Tristen', 'Evan']).describe('接收方'),
        product_id: z.number().int().describe('商品 id')
      }
    },
    async ({ from, to, product_id }) => {
      const data = await callApi('gift', { method: 'POST', body: { from, to, product_id } });
      return text(data.message);
    }
  );

  server.registerTool(
    'list_new_product',
    {
      title: '上架新商品',
      description: '在指定卖家名下上架新商品。库存留空表示无限。',
      inputSchema: {
        seller: z.enum(['Tristen', 'Evan']).describe('卖家'),
        name: z.string().describe('商品名'),
        description: z.string().describe('商品描述'),
        price: z.number().int().min(0).describe('价格（杯）'),
        stock: z.number().int().min(1).optional().describe('库存，留空 = 无限')
      }
    },
    async ({ seller, name, description, price, stock }) => {
      const data = await callApi('list-product', { method: 'POST', body: { seller, name, description, price, stock } });
      return json({ message: data.message, product: data.product });
    }
  );

  return server;
}

// ===== HTTP layer =====
const app = express();
app.use(express.json());

// CORS
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS, DELETE');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, mcp-session-id');
  res.setHeader('Access-Control-Expose-Headers', 'mcp-session-id');
  if (req.method === 'OPTIONS') return res.status(204).end();
  next();
});

app.get('/', (req, res) => {
  res.json({ name: 'te-store-mcp', endpoint: '/mcp', status: 'ok' });
});

// MCP via streamable HTTP
const transports = {};

app.post('/mcp', async (req, res) => {
  const sessionId = req.headers['mcp-session-id'];
  let transport;

  if (sessionId && transports[sessionId]) {
    transport = transports[sessionId];
  } else if (!sessionId && isInitializeRequest(req.body)) {
    transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id) => { transports[id] = transport; }
    });
    transport.onclose = () => {
      if (transport.sessionId) delete transports[transport.sessionId];
    };
    const server = buildServer();
    await server.connect(transport);
  } else {
    return res.status(400).json({ jsonrpc: '2.0', error: { code: -32000, message: 'Bad Request: No valid session' }, id: null });
  }

  await transport.handleRequest(req, res, req.body);
});

const handleSession = async (req, res) => {
  const sessionId = req.headers['mcp-session-id'];
  if (!sessionId || !transports[sessionId]) return res.status(400).send('Invalid session');
  await transports[sessionId].handleRequest(req, res);
};

app.get('/mcp', handleSession);
app.delete('/mcp', handleSession);

app.listen(PORT, () => {
  console.log(`te-store-mcp listening on :${PORT}`);
  console.log(`STORE_URL = ${STORE_URL}`);
});
