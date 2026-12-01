/* 见山 · 服务端代理
 *
 * 这个文件唯一的职责：帮网页转发一次模型请求。
 *
 * 为什么必须有它：
 *   密钥不能写进网页。网页是公开的，谁都能按 F12 看源码。
 *   所以密钥只放在这里（服务器的环境变量里），网页只跟这个文件说话。
 *
 * 部署：放在 Vercel 的 api/ 目录下就自动成为 /api/see 接口。
 *   需要在 Vercel 后台设两个环境变量：
 *     VISION_API_KEY   —— 模型的密钥
 *     VISION_API_URL   —— 模型的接口地址（兼容 OpenAI 格式的都行）
 *     VISION_MODEL     —— 模型名（可选）
 *
 * 网页怎么用：
 *   POST /api/see  { image: "data:image/jpeg;base64,...", prompt: "..." }
 *   返回            { ok: true, reply: {...} }  或  { ok: false, error: "..." }
 */

const API_URL = process.env.VISION_API_URL || '';
const API_KEY = process.env.VISION_API_KEY || '';
const MODEL = process.env.VISION_MODEL || 'glm-4v-plus-0111';

// 超过这个时间就放弃，让前端走本地兜底。
// glm-4v-plus-0111 实测 6-8 秒，12 秒足够覆盖波动。
const TIMEOUT_MS = 12000;

// glm-4v-plus-0111 输出上限比免费模型宽，实测 275-335 tokens 够用。
// 留到 900 防止深层解说被截断。
const MAX_TOKENS = Number(process.env.VISION_MAX_TOKENS || 900);

module.exports = async function (req, res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');

  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.statusCode = 204;
    return res.end();
  }

  if (req.method !== 'POST') {
    res.statusCode = 405;
    return res.end(JSON.stringify({ ok: false, error: '只接受 POST' }));
  }

  if (!API_URL || !API_KEY) {
    res.statusCode = 503;
    return res.end(JSON.stringify({
      ok: false,
      error: 'NOT_CONFIGURED',
      hint: '服务端还没配 VISION_API_URL / VISION_API_KEY'
    }));
  }

  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch (e) { body = null; }
  }
  if (!body || !body.image || !body.prompt) {
    res.statusCode = 400;
    return res.end(JSON.stringify({ ok: false, error: '缺 image 或 prompt' }));
  }

  // 图太大就拒掉，省流量也省时间。前端应该已经缩到 512px 以内。
  if (body.image.length > 900000) {
    res.statusCode = 413;
    return res.end(JSON.stringify({ ok: false, error: '图太大了，请先缩小' }));
  }

  const ctrl = new AbortController();
  const timer = setTimeout(function () { ctrl.abort(); }, TIMEOUT_MS);

  try {
    const upstream = await fetch(API_URL, {
      method: 'POST',
      signal: ctrl.signal,
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + API_KEY
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: MAX_TOKENS,
        temperature: 0.7,
        messages: [{
          role: 'user',
          content: [
            // 注意顺序：glm-4v-flash 要求图片在前、文字在后
            { type: 'image_url', image_url: { url: body.image } },
            { type: 'text', text: body.prompt }
          ]
        }]
      })
    });

    clearTimeout(timer);

    if (!upstream.ok) {
      const detail = await upstream.text();
      res.statusCode = 502;
      return res.end(JSON.stringify({
        ok: false,
        error: 'UPSTREAM_' + upstream.status,
        // 只回状态和前 200 字，绝不把密钥或完整响应吐出来
        detail: detail.slice(0, 200)
      }));
    }

    const data = await upstream.json();
    const text = data && data.choices && data.choices[0] &&
                 data.choices[0].message && data.choices[0].message.content;

    if (!text) {
      res.statusCode = 502;
      return res.end(JSON.stringify({ ok: false, error: 'EMPTY_REPLY' }));
    }

    // 模型常会用 ```json 把结果包起来，剥掉再解析
    const cleaned = text.replace(/```json\s*/gi, '').replace(/```/g, '').trim();
    let reply;
    try {
      reply = JSON.parse(cleaned);
    } catch (e) {
      // 退一步：从文本里抠出第一个完整的 { ... }
      const m = cleaned.match(/\{[\s\S]*\}/);
      if (m) {
        try { reply = JSON.parse(m[0]); } catch (e2) { reply = null; }
      }
    }

    if (!reply || !reply.beats) {
      res.statusCode = 502;
      return res.end(JSON.stringify({
        ok: false,
        error: 'BAD_JSON',
        raw: cleaned.slice(0, 300)
      }));
    }

    res.statusCode = 200;
    return res.end(JSON.stringify({ ok: true, reply: reply }));

  } catch (err) {
    clearTimeout(timer);
    const isTimeout = err && err.name === 'AbortError';
    res.statusCode = isTimeout ? 504 : 500;
    return res.end(JSON.stringify({
      ok: false,
      error: isTimeout ? 'TIMEOUT' : 'FETCH_FAILED'
    }));
  }
};
